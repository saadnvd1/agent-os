import { loadProjectConfig, type ProjectConfig } from "../project-config";
import { uiKindOf, uiVerifyBrief, type UiKind } from "./ui-brief";

// What a brief needs from the checkout's config, from one read.
export function briefFacts(cwd: string): {
  test?: string;
  ui: UiKind | null;
  browse: ProjectConfig["browse"];
} {
  const { config } = loadProjectConfig(cwd);
  return {
    test: config.test || undefined,
    ui: uiKindOf(cwd, config),
    browse: config.browse,
  };
}

function checksLine(test?: string): string {
  return test
    ? `Run exactly this to check your work: \`${test}\`. CI runs the full suite on your pull request, so don't run it locally.`
    : "Run the project's own checks (typecheck, tests, lint) when they exist and keep them passing.";
}

// The system brief every task agent runs under. It finishes by opening a PR
// and stopping: merging is the human's sign-off, never the agent's.
export function buildTaskBrief(opts: {
  branch: string;
  baseBranch: string;
  // The project's `test` from agentos.json, when it declares one.
  test?: string;
  // Whether the project has a UI to check, and how it is browsed.
  ui?: UiKind | null;
  browse?: ProjectConfig["browse"];
}): string {
  const base = `You are running as an AgentOS background task, alone, in an isolated git worktree.

- Branch: ${opts.branch} (based on ${opts.baseBranch}). Stay in this directory and on this branch.
- Do the task fully. ${checksLine(opts.test)}
- When the work is done, commit with a conventional commit message, run \`git push -u origin ${opts.branch}\` and open a pull request against ${opts.baseBranch} with \`gh pr create\`, using a clear title and a short body that says what changed and how you verified it. Then stop and wait.
- You don't need to review it yourself: AgentOS runs an independent review of the PR's exact head commit before it can merge, and the orchestrator sends you any blocking findings to fix. For a risky change you may still run \`/do-code-review\` (or \`/code-review\`) before the PR.
- Never merge the pull request, never push to ${opts.baseBranch}, and never delete branches or worktrees. A human reviews and merges.
- Write scratch files (PR bodies, review notes, logs, test output) outside the worktree, in your scratchpad or \$TMPDIR. Anything uncommitted left in the worktree keeps it from being removed when the task is done.
- Do not add any AI or assistant attribution to commits or the pull request.
- End the pull request body with one line for the in-app What's New list: \`Whats-new: New|Improved|Fixed — <one plain sentence a user would understand>\`, or \`Whats-new: skip\` when users won't see the change (internals, tests, refactors, security). No jargon, file names, paths, hosts or other machine details.
- If you are blocked or need a decision only a human can make, print one line starting with "BLOCKED:" that says what you need, then stop and wait.`;
  const ui = uiVerifyBrief(opts.ui ?? null, opts.browse);
  return ui ? `${base}\n\n${ui}` : base;
}
