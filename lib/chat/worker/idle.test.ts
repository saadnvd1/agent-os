import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDLE_EXIT_MS, idleExit } from "./idle";
import type { WorkerEvent } from "./protocol";

const taskEvent = (status: "running" | "completed"): WorkerEvent => ({
  type: "item",
  item: {
    id: "task-1",
    kind: "task",
    taskId: "t1",
    description: "subagent",
    status,
    createdAt: 1,
  },
});

describe("idleExit", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const fakeHost = () => ({
    state: "idle",
    hasBackgroundWork: false,
    close: vi.fn(),
  });

  it("closes an idle worker after the limit, never one mid-turn", () => {
    const host = fakeHost();
    const idle = idleExit(host);
    idle.arm();
    vi.advanceTimersByTime(IDLE_EXIT_MS - 1);
    host.state = "running";
    idle.onEvent({ type: "state", state: "running" });
    vi.advanceTimersByTime(IDLE_EXIT_MS * 2);
    expect(host.close).not.toHaveBeenCalled();
    host.state = "idle";
    idle.onEvent({ type: "state", state: "idle" });
    vi.advanceTimersByTime(IDLE_EXIT_MS);
    expect(host.close).toHaveBeenCalledOnce();
  });

  it("stays while background work runs, and waits the full limit after it ends", () => {
    const host = { ...fakeHost(), hasBackgroundWork: true };
    const idle = idleExit(host);
    idle.arm();
    vi.advanceTimersByTime(IDLE_EXIT_MS * 3 - 1);
    expect(host.close).not.toHaveBeenCalled();
    host.hasBackgroundWork = false;
    idle.onEvent(taskEvent("completed"));
    vi.advanceTimersByTime(IDLE_EXIT_MS - 1);
    expect(host.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(host.close).toHaveBeenCalledOnce();
  });
});
