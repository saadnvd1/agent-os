/**
 * Move a task between this machine and a linked one. Every call it makes to
 * the other machine is safe to repeat (keyed by the source session), so a
 * move that can't tell whether it landed stays "moving" and Move again
 * finishes it. The agent resumes at the source only when the target said no.
 */

import os from "os";
import { db, type Session } from "../db";
import { isRemoteHost } from "../hosts";
import { requireHostLink, type HostLink } from "../hosts/remote-api";
import { getTaskSession } from "./session";
import { exportOrResume, resumeTask, type TaskBundle } from "./move";
import { isOrchestrated, moveRefusal } from "./move-guard";
import { holderRefusal } from "./held";
import { isPaused } from "../orchestrator/pause";
import { sessionWorkspace } from "../models/resolve";
import { arrived as arrivedHere, importTask } from "./import";
import * as client from "./contract/client";
import { arrivedThere, settleMovedOut } from "./move-recover";
import {
  finishProgress,
  moveSteps,
  startProgress,
  stepProgress,
} from "./move-progress";
import { setTask } from "../db/session-parts";

const LIVE = new Set(["running", "moving"]);

// Moves this process is running, so a second press can't reset the first's
// progress or report its own refusal as the first one failing.
const g = globalThis as unknown as { __agentosMovesInFlight?: Set<string> };
const inFlight = (g.__agentosMovesInFlight ??= new Set());

/** Why this task can't move to that machine now, as an error; or nothing. */
export function assertMovable(id: string, toHostId: string): Session {
  const session = getTaskSession(id);
  if (!LIVE.has(session.task_status ?? ""))
    throw new Error(`Task is already ${session.task_status}`);
  if (session.pause_state)
    throw new Error(
      session.pause_state === "paused"
        ? "It's paused: resume it first"
        : `It's ${session.pause_state}: let that finish first`
    );
  const fromRemote = isRemoteHost(session.host_id);
  const toRemote = isRemoteHost(toHostId);
  if (fromRemote === toRemote) {
    throw new Error(
      fromRemote
        ? "Move it to this machine first"
        : "It's already on this machine"
    );
  }
  // A person here can't move what another machine's orchestrator holds.
  const held = holderRefusal(session, null);
  if (held) throw new Error(held);
  const refusal = moveRefusal(session);
  if (refusal) throw new Error(refusal);
  // Pause stops the orchestrator's new work, and a move is some.
  const workspace = sessionWorkspace(session);
  if (workspace && isOrchestrated(session) && isPaused(workspace))
    throw new Error("The orchestrator is paused; moves wait for Resume");
  if (inFlight.has(id)) throw new Error("It's already moving");
  return session;
}

export async function moveTask(id: string, toHostId: string): Promise<Session> {
  const session = assertMovable(id, toHostId);
  const toRemote = isRemoteHost(toHostId);
  inFlight.add(id);
  try {
    const moved = toRemote
      ? await moveOut(session, toHostId)
      : await moveIn(session);
    finishProgress(id);
    return moved;
  } catch (err) {
    finishProgress(id, err);
    throw err;
  } finally {
    inFlight.delete(id);
  }
}

const requireChatMoves = (link: HostLink) =>
  client.requireCapability(link, "chat-move", "chat tasks");

const unconfirmed = (where: string, err: unknown) =>
  new Error(
    `Couldn't confirm the move with ${where} (${(err as Error).message}). It's paused as "moving": press Move again to finish it.`
  );

async function moveOut(session: Session, hostId: string): Promise<Session> {
  const link = requireHostLink(hostId);
  const chat = session.view === "chat";
  if (chat) await requireChatMoves(link);
  if (isOrchestrated(session))
    await client.requireCapability(
      link,
      "orchestrated-move",
      "orchestrator tasks"
    );
  startProgress(
    session.id,
    link.hostName,
    moveSteps("out", link.hostName, chat)
  );
  // A retry: if an earlier try arrived, it runs there now.
  if (session.task_status === "moving") {
    const there = await arrivedThere(link, session.id).catch((err) => {
      throw unconfirmed(link.hostName, err);
    });
    if (there) return settleMovedOut(session, hostId, link.hostName, there);
  }
  const bundle = await exportOrResume(session.id, link.hostName);
  stepProgress(session.id, "arrive");
  let there: Session;
  await client.noteAccountSupport(link, bundle.homeAccount);
  try {
    ({ session: there } = await client.importBundle(link, bundle));
  } catch (err) {
    // It may be running there already: resuming here could run it twice.
    if (client.unknownOutcome(err)) throw unconfirmed(link.hostName, err);
    await resumeTask(session.id);
    throw err;
  }
  return settleMovedOut(session, hostId, link.hostName, there);
}

function mirrorRunning(id: string): void {
  setTask(
    db,
    id,
    { task_status: "running", moved_to: null },
    { task_status: "moving" }
  );
}

async function moveIn(mirror: Session): Promise<Session> {
  const link = requireHostLink(mirror.host_id);
  if (mirror.view === "chat") await requireChatMoves(link);
  startProgress(mirror.id, "this machine", moveSteps("in", link.hostName));
  // A retry after it arrived here but that machine didn't hear: tidy up.
  let here = arrivedHere(mirror.id);
  if (!here) {
    // Moving, so nothing reads the mirror as a task to judge, or sign off,
    // while it leaves (a refusal below puts it back).
    setTask(
      db,
      mirror.id,
      { task_status: "moving", moved_to: "this machine" },
      { task_status: "running" }
    );
    // That machine resumes the agent itself if its half fails there.
    stepProgress(mirror.id, "export");
    let bundle: TaskBundle;
    try {
      bundle = await client.exportOut(link, mirror.id, os.hostname());
    } catch (err) {
      mirrorRunning(mirror.id);
      if (client.unknownOutcome(err)) throw unconfirmed(link.hostName, err);
      throw err;
    }
    try {
      here = await importTask(bundle);
    } catch (err) {
      await client.resume(link, mirror.id, { force: true }).catch((e) => {
        throw new Error(
          `${(err as Error).message}; and ${link.hostName} didn't resume it: ${e.message}`
        );
      });
      mirrorRunning(mirror.id);
      throw err;
    }
  }
  stepProgress(mirror.id, "confirm");
  // It runs here now. Until that machine marks its row moved (it stays
  // "moving" there, which nothing can sign off), the mirror stays, so Move
  // here again comes back to this.
  try {
    await client.confirmMoved(link, mirror.id, os.hostname());
  } catch (err) {
    throw new Error(
      `It's running here now, but ${link.hostName} didn't confirm (${(err as Error).message}). Press Move here again to tidy up.`
    );
  }
  // The mirror was only how this machine showed it: the task is the new row.
  db.prepare(`DELETE FROM sessions WHERE id = ? AND host_id = ?`).run(
    mirror.id,
    mirror.host_id
  );
  client.forget(link.hostId);
  return db
    .prepare(`SELECT * FROM session_rows WHERE id = ?`)
    .get(here.id) as Session;
}
