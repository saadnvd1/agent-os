import { spawnSync } from "child_process";
import { describe, expect, it } from "vitest";

// LumifyHub is shut down and aTerm is gone: neither name belongs in the
// product's code, docs or copy. Migrations, the databases they describe and
// decision/session records are history and stay as they were.
const KEPT = [
  "lib/db/migrations/**",
  "lib/db/project-tier-migration.test.ts",
  "lib/db/split-sessions-migration.test.ts",
  "lib/db/*snapshot*",
  "lib/demo-reseed.ts",
  "lib/worktree-sweep/*",
  "docs/decisions/*",
  "docs/sessions/*",
  "lib/no-retired-names.test.ts",
];

describe("retired names", () => {
  it("no tracked file names LumifyHub or aTerm", () => {
    const run = spawnSync(
      "git",
      [
        "grep",
        "-l",
        "-i",
        "-I",
        "-E",
        "lumifyhub|\\baterm\\b",
        "--",
        ".",
        ...KEPT.map((k) => `:(exclude,glob)${k}`),
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
    );
    expect(run.status === 0 || run.status === 1, run.stderr).toBe(true);
    expect(run.stdout.split("\n").filter(Boolean)).toEqual([]);
  });
});
