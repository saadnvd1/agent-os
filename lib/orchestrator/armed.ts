/**
 * Arming: AgentOS merges a task's PR itself the moment every gate passes at
 * its current head, so nobody polls sign_off. It is sign_off's own judgement
 * and merge (signoff.ts), run on the watcher's diffs, and judged again only
 * when something the gates read has moved (or every few minutes), so an
 * armed task waiting on CI costs nothing.
 *
 * The orchestrator hears one event: merged, or a failure. A failure is
 * counted against the task once per head, as sign_off would count it, and
 * reported once; the task stays armed for its fix. One that goes to Saad
 * disarms it, since only he merges it from then on, or approves its head
 * for it to merge on that approval. The flag is in the
 * database, so it survives a restart.
 */

import {
  askSoon,
  askToAct,
  heldText,
  ProjectHeld,
} from "../before-acting/askProject";
import { notifyStatusChanged } from "../status/hub";
import { db, type Session } from "../db";
import type { TaskPR } from "../tasks/state";
import { latestApproval } from "./ask-approvals";
import { openBySubject, workSubject } from "./asks";
import { getCheck } from "./checks";
import { markTold, queueEvent } from "./events";
import type { SessionFacts } from "./facts";
import { holdingEscalations } from "./gates";
import { getOrchestrator } from "./home";
import { isPaused } from "./pause";
import { review } from "./review";
import { fastLaneSaid, judge, mergeJudged } from "./signoff";
import { fastWaitFor, fastWaitOver, onlyNamed } from "./fast-checks";
import { conditionKey, ciKey } from "./conditions";
import { repoOf } from "./repo";
import { checkMessageDetail, wakesAgent } from "./pr-wake";
import { failedLog, repoOfPR } from "../tasks/pr-activity";
import { prFor } from "../tasks/session";
import { isFast } from "../project-tier/getProjectTier";
import { workspaceTask } from "./targets";
import { markStatusDirty } from "../status/dirty";
import { setPr } from "../db/session-parts";
import { noteAutoArmed } from "./fast-lane-state";
import { owner } from "../owner";

// Judged again at least this often, for what the fingerprint can't see.
export const ARMED_RECHECK_MS = 5 * 60 * 1000;

const short = (sha: string) => sha.slice(0, 7);

export function setArmed(sessionId: string, armed: boolean): void {
  db.transaction(() => {
    const row = db
      .prepare(`SELECT merge_armed_at FROM session_rows WHERE id = ?`)
      .get(sessionId) as { merge_armed_at: string | null } | undefined;
    setPr(db, sessionId, {
      merge_armed_at: !armed
        ? null
        : (row?.merge_armed_at ??
          new Date().toISOString().slice(0, 19).replace("T", " ")),
      merge_armed_seen: null,
    });
  })();
  looked.delete(sessionId);
  markStatusDirty(sessionId);
  notifyStatusChanged();
}

// The workspace a task's PR merges through when armed: its project's, with
// an orchestrator to tell. Null when it has none.
export function armingWorkspace(task: Session): string | null {
  const row = db
    .prepare(`SELECT workspace_id FROM projects WHERE id = ?`)
    .get(task.project_id) as { workspace_id: string | null } | undefined;
  const w = row?.workspace_id;
  return w && getOrchestrator(w) ? w : null;
}

function armedTasks(workspaceId: string): Session[] {
  return db
    .prepare(
      `SELECT s.* FROM session_rows s JOIN projects p ON p.id = s.project_id
       WHERE p.workspace_id = ? AND s.merge_armed_at IS NOT NULL
         AND s.task_status = 'running' AND s.peer_mirror = 0
         AND s.held_by_device IS NULL`
    )
    .all(workspaceId) as Session[];
}

// Read again right before each judgement and merge: Saad can pause the
// workspace or disarm the task while an earlier one waits on gh or git.
function stillArmed(workspaceId: string, taskId: string): boolean {
  if (isPaused(workspaceId)) return false;
  const row = db
    .prepare(`SELECT merge_armed_at FROM session_rows WHERE id = ?`)
    .get(taskId) as { merge_armed_at: string | null } | undefined;
  return !!row?.merge_armed_at;
}

export const anyArmed = (workspaceId: string) =>
  armedTasks(workspaceId).length > 0;

// The orchestrator's `arm` and `disarm`.
export async function arm(workspaceId: string, ref: string): Promise<string> {
  const task = workspaceTask(workspaceId, ref);
  armTask(task);
  const held = await askToAct({
    projectId: task.project_id,
    what: "arming",
    fresh: true,
  });
  if (held) return `Armed ${task.name}, and held for now. ${heldText(held)}`;
  if (isFast(task)) return armedNow(workspaceId, task);
  return `Armed ${task.name}: AgentOS merges its PR the moment every sign_off gate passes at its head, and tells you with one event. A gate failure also comes as one event; it stays armed for the fix, unless the failure goes to ${owner()}. No need to call sign_off.`;
}

// Arms a task, or says why it can't be: only a running task, in a
// workspace whose orchestrator hears how it went, that isn't with Saad
// (or that he approved a commit of: it merges on that, at that commit only).
export function armTask(task: Session): void {
  if (task.task_status !== "running")
    throw new Error(`${task.name} is already ${task.task_status}`);
  const w = armingWorkspace(task);
  const approved = !!w && !!latestApproval(w, workSubject(task.id))?.sha;
  const held = approved ? [] : holdingEscalations(task.id);
  if (held.length)
    throw new Error(
      `${task.name} is with ${owner()} (${held.map((h) => h.gate).join(", ")}); only he merges it`
    );
  if (w && !approved && openBySubject(w, workSubject(task.id)))
    throw new Error(
      `${task.name} has an open ask with ${owner()}; it merges on his answer`
    );
  if (task.peer_mirror)
    throw new Error(`${task.name} runs on a linked machine; arm it there`);
  if (task.held_by_device)
    throw new Error(
      `${task.name} is held for ${task.held_from ?? "another machine"}'s orchestrator; it arms it there`
    );
  if (!armingWorkspace(task))
    throw new Error(
      `${task.name}'s project isn't in a workspace with an orchestrator, which an armed merge reports to`
    );
  setArmed(task.id, true);
}

// A fast task merges the moment it's armed, if its PR is open.
async function armedNow(workspaceId: string, task: Session): Promise<string> {
  const verdict = await judge(workspaceId, task, { count: false });
  if (!verdict.ok)
    return `Armed ${task.name} (fast project); not merged yet.\n${verdict.text}\nIt stays armed and merges ${verdict.wait ? "when that passes" : "once that is fixed"}.`;
  await merge(workspaceId, task, verdict, defaults);
  return stillArmed(workspaceId, task.id)
    ? `Armed ${task.name} (fast project); the merge was refused, see the event. It stays armed.`
    : `Merged ${task.name} (fast project): PR #${verdict.pr} at ${short(verdict.sha)}: ${fastLaneSaid(verdict.note)}.`;
}

export function disarm(workspaceId: string, ref: string): string {
  const task = workspaceTask(workspaceId, ref);
  setArmed(task.id, false);
  // A fast task not yet auto-armed would be armed on the next pass; mark
  // its PR as handled so the disarm sticks either way.
  if (isFast(task) && task.pr_number)
    noteAutoArmed(task.id, workspaceId, task.pr_number);
  return `Disarmed ${task.name}: it merges only through sign_off now.`;
}

// What the gates read, cheaply, from facts already gathered: unchanged
// means the verdict can't have changed either.
const looked = new Map<string, { fp: string; at: number }>();

// A fast project's named checks settle while the rest of CI still runs, and
// their time limit passes with nothing else moving.
function fastFingerprint(task: Session, pr: TaskPR, now: number): string {
  const names = fastWaitFor(task.project_id);
  if (!names.length) return "";
  return `${onlyNamed(pr, names).checks}:${fastWaitOver(task.id, pr.head ?? "", now)}`;
}

function fingerprint(
  workspaceId: string,
  task: Session,
  f: SessionFacts,
  pr: TaskPR,
  now: number
): string {
  const head = pr.head ?? "";
  return [
    fastFingerprint(task, pr, now),
    head,
    pr.checks,
    pr.mergeable,
    (f.task?.ciSettleIn ?? 0) > 0,
    getCheck(task.id, head, "review")?.status,
    pr.attribution,
    f.task?.blocked,
    f.status,
    f.needsInput,
    task.rebased_to,
    latestApproval(workspaceId, workSubject(task.id))?.id,
  ].join("|");
}

// The failures in a verdict, without its waits (whose countdowns change).
const failures = (text: string) =>
  text
    .split("\n")
    .filter((l) => /^- [\w-]+ failed\b/.test(l))
    .join("\n") || text.split("\n")[0];

function event(workspaceId: string, task: Session, line: string) {
  queueEvent(workspaceId, `armed:${task.id}`, task.id, line);
}

export interface ArmedDeps {
  judge: typeof judge;
  merge: typeof mergeJudged;
  review: (workspaceId: string, taskId: string) => Promise<unknown>;
  failedLog?: typeof failedLog;
}

const defaults: ArmedDeps = {
  judge,
  merge: mergeJudged,
  review: (w, id) => review(w, id),
};

// Merges every armed task in the workspace whose gates all pass now.
export async function mergeArmed(
  workspaceId: string,
  facts: SessionFacts[],
  deps: ArmedDeps = defaults,
  now = Date.now()
): Promise<void> {
  if (isPaused(workspaceId)) return;
  const byId = new Map(facts.map((f) => [f.id, f]));
  for (const task of armedTasks(workspaceId)) {
    const f = byId.get(task.id);
    const pr = f?.task?.pr;
    // No PR yet: it merges once it has one.
    if (!f || !pr) continue;
    try {
      await mergeOne(workspaceId, task, f, pr, deps, now);
    } catch (error) {
      console.error(`Armed merge of ${task.name}:`, error);
    }
  }
}

async function mergeOne(
  workspaceId: string,
  task: Session,
  f: SessionFacts,
  pr: TaskPR,
  deps: ArmedDeps,
  now: number
): Promise<void> {
  if (pr.state !== "OPEN") {
    setArmed(task.id, false);
    if (pr.state === "CLOSED")
      event(
        workspaceId,
        task,
        `task ${task.name}: disarmed, its PR #${pr.number} was closed`
      );
    return;
  }
  // With Saad, on a gate or on a question about it: he decides, so it
  // doesn't merge by itself meanwhile, unless he approved this head.
  const approved =
    !!pr.head &&
    latestApproval(workspaceId, workSubject(task.id))?.sha === pr.head;
  const held = approved ? [] : holdingEscalations(task.id).map((h) => h.gate);
  if (
    !approved &&
    !held.length &&
    openBySubject(workspaceId, workSubject(task.id))
  )
    held.push("an open ask");
  if (held.length) {
    setArmed(task.id, false);
    event(
      workspaceId,
      task,
      `task ${task.name}: disarmed, it's with ${owner()} (${held.join(", ")})`
    );
    return;
  }
  const fp = fingerprint(workspaceId, task, f, pr, now);
  const last = looked.get(task.id);
  if (last?.fp === fp && now - last.at < ARMED_RECHECK_MS) return;
  // A held project's PR isn't judged, reviewed or counted: it stays armed
  // and is looked at again on the next pass.
  if (await askSoon({ projectId: task.project_id, what: "an armed merge" }))
    return;
  looked.set(task.id, { fp, at: now });

  if (!stillArmed(workspaceId, task.id)) return;
  const verdict = await deps.judge(workspaceId, task, { count: false });
  if (verdict.ok) return merge(workspaceId, task, verdict, deps);
  if (verdict.wait) {
    // CI is green and no one has reviewed this commit: start it, as land does.
    if (pr.checks === "pass" && verdict.text.includes("call review"))
      await deps.review(workspaceId, task.id).catch(() => {});
    return;
  }
  const seen = `${pr.head}:${failures(verdict.text)}`;
  if (task.merge_armed_seen === seen) return;
  // Counted as sign_off would count it: once per head (the database keys
  // it), and only a task stuck in a loop goes to Saad (loop-guard.ts).
  if (!stillArmed(workspaceId, task.id)) return;
  const counted = await deps.judge(workspaceId, task);
  if (counted.ok) return merge(workspaceId, task, counted, deps);
  const toOwner = holdingEscalations(task.id).length > 0;
  if (toOwner) setArmed(task.id, false);
  const check = toOwner
    ? null
    : await fastCheckFailed(workspaceId, task, counted, deps);
  if (!toOwner) setPr(db, task.id, { merge_armed_seen: seen });
  if (check === "woken") return;
  if (check) {
    markTold(workspaceId, check.key, task.id);
    return event(workspaceId, task, check.text);
  }
  event(
    workspaceId,
    task,
    toOwner
      ? `task ${task.name}: armed merge stopped and disarmed, it went to ${owner()}.\n${counted.text}`
      : `task ${task.name}: armed, not merged yet; it stays armed and merges once this is fixed.\n${counted.text}`
  );
}

// A failed named check is told once. A task whose agent is woken for it
// hears it there, and so does the orchestrator: "woken", nothing more to say.
// Without one (a quick change), the event carries the error. Null: something
// else is wrong too.
async function fastCheckFailed(
  workspaceId: string,
  task: Session,
  verdict: Extract<Awaited<ReturnType<typeof judge>>, { ok: false }>,
  deps: ArmedDeps
): Promise<"woken" | { key: string; text: string } | null> {
  const names = fastWaitFor(task.project_id);
  const failed = failures(verdict.text).split("\n");
  if (!names.length || !failed.every((l) => l.startsWith("- ci failed")))
    return null;
  if (wakesAgent(workspaceId, task)) return "woken";
  // Just read by judge, so this is the cached answer it judged.
  const pr = await prFor(task);
  if (!pr?.head) return null;
  const named = onlyNamed(pr, names);
  if (named.checks !== "fail") return null;
  const repo = repoOfPR(named.url);
  const log = repo
    ? await (deps.failedLog ?? failedLog)(
        repoOf(task),
        repo,
        named.failingUrl
      ).catch(() => null)
    : null;
  return {
    key: conditionKey(ciKey(named), task.id),
    text: `task ${task.name}: armed, not merged: it stays armed and merges once this is fixed.\n${verdict.text}\nThe check failed${checkMessageDetail(named, log)}`,
  };
}

async function merge(
  workspaceId: string,
  task: Session,
  verdict: Extract<Awaited<ReturnType<typeof judge>>, { ok: true }>,
  deps: ArmedDeps
): Promise<void> {
  if (!stillArmed(workspaceId, task.id)) return;
  let text: string;
  try {
    text = await deps.merge(workspaceId, task, verdict);
  } catch (error) {
    // Said no right before the merge: not a refusal, nothing to tell.
    if (error instanceof ProjectHeld) {
      looked.delete(task.id);
      return;
    }
    const why = error instanceof Error ? error.message : String(error);
    const seen = `${verdict.sha}:merge:${why}`;
    if (task.merge_armed_seen === seen) return;
    setPr(db, task.id, { merge_armed_seen: seen });
    event(
      workspaceId,
      task,
      `task ${task.name}: armed, every gate passed at ${short(verdict.sha)} but the merge was refused: ${why.slice(0, 300)}. It stays armed.`
    );
    return;
  }
  setArmed(task.id, false);
  // The merged condition would say it again on the next diff, so this armed
  // line is the one merged notice. deliver.ts never caps `armed:` events.
  markTold(workspaceId, `merged:${task.id}`, task.id);
  event(
    workspaceId,
    task,
    `task ${task.name}: ${text} (armed: every gate passed)`
  );
}
