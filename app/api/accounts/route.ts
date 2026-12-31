import { NextRequest, NextResponse } from "next/server";
import { createAccount } from "@/lib/accounts/store";
import { z } from "zod";
import { setSpillEnabled } from "@/lib/accounts/spill";
import { accountsOverview } from "@/lib/accounts/view";
import { requireLocalTrust } from "@/lib/security/route-guard";

const settingsSchema = z.strictObject({ spill: z.boolean() });

// GET /api/accounts - the Claude accounts, with where each token is kept,
// whether sessions move between them, and which filled up lately.
export async function GET() {
  return NextResponse.json(accountsOverview());
}

// PATCH /api/accounts { spill } - moving between accounts, on or off.
export async function PATCH(request: NextRequest) {
  const refused = requireLocalTrust(request);
  if (refused) return refused;
  try {
    setSpillEnabled(settingsSchema.parse(await request.json()).spill);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
  return NextResponse.json(accountsOverview());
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
  return NextResponse.json(accountsOverview(), { status: 201 });
}
