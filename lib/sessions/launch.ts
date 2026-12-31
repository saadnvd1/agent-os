/**
 * Creating a session, which happens on a draft's first send: the row at once,
 * then (for a worktree) the setup in the background, then the first message.
 */

import { fileInGroup } from "../session-groups/assignSessions";
import { agentosHome } from "../agentos-home";
import type { StartVia } from "../tasks/starter";
import fs from "fs";
import os from "os";
import { randomUUID } from "crypto";
import { db, queries, type Session } from "../db";
import type { AgentType } from "../providers";
import type { ChatAccess, ChatFile, ChatImage } from "../chat/events";
import { discoversModels, resolveModelForAgent } from "../model-catalog";
import { isDiscoveredModel } from "../chat/discovered-models";
import { parseOverride, resolveRole, setSessionModel } from "../models/resolve";
import { ANTHROPIC } from "../models/roles";
import { joinCrew } from "./crew";
import { carriedName, keepHomeAccount } from "../accounts/carried";
import { workspaceAccount } from "../accounts/resolve";
import type { ClaudeAccount } from "../accounts/types";
import { prepareRoleStart } from "../models/agent-binding";
import { isAgentRole, roleBrief, type AgentRole } from "../models/agent-roles";
import { getProject } from "../projects";
import { getWorkspace } from "../workspaces";
import { getHost, isRemoteHost } from "../hosts";
import { hostLink } from "../hosts/remote-api";
import { startOnPeer } from "../hosts/peer-actions";
import { isSessionId } from "../tasks/move-bundle";
import {
  ensureProject,
  projectRef,
  type ProjectRef,
} from "../tasks/project-ref";
import { supportsChat } from "../chat/capabilities";
import { enqueue, editQueued, listQueue } from "../chat/queued";
import { sendQueuedNow } from "../chat/runner";
import { isBranchName } from "../git";
import { nameFor, type Naming } from "../session-titles";
import { runInBackground } from "../async-operations";
import { worktreePathFor } from "../worktrees";
import { draftFeature } from "./branch";
import { setUpWorktree } from "./worktree-setup";

// Where a chat with no project works.
export type StartView = "chat" | "terminal";

// What a new session opens as unless asked otherwise, here or on a linked
// machine. The one default: orchestrator starts use it too.
export const DEFAULT_START_VIEW: StartView = "chat";

// A caller's explicit pick, or none (the default) for anything else.
export const startView = (v: unknown): StartView | undefined =>
  v === "chat" || v === "terminal" ? v : undefined;

export const SCRATCH_DIR = agentosHome("scratch");

export interface LaunchInput {
  // The client's key for this start (a draft's id): it becomes the
  // session's id, and a repeat with it returns that session.
  id?: string | null;
  projectId?: string | null;
  // How another machine's AgentOS names its project: found or cloned here.
  project?: ProjectRef | null;
  workingDirectory?: string | null;
  agentType: AgentType;
  model?: string | null;
  // Reasoning effort, for an agent that takes one.
  effort?: string | null;
  // What a chat may do without asking; "full" also starts a terminal
  // agent with its own skip-permissions flag.
  access?: ChatAccess;
  autoApprove?: boolean;
  // A scratch chat's machine. A project's sessions run where it lives,
  // or on a machine linked to this one.
  hostId?: string | null;
  useWorktree?: boolean;
  baseBranch?: string | null;
  // The first message.
  prompt?: string | null;
  images?: ChatImage[];
  files?: ChatFile[];
  name?: string | null;
  view?: "chat" | "terminal";
  parentSessionId?: string | null;
  // The orchestrator session that starts it: it runs on the implementation
  // role's model (or `model`), not the interactive one's.
  startedBy?: string | null;
  startedVia?: StartVia;
  // The workspace selected when it was started. A session in a project
  // follows the project; one in none keeps this (see inWorkspace).
  workspaceId?: string | null;
  systemPrompt?: string | null;
  // Start it in a role: the model comes from the role's binding (or
  // `model`), and its brief joins the instructions.
  agentRole?: AgentRole | null;
  // The crew it joins: the id of the session that began it.
  crewId?: string | null;
  // When the role's model is down, start on the role's fallback instead.
  useFallback?: boolean;
  // The user's group it starts in (lib/session-groups).
  groupId?: string;
  // This machine's account for the one a sending machine carried.
  homeAccount?: ClaudeAccount | null;
}

export interface Launched {
  session: Session;
  // For a terminal session, the prompt it starts with.
  initialPrompt?: string;
  // A repeated key: the session an earlier start made.
  repeat?: boolean;
}

const expand = (p: string) => p.replace(/^~(?=$|\/)/, os.homedir());

function nextSessionName(): string {
  const n = (queries.getAllSessions(db).all() as Session[])
    .map((s) => Number(s.name.match(/^Session (\d+)$/)?.[1] ?? 0))
    .reduce((a, b) => Math.max(a, b), 0);
  return `Session ${n + 1}`;
}

// The project's standing prompt goes first.
function firstMessage(projectPrompt: string | null | undefined, text: string) {
  return [projectPrompt?.trim(), text.trim()].filter(Boolean).join("\n\n");
}

// Waits in the queue, so neither a restart nor a slow setup loses it.
function queueFirst(
  sessionId: string,
  text: string,
  images?: ChatImage[],
  files?: ChatFile[]
) {
  const id = `user-${Date.now()}-${randomUUID().slice(0, 5)}`;
  enqueue(sessionId, { id, text, images, files });
  return id;
}

async function deliver(sessionId: string, id: string, note = "") {
  if (note) {
    const queued = listQueue(sessionId).find((m) => m.id === id);
    if (queued) editQueued(sessionId, id, queued.text + note);
  }
  await sendQueuedNow(sessionId, id);
}

// Starts under way, by key: a repeat while one runs gets the same answer.
// And a terminal's first prompt, which lives only in the answer, kept a
// while after: a repeat whose first answer was lost still types it.
const g = globalThis as unknown as {
  __agentosStarting?: Map<string, Promise<Launched>>;
  __agentosStartPrompts?: Map<string, { prompt: string; at: number }>;
};
const starting = (g.__agentosStarting ??= new Map<string, Promise<Launched>>());
const prompts = (g.__agentosStartPrompts ??= new Map());
export const START_PROMPT_KEEP_MS = 15 * 60_000;

function keepPrompt(key: string, prompt: string | undefined) {
  const now = Date.now();
  for (const [k, v] of prompts)
    if (now - v.at > START_PROMPT_KEEP_MS) prompts.delete(k);
  if (prompt) prompts.set(key, { prompt, at: now });
}

const sessionRow = (id: string) =>
  queries.getSession(db).get(id) as Session | undefined;

/**
 * A session for a start, made once per key: a retry whose first answer was
 * lost (a timeout, a restart) gets the session the first one made.
 */
export function launchSession(input: LaunchInput): Promise<Launched> {
  const key = input.id ?? null;
  if (key === null) return launch(input, randomUUID());
  if (!isSessionId(key)) return Promise.reject(new Error("Bad session id"));
  const running = starting.get(key);
  if (running) return running.then((l) => ({ ...l, repeat: true }));
  const existing = sessionRow(key);
  if (existing) {
    if (existing.task_prompt || existing.task_status || existing.archived_at)
      return Promise.reject(new Error("That id is taken"));
    const kept = prompts.get(key);
    return Promise.resolve({
      session: existing,
      repeat: true,
      ...(kept && Date.now() - kept.at <= START_PROMPT_KEEP_MS
        ? { initialPrompt: kept.prompt }
        : {}),
    });
  }
  const p = launch(input, key)
    .then((l) => {
      keepPrompt(key, l.initialPrompt);
      return l;
    })
    .finally(() => starting.delete(key));
  starting.set(key, p);
  return p;
}

// The workspace a project-less session is filed under: the one it was started
// from, else that of the orchestrator starting it. A workspace deleted since
// the draft was made is dropped rather than failing the send.
function homeWorkspace(input: LaunchInput): string | null {
  const picked = input.workspaceId?.trim();
  if (picked) return getWorkspace(picked) ? picked : null;
  if (!input.startedBy) return null;
  const by = db
    .prepare(
      `SELECT workspace_id FROM sessions WHERE id = ? AND role = 'orchestrator'`
    )
    .get(input.startedBy) as { workspace_id: string | null } | undefined;
  return by?.workspace_id ?? null;
}

function setHome(id: string, workspaceId: string | null): void {
  if (workspaceId)
    db.prepare(`UPDATE sessions SET workspace_id = ? WHERE id = ?`).run(
      workspaceId,
      id
    );
}

async function launch(input: LaunchInput, id: string): Promise<Launched> {
  const project = input.project
    ? await ensureProject(input.project)
    : input.projectId
      ? getProject(input.projectId)
      : undefined;
  const scratch = !project || project.is_uncategorized;
  const home = scratch ? homeWorkspace(input) : null;
  const hostId = (scratch ? input.hostId : null) || project?.host_id || "local";
  // A project here can start on a linked machine, which finds or clones it.
  const carried =
    !scratch && !!input.hostId && input.hostId !== hostId && hostId === "local";
  if (!scratch && input.hostId && input.hostId !== hostId && !carried)
    throw new Error("This project's sessions run where it lives");
  const runOn = carried ? input.hostId! : hostId;
  if (!getHost(runOn)) throw new Error(`Unknown machine: ${runOn}`);
  if (carried && !hostLink(runOn))
    throw new Error("A project's sessions run here or on a linked machine");
  const remote = isRemoteHost(runOn);
  const useWorktree = !!input.useWorktree && !scratch;
  if (useWorktree && remote)
    throw new Error("Worktrees are not available on other machines yet");
  if (input.baseBranch && !isBranchName(input.baseBranch))
    throw new Error(`"${input.baseBranch}" isn't a branch name`);

  let folder =
    input.workingDirectory?.trim() || project?.working_directory || "~";
  if (scratch) folder = remote ? "~" : folder === "~" ? SCRATCH_DIR : folder;
  // A linked machine's AgentOS starts it there; it is mirrored here.
  const link = remote ? hostLink(runOn) : null;
  if (link) {
    if (input.images?.length || input.files?.length)
      throw new Error(`Images and files can't be sent to ${link.hostName} yet`);
    const started = await startOnPeer(link, {
      id,
      homeAccount:
        input.agentType === "claude" && !input.model?.includes("/")
          ? carriedName(
              workspaceAccount(scratch ? home : (project?.workspace_id ?? null))
            )
          : undefined,
      project: scratch ? null : (project ?? null),
      ref: carried && project ? await projectRef(project) : undefined,
      folder,
      agentType: input.agentType,
      model: input.model,
      access: input.access,
      name: input.name,
      prompt: input.prompt?.trim(),
      view: input.view ?? DEFAULT_START_VIEW,
    });
    setHome(started.session.id, home);
    return home
      ? { ...started, session: { ...started.session, workspace_id: home } }
      : started;
  }
  const projectPath = expand(folder);
  if (scratch && projectPath === SCRATCH_DIR)
    await fs.promises.mkdir(SCRATCH_DIR, { recursive: true });

  if (input.agentRole && (remote || !isAgentRole(input.agentRole)))
    throw new Error("A role session runs on this machine");
  const roleStart = input.agentRole
    ? await prepareRoleStart(input.agentRole, {
        workspaceId: project?.workspace_id ?? home,
        projectId: project && !project.is_uncategorized ? project.id : null,
        override: input.model?.trim() || null,
        useFallback: input.useFallback,
      })
    : null;
  const agentType: AgentType = roleStart?.agentType ?? input.agentType;
  const view =
    input.view === "terminal" || !supportsChat(agentType) || remote
      ? "terminal"
      : DEFAULT_START_VIEW;
  // Claude with no model picked runs on the interactive role's, here; on
  // another provider only as a chat, whose worker carries its endpoint.
  const role = input.startedBy ? "implement" : "interactive";
  // An orchestrator's explicit model is validated like a task's, and so is
  // a Claude session's "provider/model" from the new-session form: a model
  // of another provider in Settings → Models, never read as a Claude alias.
  const picked =
    input.startedBy ||
    (!roleStart && agentType === "claude" && input.model?.includes("/"))
      ? parseOverride(input.model)
      : null;
  if (picked && typeof picked !== "string")
    throw new Error(`model: a session takes one "provider/model"`);
  const routed = roleStart
    ? roleStart.agentType === "claude"
      ? roleStart.routed
      : null
    : agentType === "claude" && (picked || !input.model?.trim()) && !remote
      ? resolveRole(role, {
          workspaceId: project?.workspace_id ?? home,
          override: picked,
        })
      : null;
  if (
    (picked || roleStart) &&
    routed &&
    routed.provider.id !== ANTHROPIC &&
    view !== "chat"
  )
    throw new Error("Another provider's models run only as a chat");
  const interactive =
    routed && (routed.provider.id === ANTHROPIC || view === "chat")
      ? routed
      : null;
  const wanted = roleStart
    ? roleStart.model
    : input.model?.trim() || project?.default_model;
  // An agent without a static list runs what it reports for this folder.
  const discovered =
    !interactive &&
    wanted &&
    discoversModels(agentType) &&
    (await isDiscoveredModel(agentType, projectPath, wanted));
  const model = interactive
    ? interactive.model
    : roleStart
      ? roleStart.model
      : discovered && wanted
        ? wanted
        : resolveModelForAgent(agentType, wanted);
  const text = input.prompt?.trim() ?? "";
  const naming: Naming = text
    ? await nameFor(text, projectPath, input.name)
    : {
        name: input.name?.trim() || nextSessionName(),
        source: input.name?.trim() ? "user" : "default",
      };
  const cwd = useWorktree
    ? worktreePathFor(projectPath, draftFeature(id))
    : folder;

  queries
    .createSession(db)
    .run(
      id,
      naming.name,
      `${agentType}-${id}`,
      cwd,
      input.parentSessionId ?? null,
      model,
      [input.systemPrompt, roleBrief(input.agentRole)]
        .filter(Boolean)
        .join("\n\n") || null,
      "sessions",
      agentType,
      input.autoApprove || input.access === "full" ? 1 : 0,
      project?.id ?? "uncategorized",
      runOn
    );
  db.prepare(
    `UPDATE sessions SET view = ?, name_source = ?, setup_status = ?, started_by = ?,
       started_via = ? WHERE id = ?`
  ).run(
    view,
    naming.source,
    useWorktree ? "running" : null,
    input.startedBy ?? null,
    input.startedVia ?? (input.startedBy ? "orchestrator" : null),
    id
  );
  setHome(id, home);
  if (agentType === "claude") keepHomeAccount(id, input.homeAccount ?? null);
  if (input.agentRole)
    joinCrew(id, input.agentRole, {
      crewId: input.crewId,
      startedBy: input.startedBy,
      parent: input.parentSessionId,
    });
  if (input.groupId) fileInGroup(id, input.groupId);
  if (input.effort)
    db.prepare(`UPDATE sessions SET effort = ? WHERE id = ?`).run(
      input.effort,
      id
    );
  if (interactive) setSessionModel(id, interactive);
  if (input.access)
    db.prepare(`UPDATE sessions SET chat_access = ? WHERE id = ?`).run(
      input.access,
      id
    );
  const title = naming.refine
    ? naming.refine(id).then(() => sessionName(id))
    : Promise.resolve(text ? naming.name : null);

  const message =
    text || input.images?.length
      ? firstMessage(project?.initial_prompt, text)
      : "";
  const chatFirst =
    view === "chat" && message
      ? queueFirst(id, message, input.images, input.files)
      : undefined;

  if (useWorktree) {
    runInBackground(
      () =>
        setUpWorktree({
          sessionId: id,
          projectPath,
          baseBranch: input.baseBranch || null,
          title,
          onReady: async (note) => {
            if (chatFirst) await deliver(id, chatFirst, note);
          },
        }),
      `setup-session-${id}`
    );
  } else if (chatFirst) {
    runInBackground(() => deliver(id, chatFirst), `first-message-${id}`);
  }

  const session = queries.getSession(db).get(id) as Session;
  return view === "terminal" && message
    ? { session, initialPrompt: message }
    : { session };
}

function sessionName(id: string): string | null {
  const row = db.prepare(`SELECT name FROM sessions WHERE id = ?`).get(id) as
    { name: string } | undefined;
  return row?.name ?? null;
}
