import { beforeEach, describe, expect, it } from "vitest";
import { db, updateSessionRow } from "@/lib/db";
import { createProject } from "@/lib/projects";
import { seedSession } from "@/lib/orchestrator/testing";
import { tempDir } from "@/lib/test-temp";
import { allocatePorts, releasePorts } from "./allocatePorts";
import { ensurePorts } from "./ensurePorts";
import { reassignPort } from "./reassignPort";
import { RESERVATION_MS, reservedPorts } from "./reservations";
import { MAX_EXTRA_PORTS, reservePort, type ReserveDeps } from "./reservePort";

const free = async () => false;
const gone = async () => false;
const bases = { PORT: 3100 };
const deps: ReserveDeps = { inUse: free, alive: gone, banned: new Set() };

const projectId = createProject({
  name: "reserve-app",
  workingDirectory: tempDir("aos-reserve-"),
}).id;
const session = () => seedSession({ projectId, name: "s", task: true });
const held = () => reservedPorts().map((r) => r.port);

beforeEach(() => {
  db.prepare(
    `UPDATE sessions SET port_slot = NULL, ports = NULL, dev_server_port = NULL`
  ).run();
  db.prepare(`DELETE FROM port_reservations`).run();
});

describe("reservePort", () => {
  it("gives parallel calls from a fresh session distinct ports above the slots", async () => {
    const id = session();
    const got = await Promise.all(
      Array.from({ length: 6 }, () => reservePort(id, bases, deps))
    );
    expect(new Set(got).size).toBe(6);
    expect(Math.min(...got)).toBe(3301);
    expect(held().sort()).toEqual([...got].sort());
  });

  it("never gives a reserved port to another session, a slot or a move", async () => {
    const a = session();
    const b = session();
    const port = await reservePort(a, bases, deps);
    expect(await reservePort(b, bases, deps)).not.toBe(port);
    const c = await allocatePorts(session(), { PORT: port - 1 }, free, gone);
    expect(Object.values(c.ports)).not.toContain(port);
    const mover = session();
    await allocatePorts(mover, { PORT: port - 1 - 50 }, free, gone);
    db.prepare(`UPDATE sessions SET ports = ? WHERE id = ?`).run(
      JSON.stringify({ PORT: port - 1 }),
      mover
    );
    expect(await reassignPort(mover, "PORT", free, new Set())).not.toBe(port);
  });

  it("skips AgentOS's own ports and ones something listens on", async () => {
    const got = await reservePort(session(), bases, {
      ...deps,
      banned: new Set([3301]),
      inUse: async (p) => p === 3302,
    });
    expect(got).toBe(3303);
  });

  it("lapses when nothing listens, and stays while something does", async () => {
    let now = Date.now();
    const at = { ...deps, now: () => now };
    const idle = await reservePort(session(), bases, at);
    const busy = await reservePort(session(), bases, at);
    now += RESERVATION_MS + 1;
    const next = await reservePort(session(), bases, {
      ...at,
      inUse: async (p) => p === busy,
    });
    expect(next).toBe(idle);
    expect(held().sort()).toEqual([idle, busy].sort());
  });

  it("is released when the session ends, however it ended", async () => {
    const released = session();
    const done = session();
    await reservePort(released, bases, deps);
    await reservePort(done, bases, deps);
    releasePorts(released);
    updateSessionRow(db, done, { task_status: "done" });
    db.prepare(
      `UPDATE sessions SET port_slot = NULL, ports = NULL WHERE id = ?`
    ).run(done);
    const only = await reservePort(session(), bases, deps);
    expect(held()).toEqual([only]);
  });

  it("caps how many one session holds", async () => {
    const id = session();
    for (let i = 0; i < MAX_EXTRA_PORTS; i++)
      await reservePort(id, bases, deps);
    await expect(reservePort(id, bases, deps)).rejects.toThrow(/already holds/);
  });

  it("is the session's own to `aos port <port>`, and another's to anyone else", async () => {
    const mine = session();
    const other = session();
    const port = await reservePort(mine, bases, deps);
    await allocatePorts(other, bases, free, gone);
    const probe = {
      listeners: async () => [],
      reassign: (id: string, name: string) =>
        reassignPort(id, name, free, new Set()),
      allocate: (id: string, b: Record<string, number>) =>
        allocatePorts(id, b, free, gone),
    };
    const own = await ensurePorts(mine, String(port), probe);
    expect(own.blocked).toBe(false);
    expect(own.checks).toMatchObject([{ port, mine: true, free: true }]);
    expect((await ensurePorts(other, String(port), probe)).blocked).toBe(true);
  });
});
