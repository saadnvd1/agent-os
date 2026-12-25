import type { Migration } from "../migration-types";

export default {
  key: "20261225T1200_port_reservations",
  up: (db) => {
    // Extra ports asked for with `aos port --new`. The primary key is what
    // keeps two callers, in any process, off one port.
    db.exec(`CREATE TABLE IF NOT EXISTS port_reservations (
      port INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    )`);
  },
} satisfies Migration;
