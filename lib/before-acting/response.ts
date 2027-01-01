import { NextResponse } from "next/server";
import { ProjectHeld } from "./askProject";

// A held action's 409: `error` is safe for an agent to read, `held` is what
// the app shows before offering to go ahead. Null for any other error.
export function heldResponse(error: unknown): NextResponse | null {
  if (!(error instanceof ProjectHeld)) return null;
  const { name, reason } = error.held;
  return NextResponse.json(
    { error: error.message, held: { name, reason } },
    { status: 409 }
  );
}
