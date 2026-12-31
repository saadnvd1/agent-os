import { NextResponse } from "next/server";
import { accountSummary } from "@/lib/accounts/summary";

// GET /api/accounts/summary - this machine's accounts for a linked machine:
// names and last-seen use, never where a token is kept.
export async function GET() {
  return NextResponse.json(accountSummary());
}
