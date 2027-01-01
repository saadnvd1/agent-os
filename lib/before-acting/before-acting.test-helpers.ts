import fs from "fs";
import path from "path";
import { commit, db, git, setup } from "@/lib/orchestrator/armed.test-helpers";

// A repository whose main names a command that answers from a file outside it:
// empty for yes, else the reason it prints before exiting 1.
export function gated(extra: Record<string, unknown> = {}) {
  const s = setup();
  const answer = path.join(path.dirname(s.repo), "answer");
  fs.writeFileSync(answer, "");
  // `fetched` false: pushed to origin, not yet fetched into the checkout.
  const put = (file: string, text: string, mode = 0o755, fetched = true) => {
    git(s.other, "pull", "-q", "origin", "main");
    const full = path.join(s.other, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
    fs.chmodSync(full, mode);
    const sha = commit(s.other, file, text);
    if (fetched) git(s.repo, "fetch", "-q", "origin");
    return sha;
  };
  const script = [
    "#!/bin/sh",
    '. "$(dirname "$0")/said.sh"',
    'said "$1"',
    "",
  ].join("\n");
  put(
    "tools/said.sh",
    'said() {\n  if [ -s "$1" ]; then cat "$1"; exit 1; fi\n}\n'
  );
  put("tools/lead", script);
  const setting = (value: unknown) =>
    put("agentos.json", JSON.stringify({ before_acting: value }), 0o644);
  setting({
    run: ["tools/lead", answer],
    files: ["tools"],
    ...extra,
  });
  const { project_id: projectId } = db
    .prepare(`SELECT project_id FROM sessions WHERE id = ?`)
    .get(s.task) as { project_id: string };
  return {
    ...s,
    projectId,
    answer,
    put,
    setting,
    say: (reason: string) => fs.writeFileSync(answer, reason),
  };
}
