/**
 * A task or session sent to a linked machine takes the name of its home
 * account with it, never the token or where it's kept. The other machine
 * runs it on its own account of that name, or refuses it.
 */

import os from "os";
import { db } from "../db";
import { getProject } from "../projects";
import { carriedHome, offText, workspaceAccountId } from "./resolve";
import { listAccounts } from "./store";
import { MAIN_ACCOUNT, type ClaudeAccount } from "./types";

// What goes with it. Main says nothing: the other machine's own setup decides.
export const carriedName = (account: ClaudeAccount): string | undefined =>
  account.id === MAIN_ACCOUNT ? undefined : account.name;

/**
 * This machine's account for a carried name; null when none was carried.
 * Callers ask before they clone or create anything.
 */
export function matchCarried(value: unknown): ClaudeAccount | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 200)
    throw new Error("Bad Claude account name");
  const name = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 60);
  const found = listAccounts().filter(
    (a) => a.name.trim().toLowerCase() === name.toLowerCase()
  );
  if (found.length !== 1)
    throw new Error(
      `${os.hostname()} has ${found.length ? "several Claude accounts" : "no Claude account"} named "${name}", which this work runs on. Give it exactly one there (Settings > Claude accounts).`
    );
  if (!found[0].enabled) throw new Error(offText(found[0]));
  return found[0];
}

// Kept only when this machine would have picked another, so work that comes
// back to its own workspace follows that workspace again.
export function keepHomeAccount(
  sessionId: string,
  account: ClaudeAccount | null
): void {
  if (!account) return;
  const row = db
    .prepare(`SELECT workspace_id, project_id FROM sessions WHERE id = ?`)
    .get(sessionId) as
    { workspace_id: string | null; project_id: string | null } | undefined;
  if (!row) return;
  const workspaceId =
    row.workspace_id ??
    (row.project_id
      ? (getProject(row.project_id)?.workspace_id ?? null)
      : null);
  if (workspaceAccountId(workspaceId) === account.id) return;
  db.prepare(
    `INSERT OR REPLACE INTO session_home_accounts (session_id, account_id) VALUES (?, ?)`
  ).run(sessionId, account.id);
}

/** A fork carries on its parent's conversation, so on the same account. */
export const inheritHome = (forkId: string, parentId: string): void =>
  keepHomeAccount(forkId, carriedHome(parentId));

// Whether an error, ours or a linked machine's, is a carried name refused.
export const isAccountRefusal = (message: string): boolean =>
  /has (no Claude account|several Claude accounts) named "|The Claude account ".*" is turned off/.test(
    message
  );
