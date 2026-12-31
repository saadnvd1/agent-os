/**
 * Which account a Claude process should start on. A session's home is its
 * workspace's account; it goes elsewhere only while home is nearly full, and
 * never back and forth: it stays put until the account it's on is.
 */

import type { ModelFamily } from "./refusals";
import { moveAtPct, spillEnabled } from "./spill";
import { standingOf, type Standing } from "./standing";
import { listAccounts } from "./store";
import type { ClaudeAccount } from "./types";

export type Candidate = Pick<ClaudeAccount, "id" | "enabled" | "spill"> & {
  standing: Standing;
};

export interface Choice {
  accountId: string;
  // Set when no account it may use has room: it holds until then.
  full?: { until: number | null };
}

export interface ChooseInput {
  candidates: Candidate[];
  home: string;
  // The account it's on, when it should stay there if it can.
  current: string | null;
  spill: boolean;
  nearPct: number;
}

// The accounts a session with this home may run on.
export function allowedFor(
  candidates: Candidate[],
  home: string,
  spill: boolean
): Candidate[] {
  const own = candidates.find((c) => c.id === home);
  if (!own) return [];
  // Turned off, it isn't used at all: work there fails rather than move.
  if (!spill || !own.spill || !own.enabled) return [own];
  return [
    own,
    ...candidates.filter((c) => c.id !== home && c.enabled && c.spill),
  ];
}

export function choose({
  candidates,
  home,
  current,
  spill,
  nearPct,
}: ChooseInput): Choice {
  const allowed = allowedFor(candidates, home, spill);
  const near = (c: Candidate) => c.standing.pct >= nearPct;
  const full = (c: Candidate) => c.standing.fullUntil !== null;
  const roomiest = (list: Candidate[]) =>
    [...list].sort(
      (a, b) => b.standing.unusedPerHour - a.standing.unusedPerHour
    )[0];
  const own = allowed.find((c) => c.id === home);
  const stay = allowed.find((c) => c.id === current);
  const others = allowed.filter((c) => c.id !== home);
  const pick =
    (stay && !near(stay) && !full(stay) ? stay : null) ??
    (own && !near(own) && !full(own) ? own : null) ??
    roomiest(others.filter((c) => !near(c) && !full(c))) ??
    // Every one is near: no moving between two near accounts.
    (stay && !full(stay) ? stay : null) ??
    (own && !full(own) ? own : null) ??
    roomiest(others.filter((c) => !full(c)));
  if (pick) return { accountId: pick.id };
  const resets = allowed.flatMap((c) => c.standing.fullUntil ?? []);
  return {
    accountId: stay?.id ?? home,
    full: { until: resets.length ? Math.min(...resets) : null },
  };
}

export function candidates(family: ModelFamily, now = Date.now()): Candidate[] {
  return listAccounts().map((a) => ({
    id: a.id,
    enabled: a.enabled,
    spill: a.spill,
    standing: standingOf(a.id, family, now),
  }));
}

// Another account a session of this home can run on while home is full or
// refusing starts: then nothing has to wait for it.
export function hasRoomElsewhere(home: string, now = Date.now()): boolean {
  const nearPct = moveAtPct();
  return allowedFor(candidates(null, now), home, spillEnabled()).some(
    (c) =>
      c.id !== home && c.standing.fullUntil === null && c.standing.pct < nearPct
  );
}

export function pickAccount(
  home: string,
  current: string | null,
  family: ModelFamily,
  now = Date.now()
): Choice {
  return choose({
    candidates: candidates(family, now),
    home,
    current,
    spill: spillEnabled(),
    nearPct: moveAtPct(),
  });
}
