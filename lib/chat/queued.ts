import { db } from "../db";
import { HELD_SQL } from "./hold";
import type { ChatFile, ChatImage, QueuedMessage, SentBy } from "./events";

// Messages written while a turn runs, kept in SQLite so a reload or a
// restart never loses them. The worker sends them in order when the turn
// ends; the reader can edit, reorder or drop them until then.

// Enough for any real backlog, and a bound on what one client can pile up.
export const MAX_QUEUED = 50;
export const MAX_QUEUED_TEXT = 100_000;
const MAX_QUEUED_IMAGES = 20 * 1024 * 1024;

interface Row {
  id: string;
  text: string;
  images: string | null;
  files: string | null;
  sent_by: string | null;
  created_at: number;
}

// The queue as watchers see it: images counted, never read, since a
// message's images can run to megabytes.
export function listQueue(sessionId: string): QueuedMessage[] {
  return (
    db
      .prepare(
        `SELECT id, text, image_count, files, sent_by, created_at
         FROM chat_queue WHERE session_id = ? ORDER BY position, created_at`
      )
      .all(sessionId) as {
      id: string;
      text: string;
      image_count: number;
      files: string | null;
      sent_by: string | null;
      created_at: number;
    }[]
  ).map((r) => {
    const o = r.sent_by ? (JSON.parse(r.sent_by) as SentBy).origin : undefined;
    return {
      id: r.id,
      text: r.text,
      imageCount: r.image_count || undefined,
      fileCount: r.files
        ? (JSON.parse(r.files) as unknown[]).length
        : undefined,
      createdAt: r.created_at,
      ...(o?.kind === "guest-drive"
        ? { guest: { name: o.label, body: o.body ?? r.text } }
        : {}),
    };
  });
}

// Who sent the message that goes next, without taking it.
export function peekNextSentBy(sessionId: string): SentBy | null {
  const row = db
    .prepare(
      `SELECT sent_by FROM chat_queue WHERE session_id = ? ORDER BY position, created_at LIMIT 1`
    )
    .get(sessionId) as { sent_by: string | null } | undefined;
  if (!row) return null;
  return row.sent_by ? (JSON.parse(row.sent_by) as SentBy) : {};
}

// Drops every queued message whose sender matches; returns the ids dropped.
export function deleteQueuedWhere(
  sessionId: string,
  match: (by: SentBy) => boolean
): string[] {
  return db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT id, sent_by FROM chat_queue WHERE session_id = ? AND sent_by IS NOT NULL`
      )
      .all(sessionId) as { id: string; sent_by: string }[];
    const ids = rows
      .filter((r) => match(JSON.parse(r.sent_by) as SentBy))
      .map((r) => r.id);
    const del = db.prepare(
      `DELETE FROM chat_queue WHERE session_id = ? AND id = ?`
    );
    for (const id of ids) del.run(sessionId, id);
    return ids;
  })();
}

// At the back. A retried send with the same id is only queued once.
export function enqueue(
  sessionId: string,
  m: {
    id: string;
    text: string;
    images?: ChatImage[];
    files?: ChatFile[];
  } & SentBy
): void {
  const images = m.images?.length ? JSON.stringify(m.images) : null;
  const sentBy: SentBy = {
    from: m.from,
    peer: m.peer,
    origin: m.origin,
    host: m.host,
  };
  if (m.text.length > MAX_QUEUED_TEXT)
    throw new Error("That message is too long to queue");
  if (images && images.length > MAX_QUEUED_IMAGES)
    throw new Error("Those images are too large to queue");
  const { n } = db
    .prepare(`SELECT COUNT(*) AS n FROM chat_queue WHERE session_id = ?`)
    .get(sessionId) as { n: number };
  if (n >= MAX_QUEUED)
    throw new Error(`The queue is full (${MAX_QUEUED} messages)`);
  db.prepare(
    `INSERT OR IGNORE INTO chat_queue (id, session_id, position, text, images, image_count, files, sent_by, created_at)
     VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM chat_queue WHERE session_id = ?), ?, ?, ?, ?, ?, ?)`
  ).run(
    m.id,
    sessionId,
    sessionId,
    m.text,
    images,
    m.images?.length ?? 0,
    m.files?.length ? JSON.stringify(m.files) : null,
    m.from || m.peer || m.origin || m.host ? JSON.stringify(sentBy) : null,
    Date.now()
  );
}

// Takes the first message off the queue: once claimed, it's this caller's
// to send, and an edit or delete racing it finds nothing. Nothing is taken
// while the chat is held (./hold).
export function claimNext(
  sessionId: string,
  // That message only, if it's still there.
  id?: string
):
  | ({
      id: string;
      text: string;
      images?: ChatImage[];
      files?: ChatFile[];
    } & SentBy)
  | null {
  const row = db
    .prepare(
      `DELETE FROM chat_queue WHERE session_id = @sid AND NOT ${HELD_SQL} AND id = (
         SELECT id FROM chat_queue WHERE session_id = @sid AND (@id IS NULL OR id = @id)
         ORDER BY position, created_at LIMIT 1
       ) RETURNING id, text, images, files, sent_by, created_at`
    )
    .get({ sid: sessionId, id: id ?? null }) as Row | undefined;
  if (!row) return null;
  return {
    id: row.id,
    text: row.text,
    images: row.images ? (JSON.parse(row.images) as ChatImage[]) : undefined,
    files: row.files ? (JSON.parse(row.files) as ChatFile[]) : undefined,
    ...(row.sent_by ? (JSON.parse(row.sent_by) as SentBy) : {}),
  };
}

// Takes the newest message of the reader's own off the queue, to edit it in
// the composer (a guest's prompt isn't theirs to take). Null when nothing is
// left: the worker sent it first, or it was deleted elsewhere. The delete is
// the claim, so a message is never both taken and sent.
export function takeLastQueued(sessionId: string): {
  id: string;
  text: string;
  images?: ChatImage[];
  files?: ChatFile[];
} | null {
  return db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT id, sent_by FROM chat_queue WHERE session_id = ?
         ORDER BY position DESC, created_at DESC`
      )
      .all(sessionId) as { id: string; sent_by: string | null }[];
    const last = rows.find(
      (r) =>
        (r.sent_by ? (JSON.parse(r.sent_by) as SentBy).origin?.kind : "") !==
        "guest-drive"
    );
    if (!last) return null;
    const row = db
      .prepare(
        `DELETE FROM chat_queue WHERE session_id = ? AND id = ?
         RETURNING id, text, images, files`
      )
      .get(sessionId, last.id) as Row | undefined;
    if (!row) return null;
    return {
      id: row.id,
      text: row.text,
      images: row.images ? (JSON.parse(row.images) as ChatImage[]) : undefined,
      files: row.files ? (JSON.parse(row.files) as ChatFile[]) : undefined,
    };
  })();
}

// False when it's already gone (sent, or deleted elsewhere).
export function editQueued(
  sessionId: string,
  id: string,
  text: string
): boolean {
  if (text.length > MAX_QUEUED_TEXT) return false;
  return (
    db
      .prepare(`UPDATE chat_queue SET text = ? WHERE session_id = ? AND id = ?`)
      .run(text, sessionId, id).changes > 0
  );
}

export function deleteQueued(sessionId: string, id: string): boolean {
  return (
    db
      .prepare(`DELETE FROM chat_queue WHERE session_id = ? AND id = ?`)
      .run(sessionId, id).changes > 0
  );
}

// Swaps a message with its neighbour, one place earlier (-1) or later (1).
export function moveQueued(sessionId: string, id: string, by: -1 | 1): boolean {
  return db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT id, position FROM chat_queue WHERE session_id = ?
         ORDER BY position, created_at`
      )
      .all(sessionId) as { id: string; position: number }[];
    const i = rows.findIndex((r) => r.id === id);
    const j = i + by;
    if (i === -1 || j < 0 || j >= rows.length) return false;
    // Renumbered in their new order, so equal positions can't tie.
    [rows[i], rows[j]] = [rows[j], rows[i]];
    const set = db.prepare(
      `UPDATE chat_queue SET position = ? WHERE session_id = ? AND id = ?`
    );
    rows.forEach((r, k) => set.run(k + 1, sessionId, r.id));
    return true;
  })();
}

// To the front, to go next.
export function moveToFront(sessionId: string, id: string): boolean {
  return (
    db
      .prepare(
        `UPDATE chat_queue SET position =
           (SELECT COALESCE(MIN(position), 0) - 1 FROM chat_queue WHERE session_id = ?)
         WHERE session_id = ? AND id = ?`
      )
      .run(sessionId, sessionId, id).changes > 0
  );
}

// AgentOS's own message, ahead of everything queued. Not held to the queue's
// size, which would drop it, and the same id is only queued once.
export function enqueueFront(
  sessionId: string,
  m: { id: string; text: string } & SentBy
): void {
  db.prepare(
    `INSERT OR IGNORE INTO chat_queue (id, session_id, position, text, sent_by, created_at)
     VALUES (?, ?, (SELECT COALESCE(MIN(position), 0) - 1 FROM chat_queue WHERE session_id = ?), ?, ?, ?)`
  ).run(
    m.id,
    sessionId,
    sessionId,
    m.text,
    JSON.stringify({ from: m.from, origin: m.origin } satisfies SentBy),
    Date.now()
  );
}

export function clearQueue(sessionId: string): void {
  db.prepare(`DELETE FROM chat_queue WHERE session_id = ?`).run(sessionId);
}

// Chat sessions (not archived, not switched to the terminal) with something
// queued since `since` (ms).
export function queuedSessions(since = 0): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT q.session_id AS id FROM chat_queue q
         JOIN sessions s ON s.id = q.session_id
         WHERE s.archived_at IS NULL AND s.view = 'chat' AND q.created_at >= ?`
      )
      .all(since) as { id: string }[]
  ).map((r) => r.id);
}
