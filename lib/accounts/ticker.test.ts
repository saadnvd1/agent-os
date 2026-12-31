import { randomUUID } from "crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import { chatHold, isHeld, isTaskHeld } from "../chat/hold";
import { claimNext, enqueue } from "../chat/queued";
import { afterRefusal } from "../chat/continue";
import { statusOf } from "../orchestrator/facts";
import { accountForStart } from "./for-session";
import { recentFills } from "./fills";
import { REFUSAL_FALLBACK_MS } from "./refusals";
import { standingOf } from "./standing";
import { getSessionRow } from "./session";
import {
  accountState,
  holdSession,
  setMoving,
  accountPending,
} from "./session-state";
import { recordAccountStart } from "./starts";
import { reading, resetAccounts, secondAccount } from "./testing";
import { accountTick, RELEASES_PER_TICK } from "./ticker";

const HOUR = 3_600_000;
// Token-shaped, built at run time so no secret scanner sees one.
const fakeToken = () => ["sk", "ant", "oat01", "x".repeat(40)].join("-");

function session(): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, agent_type, view) VALUES (?, 'chat', ?, '/tmp', 'claude', 'chat')`
  ).run(id, `claude-${id}`);
  return id;
}

// Refused with no account to go to.
function held(id: string, resetsAt: number): void {
  afterRefusal({
    sessionId: id,
    accountId: "main",
    home: "main",
    family: null,
    refusal: { scope: "all", window: "seven_day", resetsAt },
    messageId: "user-1",
    didWork: true,
    noContinue: false,
  });
}

const tick = async (now?: number, running: string[] = []) => {
  const released: string[] = [];
  await accountTick(
    {
      release: async (id) => void released.push(id),
      running: () => running,
    },
    now
  );
  return released;
};

describe("sessions held for an account", () => {
  beforeEach(resetAccounts);

  it("holds through a restart, then resumes once after the reset", async () => {
    const id = session();
    const resetsAt = Date.now() + HOUR;
    held(id, resetsAt);
    enqueue(id, { id: "user-2", text: "later" });
    // Everything the hold needs is in SQLite.
    expect(accountState(id)).toMatchObject({
      holdKind: "full",
      holdUntil: resetsAt,
    });
    expect(chatHold(id)).toMatch(/resumes by itself/);
    expect(claimNext(id)).toBeNull();
    expect(await tick()).toEqual([]);
    expect(accountState(id)?.holdKind).toBe("full");

    expect(await tick(resetsAt + 1000)).toEqual([id]);
    expect(chatHold(id)).toBeNull();
    expect(claimNext(id)?.id).toBe("user-continue-user-1");
    expect(claimNext(id)?.id).toBe("user-2");
    expect(await tick(resetsAt + 2000)).toEqual([]);
  });

  it("leaves a refused continue until its reset, whoever has room", async () => {
    const id = session();
    holdSession(id, {
      kind: "refused",
      until: Date.now() + HOUR,
      reason: "full",
    });
    expect(await tick()).toEqual([]);
    expect(await tick(Date.now() + HOUR + 1)).toEqual([id]);
  });

  it("releases a few per tick", async () => {
    const ids = Array.from({ length: 8 }, session);
    for (const id of ids)
      holdSession(id, { kind: "full", until: null, reason: "full" });
    expect(await tick()).toHaveLength(RELEASES_PER_TICK);
    expect(await tick()).toHaveLength(RELEASES_PER_TICK);
    expect(await tick()).toHaveLength(2);
  });

  it("finishes a move whose worker is gone, not one still leaving", async () => {
    const id = session();
    setMoving(id, true);
    expect(await tick(undefined, [id])).toEqual([]);
    expect(isHeld(id)).toBe(true);
    expect(await tick()).toEqual([id]);
    expect(isHeld(id)).toBe(false);
  });

  it("retries a start that failed, backing off, and says why", async () => {
    const id = session();
    setMoving(id, true);
    const failing = (now: number) =>
      accountTick(
        {
          release: async () => {
            throw new Error("token unreadable");
          },
          running: () => [],
        },
        now
      );
    const now = Date.now();
    await failing(now);
    expect(accountState(id)).toMatchObject({
      holdKind: "retry",
      holdUntil: now + 30_000,
      resumeTries: 1,
    });
    expect(chatHold(id)).toMatch(/couldn't start: token unreadable/);
    expect(await tick(now + 10_000)).toEqual([]);
    await failing(now + 30_000);
    expect(accountState(id)).toMatchObject({
      holdUntil: now + 90_000,
      resumeTries: 2,
    });
    expect(await tick(now + 90_000)).toEqual([id]);
    expect(accountState(id)).toMatchObject({ holdKind: null, resumeTries: 0 });
  });

  it("never borrows another window's reset for a refusal", () => {
    const other = secondAccount().id;
    reading(other, 100);
    reading("main", 40, { hours: 100 });
    const id = session();
    const now = Date.now();
    afterRefusal(
      {
        sessionId: id,
        accountId: "main",
        home: "main",
        family: null,
        refusal: { scope: "all", window: "five_hour", resetsAt: null },
        messageId: null,
        didWork: true,
        noContinue: false,
      },
      now
    );
    expect(accountState(id)?.holdUntil).toBe(now + REFUSAL_FALLBACK_MS);
    expect(standingOf("main", null, now + HOUR).fullUntil).toBeNull();
  });

  it("forgets one that left Claude", async () => {
    const id = session();
    held(id, Date.now() + HOUR);
    db.prepare(`UPDATE sessions SET agent_type = 'codex' WHERE id = ?`).run(id);
    await tick();
    expect(accountState(id)).toBeNull();
  });

  it("reads as busy, not idle, and doesn't count as a pause", async () => {
    const id = session();
    held(id, Date.now() + HOUR);
    expect(accountPending(id)).toBe(true);
    expect(isTaskHeld(id)).toBe(false);
    expect((await statusOf(getSessionRow(id)!)).status).toBe("running");
  });

  it("starts the next process elsewhere, and counts the move", async () => {
    const other = secondAccount().id;
    const id = session();
    recordAccountStart(id, "main", "chat");
    reading("main", 97);
    reading(other, 5);
    const { account, env } = await accountForStart(
      getSessionRow(id)!,
      async () => fakeToken()
    );
    expect(account.id).toBe(other);
    expect(Object.keys(env)).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(recentFills()).toEqual([
      expect.objectContaining({ accountId: "main", moved: 1, held: 0 }),
    ]);
  });

  it("stays home when the other account's token can't be read", async () => {
    const other = secondAccount().id;
    reading("main", 97);
    reading(other, 5);
    const id = session();
    const { account } = await accountForStart(getSessionRow(id)!, async () => {
      throw new Error("no such entry");
    });
    expect(account.id).toBe("main");
    // Left alone for a while, so the worker doesn't try to move there again.
    expect((await accountForStart(getSessionRow(id)!)).account.id).toBe("main");
  });
});
