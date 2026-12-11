/**
 * The models of Settings → Models' other providers (OmniRoute, DeepSeek,
 * Z.ai…) as the new-session form lists them under Claude: Claude Code runs
 * them through the provider's endpoint. Each is its full "provider/model"
 * ref, so the start routes it rather than reading it as a Claude alias.
 */

import type { ModelChoice } from "../models/catalog";
import { ANTHROPIC } from "../models/roles";
import type { CatalogModel } from "./types";

// Why a routed model can't start a session now, or null when it can.
export function routedBlock(
  c: Pick<ModelChoice, "unusable" | "availability">
): string | null {
  if (c.unusable) return c.unusable;
  if (c.availability.state === "down")
    return c.availability.error
      ? `Not answering (${c.availability.error})`
      : "Not answering";
  return null;
}

export function routedClaudeModels(choices: ModelChoice[]): CatalogModel[] {
  return choices
    .filter((c) => c.agent === "claude" && !c.ref.startsWith(`${ANTHROPIC}/`))
    .map((c) => {
      const disabled = routedBlock(c);
      return {
        value: c.ref,
        label: c.label,
        group: c.group,
        // A chat only: the endpoint and key go into its worker.
        description: "Runs as a chat",
        ...(disabled && { disabled }),
      };
    });
}
