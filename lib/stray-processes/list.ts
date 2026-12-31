// The machine's processes as data. Only this file touches ps, /proc and lsof.

import fs from "fs";
import { probe } from "../dev-instance/processInfo";
import { lsofBin } from "../lsof";
import { execFile } from "child_process";
import { promisify } from "util";
import type { Proc } from "./types";

const run = promisify(execFile);
const BIG = { encoding: "utf8" as const, timeout: 10_000, maxBuffer: 32 << 20 };

export interface Cwds {
  cwds: Map<number, string>;
  // Why none could be read, or null.
  problem: string | null;
}

// lsof exits non-zero over processes it may not read and still lists the rest.
// Output cut short (timeout, signal, full buffer) may end mid-path: unusable.
export async function lsofCwds(
  exec: (
    cmd: string,
    args: string[],
    opts: typeof BIG
  ) => Promise<{ stdout: string }> = run
): Promise<Cwds> {
  const cwds = new Map<number, string>();
  let stdout: string;
  let failed: string | null = null;
  try {
    ({ stdout } = await exec(lsofBin(), ["-a", "-d", "cwd", "-Fpn"], BIG));
  } catch (error) {
    const e = error as { code?: unknown; killed?: boolean; stdout?: string };
    failed = e.killed
      ? "lsof timed out"
      : e.code === "ENOENT"
        ? "lsof isn't installed"
        : `lsof failed (${String(e.code ?? "signal")})`;
    stdout = !e.killed && typeof e.code === "number" ? (e.stdout ?? "") : "";
  }
  let pid = 0;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) cwds.set(pid, line.slice(1));
  }
  const problem = cwds.size ? null : (failed ?? "lsof listed no folders");
  return { cwds, problem };
}

function procCwds(): Cwds {
  const cwds = new Map<number, string>();
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      cwds.set(Number(name), fs.readlinkSync(`/proc/${name}/cwd`));
    } catch {
      // Not ours to read, or gone.
    }
  }
  return { cwds, problem: cwds.size ? null : "/proc gave no folders" };
}

let lastProblem: string | null = null;
export const cwdProblem = () => lastProblem;

export async function listProcesses(): Promise<Proc[]> {
  const [ps, { cwds: cwd, problem }] = await Promise.all([
    run("ps", ["-axo", "pid=,ppid=,pgid=,command="], BIG),
    process.platform === "linux" ? procCwds() : lsofCwds(),
  ]);
  lastProblem = problem;
  const procs: Proc[] = [];
  for (const line of ps.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    procs.push({
      pid,
      ppid: Number(m[2]),
      pgid: Number(m[3]),
      cwd: cwd.get(pid) ?? null,
      command: m[4],
    });
  }
  return procs;
}

// Who listens on a port, by pid.
export async function portHolders(ports: number[]): Promise<number[]> {
  const pids = new Set<number>();
  for (const port of ports) {
    const out = await probe(lsofBin(), [
      "-nP",
      `-iTCP:${port}`,
      "-sTCP:LISTEN",
      "-t",
    ]).catch(() => "");
    for (const l of out.split("\n"))
      if (/^\d+$/.test(l.trim())) pids.add(Number(l));
  }
  return [...pids];
}
