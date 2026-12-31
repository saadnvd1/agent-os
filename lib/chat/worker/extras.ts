import type { Session } from "../../db";
import type { ChatStartOptions } from "../driver";
import { refreshSettings } from "../refresh";
import { accountEnv, sessionAccount } from "../../accounts/resolve";
import { MAIN_ACCOUNT } from "../../accounts/types";
import { sessionProviderEnv } from "../../models/launch";
import { childExtras } from "../../fork/extras";

export type RoleExtras = Pick<
  ChatStartOptions,
  | "systemAppend"
  | "mcpServers"
  | "allowedTools"
  | "disallowedTools"
  | "permissionMode"
  | "toolGuard"
> & {
  // A digest of the tools AgentOS gives this role (an orchestrator's): the
  // worker after a deploy tells the agent only when it changed.
  toolsDigest?: string;
  // Start over on a new conversation once its context passes this many
  // tokens (lib/chat/refresh); absent or 0, never.
  refresh?: { atTokens: number; role: "orchestrator" | "task" };
  // What the session's model provider needs in the agent's environment
  // (lib/models), its key fetched just now. Held by this process only.
  env?: Record<string, string>;
  // The Claude account this process runs on (lib/accounts); unset for other
  // agents and routed providers.
  accountId?: string;
  // Its name, when it signs in with a token of its own.
  accountName?: string;
};

// What a session's role adds to its chat. An orchestrator's module loads
// only for one; a task's chat gets its brief, as its terminal agent would.
export async function roleExtras(session: Session): Promise<RoleExtras> {
  const [extras, env, account] = await Promise.all([
    ownExtras(session),
    sessionProviderEnv(session),
    claudeAccount(session),
  ]);
  const fork = childExtras(session);
  const vars = { ...env, ...account?.env, ...fork?.env };
  return {
    ...extras,
    ...(Object.keys(vars).length > 0 && { env: vars }),
    ...(account && {
      accountId: account.id,
      accountName: account.name,
    }),
  };
}

// Only Claude's own agent gets an account's token: another provider's model,
// or another agent, never sees it.
async function claudeAccount(session: Session) {
  if (session.agent_type !== "claude" || session.model_provider) return null;
  const account = sessionAccount(session);
  return {
    id: account.id,
    name: account.id === MAIN_ACCOUNT ? undefined : account.name,
    env: await accountEnv(account),
  };
}

async function ownExtras(session: Session): Promise<RoleExtras> {
  if (session.role === "orchestrator")
    return (await import("../../orchestrator/worker")).orchestratorExtras(
      session
    );
  // A role's brief (and an analyst's) is the session's own system prompt.
  const own = session.system_prompt?.trim();
  if (!session.task_brief) return own ? { systemAppend: own } : {};
  const atTokens =
    session.task_status === "running" ? refreshSettings().taskTokens : 0;
  return {
    systemAppend: [session.task_brief, own].filter(Boolean).join("\n\n"),
    ...(atTokens > 0 && { refresh: { atTokens, role: "task" as const } }),
  };
}
