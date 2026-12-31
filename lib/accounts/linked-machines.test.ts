import { randomUUID } from "crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db, insertSessionRow } from "../db";
import { updateSessionRow } from "../db";
import { sessionListColumns } from "../db/queries";
import { fakePeer } from "../__fixtures__/fake-peer";
import { linkedHost } from "../__fixtures__/linked-host";
import { toPeerSession } from "../hosts/peer-sessions";
import { seedWorkspace } from "../orchestrator/testing";
import { statusOf } from "../orchestrator/facts";
import { matchPeerRoute } from "../peer/allowlist";
import {
  carriedName,
  inheritHome,
  keepHomeAccount,
  matchCarried,
} from "./carried";
import { linkedAccounts, readSummary } from "./linked";
import {
  accountReport,
  clearFinishedWaits,
  clearUnlistedWaits,
  keepMirrored,
  mirroredWait,
} from "./mirrored";
import { accountEnv, sessionAccount } from "./resolve";
import { accountSummary } from "./summary";
import {
  createAccount,
  getAccount,
  listAccounts,
  removeAccount,
  updateAccount,
} from "./store";
import { reading, resetAccounts, secondAccount } from "./testing";
import { MAIN_ACCOUNT } from "./types";

const fakeToken = () => ["sk", "ant", "oat01", "x".repeat(40)].join("-");

const cleanups: (() => unknown)[] = [];
beforeEach(resetAccounts);
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const keychain = (name = "Second") =>
  createAccount({
    name,
    kind: "keychain",
    service: "svc-test",
    account: "item-test",
  });

function session(workspaceId: string, over: Record<string, unknown> = {}) {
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
  return id;
}

const stored = (id: string) =>
  db
    .prepare(
      `SELECT account_id FROM session_home_accounts WHERE session_id = ?`
    )
    .get(id);

const found = (id: string) =>
  db.prepare(`SELECT * FROM session_rows WHERE id = ?`).get(id) as never;

const listed = (id: string) =>
  db
    .prepare(
      `SELECT ${sessionListColumns(db, "s")} FROM session_rows s WHERE s.id = ?`
    )
    .get(id);

const home = (id: string) => sessionAccount(found(id))?.id;

describe("a Keychain token", () => {
  it("is read with the Keychain command, and never falls back to main", async () => {
    const asked: string[][] = [];
    const env = await accountEnv(keychain(), async (cmd, args) => {
      asked.push([cmd, ...args]);
      return `${fakeToken()}\n`;
    });
    expect(asked).toEqual([
      [
        "security",
        "find-generic-password",
        "-s",
        "svc-test",
        "-a",
        "item-test",
        "-w",
      ],
    ]);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken());
    await expect(
      accountEnv(keychain("Other"), () => Promise.reject(new Error("locked")))
    ).rejects.toThrow(/Couldn't read the token/);
  });

  it("can be edited, keeping what the change doesn't give", () => {
    const { id } = keychain();
    expect(updateAccount(id, { name: "Renamed" })?.secret).toEqual({
      kind: "keychain",
      service: "svc-test",
      account: "item-test",
    });
    expect(updateAccount(id, { service: "svc-next" })?.secret).toEqual({
      kind: "keychain",
      service: "svc-next",
      account: "item-test",
    });
    expect(() => updateAccount(id, { kind: "tokenvault" })).toThrow(/project/);
    expect(
      updateAccount(id, { kind: "tokenvault", project: "p", desc: "d" })?.secret
    ).toEqual({ kind: "tokenvault", project: "p", desc: "d" });
  });

  it("is never read from the environment, and main takes none", () => {
    expect(() =>
      createAccount({ name: "E", kind: "env", name_: "X_API_KEY" })
    ).toThrow();
    expect(() => updateAccount(MAIN_ACCOUNT, { service: "svc" })).toThrow(
      /no token/
    );
  });
});

describe("a carried account", () => {
  it("is this machine's account of that name, whatever the case", () => {
    const mine = secondAccount();
    expect(matchCarried("  second ")?.id).toBe(mine.id);
    expect(matchCarried(undefined)).toBeNull();
    expect(carriedName(mine)).toBe("Second");
  });

  it("is refused when none or several match, or it's off", () => {
    expect(() => matchCarried("Second")).toThrow(/no Claude account/);
    const one = secondAccount();
    secondAccount("second");
    expect(() => matchCarried("Second")).toThrow(/several Claude accounts/);
    removeAccount(one.id);
    updateAccount(matchCarried("second")!.id, { enabled: false });
    expect(() => matchCarried("Second")).toThrow(/turned off/);
    expect(() => matchCarried(7)).toThrow(/Bad/);
  });

  it("is kept only when this machine would have picked another", () => {
    const { workspace } = seedWorkspace();
    const account = secondAccount();
    const id = session(workspace.id);
    keepHomeAccount(id, account);
    expect(home(id)).toBe(account.id);
    // A fork keeps a copy of its own; anything else it started doesn't.
    const fork = session(workspace.id, { parent_session_id: id });
    const child = session(workspace.id, { parent_session_id: id });
    inheritHome(fork, id);
    const grandchild = session(workspace.id, { parent_session_id: fork });
    inheritHome(grandchild, fork);
    expect(home(child)).toBe(MAIN_ACCOUNT);
    db.prepare(`DELETE FROM session_home_accounts WHERE session_id = ?`).run(
      id
    );
    expect(home(fork)).toBe(account.id);
    expect(home(grandchild)).toBe(account.id);
    // Sent machines carry nothing that says where the token is.
    expect(JSON.stringify(carriedName(account))).not.toContain("vault-a");
    expect(() => removeAccount(account.id)).toThrow(/another machine/);

    db.prepare(`UPDATE workspaces SET account_id = ? WHERE id = ?`).run(
      account.id,
      workspace.id
    );
    const own = session(workspace.id);
    keepHomeAccount(own, account);
    expect(stored(own)).toBeUndefined();
  });
});

describe("what a linked machine's session runs on", () => {
  const report = {
    accountName: "Second",
    accountHold: "Every account is full\u001b[31m",
    accountHoldUntil: 5000,
  };
  const mirror = () => {
    const host = linkedHost("http://127.0.0.1:9", "tok");
    cleanups.push(host.remove);
    const { workspace } = seedWorkspace();
    const id = session(workspace.id, { host_id: host.hostId });
    return { id, hostId: host.hostId };
  };

  it("shows here, cleaned, and clears", () => {
    const { id, hostId } = mirror();
    keepMirrored(hostId, id, report);
    expect(listed(id)).toMatchObject({
      account_name: "Second",
      account_hold: "Every account is full [31m",
      account_hold_until: 5000,
    });
    keepMirrored(hostId, id, { accountName: "Second" });
    expect(listed(id)).toMatchObject({ account_hold: null });
    expect(mirroredWait(id)).toBe(false);
  });

  it("is not another machine's to say", () => {
    const { id } = mirror();
    keepMirrored("other", id, report);
    expect(listed(id)).toMatchObject({ account_name: null });
  });

  it("is never idle to the orchestrator while it waits", async () => {
    const { id, hostId } = mirror();
    keepMirrored(hostId, id, report);
    expect(await statusOf(found(id))).toEqual({
      status: "running",
      activity: "waiting for a Claude account",
      needsInput: false,
    });
  });

  it("is read off that machine's session list", () => {
    const s = toPeerSession("box", {
      id: "a",
      view: "chat",
      account_name: "Second",
      account_hold: "full",
      account_hold_until: 9,
    });
    expect(s?.account).toEqual({
      accountName: "Second",
      accountHold: "full",
      accountHoldUntil: 9,
    });
  });

  it("is reported by the machine that runs it", () => {
    const { workspace } = seedWorkspace();
    expect(accountReport({ id: session(workspace.id) })).toEqual({
      accountName: null,
      accountHold: null,
      accountHoldUntil: null,
    });
  });
});

describe("a wait on a linked machine", () => {
  it("reads the same from its session list, a queued continue included", () => {
    const { workspace } = seedWorkspace();
    const id = session(workspace.id);
    db.prepare(
      `INSERT INTO chat_queue (id, session_id, position, text, created_at)
       VALUES ('user-continue-1', ?, 1, 'go on', 0)`
    ).run(id);
    const row = listed(id) as Record<string, unknown>;
    const seen = toPeerSession("box", { ...row, host_id: null });
    expect(seen?.account.accountHold).toBe(accountReport({ id }).accountHold);
    expect(seen?.account.accountHold).toMatch(/Moving/);
  });

  it("is cleared once that machine stops listing it", () => {
    const host = linkedHost("http://127.0.0.1:9", "tok");
    cleanups.push(host.remove);
    const { workspace } = seedWorkspace();
    const id = session(workspace.id, { host_id: host.hostId });
    const report = { accountName: "Second", accountHold: "full" };
    keepMirrored(host.hostId, id, report);
    clearUnlistedWaits(host.hostId, [id]);
    expect(mirroredWait(id)).toBe(true);
    clearUnlistedWaits(host.hostId, []);
    expect(mirroredWait(id)).toBe(false);
    expect(listed(id)).toMatchObject({ account_name: "Second" });
  });

  it("is cleared once its task is over here", () => {
    const host = linkedHost("http://127.0.0.1:9", "tok");
    cleanups.push(host.remove);
    const { workspace } = seedWorkspace();
    const id = session(workspace.id, {
      host_id: host.hostId,
      task_status: "running",
      task_prompt: "ship",
    });
    keepMirrored(host.hostId, id, { accountHold: "full" });
    clearFinishedWaits();
    expect(mirroredWait(id)).toBe(true);
    updateSessionRow(db, id, { task_status: "dropped" });
    clearFinishedWaits();
    expect(mirroredWait(id)).toBe(false);
  });
});

describe("a damaged saved reference", () => {
  it.each(["not json", '{"kind":"env","name":"X_API_KEY"}', "{}"])(
    "stops only that account: %s",
    async (bad) => {
      const account = secondAccount();
      db.prepare(`UPDATE claude_accounts SET secret = ? WHERE id = ?`).run(
        bad,
        account.id
      );
      expect(listAccounts().map((a) => a.name)).toEqual(["Main", "Second"]);
      await expect(accountEnv(getAccount(account.id)!)).rejects.toThrow(
        /damaged/
      );
      expect(await accountEnv(getAccount(MAIN_ACCOUNT)!)).toEqual({});
    }
  );
});

describe("asking a linked machine for its accounts", () => {
  it("gets names and last-seen use, never where a token is kept", () => {
    secondAccount();
    keychain("Third");
    reading("main", 40);
    const summary = accountSummary();
    expect(summary.accounts.map((a) => a.name)).toEqual([
      "Main",
      "Second",
      "Third",
    ]);
    expect(summary.accounts[0].windows[0]).toMatchObject({ pct: 40 });
    expect(JSON.stringify(summary)).not.toMatch(/vault-a|svc-test|item-test/);
  });

  it("keeps only the fields it shows, checked", () => {
    expect(
      readSummary({
        accounts: [
          {
            name: "A\u0000",
            enabled: "yes",
            secret: "s",
            windows: [{ window: "other", pct: 1 }],
          },
        ],
        events: null,
      })
    ).toEqual({
      accounts: [{ name: "A", enabled: false, windows: [] }],
      events: [],
    });
  });

  it("says when that machine is too old or away", async () => {
    const peer = await fakePeer("tok");
    const host = linkedHost(peer.url, "tok");
    cleanups.push(peer.close, host.remove);
    const [old] = await linkedAccounts();
    expect(old.problem).toMatch(/Update AgentOS/);
    peer.routes["/api/accounts/summary"] = () => ({
      accounts: [{ name: "Main", enabled: true, windows: [] }],
      events: [],
    });
    const [now] = await linkedAccounts();
    expect(now.accounts.map((a) => a.name)).toEqual(["Main"]);
  });

  it("may read the summary, and change no account", () => {
    expect(matchPeerRoute("GET", "/api/accounts/summary").ok).toBe(true);
    expect(matchPeerRoute("GET", "/api/accounts").ok).toBe(false);
    expect(matchPeerRoute("POST", "/api/accounts").ok).toBe(false);
    expect(matchPeerRoute("PATCH", "/api/accounts/a-1").ok).toBe(false);
  });
});
