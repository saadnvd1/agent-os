/**
 * Where an account's usage windows stand, 5-hour and weekly. Two things
 * sample them: AgentOS's own agents (every rate-limit event a chat worker
 * sees is stored in `rate_limit_readings`) and the terminal statusline, which
 * writes limits.json (the main login's 5-hour window only). Whichever was
 * sampled last is used, never mixing their samples.
 *
 * Only the windows the account currently reports count: one missing from its
 * newest events is left out, not treated as unknown. A sample that's a little
 * stale or about a window that already reset says nothing about the burn
 * rate. Past 15 minutes without a sample a window is unknown: that is said
 * plainly, with the last value seen, and a start is refused only when that
 * value was near the cap and its window hasn't reset.
 */

import fs from "fs";
import os from "os";
import path from "path";
import { listAccounts } from "../accounts/store";
import { MAIN_ACCOUNT } from "../accounts/types";
import {
  lastAgentActivity,
  windowSamples,
  type LimitWindow,
} from "../usage/rate-limits";

export const LIMITS_FILE =
  process.env.AGENTOS_LIMITS_FILE ??
  path.join(os.homedir(), ".claude", ".context-cost", "limits.json");

// A sample older than this says nothing about now (seconds).
const STALE_AFTER = 600;

// How each window is judged. The weekly one is projected over a day, and only
// once it's nearly full: an hour's burst carried over days would refuse nearly
// always, and a high figure gone stale would lock starts for days with
// nothing left to sample it again.
interface Policy {
  label: string;
  // Samples this far back fit the burn rate.
  spanMs: number;
  // Observed seconds and points of movement before a rate means anything.
  minSpan: number;
  minMove: number;
  // Projected only from this percent.
  projectFrom: number;
  // An unknown window refuses only when it was this full.
  staleRefuse: number;
}

export const WINDOW_POLICY: Record<LimitWindow, Policy> = {
  five_hour: {
    label: "5-hour",
    spanMs: 3_600_000,
    minSpan: 300,
    minMove: 2,
    projectFrom: 0,
    staleRefuse: 90,
  },
  seven_day: {
    label: "weekly",
    spanMs: 24 * 3_600_000,
    minSpan: 6 * 3600,
    minMove: 2,
    projectFrom: 80,
    staleRefuse: 100,
  },
};
const WINDOW_NAMES = Object.keys(WINDOW_POLICY) as LimitWindow[];

export interface UsageWindow {
  pct: number;
  resetsIn: number;
  burnPerMin: number | null;
  // Seconds until it runs out, only when that's before it resets.
  capsIn: number | null;
}

interface LimitsFile {
  window?: unknown;
  samples?: unknown;
}

export function usageWindow(
  state: LimitsFile | null,
  nowSec = Date.now() / 1000,
  policy: Policy = WINDOW_POLICY.five_hour
): UsageWindow | null {
  const samples = Array.isArray(state?.samples)
    ? (state.samples as unknown[][])
    : [];
  const resetsAt = state?.window;
  if (!samples.length || typeof resetsAt !== "number" || resetsAt <= nowSec)
    return null;
  const [newestAt, newestPct] = samples[samples.length - 1].map(Number);
  if (!Number.isFinite(newestAt) || !Number.isFinite(newestPct)) return null;
  if (Math.abs(nowSec - newestAt) > STALE_AFTER) return null;
  const pct = Math.trunc(newestPct);

  let burnPerMin: number | null = null;
  let capsIn: number | null = null;
  if (samples.length >= 2) {
    const span = newestAt - Number(samples[0][0]);
    const move = newestPct - Number(samples[0][1]);
    if (
      span >= policy.minSpan &&
      move >= policy.minMove &&
      pct >= policy.projectFrom
    ) {
      burnPerMin = move / (span / 60);
      const runsOut = ((100 - pct) / burnPerMin) * 60;
      if (nowSec + runsOut < resetsAt) capsIn = Math.trunc(runsOut);
    }
  }
  return {
    pct,
    resetsIn: Math.trunc(resetsAt - nowSec),
    burnPerMin: burnPerMin === null ? null : Math.round(burnPerMin * 100) / 100,
    capsIn,
  };
}

// Past this a window can't be vouched for at all (seconds). A window whose
// newest sample is this much older than the account's newest one is no longer
// reported.
const UNKNOWN_AFTER = 15 * 60;

// What was last seen of a window, however long ago (seconds).
export interface LastSeen {
  pct: number;
  resetsAt: number | null;
  sampledAt: number;
}

export type WindowState = { window: LimitWindow } & (
  { live: UsageWindow | null } | { unknown: string; last: LastSeen }
);

export interface UsageState {
  windows: WindowState[];
  // Set when nothing was ever sampled: shown, never a reason to refuse, since
  // only a start can take the first sample.
  unknown?: string;
}

export interface Series {
  window: number | null;
  samples: [number, number][];
}

function readLimitsFile(file: string): LimitsFile | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as LimitsFile;
  } catch {
    return null;
  }
}

function toSeries(state: LimitsFile | null): Series | null {
  const samples = Array.isArray(state?.samples)
    ? (state.samples as unknown[][])
        .map((s) => [Number(s[0]), Number(s[1])] as [number, number])
        .filter(([at, pct]) => Number.isFinite(at) && Number.isFinite(pct))
    : [];
  if (!samples.length) return null;
  return {
    window: typeof state?.window === "number" ? state.window : null,
    samples,
  };
}

function storedSeries(window: LimitWindow, account: string): Series | null {
  const { resetsAt, samples } = windowSamples(
    window,
    WINDOW_POLICY[window].spanMs,
    account
  );
  return samples.length
    ? { window: resetsAt === null ? null : resetsAt / 1000, samples }
    : null;
}

// A ledger that can't be read is a source with nothing in it.
const quietly = <T>(read: () => T | null): T | null => {
  try {
    return read();
  } catch {
    return null;
  }
};

export const clock = (sec: number, nowSec = Date.now() / 1000): string => {
  const d = new Date(sec * 1000);
  const time = d.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
  return d.toDateString() === new Date(nowSec * 1000).toDateString()
    ? time
    : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
};

// Why the window isn't known: nothing was ever sampled, no agent has run
// since the last sample, or agents ran without reporting it.
export function unknownText(
  sampledAt: number | null,
  activityAt: number | null,
  nowSec: number
): string {
  if (sampledAt === null)
    return "No agent has reported the usage window yet, so usage isn't sampled";
  if (activityAt === null || activityAt / 1000 <= sampledAt + 60)
    return `No agent has run since ${clock(sampledAt, nowSec)}, so usage isn't sampled`;
  return `Agents ran at ${clock(activityAt / 1000, nowSec)} but didn't report the usage window; it was last sampled at ${clock(sampledAt, nowSec)}`;
}

const newestAt = (series: Series) =>
  series.samples[series.samples.length - 1][0];

export interface UsageSources {
  account?: string;
  file?: string;
  nowSec?: number;
  stored?: (window: LimitWindow, account: string) => Series | null;
  activity?: (account: string) => number | null;
}

// The series of each window the account reports now.
export function reportedSeries({
  account = MAIN_ACCOUNT,
  file = LIMITS_FILE,
  stored = storedSeries,
}: UsageSources = {}): { window: LimitWindow; series: Series }[] {
  const own = new Map(
    WINDOW_NAMES.map((w) => [w, quietly(() => stored(w, account))])
  );
  // Only the store says what the account reports now: one event refreshes all
  // its windows together. The file can't hide a window the store knows.
  const newestStored = Math.max(
    0,
    ...[...own.values()].flatMap((s) => (s ? [newestAt(s)] : []))
  );
  // The statusline's file is the machine's own login's only while that's the
  // only account: a terminal session on another writes its figures there too.
  const statusline =
    account === MAIN_ACCOUNT && !quietly(() => listAccounts().length > 1)
      ? toSeries(readLimitsFile(file))
      : null;
  return WINDOW_NAMES.flatMap((window) => {
    const series = [
      window === "five_hour" ? statusline : null,
      own.get(window) ?? null,
    ]
      .filter((s): s is Series => s !== null)
      .sort((a, b) => newestAt(b) - newestAt(a))[0];
    return series && newestAt(series) >= newestStored - UNKNOWN_AFTER
      ? [{ window, series }]
      : [];
  });
}

export function readUsage({
  account = MAIN_ACCOUNT,
  file = LIMITS_FILE,
  nowSec = Date.now() / 1000,
  stored = storedSeries,
  activity = lastAgentActivity,
}: UsageSources = {}): UsageState {
  const windows: WindowState[] = [];
  let activityAt: number | null | undefined;
  for (const { window, series: chosen } of reportedSeries({
    account,
    file,
    stored,
  })) {
    const sampledAt = newestAt(chosen);
    if (nowSec - sampledAt <= UNKNOWN_AFTER) {
      windows.push({
        window,
        live: usageWindow(chosen, nowSec, WINDOW_POLICY[window]),
      });
      continue;
    }
    activityAt ??= quietly(() => activity(account));
    windows.push({
      window,
      unknown: unknownText(sampledAt, activityAt, nowSec),
      last: {
        pct: Math.trunc(chosen.samples[chosen.samples.length - 1][1]),
        resetsAt: chosen.window,
        sampledAt,
      },
    });
  }
  if (windows.length) return { windows };
  return {
    windows,
    unknown: unknownText(
      null,
      quietly(() => activity(account)),
      nowSec
    ),
  };
}

// The 5-hour window while its sample is fresh.
export function fiveHourOf(state: UsageState): UsageWindow | null {
  const w = state.windows.find((x) => x.window === "five_hour");
  return w && "live" in w ? w.live : null;
}

// The fullest window with a fresh sample, or null.
export function highestPct(state: UsageState): number | null {
  const pcts = state.windows.flatMap((w) =>
    "live" in w && w.live ? [w.live.pct] : []
  );
  return pcts.length ? Math.max(...pcts) : null;
}

function minutes(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60}m` : `${m}m`;
}

function refusalOf(state: WindowState, nowSec: number): string | null {
  const { label, staleRefuse } = WINDOW_POLICY[state.window];
  if ("unknown" in state) {
    const { last } = state;
    if (last.resetsAt !== null && last.resetsAt <= nowSec) return null;
    if (last.pct < staleRefuse) return null;
    return `${state.unknown}; the ${label} window was ${last.pct}% used when last seen${last.resetsAt === null ? "" : ` and resets at ${clock(last.resetsAt, nowSec)}`}`;
  }
  const w = state.live;
  if (!w) return null;
  if (w.pct >= 100)
    return `the ${label} usage window is used up; it resets in ${minutes(w.resetsIn)}`;
  if (w.capsIn !== null)
    return `the ${label} usage window is ${w.pct}% used and at this rate runs out in ${minutes(w.capsIn)}, before it resets in ${minutes(w.resetsIn)}`;
  return null;
}

// Why any reported window refuses a new start, or null.
export function windowRefusal(
  state: UsageState | null,
  nowSec = Date.now() / 1000
): string | null {
  for (const w of state?.windows ?? []) {
    const why = refusalOf(w, nowSec);
    if (why) return why;
  }
  return null;
}
