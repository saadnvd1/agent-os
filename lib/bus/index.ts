/**
 * The agent bus: sessions find each other, message each other and are woken
 * when something arrives. Messages live in SQLite; delivery types a line into
 * the recipient's tmux pane, which works for any agent CLI.
 */

import { db, type Session } from "../db";
import { statusDetector } from "../status-detector";
import { chatState, sendChatConfirmed } from "../chat/runner";
import { chatActivityLine } from "../chat/activity";
import { getWorkspace } from "../workspaces";
import type { ChatOrigin, PeerMessage } from "../chat/events";
import { sessionRowInfo } from "../session-meta";
import { deliverToPane, type Delivery } from "./delivery";
import { wasNames } from "./resolve";
import {
  candidates,
  liveSessions,
  sessionById,
  tryResolveTarget,
} from "./targets";
import { tmuxPane } from "./tmux-pane";
import { pauseHoldOf, pausedNote } from "../tasks/pause-hold";
import { isHeldRemote, relayToHeldTask } from "../tasks/contract/held-calls";
import {
  findQueuedTarget,
  heldQueuedNote,
  type QueuedTarget,
} from "../tasks/queue-held";
import { heldOrchestrator, heldTarget } from "./held-reply";
import { findRemote, remotePeers, type RemoteMatch } from "./relay/resolve";
import { pump, store as storeOutbound } from "./relay/outbox";
import {
  cantWaitOn,
  claimClose,
  openWaitsOnMessage,
  excerpt,
  openWait,
  replyWaitsFor,
  waitBadges,
} from "./waits/store";
import { HUMAN, overRateLimit, wakeLine, type BusMessageView } from "./format";
import { groupNames } from "../session-groups/store";
import { sessionWorkspace } from "../schedules/store";

export * from "./format";
export {
  resolveHeldOrchestrator,
  resolveSession,
  resolveTarget,
} from "./targets";
export type { Delivery } from "./delivery";

export interface Peer {
  id: string;
  name: string;
  // Names it had before renames, newest first.
  was: string[];
  projectName: string | null;
  tmuxName: string;
  hostId: string;
  running: boolean;
  doing: string | null;
  // The workspace it is the orchestrator of, else null.
  orchestratorOf: string | null;
  // The asking session's own workspace orchestrator.
  yours?: boolean;
  // Names of the sessions it waits on, and of those waiting on it.
  waitingOn: string[];
  waitedBy: string[];
  // The user's group it sits in, when it is in one.
  group?: string;
  // The agent role it was started in (lib/models/agent-roles), and its model.
  agentRole?: string;
  model?: string;
}

// A chat has no pane: its worker is the state, and it can always take a
// message (queued as its next prompt), so it is never "not running".
async function peerState(
  s: Session
): Promise<{ running: boolean; subtitle: string | null }> {
  if (s.view === "chat") {
    const busy = chatState(s.id) === "running";
    return {
      running: true,
      subtitle: chatActivityLine(s.id) ?? (busy ? "working" : "idle"),
    };
  }
  const status = statusDetector.sessionExists(s.tmux_name)
    ? await statusDetector.getStatus(s.tmux_name)
    : "dead";
  const info = sessionRowInfo(status, statusDetector.titleFor(s.tmux_name));
  return { running: info.running, subtitle: info.subtitle };
}

const orchestratorOf = (s: Session) =>
  s.role === "orchestrator" && s.workspace_id
    ? (getWorkspace(s.workspace_id)?.name ?? "a workspace")
    : null;

// `callerId`: the asking session. A task its orchestrator moved here also
// sees that orchestrator, which it can message though it runs elsewhere.
export async function listPeers(callerId?: string): Promise<Peer[]> {
  await statusDetector.refreshCache();
  const sessions = liveSessions();
  const named = candidates(sessions);
  const caller = sessionById(callerId);
  const callerWorkspace = caller ? sessionWorkspace(caller) : null;
  const orchestrator = heldOrchestrator(caller);
  const badges = waitBadges();
  const groups = groupNames();
  const listed = await Promise.all(
    sessions.map(async (s, i) => {
      const info = await peerState(s);
      return {
        id: s.id,
        name: s.name,
        was: wasNames(named[i]),
        projectName: named[i].projectName,
        tmuxName: s.tmux_name,
        hostId: s.host_id,
        running: info.running,
        doing: info.subtitle,
        orchestratorOf: orchestratorOf(s),
        waitingOn: badges.get(s.id)?.on.map((w) => w.name) ?? [],
        waitedBy: badges.get(s.id)?.by.map((w) => w.name) ?? [],
        ...(s.agent_role && { agentRole: s.agent_role }),
        ...(s.agent_role && s.model && { model: s.model }),
        ...(s.session_group_id &&
          groups.has(s.session_group_id) && {
            group: groups.get(s.session_group_id),
          }),
        ...(callerWorkspace &&
          s.role === "orchestrator" &&
          s.workspace_id === callerWorkspace && { yours: true }),
      };
    })
  );
  // Reachable on another machine and not already a row here.
  const here = new Set(listed.map((p) => p.id));
  const away = (caller ? remotePeers(caller) : [])
    .filter((p) => !here.has(p.id) && p.id !== orchestrator?.id)
    .map((p) => ({
      id: p.id,
      name: p.name,
      was: [],
      projectName: p.machine,
      tmuxName: "",
      hostId: "remote",
      running: true,
      doing: `on ${p.machine}`,
      orchestratorOf: null,
      waitingOn: [],
      waitedBy: [],
    }));
  listed.push(...away);
  if (!orchestrator) return listed;
  return [
    ...listed,
    {
      id: orchestrator.id,
      name: orchestrator.name,
      was: [],
      projectName: null,
      tmuxName: "",
      hostId: "remote",
      running: true,
      doing: `your orchestrator, on ${orchestrator.heldFrom}`,
      orchestratorOf: null,
      waitingOn: [],
      waitedBy: [],
      yours: true,
    },
  ];
}

type Row = {
  reply_to: number | null;
  id: number;
  from_id: string | null;
  from_name: string;
  to_id: string;
  to_name: string;
  body: string;
  created_at: string;
  read_at: string | null;
};

const toView = (r: Row): BusMessageView => ({
  id: r.id,
  fromId: r.from_id,
  fromName: r.from_name,
  toId: r.to_id,
  toName: r.to_name,
  body: r.body,
  createdAt: r.created_at,
  readAt: r.read_at,
  replyTo: r.reply_to,
});

// Messages are kept by id; names shown are the sessions' names now, the
// stored ones only for a session that's gone.
const SELECT = `SELECT m.id, m.from_id, m.to_id, m.body, m.created_at, m.read_at, m.reply_to,
    CASE WHEN m.from_id IS NULL THEN m.from_name
         ELSE COALESCE(f.name, m.from_name) END AS from_name,
    COALESCE(t.name, m.to_name) AS to_name
  FROM bus_messages m
  LEFT JOIN sessions f ON f.id = m.from_id
  LEFT JOIN sessions t ON t.id = m.to_id`;

function pairTimestamps(a: string | null, b: string): number[] {
  const rows = db
    .prepare(
      `SELECT created_at FROM bus_messages
       WHERE (from_id IS ? AND to_id = ?) OR (from_id = ? AND to_id IS ?)
       ORDER BY id DESC LIMIT 100`
    )
    .all(a, b, b, a) as { created_at: string }[];
  return rows.map((r) =>
    new Date(`${r.created_at.replace(" ", "T")}Z`).getTime()
  );
}

// Hands the message to the recipient: a chat session's worker, or typed
// into a terminal's pane and checked that it went in.
export async function deliver(
  to: Session,
  line: string,
  from: {
    name: string;
    peer?: PeerMessage;
    origin?: ChatOrigin;
    // The stored message's id, which a relayed one is keyed by.
    messageId?: number;
    // A chat item's id, so a repeat of it is dropped.
    chatId?: string;
  }
): Promise<Delivery> {
  // A task this machine's orchestrator moved to a linked machine: that
  // machine's AgentOS delivers it, labelled as the orchestrator's (held.ts).
  if (isHeldRemote(to))
    return relayToHeldTask(to, line, from.name, from.messageId);
  // A linked machine's own session: an agent's message would reach it as
  // the user's (see runner.ts), so none is relayed yet.
  if (to.peer_mirror && !to.task_prompt)
    return {
      state: "failed",
      why: "it runs on a linked machine: message it from there",
    };
  // Chat sessions get the message as their next prompt, tagged with who
  // sent it so chat shows it as theirs.
  if (to.view === "chat") {
    try {
      const state = await sendChatConfirmed(to.id, {
        ...(from.chatId && { id: from.chatId }),
        text: line,
        from: from.name,
        peer: from.peer,
        origin: from.origin,
        // Nobody is at the composer to choose: a stale chat is compacted
        // first (lib/chat/stale).
        compact: "auto",
      });
      return { state };
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return { state: "failed", why };
    }
  }
  // A paused terminal has no agent: the message waits for the resume prompt.
  const paused = pauseHoldOf(to.id);
  if (paused) {
    if (from.messageId)
      db.prepare(`UPDATE bus_messages SET held_pause_id = ? WHERE id = ?`).run(
        paused.pauseId,
        from.messageId
      );
    return { state: "queued" };
  }
  if (!statusDetector.sessionExists(to.tmux_name))
    return { state: "failed", why: "its terminal isn't running" };
  try {
    return await deliverToPane(tmuxPane(to.host_id, to.tmux_name), line);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { state: "failed", why: `tmux: ${why.split("\n")[0]}` };
  }
}

export async function sendMessage(opts: {
  fromId: string | null;
  to: string;
  body: string;
  // Who it's from when no session sent it (a schedule); the user otherwise.
  fromLabel?: string;
  // How chat shows it when no session sent it (fromLabel is what the
  // agent reads). The user's own message, sent from the UI, has none.
  origin?: ChatOrigin;
  // What the recipient's agent reads, whole, in place of the wake line.
  // It's never left unread for `aos inbox` to show in another form; a
  // failed one is the sender's to retry.
  line?: string;
  // A message pulled from a linked machine, by its key there: one already
  // stored is not stored or delivered again.
  relayKey?: string;
  // Answers this message (one the recipient sent the sender). Without it a
  // message answers the recipient's oldest open wait on the sender.
  replyTo?: number;
  // The sender waits for the recipient's reply; ms until it gives up.
  awaitMs?: number;
  // The caller couldn't show it is `fromId` (lib/security/session-key): it
  // stays on this machine.
  unproven?: boolean;
}): Promise<{
  message: BusMessageView;
  delivery: Delivery;
  note?: string;
  // The wait recorded for --await, or why none was.
  wait?: { id: number; deadline: number } | { notWaiting: string };
  // The task it was held for, when that task is still in the start queue.
  heldForQueued?: boolean;
}> {
  const body = opts.body.trim();
  if (!body) throw new Error("Message is empty");
  const from = sessionById(opts.fromId);
  if (opts.fromId && !from) throw new Error("Unknown sender session");
  if (from?.finished_at)
    throw new Error(`${from.name} is done and can't send messages`);
  // A held task's message to its orchestrator is kept for the holder to pull.
  const held = heldTarget(from, opts.to);
  if (from && held) return storeForHolder(from, held, body);
  const target = tryResolveTarget(opts.to, opts.fromId);
  // Someone on another machine: a name that's only there, or a linked
  // machine's own session listed here.
  const mirrored =
    target.ok && !!target.session.peer_mirror && !target.session.task_prompt;
  const remote =
    from && (mirrored || !target.ok || opts.to.includes("/"))
      ? findRemote(from, mirrored ? target.session.id : opts.to, opts.to)
      : null;
  if (from && remote && (mirrored || !target.ok))
    return sendToRemote(from, remote, body, opts);
  if (from && mirrored)
    throw new Error(
      `${target.session.name} runs on a linked machine, and that machine hasn't listed it yet; try again shortly`
    );
  if (!target.ok) {
    // A task still in the start queue has no session yet: hold it.
    const queued = target.none ? findQueuedTarget(opts.to) : null;
    if (!queued) throw new Error(target.error);
    return storeForQueued(from, opts.fromLabel, queued, body, opts.relayKey);
  }
  const to = target.session;
  // A local name wins; the other machine's namesake is said, not picked.
  const namesake = from && !opts.to.includes("/") && findRemote(from, opts.to);
  const note =
    [
      target.note,
      namesake && namesake.ok && namesake.target.id !== to.id
        ? `there's also a "${namesake.target.name}" on ${namesake.target.machine}: ${namesake.target.machine}/${namesake.target.name}`
        : undefined,
    ]
      .filter(Boolean)
      .join("; ") || undefined;
  if (from && from.id === to.id)
    throw new Error("A session can't message itself");
  if (from && overRateLimit(pairTimestamps(from.id, to.id))) {
    throw new Error(
      `Too many messages between ${from.name} and ${to.name}; wait a few minutes`
    );
  }
  if (opts.relayKey) {
    const seen = db
      .prepare(`SELECT id FROM bus_messages WHERE relay_key = ?`)
      .get(opts.relayKey) as { id: number } | undefined;
    if (seen)
      return {
        message: toView(
          db.prepare(`${SELECT} WHERE m.id = ?`).get(seen.id) as Row
        ),
        delivery: { state: "delivered" },
      };
  }

  const reply = from ? replyTarget(from, to, opts.replyTo) : null;
  if (opts.awaitMs && !from) throw new Error("Only a session can wait");

  const fromName = from?.name ?? opts.fromLabel ?? HUMAN;
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO bus_messages (from_id, from_name, to_id, to_name, body, relay_key, reply_to) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      from?.id ?? null,
      fromName,
      to.id,
      to.name,
      body,
      opts.relayKey ?? null,
      reply?.id ?? null
    );
  const id = Number(lastInsertRowid);
  // The reply is stored: whatever it answers is settled, whether or not
  // the wake line gets through.
  if (from) settleReplyWaits(to.id, from.id, id);
  if (reply)
    for (const w of openWaitsOnMessage(reply.id))
      claimClose(w.id, "replied", id);

  await statusDetector.refreshCache();
  const delivery = await deliver(
    to,
    opts.line ??
      wakeLine(
        { fromName, fromId: from?.id ?? null, body },
        // The linked machine's inbox never held a long body.
        {
          inline: isHeldRemote(to),
          replyTo: reply
            ? { id: reply.id, excerpt: excerpt(reply.body, 60) }
            : undefined,
        }
      ),
    {
      name: fromName,
      messageId: id,
      peer: from ? { sessionId: from.id, body } : undefined,
      origin: from
        ? { kind: "peer", label: from.name, sessionId: from.id }
        : opts.origin,
    }
  );
  // A message held for a paused terminal isn't delivered until it resumes.
  const hold = pauseHoldOf(to.id);
  const parked = !!hold && to.view !== "chat";
  if (delivery.state !== "failed" && !parked) {
    db.prepare(
      `UPDATE bus_messages SET delivered_at = datetime('now') WHERE id = ?`
    ).run(id);
  }
  if (opts.line)
    db.prepare(
      `UPDATE bus_messages SET read_at = datetime('now') WHERE id = ?`
    ).run(id);
  const message = toView(db.prepare(`${SELECT} WHERE m.id = ?`).get(id) as Row);
  const heldNote = hold ? pausedNote(to.name, hold) : null;
  const wait =
    opts.awaitMs && from
      ? keepWait(from, to, id, body, delivery, opts.awaitMs)
      : undefined;
  return {
    message,
    delivery,
    note: [note, heldNote].filter(Boolean).join("; ") || undefined,
    wait,
  };
}

// The message `replyTo` names, or the oldest request `from` was waited on
// for by `to`: the one this message answers.
function replyTarget(
  from: Session,
  to: Session,
  replyTo?: number
): { id: number; body: string } | null {
  if (replyTo !== undefined) {
    const m = db
      .prepare(
        `SELECT id, body FROM bus_messages WHERE id = ? AND from_id = ? AND to_id = ?`
      )
      .get(replyTo, to.id, from.id) as { id: number; body: string } | undefined;
    if (!m)
      throw new Error(`Message #${replyTo} wasn't sent to you by ${to.name}`);
    return m;
  }
  const wait = replyWaitsFor(to.id, from.id).find((w) => w.message_id);
  if (!wait) return null;
  return (
    (db
      .prepare(`SELECT id, body FROM bus_messages WHERE id = ?`)
      .get(wait.message_id) as { id: number; body: string } | undefined) ?? null
  );
}

// `from` answered `waiter`: every reply wait it had on `from` is settled.
function settleReplyWaits(waiter: string, from: string, replyId: number) {
  for (const w of replyWaitsFor(waiter, from))
    claimClose(w.id, "replied", replyId);
}

function keepWait(
  from: Session,
  to: Session,
  messageId: number,
  body: string,
  delivery: Delivery,
  ms: number
): { id: number; deadline: number } | { notWaiting: string } {
  if (delivery.state === "failed") return { notWaiting: "it wasn't delivered" };
  const why = cantWaitOn(to);
  if (why) return { notWaiting: why };
  const deadline = Date.now() + ms;
  const id = openWait({
    waiterId: from.id,
    targetId: to.id,
    kind: "reply",
    messageId,
    request: excerpt(body),
    deadline,
  });
  return { id, deadline };
}

function storeForHolder(
  from: Session,
  to: { id: string; name: string; heldFrom: string },
  body: string
) {
  if (overRateLimit(pairTimestamps(from.id, to.id)))
    throw new Error(
      `Too many messages between ${from.name} and ${to.name}; wait a few minutes`
    );
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO bus_messages (from_id, from_name, to_id, to_name, body, relay_state)
       VALUES (?, ?, ?, ?, ?, 'pending')`
    )
    .run(from.id, from.name, to.id, to.name, body);
  const message = toView(
    db.prepare(`${SELECT} WHERE m.id = ?`).get(Number(lastInsertRowid)) as Row
  );
  return {
    message,
    delivery: { state: "queued" as const },
    note: `${to.name} runs on ${to.heldFrom}: it gets this when that machine next checks in, within a few seconds`,
  };
}

async function sendToRemote(
  from: Session,
  match: RemoteMatch,
  body: string,
  opts: { awaitMs?: number; unproven?: boolean }
) {
  if (!match.ok) throw new Error(match.error);
  const { target } = match;
  if (opts.unproven)
    throw new Error(
      "Messaging another machine needs this session's key: restart this session first"
    );
  const id = storeOutbound(from, target, body);
  let result =
    target.via === "host"
      ? (await pump(target.counterpart)).get(id)
      : undefined;
  result ??= { state: "queued" };
  const message = toView(db.prepare(`${SELECT} WHERE m.id = ?`).get(id) as Row);
  const note =
    target.via === "device"
      ? `${target.name} runs on ${target.machine}: it gets this when that machine next checks in, within a few seconds`
      : result.state === "later"
        ? `queued: ${target.machine} hasn't taken it (${result.why}); it's retried for a day`
        : undefined;
  return {
    message,
    delivery: (result.state === "failed"
      ? { state: "failed", why: result.why ?? "refused" }
      : {
          state: result.state === "delivered" ? "delivered" : "queued",
        }) as Delivery,
    note,
    wait: opts.awaitMs
      ? {
          notWaiting:
            "it runs on another machine, which can't tell this one when it answers",
        }
      : undefined,
  };
}

// A message for a task that hasn't started: kept with the queued task and
// delivered in its first prompt. A schedule's `line` is only a wake line;
// the body is what's held.
function storeForQueued(
  from: Session | undefined,
  fromLabel: string | undefined,
  to: QueuedTarget,
  body: string,
  relayKey?: string
) {
  if (from && overRateLimit(pairTimestamps(from.id, to.id)))
    throw new Error(
      `Too many messages between ${from.name} and ${to.name}; wait a few minutes`
    );
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO bus_messages (from_id, from_name, to_id, to_name, body, relay_key, held_queued)
       VALUES (?, ?, ?, ?, ?, ?, 1)`
    )
    .run(
      from?.id ?? null,
      from?.name ?? fromLabel ?? HUMAN,
      to.id,
      to.name,
      body,
      relayKey ?? null
    );
  const message = toView(
    db.prepare(`${SELECT} WHERE m.id = ?`).get(Number(lastInsertRowid)) as Row
  );
  return {
    message,
    delivery: { state: "queued" as const },
    note: heldQueuedNote(to.name, to.status),
    heldForQueued: true,
  };
}

// Unread messages for a session, marked read as they're returned.
export function readInbox(sessionId: string): BusMessageView[] {
  const rows = db
    .prepare(`${SELECT} WHERE m.to_id = ? AND m.read_at IS NULL ORDER BY m.id`)
    .all(sessionId) as Row[];
  db.prepare(
    `UPDATE bus_messages SET read_at = datetime('now') WHERE to_id = ? AND read_at IS NULL`
  ).run(sessionId);
  return rows.map(toView);
}

export function listMessages(
  opts: { sessionId?: string; limit?: number } = {}
): BusMessageView[] {
  const limit = Math.min(opts.limit ?? 200, 500);
  const rows = opts.sessionId
    ? (db
        .prepare(
          `${SELECT} WHERE m.from_id = ? OR m.to_id = ? ORDER BY m.id DESC LIMIT ?`
        )
        .all(opts.sessionId, opts.sessionId, limit) as Row[])
    : (db.prepare(`${SELECT} ORDER BY m.id DESC LIMIT ?`).all(limit) as Row[]);
  return rows.reverse().map(toView);
}
