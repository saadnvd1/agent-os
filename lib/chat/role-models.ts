/**
 * The model list in a role session's composer. A chat's own list is whatever
 * its agent reports (for Claude Code, only Claude's aliases), so an analyst
 * would never be offered Qwen, Pi's models or DeepSeek. An analyst's list is
 * the server's one catalog instead, with each model it can't move to greyed
 * and given the reason.
 */

import type { Session } from "../db";
import { modelDisplayName } from "../model-catalog";
import { modelCatalog, unconfiguredChoices } from "../models/catalog";
import { PI } from "../models/providers";
import { sessionModelRef } from "../models/resolve";
import { ANTHROPIC } from "../models/roles";
import { analystBlock } from "../models/usable";
import type { ChatModel } from "./events";
import { routedClaudeModels } from "../machines/routed-models";

const isAnalystChat = (s: Session) =>
  s.agent_role === "analyst" &&
  (s.agent_type === "claude" || s.agent_type === "pi");

// The session's model as a ref, which is what its list's values are.
export const composerModelValue = (s: Session): string =>
  s.agent_type === "pi" ? `${PI}/${s.model}` : sessionModelRef(s);

// The value a composer shows as picked: a ref where the list is the server's
// catalog or the chat runs on another provider, else the agent's own name.
export function composerPicked(
  session: Session,
  own: ChatModel[],
  models: ChatModel[],
  ownValue: string
): string {
  if (models !== own && isAnalystChat(session))
    return composerModelValue(session);
  return routedNow(session) ? composerModelValue(session) : ownValue;
}

// A Claude chat on this machine that isn't an analyst: its agent's own list,
// then the Claude Code models of Settings → Models' other providers
// (OmniRoute, DeepSeek…), each by its "provider/model" ref, so picking one
// moves the chat there (lib/models/session-model's setComposerModel).
const isPlainClaudeChat = (s: Session) =>
  s.agent_type === "claude" &&
  !isAnalystChat(s) &&
  (!s.host_id || s.host_id === "local");

// Whether the chat runs on another provider than Anthropic now.
const routedNow = (s: Session) =>
  !!s.model_provider && s.model_provider !== ANTHROPIC;

export function roleComposerModels(
  session: Session,
  own: ChatModel[]
): ChatModel[] {
  if (isPlainClaudeChat(session)) {
    let routed: ChatModel[];
    try {
      routed = routedClaudeModels([
        ...modelCatalog(),
        ...unconfiguredChoices(),
      ]).map((m) => ({ ...m, description: m.group }));
    } catch {
      return own;
    }
    return routed.length ? [...own, ...routed] : own;
  }
  if (!isAnalystChat(session)) return own;
  const agent = session.agent_type === "pi" ? "pi" : "claude";
  const list = [...modelCatalog(), ...unconfiguredChoices()].map(
    (c): ChatModel => {
      const disabled = analystBlock(c, { agent });
      return {
        value: c.ref,
        label: c.ref.startsWith(`${ANTHROPIC}/`)
          ? modelDisplayName(c.label)
          : c.label,
        description: c.group,
        ...(disabled && { disabled }),
      };
    }
  );
  return list.length ? list : own;
}
