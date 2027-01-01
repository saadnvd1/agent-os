import fs from "fs";
import { expandHome } from "../tasks/session";
import { untrusted } from "../orchestrator/untrusted";
import { cleanReason } from "./cleanReason";
import {
  hasCommand,
  heldFor,
  lastSetting,
  noteSetting,
  projectRef,
  record,
  workspaceProjects,
  type ProjectRef,
} from "./holds";
import { pinFiles } from "./pinFiles";
import { fetchOrigin, originHead, readSetting } from "./readSetting";
import { runCommand } from "./runCommand";
import type { BeforeActing, Held } from "./types";

const GO_MS = 10_000;
const NO_MS = 60_000;
const FETCH_EVERY_MS = 5 * 60_000;

export interface Ask {
  projectId: string | null;
  // Needed only without a project.
  workspaceId?: string | null;
  // What's about to happen, for the event: "a merge".
  what: string;
  // Someone is waiting for the answer: run it again rather than reuse one.
  fresh?: boolean;
  // Right before merging: fetch first, and run it.
  final?: boolean;
}

export const heldText = (held: Held): string =>
  `Held, nothing was done and nothing counted: ${held.name} says no (${untrusted("before_acting", held.reason)}). AgentOS asks again every minute.`;

export class ProjectHeld extends Error {
  override readonly name = "ProjectHeld";
  constructor(readonly held: Held) {
    super(heldText(held));
  }
}

const answers = new Map<
  string,
  { sha: string; reason: string | null; at: number }
>();
const running = new Map<string, Promise<string | null>>();
const fetched = new Map<string, number>();

const repoOf = (p: ProjectRef) => expandHome(p.working_directory);
const localProject = (p: ProjectRef) => !p.host_id || p.host_id === "local";
const why = (error: unknown) =>
  cleanReason(error instanceof Error ? error.message : String(error));

async function run(
  repo: string,
  sha: string,
  setting: BeforeActing
): Promise<string | null> {
  let dir: string;
  try {
    dir = await pinFiles(repo, sha, setting.files);
  } catch (error) {
    return `couldn't run: ${why(error)}`;
  }
  try {
    return await runCommand(setting.run, dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

// One project's own command: null when it says yes or has none.
async function askOne(project: ProjectRef, ask: Ask): Promise<Held | null> {
  const repo = repoOf(project);
  const had = lastSetting(project.id) !== null;
  let read = await readSetting(repo, had);
  if (read.kind === "none" && !had) return null;

  const answer = (reason: string | null): Held | null => {
    record(project, reason, ask.what);
    return reason === null
      ? null
      : { projectId: project.id, name: project.name, reason };
  };
  const key = project.id;
  if (ask.final || Date.now() - (fetched.get(key) ?? 0) >= FETCH_EVERY_MS) {
    fetched.set(key, Date.now());
    try {
      const head = await originHead(repo);
      if (head) await fetchOrigin(repo, head.branch);
      read = await readSetting(repo, had);
    } catch (error) {
      // Before a merge, an old answer to who may act isn't good enough.
      if (ask.final) return answer(`couldn't fetch origin: ${why(error)}`);
    }
  }
  if (read.kind === "none") {
    noteSetting(project, null);
    return null;
  }
  if (read.kind === "broken") return answer(cleanReason(read.reason));
  const { setting, head } = read;
  noteSetting(project, setting);

  const known = answers.get(key);
  if (
    !ask.fresh &&
    !ask.final &&
    known?.sha === head.sha &&
    Date.now() - known.at < (known.reason === null ? GO_MS : NO_MS)
  )
    return answer(known.reason);

  const flight = `${key}\0${head.sha}`;
  let promise = ask.final ? undefined : running.get(flight);
  if (!promise) {
    promise = run(repo, head.sha, setting).then((reason) => {
      answers.set(key, { sha: head.sha, reason, at: Date.now() });
      return reason;
    });
    if (!ask.final) {
      running.set(flight, promise);
      void promise.finally(() => running.delete(flight));
    }
  }
  return answer(await promise);
}

// Whether another project's command speaks for this workspace too.
async function speaksForWorkspace(project: ProjectRef): Promise<boolean> {
  const last = lastSetting(project.id);
  const read = await readSetting(repoOf(project), last !== null);
  return read.kind === "set"
    ? read.setting.for === "workspace"
    : last?.for === "workspace";
}

// Asks every command that applies: the project's own and any in its workspace
// that speak for the whole of it. Null means go.
export async function askToAct(ask: Ask): Promise<Held | null> {
  const own = ask.projectId ? projectRef(ask.projectId) : null;
  const workspaceId = own?.workspace_id ?? ask.workspaceId ?? null;
  const others = workspaceId
    ? workspaceProjects(workspaceId).filter((p) => p.id !== own?.id)
    : [];
  const speaking = (
    await Promise.all(
      others
        .filter(localProject)
        .map(async (p) => ((await speaksForWorkspace(p)) ? p : null))
    )
  ).filter((p): p is ProjectRef => p !== null);
  const asked = own && localProject(own) ? [own, ...speaking] : speaking;
  const held = await Promise.all(asked.map((p) => askOne(p, ask)));
  return held.find(Boolean) ?? null;
}

export async function requireGo(ask: Ask): Promise<void> {
  const held = await askToAct(ask);
  if (held) throw new ProjectHeld(held);
}

// For the watcher's passes, which mustn't wait on one slow command: "asking"
// until the answer is in, which the next pass then takes.
const SOON_MS = 2000;
interface Waiting {
  promise: Promise<void>;
  done?: { held: Held | null; at: number };
}
const waiting = new Map<string, Waiting>();
const soonKey = (ask: Ask) => `${ask.projectId}\0${ask.workspaceId ?? ""}`;

export async function askSoon(ask: Ask): Promise<Held | null | "asking"> {
  // A project with no command has nothing slow to wait for, and must never
  // look like it's waiting for one.
  if (!hasCommand(ask.projectId, ask.workspaceId)) return askToAct(ask);
  const key = soonKey(ask);
  let entry = waiting.get(key);
  if (entry?.done && Date.now() - entry.done.at > NO_MS) entry = undefined;
  if (!entry) {
    const created: Waiting = { promise: Promise.resolve() };
    created.promise = askToAct(ask).then(
      (held) => {
        created.done = { held, at: Date.now() };
      },
      (error) => {
        console.error("before_acting couldn't be asked:", error);
        waiting.delete(key);
      }
    );
    waiting.set(key, (entry = created));
  }
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    entry.promise,
    new Promise<void>((resolve) => (timer = setTimeout(resolve, SOON_MS))),
  ]);
  clearTimeout(timer);
  if (!entry.done) return "asking";
  waiting.delete(key);
  return entry.done.held;
}

// Why queued work for a project waits, without running anything.
export function queueHold(
  projectId: string,
  workspaceId?: string | null
): string | null {
  const entry = waiting.get(soonKey({ projectId, what: "" }));
  const held = heldFor(projectId, workspaceId);
  if (held) return `Held: ${held.name} says no (${held.reason})`;
  return entry && !entry.done
    ? "Waiting for the project's before_acting answer"
    : null;
}

export function forgetAnswers(): void {
  answers.clear();
  running.clear();
  fetched.clear();
  waiting.clear();
}
