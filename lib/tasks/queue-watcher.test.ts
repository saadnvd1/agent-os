import { afterEach, describe, expect, it, vi } from "vitest";

const { recoverQueue, tickQueue } = vi.hoisted(() => ({
  recoverQueue: vi.fn(),
  tickQueue: vi.fn(async (): Promise<void> => {}),
}));
vi.mock("./queue", () => ({ recoverQueue, tickQueue }));

import { startQueueWatcher, stopQueueWatcher } from "./queue-watcher";

afterEach(() => {
  stopQueueWatcher();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("queue watcher", () => {
  it("recovers the queue and ticks once at boot, then every minute", () => {
    vi.useFakeTimers();
    startQueueWatcher();
    expect(recoverQueue).toHaveBeenCalledTimes(1);
    expect(tickQueue).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(tickQueue).toHaveBeenCalledTimes(2);
  });

  it("starts only once", () => {
    vi.useFakeTimers();
    startQueueWatcher();
    startQueueWatcher();
    expect(recoverQueue).toHaveBeenCalledTimes(1);
  });

  it("keeps ticking after a failed tick", async () => {
    vi.useFakeTimers();
    tickQueue.mockRejectedValueOnce(new Error("boom"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    startQueueWatcher();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tickQueue).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
