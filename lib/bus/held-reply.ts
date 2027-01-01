/**
 * A task its orchestrator moved here has no orchestrator on this machine to
 * message, and this machine never reaches back to the one that holds it. Its
 * message to the orchestrator is only stored here (relay_state 'pending');
 * the holder pulls it (lib/tasks/held-replies.ts) and delivers it there as
 * that task's own. This machine never delivers or attributes it, and the
 * holder, not the sender, says who receives it.
 */

import { db, type Session } from "../db";
import { resolveRef } from "./resolve";

export interface HeldOrchestrator {
  id: string;
  name: string;
  heldFrom: string;
}

/** The orchestrator a running held task messages, or null. */
export function heldOrchestrator(
  s: Session | undefined
): HeldOrchestrator | null {
  if (
    !s ||
    !s.held_by_device ||
    !s.held_for ||
    !s.held_for_name ||
    s.task_status !== "running"
  )
    return null;
  return {
    id: s.held_for,
    name: s.held_for_name,
    heldFrom: s.held_from || "another machine",
  };
}

/** The orchestrator `ref` names for this held sender: its name, id prefix or "orchestrator". */
export function heldTarget(
  from: Session | undefined,
  ref: string
): HeldOrchestrator | null {
  const o = from && heldOrchestrator(from);
  if (!o) return null;
  if (ref.trim().toLowerCase() === "orchestrator") return o;
  const r = resolveRef(ref, [
    {
      id: o.id,
      name: o.name,
      projectName: null,
      tmuxName: "",
      previousNames: [],
    },
  ]);
  return r.ok ? o : null;
}

export interface PendingReply {
  id: number;
  fromId: string;
  body: string;
  createdAt: string;
  // Set on a relayed one (lib/bus/relay): who it's for, and its key.
  to?: string;
  uuid?: string;
}

// A held task's message to its orchestrator, against a relayed one.
const HELD = `(m.relay_host IS NULL AND m.from_id IN
  (SELECT id FROM session_rows WHERE held_by_device = @device))`;
const RELAYED = `m.relay_host = @device`;

/**
 * What the calling device's held tasks have said to their orchestrators; with
 * `all`, also what any session here has sent to someone there. A machine
 * that doesn't ask for all never sees one it couldn't place.
 */
export function pendingReplies(
  device: string,
  all = false,
  limit = 50
): PendingReply[] {
  const rows = db
    .prepare(
      `SELECT m.id, m.from_id AS fromId, m.body, m.created_at AS createdAt,
         m.to_id AS toId, m.relay_uuid AS uuid, m.relay_host AS host
       FROM bus_messages m
       WHERE m.relay_state = 'pending'
         AND (${HELD}${all ? ` OR ${RELAYED}` : ""})
       ORDER BY m.id LIMIT @limit`
    )
    .all({ device, limit }) as (PendingReply & {
    toId: string;
    host: string | null;
  })[];
  return rows.map(({ toId, host, uuid, ...r }) => ({
    ...r,
    id: Number(r.id),
    ...(host && { to: toId, uuid }),
  }));
}

/** Marks them pulled; only the device's own are touched. */
export function ackReplies(device: string, ids: number[]): void {
  const mark = db.prepare(
    `UPDATE bus_messages AS m SET relay_state = 'relayed', delivered_at = datetime('now')
     WHERE m.id = @id AND m.relay_state = 'pending' AND (${HELD} OR ${RELAYED})`
  );
  db.transaction(() => {
    for (const id of ids) mark.run({ id, device });
  })();
}

/** One the device wouldn't place: failed, and its sender told why. */
export function refusedReply(
  device: string,
  id: number
): { id: number; from_id: string; to_name: string } | undefined {
  return db
    .prepare(
      `SELECT m.id, m.from_id, m.to_name FROM bus_messages m
       WHERE m.id = @id AND m.relay_state = 'pending' AND (${HELD} OR ${RELAYED})`
    )
    .get({ id, device }) as
    { id: number; from_id: string; to_name: string } | undefined;
}
