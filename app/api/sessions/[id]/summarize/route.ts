import { inheritGroup } from "@/lib/session-groups/assignSessions";
import { effectiveAutoApprove } from "@/lib/approvals/no-approvals";
import { spillAccount } from "@/lib/accounts/for-session";
import { accountEnv, sessionAccount } from "@/lib/accounts/resolve";
import { ANTHROPIC } from "@/lib/models/roles";
import { routedRun } from "@/lib/models/launch";
import { NextRequest, NextResponse } from "next/server";
import { isRemoteHost } from "@/lib/hosts";
import { spawn } from "child_process";
import { getDb, queries, type Session } from "@/lib/db";
import { randomUUID } from "crypto";
import { readFile } from "fs/promises";
import { homedir } from "os";
import { pasteText, tmux } from "@/lib/tmux/exec";
import { sessionBaseEnv, UNSET_SERVER_ENV } from "@/lib/agents/server-env";

// Get Claude session ID from tmux environment
async function getClaudeSessionId(tmuxSession: string): Promise<string | null> {
  try {
    const stdout = await tmux([
      "show-environment",
      "-t",
      `=${tmuxSession}`,
      "CLAUDE_SESSION_ID",
    ]);
    const line = stdout.trim();
    if (line.startsWith("CLAUDE_SESSION_ID=")) {
      const sessionId = line.replace("CLAUDE_SESSION_ID=", "");
      // It names a file under ~/.claude: an id, never a path.
      return /^[A-Za-z0-9-]+$/.test(sessionId) && sessionId !== "null"
        ? sessionId
        : null;
    }
    return null;
  } catch {
    return null;
  }
}

// Encode path for Claude's project directory format (/ becomes -)
function encodeProjectPath(cwd: string): string {
  return cwd.replace(/\//g, "-");
}

// Read and parse Claude session JSONL file
async function readClaudeSessionHistory(
  cwd: string,
  claudeSessionId: string
): Promise<string | null> {
  const projectPath = encodeProjectPath(cwd);
  const jsonlPath = `${homedir()}/.claude/projects/${projectPath}/${claudeSessionId}.jsonl`;

  let content: string;
  try {
    content = await readFile(jsonlPath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      console.log(`[summarize] JSONL not found: ${jsonlPath}`);
      return null;
    }
    console.error(`[summarize] Error reading JSONL:`, error);
    return null;
  }

  try {
    const lines = content.trim().split("\n");
    const messages: string[] = [];

    for (const line of lines) {
      try {
        const entry = JSON.parse(line);

        // Extract user messages
        if (entry.type === "user" && entry.message?.content) {
          const content =
            typeof entry.message.content === "string"
              ? entry.message.content
              : JSON.stringify(entry.message.content);
          messages.push(`User: ${content}`);
        }

        // Extract assistant text responses (skip tool calls and thinking)
        if (entry.type === "assistant" && entry.message?.content) {
          const textBlocks = entry.message.content
            .filter((block: { type: string }) => block.type === "text")
            .map((block: { text: string }) => block.text)
            .join("\n");
          if (textBlocks) {
            messages.push(`Assistant: ${textBlocks}`);
          }
        }
      } catch {
        // Skip malformed lines
      }
    }

    return messages.join("\n\n");
  } catch (error) {
    console.error(`[summarize] Error reading JSONL:`, error);
    return null;
  }
}

// Fallback: Capture recent tmux scrollback (last 500 lines)
async function captureScrollback(sessionName: string): Promise<string> {
  try {
    return await tmux([
      "capture-pane",
      "-t",
      `=${sessionName}:`,
      "-p",
      "-S",
      "-500",
    ]);
  } catch {
    return "";
  }
}

// Get the actual working directory from tmux pane
async function getTmuxCwd(sessionName: string): Promise<string | null> {
  try {
    const stdout = await tmux([
      "display-message",
      "-t",
      `=${sessionName}:`,
      "-p",
      "#{pane_current_path}",
    ]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

// Generate summary using Claude CLI with stdin
async function generateSummary(
  conversation: string,
  session: Session
): Promise<string> {
  const prompt = `Summarize this Claude Code conversation in under 300 words. Focus on: what was built, key files changed, current state, and any pending work. Be specific.`;

  const routed = await routedRun("helper");
  const account =
    routed.provider === ANTHROPIC
      ? await accountEnv(spillAccount(sessionAccount(session), routed.model))
      : {};
  return new Promise((resolve, reject) => {
    const claude = spawn("claude", ["-p", prompt, "--model", routed.model], {
      env: { ...sessionBaseEnv(), ...routed.env, ...account },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    claude.stdout.on("data", (data) => {
      stdout += data.toString();
    });

    claude.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    claude.on("close", (code) => {
      if (code === 0) {
        resolve(stdout.trim());
      } else {
        console.error("Claude CLI failed:", stderr);
        reject(new Error(`Claude CLI exited with code ${code}`));
      }
    });

    claude.on("error", (err) => {
      reject(err);
    });

    // Write conversation to stdin
    claude.stdin.write(conversation);
    claude.stdin.end();
  });
}

// Wait for Claude prompt to appear in tmux session
async function waitForClaudeReady(
  sessionName: string,
  maxAttempts = 30
): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const stdout = await tmux([
        "capture-pane",
        "-t",
        `=${sessionName}:`,
        "-p",
      ]);
      // Look for Claude's status line which appears when UI is ready
      if (stdout.includes("⏵⏵") || stdout.includes("accept edits")) {
        return true;
      }
    } catch {
      // Ignore errors, keep polling
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

// Send text to tmux session using load-buffer + paste-buffer
async function sendToTmux(
  sessionName: string,
  text: string,
  pressEnter = true
): Promise<void> {
  await pasteText(`=${sessionName}:`, text, `send-${Date.now()}`);

  if (pressEnter) {
    // Wait for Claude to process pasted text before sending Enter
    await new Promise((r) => setTimeout(r, 500));
    await tmux(["send-keys", "-t", `=${sessionName}:`, "Enter"]);
  }
}

// POST /api/sessions/[id]/summarize - Summarize and create fresh session
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const { createFork = true, sendContext = true } = body;

    const db = getDb();
    const session = queries.getSession(db).get(id) as Session | undefined;

    if (!session) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    if (isRemoteHost(session.host_id)) {
      return NextResponse.json(
        {
          error:
            "Summarize is not available for sessions on other machines yet",
        },
        { status: 400 }
      );
    }

    // Get tmux session name (pattern: {agent_type}-{id})
    const tmuxSessionName = `${session.agent_type}-${id}`;

    // Get actual working directory from tmux
    const cwd =
      (await getTmuxCwd(tmuxSessionName)) || session.working_directory;
    const cwdExpanded =
      cwd?.replace(/^~/, process.env.HOME || "~") || process.env.HOME || "~";

    // Try to get full conversation from Claude's JSONL (only for Claude sessions)
    let conversation: string | null = null;
    if (session.agent_type === "claude") {
      const claudeSessionId = await getClaudeSessionId(tmuxSessionName);
      if (claudeSessionId && cwdExpanded) {
        console.log(`[summarize] Found Claude session ID: ${claudeSessionId}`);
        conversation = await readClaudeSessionHistory(
          cwdExpanded,
          claudeSessionId
        );
        if (conversation) {
          console.log(
            `[summarize] Read ${conversation.length} chars from JSONL`
          );
        }
      }
    }

    // Fallback to terminal scrollback for non-Claude or if JSONL not available
    if (!conversation) {
      console.log(
        `[summarize] Using terminal scrollback for ${session.agent_type}`
      );
      conversation = await captureScrollback(tmuxSessionName);
    }

    if (!conversation || conversation.trim().length < 100) {
      return NextResponse.json(
        { error: "No conversation found to summarize" },
        { status: 400 }
      );
    }

    // Generate summary
    const summary = await generateSummary(conversation, session);

    // Create a new session with the summary as context
    let newSession: Session | null = null;
    if (createFork) {
      const newId = randomUUID();
      const newName = `${session.name} (fresh)`;
      const agentType = session.agent_type || "claude";
      const tmuxName = `${agentType}-${newId}`;

      // Create new session in DB (using cwd already fetched above)
      queries.createSession(db).run(
        newId,
        newName,
        tmuxName,
        cwd,
        null, // no parent - fresh start
        session.model,
        `Continue from previous session. Here's a summary of the work so far:\n\n${summary}`,
        session.group_path,
        agentType,
        session.auto_approve ? 1 : 0,
        session.project_id || "uncategorized",
        session.host_id
      );

      inheritGroup(session.id, newId);
      newSession = queries.getSession(db).get(newId) as Session;
      const newTmuxSession = tmuxName;

      // Start new tmux session with Claude directly
      const isRoot = process.getuid?.() === 0;
      const envPrefix = UNSET_SERVER_ENV + (isRoot ? "IS_SANDBOX=1 " : "");
      const claudeCmd = effectiveAutoApprove(session.auto_approve)
        ? `${envPrefix}claude --dangerously-skip-permissions`
        : "claude";

      await tmux(["set", "-g", "mouse", "on"]).catch(() => {});
      console.log(`[summarize] Creating tmux session: ${newTmuxSession}`);
      // The last argument is the agent's command line, which tmux runs.
      await tmux([
        "new-session",
        "-d",
        "-s",
        newTmuxSession,
        "-c",
        cwdExpanded,
        "-e",
        `AGENTOS_SESSION_ID=${newId}`,
        claudeCmd,
      ]);
      console.log(`[summarize] Tmux session created: ${newTmuxSession}`);

      // Give Claude a moment to start up before polling
      await new Promise((r) => setTimeout(r, 2000));

      // Wait for Claude to be ready and send context
      if (sendContext) {
        console.log(`[summarize] Waiting for Claude to be ready...`);
        const ready = await waitForClaudeReady(newTmuxSession);
        console.log(`[summarize] Claude ready: ${ready}`);
        if (ready) {
          const contextMessage = `Here's a summary of the previous session to continue from:\n\n${summary}\n\nPlease acknowledge you've received this context and are ready to continue.`;
          console.log(
            `[summarize] Sending context message (${contextMessage.length} chars)`
          );
          await sendToTmux(newTmuxSession, contextMessage, true);
          console.log(`[summarize] Context sent!`);
        } else {
          console.log(
            `[summarize] WARNING: Claude not ready, skipping context send`
          );
        }
      }
    }

    return NextResponse.json({
      summary,
      newSession,
    });
  } catch (error) {
    console.error("Error summarizing session:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
