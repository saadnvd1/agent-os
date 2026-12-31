/**
 * A Claude account AgentOS can run agents on. Imported by the browser too, so
 * no Node modules here. `secret` says where its token lives, never the token.
 */

import type { SecretRef } from "../models/providers";

// The built-in account: the CLI's own login on this machine, no token set.
export const MAIN_ACCOUNT = "main";

export interface ClaudeAccount {
  id: string;
  name: string;
  secret: SecretRef | null;
  enabled: boolean;
  // Sessions may move away from it when it fills, and others move to it.
  spill: boolean;
}

// An account as the API returns it: the reference to its token only.
export interface AccountView {
  id: string;
  name: string;
  enabled: boolean;
  spill: boolean;
  reference: string | null;
  kind: "tokenvault" | "keychain" | null;
  // A tokenvault reference's two parts, or a Keychain one's.
  project: string | null;
  desc: string | null;
  service: string | null;
  account: string | null;
  workspaces: { id: string; name: string }[];
}

// An account filling up, and the sessions it moved away or left holding.
export interface AccountEvent {
  id: number;
  accountId: string;
  account: string;
  at: number;
  resetsAt: number | null;
  moved: number;
  held: number;
}

export interface AccountsOverview {
  accounts: AccountView[];
  // Sessions move to another account when theirs is nearly full.
  spill: boolean;
  events: AccountEvent[];
}
