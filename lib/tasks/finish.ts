import { db, type Session } from "../db";
import { requireGo } from "../before-acting/askProject";
import { endPauseOnFinish } from "./pause-hold";
import { dropThere, mergeThere } from "./contract/actions";
import { isMirror } from "./contract/start";
import { deleteWorktree } from "../worktrees";
import { settleWorktree, type MergedAs } from "../done/worktree";
import { holderRefusal } from "./held";
import { resolveMergedTaskAsks } from "../orchestrator/ask-settle";
import { endSessionAgent } from "../sessions/end";
import { run } from "./gh";
import { pushMerged } from "../notify/push/events";
import { gitFetch } from "../git-exec";
import { deleteTaskBranch } from "./remote-branch";
import {
  mergePolicy,
  type MergeMethod,
  type MergePolicy,
} from "./merge-policy";
import { mergePR } from "./merge-pr";
import { getProject } from "../projects";
import { canSignOff } from "./state";
import {
  forgetPR,
  expandHome,
  getTaskSession,
  isAllowedBase,
  prFor,
  projectPathFor,
} from "./session";
import { releaseSessionLeftovers } from "../sessions/leftovers";
import { captureMergedTask } from "../session-logs";
import { taskEnded } from "../reports/end-hook";
import { sessionEnded } from "../experiments/hooks";
import { snapshotWorktree } from "../resurrect/snapshot";
import { keepSessionFiles } from "../session-artifacts/collect";
import { setPr, setTask } from "../db/session-parts";
import { isFast } from "../project-tier/getProjectTier";

export const sessionMergePolicy = (session: Session): MergePolicy =>
  mergePolicy(session.project_id ? getProject(session.project_id) : null);

// After a merge (`merged`), the worktree goes only if nothing in it would
// be lost and the merge settings delete worktrees; a drop removes it
// whatever it holds.
async function cleanup(
  session: Session,
  repo: string,
  opts: {
    keepRemoteBranch?: boolean;
    merged?: MergedAs;
    // The head the PR merged or closed at.
    prHead?: string | null;
    // A drop of a task that never had a PR.
    noPr?: boolean;
  } = {}
): Promise<void> {
  const keepRemoteBranch = opts.keepRemoteBranch ?? false;
  await endSessionAgent(session);
  // Never waited on: the row is read now, and Postgres can't hold this up.
  void releaseSessionLeftovers(session);
  if (session.worktree_path && opts.merged) {
    const fate = await settleWorktree(session, opts.merged).catch(() => null);
    if (fate?.action === "kept")
      console.log(`[tasks] kept ${fate.path} after merge: ${fate.why}`);
  } else if (session.worktree_path) {
    await keepSessionFiles(session.id);
    await deleteWorktree(session.worktree_path, repo, true).catch(() => {});
  }
  // A stacked child's PR targets this branch: deleting it on origin would
  // make GitHub close that PR, and a closed PR can't be retargeted.
  if (session.branch_name && !keepRemoteBranch) {
    await deleteTaskBranch({
      repo,
      branch: session.branch_name,
      prHead: opts.prHead,
      noPr: opts.noPr,
      keep: [session.base_branch],
    });
  }
  await gitFetch(repo, ["--prune", "--quiet"]).catch(() => {});
  forgetPR(session.id);
}

// What happens after a merge: remove the session, worktree and branch. Kept
// per task so done can wait for it; on globalThis because the watcher's merges run in server.ts and done in
// a route bundle, which load this module separately. lib/busy.ts counts both.
const g = globalThis as unknown as {
  __agentosAfterMerge?: Map<string, Promise<void>>;
  __agentosSigningOff?: Set<string>;
};
// Sign-offs between `gh pr merge` and the database knowing it, so the
// watcher doesn't read our own merge as one done on GitHub.
export const signingOff: Set<string> = (g.__agentosSigningOff ??= new Set());
const afterMerge: Map<string, Promise<void>> = (g.__agentosAfterMerge ??=
  new Map());

async function finishMerge(
  session: Session,
  repo: string,
  prHead: string | null,
  policy: MergePolicy
): Promise<void> {
  await cleanup(session, repo, {
    keepRemoteBranch: !policy.delete_remote_branch,
    merged: { prHead },
    prHead,
  });
}

// Merge the PR with the project's merge method; the cleanup
// runs after it in the background (`wait` to wait for them). The checks are
// re-read here: the button is not the guard. With `head`, GitHub merges
// only that commit. Returns the method it merged with (null when a linked
// machine merged it and didn't say).
export async function signOffTask(
  id: string,
  opts: {
    wait?: boolean;
    head?: string;
    device?: string | null;
    // The base another machine judged the gates against (a forwarded merge).
    base?: string;
    // A person merging by hand saw the project's "no" and went ahead.
    goAhead?: boolean;
  } = {}
): Promise<MergeMethod | null> {
  const session = getTaskSession(id);
  if (session.task_status !== "running")
    throw new Error(`Task is already ${session.task_status}`);
  // A task another machine's orchestrator moved here merges only from there.
  const held = holderRefusal(session, opts.device);
  if (held) throw new Error(held);
  // Its own machine checks the gates and merges.
  // That machine's settings chose the method; null if it didn't say.
  if (isMirror(session)) {
    if (!opts.goAhead)
      await requireGo({
        projectId: session.project_id,
        what: "a merge",
        final: true,
      });
    return mergeThere(session, opts.head, session.base_branch);
  }
  const repo = projectPathFor(session);
  if (!repo) throw new Error("Task has no project");
  // prFor follows a retarget onto the record, so compare with what the
  // checks above were judged against.
  // A forwarded merge was judged on the other machine against the base it
  // recorded, which may be newer than this machine's row; only a base this
  // task may have is taken.
  if (
    opts.base &&
    opts.base !== session.base_branch &&
    !(await isAllowedBase(session, repo, opts.base))
  )
    throw new Error(`${opts.base} isn't a base ${session.name} may merge into`);
  const judgedBase = opts.base ?? session.base_branch;
  const pr = await prFor(session, true);
  const verdict = canSignOff(pr, { ci: !isFast(session) });
  if (!verdict.ok) throw new Error(verdict.reason);
  if (pr!.base && pr!.base !== judgedBase)
    throw new Error(
      `PR #${pr!.number} targets ${pr!.base}, not its base ${judgedBase ?? "(none)"}: its review and checks were for the old base`
    );
  if (opts.head && pr!.head && pr!.head !== opts.head)
    throw new Error(
      `The PR moved to ${pr!.head.slice(0, 7)} after ${opts.head.slice(0, 7)} was checked`
    );
  const policy = sessionMergePolicy(session);
  signingOff.add(id);
  try {
    await mergePR({
      repo,
      number: pr!.number,
      method: policy.method,
      head: opts.head,
      before: {
        projectId: session.project_id,
        // The machine holding the task asked before it sent the merge here.
        goAhead:
          opts.goAhead ||
          (!!session.held_by_device && session.held_by_device === opts.device),
      },
    });
    db.transaction(() => {
      setTask(db, id, { task_status: "merged" });
      setPr(db, id, { pr_status: "merged" });
    })();
    endPauseOnFinish(id);
  } finally {
    signingOff.delete(id);
  }
  pushMerged(id);
  // Reads the plan file now: cleanup below removes the worktree.
  void captureMergedTask(id, { head: opts.head ?? pr!.head ?? null });
  taskEnded(id);
  void sessionEnded(id, "merged");
  const head = opts.head ?? pr!.head;
  resolveMergedTaskAsks(
    id,
    pr!.url,
    `PR #${pr!.number} merged${head ? ` at ${head.slice(0, 7)}` : ""} by sign-off`
  );
  const done = finishMerge(
    session,
    repo,
    opts.head ?? pr!.head ?? null,
    policy
  ).finally(() => afterMerge.delete(id));
  afterMerge.set(id, done);
  if (opts.wait) await done;
  return policy.method;
}

// Between `gh pr merge` and the end of the tidying after it.
export const isMerging = (id: string): boolean =>
  signingOff.has(id) || afterMerge.has(id);

export function mergeSettled(id: string): Promise<void> {
  return afterMerge.get(id) ?? Promise.resolve();
}

// Reject the work: close the PR if there is one and remove everything.
export async function dropTask(id: string): Promise<void> {
  const session = getTaskSession(id);
  if (session.task_status !== "running")
    throw new Error(`Task is already ${session.task_status}`);
  if (isMirror(session)) {
    await dropThere(session);
    return;
  }
  const repo = projectPathFor(session);
  if (!repo) throw new Error("Task has no project");
  // Saved while the PR is closed below, and settled before the worktree goes:
  // a restore finds its uncommitted files and plan here. Never throws.
  const snapshot = snapshotWorktree(
    session.worktree_path && expandHome(session.worktree_path),
    id
  );
  const pr = await prFor(session, true);
  if (pr?.state === "OPEN") {
    await run("gh", ["pr", "close", String(pr.number)], repo).catch(() => {});
  }
  setTask(db, id, { task_status: "dropped" });
  endPauseOnFinish(id);
  await snapshot;
  await cleanup(session, repo, { prHead: pr?.head, noPr: !pr });
}
