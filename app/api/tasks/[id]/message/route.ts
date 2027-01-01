import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { statusDetector } from "@/lib/status-detector";
import { deliver } from "@/lib/bus";
import { sendChatConfirmed } from "@/lib/chat/runner";
import { db } from "@/lib/db";
import { cleanRemoteText } from "@/lib/hosts/remote-api";
import { callingDevice } from "@/lib/security/device-me";
import { taskRoute } from "@/lib/tasks/contract/authorize";
import { deviceName, rememberSender } from "@/lib/bus/relay/contacts";
import { receive } from "@/lib/bus/relay/receive";
import { RELAY_LIMIT } from "@/lib/bus/format";
import { RELAY_ID } from "@/lib/bus/relay/types";

const MAX_LINE = 40_000;

// An agent's message (session-relay-1): nothing in it says what kind of
// sender it is to the reader. This machine decides that.
const relayed = z.object({
  id: z.string().regex(RELAY_ID),
  body: z.string().trim().min(1).max(RELAY_LIMIT),
  sender: z.object({
    id: z.string().regex(RELAY_ID),
    name: z.string().max(200),
    kind: z.enum(["session", "orchestrator"]),
  }),
});
// The orchestrator's line to a task it holds here.
const held = z.object({
  id: z.string().max(100).optional(),
  line: z.string().trim().min(1).max(MAX_LINE),
  from: z.string().max(500).optional(),
});

// A terminal can't tell a repeat by its id, so the ids typed are kept.
const typedBefore = (key: string) =>
  !!db.prepare(`SELECT 1 FROM bus_messages WHERE relay_key = ?`).get(key);

// POST /api/tasks/:id/message - {id, body, sender} from an agent on a paired
// machine, or {id?, line, from} from the orchestrator that holds this task.
// Neither arrives as the user's, and a repeat of an id is not delivered twice.
export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const raw = await request.json().catch(() => null);
  if (raw && typeof raw === "object" && "sender" in raw) {
    const message = relayed.safeParse(raw);
    if (!message.success)
      return NextResponse.json({ error: "Bad message" }, { status: 400 });
    return taskRoute(request, ctx, "relay", async (to) => {
      const device = callingDevice(request)!;
      const { id, body, sender } = message.data;
      rememberSender(device, to.id, sender);
      return receive({
        counterpart: device,
        machine: deviceName(device),
        uuid: id,
        sender,
        to,
        body,
      });
    });
  }
  return taskRoute(request, ctx, "holder", async (task) => {
    const parsed = held.safeParse(raw);
    if (!parsed.success) throw new Error("Bad message");
    const { id, line } = parsed.data;
    const from =
      cleanRemoteText(parsed.data.from).slice(0, 100) || "the orchestrator";
    const label = `${from} on ${task.held_from ?? "another machine"}`;
    if (task.view === "chat") {
      const state = await sendChatConfirmed(task.id, {
        id,
        text: line,
        from: label,
        origin: { kind: "peer", label },
        compact: "auto",
      });
      return { state };
    }
    const key = id ? `${task.held_by_device}:${id}` : null;
    if (key && typedBefore(key)) return { state: "queued" };
    // Claimed before typing: a restart mid-way never types it twice.
    if (key)
      db.prepare(
        `INSERT INTO bus_messages (from_id, from_name, to_id, to_name, body, relay_key, read_at)
         VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
      ).run(task.held_for, label, task.id, task.name, line, key);
    await statusDetector.refreshCache();
    const delivery = await deliver(task, line, { name: label });
    if (delivery.state === "failed") {
      // Nothing was typed, so the next try types it.
      if (key)
        db.prepare(`DELETE FROM bus_messages WHERE relay_key = ?`).run(key);
      throw new Error(delivery.why);
    }
    return { state: delivery.state };
  });
}
