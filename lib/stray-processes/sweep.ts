// Processes still running from a worktree that no longer exists: the one a
// removal missed, or a task from before this cleanup existed.

import fs from "fs";
import path from "path";
import { WORKTREES_DIR } from "../worktrees";
import { inside, namedWorktrees, ownedBy, pickProcesses } from "./pick";
import { realDeps, terminate, type StopDeps } from "./stop";
import type { Proc, Stopped } from "./types";

// The worktree folder (<root>/<name>) a process runs from, or null.
function worktreeOf(p: Proc, root: string): string | null {
  if (p.cwd === null) return null;
  const at = p.cwd.replace(/ \(deleted\)$/, "");
  if (inside(at, root) && at !== root)
    return path.join(root, at.slice(root.length + 1).split("/")[0]);
  const [name] = namedWorktrees(p.command, root);
  return name ? path.join(root, name) : null;
}

// The reason last logged, so a lasting fault is said once.
let blind: string | null = null;

export async function sweepStrayProcesses(
  deps: Partial<StopDeps> = {},
  root = WORKTREES_DIR,
  exists: (p: string) => boolean = fs.existsSync
): Promise<Stopped[]> {
  const d = { ...realDeps, ...deps };
  const procs = await d.list();
  // With no folder to go by, a live shell looks like a leftover.
  if (procs.every((p) => p.cwd === null)) {
    const why = d.cwdProblem() ?? "no process folder could be read";
    if (why !== blind)
      console.warn(`[stray-processes] sweep stops nothing: ${why}`);
    blind = why;
    return [];
  }
  blind = null;
  const gone = new Set<string>();
  for (const p of procs) {
    const wt = worktreeOf(p, root);
    if (wt && ownedBy(p, wt) && !exists(wt)) gone.add(wt);
  }
  const stopped: Stopped[] = [];
  for (const wt of gone) {
    const picks = pickProcesses({
      procs,
      worktree: wt,
      serverPids: d.serverPids(),
      orphansOnlyByText: true,
    });
    stopped.push(...(await terminate(picks, d)));
  }
  return stopped;
}

export async function sweepAndLog(): Promise<void> {
  try {
    const stopped = await sweepStrayProcesses();
    for (const s of stopped)
      console.log(
        `[stray-processes] stopped ${s.pid} from a removed worktree: ${s.command}`
      );
  } catch (error) {
    console.error("[stray-processes] sweep failed:", error);
  }
}
