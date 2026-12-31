/**
 * The account a session's next Claude process starts on: home while it has
 * room, and while its prompt cache is warm, the account it was already on.
 */

import type { Session } from "../db";
import type { SecretCommand } from "../models/secrets";
import { resolveModelForAgent } from "../model-catalog";
import { pickAccount, type Choice } from "./choose";
import { recordFill } from "./fills";
import { modelFamily, recordRefusal, type ModelFamily } from "./refusals";
import { accountEnv, sessionAccount } from "./resolve";
import { getSessionRow } from "./session";
import { moveAtPct } from "./spill";
import { standingOf } from "./standing";
import { startedAccountId } from "./starts";
import { getAccount } from "./store";
import type { ClaudeAccount } from "./types";

// A conversation with no measured cache lifetime is taken to keep one hour.
const CACHE_TTL_MS = 3_600_000;
// A spill account whose token can't be read is left alone this long.
const UNREADABLE_MS = 10 * 60_000;

type Row = Pick<
  Session,
  | "id"
  | "model"
  | "workspace_id"
  | "project_id"
  | "claude_session_id"
  | "chat_context"
  | "parent_session_id"
>;

export const sessionFamily = (model: string | null | undefined): ModelFamily =>
  modelFamily(model?.trim() || resolveModelForAgent("claude", null));

function cacheWarm(session: Row, now: number): boolean {
  if (!session.claude_session_id || !session.chat_context) return false;
  try {
    const c = JSON.parse(session.chat_context) as {
      at?: number;
      cacheTtlMs?: number;
    };
    return !!c.at && now - c.at < (c.cacheTtlMs ?? CACHE_TTL_MS);
  } catch {
    return false;
  }
}

// Where it was last, if that's still worth holding on to.
function currentAccount(session: Row, now: number): string | null {
  const own = startedAccountId(session.id);
  if (own) return cacheWarm(session, now) ? own : null;
  const parent = session.parent_session_id;
  const from = parent ? getSessionRow(parent) : undefined;
  return from && cacheWarm(from, now) ? startedAccountId(from.id) : null;
}

export function choiceFor(session: Row, now = Date.now()): Choice {
  return pickAccount(
    sessionAccount(session).id,
    currentAccount(session, now),
    sessionFamily(session.model),
    now
  );
}

// For a terminal launch or a one-off run, with no conversation to keep warm.
export const spillAccount = (
  home: ClaudeAccount,
  model?: string | null,
  now = Date.now()
): ClaudeAccount =>
  getAccount(pickAccount(home.id, null, sessionFamily(model), now).accountId) ??
  home;

export const launchAccount = (session: Row): ClaudeAccount =>
  getAccount(choiceFor(session).accountId) ?? sessionAccount(session);

// The account and environment for a process about to start. A move off a
// full account is counted here, when the new process really gets another.
export async function accountForStart(
  session: Row,
  exec?: SecretCommand
): Promise<{ account: ClaudeAccount; env: Record<string, string> }> {
  const home = sessionAccount(session);
  const previous = startedAccountId(session.id);
  const choice = choiceFor(session);
  let account = getAccount(choice.accountId) ?? home;
  let env: Record<string, string>;
  try {
    env = await accountEnv(account, exec);
  } catch (error) {
    if (account.id === home.id) throw error;
    recordRefusal(account.id, "all", Date.now() + UNREADABLE_MS);
    console.error(
      `${new Date().toISOString()} [accounts] can't use "${account.name}" for ${session.id}: its token couldn't be read`
    );
    account = home;
    env = await accountEnv(home, exec);
  }
  if (previous && previous !== account.id) {
    const left = standingOf(previous, sessionFamily(session.model));
    if (left.pct >= moveAtPct())
      recordFill(previous, session.id, account.id, left.resetsAt);
  }
  return { account, env };
}
