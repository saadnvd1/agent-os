/**
 * Port slots: every session with a worktree takes the lowest free slot, and
 * each port its project names in agentos.json is `base + slot`. Stored on the
 * row so a resume gets the same ports; freed when the session ends.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { db } from "@/lib/db";
import { windowsListeningPorts } from "@/lib/windows-ports";
import {
  dropReservations,
  reservedPorts,
  sweepReservations,
} from "./reservations";
import { lsofBin } from "../lsof";

const execFileAsync = promisify(execFile);

export const MAX_SLOT = 200;

// Something outside AgentOS listening on it. lsof exits 1 when nothing is.
// Under WSL 2 a Windows process on the port counts too: localhost is shared
// with Windows, which lsof can't see. When Windows can't be asked, lsof alone.
export async function isPortInUse(port: number): Promise<boolean> {
  if ((await windowsListeningPorts())?.has(port)) return true;
  try {
    const { stdout } = await execFileAsync(
      lsofBin(),
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { timeout: 5000 }
    );
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

export const portsFor = (
  bases: Record<string, number>,
  slot: number
): Record<string, number> =>
  Object.fromEntries(
    Object.entries(bases).map(([name, base]) => [name, base + slot])
  );

export const parsePorts = (json: string | null | undefined) => {
  if (!json) return null;
  try {
    return JSON.parse(json) as Record<string, number>;
  } catch {
    return null;
  }
};

// The session's ports, or null when it holds no slot.
export function sessionPorts(sessionId: string): Record<string, number> | null {
  const row = db
    .prepare(
      `SELECT ports FROM sessions WHERE id = ? AND port_slot IS NOT NULL`
    )
    .get(sessionId) as { ports: string | null } | undefined;
  return parsePorts(row?.ports);
}

export const tmuxAlive = (name: string) =>
  execFileAsync("tmux", ["has-session", "-t", `=${name}`], {
    timeout: 5000,
  }).then(
    () => true,
    () => false
  );

// Ends the allocator didn't see give their slot back before the next one is
// handed out. A done task's agent was stopped; an archived or merged one's
// may still be running with these ports exported, so its slot is only taken
// back once its tmux session is gone.
export async function reclaimEnded(
  alive: (tmuxName: string) => Promise<boolean>
): Promise<void> {
  const rows = db
    .prepare(
      `SELECT id, tmux_name, task_status, host_id FROM session_rows
       WHERE (port_slot IS NOT NULL
              OR id IN (SELECT session_id FROM port_reservations))
         AND (archived_at IS NOT NULL OR task_status IN ('done', 'merged'))`
    )
    .all() as {
    id: string;
    tmux_name: string;
    task_status: string | null;
    host_id: string | null;
  }[];
  for (const row of rows) {
    const local = !row.host_id || row.host_id === "local";
    if (row.task_status === "done" || (local && !(await alive(row.tmux_name))))
      releasePorts(row.id);
  }
}

// Every port another session on this machine holds: its slot's ports, the
// single port sessions from before slots were given, the Dev Servers panel's
// running servers, and every extra reservation (the asker's own too: a slot
// or a moved port must not land on one). A linked machine's session is another network
// namespace, so its ports never block ours. Slots stay counted across every
// row: the unique index is on the slot alone.
export function portsTaken(exceptId: string | null): Set<number> {
  const rows = db
    .prepare(
      `SELECT ports, dev_server_port FROM sessions
       WHERE id IS NOT ? AND (host_id IS NULL OR host_id = 'local')
         AND (ports IS NOT NULL OR dev_server_port IS NOT NULL)`
    )
    .all(exceptId) as {
    ports: string | null;
    dev_server_port: number | null;
  }[];
  const taken = new Set<number>();
  for (const r of rows) {
    for (const p of Object.values(parsePorts(r.ports) ?? {})) taken.add(p);
    if (r.dev_server_port) taken.add(r.dev_server_port);
  }
  for (const p of devServerPorts()) taken.add(p);
  for (const r of reservedPorts()) taken.add(r.port);
  return taken;
}

function devServerPorts(): number[] {
  const rows = db
    .prepare(
      `SELECT ports FROM dev_servers WHERE status IN ('running', 'starting')`
    )
    .all() as { ports: string }[];
  return rows.flatMap((r) => {
    try {
      const ports = JSON.parse(r.ports) as unknown;
      return Array.isArray(ports)
        ? ports.filter((p): p is number => Number.isInteger(p))
        : [];
    } catch {
      return [];
    }
  });
}

const slotsTaken = () =>
  new Set(
    (
      db
        .prepare(`SELECT port_slot FROM sessions WHERE port_slot IS NOT NULL`)
        .all() as { port_slot: number }[]
    ).map((r) => r.port_slot)
  );

/**
 * The session's slot and ports, taking the lowest free slot when it has
 * none. A slot is free when no session holds it, none of its ports is held
 * by another session (another project's bases can meet these), and nothing
 * on the machine is listening on them. The claim rechecks in a transaction,
 * and the unique index refuses a slot a parallel start took first.
 */
export async function allocatePorts(
  sessionId: string,
  bases: Record<string, number>,
  inUse: (port: number) => Promise<boolean> = isPortInUse,
  alive: (tmuxName: string) => Promise<boolean> = tmuxAlive
): Promise<{ slot: number; ports: Record<string, number> }> {
  const held = db
    .prepare(`SELECT port_slot, ports FROM sessions WHERE id = ?`)
    .get(sessionId) as
    { port_slot: number | null; ports: string | null } | undefined;
  if (!held) throw new Error(`No session ${sessionId}`);
  const existing = parsePorts(held.ports);
  if (held.port_slot != null && existing)
    return { slot: held.port_slot, ports: existing };

  await reclaimEnded(alive);
  await sweepReservations(inUse);
  const claim = db.transaction(
    (slot: number, ports: Record<string, number>) => {
      // A parallel first call for this session may have claimed already.
      const own = db
        .prepare(`SELECT port_slot, ports FROM sessions WHERE id = ?`)
        .get(sessionId) as typeof held;
      const claimed = parsePorts(own?.ports);
      if (own?.port_slot != null && claimed)
        return { slot: own.port_slot, ports: claimed };
      if (slotsTaken().has(slot)) return null;
      const taken = portsTaken(sessionId);
      if (Object.values(ports).some((p) => taken.has(p))) return null;
      db.prepare(
        `UPDATE sessions SET port_slot = ?, ports = ?, dev_server_port = ? WHERE id = ?`
      ).run(
        slot,
        JSON.stringify(ports),
        Object.values(ports)[0] ?? null,
        sessionId
      );
      return { slot, ports };
    }
  );

  for (let slot = 1; slot <= MAX_SLOT; slot++) {
    if (slotsTaken().has(slot)) continue;
    const ports = portsFor(bases, slot);
    const values = Object.values(ports);
    if (values.some((p) => p > 65535)) break;
    const taken = portsTaken(sessionId);
    if (values.some((p) => taken.has(p))) continue;
    const busy = await Promise.all(values.map(inUse));
    if (busy.some(Boolean)) continue;
    try {
      // .immediate: the write lock is taken before the recheck reads.
      const got = claim.immediate(slot, ports);
      if (got) return got;
    } catch (error) {
      if (!/UNIQUE constraint/.test(String(error))) throw error;
    }
  }
  throw new Error(
    `No free port slot: ${MAX_SLOT} sessions' worth of ports are taken or in use`
  );
}

export function releasePorts(sessionId: string): void {
  db.prepare(
    `UPDATE sessions SET port_slot = NULL, ports = NULL, dev_server_port = NULL WHERE id = ?`
  ).run(sessionId);
  dropReservations(sessionId);
}

// The name the session routes call.
export const releasePort = releasePorts;
