/**
 * What a session's account state says across processes, in SQLite so a
 * restart keeps it: held until an account has room, or moving to another one.
 * Either keeps what's queued for it in the queue (lib/chat/hold).
 */

import { db } from "../db";

// "refused": a continue was refused too, so only the reset releases it.
// "retry": its agent failed to start, and is tried again at `until`.
export type HoldKind = "full" | "refused" | "retry";

export interface SessionAccountState {
  moving: boolean;
  holdKind: HoldKind | null;
  holdUntil: number | null;
  holdReason: string | null;
  waitSince: number | null;
  // Starts that failed in a row.
  resumeTries: number;
}

interface Row {
  moving: number;
  hold_kind: HoldKind | null;
  hold_until: number | null;
  hold_reason: string | null;
  wait_since: number | null;
  resume_tries: number;
}

export function accountState(sessionId: string): SessionAccountState | null {
  const r = db
    .prepare(
      `SELECT moving, hold_kind, hold_until, hold_reason, wait_since,
         resume_tries
       FROM session_accounts WHERE session_id = ?`
    )
    .get(sessionId) as Row | undefined;
  return r
    ? {
        moving: !!r.moving,
        holdKind: r.hold_kind,
        holdUntil: r.hold_until,
        holdReason: r.hold_reason,
        waitSince: r.wait_since,
        resumeTries: r.resume_tries,
      }
    : null;
}

const ensure = (sessionId: string) =>
  db
    .prepare(`INSERT OR IGNORE INTO session_accounts (session_id) VALUES (?)`)
    .run(sessionId);

export function holdSession(
  sessionId: string,
  hold: { kind: HoldKind; until: number | null; reason: string },
  at = Date.now()
): void {
  ensure(sessionId);
  db.prepare(
    `UPDATE session_accounts SET moving = 0, hold_kind = ?, hold_until = ?,
       hold_reason = ?, held_at = COALESCE(held_at, ?) WHERE session_id = ?`
  ).run(hold.kind, hold.until, hold.reason, at, sessionId);
}

export function releaseHold(sessionId: string): void {
  db.prepare(
    `UPDATE session_accounts SET hold_kind = NULL, hold_until = NULL,
       hold_reason = NULL, held_at = NULL WHERE session_id = ?`
  ).run(sessionId);
}

export function setMoving(sessionId: string, moving: boolean): void {
  if (moving) ensure(sessionId);
  db.prepare(`UPDATE session_accounts SET moving = ? WHERE session_id = ?`).run(
    moving ? 1 : 0,
    sessionId
  );
}

export function setResumeTries(sessionId: string, tries: number): void {
  db.prepare(
    `UPDATE session_accounts SET resume_tries = ? WHERE session_id = ?`
  ).run(tries, sessionId);
}

export function setWaitSince(sessionId: string, at: number | null): void {
  if (at !== null) ensure(sessionId);
  db.prepare(
    `UPDATE session_accounts SET wait_since = ? WHERE session_id = ?`
  ).run(at, sessionId);
}

export function forgetAccountState(sessionId: string): void {
  db.prepare(`DELETE FROM session_accounts WHERE session_id = ?`).run(
    sessionId
  );
}

// Between turns, but not finished: held, or about to be told to carry on.
// A refused turn's end must not read as the work being done.
export function accountPending(sessionId: string): boolean {
  return !!(
    db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM session_accounts WHERE session_id = @sid
             AND (hold_kind IS NOT NULL OR (moving = 1 AND EXISTS
               (SELECT 1 FROM chat_queue WHERE session_id = @sid))))
           OR EXISTS (SELECT 1 FROM chat_queue WHERE session_id = @sid
             AND id LIKE 'user-continue-%') AS pending`
      )
      .get({ sid: sessionId }) as { pending: number }
  ).pending;
}

// Held or moving, oldest hold first.
export function waitingSessions(): (SessionAccountState & {
  sessionId: string;
})[] {
  return (
    db
      .prepare(
        `SELECT session_id FROM session_accounts
         WHERE moving = 1 OR hold_kind IS NOT NULL ORDER BY held_at, rowid`
      )
      .all() as { session_id: string }[]
  ).map(({ session_id }) => ({
    sessionId: session_id,
    ...accountState(session_id)!,
  }));
}
