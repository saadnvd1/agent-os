import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { heldResponse } from "@/lib/before-acting/response";
import { findSchedule, runNow } from "@/lib/schedules";

const runBody = z.object({ goAhead: z.boolean().optional() });

// Run now. The id may also be the schedule's name (for `aos schedule run`).
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const schedule = findSchedule((await params).id);
    const parsed = runBody.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success)
      return NextResponse.json(
        { error: "goAhead must be true or false" },
        { status: 400 }
      );
    const run = await runNow(schedule.id, undefined, parsed.data.goAhead);
    return NextResponse.json({
      run,
      schedule: { id: schedule.id, name: schedule.name },
    });
  } catch (error) {
    const held = heldResponse(error);
    if (held) return held;
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
