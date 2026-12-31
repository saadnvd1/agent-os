import { describeSecretRef } from "../models/providers";
import { recentFills } from "./fills";
import { spillEnabled } from "./spill";
import { listAccounts, workspacesUsing } from "./store";
import type { AccountsOverview, AccountView } from "./types";

export const accountsOverview = (): AccountsOverview => ({
  accounts: accountViews(),
  spill: spillEnabled(),
  events: recentFills(),
});

// What the screens and API show: where the token is, never the token.
export function accountViews(): AccountView[] {
  return listAccounts().map(({ id, name, enabled, spill, secret }) => ({
    id,
    name,
    enabled,
    spill,
    reference: secret ? describeSecretRef(secret) : null,
    project: secret?.kind === "tokenvault" ? secret.project : null,
    desc: secret?.kind === "tokenvault" ? (secret.desc ?? null) : null,
    workspaces: workspacesUsing(id),
  }));
}
