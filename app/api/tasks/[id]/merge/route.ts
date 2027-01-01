import { refuse } from "@/lib/tasks/contract/authorize";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { signOffTask } from "@/lib/tasks";
import { getTaskSession } from "@/lib/tasks/session";
import { heldResponse } from "@/lib/before-acting/response";
import { wentAhead } from "@/lib/before-acting/holds";
import { callingDevice } from "@/lib/security/device-me";
import { isBranchName } from "@/lib/git";

const mergeBody = z.object({
  head: z
    .string("Bad head commit")
    .regex(/^[0-9a-f]{40}$/, "Bad head commit")
    .optional(),
  base: z
    .string("Bad base branch")
    .refine(isBranchName, "Bad base branch")
    .optional(),
  goAhead: z.boolean("goAhead must be true or false").optional(),
});

// goAhead: a person saw the project's "no" (lib/before-acting) and merges.
// head: merge only if the PR is still at this commit; the answer names the
// commit it was pinned to, so another machine forwarding a merge can check.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const id = (await params).id;
  const refused = refuse(request, id, "open");
  if (refused) return refused;
  const parsed = mergeBody.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0].message },
      { status: 400 }
    );
  const { head, base, goAhead } = parsed.data;
  try {
    if (goAhead) {
      const task = getTaskSession(id);
      wentAhead(task.project_id, `a merge of ${task.name}`);
    }
    const method = await signOffTask(id, {
      head,
      base,
      goAhead,
      device: callingDevice(request),
    });
    return NextResponse.json({ success: true, head: head ?? null, method });
  } catch (error) {
    const held = heldResponse(error);
    if (held) return held;
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 409 });
  }
}
