import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, insertSessionRow } from "../db";
import { roleExtras } from "../chat/worker/extras";
import { redact } from "../models/secrets";
import { seedWorkspace } from "../orchestrator/testing";
import { autoHolds } from "../tasks/hold-checks";
import { tempDir } from "../test-temp";
import { sessionContext } from "../usage/calls";
import {
  lastReading,
  recordReadings,
  estimateWeekly,
} from "../usage/rate-limits";
import {
  accountEnv,
  accountShell,
  createAccount,
  getAccount,
  listAccounts,
  MAIN_ACCOUNT,
  recordAccountStart,
  removeAccount,
  startedAccountId,
  updateAccount,
  workspaceAccount,
  type ClaudeAccount,
} from ".";
import { applyAccount } from "./terminal";

// Token-shaped, built at run time so no secret scanner sees one.
const fakeToken = () => ["sk", "ant", "oat01", "x".repeat(40)].join("-");

beforeEach(() => {
  db.exec(
    `UPDATE workspaces SET account_id = 'main';
     DELETE FROM claude_accounts WHERE id != 'main';
     UPDATE claude_accounts SET enabled = 1, spill = 1;
     DELETE FROM account_refusals; DELETE FROM session_accounts;
     DELETE FROM account_fills; DELETE FROM account_moves;
     DELETE FROM rate_limit_readings; DELETE FROM agent_starts;`
  );
});

const second = () =>
  createAccount({ name: "Second", project: "vault-a", desc: "second token" });
const assign = (workspaceId: string, account: ClaudeAccount) =>
  db
    .prepare(`UPDATE workspaces SET account_id = ? WHERE id = ?`)
    .run(account.id, workspaceId);

describe("the list of accounts", () => {
  it("starts with main, which has no token", () => {
    expect(listAccounts()).toEqual([
      {
        id: MAIN_ACCOUNT,
        name: "Main",
        secret: null,
        enabled: true,
        spill: true,
      },
    ]);
  });

  it("stores a reference, and takes any number of accounts", () => {
    second();
    createAccount({ name: "Third", project: "vault-b", desc: "third token" });
    expect(listAccounts().map((a) => a.name)).toEqual([
      "Main",
      "Second",
      "Third",
    ]);
    expect(listAccounts()[1].secret).toEqual({
      kind: "tokenvault",
      project: "vault-a",
      desc: "second token",
    });
  });

  it("refuses a reference without both parts, or one that reads as a flag", () => {
    expect(() => createAccount({ name: "x", project: "p" })).toThrow();
    expect(() =>
      createAccount({ name: "x", project: "--all", desc: "d" })
    ).toThrow();
    expect(() => updateAccount(MAIN_ACCOUNT, { project: "p" })).toThrow(
      /no token/
    );
  });

  it("keeps main, and any account a workspace uses", () => {
    const account = second();
    const { workspace } = seedWorkspace();
    assign(workspace.id, account);
    expect(() => removeAccount(MAIN_ACCOUNT)).toThrow();
    expect(() => removeAccount(account.id)).toThrow(workspace.name);
    assign(workspace.id, getAccount(MAIN_ACCOUNT)!);
    expect(removeAccount(account.id)).toBe(true);
  });
});

describe("the agent's environment", () => {
  it("adds nothing on main", async () => {
    expect(await accountEnv(getAccount(MAIN_ACCOUNT)!)).toEqual({});
  });

  it("sets the token, empties what would outrank it, and redacts it", async () => {
    const token = fakeToken();
    const asked: string[][] = [];
    const env = await accountEnv(second(), async (cmd, args) => {
      asked.push([cmd, ...args]);
      return `${token}\n`;
    });
    expect(asked).toEqual([["tv", "get", "vault-a", "second token"]]);
    expect(env).toEqual({
      CLAUDE_CODE_OAUTH_TOKEN: token,
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: "",
      ANTHROPIC_BASE_URL: "",
    });
    expect(redact(`failed with ${token}`)).toBe("failed with [redacted]");
  });

  it.each([
    ["a failing command", () => Promise.reject(new Error("no"))],
    ["no output", async () => "\n"],
    ["a table of entries", async () => "one  aaaa\ntwo  bbbb\n"],
  ])("fails, and never falls back to main, on %s", async (_, exec) => {
    await expect(accountEnv(second(), exec)).rejects.toThrow(
      /Couldn't read the token for the Claude account "Second"/
    );
  });

  it("refuses an account that's turned off, main included", async () => {
    updateAccount(MAIN_ACCOUNT, { enabled: false });
    await expect(accountEnv(getAccount(MAIN_ACCOUNT)!)).rejects.toThrow(
      /turned off/
    );
  });
});

describe("who gets the token", () => {
  function chat(workspaceId: string, over: Record<string, unknown> = {}) {
    const id = randomUUID();
    insertSessionRow(db, {
      id,
      name: "s",
      tmux_name: `claude-${id}`,
      working_directory: "/tmp",
      view: "chat",
      ...over,
    });
    db.prepare(
      `UPDATE sessions SET workspace_id = ?, project_id = NULL WHERE id = ?`
    ).run(workspaceId, id);
    return db
      .prepare(`SELECT * FROM session_rows WHERE id = ?`)
      .get(id) as never;
  }

  it("is only Claude's own agent: not another agent or provider", async () => {
    const { workspace } = seedWorkspace();
    // A reference that can't be read: asking for it at all would throw.
    assign(workspace.id, second());
    const other = chat(workspace.id, { agent_type: "codex" });
    expect(await roleExtras(other)).toEqual({});
  });

  it("stops a Claude start whose token can't be read", async () => {
    const { workspace } = seedWorkspace();
    assign(
      workspace.id,
      createAccount({ name: "Gone", project: "nowhere", desc: "nothing" })
    );
    await expect(roleExtras(chat(workspace.id))).rejects.toThrow(/"Gone"/);
  });
});

describe("what each process started on", () => {
  it("is the last recorded start, main before any", () => {
    const id = randomUUID();
    expect(startedAccountId(id)).toBeNull();
    expect(sessionContext(id).accountId).toBe(MAIN_ACCOUNT);
    recordAccountStart(id, "a", "chat");
    recordAccountStart(id, "b", "terminal");
    expect(sessionContext(id).accountId).toBe("b");
  });
});

describe("readings per account", () => {
  const reading = (utilization: number) => [
    { window: "seven_day" as const, utilization, raw: null, resetsAt: null },
  ];
  it("never overwrite or dedupe each other", () => {
    const account = second();
    const at = Date.now();
    recordReadings(reading(40) as never, "event", null, at);
    recordReadings(reading(40) as never, "event", null, at, account.id);
    recordReadings(reading(5) as never, "event", null, at + 1, account.id);
    expect(lastReading("seven_day")?.utilization).toBe(40);
    expect(lastReading("seven_day", undefined, account.id)?.utilization).toBe(
      5
    );
    expect(estimateWeekly(at + 2, "nobody")).toBeNull();
  });
});

describe("a turned-off account", () => {
  it("holds its workspace's queued Claude work, and only that", () => {
    const { workspace } = seedWorkspace();
    const account = second();
    assign(workspace.id, account);
    updateAccount(account.id, { enabled: false });
    expect(autoHolds(workspace.id, true).map((h) => h.code)).toEqual([
      "account",
    ]);
    expect(autoHolds(workspace.id, false, "codex")).toEqual([]);
    expect(autoHolds(seedWorkspace().workspace.id)).toEqual([]);
    expect(workspaceAccount(workspace.id).id).toBe(account.id);
  });
});

describe("the shell of a terminal launch", () => {
  // A stand-in for the vault command that prints what the test wants.
  function run(shell: string, account: ClaudeAccount, tv: string) {
    const bin = tempDir("aos-tv-");
    fs.writeFileSync(path.join(bin, "tv"), `#!/bin/sh\n${tv}\n`, {
      mode: 0o755,
    });
    return execFileSync(
      shell,
      [
        "-c",
        `${accountShell(account)}printf 'agent:%s:%s' "$CLAUDE_CODE_OAUTH_TOKEN" "$ANTHROPIC_API_KEY"`,
      ],
      {
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          SHELL: "/usr/bin/true",
          ANTHROPIC_API_KEY: "inherited",
        } as unknown as NodeJS.ProcessEnv,
        encoding: "utf8",
      }
    );
  }
  const shells = ["/bin/sh", "/bin/zsh"].filter((s) => fs.existsSync(s));

  it.each(shells)("starts the agent with the token in %s", (shell) => {
    const token = fakeToken();
    expect(run(shell, second(), `echo ${token}`)).toBe(`agent:${token}:`);
  });

  it.each(shells)("never starts it without one in %s", (shell) => {
    for (const tv of ["exit 1", "true", "echo 'a b'"]) {
      const out = run(shell, second(), tv);
      expect(out).toContain("No other account was used");
      expect(out).not.toContain("agent:");
    }
  });

  it("is added to a Claude session's attach, not another's", () => {
    const { workspace } = seedWorkspace();
    assign(workspace.id, second());
    const id = randomUUID();
    insertSessionRow(db, {
      id,
      name: "t",
      tmux_name: `claude-${id}`,
      working_directory: "/tmp",
    });
    db.prepare(`UPDATE sessions SET workspace_id = ? WHERE id = ?`).run(
      workspace.id,
      id
    );
    const spec = { sessionName: "x", sessionId: id, command: "claude" };
    applyAccount(spec, true);
    expect(spec.command).toContain("used over ssh");
  });
});
