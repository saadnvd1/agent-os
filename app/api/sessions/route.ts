import { NextRequest, NextResponse } from "next/server";
import { getDb, queries, type Session } from "@/lib/db";
import { listGroups } from "@/lib/session-groups";
import { isValidAgentType } from "@/lib/providers";
import { clientSend } from "@/lib/chat/client-send";
import { CHAT_ACCESS } from "@/lib/chat/events";
import { launchSession } from "@/lib/sessions/launch";
import { matchCarried } from "@/lib/accounts/carried";
import { isAgentRole } from "@/lib/models/agent-roles";
import { ModelUnavailableError } from "@/lib/models/agent-binding";
import { namesLine, waitBadges } from "@/lib/bus/waits/store";
import { claimsSnapshot } from "@/lib/claims";
import { isProjectRef } from "@/lib/tasks/project-ref";
import { worktreeRemoved } from "@/lib/chat/worker/cwd";
import { omitNulls } from "@/lib/sessions/omit-null";
import { callingDevice } from "@/lib/security/device-me";
import { relayFacts } from "@/lib/bus/relay/facts";

// The sidebar's Done shelf lists this many finished tasks; ?done=all lists
// every one.
const DONE_LISTED = 100;

// GET /api/sessions - List the sidebar's sessions and the user's groups
export async function GET(request?: NextRequest) {
  try {
    const db = getDb();
    // Merged tasks are listed (the sidebar files them under Done). Dropped
    // tasks live in the Tasks panel, a moved one on the machine it moved to,
    // and archived sessions in the Archived view: none is in the sidebar.
    const badges = waitBadges();
    const claims = claimsSnapshot();
    const all = request?.nextUrl.searchParams.get("done") === "all";
    const rows = (
      all
        ? queries.getSidebarSessions(db).all()
        : queries.getSidebarSessionsCapped(db, DONE_LISTED).all()
    ) as Session[];
    const sessions = rows.map((s) => {
      const b = badges.get(s.id);
      const overlap = claims.bySession.get(s.id);
      const gone = worktreeRemoved(s);
      const row = {
        ...s,
        ...(overlap && { overlap }),
        ...(gone && { worktree_removed: true }),
      };
      return omitNulls(
        b
          ? {
              ...row,
              waiting_on: b.on.length
                ? namesLine(b.on.map((w) => w.name))
                : null,
              waited_by: b.by.length
                ? namesLine(b.by.map((w) => w.name))
                : null,
            }
          : row
      );
    });
    return NextResponse.json({
      sessions,
      // For a linking machine: which project each one is in, so it can tell
      // which of its workspaces a session belongs to (lib/bus/relay).
      ...(request?.headers && callingDevice(request) && (await relayFacts())),
      sessionGroups: listGroups(),
      claims: claims.claims,
      claimOverlaps: claims.overlaps,
    });
  } catch (error) {
    console.error("Error fetching sessions:", error);
    return NextResponse.json(
      { error: "Failed to fetch sessions" },
      { status: 500 }
    );
  }
}

function projectRefOf(v: unknown) {
  if (v === undefined || v === null) return null;
  if (!isProjectRef(v)) throw new Error("Bad project");
  return v;
}

// POST /api/sessions - Create a session: a draft's first send, a terminal,
// a fork or an imported conversation. id is the client's key for a retry;
// project (a ref) is how another machine's AgentOS names a project.
export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const firstMessage = (b: Record<string, unknown>) => {
    const { text, images, files } = clientSend({
      text: b.prompt,
      images: b.images,
      files: b.files,
    });
    return { prompt: text, images, files };
  };
  try {
    // Before anything is cloned or made: refused with no account for it.
    const homeAccount = matchCarried(body.homeAccount);
    const { session, initialPrompt, repeat } = await launchSession({
      homeAccount,
      id: str(body.id),
      projectId: str(body.projectId),
      workspaceId: str(body.workspaceId),
      project: projectRefOf(body.project),
      workingDirectory: str(body.workingDirectory),
      agentType:
        typeof body.agentType === "string" && isValidAgentType(body.agentType)
          ? body.agentType
          : "claude",
      model: str(body.model),
      autoApprove: body.autoApprove === true,
      access: CHAT_ACCESS.find((a) => a === body.access),
      hostId: str(body.hostId),
      useWorktree: body.useWorktree === true,
      baseBranch: str(body.baseBranch),
      ...firstMessage(body),
      name: str(body.name),
      view: body.view === "terminal" ? "terminal" : undefined,
      parentSessionId: str(body.parentSessionId),
      systemPrompt: str(body.systemPrompt),
      agentRole: isAgentRole(body.agentRole) ? body.agentRole : null,
      crewId: str(body.crewId),
      useFallback: body.onUnavailable === "fallback",
    });
    const db = getDb();
    const claudeSessionId = repeat ? null : str(body.claudeSessionId);
    // An imported conversation resumes the agent's own session.
    if (claudeSessionId)
      db.prepare("UPDATE sessions SET claude_session_id = ? WHERE id = ?").run(
        claudeSessionId,
        session.id
      );
    // A fork starts with its parent's messages.
    if (session.parent_session_id && !repeat) {
      const parentMessages = queries
        .getSessionMessages(db)
        .all(session.parent_session_id) as Array<{
        role: string;
        content: string;
        duration_ms: number | null;
      }>;
      for (const msg of parentMessages)
        queries
          .createMessage(db)
          .run(session.id, msg.role, msg.content, msg.duration_ms);
    }
    return NextResponse.json(
      {
        session: queries.getSession(db).get(session.id) as Session,
        ...(initialPrompt ? { initialPrompt } : {}),
        ...(repeat ? { repeat } : {}),
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof ModelUnavailableError)
      return NextResponse.json(
        {
          code: error.code,
          role: error.role,
          ref: error.ref,
          fallback: error.fallback ?? null,
          error: error.message,
        },
        { status: 409 }
      );
    const message = error instanceof Error ? error.message : String(error);
    console.error("Error creating session:", message);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
