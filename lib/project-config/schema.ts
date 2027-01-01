/**
 * What `agentos.json` may say, as code. agentos.schema.json is generated
 * from this (a test keeps the two identical) and the field-by-field design
 * is docs/decisions/2026-10-10-agentos-json.md.
 */

import { z } from "zod";
import { MERGE_METHODS } from "../tasks/merge-methods";

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const envName = z.string().regex(ENV_NAME, "must be a shell variable name");

// What a repository's `env` may not set: it reaches the agent, its chat and
// its terminals, so a name a shell, a runtime, git, an agent CLI or AgentOS
// reads would be a way to run code or redirect credentials.
export const RESERVED_ENV =
  /^(PATH|HOME|USER|LOGNAME|SHELL|SHELLOPTS|BASHOPTS|BASH_ENV|ENV|ZDOTDIR|PROMPT_COMMAND|PS[0-4]|IFS|TMPDIR|TERM|EDITOR|VISUAL|PAGER|BROWSER|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|LD_\w*|DYLD_\w*|TMUX\w*|SSH_\w*|GIT_\w*|GH_\w*|GITHUB_\w*|ANTHROPIC_\w*|CLAUDE\w*|OPENAI_\w*|AGENTOS_\w*|AWS_\w*|PYTHON(PATH|STARTUP|HOME|SAFEPATH)|PERL5?(LIB|OPT)|RUBY(LIB|OPT)|BUNDLE_GEMFILE|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|NPM_CONFIG_\w*|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_\w*|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE)$/i;
const projectEnvName = envName.refine(
  (name) => !RESERVED_ENV.test(name),
  "is reserved, because a shell, a runtime, git, the agent or AgentOS reads it, and env reaches the agent and its terminals"
);

// Relative, inside the project: no leading `/` or `~`, no `..` segment.
const projectPath = z
  .string()
  .regex(
    /^(?![/~\\])(?!(.*[/\\])?\.\.([/\\]|$)).+$/,
    "must be a path inside the project (relative, no '..')"
  );

// Build caches to seed into a worktree: a path inside the project, with `*`
// allowed in the last segment (`*.tsbuildinfo`), never `.git`.
const cachePath = projectPath
  .regex(
    /^([^*]*[/\\])?[^*/\\]*\*?[^*/\\]*$/,
    "`*` is allowed in the last segment only"
  )
  .refine((p) => !/(^|[/\\])\.git([/\\]|$)/.test(p), "not .git");

const port = z.number().int().min(1024).max(65000);
const notes = z.union([z.string(), z.array(z.string())]);

const ready = z.strictObject({
  check: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  port: envName.optional(),
  contains: z.string().optional(),
});

// How Away mode checks a merge went live (lib/away/deploy.ts): a file the
// deploy writes the deployed commit to, one it writes a commit whose deploy
// failed to, and a URL that answers 2xx when the server is healthy (a path
// alone is this AgentOS server's own).
const deploy = z.strictObject({
  deployed: z.string().min(1),
  failed: z.string().min(1).optional(),
  health: z.string().min(1).optional(),
  within_minutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .optional(),
});

const browse = z.strictObject({
  login: z.string().min(1).optional(),
  map: projectPath.optional(),
  port: envName.optional(),
  // Screen sizes a UI change is checked at, "WIDTHxHEIGHT".
  viewports: z
    .array(
      z
        .string()
        .regex(/^\d{3,4}x\d{3,4}$/, "must be WIDTHxHEIGHT, like 390x844")
    )
    .min(1)
    .max(4)
    .optional(),
  // A short page name to path map, for the pages worth knowing by heart.
  nav: z
    .record(z.string().min(1).max(40), z.string().min(1).max(200))
    .refine(
      (n) => Object.keys(n).length <= 15,
      "at most 15 pages; use map for more"
    )
    .optional(),
  // Force the browser-check section of a task's brief on or off; otherwise
  // the project's files decide (lib/tasks/ui-brief.ts).
  verify: z.boolean().optional(),
});

// An iOS simulator tasks may drive on a Mac (lib/simulator). `start` runs in
// the task's worktree with SIMULATOR_UDID set, builds and installs the app
// on that device and exits 0 once it is up.
const simulator = z.strictObject({
  start: z.string().min(1),
  app: z.string().min(1).optional(),
  device: z.string().min(1).optional(),
});

// What a project's tasks need from a machine (lib/tasks/placement.ts): `mac`,
// `xcode`, `simulator`. A task whose needs a machine can't meet never starts
// there; with none listed, repo files decide (an Xcode project implies all).
export const MACHINE_NEEDS = ["mac", "xcode", "simulator"] as const;
const machine = z.strictObject({
  needs: z.array(z.enum(MACHINE_NEEDS)).optional(),
});

const database = z.strictObject({
  from: z.string().min(1),
  env: projectEnvName.optional(),
  port: port.optional(),
  host: z.string().optional(),
});

// The retired card-board link. Nothing reads it any more; it stays in the
// schema so an agentos.json that still has it keeps loading (the file is
// strict about unknown keys).
const cards = z.looseObject({
  workspace: z.string().optional(),
  default: z.string().optional(),
  boards: z
    .record(
      z.string(),
      z.looseObject({
        board: z.string(),
        list: z.string(),
        name: z.string().optional(),
        prefix: z.string().optional(),
        triage: z.string().optional(),
      })
    )
    .optional(),
});

// The checks a fast project's merge waits for (lib/orchestrator/fast-checks.ts):
// check names as GitHub shows them on the PR, matched exactly.
// They reach the orchestrator, so one short line with no markup.
const checkName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}\u2028\u2029<>`]+$/u, "not a check name");
const fast = z.strictObject({
  waitFor: z.array(checkName).min(1).max(10).optional(),
});

// How a task's PR merges and what goes after it. The same shape is the
// global and per-project setting (lib/tasks/merge-policy.ts).
export const mergeSettings = z.strictObject({
  method: z.enum(MERGE_METHODS).optional(),
  delete_remote_branch: z.boolean().optional(),
  delete_worktree: z.boolean().optional(),
});

const alias = z.string().regex(/^[a-z0-9-]+$/, "must be [a-z0-9-]");

// The command AgentOS asks before it merges, starts or schedules anything for
// the project (lib/before-acting). An argv list, never a shell line.
const inside = (file: string, entry: string) =>
  file === entry || file.startsWith(`${entry.replace(/\/+$/, "")}/`);
export const beforeActingSettings = z
  .strictObject({
    run: z.array(z.string().min(1).max(500)).min(1).max(10),
    files: z.array(projectPath).min(1).max(20).optional(),
    for: z.enum(["project", "workspace"]).optional(),
  })
  .superRefine((value, ctx) => {
    const command = value.run[0].replace(/^\.\//, "");
    if (!projectPath.safeParse(command).success)
      return ctx.addIssue({
        code: "custom",
        path: ["run", 0],
        message: "must be a file inside the repository",
      });
    const files = value.files?.map((f) => f.replace(/^\.\//, ""));
    if (files && !files.some((f) => inside(command, f)))
      ctx.addIssue({
        code: "custom",
        path: ["files"],
        message: `must include ${command}`,
      });
  });

const shape = {
  $schema: z.string().optional(),
  before_acting: beforeActingSettings.optional(),
  ports: z.record(envName, port).optional(),
  env: z.record(projectEnvName, z.string()).optional(),
  setup: z.array(z.string().min(1)).optional(),
  copy: z.array(projectPath).optional(),
  clone: z.array(projectPath).optional(),
  caches: z.array(cachePath).optional(),
  dev: z.string().min(1).optional(),
  ready: ready.optional(),
  deploy: deploy.optional(),
  test: z.string().min(1).optional(),
  notes: notes.optional(),
  browse: browse.optional(),
  simulator: simulator.optional(),
  machine: machine.optional(),
  database: database.optional(),
  mcp: z.array(z.string().min(1)).optional(),
  model: z.string().min(1).optional(),
  alias: alias.optional(),
  cards: cards.optional(),
  auto: z
    .looseObject({
      min_free_gb: z.number().min(0).optional(),
      context: z.string().optional(),
    })
    .optional(),
  apps: z
    .record(
      alias,
      z.looseObject({
        path: projectPath,
        name: z.string().optional(),
        test: z.string().optional(),
        notes: notes.optional(),
      })
    )
    .optional(),
  recipes: z
    .record(
      alias,
      z.looseObject({
        prompt: z.string().min(1),
        title: z.string().optional(),
        description: z.string().optional(),
        model: z.string().optional(),
      })
    )
    .optional(),
  repos: z.array(z.string().min(1)).optional(),
  review_skill: z.string().min(1).optional(),
  merge: mergeSettings.optional(),
  fast: fast.optional(),
  notion: z
    .looseObject({
      vault: z
        .strictObject({ project: z.string(), token: z.string() })
        .optional(),
    })
    .optional(),
  formerly: z.array(z.string().min(1)).optional(),
};

// A port named by `ready` or `browse` that the project doesn't declare
// would be a URL to nowhere.
function portRefs(
  config: {
    ports?: Record<string, number>;
    ready?: { port?: string };
    browse?: { port?: string };
  },
  ctx: z.RefinementCtx
) {
  for (const key of ["ready", "browse"] as const) {
    const name = config[key]?.port;
    if (name && !(name in (config.ports ?? {})))
      ctx.addIssue({
        code: "custom",
        path: [key, "port"],
        message: `names ${name}, which is not in "ports"`,
      });
  }
}

// agentos.json: an unknown key is an error, because it is nearly always a
// typo that would otherwise be silently ignored.
export const agentosFields = z.strictObject(shape);
export const agentosJson = agentosFields.superRefine(portRefs);

// .dispatch.json: the same fields, but dispatch has keys of its own. Its
// top-level `workspace` is `cards.workspace` here.
export const dispatchFields = z.object({
  ...shape,
  workspace: z.string().optional(),
});
export const dispatchJson = dispatchFields.superRefine(portRefs);

// The cross-key port check on its own, for a config merged from two files.
export const mergedJson = z.looseObject(shape).superRefine(portRefs);

export const legacyJson = z.object({
  setup: z.array(z.string()).optional(),
  devServer: z
    .object({ command: z.string().min(1), portEnvVar: envName.optional() })
    .optional(),
});

export type ProjectConfig = z.infer<typeof agentosJson>;

export function jsonSchema(): unknown {
  return {
    ...z.toJSONSchema(z.strictObject(shape), { io: "input" }),
    title: "agentos.json",
    description:
      "How AgentOS prepares a session's worktree and runs the project. See docs/decisions/2026-10-10-agentos-json.md.",
  };
}
