import { db } from "../db";
import { askSoon } from "./askProject";
import { heldProjects } from "./holds";

// The queue's minute: asks for every project with queued work, and again for
// each that said no, so a hold also ends when nothing is waiting on it.
export async function refreshHolds(): Promise<void> {
  const queued = db
    .prepare(
      `SELECT DISTINCT project_id FROM task_queue WHERE status = 'queued'`
    )
    .all() as { project_id: string }[];
  const ids = new Set([
    ...queued.map((r) => r.project_id),
    ...heldProjects().map((p) => p.id),
  ]);
  await Promise.all(
    [...ids].map((projectId) =>
      askSoon({ projectId, what: "a queued start" }).catch((error: unknown) =>
        console.error("before_acting couldn't be asked:", error)
      )
    )
  );
}
