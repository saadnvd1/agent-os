import { execFile } from "child_process";
import { hasUiEvidence } from "./ui-change";
import { promisify } from "util";
import { git } from "../git-exec";
import { attributionIn } from "./code-review";
import { parseScopeChange } from "./scope-change";
import { assertGhAllowed, noteGhFailure, noteGhSuccess } from "./gh-limit";
import {
  checksVerdict,
  failingCheck,
  failingUrl,
  namedChecks,
  rerunsToLookUp,
  settleReruns,
  type ActionsRun,
  type RollupEntry,
  type TaskPR,
} from "./state";

const execFileAsync = promisify(execFile);

// Runs gh (or another CLI) and resolves stdout. git goes through
// lib/git-exec, so an injected runner (the orchestrator's rebase)
// gets the same git as everything else.
export async function run(
  cmd: string,
  args: string[],
  cwd: string,
  timeout = 60000
): Promise<string> {
  if (cmd === "git") return git(cwd, args, { timeout });
  if (cmd === "gh") assertGhAllowed(args);
  try {
    const { stdout } = await execFileAsync(cmd, args, {
      cwd,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (cmd === "gh") noteGhSuccess();
    return stdout;
  } catch (error) {
    if (cmd === "gh") await noteGhFailure(args, error);
    throw error;
  }
}

// A PR as `gh pr list --json` gives it.
export interface ListedPR {
  number: number;
  url: string;
  state: TaskPR["state"];
  headRefOid?: string;
  statusCheckRollup: RollupEntry[] | null;
  body?: string;
  headRefName?: string;
  isCrossRepository?: boolean;
  createdAt?: string;
  mergeable?: TaskPR["mergeable"];
  baseRefName?: string;
}

export interface FindPROpts {
  // Only a PR opened at or after this time (ISO): one older than the task
  // was a branch name's earlier use, not the task's.
  since?: string;
}

// The branch's PR in this repository, null when it has none; throws when gh
// can't say. A PR from a fork whose branch has the same name isn't it.
export async function findPRStrict(
  repoDir: string,
  branch: string,
  opts: FindPROpts = {}
): Promise<TaskPR | null> {
  const out = await run(
    "gh",
    [
      "pr",
      "list",
      "--head",
      branch,
      "--state",
      "all",
      "--limit",
      "10",
      "--json",
      "number,url,state,headRefOid,statusCheckRollup,body,isCrossRepository,createdAt,mergeable,baseRefName",
    ],
    repoDir,
    15000
  );
  const pr = (JSON.parse(out) as ListedPR[]).find(
    (p) =>
      !p.isCrossRepository &&
      (!opts.since || Date.parse(p.createdAt ?? "") >= Date.parse(opts.since))
  );
  return pr ? toTaskPR(repoDir, pr) : null;
}

export async function toTaskPR(repoDir: string, pr: ListedPR): Promise<TaskPR> {
  // A closed PR's checks gate nothing, so they cost no API calls.
  const rollup =
    pr.state === "OPEN"
      ? await settledRollup(
          repoDir,
          pr.url,
          pr.headRefOid,
          pr.statusCheckRollup ?? []
        )
      : (pr.statusCheckRollup ?? []);
  return {
    number: pr.number,
    url: pr.url,
    state: pr.state,
    checks: checksVerdict(rollup),
    head: pr.headRefOid,
    failing: failingCheck(rollup),
    failingUrl: failingUrl(rollup),
    checkCount: (pr.statusCheckRollup ?? []).length,
    ...(pr.state === "OPEN" && { runs: namedChecks(rollup) }),
    attribution:
      pr.body === undefined ? undefined : (attributionIn(pr.body) ?? null),
    scopeChange: parseScopeChange(pr.body),
    ...(pr.body !== undefined && { uiEvidence: hasUiEvidence(pr.body) }),
    ...(pr.mergeable && { mergeable: pr.mergeable }),
    ...(pr.baseRefName && { base: pr.baseRefName }),
  };
}

// What the API said about each run attempt. A run's event and commit never
// change and its start changes only with a new attempt, which changes the
// key, so an answer stays good for the life of the process. Failures aren't
// kept, so a rate-limited lookup is retried on the next poll.
const runCache = new Map<string, ActionsRun>();
const RUN_CACHE_MAX = 2000;

// The rollup with stale reruns dropped. Only a check that ran more than once
// costs an API call, one per workflow run attempt. A run outside the PR's
// repo, or one the API can't describe, leaves its check unsettled.
export async function settledRollup(
  repoDir: string,
  prUrl: string,
  head: string | undefined,
  rollup: RollupEntry[]
): Promise<RollupEntry[]> {
  const prRepo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//.exec(
    prUrl
  )?.[1];
  const runs = new Map<string, ActionsRun | null>();
  await Promise.all(
    rerunsToLookUp(rollup).map(async ({ repo, id, attempt }) => {
      if (repo !== prRepo) return runs.set(`${repo}#${id}`, null);
      const key = attempt && `${repo}#${id}@${attempt}`;
      let info = (key && runCache.get(key)) || null;
      if (!info) {
        info = await actionsRun(repoDir, repo, id);
        if (info && key) {
          if (runCache.size >= RUN_CACHE_MAX) runCache.clear();
          runCache.set(key, info);
        }
      }
      runs.set(`${repo}#${id}`, info);
    })
  );
  return settleReruns(rollup, head, runs);
}

// What started a workflow run, or null when gh can't say.
async function actionsRun(
  repoDir: string,
  repo: string,
  id: string
): Promise<ActionsRun | null> {
  try {
    const out = await run(
      "gh",
      [
        "api",
        `repos/${repo}/actions/runs/${id}`,
        "--jq",
        "{event, headSha: .head_sha, startedAt: .run_started_at, workflowId: .workflow_id}",
      ],
      repoDir,
      15000
    );
    const r = JSON.parse(out) as Partial<ActionsRun>;
    return typeof r.event === "string" &&
      typeof r.headSha === "string" &&
      typeof r.startedAt === "string" &&
      typeof r.workflowId === "number"
      ? (r as ActionsRun)
      : null;
  } catch {
    return null;
  }
}

export async function findPR(
  repoDir: string,
  branch: string,
  opts: FindPROpts = {}
): Promise<TaskPR | null> {
  return findPRStrict(repoDir, branch, opts).catch(() => null);
}
