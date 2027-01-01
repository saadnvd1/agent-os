/**
 * Messages for another machine, stored first. To a linked machine they're
 * sent from here, in order per recipient, and retried while it's away; to a
 * linking machine they wait for its next pull, since nothing here calls it.
 */

import { randomUUID } from "crypto";
import { db, type Session } from "../../db";
import { HostApiError, hostLink } from "../../hosts/remote-api";
import { isPaused } from "../../orchestrator/pause";
import * as client from "../../tasks/contract/client";
import { overRelayRate, tooLong, tooManyWaiting } from "./limits";
import type { RemoteTarget } from "./resolve";
import type { RelayResult } from "./types";

const EXPIRE_MS = 24 * 60 * 60 * 1000;

/** Stores one message for `target`; throws when it can't be taken. */
export function store(from: Session, target: RemoteTarget, body: string) {
  if (!target.capable)
    throw new Error(
      `AgentOS on ${target.machine} is too old for this; update it first`
    );
  const refusal =
    tooLong(body) ??
    overRelayRate(from.id, target.id, target.counterpart) ??
    tooManyWaiting(from.id, target.counterpart);
  if (refusal) throw new Error(refusal);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO bus_messages
         (from_id, from_name, to_id, to_name, body, relay_state, relay_host, relay_uuid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      from.id,
      from.name,
      target.id,
      target.name,
      body,
      target.via === "host" ? "outbound" : "pending",
      target.counterpart,
      randomUUID()
    );
  return Number(lastInsertRowid);
}

export interface Outbound {
  id: number;
  from_id: string;
  from_name: string;
  to_id: string;
  to_name: string;
  body: string;
  created_at: string;
  relay_uuid: string;
}

const setState = (id: number, state: "relayed" | "failed") =>
  db
    .prepare(
      `UPDATE bus_messages SET relay_state = ?,
         delivered_at = CASE WHEN ? = 'relayed' THEN datetime('now') ELSE delivered_at END
       WHERE id = ?`
    )
    .run(state, state, id);

/** Marks it failed and tells the sender, here, why. */
export async function fail(
  m: { id: number; from_id: string; to_name: string },
  why: string
): Promise<void> {
  setState(m.id, "failed");
  const sender = db
    .prepare(`SELECT * FROM session_rows WHERE id = ?`)
    .get(m.from_id) as Session | undefined;
  if (!sender || sender.archived_at || sender.finished_at) return;
  const { deliver } = await import("../index");
  await deliver(
    sender,
    `[AgentOS] Your message to ${m.to_name} wasn't delivered: ${why}`,
    { name: "AgentOS", origin: { kind: "system", label: "AgentOS" } }
  ).catch(() => undefined);
}

const pausedSender = (id: string) => {
  const s = db
    .prepare(`SELECT role, workspace_id FROM session_rows WHERE id = ?`)
    .get(id) as Pick<Session, "role" | "workspace_id"> | undefined;
  return (
    s?.role === "orchestrator" && !!s.workspace_id && isPaused(s.workspace_id)
  );
};

async function send(hostId: string): Promise<Map<number, RelayResult>> {
  const results = new Map<number, RelayResult>();
  const rows = db
    .prepare(
      `SELECT * FROM bus_messages
       WHERE relay_host = ? AND relay_state = 'outbound' ORDER BY id`
    )
    .all(hostId) as Outbound[];
  // A recipient with one waiting gets nothing later before it.
  const blocked = new Set<string>();
  const give = async (m: Outbound, why: string) => {
    results.set(m.id, { state: "failed", why });
    await fail(m, why);
  };
  const wait = (m: Outbound, why: string) => {
    blocked.add(m.to_id);
    results.set(m.id, { state: "later", why });
  };
  for (const m of rows) {
    const age = Date.now() - Date.parse(`${m.created_at.replace(" ", "T")}Z`);
    const link = hostLink(hostId);
    if (!link) await give(m, "that machine isn't linked any more");
    else if (age > EXPIRE_MS)
      await give(m, `${link.hostName} didn't take it within a day`);
    else if (blocked.has(m.to_id))
      wait(m, "an earlier message to it is still waiting");
    else if (pausedSender(m.from_id))
      wait(m, "the orchestrator is paused; it goes on Resume");
    else {
      try {
        const res = await client.relayMessage(link, m.to_id, {
          id: m.relay_uuid,
          body: m.body,
          sender: {
            id: m.from_id,
            name: m.from_name,
            kind: senderKind(m.from_id),
          },
        });
        if (res.state === "failed")
          await give(m, res.why ?? "that machine refused it");
        else if (res.state === "later") wait(m, res.why ?? "it's busy");
        else {
          setState(m.id, "relayed");
          results.set(m.id, res);
        }
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        if (
          error instanceof HostApiError &&
          error.refused &&
          error.status !== 429
        )
          await give(m, why);
        else wait(m, why);
      }
    }
  }
  return results;
}

const senderKind = (id: string) =>
  (
    db.prepare(`SELECT role FROM sessions WHERE id = ?`).get(id) as
      { role: string | null } | undefined
  )?.role === "orchestrator"
    ? ("orchestrator" as const)
    : ("session" as const);

const g = globalThis as unknown as {
  __agentosRelayPumps?: Map<string, Promise<unknown>>;
};
const pumps = (g.__agentosRelayPumps ??= new Map());

/** Sends what waits for a host, one run at a time. */
export function pump(hostId: string): Promise<Map<number, RelayResult>> {
  const next = (pumps.get(hostId) ?? Promise.resolve()).then(() =>
    send(hostId)
  );
  pumps.set(
    hostId,
    next.catch(() => undefined)
  );
  return next;
}
