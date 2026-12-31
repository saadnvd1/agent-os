/**
 * Why a chat worker couldn't start, left beside its socket for the server
 * that spawned it.
 */

import fs from "fs";
import path from "path";
import { redact } from "../../models/secrets";
import { workerDir } from "./protocol";

const file = (sessionId: string) =>
  path.join(workerDir(), `${sessionId}.start-error`);

export function writeStartError(sessionId: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  try {
    fs.writeFileSync(file(sessionId), redact(message), { mode: 0o600 });
  } catch {
    // The worker's log still has it.
  }
}

export function readStartError(sessionId: string): string | null {
  try {
    return fs.readFileSync(file(sessionId), "utf8") || null;
  } catch {
    return null;
  }
}

export function clearStartError(sessionId: string): void {
  fs.rmSync(file(sessionId), { force: true });
}
