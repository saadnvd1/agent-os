/**
 * Each linked machine's accounts, asked of its own AgentOS. Its answer is
 * another machine's text: only the fields shown are kept, checked and cut.
 */

import {
  HostApiError,
  cleanRemoteText,
  hostApi,
  hostLink,
  linkedHostIds,
  type HostLink,
} from "../hosts/remote-api";
import type { AccountSummary, SummaryWindow } from "./summary";

export interface LinkedAccounts extends AccountSummary {
  hostId: string;
  hostName: string;
  // Why there's nothing to show.
  problem?: string;
}

const MAX = 20;
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const name = (v: unknown) => cleanRemoteText(v).slice(0, 60);
const list = (v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v : [])
    .slice(0, MAX)
    .map((x) => (x ?? {}) as Record<string, unknown>);

function toWindow(w: Record<string, unknown>): SummaryWindow[] {
  const pct = num(w.pct);
  const sampledAt = num(w.sampledAt);
  if (
    (w.window !== "five_hour" && w.window !== "seven_day") ||
    pct === null ||
    sampledAt === null
  )
    return [];
  return [{ window: w.window, pct, resetsAt: num(w.resetsAt), sampledAt }];
}

export function readSummary(raw: unknown): AccountSummary {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    accounts: list(r.accounts).map((a) => ({
      name: name(a.name),
      enabled: a.enabled === true,
      windows: list(a.windows).flatMap(toWindow),
    })),
    events: list(r.events).map((e) => ({
      account: name(e.account),
      at: num(e.at) ?? 0,
      resetsAt: num(e.resetsAt),
      moved: num(e.moved) ?? 0,
      held: num(e.held) ?? 0,
    })),
  };
}

async function ask(link: HostLink): Promise<LinkedAccounts> {
  const base = { hostId: link.hostId, hostName: link.hostName };
  try {
    const raw = await hostApi<unknown>(link, "/api/accounts/summary", {
      timeout: 8000,
    });
    return { ...base, ...readSummary(raw) };
  } catch (error) {
    // An older AgentOS has no such route, or doesn't let a peer call it.
    const old =
      error instanceof HostApiError &&
      [403, 404, 405].includes(error.status ?? 0);
    return {
      ...base,
      accounts: [],
      events: [],
      problem: old
        ? "Update AgentOS there to see its accounts."
        : "Can't reach it now.",
    };
  }
}

export function linkedAccounts(): Promise<LinkedAccounts[]> {
  return Promise.all(
    [...linkedHostIds()].flatMap((id) => {
      const link = hostLink(id);
      return link ? [ask(link)] : [];
    })
  );
}
