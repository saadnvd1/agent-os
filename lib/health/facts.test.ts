import { randomUUID } from "crypto";
import { expect, it, vi } from "vitest";
import { saveItem } from "../chat/store";
import { ensureOrchestrator } from "../orchestrator/home";
import { createWorkspace } from "../workspaces";
import { runningBgTasks } from "./facts";
import { MIN } from "./types";

const workers = vi.hoisted(() => ({ running: [] as string[] }));
vi.mock("../chat/worker/client", async (original) => ({
  ...(await original<typeof import("../chat/worker/client")>()),
  runningWorkers: () => workers.running,
}));

it("an orchestrator's own background job belongs to its workspace", () => {
  const w = createWorkspace(`ws-${randomUUID()}`);
  const o = ensureOrchestrator(w.id);
  workers.running = [o.id];
  const now = Date.now();
  saveItem(o.id, {
    id: "task-1",
    kind: "task",
    taskId: "t1",
    description: "Wait for the full browser tests",
    status: "running",
    createdAt: now - 50 * MIN,
  });
  expect(runningBgTasks(now, 45 * MIN)).toMatchObject([
    { sessionId: o.id, taskId: "t1", workspaceId: w.id },
  ]);
});
