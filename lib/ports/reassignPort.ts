import { db } from "@/lib/db";
import { isPortInUse, portsTaken, sessionPorts } from "./allocatePorts";
import { livePorts } from "./livePorts";
import { sweepReservations } from "./reservations";

const SEARCH = 1000;

/**
 * Moves one of the session's ports to the next free one above it: not held
 * by another session or the Dev Servers panel, not listening, not AgentOS's
 * own. The slot stays, so the ports still go back when the session ends.
 * The claim rechecks under the write lock, like allocatePorts.
 */
export async function reassignPort(
  sessionId: string,
  name: string,
  inUse: (port: number) => Promise<boolean> = isPortInUse,
  banned: Set<number> = livePorts()
): Promise<number> {
  const from = sessionPorts(sessionId)?.[name];
  if (from === undefined)
    throw new Error(`This session has no port named ${name}`);
  await sweepReservations(inUse);
  // Reads the row again under the write lock: a parallel move may have
  // changed it while this one was asking who listens.
  const claim = db.transaction((port: number) => {
    const ports = sessionPorts(sessionId);
    if (ports?.[name] === undefined)
      throw new Error(`This session has no port named ${name}`);
    // The same port was moved already: both callers get where it went.
    if (ports[name] !== from) return ports[name];
    if (portsTaken(sessionId).has(port) || Object.values(ports).includes(port))
      return null;
    const next = { ...ports, [name]: port };
    db.prepare(
      `UPDATE sessions SET ports = ?, dev_server_port = ? WHERE id = ?`
    ).run(JSON.stringify(next), Object.values(next)[0] ?? null, sessionId);
    return port;
  });
  for (let port = from + 1; port <= Math.min(65535, from + SEARCH); port++) {
    if (banned.has(port) || portsTaken(sessionId).has(port)) continue;
    if (await inUse(port)) continue;
    const got = claim.immediate(port);
    if (got !== null) return got;
  }
  throw new Error(`No free port in the ${SEARCH} above ${from}`);
}
