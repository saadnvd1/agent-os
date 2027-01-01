/**
 * Who on a linking machine a session here may message: the orchestrators that
 * machine offered it on its last pull, and whoever messaged it from there.
 * Names and ids only; the linking machine checks the recipient again.
 */

import { z } from "zod";
import { db } from "../../db";
import { cleanRemoteText } from "../../hosts/remote-api";
import { getDevice } from "../../security/devices";
import { getHost } from "../../hosts";
import { RELAY_ID } from "./types";

export const offeredContacts = z
  .array(
    z.object({
      sessionId: z.string().regex(RELAY_ID),
      orchestrators: z
        .array(
          z.object({
            id: z.string().regex(RELAY_ID),
            name: z.string().max(200),
            workspace: z.string().max(200),
          })
        )
        .max(50),
    })
  )
  .max(500);

export interface Contact {
  device: string;
  id: string;
  name: string;
  kind: "session" | "orchestrator";
  workspace: string | null;
  machine: string;
}

const clean = (s: string) => cleanRemoteText(s).slice(0, 100);

/** The linking machine's name, from this machine's own record of it. */
export function deviceName(device: string): string {
  const name = device.startsWith("peer:")
    ? getHost(device.slice(5))?.name
    : getDevice(device)?.name;
  return clean(name ?? "") || "another machine";
}

export function replaceOffered(
  device: string,
  list: z.infer<typeof offeredContacts>
): void {
  const insert = db.prepare(
    `INSERT INTO relay_contacts
       (device, session_id, contact_id, name, kind, workspace, offered, seen_at)
     VALUES (?, ?, ?, ?, 'orchestrator', ?, 1, ?)
     ON CONFLICT(device, session_id, contact_id) DO UPDATE SET
       name = excluded.name, kind = excluded.kind,
       workspace = excluded.workspace, offered = 1, seen_at = excluded.seen_at`
  );
  const now = Date.now();
  db.transaction(() => {
    db.prepare(
      `DELETE FROM relay_contacts WHERE device = ? AND offered = 1`
    ).run(device);
    for (const s of list)
      for (const o of s.orchestrators)
        insert.run(
          device,
          s.sessionId,
          o.id,
          clean(o.name) || o.id,
          clean(o.workspace) || null,
          now
        );
  })();
}

export function rememberSender(
  device: string,
  sessionId: string,
  sender: { id: string; name: string; kind: "session" | "orchestrator" }
): void {
  db.prepare(
    `INSERT INTO relay_contacts
       (device, session_id, contact_id, name, kind, workspace, offered, seen_at)
     VALUES (?, ?, ?, ?, ?, NULL, 0, ?)
     ON CONFLICT(device, session_id, contact_id) DO NOTHING`
  ).run(
    device,
    sessionId,
    sender.id,
    clean(sender.name) || sender.id,
    sender.kind,
    Date.now()
  );
}

export function contactsFor(sessionId: string): Contact[] {
  return (
    db
      .prepare(
        `SELECT device, contact_id AS id, name, kind, workspace
         FROM relay_contacts WHERE session_id = ? ORDER BY name`
      )
      .all(sessionId) as Omit<Contact, "machine">[]
  ).map((c) => ({ ...c, machine: deviceName(c.device) }));
}
