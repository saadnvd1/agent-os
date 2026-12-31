import { describe, expect, it } from "vitest";
import { createLimitWatch } from "./claude-limit";
import type { ClaudeMessage } from "./claude-mapper";

const event = (info: object) =>
  ({ type: "rate_limit_event", rate_limit_info: info }) as ClaudeMessage;
const said = (text: string, over: object = {}) =>
  ({
    type: "assistant",
    error: "rate_limit",
    message: { content: [{ type: "text", text }] },
    ...over,
  }) as ClaudeMessage;

describe("the limit watch", () => {
  it("reads a refusal with its window and reset", () => {
    const watch = createLimitWatch();
    watch(
      event({ status: "rejected", rateLimitType: "five_hour", resetsAt: 100 })
    );
    expect(watch(said("You've hit your 5-hour limit · resets 3pm"))).toEqual([
      {
        type: "limit_refused",
        scope: "all",
        window: "five_hour",
        resetsAt: 100_000,
      },
    ]);
    // Told once per turn.
    expect(watch(said("You've hit your limit"))).toEqual([]);
  });

  it("scopes a per-model weekly limit", () => {
    const watch = createLimitWatch();
    watch(event({ status: "rejected", rateLimitType: "seven_day_opus" }));
    expect(watch(said("limit"))).toMatchObject([
      { scope: "opus", window: null, resetsAt: null },
    ]);
  });

  it("ignores a passing 429 and a subagent's", () => {
    const watch = createLimitWatch();
    expect(watch(said("API Error: 429 rate_limit_error"))).toEqual([]);
    expect(
      watch(said("You've hit your limit", { parent_tool_use_id: "t1" }))
    ).toEqual([]);
  });

  it("ignores a rejection covered by extra usage", () => {
    const watch = createLimitWatch();
    watch(event({ status: "rejected", isUsingOverage: true }));
    expect(watch(said("slow down"))).toEqual([]);
  });

  it("reports the CLI waiting it out by itself", () => {
    const watch = createLimitWatch();
    expect(
      watch({
        type: "system",
        subtype: "api_retry",
        usage_limit: { rate_limit_type: "seven_day", resets_at: 5 },
      } as ClaudeMessage)
    ).toMatchObject([{ waiting: true, window: "seven_day", resetsAt: 5000 }]);
    expect(
      createLimitWatch()({ type: "system", subtype: "api_retry" })
    ).toEqual([]);
  });
});
