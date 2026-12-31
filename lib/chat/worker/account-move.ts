/**
 * When a chat worker leaves its Claude account. Only between turns: near the
 * limit, once background work is done (or not at all, past a set wait), or
 * after a refused turn. Leaving is the worker's usual retire: it closes, and
 * the next one resumes the conversation on the account chosen then.
 */

import type { Session } from "../../db";
import { pickAccount } from "../../accounts/choose";
import { recordFill } from "../../accounts/fills";
import { sessionFamily } from "../../accounts/for-session";
import { sessionAccount } from "../../accounts/resolve";
import {
  accountState,
  holdSession,
  setWaitSince,
} from "../../accounts/session-state";
import { backgroundWaitMs } from "../../accounts/spill";
import { standingOf } from "../../accounts/standing";
import { afterRefusal, holdReason } from "../continue";
import type { LimitRefusal } from "../events";
import { editQueued } from "../queued";

export class AccountMover {
  // It goes at the next boundary; `forced`, background work or not.
  leaving = false;
  forced = false;
  private refused: LimitRefusal | null = null;
  private timer?: NodeJS.Timeout;

  constructor(
    private session: Session,
    // Unset for another provider or agent: it never moves.
    private accountId: string | undefined,
    // Called when the wait for background work runs out after a refusal.
    private onForce: () => void
  ) {}

  private home(): string {
    return sessionAccount(this.session).id;
  }

  // Between turns, before anything more is sent: is it time to go?
  check(model: string | null, background: boolean, now = Date.now()): void {
    if (!this.accountId || this.leaving) return;
    const family = sessionFamily(model);
    const choice = pickAccount(this.home(), this.accountId, family, now);
    if (choice.full) {
      const standing = standingOf(this.accountId, family, now);
      if (standing.fullUntil !== null) {
        holdSession(
          this.session.id,
          {
            kind: "full",
            until: choice.full.until,
            reason: holdReason(this.accountId, false),
          },
          now
        );
        recordFill(
          this.accountId,
          this.session.id,
          null,
          standing.resetsAt,
          now
        );
      }
      return;
    }
    if (choice.accountId === this.accountId) {
      setWaitSince(this.session.id, null);
      return;
    }
    const since = accountState(this.session.id)?.waitSince ?? null;
    // Waited long enough: stay, and let a refused turn cause the move.
    if (since !== null && now - since >= backgroundWaitMs()) return;
    if (background) {
      if (since === null) setWaitSince(this.session.id, now);
      return;
    }
    this.leaving = true;
  }

  refuse(refusal: LimitRefusal): void {
    if (this.accountId && !this.leaving) this.refused = refusal;
  }

  get wasRefused(): boolean {
    return this.refused !== null;
  }

  // At the refused turn's end. `ended` names the background work a forced
  // move would cut off.
  settle(
    turn: {
      model: string | null;
      messageId: string | null;
      didWork: boolean;
      noContinue: boolean;
      background: () => string[];
    },
    now = Date.now()
  ): void {
    const refusal = this.refused;
    if (!refusal || !this.accountId) return;
    this.refused = null;
    const result = afterRefusal(
      {
        sessionId: this.session.id,
        accountId: this.accountId,
        home: this.home(),
        family: sessionFamily(turn.model),
        refusal,
        messageId: turn.messageId,
        didWork: turn.didWork,
        noContinue: turn.noContinue,
      },
      now
    );
    if (!result.moving) return;
    this.leaving = true;
    if (!turn.background().length) return;
    const since = accountState(this.session.id)?.waitSince ?? now;
    const force = () => {
      this.forced = true;
      const cut = turn.background();
      if (result.continueId && cut.length)
        editQueued(
          this.session.id,
          result.continueId,
          `Continue from where you stopped. Your account reached its usage limit, and moving you ended this background work: ${cut.join("; ")}.`
        );
      this.onForce();
    };
    const left = since + backgroundWaitMs() - now;
    if (left <= 0) return force();
    setWaitSince(this.session.id, since);
    this.timer = setTimeout(force, left);
    this.timer.unref?.();
  }

  dispose(): void {
    clearTimeout(this.timer);
  }
}
