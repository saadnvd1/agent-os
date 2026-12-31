import { randomUUID } from "crypto";
import { z } from "zod";
import { db } from "../db";
import { refName } from "../models/config";
import type { SecretRef } from "../models/providers";
import { MAIN_ACCOUNT, type ClaudeAccount } from "./types";

const name = z.string().trim().min(1, "Name is required").max(60);

export const newAccountSchema = z.strictObject({
  name,
  project: refName,
  // Required: without it, a project holding several entries prints them all.
  desc: refName,
});

export const accountPatchSchema = z.strictObject({
  name: name.optional(),
  project: refName.optional(),
  desc: refName.optional(),
  enabled: z.boolean().optional(),
  spill: z.boolean().optional(),
});

interface Row {
  id: string;
  name: string;
  secret: string | null;
  enabled: number;
  spill: number;
}

function toAccount(row: Row): ClaudeAccount {
  let secret: SecretRef | null = null;
  if (row.secret) secret = JSON.parse(row.secret) as SecretRef;
  return {
    id: row.id,
    name: row.name,
    secret,
    enabled: !!row.enabled,
    spill: !!row.spill,
  };
}

export function listAccounts(): ClaudeAccount[] {
  return (
    db
      .prepare(
        `SELECT id, name, secret, enabled, spill FROM claude_accounts
         ORDER BY id != 'main', created_at, rowid`
      )
      .all() as Row[]
  ).map(toAccount);
}

export function getAccount(id: string): ClaudeAccount | null {
  const row = db
    .prepare(
      `SELECT id, name, secret, enabled, spill FROM claude_accounts WHERE id = ?`
    )
    .get(id) as Row | undefined;
  return row ? toAccount(row) : null;
}

const reference = (project: string, desc: string) =>
  JSON.stringify({ kind: "tokenvault", project, desc });

export function createAccount(input: unknown): ClaudeAccount {
  const a = newAccountSchema.parse(input);
  const id = randomUUID();
  db.prepare(
    `INSERT INTO claude_accounts (id, name, secret, created_at) VALUES (?, ?, ?, ?)`
  ).run(id, a.name, reference(a.project, a.desc), Date.now());
  return getAccount(id)!;
}

export function updateAccount(
  id: string,
  input: unknown
): ClaudeAccount | null {
  const patch = accountPatchSchema.parse(input);
  const current = getAccount(id);
  if (!current) return null;
  let secret = current.secret && JSON.stringify(current.secret);
  if (patch.project !== undefined || patch.desc !== undefined) {
    if (id === MAIN_ACCOUNT)
      throw new Error("Main is this machine's Claude login: it has no token");
    const was =
      current.secret?.kind === "tokenvault" ? current.secret : undefined;
    const project = patch.project ?? was?.project;
    const desc = patch.desc ?? was?.desc;
    if (!project || !desc) throw new Error("Give a project and a description");
    secret = reference(project, desc);
  }
  db.prepare(
    `UPDATE claude_accounts SET name = ?, secret = ?, enabled = ?, spill = ? WHERE id = ?`
  ).run(
    patch.name ?? current.name,
    secret,
    (patch.enabled ?? current.enabled) ? 1 : 0,
    (patch.spill ?? current.spill) ? 1 : 0,
    id
  );
  return getAccount(id);
}

export function workspacesUsing(id: string): { id: string; name: string }[] {
  return db
    .prepare(
      `SELECT id, name FROM workspaces WHERE account_id = ? ORDER BY name`
    )
    .all(id) as { id: string; name: string }[];
}

// Its readings and usage rows keep its id: history isn't rewritten.
export function removeAccount(id: string): boolean {
  if (id === MAIN_ACCOUNT) throw new Error("Main can't be removed");
  const used = workspacesUsing(id);
  if (used.length)
    throw new Error(
      `Move ${used.map((w) => w.name).join(", ")} to another account first`
    );
  return (
    db.prepare(`DELETE FROM claude_accounts WHERE id = ?`).run(id).changes > 0
  );
}
