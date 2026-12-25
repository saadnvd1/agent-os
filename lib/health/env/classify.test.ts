import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ENV_CLASSES } from "./classes";
import { classifyToolResult, type ToolResult } from "./classify";

const bash = (
  command: string,
  output: string,
  status = "error"
): ToolResult => ({
  tool: "Bash",
  input: { command },
  output,
  status,
});

const TRACE = (tail: string) =>
  `Traceback (most recent call last):\n  File "run.py", line 1, in <module>\n${tail}`;

const positives: [string, ToolResult, string][] = [
  [
    "port-in-use",
    bash(
      "npm run dev",
      "Error: listen EADDRINUSE: address already in use :::3000\n    at Server.setupListenHandle"
    ),
    "EADDRINUSE",
  ],
  [
    "port-in-use",
    bash(
      "npx vite --strictPort",
      "error when starting dev server:\nError: Port 3000 is already in use"
    ),
    "Port 3000",
  ],
  [
    "port-in-use",
    bash(
      "python3 -m http.server 3000",
      "OSError: [Errno 98] Address already in use"
    ),
    "Address",
  ],
  [
    "port-in-use",
    bash(
      "docker run -p 3000:3000 app",
      "docker: Error response from daemon: driver failed programming external connectivity: Bind for 0.0.0.0:3000 failed: port is already allocated."
    ),
    "allocated",
  ],
  [
    "python-missing-module",
    bash(
      "python3 apps/x/run.py",
      TRACE("ModuleNotFoundError: No module named 'dashkit'")
    ),
    "ModuleNotFoundError",
  ],
  [
    "python-version",
    bash(
      "python3 tool.py",
      TRACE("ModuleNotFoundError: No module named 'tomllib'")
    ),
    "tomllib",
  ],
  [
    "python-version",
    bash(
      "python3 tool.py",
      `  File "/Library/Frameworks/Python3.framework/Versions/3.9/lib/python3.9/x.py", line 3\n    match x:\nSyntaxError: invalid syntax`
    ),
    "SyntaxError",
  ],
  [
    "python-externally-managed",
    bash("pip install requests", "error: externally-managed-environment"),
    "externally",
  ],
  [
    "python-not-found",
    bash("python x.py", "zsh: command not found: python"),
    "not found",
  ],
  [
    "python-not-found",
    bash("python3 x.py", "zsh: command not found: python3"),
    "not found",
  ],
  [
    "python-not-found",
    bash("python3 x.py", "/bin/bash: line 1: python3: command not found"),
    "not found",
  ],
  [
    "shell-var-not-split",
    bash(
      'B="python3 box.py budget_edit.py"; $B show --month 2026-12',
      "zsh: command not found: python3 box.py budget_edit.py"
    ),
    "not found",
  ],
  [
    "shell-var-not-split",
    bash('C="ls -la"; $C', "(eval):13: command not found: ls -la"),
    "not found",
  ],
  [
    "shell-var-not-split",
    bash('C="ls -la"; $C', "zsh: command not found: ls -la"),
    "not found",
  ],
  [
    "shell-var-not-split",
    bash('C="ls -la"; $C', "bash: line 1: ls -la: command not found"),
    "not found",
  ],
  [
    "local-permission",
    bash("mkdir /x/y", "mkdir: /x/y: Permission denied"),
    "Permission",
  ],
  [
    "local-permission",
    bash(
      "npm i -g foo 2>&1 | tail -3",
      "npm error Error: EACCES: permission denied, mkdir '/usr/local/lib/node_modules/foo'"
    ),
    "EACCES",
  ],
  [
    "macos-automation",
    bash(
      "osascript -e 'tell app \"Mail\" to count accounts'",
      "execution error: Not authorized to send Apple events to Mail. (-1743)"
    ),
    "Apple events",
  ],
  [
    "guard-git-write",
    bash("git pull -q", "Refused: git pull would change /repo. No."),
    "git pull",
  ],
  [
    "guard-git-write",
    {
      tool: "Write",
      input: { file_path: "/r/a.ts" },
      status: "error",
      output:
        "/r/a.ts is inside /r, a project repository, task worktree or AgentOS itself.",
    },
    "inside",
  ],
  [
    "guard-write",
    {
      tool: "Edit",
      input: { file_path: "/r/a" },
      status: "error",
      output: "/r/a holds or guards secrets; orchestrators never write those.",
    },
    "never write",
  ],
  [
    "guard-shell",
    bash(
      "sqlite3 x.db .tables",
      "Refused: sqlite3 on AgentOS's own state; use the tools."
    ),
    "sqlite3",
  ],
];

describe("the class table", () => {
  it.each(positives)("%s: %#", (cls, result) => {
    expect(classifyToolResult(result)?.class).toBe(cls);
  });

  it("has unique ids, and a positive case for every class", () => {
    const ids = ENV_CLASSES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(positives.some((p) => p[0] === id)).toBe(true);
  });

  it("stores a scrubbed line and command", () => {
    const hit = classifyToolResult(
      bash(
        "cd /repo && API_TOKEN=abc python3 run.py",
        TRACE("ModuleNotFoundError: No module named 'dashkit'")
      )
    );
    expect(hit?.line).toBe("ModuleNotFoundError: No module named 'dashkit'");
    expect(hit?.command).not.toContain("abc");
  });
});

describe("what is not a failure", () => {
  const out = TRACE("ModuleNotFoundError: No module named 'dashkit'");
  it.each([
    [
      "grepping for the error text",
      bash('grep -rn "No module named" ~/logs', out, "done"),
    ],
    ["rg for it", bash("rg ModuleNotFoundError notes.md", out, "done")],
    ["reading a log", bash("cat server.log | head -50", out, "done")],
    [
      "reading a test file after a variable assignment and cd",
      bash(
        'W=/tmp/wt; cd $W && sed -n 1,30p lib/x.test.ts; grep -n "it(" lib/x.test.ts',
        '      "Error: listen EADDRINUSE: address already in use :::3000",',
        "done"
      ),
    ],
    [
      "a Read tool holding a traceback",
      {
        tool: "Read",
        input: { file_path: "/a.log" },
        output: out,
        status: "done",
      },
    ],
    [
      "a SyntaxError from the repo's own code",
      bash("python3 x.py", `File "x.py", line 3\nSyntaxError: invalid syntax`),
    ],
    [
      "a remote permission error",
      bash("ssh box ls /var/lib/x", "ls: /var/lib/x: Permission denied"),
    ],
    [
      "a publickey failure",
      bash("git push", "git@host: Permission denied (publickey)."),
    ],
    [
      "searching for the Apple events error",
      bash(
        "grep -rn 'Not authorized to send Apple events' .",
        "a.md: Not authorized to send Apple events",
        "done"
      ),
    ],
    [
      "guard source read with status done",
      bash(
        "cat lib/orchestrator/shell-guard.ts",
        "return `Refused: git pull would change`",
        "done"
      ),
    ],
    [
      "a server that moved itself to a free port",
      bash(
        "npm run dev",
        " ⚠ Port 3000 is in use, using available port 3001 instead.",
        "done"
      ),
    ],
    [
      "printing the whole class table after a command that isn't a reader",
      bash(
        "git fetch -q; git show origin/main:lib/health/env/classes.ts",
        readFileSync(join(__dirname, "classes.ts"), "utf8"),
        "done"
      ),
    ],
    [
      "printing a quoted fixture of a shell error",
      bash(
        "git fetch -q; sed -n 90,110p lib/health/env/classify.test.ts",
        '      "zsh: command not found: python3 box.py"',
        "done"
      ),
    ],
    [
      "listing a folder, then printing the class table's own source",
      bash(
        "ls lib/health/env; head -40 lib/health/env/classes.ts",
        "classes.ts\n    requires:\n      /tomllib|requires a different Python|Python 3\\.\\d+ or /i,\n      /\\bEADDRINUSE\\b/,",
        "done"
      ),
    ],
    [
      "a guard phrase on a call that wasn't refused",
      { tool: "Read", input: {}, output: "Refused: git pull", status: "done" },
    ],
    [
      "a grep whose quoted pattern holds a pipe, finding code",
      bash(
        'grep -n -E "forbidden|denied" app/controllers/files_controller.rb | head -5; grep -n "files" config/routes.rb | head',
        '103:        render json: { error: "Permission denied" }, status: :forbidden',
        "done"
      ),
    ],
    [
      "a quoted phrase in code printed by a command that isn't a reader",
      bash(
        "bin/rails runner 'puts File.read(\"app/x.rb\")'",
        'render json: { error: "Permission denied" }, status: :forbidden',
        "done"
      ),
    ],
    [
      "a permission error inside a container",
      bash(
        "docker run -d --name check -p 127.0.0.1:8317:3000 demo:abc; docker logs check | tail -8",
        "  errno: -13,\n  code: 'EACCES',\n  syscall: 'mkdir',\n  path: '/data/demo/screens'"
      ),
    ],
    [
      "a CI runner's error in a log, read in a loop that failed",
      bash(
        "for r in 1 2; do gh run view $r --log-failed | cut -f3-; done",
        "44:14:50:28.7259675Z Unexpected error attempting to determine if executable file exists '/mnt/c/WINDOWS/system32/git': Error: EACCES: permission denied, stat '/mnt/c/WINDOWS/system32/git'"
      ),
    ],
    [
      "a CI log fetched from the API and cut down",
      bash(
        "gh api repos/o/r/actions/jobs/1/logs | grep -i denied | cut -c1-200",
        "Error: EACCES: permission denied, stat '/mnt/c/x'"
      ),
    ],
    [
      "a permission phrase printed by a command that succeeded",
      bash(
        "T=$(ls -d /tmp/x); node show.js $T/old.output",
        "mkdir: /x/y: Permission denied",
        "done"
      ),
    ],
    ["empty output", bash("python3 x.py", "")],
  ])("%s", (_name, result) => {
    expect(classifyToolResult(result)).toBeNull();
  });
});
