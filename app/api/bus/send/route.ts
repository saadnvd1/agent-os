import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { sendMessage } from "@/lib/bus";
import { parseTimeout } from "@/lib/bus/waits/register";
import {
  SESSION_KEY_HEADER,
  sessionKeyState,
} from "@/lib/security/session-key";

const input = z.object({
  from: z.string().nullish(),
  to: z.coerce.string().default(""),
  body: z.coerce.string().default(""),
  await: z.boolean().optional(),
  timeout: z.union([z.string(), z.number()]).nullish(),
  replyTo: z.union([z.string(), z.number()]).nullish(),
});

// from: the sending session's id, or null when the user sends from the UI.
// The message is stored either way; delivery says whether it reached the
// recipient ("delivered", "queued" behind a busy turn, or "failed" + why).
export async function POST(request: NextRequest) {
  try {
    const {
      from = null,
      to,
      body,
      await: waits = false,
      timeout,
      replyTo,
    } = input.parse(await request.json());
    const key = from
      ? sessionKeyState(from, request.headers.get(SESSION_KEY_HEADER))
      : "ok";
    if (key === "wrong")
      return NextResponse.json(
        { error: "That isn't the sending session's key" },
        { status: 403 }
      );
    const sent = await sendMessage({
      fromId: from,
      to,
      body,
      replyTo: replyTo == null ? undefined : Number(replyTo),
      awaitMs: waits
        ? parseTimeout(timeout == null ? timeout : String(timeout))
        : undefined,
      unproven: key === "missing",
    });
    return NextResponse.json(sent, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
