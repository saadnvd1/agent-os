/**
 * Resumes sessions held for a Claude account once one has room, and picks up
 * a move a restart left half done. Everything it needs is in SQLite, so a
 * restart loses nothing.
 */

import { releaseChat } from "../chat/runner";
import { runningWorkers } from "../chat/worker/client";
import { choiceFor } from "./for-session";
import { getSessionRow } from "./session";
import {
  forgetAccountState,
  holdSession,
  releaseHold,
  setMoving,
  setResumeTries,
  waitingSessions,
} from "./session-state";

const TICK_MS = 15_000;
// A few at a time, so sessions held together don't all fill the account again
// before its first reading comes back.
export const RELEASES_PER_TICK = 3;
const RETRY_FIRST_MS = 30_000;
const RETRY_MAX_MS = 30 * 60_000;

// Its agent didn't start: hold it, saying why, and try again later.
async function resume(
  id: string,
  tries: number,
  release: (sessionId: string) => Promise<void>,
  now: number
): Promise<void> {
  try {
    await release(id);
    setResumeTries(id, 0);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    console.error(`[accounts] resuming ${id} failed:`, why);
    const wait = Math.min(RETRY_FIRST_MS * 2 ** tries, RETRY_MAX_MS);
    holdSession(
      id,
      {
        kind: "retry",
        until: now + wait,
        reason: `Its agent couldn't start: ${why.slice(0, 160)}`,
      },
      now
    );
    setResumeTries(id, tries + 1);
  }
}

export interface TickDeps {
  release?: (sessionId: string) => Promise<void>;
  running?: () => string[];
}

export async function accountTick(
  {
    release = (id) => releaseChat(id, { rethrow: true }),
    running = runningWorkers,
  }: TickDeps = {},
  now = Date.now()
): Promise<string[]> {
  const released: string[] = [];
  for (const s of waitingSessions()) {
    const id = s.sessionId;
    try {
      const session = getSessionRow(id);
      const ours =
        session &&
        !session.archived_at &&
        session.agent_type === "claude" &&
        !session.model_provider;
      if (!ours) {
        forgetAccountState(id);
        await release(id);
        continue;
      }
      if (!s.holdKind) {
        // A live worker is still on its way out.
        if (running().includes(id)) continue;
        setMoving(id, false);
        await resume(id, s.resumeTries, release, now);
        continue;
      }
      if (released.length >= RELEASES_PER_TICK) continue;
      // A refusal waits for its reset, a failed start for its backoff.
      if (s.holdKind !== "full" && s.holdUntil && now < s.holdUntil) continue;
      const choice = choiceFor(session, now);
      if (choice.full) {
        if (choice.full.until !== s.holdUntil)
          holdSession(
            id,
            {
              kind: "full",
              until: choice.full.until,
              reason:
                (s.holdKind !== "retry" && s.holdReason) ||
                "No Claude account has room",
            },
            now
          );
        continue;
      }
      releaseHold(id);
      released.push(id);
      await resume(id, s.resumeTries, release, now);
    } catch (error) {
      console.error(`[accounts] releasing ${id} failed:`, error);
    }
  }
  return released;
}

export function startAccountTicker(): void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await accountTick();
    } catch (error) {
      console.error("[accounts] tick failed:", error);
    } finally {
      busy = false;
    }
  };
  setInterval(() => void tick(), TICK_MS).unref();
  void tick();
}
