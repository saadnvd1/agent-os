/**
 * Proof that a request comes from the session it names: an HMAC of the
 * session id under a secret only this server reads. Handed to each agent in
 * its environment, and required before a message leaves this machine. It
 * stops one session naming another; it is no sandbox between processes of
 * the same OS user.
 */

import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import fs from "fs";
import path from "path";
import { dbPath } from "../db/path";

export const SESSION_KEY_HEADER = "x-agentos-session-key";

let secret: string | null = null;

function serverSecret(): string {
  if (secret) return secret;
  const file = path.join(path.dirname(dbPath()), "session-key-secret");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, randomBytes(32).toString("hex"), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return (secret = fs.readFileSync(file, "utf8").trim());
}

export const sessionKey = (sessionId: string): string =>
  createHmac("sha256", serverSecret()).update(sessionId).digest("hex");

export function sessionKeyState(
  sessionId: string,
  given: string | null
): "ok" | "missing" | "wrong" {
  if (!given) return "missing";
  const want = Buffer.from(sessionKey(sessionId));
  const got = Buffer.from(given);
  return want.length === got.length && timingSafeEqual(want, got)
    ? "ok"
    : "wrong";
}
