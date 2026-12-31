/**
 * How much room each account has, from the windows it currently reports and
 * the turns it refused. A window is judged on what was last seen of it: use
 * only rises until the reset, so an old figure is still a floor.
 */

import { reportedSeries, type UsageSources } from "../orchestrator/usage";
import type { LimitWindow } from "../usage/rate-limits";
import { refusedUntil, type ModelFamily } from "./refusals";

const HOUR = 3_600_000;
const WINDOW_MS: Record<LimitWindow, number> = {
  five_hour: 5 * HOUR,
  seven_day: 7 * 24 * HOUR,
};

export interface SeenWindow {
  window: LimitWindow;
  pct: number;
  // Epoch ms.
  resetsAt: number | null;
  sampledAt: number;
}

export interface Standing {
  // The fullest window: 0 when nothing says otherwise.
  pct: number;
  // When it has room again, or null while it does.
  fullUntil: number | null;
  // Unused percent per hour until the reset, on the window with the least.
  unusedPerHour: number;
  // When the fullest window resets.
  resetsAt: number | null;
}

export function seenWindows(
  account: string,
  sources: UsageSources = {}
): SeenWindow[] {
  return reportedSeries({ ...sources, account }).map(({ window, series }) => {
    const [at, pct] = series.samples[series.samples.length - 1];
    return {
      window,
      pct,
      resetsAt: series.window === null ? null : series.window * 1000,
      sampledAt: at * 1000,
    };
  });
}

export function standingFrom(
  windows: SeenWindow[],
  refused: number | null,
  now = Date.now()
): Standing {
  let pct = 0;
  let fullUntil = refused;
  let unusedPerHour = Infinity;
  let resetsAt: number | null = null;
  for (const w of windows) {
    const reset = w.resetsAt ?? w.sampledAt + WINDOW_MS[w.window];
    const passed = reset <= now;
    const used = passed ? 0 : w.pct;
    if (used >= pct && !passed) resetsAt = reset;
    pct = Math.max(pct, used);
    if (used >= 100) fullUntil = Math.max(fullUntil ?? 0, reset);
    const hours = Math.max(
      (passed ? WINDOW_MS[w.window] : reset - now) / HOUR,
      0.1
    );
    unusedPerHour = Math.min(unusedPerHour, (100 - used) / hours);
  }
  if (refused !== null) pct = 100;
  return {
    pct,
    resetsAt: fullUntil ?? resetsAt,
    fullUntil,
    // Never sampled: a whole week's share.
    unusedPerHour: Number.isFinite(unusedPerHour)
      ? unusedPerHour
      : 100 / (WINDOW_MS.seven_day / HOUR),
  };
}

export const standingOf = (
  accountId: string,
  family: ModelFamily,
  now = Date.now(),
  sources: UsageSources = {}
): Standing =>
  standingFrom(
    seenWindows(accountId, { ...sources, nowSec: now / 1000 }),
    refusedUntil(accountId, family, now),
    now
  );
