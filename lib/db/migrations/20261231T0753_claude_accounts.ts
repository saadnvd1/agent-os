import type { Migration } from "../migration-types";

type Db = Parameters<Migration["up"]>[0];

const hasColumn = (db: Db, table: string, column: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(
    (c) => c.name === column
  );

export default {
  key: "20261231T0753_claude_accounts",
  up: (db) => {
    // `secret` is a reference to where the token lives (JSON), never a token;
    // NULL is the built-in main account, the CLI's own login.
    db.exec(`CREATE TABLE IF NOT EXISTS claude_accounts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      secret TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )`);
    db.prepare(
      `INSERT OR IGNORE INTO claude_accounts (id, name, created_at) VALUES ('main', 'Main', ?)`
    ).run(Date.now());
    for (const table of [
      "workspaces",
      "rate_limit_readings",
      "usage_calls",
      "check_runs",
    ])
      if (!hasColumn(db, table, "account_id"))
        db.exec(
          `ALTER TABLE ${table} ADD COLUMN account_id TEXT NOT NULL DEFAULT 'main'`
        );
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_rate_limit_readings_account ON rate_limit_readings(account_id, window, at)`
    );
    // One row per agent process started: which account it really got.
    db.exec(`CREATE TABLE IF NOT EXISTS agent_starts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      at INTEGER NOT NULL
    )`);
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_agent_starts_session ON agent_starts(session_id, id)`
    );
  },
} satisfies Migration;
