/**
 * The linking machine's picture of what a linked one runs, and which of it a
 * local session may address: a remote project maps to a local one by
 * repository, then by folder, and the sender's workspace (or project) must
 * hold it. The other machine's workspaces are never consulted.
 */

import { db, type Session } from "../../db";
import {
  cleanRemoteText,
  linkedHostIds,
  hostLink,
} from "../../hosts/remote-api";
import { matchProjects, isProjectRef } from "../../tasks/project-ref";
import { getProject } from "../../projects";
import { sessionWorkspace } from "../../schedules/store";
import { RELAY_CAPABILITY, RELAY_ID, type RelayKind } from "./types";

export interface RosterEntry {
  hostId: string;
  sessionId: string;
  name: string;
  kind: RelayKind;
  projectName: string | null;
  projectIds: string[];
  capable: boolean;
}

const MAX_ENTRIES = 500;
const MATCH_TTL_MS = 60_000;
const matched = new Map<string, { at: number; ids: string[] }>();

async function projectsFor(ref: unknown): Promise<string[]> {
  if (!isProjectRef(ref)) return [];
  const key = JSON.stringify([ref.path, ref.remote]);
  const hit = matched.get(key);
  if (hit && Date.now() - hit.at < MATCH_TTL_MS) return hit.ids;
  const ids = await matchProjects(ref).then(
    (list) => list.map((p) => p.id),
    () => []
  );
  matched.set(key, { at: Date.now(), ids });
  return ids;
}

const kindOf = (raw: Record<string, unknown>): RelayKind =>
  raw.role === "orchestrator"
    ? "orchestrator"
    : raw.task_prompt
      ? "task"
      : "session";

/** Replaces a machine's entries from its own session listing. */
export async function syncRoster(
  hostId: string,
  answer: {
    sessions?: unknown[];
    projectRefs?: Record<string, unknown>;
    capabilities?: unknown;
  }
): Promise<void> {
  const capable =
    Array.isArray(answer.capabilities) &&
    answer.capabilities.includes(RELAY_CAPABILITY);
  const refs = answer.projectRefs ?? {};
  // A session this machine runs (one moved here) is no remote one.
  const mine = db.prepare(
    `SELECT 1 FROM session_rows WHERE id = ? AND host_id = 'local'`
  );
  const entries: Omit<RosterEntry, "hostId" | "capable">[] = [];
  for (const item of (Array.isArray(answer.sessions)
    ? answer.sessions
    : []
  ).slice(0, MAX_ENTRIES * 2)) {
    const raw = (item ?? {}) as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id : "";
    if (!RELAY_ID.test(id) || mine.get(id)) continue;
    if (raw.host_id && raw.host_id !== "local") continue;
    if (raw.archived_at || raw.finished_at) continue;
    if (raw.task_status && raw.task_status !== "running") continue;
    const ref = refs[String(raw.project_id ?? "")];
    entries.push({
      sessionId: id,
      name: cleanRemoteText(raw.name).slice(0, 200) || id,
      kind: kindOf(raw),
      projectName: isProjectRef(ref)
        ? cleanRemoteText(ref.name).slice(0, 100)
        : null,
      projectIds: await projectsFor(ref),
    });
    if (entries.length >= MAX_ENTRIES) break;
  }
  const now = Date.now();
  const insert = db.prepare(
    `INSERT OR REPLACE INTO relay_roster
       (host_id, session_id, name, kind, project_name, project_ids, capable, seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  db.transaction(() => {
    db.prepare(`DELETE FROM relay_roster WHERE host_id = ?`).run(hostId);
    for (const e of entries)
      insert.run(
        hostId,
        e.sessionId,
        e.name,
        e.kind,
        e.projectName,
        JSON.stringify(e.projectIds),
        capable ? 1 : 0,
        now
      );
  })();
}

type Row = {
  host_id: string;
  session_id: string;
  name: string;
  kind: RelayKind;
  project_name: string | null;
  project_ids: string;
  capable: number;
};

const entry = (r: Row): RosterEntry => ({
  hostId: r.host_id,
  sessionId: r.session_id,
  name: r.name,
  kind: r.kind,
  projectName: r.project_name,
  projectIds: JSON.parse(r.project_ids) as string[],
  capable: !!r.capable,
});

/** Every entry of the machines still linked. */
export function rosterEntries(hostId?: string): RosterEntry[] {
  const linked = linkedHostIds();
  return (
    db
      .prepare(
        `SELECT * FROM relay_roster WHERE (? IS NULL OR host_id = ?)
         ORDER BY host_id, name`
      )
      .all(hostId ?? null, hostId ?? null) as Row[]
  )
    .filter((r) => linked.has(r.host_id))
    .map(entry);
}

export const rosterEntry = (hostId: string, sessionId: string) =>
  rosterEntries(hostId).find((e) => e.sessionId === sessionId);

export const hostName = (hostId: string) =>
  hostLink(hostId)?.hostName ?? "the linked machine";

export type Scope = { workspaceId: string } | { projectId: string } | null;

export function scopeOf(session: Session): Scope {
  const workspaceId = session.workspace_id || sessionWorkspace(session);
  if (workspaceId) return { workspaceId };
  const project = session.project_id ? getProject(session.project_id) : null;
  return project && !project.is_uncategorized
    ? { projectId: project.id }
    : null;
}

export type Standing =
  | { ok: true }
  | { ok: false; why: "unmapped" | "elsewhere" }
  | { ok: false; why: "ambiguous"; projects: string[] };

export function standing(e: RosterEntry, scope: Scope): Standing {
  const projects = e.projectIds
    .map((id) => getProject(id))
    .filter((p) => !!p && !p.is_uncategorized)
    .map((p) => p!);
  if (!projects.length) return { ok: false, why: "unmapped" };
  const inside = !scope
    ? []
    : projects.filter((p) =>
        "workspaceId" in scope
          ? p.workspace_id === scope.workspaceId
          : p.id === scope.projectId
      );
  if (inside.length === 1) return { ok: true };
  if (inside.length > 1)
    return { ok: false, why: "ambiguous", projects: inside.map((p) => p.name) };
  return { ok: false, why: "elsewhere" };
}

export function standingError(
  ref: string,
  e: RosterEntry,
  s: Exclude<Standing, { ok: true }>
): string {
  const where = `${e.name} runs on ${hostName(e.hostId)}`;
  if (s.why === "elsewhere") return `No session "${ref}" in this workspace`;
  if (s.why === "ambiguous")
    return `${where} in a project that matches ${s.projects.join(" and ")} here; keep one of them in this workspace`;
  return `${where} in ${e.projectName ?? "no project"}, which isn't a project here. Add it to this workspace first`;
}
