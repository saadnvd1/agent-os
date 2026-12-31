import { NextRequest, NextResponse } from "next/server";
import { accountEnv } from "@/lib/accounts/resolve";
import { getAccount } from "@/lib/accounts/store";
import { requireLocalTrust } from "@/lib/security/route-guard";

// POST /api/accounts/:id/check - whether its token can be read. Only yes or
// why not ever leaves this process.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const refused = requireLocalTrust(request);
  if (refused) return refused;
  const account = getAccount((await params).id);
  if (!account)
    return NextResponse.json({ error: "No such account" }, { status: 404 });
  try {
    await accountEnv(account);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ ok: false, error: message });
  }
}
