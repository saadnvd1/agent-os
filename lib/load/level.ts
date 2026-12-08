// Machine load as one of three levels. A level is entered above its
// threshold and left only once well below it, so a load hovering at the
// line doesn't flip the gauge (or the alert clock) every sample.
export type LoadLevel = "green" | "amber" | "red";
export type Pressure = "normal" | "warn" | "critical" | null;

export const AMBER_ENTER = 1.5;
export const AMBER_LEAVE = 1.2;
export const RED_ENTER = 3;
export const RED_LEAVE = 2.5;

// Load alone never raises a level: the CPUs must be busy too. The load
// average counts threads blocked in I/O and bursts of short-lived processes,
// which says nothing about CPU pressure.
export const AMBER_BUSY_ENTER = 0.5;
export const AMBER_BUSY_LEAVE = 0.4;
export const RED_BUSY_ENTER = 0.8;
export const RED_BUSY_LEAVE = 0.7;

// perCore: the 1-minute load average divided by the core count.
// cpuBusy: share of CPU time busy over the last sample window (0..1), or
// null when not known yet, in which case load alone raises nothing.
export function nextLevel(
  prev: LoadLevel,
  perCore: number,
  pressure: Pressure,
  cpuBusy: number | null = null
): LoadLevel {
  const busy = cpuBusy ?? 0;
  if (
    pressure === "critical" ||
    (perCore > RED_ENTER && busy >= RED_BUSY_ENTER) ||
    (prev === "red" && perCore > RED_LEAVE && busy >= RED_BUSY_LEAVE)
  )
    return "red";
  if (
    pressure === "warn" ||
    (perCore > AMBER_ENTER && busy >= AMBER_BUSY_ENTER) ||
    (prev !== "green" && perCore > AMBER_LEAVE && busy >= AMBER_BUSY_LEAVE)
  )
    return "amber";
  return "green";
}
