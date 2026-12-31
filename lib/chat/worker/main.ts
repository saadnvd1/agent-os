/**
 * A chat worker: one conversation, in its own process (hosted in tmux), so
 * restarting AgentOS never cuts off a turn. The server talks to it over a
 * Unix socket and reattaches after a restart.
 *
 *   node --import tsx lib/chat/worker/main.ts <session id>
 */

import fs from "fs";
import net from "net";
import { adoptServerEnv } from "./env";
import {
  GUEST_GATE_CAP,
  lineReader,
  PROTOCOL_VERSION,
  socketPath,
} from "./protocol";
import { idleExit } from "./idle";
import { buildId } from "../../build";
import type { WorkerCommand, WorkerEvent } from "./protocol";
import type { Session } from "../../db";

const sessionId = process.argv[2];
if (!sessionId) {
  console.error("usage: main.ts <session id>");
  process.exit(2);
}

adoptServerEnv(sessionId);

// Imported after the environment is in place: the database opens on import.
async function main(sessionId: string) {
  const { db } = await import("../../db");
  const { ChatHost } = await import("./host");

  const row = db
    .prepare(`SELECT * FROM session_rows WHERE id = ?`)
    .get(sessionId) as Session | undefined;
  if (!row) {
    console.error(`No session ${sessionId}`);
    process.exit(1);
  }
  const routed = await (
    await import("../../models/launch")
  ).routeOrchestrator(row);
  const { resolveChatCwd, carryClaudeTranscript } = await import("./cwd");
  const { session, removedFrom } = resolveChatCwd(routed);
  if (removedFrom && session.agent_type === "claude")
    carryClaudeTranscript(
      removedFrom,
      session.working_directory,
      session.claude_session_id
    );

  const clients = new Set<net.Socket>();
  const emit = (e: WorkerEvent) => {
    const line = `${JSON.stringify(e)}\n`;
    for (const c of clients) c.write(line);
  };

  // A start that can't happen (its account's token, its provider's key) says
  // why, so whoever asked for the session sees more than a dead worker.
  const extras = await (
    await import("./extras")
  )
    .roleExtras(session)
    .catch(async (error: unknown) => {
      const { writeStartError } = await import("./start-error");
      writeStartError(sessionId, error);
      console.error("Chat worker didn't start:", error);
      process.exit(1);
    });

  // Unset while the host is being built, which can already emit.
  let idle: ReturnType<typeof idleExit> | undefined = undefined;
  const host = new ChatHost(
    session,
    (e) => {
      emit(e);
      idle?.onEvent(e);
    },
    extras,
    !!removedFrom
  );
  idle = idleExit(host);
  idle.arm();

  const sock = socketPath(sessionId);
  fs.rmSync(sock, { force: true });
  const server = net.createServer((client) => {
    clients.add(client);
    client.write(
      `${JSON.stringify({
        type: "hello",
        version: PROTOCOL_VERSION,
        build: buildId(),
        state: host.state,
        compacting: host.compactingNow,
        streaming: [...host.streaming.values()],
        caps: [
          "plan",
          "queue",
          "retire",
          "fresh",
          "background",
          "mcp_auth",
          // Only the Claude driver runs the guest gate's hook.
          ...(session.agent_type === "claude" ? [GUEST_GATE_CAP] : []),
        ],
      } satisfies WorkerEvent)}\n`
    );
    client.on(
      "data",
      lineReader((m) => {
        void host.handle(m as WorkerCommand).catch((error) => {
          console.error("Chat command failed:", error);
          emit({
            type: "item",
            item: {
              id: `error-${Date.now()}`,
              kind: "error",
              message: error instanceof Error ? error.message : String(error),
              createdAt: Date.now(),
            },
          });
        });
      })
    );
    client.on("close", () => clients.delete(client));
    client.on("error", () => clients.delete(client));
  });
  server.listen(sock, () => fs.chmodSync(sock, 0o600));

  // A driver's stray failure is logged, not fatal: the conversation and
  // the messages it holds outlive one bad call.
  process.on("unhandledRejection", (error) =>
    console.error("Unhandled in chat worker:", error)
  );

  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(signal, () => host.close());

  // A closing worker takes no new connections, so the next message starts
  // a fresh one rather than reaching this one on its way out.
  host.onClose = () => {
    server.close();
    fs.rmSync(sock, { force: true });
  };
  await host.done;
  host.onClose();
  process.exit(0);
}

void main(sessionId);
