import type {
  McpServerConfig,
  PermissionMode,
} from "@anthropic-ai/claude-agent-sdk";
import type { GuestGate } from "./worker/guest-gate";
import type {
  ApprovalDecision,
  ChatAccess,
  ChatCommand,
  ChatFile,
  ChatImage,
  ChatItem,
  ChatModel,
  DriverEvent,
  FileSuggestion,
  McpServerView,
  McpSignInStart,
  UndoPreview,
} from "./events";

// An agent's way of signing in to an MCP server that needs it, without
// restarting the conversation. Tokens stay with the agent; the host only
// sees the link to open and, later, the address the provider returned to.
export interface McpAuth {
  // `state` ties the provider's return to this attempt; it stays server-side.
  start(
    server: string,
    redirectUri?: string
  ): Promise<McpSignInStart & { state?: string }>;
  // Hands over the address the provider returned the browser to.
  submit(server: string, callbackUrl: string): Promise<void>;
  reconnect(server: string): Promise<void>;
  servers(): Promise<McpServerView[]>;
}

export interface ChatStartOptions {
  cwd: string;
  model: string;
  // Reasoning effort, for an agent that takes one; unset leaves its default.
  effort?: string | null;
  // The provider's id for an existing conversation, to continue it.
  resumeId?: string | null;
  // Continue the conversation only up to this entry (after an undo).
  resumeAt?: string | null;
  access: ChatAccess;
  // Start in plan mode: the agent reads and plans, and changes nothing.
  plan?: boolean;
  // Extra instructions appended to the provider's own system prompt.
  systemAppend?: string;
  env: Record<string, string>;
  // Its Claude account, when it signs in with a token of its own.
  accountName?: string;
  // Tools served in-process for this conversation, and tools it may use
  // without asking.
  mcpServers?: Record<string, McpServerConfig>;
  // Load no MCP servers but those above: the user's own would otherwise
  // put every tool schema in each prompt.
  strictMcpConfig?: boolean;
  allowedTools?: string[];
  disallowedTools?: string[];
  // A fixed permission mode in place of the access setting, which then
  // can't be changed for this conversation.
  permissionMode?: PermissionMode;
  // Checked before every tool call, whatever the permissions say: why it's
  // refused, null to let it go on to them, or a warning the agent is shown
  // while the call still goes on.
  toolGuard?: ToolGuard;
  // Holds a live guest's turn to the host's taps (./worker/guest-gate). A
  // driver without it can't take Drive prompts (the worker's caps say so).
  guestGate?: GuestGate;
  // The note handed back to the agent right after its context is compacted
  // (lib/chat/compact-context), empty for none. Only Claude Code has a hook
  // for it; other drivers ignore it.
  compactContext?: () => Promise<string>;
}

export type ToolGuardResult = string | null | { warning: string };

export type ToolGuard = (
  tool: string,
  input: Record<string, unknown>
) => Promise<ToolGuardResult>;

// One live conversation with an agent. Messages sent while a turn runs are
// queued by the provider and folded into the conversation.
export interface UndoResult extends UndoPreview {
  // Where the conversation continues from: the entry before the message,
  // null to start over, undefined when only files could be put back.
  resumeAt?: string | null;
}

export interface ChatConversation {
  // Returns the provider's id for the message, to undo back to it.
  // `now`: the running turn stops for it, and it's the very next thing the
  // agent reads, ahead of anything the agent queued itself (a background
  // task's notice). That turn still ends on its own, before this one.
  send(
    text: string,
    images?: ChatImage[],
    // `files`: saved attachments; their paths are already in `text`, and a
    // driver may also hand some to the model directly.
    options?: { now?: boolean; files?: ChatFile[] }
  ): string | undefined;
  // A command the driver answers itself, without starting a turn (/mcp):
  // the items to show, or null to send the text as a message.
  runLocal?(text: string): Promise<ChatItem[]> | null;
  interrupt(): Promise<void>;
  // Files and folders matching a partial @mention, as the agent matches them.
  fileSuggestions?(query: string): Promise<FileSuggestion[]>;
  setModel(model: string): Promise<void>;
  setAccess(access: ChatAccess): Promise<void>;
  // Plan mode on, or back to the access setting.
  setPlan(plan: boolean): Promise<void>;
  respond(id: string, answer: ApprovalDecision): void;
  stopTask(taskId: string): Promise<void>;
  // Moves a blocking call (a Bash command or a subagent) to the background,
  // the one with that tool_use id or every one when none is given. False
  // when there was nothing to move.
  backgroundTask?(toolUseId?: string): Promise<boolean>;
  // Puts files back as they were before a message (dryRun: only say what).
  undo(checkpoint: string, dryRun: boolean): Promise<UndoResult>;
  // Signing in to an MCP server that needs it (Claude's).
  mcpAuth?: McpAuth;
  close(): void;
  events: AsyncIterable<DriverEvent>;
}

// One per agent CLI that can be driven as chat.
export interface ChatDriver {
  id: string;
  // Plan mode, and tools served in-process (mcpServers): both Claude's
  // unless a driver says otherwise.
  plan?: boolean;
  inProcessTools?: boolean;
  // Says when it has run every message it was given (an "at_rest" event),
  // as Claude does. Without it, a turn's end is that point: a message sent
  // mid-turn joins the turn or is run before it ends.
  atRest?: boolean;
  // Can move a blocking call to the background (backgroundTask).
  backgroundTasks?: boolean;
  start(options: ChatStartOptions): ChatConversation;
  // What the agent offers in a folder (its commands, skills and models),
  // without starting a conversation. Ends whatever it started once `signal`
  // aborts.
  discover(options: {
    cwd: string;
    env: Record<string, string>;
    signal?: AbortSignal;
  }): Promise<{
    commands: ChatCommand[];
    models: ChatModel[];
  }>;
}
