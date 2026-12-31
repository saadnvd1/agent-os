import { db, type Session } from "../db";

export function getSessionRow(id: string): Session | undefined {
  return db.prepare(`SELECT * FROM session_rows WHERE id = ?`).get(id) as
    Session | undefined;
}
