import { agentosHome } from "../agentos-home";
import { sessionKey } from "../security/session-key";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { getProvider } from "../providers";
import { sessionShellEnv } from "../models/launch";
import { shellQuote } from "../hosts/ssh";
import { runInBackground } from "../async-operations";
import { trustPromptKeys } from "../tasks/state";
import { BUS_BRIEF } from "./brief";
import { selfUrl } from "./self-env";
import { sessionBaseEnv, UNSET_SERVER_ENV } from "./server-env";
import { sessionPath } from "./tool-path";
import { autoCompactEnv } from "../chat/refresh";
import { subagentEnv } from "../models/subagents";
import { COMPACT_BRIEF } from "../chat/working-state";
import { CLAUDE_STATUS_SETTINGS_FLAG } from "../program-status/claude-flag";
import {
  sessionProjectEnv,
  sessionRunningBrief,
} from "../project-config/session";
import { launchAccount } from "../accounts/for-session";
import { accountShell } from "../accounts/resolve";
import { recordAccountStart } from "../accounts/starts";
import { getSessionRow } from "../accounts/session";

const execFileAsync = promisify(execFile);
const PROMPTS_DIR = agentosHome("prompts");
export const BUS_BRIEF_FILE = agentosHome("bus-brief.md");

export function ensureBusBrief(): void {
  fs.mkdirSync(path.dirname(BUS_BRIEF_FILE), { recursive: true });
  fs.writeFileSync(BUS_BRIEF_FILE, `${BUS_BRIEF}\n\n${COMPACT_BRIEF}`);
}

// Who a session is and how it reaches AgentOS, set in its tmux environment so
// \`aos\` works from any agent CLI or plain shell inside it. The project's
// agentos.json env and the session's ports come first, so neither can
// override what AgentOS sets.
export function agentEnv(sessionId: string): Record<string, string> {
  return {
    ...sessionProjectEnv(sessionId),
    ...autoCompactEnv(sessionId),
    ...subagentEnv(),
    AGENTOS_SESSION_ID: sessionId,
    AGENTOS_SESSION_KEY: sessionKey(sessionId),
    AGENTOS_URL: selfUrl(),
    PATH: `${AOS_BIN_DIR}:${sessionPath()}`,
  };
}

// Shell startup files can rebuild PATH, so the launch command puts \`aos\` on
// it explicitly rather than trusting the tmux environment alone.
export const AOS_BIN_DIR = path.join(process.cwd(), "bin");

export function envArgs(env: Record<string, string>): string[] {
  return Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
}

// Tool search is off on a routed provider, so every MCP server the user or
// the project has would put all its schemas in every prompt. A terminal
// agent reaches AgentOS through the aos CLI, so it needs none. Shell text
// for the agent's command line; empty on Claude.
export function routedMcpFlags(provider?: string | null): string {
  return provider ? "--strict-mcp-config " : "";
}

// Written just before the agent's tmux session is created: a session with
// no prompt file is not one launchClaude started.
export const promptFileFor = (sessionId: string) =>
  path.join(PROMPTS_DIR, `${sessionId}.prompt.md`);

// Start Claude in a new detached tmux session with a prompt and briefs. The
// prompt and briefs come from files so no quoting can mangle them, and a
// shell is left behind so the pane stays usable after the agent exits.
export async function launchClaude(opts: {
  sessionId: string;
  tmuxName: string;
  cwd: string;
  model: string;
  // The model's provider (lib/models); Anthropic when absent.
  provider?: string | null;
  prompt: string;
  brief?: string;
  // Continue this Claude conversation; the prompt is its next message.
  resume?: string;
}): Promise<void> {
  fs.mkdirSync(PROMPTS_DIR, { recursive: true });
  const promptFile = promptFileFor(opts.sessionId);
  const briefFile = path.join(PROMPTS_DIR, `${opts.sessionId}.brief.md`);
  fs.writeFileSync(promptFile, opts.prompt);
  fs.writeFileSync(
    briefFile,
    [opts.brief, sessionRunningBrief(opts.sessionId), BUS_BRIEF]
      .filter(Boolean)
      .join("\n\n")
  );

  const provider = getProvider("claude");
  const flags = provider
    .buildFlags({
      autoApprove: true,
      model: opts.model,
      sessionId: opts.resume,
    })
    .join(" ");
  // The provider's key is fetched by the pane's own shell from its
  // reference: only the reference is in this command line.
  const routing = sessionShellEnv({
    model: opts.model,
    model_provider: opts.provider ?? null,
  });
  const mcpFlags = routedMcpFlags(opts.provider);
  // Read in the pane's shell, like a provider's key, and only for Claude's
  // own models.
  const session = opts.provider ? null : getSessionRow(opts.sessionId);
  const account = session ? launchAccount(session) : null;
  const signIn = account ? accountShell(account) : "";
  const agent = `${UNSET_SERVER_ENV}export PATH=${shellQuote(AOS_BIN_DIR)}:"$HOME/.local/bin:$PATH"; ${routing.exportKey} ${signIn}${provider.command} ${flags} ${mcpFlags}${CLAUDE_STATUS_SETTINGS_FLAG} --append-system-prompt-file ${shellQuote(briefFile)} "$(cat ${shellQuote(promptFile)})"; exec "\${SHELL:-/bin/sh}" -l`;
  await execFileAsync(
    "tmux",
    [
      "new-session",
      "-d",
      "-s",
      opts.tmuxName,
      "-c",
      opts.cwd,
      ...envArgs({ ...agentEnv(opts.sessionId), ...routing.env }),
      agent,
    ],
    { cwd: opts.cwd, env: sessionBaseEnv() }
  );
  if (account) recordAccountStart(opts.sessionId, account.id, "terminal");
  runInBackground(
    () => acceptTrustPrompt(opts.tmuxName),
    `trust-${opts.sessionId}`
  );
}

// A folder Claude has never seen makes it ask to trust it, with "No, exit"
// selected. Move to the trust option, then confirm.
async function acceptTrustPrompt(tmuxName: string): Promise<void> {
  const target = `=${tmuxName}:`;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const { stdout } = await execFileAsync("tmux", [
        "capture-pane",
        "-t",
        target,
        "-p",
      ]);
      const keys = trustPromptKeys(stdout);
      if (keys) {
        await execFileAsync("tmux", ["send-keys", "-t", target, ...keys]);
        return;
      }
      if (/bypass permissions|\? for shortcuts/i.test(stdout)) return;
    } catch {
      return;
    }
  }
}
