/**
 * Which account a piece of work runs on, and what its agent needs for it.
 * The token is fetched when a process starts and lives only in that process's
 * environment. Anything wrong throws or stops the start: work never moves to
 * another account by itself.
 */

import { db, type Session } from "../db";
import { shellQuote } from "../hosts/ssh";
import { describeSecretRef } from "../models/providers";
import { sessionWorkspace } from "../models/resolve";
import {
  resolveSecret,
  secretShellExpansion,
  type SecretCommand,
} from "../models/secrets";
import { getAccount } from "./store";
import { MAIN_ACCOUNT, type ClaudeAccount } from "./types";

export function workspaceAccountId(workspaceId: string | null): string {
  if (!workspaceId) return MAIN_ACCOUNT;
  const row = db
    .prepare(`SELECT account_id FROM workspaces WHERE id = ?`)
    .get(workspaceId) as { account_id: string } | undefined;
  return row?.account_id ?? MAIN_ACCOUNT;
}

export function workspaceAccount(workspaceId: string | null): ClaudeAccount {
  const id = workspaceAccountId(workspaceId);
  const account = getAccount(id);
  if (!account)
    throw new Error("This workspace's Claude account no longer exists");
  return account;
}

// The home another machine sent a session with (./carried), its own or the
// one it was forked from.
export function carriedHome(sessionId: string): ClaudeAccount | null {
  const row = db
    .prepare(
      `SELECT h.account_id FROM session_home_accounts h
       WHERE h.session_id = @id OR h.session_id =
         (SELECT parent_session_id FROM sessions WHERE id = @id)
       ORDER BY h.session_id != @id LIMIT 1`
    )
    .get({ id: sessionId }) as { account_id: string } | undefined;
  return row ? getAccount(row.account_id) : null;
}

export const sessionAccount = (
  session: Pick<Session, "workspace_id" | "project_id"> & { id?: string }
): ClaudeAccount =>
  (session.id ? carriedHome(session.id) : null) ??
  workspaceAccount(sessionWorkspace(session));

export const offText = (a: ClaudeAccount) =>
  `The Claude account "${a.name}" is turned off (Settings > Claude accounts)`;

export const unreadableText = (a: ClaudeAccount) =>
  `Couldn't read the token for the Claude account "${a.name}" (${describeSecretRef(a.secret ?? undefined)}). No other account was used in its place.`;

// Inherited keys or an endpoint would outrank the token, or send it elsewhere.
const OUTRANKS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
];

// What an agent's environment needs for this account. Nothing for main: the
// CLI's own login is the default.
export async function accountEnv(
  account: ClaudeAccount,
  exec?: SecretCommand
): Promise<Record<string, string>> {
  if (!account.enabled) throw new Error(offText(account));
  if (account.id === MAIN_ACCOUNT) return {};
  if (!account.secret) throw new Error(unreadableText(account));
  const token = await resolveSecret(account.secret, exec).catch(() => {
    throw new Error(unreadableText(account));
  });
  // A table of entries, or an error printed to stdout, is not a token.
  if (/\s/.test(token)) throw new Error(unreadableText(account));
  return {
    CLAUDE_CODE_OAUTH_TOKEN: token,
    ...Object.fromEntries(OUTRANKS.map((k) => [k, ""])),
  };
}

const stopShell = (why: string) =>
  `printf '%s\\n' ${shellQuote(why)}; exec "\${SHELL:-/bin/sh}" -l`;

// The same for a terminal launch, as shell text run before the agent: it
// ends in a plain shell with the reason instead of starting the agent.
export function accountShell(account: ClaudeAccount): string {
  if (!account.enabled) return `${stopShell(offText(account))}; `;
  if (account.id === MAIN_ACCOUNT) return "";
  if (!account.secret) return `${stopShell(unreadableText(account))}; `;
  return (
    `aos_t=${secretShellExpansion(account.secret)} || aos_t=''; ` +
    `case "$aos_t" in ''|*[[:space:]]*) ${stopShell(unreadableText(account))};; esac; ` +
    `export CLAUDE_CODE_OAUTH_TOKEN="$aos_t"; unset aos_t ${OUTRANKS.join(" ")}; `
  );
}

// An ssh host has only its own login: refused there rather than run on it.
export function remoteAccountShell(account: ClaudeAccount): string {
  if (account.id === MAIN_ACCOUNT) return "";
  return `${stopShell(`This workspace uses the Claude account "${account.name}", which can't be used over ssh. Link the machine, or set the workspace to Main.`)}; `;
}

// Why Claude work in this workspace can't start now, or null.
export function accountOffReason(workspaceId: string | null): string | null {
  const account = workspaceAccount(workspaceId);
  return account.enabled ? null : offText(account);
}
