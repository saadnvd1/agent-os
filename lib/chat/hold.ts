/**
 * Holding a chat still while something outside it works on its task: a
 * move to another machine (its row is 'moving'), a timed pause
 * (lib/tasks/pause.ts), or no Claude account with room for it
 * (lib/accounts/session-state). All are facts in SQLite, so the worker
 * process sees the hold too: it neither starts what's queued (queued.ts) nor
 * a turn for a message sent meanwhile, which waits in the queue instead.
 *
 * A move takes the queue with it, so it collects messages only until it has
 * packed them (collectWhileMoving). After that, until it lands or resumes
 * here, a message is refused: queued here, it would never be sent.
 */

import { db } from "../db";
import { accountState } from "../accounts/session-state";
import { clock } from "../orchestrator/usage";

// The SQL form, for queries that take the session id as @sid.
const TASK_HELD_SQL = `(
  EXISTS (SELECT 1 FROM session_rows WHERE id = @sid AND task_status = 'moving')
  OR EXISTS (SELECT 1 FROM session_rows WHERE id = @sid
             AND pause_state IN ('pausing', 'paused'))
)`;

// Also while its worker is leaving its account: the next one takes the queue.
export const HELD_SQL = `(
  ${TASK_HELD_SQL}
  OR EXISTS (SELECT 1 FROM session_accounts WHERE session_id = @sid
             AND (moving = 1 OR hold_kind IS NOT NULL))
)`;

const holds = (sql: string, sessionId: string): boolean =>
  !!(
    db.prepare(`SELECT ${sql} AS held`).get({ sid: sessionId }) as {
      held: number;
    }
  ).held;

export const isHeld = (sessionId: string): boolean =>
  holds(HELD_SQL, sessionId);

// A move to another machine or a pause, not a wait for an account.
export const isTaskHeld = (sessionId: string): boolean =>
  holds(TASK_HELD_SQL, sessionId);

/** Why it waits for a Claude account, or null. */
export function accountHoldText(sessionId: string): string | null {
  const state = accountState(sessionId);
  if (!state?.holdKind) return null;
  const when = state.holdUntil
    ? `It resumes by itself at ${clock(state.holdUntil / 1000)}`
    : "It resumes by itself once one has room";
  return `${state.holdReason}. ${when}`;
}

// Moves in this process still gathering what's sent, by session.
const g = globalThis as unknown as { __agentosChatCollecting?: Set<string> };
const collecting = (g.__agentosChatCollecting ??= new Set());

/**
 * From a move's start until it packs the queue: what's sent meanwhile goes
 * with the move. The returned function ends it; call it in the same tick as
 * the packing, so nothing slips in between.
 */
export function collectWhileMoving(sessionId: string): () => void {
  collecting.add(sessionId);
  return () => collecting.delete(sessionId);
}

interface HoldRow {
  task_status: string | null;
  moved_to: string | null;
  quick_of: string | null;
  pause_state: string | null;
  paused_until: string | null;
}

const holdRow = (sessionId: string) =>
  db
    .prepare(
      `SELECT task_status, moved_to, quick_of, pause_state, paused_until
       FROM session_rows WHERE id = @sid`
    )
    .get({ sid: sessionId }) as HoldRow | undefined;

/** Why its messages wait in the queue right now, or null. */
export function chatHold(sessionId: string): string | null {
  const row = holdRow(sessionId);
  if (row?.task_status === "moving" && collecting.has(sessionId))
    return "It's sent once the move to another machine finishes";
  if (row?.pause_state === "pausing" || row?.pause_state === "paused")
    return row.paused_until
      ? "It's sent when the session resumes, with anything else held meanwhile"
      : "It's sent when the session is resumed, with anything else held meanwhile";
  return accountHoldText(sessionId);
}

/**
 * Why nothing can be sent to it here at all: its agent runs on another
 * machine now, or its move has packed the queue and is on its way there,
 * or it's a quick change, which has no agent (a message would start one).
 */
export function chatRefusal(sessionId: string): string | null {
  const row = holdRow(sessionId);
  if (row?.quick_of)
    return "This is a quick change the orchestrator makes itself; it has no agent to message";
  const there = row?.moved_to ?? "another machine";
  if (row?.task_status === "moved")
    return `This task moved to ${there}; open it there`;
  if (row?.task_status === "moving" && !collecting.has(sessionId))
    return `It's moving to ${there}; send it there once it arrives`;
  return null;
}
