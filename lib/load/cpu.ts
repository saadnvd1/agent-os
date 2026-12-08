// How busy the CPUs really were between two samples. The load average also
// counts threads blocked in I/O and bursts of short-lived processes, so on
// its own it raises false alarms; the level needs real CPU use as well.
import os from "os";

export type CpuTimes = { busy: number; total: number };

export function cpuTimes(cpus: os.CpuInfo[] = os.cpus()): CpuTimes {
  let busy = 0;
  let total = 0;
  for (const { times } of cpus) {
    const all = times.user + times.nice + times.sys + times.irq + times.idle;
    total += all;
    busy += all - times.idle;
  }
  return { busy, total };
}

// Share of the window the CPUs were busy, 0..1; null when no time passed.
export function busyBetween(a: CpuTimes, b: CpuTimes): number | null {
  const total = b.total - a.total;
  if (total <= 0) return null;
  return Math.min(1, Math.max(0, (b.busy - a.busy) / total));
}

let last: CpuTimes | null = null;

// Busy share since the previous call; null on the first call.
export function sampleCpuBusy(): number | null {
  const now = cpuTimes();
  const busy = last ? busyBetween(last, now) : null;
  last = now;
  return busy;
}
