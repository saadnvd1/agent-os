import fs from "fs";
import { git } from "../git-exec";
import { beforeActingSettings } from "../project-config/schema";
import type { BeforeActing } from "./types";

const TIMEOUT = 15_000;
const REMOTE = "refs/remotes/origin";

export interface OriginHead {
  branch: string;
  sha: string;
}

export type Setting =
  | { kind: "none" }
  | { kind: "set"; setting: BeforeActing; head: OriginHead }
  | { kind: "broken"; reason: string };

// The default branch as last fetched from origin. Never a local branch: those
// can hold anything. Null when there's no origin.
export async function originHead(repo: string): Promise<OriginHead | null> {
  const out = await git(
    repo,
    [
      "for-each-ref",
      "--format=%(refname) %(objectname) %(symref)",
      `${REMOTE}/HEAD`,
      `${REMOTE}/main`,
      `${REMOTE}/master`,
    ],
    { timeout: TIMEOUT }
  );
  const refs = new Map(
    out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [name, sha, target] = line.split(" ");
        return [name, { sha, target }] as const;
      })
  );
  const head = refs.get(`${REMOTE}/HEAD`);
  const named = head?.target?.startsWith(`${REMOTE}/`)
    ? head.target.slice(REMOTE.length + 1)
    : null;
  if (head && named) return { branch: named, sha: head.sha };
  for (const branch of ["main", "master"]) {
    const ref = refs.get(`${REMOTE}/${branch}`);
    if (ref) return { branch, sha: ref.sha };
  }
  return null;
}

export async function fetchOrigin(repo: string, branch: string): Promise<void> {
  await git(
    repo,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "origin",
      `+refs/heads/${branch}:${REMOTE}/${branch}`,
    ],
    { timeout: TIMEOUT }
  );
}

// agentos.json's before_acting at `head`. Only that key is checked, so a
// mistake elsewhere in the file doesn't matter. `had` says the last readable
// version had the setting, so a file that no longer parses holds.
async function parse(
  repo: string,
  head: OriginHead,
  had: boolean
): Promise<Setting> {
  const listed = await git(repo, ["ls-tree", head.sha, "--", "agentos.json"], {
    timeout: TIMEOUT,
  });
  if (!listed.trim()) return { kind: "none" };
  const text = await git(repo, ["show", `${head.sha}:./agentos.json`], {
    timeout: TIMEOUT,
  });
  let value: unknown;
  try {
    value = (JSON.parse(text) as { before_acting?: unknown } | null)
      ?.before_acting;
  } catch {
    return had
      ? { kind: "broken", reason: "agentos.json isn't valid JSON" }
      : { kind: "none" };
  }
  if (value === undefined) return { kind: "none" };
  const parsed = beforeActingSettings.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      kind: "broken",
      reason: `agentos.json before_acting.${issue.path.join(".")}: ${issue.message}`,
    };
  }
  const { run, files, for: scope } = parsed.data;
  const command = run[0].replace(/^\.\//, "");
  return {
    kind: "set",
    head,
    setting: {
      run: [command, ...run.slice(1)],
      files: files ?? [command],
      for: scope ?? "project",
    },
  };
}

// One commit never changes, so its setting is read once.
const byCommit = new Map<string, Setting>();

export async function readSetting(
  repo: string,
  had: boolean
): Promise<Setting> {
  try {
    if (!fs.existsSync(repo)) throw new Error("the checkout is missing");
    const head = await originHead(repo);
    if (!head) {
      if (had) throw new Error("origin's default branch is gone");
      return { kind: "none" };
    }
    const key = `${repo}\0${head.sha}\0${had}`;
    let setting = byCommit.get(key);
    if (!setting) {
      setting = await parse(repo, head, had);
      if (byCommit.size > 500) byCommit.clear();
      byCommit.set(key, setting);
    }
    return setting;
  } catch (error) {
    if (!had) return { kind: "none" };
    const why = error instanceof Error ? error.message : String(error);
    return { kind: "broken", reason: `couldn't read the setting: ${why}` };
  }
}
