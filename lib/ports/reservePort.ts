import { db } from "@/lib/db";
import {
  MAX_SLOT,
  allocatePorts,
  isPortInUse,
  portsTaken,
  reclaimEnded,
  tmuxAlive,
} from "./allocatePorts";
import { livePorts } from "./livePorts";
import { RESERVATION_MS, sweepReservations } from "./reservations";

export const MAX_EXTRA_PORTS = 20;
const SEARCH = 1000;

export interface ReserveDeps {
  inUse?: (port: number) => Promise<boolean>;
  alive?: (tmuxName: string) => Promise<boolean>;
  banned?: Set<number>;
  now?: () => number;
}

/**
 * One more port for the session, different on every call, held until it
 * lapses or the session ends. Searched above the slot range of the project's
 * first base, so extras don't use up slots.
 */
export async function reservePort(
  sessionId: string,
  bases: Record<string, number>,
  {
    inUse = isPortInUse,
    alive = tmuxAlive,
    banned = livePorts(),
    now = Date.now,
  }: ReserveDeps = {}
): Promise<number> {
  // The session's own stable ports first, so an extra is never one of them.
  await allocatePorts(sessionId, bases, inUse, alive);
  await reclaimEnded(alive);
  await sweepReservations(inUse, now());

  const claim = db.transaction((port: number) => {
    const { held } = db
      .prepare(
        `SELECT COUNT(*) AS held FROM port_reservations WHERE session_id = ?`
      )
      .get(sessionId) as { held: number };
    if (held >= MAX_EXTRA_PORTS)
      throw new Error(
        `This session already holds ${MAX_EXTRA_PORTS} extra ports: reuse one, or wait for unused ones to lapse`
      );
    if (portsTaken(null).has(port)) return false;
    db.prepare(
      `INSERT INTO port_reservations (port, session_id, expires_at) VALUES (?, ?, ?)`
    ).run(port, sessionId, now() + RESERVATION_MS);
    return true;
  });

  const above = (Object.values(bases)[0] ?? 3100) + MAX_SLOT + 1;
  const start = above + SEARCH <= 65535 ? above : 3100 + MAX_SLOT + 1;
  for (let port = start; port < start + SEARCH; port++) {
    if (banned.has(port) || portsTaken(null).has(port)) continue;
    if (await inUse(port)) continue;
    if (claim.immediate(port)) return port;
  }
  throw new Error(`No free port in the ${SEARCH} from ${start}`);
}
