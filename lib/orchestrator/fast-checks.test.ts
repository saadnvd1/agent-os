import "./armed.test-helpers";
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  S,
  armedAt,
  armedDeps,
  commit,
  updateSessionRow,
  db,
  events,
  getCheck,
  judge,
  mergeArmed,
  merges,
  runTool,
  setup,
} from "./armed.test-helpers";
import type { NamedCheck, ChecksVerdict } from "@/lib/tasks/state";
import { workSubject } from "./asks";
import { conditionsFor } from "./conditions";
import { autoArmFast } from "./fast-lane";
import { fastWaitLeft, gatePrOf, FAST_WAIT_MS } from "./fast-checks";

const session = (id: string) =>
  db.prepare(`SELECT * FROM session_rows WHERE id = ?`).get(id) as Parameters<
    typeof judge
  >[1];

const PASSED = /Static.* passed/;
const URL = "https://github.com/o/r/actions/runs/1/job/2";
const check = (name: string, checks: ChecksVerdict): NamedCheck => ({
  name,
  checks,
  url: checks === "fail" ? URL : null,
});

// The PR's checks, the overall verdict following from them.
function checks(staticIs: ChecksVerdict | null, test: ChecksVerdict) {
  const runs = [
    ...(staticIs ? [check("Static", staticIs)] : []),
    check("Test", test),
  ];
  const all = runs.map((r) => r.checks);
  S.pr = {
    ...S.pr!,
    checks: all.includes("fail")
      ? "fail"
      : all.includes("pending")
        ? "pending"
        : "pass",
    runs,
  };
}

// A fast task whose project names Static, its PR open with no review.
function fastTask(waitFor: string[] | null = ["Static"]) {
  const t = setup();
  db.prepare(`UPDATE projects SET tier = 'fast' WHERE id = ?`).run(
    session(t.task).project_id
  );
  if (waitFor)
    fs.writeFileSync(
      path.join(t.repo, "agentos.json"),
      JSON.stringify({ fast: { waitFor } })
    );
  db.prepare(
    `DELETE FROM orchestrator_checks WHERE session_id = ? AND kind = 'review'`
  ).run(t.task);
  checks("pending", "pending");
  return t;
}

type T = ReturnType<typeof fastTask>;

const approve = (t: T) =>
  db
    .prepare(
      `INSERT INTO orchestrator_asks (workspace_id, subject, kind, title, detail, sha, status)
       VALUES (?, ?, 'merge', 'Merge?', '', ?, 'approved')`
    )
    .run(t.w, workSubject(t.task), t.sha);

async function pass(t: T, deps = armedDeps().deps, now = Date.now()) {
  await autoArmFast(t.w, t.facts());
  await mergeArmed(t.w, t.facts(), deps, now);
}

const expire = (t: T) =>
  db
    .prepare(
      `UPDATE orchestrator_checks SET detail = json_set(detail, '$.since', ?) WHERE session_id = ? AND kind = 'fast-wait'`
    )
    .run(Date.now() - FAST_WAIT_MS - 1000, t.task);

const merged = (t: T) => [
  ["pr", "merge", "7", "--squash", "--match-head-commit", t.sha],
];

describe("a fast merge waiting for its project's checks", () => {
  it.each(["pending", "fail"] as const)(
    "merges once Static passes while Test is %s",
    async (test) => {
      const t = fastTask();
      checks("pass", test);
      await pass(t);
      expect(merges).toEqual(merged(t));
      expect(events(t.w).at(-1)).toMatch(PASSED);
    }
  );

  it("waits quietly, then merges on the pass after Static does", async () => {
    const t = fastTask();
    await pass(t);
    await pass(t);
    expect(merges).toEqual([]);
    expect(events(t.w)).toEqual([]);
    expect(armedAt(t.task)).not.toBeNull();
    // Only the named check moved: the overall verdict is still pending.
    checks("pass", "pending");
    await pass(t);
    expect(merges).toEqual(merged(t));
  });

  it("does not merge a failed Static, and leaves the telling to the wake", async () => {
    const t = fastTask();
    checks("fail", "pending");
    await pass(t);
    await pass(t, armedDeps().deps, Date.now() + FAST_WAIT_MS);
    expect(merges).toEqual([]);
    expect(armedAt(t.task)).not.toBeNull();
    expect(events(t.w)).toEqual([]);
  });

  it("holds a failed Static past the time limit", async () => {
    const t = fastTask();
    checks("fail", "pass");
    await judge(t.w, session(t.task));
    expire(t);
    const verdict = await judge(t.w, session(t.task));
    expect(!verdict.ok && verdict.text).toMatch(/ci failed: .*Static/);
  });

  it("holds a failed Static through a re-run that outlasts the limit", async () => {
    const t = fastTask();
    checks("fail", "pass");
    await pass(t);
    expire(t);
    checks("pending", "pass");
    await pass(t);
    expect(merges).toEqual([]);
    const verdict = await judge(t.w, session(t.task));
    expect(verdict).toMatchObject({ ok: false, wait: true });
    checks("pass", "pass");
    await pass(t);
    expect(merges).toEqual(merged(t));
  });

  it.each([
    ["pending", false],
    [null, false],
    ["fail", false],
    ["pass", true],
  ] as const)("with two named, the second %s", async (lint, merges_) => {
    const t = fastTask(["Static", "Lint"]);
    checks("pass", "pending");
    if (lint) S.pr = { ...S.pr!, runs: [...S.pr!.runs!, check("Lint", lint)] };
    await pass(t);
    expect(merges).toEqual(merges_ ? merged(t) : []);
  });

  it("refuses when the config can't be read, rather than not waiting", async () => {
    const t = fastTask();
    fs.writeFileSync(
      path.join(t.repo, "agentos.json"),
      JSON.stringify({ fast: { waitfor: ["Static"] } })
    );
    checks("fail", "pending");
    await pass(t);
    expect(merges).toEqual([]);
    expect(events(t.w).at(-1)).toContain("config can't be read");
  });

  it.each([
    ["fail", /approved this commit, but.*failed/, false],
    ["pending", /approved this commit, but waiting for/, true],
  ] as const)(
    "holds an approved commit while Static is %s",
    async (state, said, wait) => {
      const t = fastTask();
      approve(t);
      checks(state, "pass");
      const verdict = await judge(t.w, session(t.task));
      expect(verdict).toMatchObject({ ok: false, wait });
      expect(!verdict.ok && verdict.text).toMatch(said);
      checks("pass", "pass");
      expect(await judge(t.w, session(t.task))).toMatchObject({ ok: true });
    }
  );

  it("records only the named check's failure as CI news before the merge", () => {
    const t = fastTask();
    const lines = (staticIs: ChecksVerdict, test: ChecksVerdict) => {
      checks(staticIs, test);
      const [facts] = t.facts();
      facts.task!.gatePr = gatePrOf(session(t.task), S.pr);
      return conditionsFor([facts])
        .map((c) => c.line)
        .filter((l) => l.includes("CI") && !l.includes("opened"));
    };
    expect(lines("pending", "fail").join()).not.toMatch(/CI failed/);
    expect(lines("fail", "pending").join()).toContain("Static");
  });

  it("gives a quick change's orchestrator one event per head, with the error", async () => {
    const t = fastTask();
    updateSessionRow(db, t.task, { quick_of: "o" });
    checks("fail", "pending");
    const deps = {
      ...armedDeps().deps,
      failedLog: async () => ({ step: "Lint", tail: "unused import" }),
    };
    await pass(t, deps);
    await pass(t, deps, Date.now() + FAST_WAIT_MS);
    const told = events(t.w).filter((l) => l.includes("not merged"));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/at step .*Lint/);
    expect(told[0]).toContain("unused import");
    const next = commit(t.repo, "src/c.ts", "export {};\n");
    S.pr = { ...S.pr!, head: next };
    await pass(t, deps);
    // An unsent line is replaced by the newer head's.
    expect(
      events(t.w)
        .filter((l) => l.includes("not merged"))
        .at(-1)
    ).toContain(next.slice(0, 7));
    expect(merges).toEqual([]);
  });

  it.each([
    [null, /never appeared/],
    ["pending", /didn't finish/],
  ] as const)(
    "stops waiting after the limit when Static is %s",
    async (state, said) => {
      const t = fastTask();
      checks(state, "pending");
      await pass(t);
      expect(merges).toEqual([]);
      expire(t);
      await pass(t);
      expect(merges).toEqual(merged(t));
      expect(events(t.w).at(-1)).toMatch(said);
    }
  );

  it("keeps the first look as the start of the clock", () => {
    const t = fastTask();
    const at = { workspaceId: t.w, id: t.task, sha: t.sha };
    expect(fastWaitLeft({ ...at, now: 1000 })).toBe(FAST_WAIT_MS);
    expect(fastWaitLeft({ ...at, now: 61_000 })).toBe(FAST_WAIT_MS - 60_000);
  });

  it("judges a push made during the wait on its own head and clock", async () => {
    const t = fastTask();
    await pass(t);
    expire(t);
    const next = commit(t.repo, "src/c.ts", "export const c = 1;\n");
    S.pr = { ...S.pr!, head: next };
    const verdict = await judge(t.w, session(t.task));
    expect(verdict).toMatchObject({ ok: false, wait: true });
    expect(getCheck(t.task, next, "fast-wait")).not.toBeNull();
    checks("pass", "pending");
    await pass(t);
    expect(merges).toEqual([
      ["pr", "merge", "7", "--squash", "--match-head-commit", next],
    ]);
  });

  it("merges at once when the project names no check", async () => {
    const t = fastTask(null);
    await pass(t);
    expect(merges).toEqual(merged(t));
  });

  it("says it is waiting on `arm` and `sign_off`, and `direct` skips it", async () => {
    const t = fastTask();
    expect(await runTool(t.w, "arm", { task: "add-a" })).toMatch(
      /waiting for .*Static/
    );
    await expect(runTool(t.w, "sign_off", { task: "add-a" })).rejects.toThrow(
      /not yet, waiting for .*Static/
    );
    expect(merges).toEqual([]);
    await runTool(t.w, "sign_off", {
      task: "add-a",
      direct: true,
      reason: "urgent",
    });
    expect(merges).toEqual(merged(t));
  });

  it("merges on `arm` once Static has passed", async () => {
    const t = fastTask();
    checks("pass", "pending");
    expect(await runTool(t.w, "arm", { task: "add-a" })).toMatch(
      /Static.* passed; no full CI wait or review/
    );
    expect(merges).toEqual(merged(t));
  });

  it("still applies the hold and the base when the wait ends", async () => {
    const t = fastTask();
    await pass(t);
    checks("pass", "pending");
    S.pr = { ...S.pr!, base: "elsewhere" };
    await pass(t);
    S.pr = { ...S.pr!, base: undefined };
    db.prepare(
      `INSERT INTO orchestrator_gate_failures (session_id, gate, workspace_id, count, escalated_at)
       VALUES (?, 'review', ?, 1, datetime('now'))`
    ).run(t.task, t.w);
    await pass(t);
    expect(merges).toEqual([]);
  });

  it("leaves a production project's gates alone", async () => {
    const t = fastTask();
    db.prepare(`UPDATE projects SET tier = 'production' WHERE id = ?`).run(
      session(t.task).project_id
    );
    checks("pass", "pending");
    const verdict = await judge(t.w, session(t.task), { count: false });
    expect(!verdict.ok && verdict.text).toMatch(/CI is still running/);
  });

  it("narrows a task's CI news to the named checks, unless it was disarmed", async () => {
    const t = fastTask();
    checks("pending", "fail");
    expect(gatePrOf(session(t.task), S.pr)?.checks).toBe("pending");
    await autoArmFast(t.w, t.facts());
    await runTool(t.w, "disarm", { task: "add-a" });
    expect(gatePrOf(session(t.task), S.pr)).toBeUndefined();
  });
});
