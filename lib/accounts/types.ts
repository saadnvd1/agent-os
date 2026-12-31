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
}

// An account as the API returns it: the reference to its token only.
export interface AccountView {
  id: string;
  name: string;
  enabled: boolean;
  reference: string | null;
  project: string | null;
  desc: string | null;
  workspaces: { id: string; name: string }[];
}
