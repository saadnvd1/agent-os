/**
 * What an orchestrator's acting tools may touch: only its own workspace's
 * projects, sessions and tasks. Every lookup here refuses a target
 * anywhere else, by saying it isn't in this workspace.
 */

import { db, type Project, type Session } from "../db";
import { getWorkspace } from "../workspaces";
import { workspaceProjects } from "./brief";
import { findWorkspaceSession } from "./read";

const lower = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

function workspaceName(workspaceId: string): string {
  return getWorkspace(workspaceId)?.name ?? "this workspace";
}

// A project of this workspace by name or id.
export function workspaceProject(workspaceId: string, ref: string): Project {
  const r = lower(ref);
  if (!r) throw new Error("Say which project");
  const projects = workspaceProjects(workspaceId);
  const byName = projects.filter((p) => p.id === ref || lower(p.name) === r);
  const matches = byName;
  if (matches.length === 1) return matches[0];
  if (matches.length > 1)
    throw new Error(`"${ref}" matches ${matches.length} projects; use the id`);
  const names = projects.map((p) => p.name).join(", ") || "none";
  throw new Error(
    `No project "${ref}" in ${workspaceName(workspaceId)} (its projects: ${names}). The orchestrator acts only inside its workspace.`
  );
}

// A PR given as 12, #12 or a pull URL.
export function prNumberOf(ref: string): number | null {
  const m = /^#?(\d+)$/.exec(ref.trim()) ?? /\/pull\/(\d+)/.exec(ref);
  return m ? Number(m[1]) : null;
}

// A task of this workspace by session ref, or by its PR.
export function workspaceTask(
  workspaceId: string,
  ref: string
): Session & { project_name: string } {
  const pr = prNumberOf(ref);
  if (pr !== null) {
    const rows = db
      .prepare(
        `SELECT s.*, p.name AS project_name FROM session_rows s
         JOIN projects p ON p.id = s.project_id
         WHERE p.workspace_id = ? AND s.pr_number = ? AND s.task_status IS NOT NULL
         ORDER BY s.created_at DESC`
      )
      .all(workspaceId, pr) as (Session & { project_name: string })[];
    if (rows.length === 1) return rows[0];
    if (rows.length > 1)
      throw new Error(
        `PR #${pr} is a task in ${rows.length} projects here; name the task`
      );
  }
  const session = findWorkspaceSession(workspaceId, ref);
  if (!session.task_status)
    throw new Error(`${session.name} is a session, not a task`);
  return session;
}
