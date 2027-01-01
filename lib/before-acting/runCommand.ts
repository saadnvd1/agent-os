import { spawn } from "child_process";
import path from "path";
import { cleanReason } from "./cleanReason";

export const LIMIT_MS = 15_000;
// An answer older than this in wall-clock time is stale: timers stop while a
// machine sleeps, so the limit alone wouldn't notice.
const STALE_MS = LIMIT_MS + 5_000;
const OUTPUT_CAP = 4096;
// After exit, how long output still in the pipes is waited for.
const DRAIN_MS = 200;
const SYSTEM_PATH = ["/usr/local/bin", "/usr/bin", "/bin"];
const PASSED = ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR"];

// Nothing of the server's own: no AGENTOS_*, tokens, keys or ssh agent.
export function commandEnv(): Record<string, string> {
  const dirs = (process.env.PATH ?? "").split(":").filter(Boolean);
  for (const dir of SYSTEM_PATH) if (!dirs.includes(dir)) dirs.push(dir);
  const env: Record<string, string> = {
    PATH: dirs.join(":"),
    GIT_TERMINAL_PROMPT: "0",
  };
  for (const key of PASSED) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

const NO_ANSWER = `no answer in ${LIMIT_MS / 1000} seconds`;

// Runs argv in `dir`, its first item a file there. Resolves null for exit 0,
// else why not. Never rejects.
export function runCommand(
  argv: string[],
  dir: string,
  limitMs = LIMIT_MS
): Promise<string | null> {
  const started = Date.now();
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let done = false;
    const child = spawn(path.join(dir, argv[0]), argv.slice(1), {
      cwd: dir,
      env: commandEnv() as NodeJS.ProcessEnv,
      shell: false,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const killGroup = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is already gone.
      }
    };
    const finish = (code: number | null, failure?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      killGroup();
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (failure) return resolve(failure);
      if (timedOut || Date.now() - started > Math.max(STALE_MS, limitMs))
        return resolve(NO_ANSWER);
      if (code === 0) return resolve(null);
      const how = code === null ? "was killed" : `exited with ${code}`;
      resolve(cleanReason(output) || `${how} and gave no reason`);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
      finish(null);
    }, limitMs);
    const collect = (chunk: Buffer) => {
      if (output.length < OUTPUT_CAP)
        output = (output + chunk.toString("utf-8")).slice(0, OUTPUT_CAP);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.on("error", (error) =>
      finish(null, `couldn't run: ${cleanReason(error.message)}`)
    );
    child.on("exit", (code) => {
      const drain = setTimeout(() => finish(code), DRAIN_MS);
      child.on("close", () => {
        clearTimeout(drain);
        finish(code);
      });
    });
  });
}
