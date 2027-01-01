import { db } from "../db";
import { queueEvent } from "../orchestrator/events";
import { addNote } from "../orchestrator/notes";
import { untrusted } from "../orchestrator/untrusted";
import { markAllStatusDirty } from "../status/dirty";
import { expandHome } from "../tasks/session";
import type { BeforeActing, Held } from "./types";

export interface ProjectRef {
  id: string;
  name: string;
  working_directory: string;
  host_id: string | null;
  workspace_id: string | null;
}

interface Row {
  project_id: string;
  setting: string | null;
  held_since: string | null;
  held_reason: string | null;
}

const PROJECT =
  "SELECT id, name, working_directory, host_id, workspace_id FROM projects";

export const projectRef = (id: string): ProjectRef | null =>
  (db.prepare(`${PROJECT} WHERE id = ?`).get(id) as ProjectRef) ?? null;

export const workspaceProjects = (workspaceId: string): ProjectRef[] =>
  db
    .prepare(`${PROJECT} WHERE workspace_id = ?`)
    .all(workspaceId) as ProjectRef[];

const rowOf = (projectId: string): Row | undefined =>
  db
    .prepare(`SELECT * FROM project_before_acting WHERE project_id = ?`)
    .get(projectId) as Row | undefined;

// The setting as last read, which a broken agentos.json doesn't erase.
export function lastSetting(projectId: string): BeforeActing | null {
  const raw = rowOf(projectId)?.setting;
  return raw ? (JSON.parse(raw) as BeforeActing) : null;
}

function tell(project: ProjectRef, key: string, line: string): void {
  if (project.workspace_id)
    queueEvent(project.workspace_id, `${key}:${project.id}`, null, line);
}

// The setting as read from origin now; null when it's gone. One event when it
// appears, changes or disappears.
export function noteSetting(
  project: ProjectRef,
  setting: BeforeActing | null
): void {
  const before = rowOf(project.id);
  const next = setting ? JSON.stringify(setting) : null;
  if ((before?.setting ?? null) === next) return;
  if (!next) {
    record(project, null, "");
    db.prepare(`DELETE FROM project_before_acting WHERE project_id = ?`).run(
      project.id
    );
    tell(
      project,
      "before-setting",
      `${project.name} no longer has a before_acting command on its default branch.`
    );
    return;
  }
  db.prepare(
    `INSERT INTO project_before_acting (project_id, setting) VALUES (?, ?)
     ON CONFLICT(project_id) DO UPDATE SET setting = excluded.setting`
  ).run(project.id, next);
  tell(
    project,
    "before-setting",
    `${project.name}'s before_acting command on its default branch ${before?.setting ? "changed" : "is new"}: ${untrusted("agentos.json", setting!.run.join(" "))}${setting!.for === "workspace" ? ", for the whole workspace" : ""}.`
  );
}

const ago = (since: string) => {
  const mins = Math.max(
    1,
    Math.round((Date.now() - Date.parse(since)) / 60000)
  );
  return mins < 60 ? `${mins}m` : `${Math.round(mins / 60)}h`;
};

// The latest answer: a reason holds, null clears. Events only when a hold
// starts or ends, never for an action or a changed reason.
export function record(
  project: ProjectRef,
  reason: string | null,
  what: string
): void {
  const row = rowOf(project.id);
  const since = row?.held_since ?? null;
  if (reason === null && !since) return;
  db.prepare(
    `INSERT INTO project_before_acting (project_id, held_since, held_reason)
     VALUES (?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET
       held_since = excluded.held_since, held_reason = excluded.held_reason`
  ).run(
    project.id,
    reason === null ? null : (since ?? new Date().toISOString()),
    reason
  );
  if ((reason === null) === !since) return;
  markAllStatusDirty();
  if (reason !== null)
    return tell(
      project,
      "before-held",
      `${project.name} said no to acting, first for ${what}: ${untrusted("before_acting", reason)}. Its merges, queued starts and schedules wait; AgentOS asks again every minute.`
    );
  // A hold the orchestrator never heard of needs no "clear" either.
  const unsent = db
    .prepare(
      `DELETE FROM orchestrator_events
       WHERE workspace_id = ? AND key = ? AND delivered_at IS NULL`
    )
    .run(project.workspace_id, `once:before-held:${project.id}`).changes;
  if (!unsent)
    tell(
      project,
      "before-clear",
      `${project.name} says yes again after ${ago(since!)}. Armed merges and the queue go on; call sign_off again for anything you signed off.`
    );
}

// The hold on an action for this project (or a workspace's own, with no
// project), as stored: its own command's, then any that speak for the
// workspace. No process runs.
export function heldFor(
  projectId: string | null,
  workspaceId?: string | null
): Held | null {
  const workspace =
    workspaceId ?? (projectId ? projectRef(projectId)?.workspace_id : null);
  const row = db
    .prepare(
      `SELECT b.project_id, p.name, b.held_reason FROM project_before_acting b
       JOIN projects p ON p.id = b.project_id
       WHERE b.held_since IS NOT NULL AND (b.project_id = ? OR
         (p.workspace_id = ? AND json_extract(b.setting, '$.for') = 'workspace'))
       ORDER BY b.project_id = ? DESC, p.name LIMIT 1`
    )
    .get(projectId, workspace ?? null, projectId) as
    { project_id: string; name: string; held_reason: string } | undefined;
  return row
    ? { projectId: row.project_id, name: row.name, reason: row.held_reason }
    : null;
}

// Whether any command is known to speak for this project or workspace.
export function hasCommand(
  projectId: string | null,
  workspaceId?: string | null
): boolean {
  const workspace =
    workspaceId ?? (projectId ? projectRef(projectId)?.workspace_id : null);
  return !!db
    .prepare(
      `SELECT 1 FROM project_before_acting b JOIN projects p ON p.id = b.project_id
       WHERE b.setting IS NOT NULL AND (b.project_id = ? OR
         (p.workspace_id = ? AND json_extract(b.setting, '$.for') = 'workspace'))`
    )
    .get(projectId, workspace ?? null);
}

export function heldProjects(): ProjectRef[] {
  return db
    .prepare(
      `${PROJECT} WHERE id IN
         (SELECT project_id FROM project_before_acting WHERE held_since IS NOT NULL)`
    )
    .all() as ProjectRef[];
}

// A person acted by hand over a "no": kept in the workspace's log.
export function wentAhead(
  projectId: string | null,
  what: string,
  workspaceId?: string | null
): void {
  const workspace =
    workspaceId ?? (projectId ? projectRef(projectId)?.workspace_id : null);
  const held = heldFor(projectId, workspace);
  if (held && workspace)
    addNote(
      workspace,
      `A person went ahead with ${what} although ${held.name} said no: ${untrusted("before_acting", held.reason)}`
    );
}

// Which of a PR's files are part of a before_acting command for the checkout
// at `repo`: changing them changes who may act.
export function commandFiles(
  repo: string,
  files: { path: string }[]
): { path: string; why: string }[] {
  const pinned = (
    db
      .prepare(
        `SELECT p.working_directory, b.setting FROM project_before_acting b
         JOIN projects p ON p.id = b.project_id WHERE b.setting IS NOT NULL`
      )
      .all() as { working_directory: string; setting: string }[]
  )
    .filter((r) => expandHome(r.working_directory) === repo)
    .flatMap((r) => (JSON.parse(r.setting) as BeforeActing).files)
    .map((f) => f.replace(/^\.\//, "").replace(/\/+$/, ""));
  return files
    .filter((f) =>
      pinned.some((p) => f.path === p || f.path.startsWith(`${p}/`))
    )
    .map((f) => ({ path: f.path, why: "the before_acting command" }));
}

// A line for each project of the workspace that says no, for the
// orchestrator.
export function heldSummary(workspaceId: string): string {
  return workspaceProjects(workspaceId)
    .flatMap((p) => {
      const row = rowOf(p.id);
      return row?.held_since
        ? [
            `Held by before_acting: ${p.name} says no (${untrusted("before_acting", row.held_reason ?? "")}), for ${ago(row.held_since)}.`,
          ]
        : [];
    })
    .join("\n");
}
