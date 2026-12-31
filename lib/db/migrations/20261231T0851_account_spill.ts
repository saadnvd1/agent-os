import type { Migration } from "../migration-types";

type Db = Parameters<Migration["up"]>[0];

const hasColumn = (db: Db, table: string, column: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(
    (c) => c.name === column
  );

export default {
  key: "20261231T0851_account_spill",
  up: (db) => {
    // Whether its sessions may move away from it, and others move to it.
    if (!hasColumn(db, "claude_accounts", "spill"))
      db.exec(
        `ALTER TABLE claude_accounts ADD COLUMN spill INTEGER NOT NULL DEFAULT 1`
      );
    // A turn the account refused for its limit: not used until `until`.
    db.exec(`CREATE TABLE IF NOT EXISTS account_refusals (
      account_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      at INTEGER NOT NULL,
      until INTEGER NOT NULL,
      PRIMARY KEY (account_id, scope)
    )`);
    // A session's state across processes: held for an account, moving to
    // one, or waiting for background work before it moves.
    db.exec(`CREATE TABLE IF NOT EXISTS session_accounts (
      session_id TEXT PRIMARY KEY,
      moving INTEGER NOT NULL DEFAULT 0,
      hold_kind TEXT,
      hold_until INTEGER,
      hold_reason TEXT,
      held_at INTEGER,
      wait_since INTEGER,
      resume_tries INTEGER NOT NULL DEFAULT 0
    )`);
    // One row per account filling up, and who it moved or held.
    db.exec(`CREATE TABLE IF NOT EXISTS account_fills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      resets_at INTEGER
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS account_moves (
      fill_id INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      to_account TEXT,
      at INTEGER NOT NULL,
      PRIMARY KEY (fill_id, session_id)
    )`);
  },
} satisfies Migration;
