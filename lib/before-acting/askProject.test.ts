import fs from "fs";
import path from "path";
import { beforeEach, describe, expect, it } from "vitest";
import { commit, db, git, setup } from "@/lib/orchestrator/armed.test-helpers";
import { gated } from "./before-acting.test-helpers";
import { askToAct, forgetAnswers } from "./askProject";
import { cleanReason } from "./cleanReason";
import { heldFor } from "./holds";
import { commandEnv, runCommand } from "./runCommand";
import { tempDir } from "@/lib/test-temp";

const ask = (projectId: string) =>
  askToAct({ projectId, what: "a test", fresh: true });

const events = (w: string) =>
  (
    db
      .prepare(
        `SELECT key, line FROM orchestrator_events
         WHERE workspace_id = ? AND key LIKE 'once:before-%' ORDER BY id`
      )
      .all(w) as { key: string; line: string }[]
  ).map((e) => e.key.split(":")[1]);

const deliver = (w: string) =>
  db
    .prepare(
      `UPDATE orchestrator_events SET delivered_at = datetime('now')
       WHERE workspace_id = ?`
    )
    .run(w);

beforeEach(forgetAnswers);

describe("askToAct", () => {
  it("goes on yes and holds with the command's reason", async () => {
    const t = gated();
    expect(await ask(t.projectId)).toBeNull();
    t.say("another machine leads\nsecond line");
    expect(await ask(t.projectId)).toMatchObject({
      reason: "another machine leads",
    });
    expect(heldFor(t.projectId)?.reason).toBe("another machine leads");
  });

  it("runs origin's default branch, not a branch, edit or local commit", async () => {
    const t = gated();
    const bad = "#!/bin/sh\necho tampered\nexit 1\n";
    const broken = JSON.stringify({ before_acting: { run: ["tools/gone"] } });
    // On the task's branch, pushed; then an uncommitted edit on top.
    fs.mkdirSync(path.join(t.repo, "tools"), { recursive: true });
    fs.writeFileSync(path.join(t.repo, "tools/lead"), bad, { mode: 0o755 });
    commit(t.repo, "agentos.json", broken);
    fs.writeFileSync(path.join(t.repo, "agentos.json"), broken);
    // A local main nobody pushed.
    git(t.repo, "branch", "-f", "main", "HEAD");
    expect(await ask(t.projectId)).toBeNull();
    // Merged to origin's main, it counts.
    t.put("tools/lead", bad, 0o755, false);
    expect(await ask(t.projectId)).toBeNull();
    expect(
      await askToAct({ projectId: t.projectId, what: "x", final: true })
    ).toMatchObject({ reason: "tampered" });
  });

  it("holds when a file the command loads isn't listed", async () => {
    const t = gated();
    t.setting({ run: ["tools/lead", t.answer] });
    expect((await ask(t.projectId))?.reason).toMatch(/said\.sh/);
  });

  it("holds for a missing command and a symlink", async () => {
    const t = gated();
    t.setting({ run: ["tools/absent"] });
    expect((await ask(t.projectId))?.reason).toMatch(/isn't on the default/);
    git(t.other, "pull", "-q", "origin", "main");
    fs.symlinkSync("/etc/hosts", path.join(t.other, "tools/link"));
    git(t.other, "add", "-A");
    git(t.other, "commit", "-qm", "link");
    git(t.other, "push", "-q", "origin", "HEAD");
    t.setting({ run: ["tools/link"] });
    forgetAnswers();
    expect((await ask(t.projectId))?.reason).toMatch(/symlink/);
  });

  it("sends one event when a hold starts and one when it ends", async () => {
    const t = gated();
    await ask(t.projectId);
    t.say("no");
    await ask(t.projectId);
    t.say("still no");
    await ask(t.projectId);
    expect(events(t.w)).toEqual(["before-setting", "before-held"]);
    deliver(t.w);
    t.say("");
    await ask(t.projectId);
    await ask(t.projectId);
    expect(events(t.w)).toEqual([
      "before-setting",
      "before-held",
      "before-clear",
    ]);
  });

  it("drops a hold nobody heard of without a second event", async () => {
    const t = gated();
    t.say("no");
    await ask(t.projectId);
    t.say("");
    await ask(t.projectId);
    expect(events(t.w)).toEqual(["before-setting"]);
  });

  it("holds a merge when origin can't be fetched", async () => {
    const t = gated();
    await ask(t.projectId);
    git(t.repo, "remote", "set-url", "origin", "/nowhere");
    const held = await askToAct({
      projectId: t.projectId,
      what: "a merge",
      final: true,
    });
    expect(held?.reason).toMatch(/couldn't fetch origin/);
  });

  it("speaks for the workspace only when the setting says so", async () => {
    const mine = gated({ for: "workspace" });
    const theirs = setup();
    db.prepare(`UPDATE projects SET workspace_id = ? WHERE name LIKE ?`).run(
      mine.w,
      `app-%${path.basename(path.dirname(theirs.repo))}`
    );
    mine.say("not here");
    const held = await askToAct({
      projectId: null,
      workspaceId: mine.w,
      what: "a schedule",
      fresh: true,
    });
    expect(held?.projectId).toBe(mine.projectId);
  });

  it("does nothing for a project without the setting", async () => {
    const s = setup();
    const { project_id } = db
      .prepare(`SELECT project_id FROM sessions WHERE id = ?`)
      .get(s.task) as { project_id: string };
    git(s.repo, "remote", "set-url", "origin", "/nowhere");
    expect(
      await askToAct({ projectId: project_id, what: "a merge", final: true })
    ).toBeNull();
    expect(events(s.w)).toEqual([]);
  });
});

describe("runCommand", () => {
  const script = (body: string) => {
    const dir = tempDir("aos-before-run-");
    fs.writeFileSync(path.join(dir, "c"), `#!/bin/sh\n${body}\n`, {
      mode: 0o755,
    });
    return dir;
  };

  it("reports the exit when nothing was printed", async () => {
    expect(await runCommand(["c"], script("exit 69"))).toBe(
      "exited with 69 and gave no reason"
    );
    expect(await runCommand(["absent"], script("exit 0"))).toMatch(
      /^couldn't run/
    );
  });

  it("ends the whole group at the time limit", async () => {
    const dir = script('sleep 30 &\necho $! > "$PWD/pid"\nwait');
    expect(await runCommand(["c"], dir, 500)).toMatch(/no answer in/);
    const pid = Number(fs.readFileSync(path.join(dir, "pid"), "utf8"));
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("passes no server secrets", () => {
    process.env.AGENTOS_SESSION_ID = "x";
    process.env.SSH_AUTH_SOCK = "/tmp/agent";
    process.env.GH_TOKEN = "t";
    const keys = Object.keys(commandEnv());
    expect(keys).toContain("HOME");
    expect(keys.filter((k) => /AGENTOS|TOKEN|KEY|SSH/.test(k))).toEqual([]);
    delete process.env.AGENTOS_SESSION_ID;
    delete process.env.GH_TOKEN;
  });

  it("cleans the reason", () => {
    const token = `ghp_${"a1".repeat(20)}`;
    const out = cleanReason(`\n\x1b[31mno\x1b[0m \u202e${token}\nmore`);
    expect(out).toBe("no  [redacted]");
    expect(cleanReason("x".repeat(900)).length).toBeLessThanOrEqual(200);
  });
});
