/** What a chat worker adds for fork parents and children. */

import type { Session } from "../db";
import { CHILD_BRIEF, PARENT_BRIEF } from "./brief";
import { getChild } from "./ledger";
import { forksOn } from "./options";
import { scratchOf } from "./scratch";

// The brief a session gets last (after everything it shares with its
// parent, so their prompts match as far as they can).
export function forkBrief(session: Session): string | null {
  if (getChild(session.id)) return CHILD_BRIEF;
  if (!forksOn() || session.role === "orchestrator" || session.view !== "chat")
    return null;
  return PARENT_BRIEF;
}

// A child's environment: its scratch folder and who it is. It runs under
// its parent's permissions and guards, with nothing of its own.
export function childExtras(
  session: Session
): { env: Record<string, string> } | null {
  const child = getChild(session.id);
  if (!child) return null;
  return {
    env: {
      AOS_FORK_CHILD: "1",
      AOS_SCRATCH: scratchOf(session.id),
      AOS_FORK_PARENT: child.parent_session_id,
    },
  };
}
