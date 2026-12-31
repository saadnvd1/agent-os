import type { Migration } from "../migration-types";

export default {
  key: "20261231T1100_linked_accounts",
  up: (db) => {
    // The home account of a session another machine sent here, when it isn't
    // the one its workspace would give it (lib/accounts/carried).
    db.exec(`CREATE TABLE IF NOT EXISTS session_home_accounts (
      session_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL
    )`);
    // What a linked machine says about the account of a session mirrored
    // here (lib/accounts/mirrored).
    db.exec(`CREATE TABLE IF NOT EXISTS mirror_accounts (
      session_id TEXT PRIMARY KEY,
      account_name TEXT,
      hold_reason TEXT,
      hold_until INTEGER
    )`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS linked_accounts_from_sessions_del
      AFTER DELETE ON sessions
      BEGIN
        DELETE FROM session_home_accounts WHERE session_id = OLD.id;
        DELETE FROM mirror_accounts WHERE session_id = OLD.id;
      END`);
  },
} satisfies Migration;
