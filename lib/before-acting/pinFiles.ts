import fs from "fs";
import os from "os";
import path from "path";
import { git, gitBytes } from "../git-exec";

export const MAX_FILES = 50;
export const MAX_BYTES = 1024 * 1024;
const TIMEOUT = 15_000;

interface Entry {
  mode: string;
  type: string;
  oid: string;
  size: number;
  file: string;
}

async function entries(
  repo: string,
  sha: string,
  listed: string
): Promise<Entry[]> {
  const out = await git(
    repo,
    ["ls-tree", "-r", "-l", "-z", sha, "--", listed],
    {
      literalPathspecs: true,
      timeout: TIMEOUT,
    }
  );
  return out
    .split("\0")
    .filter(Boolean)
    .map((row) => {
      const tab = row.indexOf("\t");
      const [mode, type, oid, size] = row.slice(0, tab).split(/\s+/);
      return { mode, type, oid, size: Number(size), file: row.slice(tab + 1) };
    });
}

// Writes `files` as committed at `sha` into a new private folder, byte for
// byte (no checkout, so no attributes or filters). The caller removes it.
export async function pinFiles(
  repo: string,
  sha: string,
  files: string[]
): Promise<string> {
  const wanted = new Map<string, Entry>();
  for (const listed of files) {
    const found = await entries(repo, sha, listed.replace(/^\.\//, ""));
    if (!found.length) throw new Error(`${listed} isn't on the default branch`);
    for (const e of found) wanted.set(e.file, e);
  }
  const all = [...wanted.values()];
  const odd = all.find((e) => e.type !== "blob" || e.mode === "120000");
  if (odd) throw new Error(`${odd.file} is a symlink or submodule`);
  if (all.length > MAX_FILES)
    throw new Error(`"files" holds more than ${MAX_FILES} files`);
  if (all.reduce((sum, e) => sum + e.size, 0) > MAX_BYTES)
    throw new Error(`"files" holds more than ${MAX_BYTES / 1024 / 1024} MB`);

  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "aos-before-"));
  try {
    for (const e of all) {
      const target = path.resolve(dir, e.file);
      if (!target.startsWith(dir + path.sep))
        throw new Error(`${e.file} is outside the repository`);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.writeFile(
        target,
        await gitBytes(repo, ["cat-file", "blob", e.oid], { timeout: TIMEOUT }),
        { mode: e.mode === "100755" ? 0o700 : 0o600, flag: "wx" }
      );
    }
    return dir;
  } catch (error) {
    await fs.promises.rm(dir, { recursive: true, force: true });
    throw error;
  }
}
