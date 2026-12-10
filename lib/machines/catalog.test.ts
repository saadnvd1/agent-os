import { beforeEach, describe, expect, it, vi } from "vitest";

const probes = vi.hoisted(() => ({
  value: {} as Record<string, unknown>,
}));
const found = vi.hoisted(() => ({
  value: {} as Record<string, { value: string; label: string }[]>,
  fail: new Set<string>(),
}));
const tags = vi.hoisted(() => ({ value: [] as string[] }));

vi.mock("../agents/probe", () => ({
  probeAgents: async () => probes.value,
}));
vi.mock("../chat/discovered-models", () => ({
  discoveredModels: async (agent: string) => {
    if (found.fail.has(agent)) throw new Error("no server");
    return found.value[agent] ?? [];
  },
}));
vi.mock("./ollama", () => ({ ollamaModels: async () => tags.value }));

import { getDb } from "@/lib/db";
import { setModelSettings, setWorkspaceModels } from "../models/config";
import { createWorkspace, setProjectWorkspace } from "../workspaces";
import { machineCatalog, ollamaRunner } from "./catalog";

const omniroute = {
  id: "omniroute",
  label: "OmniRoute (local)",
  api: "anthropic" as const,
  baseUrl: "https://omniroute.example.test",
  auth: { kind: "env" as const, name: "OMNIROUTE_API_KEY" },
  authHeader: "bearer" as const,
  models: ["agy/claude-sonnet-5-5-medium", "auto/coding"],
  enabled: true,
};

beforeEach(() => {
  probes.value = {
    claude: { installed: true, auth: "ready" },
    opencode: { installed: true, auth: "ready" },
    codex: { installed: false, auth: "unknown", hint: "npm i -g codex" },
  };
  found.value = {};
  found.fail = new Set();
  tags.value = [];
});

describe("machineCatalog", () => {
  it("groups models by agent and keeps uninstalled agents, flagged", async () => {
    found.value.opencode = [{ value: "ollama/qwen3:27b", label: "Qwen" }];
    const { agents } = await machineCatalog();
    const claude = agents.find((a) => a.agent === "claude")!;
    expect(claude.models.map((m) => m.value)).toContain("opus");
    expect(claude.taskBlocked).toBeNull();
    const oc = agents.find((a) => a.agent === "opencode")!;
    expect(oc.models.map((m) => m.value)).toEqual([
      "default",
      "ollama/qwen3:27b",
    ]);
    expect(oc.taskBlocked).toMatch(/Claude Code only/);
    const codex = agents.find((a) => a.agent === "codex")!;
    expect(codex).toMatchObject({ installed: false, hint: "npm i -g codex" });
  });

  it("reports what the project last ran with", async () => {
    getDb()
      .prepare(
        `INSERT INTO projects (id, name, working_directory) VALUES ('cat-proj', 'cat-proj', '/tmp')`
      )
      .run();
    getDb()
      .prepare(
        `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type, model)
         VALUES ('cat-recent', 'r', 'r', '/tmp', 'cat-proj', 'opencode', 'default')`
      )
      .run();
    expect((await machineCatalog("cat-proj")).recent).toEqual([
      { agent: "opencode", model: "default" },
    ]);
    expect((await machineCatalog()).recent).toEqual([]);
    getDb().prepare(`DELETE FROM sessions WHERE id = 'cat-recent'`).run();
    getDb().prepare(`DELETE FROM projects WHERE id = 'cat-proj'`).run();
  });

  it("lists other providers' models under Claude, and a workspace's routed default", async () => {
    getDb().prepare(`DELETE FROM settings WHERE key LIKE 'models%'`).run();
    setModelSettings({ providers: [omniroute] });
    const claude = async (project?: string) =>
      (await machineCatalog(project ?? null)).agents.find(
        (a) => a.agent === "claude"
      )!;
    const plain = await claude();
    expect(plain.models).toContainEqual(
      expect.objectContaining({
        value: "omniroute/auto/coding",
        label: "auto/coding",
        group: "OmniRoute (local)",
      })
    );
    // Presets that are off are listed greyed, with why.
    expect(
      plain.models.find((m) => m.value === "deepseek/deepseek-flash")?.disabled
    ).toMatch(/turned off/);
    expect(plain.defaultModel).toBe("opus");

    const w = createWorkspace("Trading");
    getDb()
      .prepare(
        `INSERT INTO projects (id, name, working_directory) VALUES ('cat-routed', 'cat-routed', '/tmp')`
      )
      .run();
    setProjectWorkspace("cat-routed", w.id);
    setWorkspaceModels(w.id, {
      roles: { interactive: "omniroute/agy/claude-sonnet-5-5-medium" },
    });
    expect((await claude("cat-routed")).defaultModel).toBe(
      "omniroute/agy/claude-sonnet-5-5-medium"
    );
    expect((await claude()).defaultModel).toBe("opus");

    // A routed session is offered again by its ref.
    getDb()
      .prepare(
        `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type, model, model_provider)
         VALUES ('cat-routed-s', 'r', 'r', '/tmp', 'cat-routed', 'claude', 'auto/coding', 'omniroute')`
      )
      .run();
    expect((await machineCatalog("cat-routed")).recent).toEqual([
      { agent: "claude", model: "omniroute/auto/coding" },
    ]);
    getDb().prepare(`DELETE FROM sessions WHERE id = 'cat-routed-s'`).run();
    getDb().prepare(`DELETE FROM projects WHERE id = 'cat-routed'`).run();
    getDb().prepare(`DELETE FROM settings WHERE key LIKE 'models%'`).run();
  });

  it("keeps the fixed list and says why when discovery fails", async () => {
    found.fail.add("opencode");
    const oc = (await machineCatalog()).agents.find(
      (a) => a.agent === "opencode"
    )!;
    expect(oc.models.map((m) => m.value)).toEqual(["default"]);
    expect(oc.modelsError).toBe("no server");
  });

  it("maps an Ollama model to the agent that lists it", async () => {
    tags.value = ["qwen3:27b", "mystery:1b"];
    found.value.opencode = [{ value: "ollama/qwen3:27b", label: "Qwen" }];
    const { ollama } = await machineCatalog();
    expect(ollama).toEqual([
      {
        name: "qwen3:27b",
        runsWith: { agent: "opencode", model: "ollama/qwen3:27b" },
      },
      { name: "mystery:1b", runsWith: null },
    ]);
  });
});

describe("ollamaRunner", () => {
  it("prefers OpenCode, then Pi, and matches an Ollama provider by tag", () => {
    const both = {
      opencode: [{ value: "ollama/x:1", label: "x" }],
      pi: [{ value: "local/x:1", label: "x", description: "ollama" }],
    };
    expect(ollamaRunner("x:1", both)?.agent).toBe("opencode");
    expect(ollamaRunner("x:1", { pi: both.pi })).toEqual({
      agent: "pi",
      model: "local/x:1",
    });
    expect(
      ollamaRunner("x:1", { pi: [{ value: "openai/x:1", label: "x" }] })
    ).toBeNull();
  });
});
