import { afterEach, describe, expect, it } from "vitest";
import {
  claudeAuthFailed,
  claudeAuthMessage,
  clearClaudeAuthFailure,
  isClaudeAuthFailure,
  noteClaudeAuthFailure,
} from "./claude-auth-failure";
import { testProvider } from "../models/test-provider";
import { ANTHROPIC } from "../models/roles";
import { ClaudeMapper } from "../chat/drivers/claude-mapper";

afterEach(clearClaudeAuthFailure);

describe("isClaudeAuthFailure", () => {
  it.each([
    "Failed to authenticate: OAuth session expired and could not be refreshed",
    "OAuth session expired",
    "token could not be refreshed",
    "Invalid API key · Fix external API key",
    "Please run /login",
    "Not logged in",
  ])("matches %s", (t) => expect(isClaudeAuthFailure(t)).toBe(true));

  it("ignores other errors", () => {
    expect(isClaudeAuthFailure("Rate limit reached")).toBe(false);
    expect(isClaudeAuthFailure("ENOENT: no such file")).toBe(false);
    expect(isClaudeAuthFailure(undefined)).toBe(false);
  });
});

describe("claudeAuthMessage", () => {
  it("names the fix and keeps the raw text", () => {
    const m = claudeAuthMessage("Failed to authenticate: expired");
    expect(m).toContain("claude auth login");
    expect(m).toContain("Failed to authenticate: expired");
  });
  it("leaves other text alone", () => {
    expect(claudeAuthMessage("boom")).toBe("boom");
  });
});

describe("Settings check", () => {
  it("turns an auth failure into the hint and remembers it", async () => {
    const res = await testProvider(ANTHROPIC, undefined, {
      claude: async () => {
        throw new Error("claude -p failed: Failed to authenticate: OAuth");
      },
    });
    expect(res.ok).toBe(false);
    expect(res.message).toContain("claude auth login");
    expect(claudeAuthFailed()).toBe(true);
  });
  it("clears it once a call succeeds", async () => {
    noteClaudeAuthFailure();
    const res = await testProvider(ANTHROPIC, undefined, {
      claude: async () => ({}) as never,
    });
    expect(res.ok).toBe(true);
    expect(claudeAuthFailed()).toBe(false);
  });
});

describe("chat", () => {
  it("shows the hint for a failed turn", () => {
    const mapper = new ClaudeMapper();
    const events = mapper.map({
      type: "result",
      subtype: "success",
      is_error: true,
      result: "Failed to authenticate: OAuth session expired",
    } as never);
    const err = events.find(
      (e) => e.type === "item" && e.item.kind === "error"
    ) as { item: { message: string } };
    expect(err.item.message).toContain("claude auth login");
    expect(err.item.message).toContain("OAuth session expired");
  });
});
