// The queue's heartbeat: once a minute, and once at boot after recovering
// anything a restart cut short. Other nudges (a task finishing, load easing)
// start the queue sooner; this one is the backstop.

import { recoverQueue, tickQueue } from "./queue";

const EVERY = 60_000;
let timer: NodeJS.Timeout | null = null;

export async function tickQueueSafely(): Promise<void> {
  await tickQueue().catch((error: unknown) =>
    console.error("[queue] tick:", error)
  );
}

export function startQueueWatcher(): void {
  if (timer) return;
  recoverQueue();
  timer = setInterval(() => void tickQueueSafely(), EVERY);
  timer.unref();
  void tickQueueSafely();
}

export function stopQueueWatcher(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
