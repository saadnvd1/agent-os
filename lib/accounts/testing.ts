/** Accounts and readings for the tests of moving between them. */

import { db } from "../db";
import { putSetting } from "../settings-store";
import { recordReadings, type LimitWindow } from "../usage/rate-limits";
import { createAccount } from "./store";

export function resetAccounts(): void {
  db.exec(
    `UPDATE workspaces SET account_id = 'main';
     DELETE FROM claude_accounts WHERE id != 'main';
     UPDATE claude_accounts SET enabled = 1, spill = 1;
     DELETE FROM rate_limit_readings; DELETE FROM agent_starts;
     DELETE FROM account_refusals; DELETE FROM session_accounts;
     DELETE FROM account_fills; DELETE FROM account_moves;
     DELETE FROM chat_queue; DELETE FROM session_home_accounts;
     DELETE FROM mirror_accounts;`
  );
  for (const key of ["spill", "move_at_pct", "background_wait_minutes"])
    putSetting(`accounts.${key}`, null);
}

export const secondAccount = (name = "Second") =>
  createAccount({ name, project: "vault-a", desc: `${name} token` });

export function reading(
  account: string,
  pct: number,
  { window = "seven_day" as LimitWindow, hours = 48, at = Date.now() } = {}
): void {
  recordReadings(
    [
      {
        window,
        utilization: pct,
        raw: pct / 100,
        resetsAt: at + hours * 3_600_000,
        status: "allowed",
      },
    ],
    "event",
    null,
    at,
    account
  );
}
