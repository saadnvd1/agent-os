import { NextRequest, NextResponse } from "next/server";
import { removeAccount, updateAccount } from "@/lib/accounts/store";
import { accountsOverview } from "@/lib/accounts/view";
import { requireLocalTrust } from "@/lib/security/route-guard";
import { forgetPlanLimits } from "@/lib/usage/windows";

type RouteParams = { params: Promise<{ id: string }> };

async function change(
  request: NextRequest,
  { params }: RouteParams,
  apply: (id: string) => Promise<boolean>
) {
  const refused = requireLocalTrust(request);
  if (refused) return refused;
  const { id } = await params;
  try {
    if (!(await apply(id)))
      return NextResponse.json({ error: "No such account" }, { status: 404 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
  forgetPlanLimits(id);
  return NextResponse.json(accountsOverview());
}

// PATCH /api/accounts/:id { name?, project?, desc?, enabled?, spill? }
export async function PATCH(request: NextRequest, context: RouteParams) {
  return change(
    request,
    context,
    async (id) => !!updateAccount(id, await request.json())
  );
}

export async function DELETE(request: NextRequest, context: RouteParams) {
  return change(request, context, async (id) => removeAccount(id));
}
