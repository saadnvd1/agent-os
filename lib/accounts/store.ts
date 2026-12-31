import { randomUUID } from "crypto";
import { z } from "zod";
import { db } from "../db";
import { refName } from "../models/config";
import type { SecretRef } from "../models/providers";
import { MAIN_ACCOUNT, type ClaudeAccount } from "./types";

const name = z.string().trim().min(1, "Name is required").max(60);

// Where a token may be kept: never an environment variable, which every
// process on the machine would inherit.
const kind = z.enum(["tokenvault", "keychain"]);

export const newAccountSchema = z.union([
  z.strictObject({
    name,
    kind: z.literal("tokenvault").optional(),
    project: refName,
    // Required: without it, a project holding several entries prints them all.
    desc: refName,
  }),
  z.strictObject({
    name,
    kind: z.literal("keychain"),
    service: refName,
    account: refName.optional(),
  }),
]);

export const accountPatchSchema = z.strictObject({
  name: name.optional(),
  kind: kind.optional(),
  project: refName.optional(),
  desc: refName.optional(),
  service: refName.optional(),
  account: refName.optional(),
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

const storedReference = z.union([
  z.object({
    kind: z.literal("tokenvault"),
    project: z.string(),
    desc: z.string().optional(),
  }),
  z.object({
    kind: z.literal("keychain"),
    service: z.string(),
    account: z.string().optional(),
  }),
]);

// A damaged row makes only that account unreadable, never every lookup.
function readReference(text: string): SecretRef | null {
  try {
    return storedReference.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

function toAccount(row: Row): ClaudeAccount {
  const secret = row.secret ? readReference(row.secret) : null;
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

const reference = (ref: SecretRef) => JSON.stringify(ref);

type Patch = z.infer<typeof accountPatchSchema>;

// The reference a patch asks for, or null when it leaves the token alone.
// Fields it doesn't give are kept, as long as the kind stays the same.
function patchedReference(
  current: SecretRef | null,
  patch: Patch
): SecretRef | null {
  const fields = [patch.kind, patch.project, patch.desc, patch.service];
  if (fields.every((f) => f === undefined) && patch.account === undefined)
    return null;
  const next =
    patch.kind ??
    (patch.service !== undefined || patch.account !== undefined
      ? "keychain"
      : patch.project !== undefined || patch.desc !== undefined
        ? "tokenvault"
        : current?.kind);
  if (next === "keychain") {
    const was = current?.kind === "keychain" ? current : undefined;
    const service = patch.service ?? was?.service;
    if (!service) throw new Error("Give the Keychain item's service name");
    const account = patch.account ?? was?.account;
    return { kind: "keychain", service, ...(account && { account }) };
  }
  const was = current?.kind === "tokenvault" ? current : undefined;
  const project = patch.project ?? was?.project;
  const desc = patch.desc ?? was?.desc;
  if (!project || !desc) throw new Error("Give a project and a description");
  return { kind: "tokenvault", project, desc };
}

export function createAccount(input: unknown): ClaudeAccount {
  const a = newAccountSchema.parse(input);
  const id = randomUUID();
  db.prepare(
    `INSERT INTO claude_accounts (id, name, secret, created_at) VALUES (?, ?, ?, ?)`
  ).run(
    id,
    a.name,
    reference(
      a.kind === "keychain"
        ? {
            kind: "keychain",
            service: a.service,
            ...(a.account && { account: a.account }),
          }
        : { kind: "tokenvault", project: a.project, desc: a.desc }
    ),
    Date.now()
  );
  return getAccount(id)!;
}

export function updateAccount(
  id: string,
  input: unknown
): ClaudeAccount | null {
  const patch = accountPatchSchema.parse(input);
  const current = getAccount(id);
  if (!current) return null;
  const token = [patch.kind, patch.project, patch.desc, patch.service];
  if (
    id === MAIN_ACCOUNT &&
    [...token, patch.account].some((f) => f !== undefined)
  )
    throw new Error("Main is this machine's Claude login: it has no token");
  const ref = patchedReference(current.secret, patch);
  const kept = ref ?? current.secret;
  const secret = kept && reference(kept);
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
  const { n } = db
    .prepare(
      `SELECT COUNT(*) AS n FROM session_home_accounts h
       JOIN session_rows s ON s.id = h.session_id
       WHERE h.account_id = ? AND s.archived_at IS NULL
         AND (s.task_status IS NULL OR s.task_status IN ('running', 'moving'))`
    )
    .get(id) as { n: number };
  if (n)
    throw new Error(
      `${n} unfinished session${n === 1 ? "" : "s"} sent from another machine use it: finish them first`
    );
  return (
    db.prepare(`DELETE FROM claude_accounts WHERE id = ?`).run(id).changes > 0
  );
}
