/**
 * One event per account filling up, with how many sessions it moved or held,
 * rather than one per session.
 */

import { db } from "../db";
import type { AccountEvent } from "./types";

// A fill with no known reset counts as the same one this long.
const SAME_FILL_MS = 5 * 3_600_000;

export function recordFill(
  accountId: string,
  sessionId: string,
  // Null when it was held rather than moved.
  to: string | null,
  resetsAt: number | null,
  at = Date.now()
): void {
  // Immediate: it reads before it writes.
  const record = db.transaction(() => {
    const open = db
      .prepare(
        `SELECT id FROM account_fills WHERE account_id = ?
           AND (resets_at > ? OR (resets_at IS NULL AND at > ?))
         ORDER BY id DESC LIMIT 1`
      )
      .get(accountId, at, at - SAME_FILL_MS) as { id: number } | undefined;
    const fill =
      open?.id ??
      Number(
        db
          .prepare(
            `INSERT INTO account_fills (account_id, at, resets_at) VALUES (?, ?, ?)`
          )
          .run(accountId, at, resetsAt).lastInsertRowid
      );
    db.prepare(
      `INSERT INTO account_moves (fill_id, session_id, to_account, at) VALUES (?, ?, ?, ?)
       ON CONFLICT(fill_id, session_id) DO UPDATE SET
         to_account = COALESCE(excluded.to_account, to_account), at = excluded.at`
    ).run(fill, sessionId, to, at);
  });
  record.immediate();
}

export function recentFills(limit = 5): AccountEvent[] {
  return db
    .prepare(
      `SELECT f.id, f.account_id AS accountId, COALESCE(a.name, f.account_id) AS account,
         f.at, f.resets_at AS resetsAt,
         COUNT(m.to_account) AS moved,
         COUNT(m.session_id) - COUNT(m.to_account) AS held
       FROM account_fills f
       LEFT JOIN claude_accounts a ON a.id = f.account_id
       LEFT JOIN account_moves m ON m.fill_id = f.id
       GROUP BY f.id ORDER BY f.id DESC LIMIT ?`
    )
    .all(limit) as AccountEvent[];
}
