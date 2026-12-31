import { NextRequest, NextResponse } from "next/server";
import { USAGE_RANGES, type UsageRange } from "@/lib/usage/aggregate";
import { checkRunReport, modelUsage, usageReport } from "@/lib/usage/report";
import { accountWindows } from "@/lib/usage/windows";

// GET /api/usage?range=today|7d|30d - chat spend by day, session and
// workspace, what the orchestrator's reviews cost by PR, each account's
// rolling windows (`windows` is main's), and spend by model and role in the 5-hour window and the
// last 24 hours
export async function GET(request: NextRequest) {
  const asked = request.nextUrl.searchParams.get("range") as UsageRange | null;
  const range = asked && USAGE_RANGES.includes(asked) ? asked : "7d";
  const accounts = await accountWindows();
  // Main is always the first.
  const windows = accounts[0];
  return NextResponse.json({
    report: usageReport(range),
    reviews: checkRunReport(range),
    windows,
    accounts,
    models: modelUsage(windows.fiveHour?.resetsIn),
  });
}
