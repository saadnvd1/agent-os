/**
 * What the tasks this machine's orchestrators moved to a linked machine say
 * to those orchestrators. That machine only stores the messages (bus/held-reply);
 * this machine, which polls, pulls them and delivers each as that task's own
 * message to the orchestrator that started it. Who receives it is this
 * machine's own record (started_by), never anything the other machine names.
 */

import { db, type Session } from "../db";
import { sendMessage } from "../bus";
import type { HostLink } from "../hosts/remote-api";
import * as client from "./contract/client";
import { receive } from "../bus/relay/receive";
import { hasMessaged } from "../bus/relay/resolve";
import { rosterEntries, scopeOf, standing } from "../bus/relay/roster";
import { RELAY_ID } from "../bus/relay/types";
import { getOrchestrator } from "../orchestrator/home";
import { getProject } from "../projects";
import { getWorkspace } from "../workspaces";

const PULL_EVERY_MS = 5000;
const MISSING_FOR_MS = 10 * 60 * 1000;
const MAX_BODY = 8000;
const CONTACTS_EVERY_MS = 5 * 60 * 1000;
// A sender not in the listing yet is given this long to appear in it.
const UNLISTED_MS = 10 * 60 * 1000;

const g = globalThis as unknown as {
  __agentosRepliesAt?: Map<string, number>;
  __agentosRepliesBusy?: Set<string>;
  __agentosContactsSent?: Map<string, { at: number; what: string }>;
};
const lastAsked = (g.__agentosRepliesAt ??= new Map());
const busy = (g.__agentosRepliesBusy ??= new Set());
const contactsSent = (g.__agentosContactsSent ??= new Map());

interface Pulled {
  id: number;
  fromId: string;
  body: string;
  createdAt?: string;
  // A relayed one (lib/bus/relay): who it names here, and its key.
  to?: string;
  uuid?: string;
}

/** The orchestrators each of the machine's sessions may message: names only. */
function contactsFor(hostId: string) {
  return rosterEntries(hostId)
    .filter((e) => e.kind !== "orchestrator")
    .map((e) => {
      const workspaces = new Set(
        e.projectIds.map((id) => getProject(id)?.workspace_id).filter(Boolean)
      );
      const orchestrators = [...workspaces].flatMap((id) => {
        const o = getOrchestrator(id!);
        return o
          ? [
              {
                id: o.id,
                name: o.name,
                workspace: getWorkspace(id!)?.name ?? "",
              },
            ]
          : [];
      });
      return { sessionId: e.sessionId, orchestrators };
    })
    .filter((s) => s.orchestrators.length);
}

/**
 * A message from a session this machine doesn't hold. Who it may reach is
 * checked again here, whatever that machine was told: an orchestrator whose
 * workspace has the sender's project, or a session that messaged the sender.
 */
async function place(
  link: HostLink,
  m: Pulled
): Promise<{ done: true } | { refused: string } | { later: true }> {
  const entry = rosterEntries(link.hostId).find(
    (e) => e.sessionId === m.fromId
  );
  if (!entry) {
    const age = Date.now() - Date.parse(`${m.createdAt?.replace(" ", "T")}Z`);
    return age < UNLISTED_MS
      ? { later: true }
      : { refused: "that machine's listing doesn't show the sender" };
  }
  const to = db
    .prepare(
      `SELECT * FROM session_rows WHERE id = ? AND peer_mirror = 0
         AND COALESCE(host_id, 'local') = 'local'`
    )
    .get(m.to) as Session | undefined;
  const replying = !!to && hasMessaged(link.hostId, to.id, m.fromId);
  const offered =
    to?.role === "orchestrator" && standing(entry, scopeOf(to)).ok;
  if (!to || !(replying || offered))
    return { refused: "the sender may not message that session" };
  if (!m.uuid || !RELAY_ID.test(m.uuid)) return { refused: "it has no key" };
  const result = await receive({
    counterpart: link.hostId,
    machine: link.hostName,
    uuid: m.uuid,
    sender: {
      id: m.fromId,
      name: entry.name,
      kind: entry.kind === "orchestrator" ? "orchestrator" : "session",
    },
    to,
    body: m.body,
  });
  if (result.state === "later") return { later: true };
  return result.state === "failed"
    ? { refused: result.why ?? "not delivered" }
    : { done: true };
}

// Held means an orchestrator started it, as isHeldRemote reads it (contract/held-calls.ts).
const HELD_BY = `started_by IN (SELECT id FROM sessions WHERE role = 'orchestrator')`;

const heldMirror = (hostId: string, id: string) =>
  db
    .prepare(
      `SELECT * FROM session_rows WHERE id = ? AND host_id = ?
         AND ${HELD_BY} AND task_status IN ('running', 'moving')`
    )
    .get(id, hostId) as Session | undefined;

export function hasHeldMirrors(hostId: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM session_rows WHERE host_id = ? AND ${HELD_BY}
         AND task_prompt IS NOT NULL AND task_status IN ('running', 'moving')`
    )
    .get(hostId);
}

/** Delivers what the link's machine holds for this machine's orchestrators. */
export async function pullHeldReplies(link: HostLink): Promise<number> {
  const hostId = link.hostId;
  const relays = rosterEntries(hostId).some((e) => e.capable);
  if (busy.has(hostId) || (!relays && !hasHeldMirrors(hostId))) return 0;
  const now = Date.now();
  if (now - (lastAsked.get(hostId) ?? 0) < PULL_EVERY_MS) return 0;
  lastAsked.set(hostId, now);
  busy.add(hostId);
  try {
    let messages: Pulled[];
    try {
      const res = await client.replies(link, relays);
      messages = (Array.isArray(res.messages) ? res.messages : []).filter(
        (m): m is Pulled =>
          !!m &&
          Number.isSafeInteger(m.id) &&
          typeof m.fromId === "string" &&
          typeof m.body === "string"
      );
    } catch (err) {
      // A machine that predates replies: leave it alone for a while.
      if ((err as { status?: number }).status === 404)
        lastAsked.set(hostId, now + MISSING_FOR_MS);
      return 0;
    }
    const handled: number[] = [];
    const refused: { id: number; why: string }[] = [];
    let delivered = 0;
    for (const m of messages) {
      if (typeof m.to === "string") {
        const placed = await place(link, m).catch(() => ({ later: true }));
        if ("done" in placed) {
          handled.push(m.id);
          delivered++;
        } else if ("refused" in placed)
          refused.push({ id: m.id, why: placed.refused });
        continue;
      }
      const mirror = heldMirror(hostId, m.fromId);
      if (!mirror) {
        handled.push(m.id); // nothing here to deliver it from
        continue;
      }
      try {
        await sendMessage({
          fromId: mirror.id,
          to: mirror.started_by!,
          body: m.body.slice(0, MAX_BODY),
          relayKey: `${hostId}:${m.id}`,
        });
        handled.push(m.id);
        delivered++;
      } catch {
        // Gone, or rate limited: offered again at the next pull.
      }
    }
    const contacts = relays ? contactsFor(hostId) : undefined;
    const what = JSON.stringify(contacts);
    const last = contactsSent.get(hostId);
    const fresh =
      !!contacts && (last?.what !== what || now - last.at >= CONTACTS_EVERY_MS);
    if (handled.length || refused.length || fresh)
      await client
        .ackReplies(link, handled, {
          ...(refused.length && { refused }),
          ...(fresh && { contacts }),
        })
        .then(() => {
          if (fresh) contactsSent.set(hostId, { at: now, what });
        })
        .catch(() => undefined);
    return delivered;
  } finally {
    busy.delete(hostId);
  }
}
