import type { Migration } from "../migration-types";

export default {
  key: "20270101T1200_session_relay",
  up: (db) => {
    const has = new Set(
      (
        db.prepare(`PRAGMA table_info(bus_messages)`).all() as {
          name: string;
        }[]
      ).map((c) => c.name)
    );
    // The other machine of a relayed message: a host id where we call it, a
    // device id where it calls us. relay_uuid is its key on both.
    for (const col of ["relay_host", "relay_uuid"])
      if (!has.has(col))
        db.exec(`ALTER TABLE bus_messages ADD COLUMN ${col} TEXT`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_bus_relay_host
      ON bus_messages(relay_host, relay_state) WHERE relay_host IS NOT NULL`);
    // What a linked machine runs, as last listed, with the local projects
    // each one's project maps to (lib/bus/relay/roster).
    db.exec(`CREATE TABLE IF NOT EXISTS relay_roster (
      host_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      project_name TEXT,
      project_ids TEXT NOT NULL,
      capable INTEGER NOT NULL,
      seen_at INTEGER NOT NULL,
      PRIMARY KEY (host_id, session_id)
    )`);
    // Who on a linking machine a session here may message: names and ids
    // only (lib/bus/relay/contacts).
    db.exec(`CREATE TABLE IF NOT EXISTS relay_contacts (
      device TEXT NOT NULL,
      session_id TEXT NOT NULL,
      contact_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      workspace TEXT,
      offered INTEGER NOT NULL,
      seen_at INTEGER NOT NULL,
      PRIMARY KEY (device, session_id, contact_id)
    )`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS relay_contacts_from_sessions_del
      AFTER DELETE ON sessions
      BEGIN
        DELETE FROM relay_contacts WHERE session_id = OLD.id;
      END`);
  },
} satisfies Migration;
