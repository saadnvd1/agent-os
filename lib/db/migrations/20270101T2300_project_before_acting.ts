import type { Migration } from "../migration-types";

export default {
  key: "20270101T2300_project_before_acting",
  up: (db) => {
    // A project's before_acting command as last read from origin, and the
    // hold it has on the project's work (lib/before-acting).
    db.exec(`CREATE TABLE IF NOT EXISTS project_before_acting (
      project_id TEXT PRIMARY KEY,
      setting TEXT,
      held_since TEXT,
      held_reason TEXT
    )`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS before_acting_from_projects_del
      AFTER DELETE ON projects
      BEGIN
        DELETE FROM project_before_acting WHERE project_id = OLD.id;
      END`);
  },
} satisfies Migration;
