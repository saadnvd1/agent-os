import fs from "fs";
import path from "path";
import { tmpdir } from "os";
import { execFileSync } from "child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Worktrees and the scratch folder live under a home of the test's own.
const home = vi.hoisted(() =>
  // A folder of this run's own, next to its test database.
  process.env.DB_PATH!.replace(/[^/]+$/, "home")
);
vi.mock("os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("os")>();
  const homedir = () => home;
  return { ...actual, homedir, default: { ...actual, homedir } };
});
// No agent is started: the first message's delivery is what's checked.
const sent = vi.hoisted(() => [] as { sessionId: string; id: string }[]);
vi.mock("../chat/runner", () => ({
  sendQueuedNow: async (sessionId: string, id: string) => {
    sent.push({ sessionId, id });
  },
}));

const reported = vi.hoisted(() => [{ value: "ollama/qwen3", label: "Qwen 3" }]);
vi.mock("../chat/discovered-models", () => ({
  isDiscoveredModel: async (_agent: string, _folder: string, m: string) =>
    reported.some((r) => r.value === m),
}));

import { db, insertSessionRow, type Session } from "../db";
import { createProject } from "../projects";
import { createWorkspace, setProjectWorkspace } from "../workspaces";
import { setModelSettings } from "../models/config";
import { listQueue } from "../chat/queued";
import { saveItem } from "../chat/store";
import type { ChatItem } from "../chat/events";
import { launchSession, SCRATCH_DIR, START_PROMPT_KEEP_MS } from "./launch";
import {
  finishSetup,
  holdsQueue,
  settingUp,
  startSetup,
} from "./setup-progress";
import { failInterruptedSetups } from "./worktree-setup";
import { tempDir } from "@/lib/test-temp";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function makeRepo(): string {
  const dir = tempDir("aos-launch-repo-");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  fs.writeFileSync(path.join(dir, "README.md"), "hi\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "first");
  return dir;
}

const row = (id: string) =>
  db.prepare(`SELECT * FROM session_rows WHERE id = ?`).get(id) as Session;

async function until(check: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

beforeEach(() => {
  sent.length = 0;
});

describe("launchSession (a draft's first send)", () => {
  it("makes a scratch chat in the scratch folder and sends its first message", async () => {
    const { session } = await launchSession({
      agentType: "claude",
      prompt: "What's the tallest mountain?",
      access: "ask",
    });
    expect(SCRATCH_DIR.startsWith(home)).toBe(true);
    expect(fs.existsSync(SCRATCH_DIR)).toBe(true);
    expect(row(session.id)).toMatchObject({
      working_directory: SCRATCH_DIR,
      project_id: "uncategorized",
      view: "chat",
      chat_access: "ask",
      setup_status: null,
    });
    // Queued first, so a restart can't lose it, then sent at once.
    const [queued] = listQueue(session.id);
    expect(queued.text).toBe("What's the tallest mountain?");
    await until(() => sent.length === 1);
    expect(sent[0]).toEqual({ sessionId: session.id, id: queued.id });
  });

  it("keeps a model OpenCode reports on the first turn, and drops one it doesn't", async () => {
    const start = (model: string) =>
      launchSession({ agentType: "opencode", model, prompt: "hi" });
    expect(row((await start("ollama/qwen3")).session.id).model).toBe(
      "ollama/qwen3"
    );
    expect(row((await start("ollama/nope")).session.id).model).toBe("default");
  });

  it("files a session in no project under the workspace it was started in", async () => {
    const w = createWorkspace("Fresh");
    const inW = await launchSession({
      agentType: "shell",
      view: "terminal",
      workspaceId: w.id,
    });
    expect(row(inW.session.id)).toMatchObject({
      project_id: "uncategorized",
      workspace_id: w.id,
    });
    expect(inW.session.workspace_id).toBe(w.id);
    // A deleted workspace's draft still sends, filed nowhere.
    const gone = await launchSession({
      agentType: "shell",
      view: "terminal",
      workspaceId: "gone",
    });
    expect(row(gone.session.id).workspace_id).toBeNull();
    // A session in a project follows the project, whatever was selected.
    const repo = makeRepo();
    const project = createProject({ name: "p-in-w", workingDirectory: repo });
    setProjectWorkspace(project.id, w.id);
    const other = createWorkspace("Other");
    const filed = await launchSession({
      agentType: "shell",
      view: "terminal",
      projectId: project.id,
      workspaceId: other.id,
    });
    expect(row(filed.session.id).workspace_id).toBeNull();
  });

  it("runs a session an orchestrator started on the implementation model, and the owner's on the interactive one", async () => {
    const mine = await launchSession({
      agentType: "claude",
      prompt: "a",
      access: "ask",
    });
    const delegated = await launchSession({
      agentType: "claude",
      prompt: "b",
      access: "ask",
      startedBy: "orch-1",
    });
    const opus = await launchSession({
      agentType: "claude",
      prompt: "c",
      access: "ask",
      startedBy: "orch-1",
      model: "anthropic/claude-opus-5-5",
    });
    expect(row(mine.session.id)).toMatchObject({
      model: "claude-opus-5-5",
      started_by: null,
    });
    expect(row(delegated.session.id)).toMatchObject({
      model: "claude-sonnet-5-5",
      started_by: "orch-1",
    });
    expect(row(opus.session.id).model).toBe("claude-opus-5-5");
    await until(() => sent.length === 3);
  });

  it("refuses an orchestrator's session on a gate role or a provider that isn't on", async () => {
    const start = (model: string | Record<string, string>) =>
      launchSession({
        agentType: "claude",
        prompt: "d",
        access: "ask",
        startedBy: "orch-1",
        model: model as string,
      });
    await expect(
      start({ review: "anthropic/claude-opus-5-5" })
    ).rejects.toThrow();
    await expect(start("deepseek/deepseek-v4-pro")).rejects.toThrow();
  });

  it("runs a Claude chat picked on another provider there, and refuses it in a terminal", async () => {
    db.prepare(`DELETE FROM settings WHERE key LIKE 'models%'`).run();
    setModelSettings({
      providers: [
        {
          id: "omniroute",
          label: "OmniRoute (local)",
          api: "anthropic",
          baseUrl: "https://omniroute.example.test",
          auth: { kind: "env", name: "OMNIROUTE_API_KEY" },
          authHeader: "bearer",
          models: ["agy/claude-sonnet-5-5-medium"],
          enabled: true,
        },
      ],
    });
    const chat = await launchSession({
      agentType: "claude",
      prompt: "e",
      access: "ask",
      model: "omniroute/agy/claude-sonnet-5-5-medium",
    });
    expect(row(chat.session.id)).toMatchObject({
      view: "chat",
      model: "agy/claude-sonnet-5-5-medium",
      model_provider: "omniroute",
    });
    await expect(
      launchSession({
        agentType: "claude",
        view: "terminal",
        model: "omniroute/agy/claude-sonnet-5-5-medium",
      })
    ).rejects.toThrow(/only as a chat/);
    // A provider that isn't on is refused, not run on Claude instead.
    await expect(
      launchSession({
        agentType: "claude",
        prompt: "f",
        model: "deepseek/deepseek-v4-pro",
      })
    ).rejects.toThrow();
    // A plain alias is still Claude's own.
    const opus = await launchSession({
      agentType: "claude",
      prompt: "g",
      model: "opus",
    });
    expect(row(opus.session.id).model_provider ?? null).toBeNull();
    db.prepare(`DELETE FROM settings WHERE key LIKE 'models%'`).run();
    await until(() => sent.length === 2);
  });

  it("makes one session for a repeated key, even while the first is starting", async () => {
    const id = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";
    const start = () =>
      launchSession({
        id,
        agentType: "claude",
        prompt: "Just once",
        name: "once",
      });
    const [a, b] = await Promise.all([start(), start()]);
    const c = await start();
    expect([a.session.id, b.session.id, c.session.id]).toEqual([id, id, id]);
    expect([a.repeat, b.repeat, c.repeat]).toEqual([undefined, true, true]);
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE id = ?`).get(id)
    ).toEqual({ n: 1 });
    await until(() => sent.length === 1);
    expect(listQueue(id)).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("refuses a key that isn't a session id, or names a task", async () => {
    await expect(
      launchSession({ id: "../x", agentType: "claude" })
    ).rejects.toThrow(/Bad session id/);
    const task = "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";
    insertSessionRow(db, {
      id: task,
      name: "t",
      tmux_name: "claude-t",
      working_directory: "~",
      task_prompt: "do it",
      task_status: "running",
    });
    await expect(
      launchSession({ id: task, agentType: "claude" })
    ).rejects.toThrow(/taken/);
  });

  it("hands a repeat of a terminal start its first prompt, which lives only in the answer", async () => {
    const id = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    const start = () =>
      launchSession({
        id,
        agentType: "claude",
        view: "terminal",
        prompt: "Type me once",
        name: "term",
      });
    const first = await start();
    const again = await start();
    expect(first.initialPrompt).toBe("Type me once");
    expect(again).toMatchObject({
      repeat: true,
      initialPrompt: "Type me once",
    });

    // Only for a while: a repeat long after doesn't type it again.
    const later = Date.now() + START_PROMPT_KEEP_MS + 1000;
    const now = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      const late = await start();
      expect(late.repeat).toBe(true);
      expect(late.initialPrompt).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  it("refuses a key naming an archived session, or a project here on a machine that isn't linked", async () => {
    const archived = "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a";
    db.prepare(
      `INSERT INTO sessions (id, name, tmux_name, working_directory, archived_at)
       VALUES (?, 'old', 'claude-o', '~', datetime('now'))`
    ).run(archived);
    await expect(
      launchSession({ id: archived, agentType: "claude" })
    ).rejects.toThrow(/taken/);
    db.prepare(
      `INSERT INTO hosts (id, name, ssh_target) VALUES ('ssh-only', 'box', 'me@box')`
    ).run();
    const project = createProject({
      name: "here",
      workingDirectory: makeRepo(),
    });
    await expect(
      launchSession({
        projectId: project.id,
        hostId: "ssh-only",
        agentType: "claude",
      })
    ).rejects.toThrow(/run here or on a linked machine/);
    expect(
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM sessions WHERE host_id = 'ssh-only'`
        )
        .get()
    ).toEqual({ n: 0 });
  });

  it("builds the worktree first, renames its branch from the first message, then sends", async () => {
    const repo = makeRepo();
    const project = createProject({ name: "repo", workingDirectory: repo });
    const { session } = await launchSession({
      projectId: project.id,
      agentType: "claude",
      useWorktree: true,
      prompt: "Fix the login redirect loop",
    });
    const temp = `feature/draft-${session.id.slice(0, 8)}`;
    // The agent's folder is known before the worktree exists.
    expect(row(session.id).working_directory).toContain(
      path.join(home, ".agent-os", "worktrees")
    );
    expect(row(session.id).setup_status).toBe("running");
    expect(sent).toHaveLength(0);

    await until(() => !settingUp(session.id) && sent.length === 1);
    const done = row(session.id);
    expect(done.setup_status).toBe("ok");
    expect(fs.existsSync(done.working_directory)).toBe(true);
    expect(done.branch_name).toMatch(/^feature\/fix-the-login-redirect-loop-/);
    expect(git(done.working_directory, "branch", "--show-current")).toBe(
      done.branch_name
    );
    expect(git(repo, "branch", "--list", temp)).toBe("");
  });

  it("keeps the temporary branch when there's nothing to name it from", async () => {
    const repo = makeRepo();
    const project = createProject({ name: "repo2", workingDirectory: repo });
    const { session } = await launchSession({
      projectId: project.id,
      agentType: "claude",
      useWorktree: true,
      images: [{ mediaType: "image/png", data: "iVBORw0KGgo=" }],
    });
    await until(() => !settingUp(session.id));
    expect(row(session.id).branch_name).toBe(
      `feature/draft-${session.id.slice(0, 8)}`
    );
  });

  it("leaves the message queued and falls back to the project's folder when the worktree fails", async () => {
    const notRepo = tempDir("aos-launch-plain-");
    const project = createProject({ name: "plain", workingDirectory: notRepo });
    const { session } = await launchSession({
      projectId: project.id,
      agentType: "claude",
      useWorktree: true,
      prompt: "Do a thing",
    });
    await until(() => !settingUp(session.id));
    const failed = row(session.id);
    expect(failed.setup_status).toBe("failed");
    expect(failed.setup_error).toMatch(/not a git repository/i);
    // git's own line, without the runner's "git x failed:" or "fatal:".
    expect(failed.setup_error).not.toMatch(/git [\w-]+ failed:|fatal:/);
    expect(failed.working_directory).toBe(notRepo);
    expect(listQueue(session.id)).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });

  it("hands a terminal agent its first message to start with", async () => {
    const { session, initialPrompt } = await launchSession({
      agentType: "aider",
      prompt: "Hello",
    });
    expect(row(session.id).view).toBe("terminal");
    expect(initialPrompt).toBe("Hello");
    expect(listQueue(session.id)).toHaveLength(0);
  });

  it("refuses a bad branch, an unknown machine and a remote worktree, making nothing", async () => {
    const repo = makeRepo();
    const project = createProject({ name: "repo4", workingDirectory: repo });
    const before = (
      db.prepare(`SELECT COUNT(*) AS n FROM sessions`).get() as { n: number }
    ).n;
    await expect(
      launchSession({
        projectId: project.id,
        agentType: "claude",
        useWorktree: true,
        baseBranch: "x; touch /tmp/p",
        prompt: "hi",
      })
    ).rejects.toThrow(/isn't a branch name/);
    await expect(
      launchSession({ agentType: "claude", hostId: "nope", prompt: "hi" })
    ).rejects.toThrow(/Unknown machine/);
    db.prepare(
      `INSERT INTO hosts (id, name, ssh_target) VALUES ('devbox', 'devbox', 'alice@devbox')`
    ).run();
    const remote = createProject({
      name: "remote",
      workingDirectory: "~/dev/remote",
      hostId: "devbox",
    });
    await expect(
      launchSession({
        projectId: remote.id,
        agentType: "claude",
        useWorktree: true,
        prompt: "hi",
      })
    ).rejects.toThrow(/not available on other machines/);
    expect(
      (db.prepare(`SELECT COUNT(*) AS n FROM sessions`).get() as { n: number })
        .n
    ).toBe(before);
  });

  it("holds a queue whose setup failed or was cut off, until it's sent by hand", () => {
    const seed = (id: string, setup: string | null, task: string | null) =>
      insertSessionRow(db, {
        id,
        name: id,
        working_directory: "/tmp",
        setup_status: setup,
        task_status: task,
      });
    seed("held", "failed", null);
    seed("busy", "running", null);
    seed("fine", "ok", null);
    seed("plain", null, null);
    seed("task", "failed", "running");
    // Set up fine, never had a setup, or a task (lib/tasks/start's): free.
    for (const id of ["fine", "plain", "task"])
      expect(holdsQueue(id)).toBe(false);
    // A setup that failed in this process, before the row says so.
    const view = startSetup("mem", "b");
    expect(holdsQueue("mem")).toBe(true);
    finishSetup("mem", view, "boom");
    expect(holdsQueue("mem")).toBe(true);
    expect(holdsQueue("held")).toBe(true);
    expect(settingUp("held")).toBe(false);
    // After a restart the in-memory setups are gone; the row still says.
    expect(settingUp("busy")).toBe(true);
    expect(holdsQueue("busy")).toBe(true);
    // Once they've sent a message by hand, it's an ordinary conversation.
    saveItem("held", {
      id: "user-1",
      kind: "user",
      text: "go",
      createdAt: Date.now(),
    } as ChatItem);
    expect(holdsQueue("held")).toBe(false);
  });

  it("fails setup when the fetch fails, rather than cut from an old base", async () => {
    const repo = makeRepo();
    git(repo, "remote", "add", "origin", path.join(tmpdir(), "aos-gone.git"));
    const project = createProject({ name: "repo5", workingDirectory: repo });
    const { session } = await launchSession({
      projectId: project.id,
      agentType: "claude",
      useWorktree: true,
      prompt: "Do it",
    });
    await until(() => !settingUp(session.id));
    expect(row(session.id)).toMatchObject({
      setup_status: "failed",
      worktree_path: null,
    });
    expect(row(session.id).setup_error).toMatch(
      /^Fetching main failed: (?!git |fatal:)\S/
    );
    expect(sent).toHaveLength(0);
  });

  it("marks a setup a restart cut off as failed, in the project's folder", () => {
    const repo = makeRepo();
    const project = createProject({ name: "repo3", workingDirectory: repo });
    db.prepare(
      `INSERT INTO sessions (id, name, working_directory, project_id, setup_status)
       VALUES ('cut', 'cut', '/nowhere', ?, 'running')`
    ).run(project.id);
    expect(failInterruptedSetups()).toBeGreaterThanOrEqual(1);
    expect(row("cut")).toMatchObject({
      setup_status: "failed",
      working_directory: repo,
    });
  });
});
