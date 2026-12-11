import { describe, expect, it } from "vitest";
import type { ModelChoice } from "../models/catalog";
import { routedClaudeModels } from "./routed-models";

const choice = (
  ref: string,
  extra: Partial<ModelChoice> = {}
): ModelChoice => ({
  ref,
  label: ref.split("/").slice(1).join("/"),
  group: "OmniRoute (local)",
  agent: "claude",
  locality: "local",
  availability: { state: "up", checkedAt: null },
  gateCapable: true,
  toolUse: true,
  ...extra,
});

describe("routedClaudeModels", () => {
  it("lists other providers' Claude Code models by their full ref", () => {
    expect(
      routedClaudeModels([
        choice("anthropic/claude-opus-5-5"),
        choice("omniroute/agy/claude-sonnet-5-5-medium"),
        choice("pi/local/qwen3", { agent: "pi" }),
      ])
    ).toEqual([
      {
        value: "omniroute/agy/claude-sonnet-5-5-medium",
        label: "agy/claude-sonnet-5-5-medium",
        group: "OmniRoute (local)",
        description: "Runs as a chat",
      },
    ]);
  });

  it("greys a model whose provider is off or whose server isn't answering", () => {
    const [off, down] = routedClaudeModels([
      choice("deepseek/deepseek-flash", {
        unusable: "The DeepSeek provider is turned off",
      }),
      choice("omniroute/auto", {
        availability: { state: "down", checkedAt: null, error: "ECONNREFUSED" },
      }),
    ]);
    expect(off.disabled).toBe("The DeepSeek provider is turned off");
    expect(down.disabled).toBe("Not answering (ECONNREFUSED)");
  });
});
