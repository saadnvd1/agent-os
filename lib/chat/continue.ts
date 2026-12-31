/**
 * What happens to a session whose turn its account refused: it moves to one
 * with room, or holds until one has it, and is told to carry on. The message
 * it was refused on is never sent again: its tools may already have run.
 */

import { db } from "../db";
import { pickAccount } from "../accounts/choose";
import { recordFill } from "../accounts/fills";
import {
  recordRefusal,
  REFUSAL_FALLBACK_MS,
  type ModelFamily,
} from "../accounts/refusals";
import { holdSession, setMoving } from "../accounts/session-state";
import { seenWindows } from "../accounts/standing";
import { getAccount } from "../accounts/store";
import { recordReadings } from "../usage/rate-limits";
import type { LimitRefusal } from "./events";
import { enqueueFront } from "./queued";

export const CONTINUE_PREFIX = "user-continue-";
export const CONTINUE_TEXT =
  "Continue from where you stopped. Your last turn was cut off because the Claude account reached its usage limit. Check what was already done before doing it again.";

export interface RefusedTurn {
  sessionId: string;
  accountId: string;
  home: string;
  family: ModelFamily;
  refusal: LimitRefusal;
  // The message the turn began with, or null for one the agent started.
  messageId: string | null;
  didWork: boolean;
  // No continue: a compaction we ran, or a guest's turn, which would run the
  // guest's request without the gate.
  noContinue: boolean;
}

export interface Refused {
  held: boolean;
  moving: boolean;
  continueId: string | null;
}

export function holdReason(accountId: string, onlyOne: boolean): string {
  return onlyOne
    ? `The Claude account "${getAccount(accountId)?.name ?? accountId}" is at its usage limit`
    : "All Claude accounts are at their usage limit";
}

export function afterRefusal(t: RefusedTurn, now = Date.now()): Refused {
  return db.transaction(() => {
    const { window, scope } = t.refusal;
    const known = seenWindows(t.accountId, { nowSec: now / 1000 });
    const fullest = [...known].sort((a, b) => b.pct - a.pct)[0];
    const resetsAt =
      t.refusal.resetsAt ??
      (fullest?.resetsAt && fullest.resetsAt > now ? fullest.resetsAt : null);
    const until = resetsAt ?? now + REFUSAL_FALLBACK_MS;
    recordRefusal(t.accountId, scope, until, now);
    // A refusal is a reading for the account, when it's about a whole window.
    if (window && scope === "all")
      recordReadings(
        [
          {
            window,
            utilization: 100,
            raw: 1,
            resetsAt,
            status: "rejected",
          },
        ],
        "refusal",
        t.sessionId,
        now,
        t.accountId
      );
    const choice = pickAccount(t.home, t.accountId, t.family, now);
    // A continue that was refused before it did anything: stop retrying.
    const again = !!t.messageId?.startsWith(CONTINUE_PREFIX) && !t.didWork;
    const held = !!choice.full || again;
    if (held) {
      const wakes = choice.full?.until ?? until;
      holdSession(
        t.sessionId,
        {
          kind: again ? "refused" : "full",
          until: wakes,
          reason: holdReason(
            t.accountId,
            !choice.full && choice.accountId === t.accountId
          ),
        },
        now
      );
      recordFill(t.accountId, t.sessionId, null, wakes, now);
    } else setMoving(t.sessionId, true);
    const continueId = t.noContinue
      ? null
      : `${CONTINUE_PREFIX}${t.messageId ?? now}`;
    if (continueId)
      enqueueFront(t.sessionId, {
        id: continueId,
        text: CONTINUE_TEXT,
        from: "agentos",
        origin: { kind: "event", label: "AgentOS" },
      });
    return { held, moving: !held, continueId };
  })();
}
