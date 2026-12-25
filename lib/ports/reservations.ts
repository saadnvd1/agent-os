/**
 * The rows behind `aos port --new`. A reservation lapses when it expires with
 * nothing listening on it, and is renewed when something is. Lapsing happens
 * on the next look (sweepReservations), so no timer is needed.
 */

import { db } from "@/lib/db";

export const RESERVATION_MS = 5 * 60_000;

export const reservedPorts = () =>
  db.prepare(`SELECT port, session_id FROM port_reservations`).all() as {
    port: number;
    session_id: string;
  }[];

export function dropReservations(sessionId: string): void {
  db.prepare(`DELETE FROM port_reservations WHERE session_id = ?`).run(
    sessionId
  );
}

export async function sweepReservations(
  inUse: (port: number) => Promise<boolean>,
  now: number = Date.now()
): Promise<void> {
  // Deleted sessions, and ones that moved to a linked machine.
  db.prepare(
    `DELETE FROM port_reservations WHERE session_id NOT IN
       (SELECT id FROM sessions WHERE host_id IS NULL OR host_id = 'local')`
  ).run();
  const expired = db
    .prepare(`SELECT port FROM port_reservations WHERE expires_at <= ?`)
    .all(now) as { port: number }[];
  await Promise.all(
    expired.map(async ({ port }) => {
      const listening = await inUse(port);
      // Rechecks expiry: the port may have been reserved anew meanwhile.
      if (listening)
        db.prepare(
          `UPDATE port_reservations SET expires_at = ? WHERE port = ? AND expires_at <= ?`
        ).run(now + RESERVATION_MS, port, now);
      else
        db.prepare(
          `DELETE FROM port_reservations WHERE port = ? AND expires_at <= ?`
        ).run(port, now);
    })
  );
}
