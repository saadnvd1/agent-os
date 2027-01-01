import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { callingDevice } from "@/lib/security/device-me";
import { ackReplies, pendingReplies, refusedReply } from "@/lib/bus/held-reply";
import { offeredContacts, replaceOffered } from "@/lib/bus/relay/contacts";
import { fail } from "@/lib/bus/relay/outbox";
import { cleanRemoteText } from "@/lib/hosts/remote-api";

const paired = () =>
  NextResponse.json({ error: "Needs a paired device" }, { status: 403 });

const ids = z.array(z.number().int()).max(200);
const posted = z.object({
  ids: ids.default([]),
  refused: z
    .array(z.object({ id: z.number().int(), why: z.string().max(500) }))
    .max(200)
    .optional(),
  contacts: offeredContacts.optional(),
});

// GET /api/tasks/held-replies[?scope=all] - what sessions here have said to
// agents on the calling device, for it to deliver there. Only that device's.
export async function GET(request: NextRequest) {
  const device = callingDevice(request);
  if (!device) return paired();
  const all = request.nextUrl.searchParams.get("scope") === "all";
  return NextResponse.json({ messages: pendingReplies(device, all) });
}

// POST { ids, refused?, contacts? } - ids are delivered and refused ones
// weren't, so neither is offered again; contacts are who there each session
// here may now message.
export async function POST(request: NextRequest) {
  const device = callingDevice(request);
  if (!device) return paired();
  const body = posted.safeParse(await request.json().catch(() => null));
  if (!body.success)
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  ackReplies(device, body.data.ids);
  for (const r of body.data.refused ?? []) {
    const message = refusedReply(device, r.id);
    if (message) await fail(message, cleanRemoteText(r.why).slice(0, 300));
  }
  if (body.data.contacts) replaceOffered(device, body.data.contacts);
  return NextResponse.json({ success: true });
}
