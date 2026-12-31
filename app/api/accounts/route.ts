import { NextRequest, NextResponse } from "next/server";
import { createAccount } from "@/lib/accounts/store";
import { accountViews } from "@/lib/accounts/view";
import { requireLocalTrust } from "@/lib/security/route-guard";

// GET /api/accounts - the Claude accounts, with where each token is kept.
export async function GET() {
  return NextResponse.json({ accounts: accountViews() });
}

// POST /api/accounts { name, project, desc } - add one by reference.
export async function POST(request: NextRequest) {
  const refused = requireLocalTrust(request);
  if (refused) return refused;
  try {
    createAccount(await request.json());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
  return NextResponse.json({ accounts: accountViews() }, { status: 201 });
}
