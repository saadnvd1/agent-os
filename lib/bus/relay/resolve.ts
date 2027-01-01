/**
 * Which session on another machine a name means, for a local sender: one in
 * a linked machine's listing (within the sender's scope), or a contact a
 * linking machine gave this sender. Names that are also local stay local;
 * "<machine>/<name>" or an id says the other one.
 */

import { db, type Session } from "../../db";
import { matchesRef } from "../format";
import { resolveRef, type Candidate } from "../resolve";
import { contactsFor } from "./contacts";
import {
  hostName,
  rosterEntries,
  scopeOf,
  standing,
  standingError,
} from "./roster";

export interface RemoteTarget {
  // A host id (we call it) or a device id (it calls us).
  via: "host" | "device";
  counterpart: string;
  id: string;
  name: string;
  machine: string;
  capable: boolean;
}

export type RemoteMatch =
  { ok: true; target: RemoteTarget } | { ok: false; error: string };

const BARE_ORCHESTRATOR = /^(my )?orchestrator$/i;

/** Whether `sessionId` there has messaged `local`, so a reply may go back. */
export const hasMessaged = (
  counterpart: string,
  sessionId: string,
  local: string
): boolean =>
  !!db
    .prepare(
      `SELECT 1 FROM bus_messages
       WHERE relay_host = ? AND from_id = ? AND to_id = ? LIMIT 1`
    )
    .get(counterpart, sessionId, local);

/** Who on other machines `from` may message, for `aos peers`. */
export function remotePeers(from: Session) {
  const scope = scopeOf(from);
  const listed = new Set<string>();
  const peers = rosterEntries()
    .filter(
      (e) => e.kind !== "orchestrator" && e.capable && standing(e, scope).ok
    )
    .map((e) => ({
      id: e.sessionId,
      name: e.name,
      machine: hostName(e.hostId),
    }));
  for (const c of contactsFor(from.id))
    peers.push({ id: c.id, name: c.name, machine: c.machine });
  return peers.filter((p) => !listed.has(p.id) && listed.add(p.id));
}

/** Null when no other machine has anything by that name. */
export function findRemote(
  from: Session,
  ref: string,
  // What was typed, when `ref` is the id it already resolved to.
  typed = ref
): RemoteMatch | null {
  if (BARE_ORCHESTRATOR.test(ref.trim())) return null;
  const targets = new Map<string, RemoteTarget>();
  const candidates: Candidate[] = [];
  const add = (key: string, target: RemoteTarget, c: Omit<Candidate, "id">) => {
    targets.set(key, target);
    candidates.push({ ...c, id: target.id });
  };
  const base = { tmuxName: "", previousNames: [] };

  const scope = scopeOf(from);
  const roster = rosterEntries();
  const outside: { ref: string; error: string }[] = [];
  for (const e of roster) {
    const replying = hasMessaged(e.hostId, e.sessionId, from.id);
    if (e.kind === "orchestrator" && !replying) continue;
    const c = { ...base, name: e.name, projectName: hostName(e.hostId) };
    const s = standing(e, scope);
    // One too old to relay is still found, so the send can say so.
    if (s.ok || replying || !e.capable)
      add(
        e.sessionId,
        {
          via: "host",
          counterpart: e.hostId,
          id: e.sessionId,
          name: e.name,
          machine: hostName(e.hostId),
          capable: e.capable,
        },
        c
      );
    else if (matchesRef(ref, { ...c, id: e.sessionId }))
      outside.push({ ref, error: standingError(typed, e, s) });
  }

  for (const c of contactsFor(from.id))
    add(
      c.id,
      {
        via: "device",
        counterpart: c.device,
        id: c.id,
        name: c.name,
        machine: c.machine,
        capable: true,
      },
      {
        ...base,
        name: c.name,
        projectName: c.machine,
        workspaceName: c.workspace,
        orchestrator: c.kind === "orchestrator",
      }
    );

  const r = resolveRef(ref, candidates);
  if (r.ok) return { ok: true, target: targets.get(r.id)! };
  if (r.reason === "ambiguous") return { ok: false, error: r.error };
  return outside.length ? { ok: false, error: outside[0].error } : null;
}
