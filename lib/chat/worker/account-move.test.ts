import { randomUUID } from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, type Session } from "@/lib/db";
import { accountState } from "@/lib/accounts/session-state";
import { setSpillEnabled } from "@/lib/accounts/spill";
import { recentFills } from "@/lib/accounts/fills";
import { updateAccount } from "@/lib/accounts/store";
import { reading, resetAccounts, secondAccount } from "@/lib/accounts/testing";
import { CONTINUE_PREFIX } from "../continue";
import type { ChatConversation } from "../driver";
import type { DriverEvent, LimitRefusal } from "../events";
import { chatHold } from "../hold";
import { InputQueue } from "../queue";
import { claimNext, enqueue, listQueue, MAX_QUEUED } from "../queued";
import type { RoleExtras } from "./extras";

function fakeConversation() {
  const events = new InputQueue<DriverEvent>();
  return {
    send: vi.fn((_text: string) => "checkpoint"),
    interrupt: vi.fn(async () => {}),
    setModel: vi.fn(async () => {}),
    setAccess: vi.fn(async () => {}),
    setPlan: vi.fn(async () => {}),
    respond: vi.fn(),
    stopTask: vi.fn(async () => {}),
    undo: vi.fn(),
    close: vi.fn(() => events.end()),
    events,
  } satisfies ChatConversation;
}

let current: ReturnType<typeof fakeConversation>;
vi.mock("../drivers", () => ({
  chatDriverFor: () => ({ id: "fake", atRest: true, start: () => current }),
}));

const tick = () => new Promise((r) => setTimeout(r, 0));

function newSession(): string {
  const id = randomUUID();
  getDb()
    .prepare(
      `INSERT INTO sessions (id, name, tmux_name, working_directory) VALUES (?, 'chat', ?, '/tmp')`
    )
    .run(id, `claude-${id}`);
  return id;
}

async function startWorker(accountId: string | undefined, id = newSession()) {
  const { ChatHost } = await import("./host");
  const session = getDb()
    .prepare(`SELECT * FROM session_rows WHERE id = ?`)
    .get(id) as Session;
  current = fakeConversation();
  const conversation = current;
  const extras: RoleExtras = accountId ? { accountId } : {};
  const host = new ChatHost(session, () => {}, extras);
  const sent = () => conversation.send.mock.calls.map((c) => c[0]);
  const push = async (...events: DriverEvent[]) => {
    for (const e of events) conversation.events.push(e);
    await tick();
    await tick();
  };
  const send = (text: string) =>
    host.handle({ type: "send", id: `user-${text}`, text, queue: true });
  return { id, host, conversation, sent, push, send };
}

type Worker = Awaited<ReturnType<typeof startWorker>>;

const start: DriverEvent = { type: "turn_start" };
const done = (): DriverEvent[] => [
  {
    type: "item",
    item: { id: randomUUID(), kind: "turn_end", createdAt: Date.now() },
  },
  { type: "state", state: "idle" },
  { type: "at_rest" },
];
const didWork: DriverEvent = {
  type: "item",
  item: {
    id: "tool-1",
    kind: "tool",
    name: "Bash",
    status: "done",
    createdAt: 1,
  } as never,
};
const task = (status: "running" | "completed"): DriverEvent => ({
  type: "item",
  item: {
    id: "task-1",
    kind: "task",
    taskId: "t1",
    description: "npm run build",
    status,
    createdAt: 1,
  },
});
const refused: LimitRefusal = {
  scope: "all",
  window: "seven_day",
  resetsAt: Date.now() + 3_600_000,
};
const refuse = async (w: Worker, ...before: DriverEvent[]) =>
  w.push(start, ...before, { type: "limit_refused", ...refused }, ...done());

const closed = (w: Worker) => w.conversation.close.mock.calls.length > 0;
const queued = (id: string) => listQueue(id).map((m) => m.text);

describe("moving a chat between accounts", () => {
  let other: string;
  beforeEach(() => {
    resetAccounts();
    other = secondAccount().id;
    reading("main", 10);
    reading(other, 10);
  });

  it("moves at a turn's end once near the limit, never during one", async () => {
    const w = await startWorker("main");
    await w.send("one");
    reading("main", 96);
    await w.push(start);
    await w.send("two");
    expect(closed(w)).toBe(false);
    await w.push(...done());
    expect(closed(w)).toBe(true);
    // What was queued waits for the next worker.
    expect(queued(w.id)).toEqual(["two"]);
    expect(accountState(w.id)?.moving).toBe(true);
    const next = await startWorker(other, w.id);
    await next.host.handle({ type: "drain" });
    expect(next.sent()).toEqual(["two"]);
    expect(accountState(w.id)?.moving).toBe(false);
  });

  it("moves before sending to an idle worker that is near", async () => {
    const w = await startWorker("main");
    reading("main", 96);
    await w.send("one");
    expect(w.sent()).toEqual([]);
    expect(closed(w)).toBe(true);
    expect(queued(w.id)).toEqual(["one"]);
  });

  it("stays with nowhere to go, the switches off, or another provider", async () => {
    const stays = async (accountId: string | undefined) => {
      const w = await startWorker(accountId);
      await w.send("one");
      await w.push(start, ...done());
      await w.send("two");
      expect(closed(w)).toBe(false);
      expect(w.sent()).toEqual(["one", "two"]);
    };
    reading("main", 96);
    reading(other, 97);
    await stays("main");
    reading(other, 10, { hours: 50 });
    setSpillEnabled(false);
    await stays("main");
    setSpillEnabled(true);
    updateAccount("main", { spill: false });
    await stays("main");
    updateAccount("main", { spill: true });
    await stays(undefined);
  });

  it("waits for background work, and moves when it ends", async () => {
    const w = await startWorker("main");
    await w.send("one");
    reading("main", 96);
    await w.push(start, task("running"), ...done());
    expect(closed(w)).toBe(false);
    expect(accountState(w.id)?.waitSince).toBeTruthy();
    await w.push(task("completed"));
    await w.push(start, ...done());
    expect(closed(w)).toBe(true);
  });

  it("stays when the wait runs out, until a turn is refused", async () => {
    const w = await startWorker("main");
    await w.send("one");
    reading("main", 96);
    await w.push(start, task("running"), ...done());
    getDb()
      .prepare(`UPDATE session_accounts SET wait_since = ?`)
      .run(Date.now() - 31 * 60_000);
    await w.send("two");
    await w.push(start, ...done());
    expect(closed(w)).toBe(false);
    expect(w.sent()).toEqual(["one", "two"]);
    await w.send("three");
    await refuse(w);
    expect(closed(w)).toBe(true);
    expect(listQueue(w.id)[0].text).toContain("npm run build");
  });

  it("continues once on another account, never resending the message", async () => {
    const w = await startWorker("main");
    await w.send("build it");
    await w.push(start);
    await w.send("then this");
    await w.push(didWork, { type: "limit_refused", ...refused }, ...done());
    expect(closed(w)).toBe(true);
    const queue = listQueue(w.id);
    expect(queue[0]).toMatchObject({ id: `${CONTINUE_PREFIX}user-build it` });
    expect(queue.map((m) => m.text).slice(1)).toEqual(["then this"]);
    const next = await startWorker(other, w.id);
    await next.host.handle({ type: "drain" });
    await next.push(start, ...done());
    expect(next.sent()).toEqual([queue[0].text, "then this"]);
    expect(recentFills()).toEqual([]);
  });

  it("holds when the continue is refused too", async () => {
    const w = await startWorker("main");
    await w.send("build it");
    await refuse(w, didWork);
    const next = await startWorker(other, w.id);
    await next.host.handle({ type: "drain" });
    await refuse(next);
    expect(accountState(w.id)?.holdKind).toBeTruthy();
    expect(chatHold(w.id)).toMatch(/usage limit\. It resumes by itself/);
    expect(claimNext(w.id)).toBeNull();
    expect(listQueue(w.id)).toHaveLength(1);
    await next.send("later");
    expect(queued(w.id).at(-1)).toBe("later");
  });

  it("puts the continue ahead of a full queue", async () => {
    const w = await startWorker("main");
    await w.send("build it");
    await w.push(start);
    for (let i = 0; i < MAX_QUEUED; i++)
      enqueue(w.id, { id: `q${i}`, text: `q${i}` });
    await refuse(w, didWork);
    const queue = listQueue(w.id);
    expect(queue).toHaveLength(MAX_QUEUED + 1);
    expect(queue[0].id.startsWith(CONTINUE_PREFIX)).toBe(true);
    expect(queue[1].text).toBe("q0");
  });

  it("queues one continue however many turns are refused", async () => {
    reading(other, 100);
    const w = await startWorker("main");
    await refuse(w, didWork);
    await new Promise((r) => setTimeout(r, 5));
    await refuse(w, didWork);
    expect(
      listQueue(w.id).filter((m) => m.id.startsWith(CONTINUE_PREFIX))
    ).toHaveLength(1);
  });

  it("survives a refusal it can't record", async () => {
    const w = await startWorker("main");
    await w.send("one");
    getDb().exec(`ALTER TABLE account_refusals RENAME TO refusals_away`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await refuse(w);
      expect(log).toHaveBeenCalled();
    } finally {
      getDb().exec(`ALTER TABLE refusals_away RENAME TO account_refusals`);
      log.mockRestore();
    }
    await w.send("two");
    expect(w.sent()).toEqual(["one", "two"]);
  });

  it("interrupts an agent waiting out the limit itself", async () => {
    const w = await startWorker("main");
    await w.send("one");
    await w.push(start, {
      type: "limit_refused",
      ...refused,
      waiting: true,
    });
    expect(w.conversation.interrupt).toHaveBeenCalled();
  });

  it("counts many sessions refused at once as one event", async () => {
    reading(other, 100);
    for (let i = 0; i < 30; i++) {
      const w = await startWorker("main");
      await w.send("go");
      await refuse(w);
      expect(accountState(w.id)?.holdKind).toBe("full");
    }
    expect(recentFills()).toEqual([
      expect.objectContaining({ accountId: "main", held: 30, moved: 0 }),
    ]);
  });
});
