import type { AgentType } from "./providers";
import { AGENT_DEFAULT_MODEL } from "./providers/registry";
import { supportsChat } from "./chat/capabilities";

export interface ModelOption {
  value: string;
  label: string;
}

// Claude Code's family aliases always resolve to the newest model in each.
const CLAUDE_MODEL_OPTIONS: ModelOption[] = [
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet" },
  { value: "fable", label: "Fable" },
  { value: "haiku", label: "Haiku" },
];

// Codex models for a ChatGPT sign-in, from learn.chatgpt.com/docs/models on
// 2026-12-21. GPT-6.3 Astra shows only on eligible plans; GPT-5.6 left the
// picker 2026-12-02 and GPT-5.5 retired from sign-in 2026-10-14.
const CODEX_MODEL_OPTIONS: ModelOption[] = [
  { value: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { value: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  { value: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
  { value: "gpt-6-luna", label: "GPT-6 Luna" },
];

// Current Gemini models as of 2026-10 (ai.google.dev/gemini-api/docs/models).
// The 2.5 family and the 3.x previews are superseded or shut down.
const GEMINI_MODEL_OPTIONS: ModelOption[] = [
  { value: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro Preview" },
  { value: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
  { value: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite" },
];

// Agents whose models depend on the user's own providers and logins
// (OpenCode, Pi…): the agent picks, and chat lists what it reports.
const AGENT_DEFAULT_OPTIONS: ModelOption[] = [
  { value: AGENT_DEFAULT_MODEL, label: "Agent's default" },
];

const MODEL_OPTIONS_BY_AGENT: Partial<Record<AgentType, ModelOption[]>> = {
  claude: CLAUDE_MODEL_OPTIONS,
  codex: CODEX_MODEL_OPTIONS,
  gemini: GEMINI_MODEL_OPTIONS,
};

const DEFAULT_MODEL_BY_AGENT: Partial<Record<AgentType, string>> = {
  claude: "opus",
  codex: "gpt-6.2-sol",
  gemini: "gemini-3.8-flash",
};

export function hasStaticModelCatalog(agentType: string): boolean {
  return agentType in MODEL_OPTIONS_BY_AGENT;
}

// A chat agent with no fixed list: it reports what it can run itself.
export const discoversModels = (agentType: string): boolean =>
  supportsChat(agentType) && !hasStaticModelCatalog(agentType);

export function getModelOptions(agentType: AgentType): ModelOption[] {
  return MODEL_OPTIONS_BY_AGENT[agentType] ?? AGENT_DEFAULT_OPTIONS;
}

export function getDefaultModelForAgent(agentType: AgentType): string {
  return (
    DEFAULT_MODEL_BY_AGENT[agentType] ??
    getModelOptions(agentType)[0]?.value ??
    AGENT_DEFAULT_MODEL
  );
}

export function isSupportedModelForAgent(
  agentType: AgentType,
  model: string | null | undefined
): boolean {
  if (!model) {
    return false;
  }

  return getModelOptions(agentType).some((option) => option.value === model);
}

export function resolveModelForAgent(
  agentType: AgentType,
  model: string | null | undefined
): string {
  const normalizedModel =
    typeof model === "string" && model.trim() ? model.trim() : null;

  if (normalizedModel && isSupportedModelForAgent(agentType, normalizedModel)) {
    return normalizedModel;
  }

  return getDefaultModelForAgent(agentType);
}

// A readable name for a model id: "claude-opus-5-5" is "Opus 5.5", the alias
// "opus" is "Opus". An id it can't read passes through unchanged.
export function modelDisplayName(id: string): string {
  const alias = CLAUDE_MODEL_OPTIONS.find((o) => o.value === id);
  if (alias) return alias.label;
  const m = /^claude-([a-z]+)-(\d{1,2}(?:-\d{1,2})*)(?:-\d{8})?$/.exec(id);
  if (!m) return id;
  const family = m[1][0].toUpperCase() + m[1].slice(1);
  return `${family} ${m[2].replace(/-/g, ".")}`;
}
