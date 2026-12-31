// macOS keeps lsof in /usr/sbin, which a service's PATH may not list.

import fs from "fs";
import path from "path";

const ELSEWHERE = ["/usr/sbin", "/usr/bin", "/sbin", "/bin"];

// What to run: the plain name when PATH has it, else where it is installed.
export function lsofBin(
  envPath = process.env.PATH ?? "",
  exists: (p: string) => boolean = fs.existsSync
): string {
  const onPath = envPath
    .split(path.delimiter)
    .some((dir) => dir && exists(path.join(dir, "lsof")));
  if (onPath) return "lsof";
  const found = ELSEWHERE.map((dir) => `${dir}/lsof`).find(exists);
  return found ?? "lsof";
}
