import type { WorkerEvent } from "./protocol";

export const IDLE_EXIT_MS = 30 * 60 * 1000;

// Closes a worker that has rested for IDLE_EXIT_MS. Background work lives in
// the agent and would be killed with it, so while any runs the worker stays,
// and the wait starts over when a background task changes.
export function idleExit(host: {
  readonly state: string;
  readonly hasBackgroundWork: boolean;
  close(): void;
}) {
  let timer: NodeJS.Timeout | undefined;
  function arm(): void {
    clearTimeout(timer);
    if (host.state !== "idle") return;
    timer = setTimeout(
      () => (host.hasBackgroundWork ? arm() : host.close()),
      IDLE_EXIT_MS
    );
  }
  return {
    arm,
    onEvent(e: WorkerEvent): void {
      if (e.type === "state" || (e.type === "item" && e.item.kind === "task"))
        arm();
    },
  };
}
