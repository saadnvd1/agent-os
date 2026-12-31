import { NextResponse } from "next/server";
import { linkedAccounts } from "@/lib/accounts/linked";

// GET /api/accounts/linked - each linked machine's accounts, read-only.
export async function GET() {
  return NextResponse.json({ machines: await linkedAccounts() });
}
