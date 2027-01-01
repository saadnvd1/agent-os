import { db } from "../db";
import type { Ask } from "../before-acting/askProject";
import type { Schedule } from "./store";

// Whose before_acting command a run asks: its project's, else the project of
// the session it messages, else only the workspace-wide ones.
export function scheduleAsk(schedule: Schedule): Ask {
  const target = schedule.target_session_id
    ? (db
        .prepare(`SELECT project_id FROM session_rows WHERE id = ?`)
        .get(schedule.target_session_id) as
        { project_id: string | null } | undefined)
    : undefined;
  return {
    projectId: schedule.project_id ?? target?.project_id ?? null,
    workspaceId: schedule.workspace_id,
    what: "a scheduled run",
    fresh: true,
  };
}
