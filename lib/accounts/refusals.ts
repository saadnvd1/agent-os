/**
 * Turns an account refused for its limit. A refusal holds for the whole
 * account, or for one model family when only that family's limit was hit.
 */

import { db } from "../db";

export type ModelFamily = "opus" | "sonnet" | null;
export type RefusalScope = "all" | "opus" | "sonnet";

// With no reset time to go by.
export const REFUSAL_FALLBACK_MS = 30 * 60_000;

export const modelFamily = (model: string | null | undefined): ModelFamily =>
  /opus/i.test(model ?? "")
    ? "opus"
    : /sonnet/i.test(model ?? "")
      ? "sonnet"
      : null;

export function recordRefusal(
  accountId: string,
  scope: RefusalScope,
  until: number,
  at = Date.now()
): void {
  db.prepare(
    `INSERT INTO account_refusals (account_id, scope, at, until) VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id, scope) DO UPDATE SET at = excluded.at, until = excluded.until`
  ).run(accountId, scope, at, until);
}

// When the account is free of refusals for that model, or null if it is now.
export function refusedUntil(
  accountId: string,
  family: ModelFamily,
  now = Date.now()
): number | null {
  const { until } = db
    .prepare(
      `SELECT MAX(until) AS until FROM account_refusals
       WHERE account_id = ? AND until > ? AND scope IN ('all', ?)`
    )
    .get(accountId, now, family ?? "all") as { until: number | null };
  return until;
}

// A later answer showing room disproves a refusal. One that arrives with the
// refusal itself doesn't.
export function clearRefusals(
  accountId: string,
  scope: RefusalScope,
  now = Date.now()
): void {
  db.prepare(
    `DELETE FROM account_refusals WHERE account_id = ? AND scope = ? AND at < ?`
  ).run(accountId, scope, now - 60_000);
}
