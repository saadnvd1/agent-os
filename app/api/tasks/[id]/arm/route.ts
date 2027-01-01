import { refuse } from "@/lib/tasks/contract/authorize";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db, type Session } from "@/lib/db";
import { askToAct } from "@/lib/before-acting/askProject";
import { armTask, setArmed } from "@/lib/orchestrator/armed";

const armBody = z.object({ armed: z.boolean() });

// { armed: true } merges the task's PR by itself once every gate passes;
// false takes that back.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const id = (await params).id;
  const refused = refuse(request, id, "open");
  if (refused) return refused;
  const parsed = armBody.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json(
      { error: "armed must be true or false" },
      { status: 400 }
    );
  const { armed } = parsed.data;
  const task = db
    .prepare(
      `SELECT * FROM session_rows WHERE id = ? AND task_status IS NOT NULL`
    )
    .get((await params).id) as Session | undefined;
  if (!task)
    return NextResponse.json({ error: "No such task" }, { status: 404 });
  try {
    if (armed) armTask(task);
    else setArmed(task.id, false);
    // Armed either way; the app says when it will wait.
    const held = armed
      ? await askToAct({
          projectId: task.project_id,
          what: "arming",
          fresh: true,
        })
      : null;
    return NextResponse.json({
      success: true,
      armed,
      held: held && { name: held.name, reason: held.reason },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 409 });
  }
}
