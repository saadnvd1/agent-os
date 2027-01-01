/** Size and rate limits on messages between machines, checked on both ends. */

import { db } from "../../db";
import { overRateLimit, RELAY_LIMIT } from "../format";

export const DEVICE_RATE = { max: 120, windowMs: 10 * 60 * 1000 };
export const MAX_WAITING_PER_SENDER = 50;
export const MAX_WAITING_PER_MACHINE = 500;

const times = (rows: { created_at: string }[]) =>
  rows.map((r) => Date.parse(`${r.created_at.replace(" ", "T")}Z`));

export const tooLong = (body: string): string | null =>
  body.length > RELAY_LIMIT
    ? `The message is ${body.length} characters; between machines the limit is ${RELAY_LIMIT}. Send less, or a file path`
    : null;

/** Why this pair or machine has sent too much, or null. */
export function overRelayRate(
  from: string,
  to: string,
  counterpart: string
): string | null {
  const pair = db
    .prepare(
      `SELECT created_at FROM bus_messages
       WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)
       ORDER BY id DESC LIMIT 100`
    )
    .all(from, to, to, from) as { created_at: string }[];
  if (overRateLimit(times(pair))) return "Too many messages between these two";
  const machine = db
    .prepare(
      `SELECT created_at FROM bus_messages WHERE relay_host = ?
       ORDER BY id DESC LIMIT ?`
    )
    .all(counterpart, DEVICE_RATE.max) as { created_at: string }[];
  return overRateLimit(times(machine), Date.now(), DEVICE_RATE)
    ? "Too many messages with that machine"
    : null;
}

/** Why no more may wait for this machine, or null. */
export function tooManyWaiting(
  from: string,
  counterpart: string
): string | null {
  const n = (sql: string, arg: string) =>
    (db.prepare(sql).get(counterpart, arg) as { n: number }).n;
  const waiting = `SELECT COUNT(*) AS n FROM bus_messages
    WHERE relay_host = ? AND relay_state IN ('outbound', 'pending')`;
  if (n(`${waiting} AND from_id = ?`, from) >= MAX_WAITING_PER_SENDER)
    return "Too many of your messages are still waiting for that machine";
  if (n(`${waiting} AND from_id != ?`, "") >= MAX_WAITING_PER_MACHINE)
    return "Too many messages are waiting for that machine";
  return null;
}
