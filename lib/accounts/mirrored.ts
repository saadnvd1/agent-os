/**
 * The account a linked machine's session runs on and why it waits for one,
 * as that machine says: it reports it (accountReport), and the machine that
 * mirrors the session keeps it for its own lists and orchestrator.
 */

import { db, type Session } from "../db";
import { cleanRemoteText } from "../hosts/remote-api";
import { MOVING_TEXT } from "./pending";
import { accountPending, accountState } from "./session-state";
import { startedAccountId } from "./starts";
import { getAccount, listAccounts } from "./store";

export interface AccountReport {
  accountName?: string | null;
  // Why it waits for an account, and until when (epoch ms).
  accountHold?: string | null;
  accountHoldUntil?: number | null;
}

export function accountReport(session: Pick<Session, "id">): AccountReport {
  const started = startedAccountId(session.id);
  const name =
    started && listAccounts().length > 1
      ? (getAccount(started)?.name ?? null)
      : null;
  const state = accountState(session.id);
  const held = !!state?.holdKind;
  // Between turns but not finished counts as waiting too.
  const pending = !held && accountPending(session.id);
  return {
    accountName: name,
    accountHold: held
      ? (state?.holdReason ?? "Waiting for a Claude account")
      : pending
        ? MOVING_TEXT
        : null,
    accountHoldUntil: held ? (state?.holdUntil ?? null) : null,
  };
}

const text = (v: unknown, max: number) =>
  cleanRemoteText(v).slice(0, max) || null;

// Only a session that machine runs takes its word.
export function keepMirrored(
  hostId: string,
  sessionId: string,
  report: AccountReport
): void {
  const row = db
    .prepare(`SELECT host_id FROM sessions WHERE id = ?`)
    .get(sessionId) as { host_id: string | null } | undefined;
  if (row?.host_id !== hostId) return;
  const name = text(report.accountName, 60);
  const hold = text(report.accountHold, 300);
  const until =
    hold &&
    typeof report.accountHoldUntil === "number" &&
    Number.isFinite(report.accountHoldUntil) &&
    report.accountHoldUntil > 0
      ? report.accountHoldUntil
      : null;
  const was = db
    .prepare(
      `SELECT account_name, hold_reason, hold_until FROM mirror_accounts
       WHERE session_id = ?`
    )
    .get(sessionId) as
    | {
        account_name: string | null;
        hold_reason: string | null;
        hold_until: number | null;
      }
    | undefined;
  if (
    (was?.account_name ?? null) === name &&
    (was?.hold_reason ?? null) === hold &&
    (was?.hold_until ?? null) === until
  )
    return;
  db.transaction(() => {
    db.prepare(
      `INSERT OR REPLACE INTO mirror_accounts
         (session_id, account_name, hold_reason, hold_until) VALUES (?, ?, ?, ?)`
    ).run(sessionId, name, hold, until);
    // So open screens read the list again.
    db.prepare(
      `INSERT INTO change_versions (topic, version) VALUES ('sessions', 1)
       ON CONFLICT(topic) DO UPDATE SET version = version + 1`
    ).run();
  })();
}

/** Whether the machine running it last said it waits for an account. */
export const mirroredWait = (sessionId: string): boolean =>
  !!db
    .prepare(
      `SELECT 1 FROM mirror_accounts
       WHERE session_id = ? AND hold_reason IS NOT NULL`
    )
    .get(sessionId);

const DROP = `UPDATE mirror_accounts SET hold_reason = NULL, hold_until = NULL
  WHERE hold_reason IS NOT NULL AND session_id`;

/** Nothing waits once its task is over here. */
export function clearFinishedWaits(): void {
  db.prepare(
    `${DROP} IN (SELECT id FROM session_rows WHERE task_prompt IS NOT NULL
       AND (task_status NOT IN ('running', 'moving') OR archived_at IS NOT NULL))`
  ).run();
}

/** Nor once that machine stops listing it. */
export const clearWait = (sessionId: string): void => {
  db.prepare(`${DROP} = ?`).run(sessionId);
};

/** The same for that machine's own sessions, against its latest list. */
export function clearUnlistedWaits(hostId: string, listed: string[]): void {
  db.prepare(
    `${DROP} IN (SELECT id FROM session_rows WHERE host_id = ?
       AND task_prompt IS NULL
       AND id NOT IN (SELECT value FROM json_each(?)))`
  ).run(hostId, JSON.stringify(listed));
}
