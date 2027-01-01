import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { heldResponse } from "@/lib/before-acting/response";
import { moveQueued, removeQueued, startQueuedNow } from "@/lib/tasks/queue";

type RouteParams = { params: Promise<{ id: string }> };

const fail = (error: unknown) =>
  NextResponse.json(
    { error: error instanceof Error ? error.message : String(error) },
    { status: 409 }
  );

const queueBody = z.object({
  action: z.enum(["start", "up", "down"]),
  goAhead: z.boolean().optional(),
});

// action "start": start it now, past the limit and its wait; "up"/"down":
// swap it with its neighbour in line.
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const parsed = queueBody.safeParse(await request.json());
    if (!parsed.success)
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    const { action, goAhead } = parsed.data;
    if (action === "start")
      return NextResponse.json({
        outcome: await startQueuedNow(id, goAhead),
      });
    moveQueued(id, action === "up" ? -1 : 1);
    return NextResponse.json({ success: true });
  } catch (error) {
    return heldResponse(error) ?? fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    removeQueued((await params).id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return fail(error);
  }
}
