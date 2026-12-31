/**
 * The settings of moving sessions between accounts: the switch for all of
 * it, and two numbers with no screen.
 */

import { getSetting, putSetting } from "../settings-store";

const SPILL = "accounts.spill";
const MOVE_AT = "accounts.move_at_pct";
const WAIT = "accounts.background_wait_minutes";

export const DEFAULT_MOVE_AT_PCT = 95;
export const DEFAULT_WAIT_MINUTES = 30;

const ranged = (key: string, fallback: number, min: number, max: number) => {
  const raw = getSetting(key);
  const n = raw === null || raw.trim() === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

// On unless turned off.
export const spillEnabled = (): boolean => getSetting(SPILL) !== "0";

export const setSpillEnabled = (on: boolean): void =>
  putSetting(SPILL, on ? null : "0");

// How full an account is before its sessions move away between turns.
export const moveAtPct = (): number =>
  ranged(MOVE_AT, DEFAULT_MOVE_AT_PCT, 1, 100);

// How long a near-limit move waits for background work.
export const backgroundWaitMs = (): number =>
  ranged(WAIT, DEFAULT_WAIT_MINUTES, 0, 24 * 60) * 60_000;
