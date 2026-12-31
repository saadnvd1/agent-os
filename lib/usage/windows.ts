/**
 * Each account's rolling usage windows. The 5-hour one comes from the samples
 * in lib/orchestrator/usage.ts (AgentOS's own agents and the terminal
 * statusline, whichever is fresher), which also give its burn rate; the
 * weekly one from the readings AgentOS's agents store, else the plan's answer
 * to a short-lived agent start (no turn is spent), kept for a few minutes.
 * With nothing fresh, the last value seen is shown as such. A window the
 * account no longer reports is left empty, which is not an error.
 */

import os from "os";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { accountEnv } from "../accounts/resolve";
import { getAccount, listAccounts } from "../accounts/store";
import { MAIN_ACCOUNT, type ClaudeAccount } from "../accounts/types";
import { sessionBaseEnv } from "../agents/server-env";
import { InputQueue } from "../chat/queue";
import { readUsage, type LastSeen } from "../orchestrator/usage";
import {
  currentWindow,
  lastReading,
  parseRateLimit,
  recordReadings,
  type LimitWindow,
  type WindowReading,
} from "./rate-limits";

export interface WindowView {
  pct: number;
  // Seconds until it resets.
  resetsIn: number | null;
  // Seconds until it runs out at the current rate, when before it resets.
  capsIn?: number | null;
  burnPerMin?: number | null;
  // Worked out from recorded usage, not read from the account.
  estimated?: boolean;
  // Not sampled lately: the last value seen, and when (epoch ms).
  stale?: boolean;
  sampledAt?: number;
  // Seconds since then, when this was worked out.
  ageSec?: number;
}

export interface UsageWindows {
  fiveHour: WindowView | null;
  sevenDay: WindowView | null;
  // Why a window is missing.
  note?: string;
}

interface PlanWindow {
  utilization: number | null;
  resets_at: string | null;
}
interface PlanLimits {
  five_hour?: PlanWindow | null;
  seven_day?: PlanWindow | null;
}

const TTL_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 15_000;
interface Cached {
  at: number;
  limits: PlanLimits | null;
  error?: string;
}
const cache = new Map<string, Cached>();
const inflight = new Map<string, Promise<Cached>>();

async function askAgent(account: ClaudeAccount): Promise<PlanLimits | null> {
  const env = await accountEnv(account);
  const input = new InputQueue<SDKUserMessage>();
  const q = query({
    prompt: input,
    options: {
      cwd: os.homedir(),
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      env: { ...sessionBaseEnv(), ...env },
    },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const usage = await Promise.race([
      q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
        skipBehaviors: true,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("the agent didn't answer in time")),
          TIMEOUT_MS
        );
      }),
    ]);
    const limits = usage.rate_limits_available
      ? ((usage.rate_limits ?? null) as PlanLimits | null)
      : null;
    // A plan answer is a reading too: keep it for the screens and brakes.
    if (limits)
      recordReadings(
        parseRateLimit(limits),
        "plan",
        null,
        Date.now(),
        account.id
      );
    return limits;
  } finally {
    clearTimeout(timer);
    input.end();
    q.close();
  }
}

async function planLimits(account: ClaudeAccount): Promise<Cached> {
  // An account that's off is never signed in to: its last readings show.
  if (!account.enabled) return { at: Date.now(), limits: null };
  const hit = cache.get(account.id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit;
  let asking = inflight.get(account.id);
  if (!asking) {
    asking = askAgent(account)
      .then((limits): Cached => ({ at: Date.now(), limits }))
      .catch((error: unknown): Cached => ({
        at: Date.now(),
        limits: null,
        error: error instanceof Error ? error.message : String(error),
      }))
      .then((c) => {
        cache.set(account.id, c);
        return c;
      })
      .finally(() => inflight.delete(account.id));
    inflight.set(account.id, asking);
  }
  return asking;
}

// A changed account is asked again rather than shown its old answer.
export function forgetPlanLimits(accountId: string): void {
  cache.delete(accountId);
}

export function fromPlan(
  w: PlanWindow | null | undefined,
  nowMs = Date.now()
): WindowView | null {
  if (!w || typeof w.utilization !== "number") return null;
  const resets = w.resets_at ? Date.parse(w.resets_at) : NaN;
  return {
    pct: Math.round(w.utilization),
    resetsIn: Number.isFinite(resets)
      ? Math.max(0, Math.round((resets - nowMs) / 1000))
      : null,
  };
}

const fromReading = (
  r: WindowReading | null,
  nowMs: number
): WindowView | null =>
  r
    ? {
        pct: Math.round(r.pct),
        resetsIn: r.resetsAt
          ? Math.max(0, Math.round((r.resetsAt - nowMs) / 1000))
          : null,
        estimated: r.estimated || undefined,
      }
    : null;

// The last value seen, shown as such, while its window is still open.
export function fromLast(
  last: LastSeen | null | undefined,
  nowSec = Date.now() / 1000
): WindowView | null {
  if (!last || (last.resetsAt !== null && last.resetsAt <= nowSec)) return null;
  return {
    pct: last.pct,
    resetsIn:
      last.resetsAt === null ? null : Math.round(last.resetsAt - nowSec),
    stale: true,
    sampledAt: Math.round(last.sampledAt * 1000),
    ageSec: Math.max(0, Math.round(nowSec - last.sampledAt)),
  };
}

function lastWeekly(account: string, nowMs: number): WindowView | null {
  const r = lastReading("seven_day", undefined, account);
  return fromLast(
    r && {
      pct: Math.round(r.utilization),
      resetsAt: r.resetsAt === null ? null : r.resetsAt / 1000,
      sampledAt: r.at / 1000,
    },
    nowMs / 1000
  );
}

export async function usageWindows(
  accountId = MAIN_ACCOUNT
): Promise<UsageWindows> {
  const account = getAccount(accountId);
  if (!account) return { fiveHour: null, sevenDay: null };
  const plan = await planLimits(account);
  // Read after asking: the plan's answer is a sample too.
  const sampled = readUsage({ account: account.id });
  const state = (w: LimitWindow) => sampled.windows.find((s) => s.window === w);
  const stored = (w: LimitWindow) => {
    try {
      const now = Date.now();
      return fromReading(currentWindow(w, now, account.id), now);
    } catch {
      return null;
    }
  };
  const view = (w: LimitWindow): WindowView | null => {
    const s = state(w);
    if (s && "live" in s && s.live) {
      const { pct, resetsIn, capsIn, burnPerMin } = s.live;
      return { pct, resetsIn, capsIn, burnPerMin };
    }
    const asked = fromPlan(plan.limits?.[w]);
    // The account reports other windows but not this one.
    if (!s && sampled.windows.length) return asked;
    if (asked) return asked;
    try {
      return (
        stored(w) ??
        (w === "seven_day"
          ? lastWeekly(account.id, Date.now())
          : s && "last" in s
            ? fromLast(s.last)
            : null)
      );
    } catch {
      return null;
    }
  };
  const fiveHour = view("five_hour");
  const sevenDay = view("seven_day");
  const unknown = sampled.windows.flatMap((s) =>
    "unknown" in s ? [s.unknown] : []
  )[0];
  let note: string | undefined;
  if (!fiveHour && !sevenDay)
    note =
      plan.error ??
      sampled.unknown ??
      unknown ??
      "the plan's limits aren't available for this login";
  else if (unknown && (fiveHour?.stale || sevenDay?.stale)) note = unknown;
  else if (plan.error) note = plan.error;
  return { fiveHour, sevenDay, note };
}

export interface AccountWindows extends UsageWindows {
  id: string;
  name: string;
  enabled: boolean;
}

export async function accountWindows(): Promise<AccountWindows[]> {
  return Promise.all(
    listAccounts().map(async ({ id, name, enabled }) => ({
      id,
      name,
      enabled,
      ...(await usageWindows(id)),
    }))
  );
}
