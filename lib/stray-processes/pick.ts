// Which processes belong to a worktree. Pure: the listing comes in as data.

import path from "path";
import type { Proc } from "./types";

const clean = (p: string) => path.resolve(p.replace(/ \(deleted\)$/, ""));

export const inside = (p: string, root: string) =>
  p === root || p.startsWith(`${root}/`);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Where a path in a command line may start and end. Globs and expansions
// (* ? [ { $) are not an end: what precedes them is only part of a name.
const BEFORE = `(?<=^|[\\s=:'"\`;&|()<>,])`;
const AFTER = `(?=$|[/\\s'"\`;&|()<>,:=\\]}])`;
// A folder as AgentOS names worktrees: <project>-<slug>, sometimes -<n>.
const NAME = "[A-Za-z0-9][A-Za-z0-9._]*-(?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?";

// The root named as a whole path in a command line, never a longer folder
// name that merely starts with it.
export function mentions(command: string, root: string): boolean {
  return new RegExp(`${BEFORE}${escape(root)}${AFTER}`).test(command);
}

// The worktree folders under `root` that a command line names.
export function namedWorktrees(command: string, root: string): string[] {
  const re = new RegExp(`${BEFORE}${escape(root)}/(${NAME})${AFTER}`, "g");
  return [...command.matchAll(re)].map((m) => m[1]);
}

// Its folder says whose a process is. The command line counts only for one
// whose folder was read and isn't another worktree's, and names no other.
export function ownedBy(p: Proc, root: string): boolean {
  if (p.cwd === null) return false;
  const cwd = clean(p.cwd);
  if (inside(cwd, root)) return true;
  if (!mentions(p.command, root)) return false;
  const parent = path.dirname(root);
  if (path.basename(parent) !== "worktrees") return true;
  if (cwd !== parent && inside(cwd, parent)) return false;
  return namedWorktrees(p.command, parent).every(
    (name) => name === path.basename(root)
  );
}

// A tmux client or server is never taken, whatever folder it sits in.
const isTmux = (p: Proc) => /^(\S*\/)?tmux(:|\s|$)/.test(p.command);

// The server and everything that leads to it: its ancestors share its fate.
export function protectedPids(
  procs: Proc[],
  serverPids: number[]
): Set<number> {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const out = new Set<number>();
  for (const start of serverPids) {
    let at: number | undefined = start;
    while (at && at > 1 && !out.has(at)) {
      out.add(at);
      at = byPid.get(at)?.ppid;
    }
  }
  return out;
}

// A per-user init adopts orphans on Linux, as pid 1 does elsewhere.
const isUserInit = (p: Proc) => /^(\S*\/)?systemd\s.*--user\b/.test(p.command);

// Whether nothing running started it: up to init, every ancestor is part of
// the same worktree. A session, tmux, the server or a parent that can't be
// seen all mean something may still be waiting on it.
export function orphaned(
  p: Proc,
  root: string,
  procs: Proc[],
  serverPids: number[]
): boolean {
  const byPid = new Map(procs.map((q) => [q.pid, q]));
  const seen = new Set<number>();
  let at = p;
  while (at.ppid !== 1) {
    const parent = byPid.get(at.ppid);
    if (!parent || seen.has(parent.pid)) return false;
    if (isUserInit(parent)) return true;
    if (serverPids.includes(parent.pid) || isTmux(parent)) return false;
    if (!ownedBy(parent, root)) return false;
    seen.add(parent.pid);
    at = parent;
  }
  return true;
}

export interface PickInput {
  procs: Proc[];
  // Folder of the worktree; null to pick by port alone.
  worktree: string | null;
  // Pids holding the ports the task was given.
  portHolders?: number[];
  // The AgentOS server's own pids (this process, the live record's).
  serverPids: number[];
  // The sweep's rule: a match on the command line alone counts only for an
  // orphan, and its group is signalled only if all of it was picked.
  orphansOnlyByText?: boolean;
}

export interface Pick {
  pid: number;
  pgid: number;
  command: string;
  // Whether the whole group may be signalled: false when it also holds the
  // server, one of its ancestors or a tmux.
  group: boolean;
}

export function pickProcesses(input: PickInput): Pick[] {
  const root = input.worktree ? clean(input.worktree) : null;
  const guard = protectedPids(input.procs, input.serverPids);
  const guardGroups = new Set(
    input.procs.filter((p) => guard.has(p.pid)).map((p) => p.pgid)
  );
  const holders = new Set(input.portHolders ?? []);
  const byFolder = (p: Proc) =>
    root !== null && p.cwd !== null && inside(clean(p.cwd), root);
  const byText = (p: Proc) =>
    root !== null &&
    ownedBy(p, root) &&
    (!input.orphansOnlyByText ||
      orphaned(p, root, input.procs, input.serverPids));
  const chosen = input.procs.filter(
    (p) =>
      p.pid > 1 &&
      !guard.has(p.pid) &&
      !isTmux(p) &&
      (byFolder(p) || byText(p) || holders.has(p.pid))
  );
  const picked = new Set(chosen.map((p) => p.pid));
  const whole = (pgid: number) =>
    input.procs.every((q) => q.pgid !== pgid || picked.has(q.pid));
  return chosen.map((p) => ({
    pid: p.pid,
    pgid: p.pgid,
    command: p.command,
    group:
      p.pgid > 1 &&
      !guardGroups.has(p.pgid) &&
      (!input.orphansOnlyByText || byFolder(p) || whole(p.pgid)) &&
      !input.procs.some((q) => q.pgid === p.pgid && isTmux(q)),
  }));
}
