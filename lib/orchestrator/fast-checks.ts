/**
 * The wait a fast merge still makes: the checks its project names in
 * agentos.json (`fast.waitFor`), on the PR's exact head, and only those. It
 * reads the per-check verdicts the PR poll already made (no poller of its
 * own). A head's clock starts the first time it is looked at and is kept in
 * the database, so a restart doesn't start it over; after FAST_WAIT_MS a
 * check that never appeared or never finished stops holding the merge, so a
 * CI outage can't block the fast lane. A head on which a named check failed
 * merges only once every one passes, however long a re-run takes. A config
 * that can't be read refuses: which checks to wait for is unknown.
 */

import type { Session } from "../db";
import { getProject } from "../projects";
import { loadProjectConfig } from "../project-config";
import { isFast } from "../project-tier/getProjectTier";
import { expandHome } from "../tasks/session";
import type { TaskPR } from "../tasks/state";
import { fastLaneRow } from "./fast-lane-state";
import { getCheck, putCheck } from "./checks";
import type { GateOutcome } from "./gates";
import { untrusted } from "./untrusted";

export const FAST_WAIT_MS = 10 * 60 * 1000;

const short = (sha: string) => sha.slice(0, 7);

// Nothing for a production project. A broken config is an error, never "none".
function fastConfig(projectId: string | null): {
  names: string[];
  error?: string;
} {
  const none = { names: [] };
  if (!projectId || !isFast({ project_id: projectId })) return none;
  const project = getProject(projectId);
  if (!project) return none;
  const { config, error } = loadProjectConfig(
    expandHome(project.working_directory)
  );
  return { names: config.fast?.waitFor ?? [], error: error ?? undefined };
}

export const fastWaitFor = (projectId: string | null): string[] =>
  fastConfig(projectId).names;

// The PR as only the named checks see it: passed once every one of them has,
// "none" while none is there.
export function onlyNamed(pr: TaskPR, names: string[]): TaskPR {
  const found = names.map((n) => pr.runs?.find((r) => r.name === n));
  const failed = found.find((r) => r?.checks === "fail");
  const checks = failed
    ? "fail"
    : found.every((r) => r?.checks === "pass")
      ? "pass"
      : found.some(Boolean)
        ? "pending"
        : "none";
  return {
    ...pr,
    checks,
    failing: failed?.name ?? null,
    failingUrl: failed?.url ?? null,
  };
}

interface Clock {
  since: number;
  // A named check has failed on this head.
  failed?: boolean;
}

const clockOf = (id: string, sha: string): Clock | null => {
  const detail = getCheck(id, sha, "fast-wait")?.detail;
  return detail ? (JSON.parse(detail) as Clock) : null;
};

interface Head {
  workspaceId: string;
  id: string;
  sha: string;
  now?: number;
}

// This head's clock, started on the first look.
function clockFor(head: Head, failed = false): Clock {
  const saved = clockOf(head.id, head.sha);
  if (saved && (saved.failed || !failed)) return saved;
  const clock: Clock = {
    since: saved?.since ?? head.now ?? Date.now(),
    ...(failed && { failed }),
  };
  // "pass", not "running": clearStaleRunning rewrites running rows.
  putCheck({
    workspaceId: head.workspaceId,
    sessionId: head.id,
    sha: head.sha,
    kind: "fast-wait",
    status: "pass",
    detail: JSON.stringify(clock),
  });
  return clock;
}

const leftOf = (clock: Clock, now = Date.now()) =>
  Math.max(0, clock.since + FAST_WAIT_MS - now);

// How long this head may still hold the merge; starts its clock.
export const fastWaitLeft = (head: Head): number =>
  leftOf(clockFor(head), head.now);

// Writing nothing: for deciding whether to look again.
export function fastWaitOver(
  id: string,
  sha: string,
  now = Date.now()
): boolean {
  const clock = clockOf(id, sha);
  return clock !== null && !clock.failed && leftOf(clock, now) === 0;
}

// The ci gate of a fast merge, from the PR narrowed by onlyNamed.
function fastCiGate(pr: TaskPR, names: string[], head: Head): GateOutcome {
  const gate = "ci";
  const at = short(head.sha);
  const list = untrusted("agentos.json", names.join(", "));
  const clock = clockFor(head, pr.checks === "fail");
  if (pr.checks === "fail")
    return {
      gate,
      state: "fail",
      reason: `${untrusted("CI", pr.failing ?? names.join(", "))} failed on ${at}`,
    };
  if (pr.checks === "pass")
    return { gate, state: "pass", note: `${list} passed` };
  const left = leftOf(clock, head.now);
  if (clock.failed || left > 0)
    return {
      gate,
      state: "wait",
      reason: clock.failed
        ? `waiting for ${list} on ${at}: a check failed on this commit, so only a pass merges it`
        : `waiting for ${list} on ${at} (up to ${Math.ceil(left / 60_000)}m more)`,
    };
  const why = pr.checks === "none" ? "never appeared" : "didn't finish";
  return {
    gate,
    state: "pass",
    note: `${list} ${why} on ${at} within ${FAST_WAIT_MS / 60_000} minutes, so it wasn't waited for`,
  };
}

// What judging a fast project's PR adds: its ci gate, and the PR as the named
// checks see it (null when the config can't be read). Null: nothing to wait for.
export function fastGate(
  projectId: string | null,
  pr: TaskPR,
  head: Head
): { gate: GateOutcome; named: TaskPR | null } | null {
  const { names, error } = fastConfig(projectId);
  if (error)
    return {
      named: null,
      gate: {
        gate: "ci",
        state: "fail",
        reason: `the project's config can't be read (${untrusted("agentos.json", error)}), so which checks to wait for is unknown. Fix it, or sign_off with direct true`,
      },
    };
  if (!names.length) return null;
  const named = onlyNamed(pr, names);
  return { named, gate: fastCiGate(named, names, head) };
}

// What a running task's CI news is judged on: the named checks, when its PR
// is headed for a fast merge. Undefined leaves the whole of CI to speak, as
// it does for a task someone disarmed.
export function gatePrOf(task: Session, pr: TaskPR | null): TaskPR | undefined {
  if (pr?.state !== "OPEN") return;
  const names = fastWaitFor(task.project_id);
  if (!names.length) return;
  if (!task.merge_armed_at && fastLaneRow(task.id)?.auto_armed_pr === pr.number)
    return;
  return onlyNamed(pr, names);
}
