import { db } from "../db";
import { MAIN_ACCOUNT } from "./types";

export type StartKind = "chat" | "terminal";

export function recordAccountStart(
  sessionId: string,
  accountId: string,
  kind: StartKind,
  at = Date.now()
): void {
  db.prepare(
    `INSERT INTO agent_starts (session_id, account_id, kind, at) VALUES (?, ?, ?, ?)`
  ).run(sessionId, accountId, kind, at);
}

// The account the session's newest agent process was started on.
export function startedAccountId(sessionId: string): string | null {
  const row = db
    .prepare(
      `SELECT account_id FROM agent_starts WHERE session_id = ? ORDER BY id DESC LIMIT 1`
    )
    .get(sessionId) as { account_id: string } | undefined;
  return row?.account_id ?? null;
}

export const usedAccountId = (sessionId: string): string =>
  startedAccountId(sessionId) ?? MAIN_ACCOUNT;
