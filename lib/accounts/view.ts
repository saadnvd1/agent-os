import { describeSecretRef } from "../models/providers";
import { listAccounts, workspacesUsing } from "./store";
import type { AccountView } from "./types";

// What the screens and API show: where the token is, never the token.
export function accountViews(): AccountView[] {
  return listAccounts().map(({ id, name, enabled, secret }) => ({
    id,
    name,
    enabled,
    reference: secret ? describeSecretRef(secret) : null,
    project: secret?.kind === "tokenvault" ? secret.project : null,
    desc: secret?.kind === "tokenvault" ? (secret.desc ?? null) : null,
    workspaces: workspacesUsing(id),
  }));
}
