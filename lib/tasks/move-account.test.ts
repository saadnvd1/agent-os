import fs from "fs";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const WT_ROOT = vi.hoisted(
  () =>
    `${process.env.TMPDIR || "/tmp"}/aos-acct-wt-${process.pid}-${Date.now()}`
);
vi.mock("../worktrees", async (orig) => ({
  ...(await orig<typeof import("../worktrees")>()),
  WORKTREES_DIR: WT_ROOT,
}));
vi.mock("../env-setup", () => ({ setupWorktree: vi.fn(async () => ({})) }));
vi.mock("../agents/launch", () => ({ launchClaude: vi.fn(async () => {}) }));
vi.mock("../project-config/database", async (orig) => ({
  ...(await orig<typeof import("../project-config/database")>()),
  dropSessionDatabase: vi.fn(async () => {}),
}));

import { db } from "../db";
import { launchClaude } from "../agents/launch";
import { sessionAccount } from "../accounts/resolve";
import { accountState, holdSession } from "../accounts/session-state";
import { removeAccount, updateAccount } from "../accounts/store";
import { resetAccounts, secondAccount } from "../accounts/testing";
import { exportTask, markMoved } from "./move";
import { importTask } from "./import";
import { row, seedTask, setupMoveRepo, type MoveFixture } from "./move-testing";

let f: MoveFixture;
beforeAll(() => {
  f = setupMoveRepo();
});
afterAll(() => {
  f.restore();
  fs.rmSync(WT_ROOT, { recursive: true, force: true });
});
beforeEach(() => {
  resetAccounts();
  vi.mocked(launchClaude).mockReset();
});

const onSecond = (id: string) => {
  const account = secondAccount();
  db.prepare(
    `INSERT INTO session_home_accounts (session_id, account_id) VALUES (?, ?)`
  ).run(id, account.id);
  return account;
};

describe("a task's account across machines", () => {
  it("goes by name only, and comes back onto the same account", async () => {
    const { id } = await seedTask(f, WT_ROOT, "feature/acct");
    const account = onSecond(id);
    const bundle = await exportTask(id, "box");
    expect(bundle.homeAccount).toBe("Second");
    expect(JSON.stringify(bundle)).not.toMatch(/vault-a|Second token/);
    markMoved(id, "box");
    const arrived = await importTask(bundle);
    expect(sessionAccount(arrived).id).toBe(account.id);
  });

  it("drops the wait it had here once the move lands, not before", async () => {
    const { id } = await seedTask(f, WT_ROOT, "feature/acct-held");
    holdSession(id, { kind: "full", until: null, reason: "full" });
    await exportTask(id, "box");
    expect(accountState(id)?.holdKind).toBe("full");
    markMoved(id, "box");
    expect(accountState(id)).toBeNull();
  });

  it("says nothing for a task on main", async () => {
    const { id } = await seedTask(f, WT_ROOT, "feature/acct-main");
    expect((await exportTask(id, "box")).homeAccount).toBeUndefined();
  });

  it.each([
    ["missing", () => {}, /no Claude account/],
    [
      "turned off",
      () => updateAccount(secondAccount().id, { enabled: false }),
      /turned off/,
    ],
  ])("is refused before anything is made when it's %s", async (_, set, why) => {
    const { id } = await seedTask(f, WT_ROOT, `feature/acct-${_.length}`);
    const account = onSecond(id);
    const bundle = await exportTask(id, "box");
    markMoved(id, "box");
    db.prepare(`DELETE FROM session_home_accounts`).run();
    removeAccount(account.id);
    set();
    const count = () =>
      db.prepare(`SELECT COUNT(*) AS n FROM sessions`).get() as { n: number };
    const before = count();
    await expect(importTask(bundle)).rejects.toThrow(why);
    expect(count()).toEqual(before);
    expect(row(id).task_status).not.toBe("running");
    expect(launchClaude).not.toHaveBeenCalled();
  });
});
