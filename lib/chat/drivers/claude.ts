import { documentBlocks } from "../../attachments/message";
import { sessionBaseEnv } from "../../agents/server-env";
import { randomUUID } from "crypto";
import {
  getSessionMessages,
  query,
  type McpServerStatus,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { ChatDriver, ChatConversation } from "../driver";
import type { DriverEvent, FileSuggestion, McpServerView } from "../events";
import { InputQueue } from "../queue";
import {
  Approvals,
  compactedHooks,
  isPlanFile,
  preToolUseHooks,
  sdkMode,
} from "./claude-approvals";
import { toChatContext, usageTotals } from "../context";
import { cacheTtlMs } from "../stale";
import { ClaudeMapper, toCommand, type ClaudeMessage } from "./claude-mapper";
import { createLimitWatch } from "./claude-limit";
import { SuggestionTrace } from "./suggestion-trace";
import {
  redact,
  SECRET_PARAM,
  URL_USERINFO,
} from "../../orchestrator/untrusted";
import { NO_ATTRIBUTION } from "../../agents/attribution";
import { SUBAGENTS_ENV } from "../../models/subagent-env";
import { parseSubagentEnv, subagentModelHook } from "../../models/subagents";
import { callFromAssistant } from "../../usage/calls";
import { canSignIn, claudeMcpAuth } from "./claude-mcp-auth";

// Claude Code through the Agent SDK, signed in with the user's own Claude
// Code login. Asks for approval through chat cards unless given full access,
// and checkpoints files so a message's changes can be undone.
// The conversation's last entry before a message, so it can continue as if
// the message was never sent.
async function entryBefore(
  sessionId: string,
  cwd: string,
  uuid: string
): Promise<string | null | undefined> {
  const chain = (await getSessionMessages(sessionId, { dir: cwd })).filter(
    (m) => !m.parent_tool_use_id
  );
  const i = chain.findIndex((m) => m.uuid === uuid);
  if (i === -1) return undefined;
  return i === 0 ? null : chain[i - 1].uuid;
}

const firstLine = (text?: string) => {
  const line = text?.trim().split("\n")[0];
  return line
    ? line.length > 160
      ? `${line.slice(0, 159)}…`
      : line
    : undefined;
};

// A server's error text can quote its URL, and with it a key: shown and
// stored redacted, on one line, and short.
function cleanError(text?: string): string | undefined {
  if (!text) return undefined;
  const line = redact(
    text
      .replace(URL_USERINFO, "$1[redacted]@")
      .replace(SECRET_PARAM, "$1[redacted]")
  )
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .trim();
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

export function cleanMcpError(text?: string): string | undefined {
  return cleanError(text);
}

export function mcpView(s: McpServerStatus): McpServerView {
  return {
    name: s.name,
    status: s.status,
    scope: s.source ?? s.scope,
    version: s.serverInfo?.version,
    error: cleanError(s.error),
    ...(canSignIn(s) && { signIn: true }),
    tools: (s.tools ?? []).map((t) => ({
      name: t.name,
      description: firstLine(t.description),
    })),
  };
}

// Claude Code's answer to a file_suggestions request, as files and folders
// (a folder's path ends in "/"). Anything not shaped like that is dropped.
export function toFileSuggestions(response: unknown): FileSuggestion[] {
  const list = (response as { suggestions?: unknown } | undefined)?.suggestions;
  if (!Array.isArray(list)) return [];
  return list
    .map((s) => (s as { path?: unknown } | null)?.path)
    .filter(
      (p): p is string => typeof p === "string" && p.replace(/\/+$/, "") !== ""
    )
    .map((p) =>
      p.endsWith("/")
        ? { path: p.replace(/\/+$/, ""), dir: true }
        : { path: p, dir: false }
    );
}

// Claude Code's own @mention matching, through a control request the SDK
// has no method for.
async function fileSuggestions(
  q: ReturnType<typeof query>,
  text: string
): Promise<FileSuggestion[]> {
  const control = q as unknown as {
    request(r: {
      subtype: "file_suggestions";
      query: string;
    }): Promise<{ response?: unknown }>;
  };
  const r = await control.request({ subtype: "file_suggestions", query: text });
  return toFileSuggestions(r.response);
}

// The plan file an assistant message writes, if it writes one. Only writes
// count: in plan mode the plan file is the one thing the agent may change,
// while a plans folder it merely reads holds someone else's plans.
const WRITES = new Set(["Write", "Edit", "MultiEdit"]);
export function writtenPlanFile(m: ClaudeMessage): string | undefined {
  if (m.type !== "assistant" || !Array.isArray(m.message?.content)) return;
  for (const b of m.message.content) {
    const path = (b.input as { file_path?: unknown } | undefined)?.file_path;
    if (b.type === "tool_use" && WRITES.has(b.name ?? "") && isPlanFile(path))
      return path;
  }
}

export const claudeDriver: ChatDriver = {
  id: "claude",
  backgroundTasks: true,

  // Claude Code reports its commands, skills and models while starting up,
  // before any message, so a short-lived start tells the composer what's
  // available without spending a turn.
  async discover({ cwd, env, signal }) {
    const input = new InputQueue<SDKUserMessage>();
    const q = query({
      prompt: input,
      options: {
        cwd,
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        env: { ...sessionBaseEnv(), ...env },
      },
    });
    try {
      // An agent that hangs while starting is closed below, not left behind.
      const init = await Promise.race([
        q.initializationResult(),
        new Promise<never>((_, reject) => {
          if (signal?.aborted) reject(signal.reason);
          signal?.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
      ]);
      return {
        commands: (init.commands ?? []).map(toCommand),
        models: (init.models ?? []).map((m) => ({
          value: m.value,
          label: m.displayName,
          description: m.description,
        })),
      };
    } finally {
      input.end();
      q.close();
    }
  },

  start(options): ChatConversation {
    const input = new InputQueue<SDKUserMessage>();
    const out = new InputQueue<DriverEvent>();
    let planFile: string | undefined;
    const approvals = new Approvals(
      (e) => out.push(e),
      () => planFile
    );
    let access = options.access;
    let plan = !options.permissionMode && !!options.plan;
    // The mode the CLI is in. Asking again for the same one waits on the
    // CLI starting up (seconds, on a new worker) for nothing.
    let applied = sdkMode(access, plan);
    const applyMode = async () => {
      const mode = sdkMode(access, plan);
      if (mode === applied) return;
      const before = applied;
      applied = mode;
      await q.setPermissionMode(mode).catch((error: unknown) => {
        if (applied === mode) applied = before;
        throw error;
      });
    };
    const q = query({
      prompt: input,
      options: {
        cwd: options.cwd,
        model: options.model,
        resume: options.resumeId ?? undefined,
        resumeSessionAt: options.resumeAt ?? undefined,
        permissionMode: options.permissionMode ?? sdkMode(access, plan),
        allowDangerouslySkipPermissions: true,
        canUseTool: approvals.canUseTool,
        mcpServers: options.mcpServers,
        strictMcpConfig: options.strictMcpConfig,
        allowedTools: options.allowedTools,
        disallowedTools: options.disallowedTools,
        hooks: {
          PreToolUse: preToolUseHooks(
            approvals,
            options.toolGuard,
            subagentHook(options.env),
            options.guestGate && { gate: options.guestGate, cwd: options.cwd }
          ),
          ...(options.compactContext && {
            SessionStart: compactedHooks(options.compactContext),
          }),
        },
        settings: { attribution: NO_ATTRIBUTION },
        enableFileCheckpointing: true,
        includePartialMessages: true,
        // Each background task has its own Stop, so Stop on the turn spares
        // them.
        perTaskStopAffordance: true,
        // A guess at the next message after each turn (not the first, nor
        // in plan mode), sent after the result.
        promptSuggestions: true,
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: options.systemAppend,
        },
        env: {
          ...sessionBaseEnv(),
          ...options.env,
          // When the agent is done with every turn it had queued: the end
          // of a turn that never sent its result.
          CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
        },
      },
    });
    const mapper = new ClaudeMapper(options.accountName);
    const trace = new SuggestionTrace(
      (line) => console.error(`${new Date().toISOString()} ${line}`),
      () => plan
    );
    let sessionId = options.resumeId ?? null;
    // The prompt-cache lifetime its turns write with (lib/chat/stale).
    let cacheTtl: number | undefined;

    // What the agent restored on starting: a resumed conversation's totals
    // when its last process saved them, nothing otherwise. Each turn's cost
    // is measured from here.
    void q
      .usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
        skipBehaviors: true,
      })
      .then((u) =>
        out.push({
          type: "usage_start",
          totals: usageTotals(u.session.model_usage, u.session.total_cost_usd),
        })
      )
      .catch(() => {});

    const agents = new Map<string, string>();
    const limit = createLimitWatch();
    void (async () => {
      try {
        for await (const message of q) {
          const m = message as unknown as ClaudeMessage;
          if (m.session_id) sessionId = m.session_id;
          planFile = writtenPlanFile(m) ?? planFile;
          trace.message(m);
          for (const e of usageEvents(m, agents)) out.push(e);
          for (const e of limit(m)) out.push(e);
          for (const e of mapper.map(m)) out.push(e);
          if (m.type === "assistant" && !m.parent_tool_use_id)
            cacheTtl = cacheTtlMs(m.message?.usage?.cache_creation) ?? cacheTtl;
          // How full the window is now, for the meter, without holding up
          // the conversation.
          if (m.type === "result")
            void q
              .getContextUsage({ detail: "summary" })
              .then((u) =>
                out.push({
                  type: "context",
                  context: { ...toChatContext(u), cacheTtlMs: cacheTtl },
                })
              )
              .catch(() => {});
        }
      } catch (error) {
        out.fail(error);
      } finally {
        approvals.expireAll();
        out.end();
      }
    })();

    return {
      send(text, images, sendOptions) {
        mapper.sent(text);
        trace.sent();
        const content = [
          ...(images ?? []).map((img) => ({
            type: "image" as const,
            source: {
              type: "base64" as const,
              media_type: img.mediaType as "image/png",
              data: img.data,
            },
          })),
          ...documentBlocks(sendOptions?.files),
          { type: "text" as const, text },
        ];
        const checkpoint = randomUUID();
        // The interrupt goes out first, and the message right behind it,
        // before the stopped turn has ended: the CLI starts whatever it has
        // queued the moment a turn ends, and "now" puts this ahead of a
        // background task's notice already waiting there. Sent after the
        // stopped turn's result, a notice would take the next turn and the
        // agent would answer the interruption without having seen this.
        if (sendOptions?.now) void q.interrupt().catch(() => {});
        input.push({
          type: "user",
          uuid: checkpoint,
          message: { role: "user", content },
          parent_tool_use_id: null,
          ...(sendOptions?.now && { priority: "now" }),
        } as SDKUserMessage);
        return checkpoint;
      },
      // Claude Code's own /mcp is a terminal screen; in chat it's the same
      // list, from the SDK, without spending a turn.
      runLocal(text) {
        if (text.trim() !== "/mcp") return null;
        return q.mcpServerStatus().then((servers) => [
          {
            id: randomUUID(),
            kind: "mcp" as const,
            servers: servers.map(mcpView),
            createdAt: Date.now(),
          },
        ]);
      },
      mcpAuth: claudeMcpAuth(q, mcpView),
      async interrupt() {
        await q.interrupt();
      },
      async fileSuggestions(query) {
        return fileSuggestions(q, query);
      },
      async setModel(model) {
        await q.setModel(model);
      },
      async setAccess(next) {
        access = next;
        if (options.permissionMode || plan) return;
        await applyMode();
      },
      async setPlan(next) {
        if (options.permissionMode) return;
        plan = next;
        await applyMode();
      },
      respond(id, answer) {
        approvals.respond(id, answer);
      },
      async stopTask(taskId) {
        await q.stopTask(taskId);
      },
      backgroundTask(toolUseId) {
        return q.backgroundTasks(toolUseId);
      },
      async undo(checkpoint, dryRun) {
        const r = await q.rewindFiles(checkpoint, { dryRun });
        return {
          canUndo: r.canRewind,
          error: r.error,
          files: r.filesChanged ?? [],
          insertions: r.insertions,
          deletions: r.deletions,
          resumeAt: sessionId
            ? await entryBefore(sessionId, options.cwd, checkpoint)
            : undefined,
        };
      },
      close() {
        trace.closed();
        approvals.expireAll();
        input.end();
        q.close();
      },
      events: out,
    };
  },
};

// The hook that sets a subagent call's model, when the session's
// environment carries a map.
function subagentHook(env: Record<string, string> | undefined) {
  const map = parseSubagentEnv(env?.[SUBAGENTS_ENV]);
  return map ? subagentModelHook(map) : null;
}

// The tokens of each response, subagents' too (the mapper drops those), and
// the CLI's limit readings, for the usage ledger. `agents` maps a subagent's
// parent tool call to its type, learned from the call that started it.
export function usageEvents(
  m: ClaudeMessage,
  agents: Map<string, string>,
  at = Date.now()
): DriverEvent[] {
  if (m.type === "rate_limit_event")
    return [
      {
        type: "rate_limit",
        info: (m as { rate_limit_info?: unknown }).rate_limit_info,
      },
    ];
  if (m.type !== "assistant") return [];
  const content = m.message?.content;
  if (!m.parent_tool_use_id && Array.isArray(content))
    for (const b of content as unknown as {
      type?: string;
      id?: string;
      name?: string;
      input?: { subagent_type?: unknown };
    }[])
      if (
        b.type === "tool_use" &&
        b.id &&
        (b.name === "Agent" || b.name === "Task") &&
        typeof b.input?.subagent_type === "string"
      )
        agents.set(b.id, b.input.subagent_type);
  const agentType = m.parent_tool_use_id
    ? (agents.get(m.parent_tool_use_id) ?? null)
    : null;
  const kind = !m.parent_tool_use_id
    ? "main"
    : agentType?.startsWith("review-")
      ? "review"
      : "sub";
  const call = callFromAssistant(m.message, kind, agentType, at);
  if (!call) return [];
  const prompt =
    call.input + call.cacheRead + call.cacheWrite5m + call.cacheWrite1h;
  return [
    { type: "call_usage", call },
    ...(kind === "main" && prompt > 0
      ? [{ type: "prompt_tokens" as const, tokens: prompt }]
      : []),
  ];
}
