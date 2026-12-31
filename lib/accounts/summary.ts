/**
 * This machine's accounts as a linked machine may see them: names, whether
 * each is on, the windows last seen and recent fills. Never where a token is
 * kept, and reading it starts no agent.
 */

import type { LimitWindow } from "../usage/rate-limits";
import { recentFills } from "./fills";
import { seenWindows } from "./standing";
import { listAccounts } from "./store";

export interface SummaryWindow {
  window: LimitWindow;
  pct: number;
  resetsAt: number | null;
  sampledAt: number;
}

export interface AccountSummary {
  accounts: { name: string; enabled: boolean; windows: SummaryWindow[] }[];
  events: {
    account: string;
    at: number;
    resetsAt: number | null;
    moved: number;
    held: number;
  }[];
}

export function accountSummary(now = Date.now()): AccountSummary {
  return {
    accounts: listAccounts().map((a) => ({
      name: a.name,
      enabled: a.enabled,
      // A window that has reset since says nothing about now.
      windows: seenWindows(a.id, { nowSec: now / 1000 }).filter(
        (w) => w.resetsAt === null || w.resetsAt > now
      ),
    })),
    events: recentFills().map(({ account, at, resetsAt, moved, held }) => ({
      account,
      at,
      resetsAt,
      moved,
      held,
    })),
  };
}
