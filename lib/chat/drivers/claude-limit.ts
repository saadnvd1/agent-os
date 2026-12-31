/**
 * Spots a turn the account refused for its limit, as against a rate limit
 * that passes by itself. Main thread only: a subagent's refusal reaches the
 * agent as a tool result.
 */

import type { DriverEvent, LimitRefusal } from "../events";
import type { ClaudeMessage } from "./claude-mapper";

const LIMIT_TEXT = /(hit|reached) your .{0,40}limit/i;

interface Info {
  status?: string;
  rateLimitType?: string;
  resetsAt?: number;
  isUsingOverage?: boolean;
}

const scopeOf = (type?: string): LimitRefusal["scope"] =>
  type === "seven_day_opus"
    ? "opus"
    : type === "seven_day_sonnet"
      ? "sonnet"
      : "all";

const windowOf = (type?: string): LimitRefusal["window"] =>
  type === "five_hour" || type === "seven_day" ? type : null;

const refusal = (
  type: string | undefined,
  resetsAt: number | undefined,
  waiting = false
): DriverEvent => ({
  type: "limit_refused",
  scope: scopeOf(type),
  window: windowOf(type),
  resetsAt: typeof resetsAt === "number" ? resetsAt * 1000 : null,
  ...(waiting && { waiting }),
});

export function createLimitWatch() {
  // The last rejected reading since the previous turn ended.
  let rejected: Info | null = null;
  let told = false;

  return (m: ClaudeMessage): DriverEvent[] => {
    if (m.type === "result") {
      rejected = null;
      told = false;
      return [];
    }
    if (m.type === "rate_limit_event") {
      const info = (m as { rate_limit_info?: Info }).rate_limit_info;
      if (info?.status === "rejected" && !info.isUsingOverage) rejected = info;
      return [];
    }
    if (told || m.parent_tool_use_id) return [];
    // The CLI waiting out the limit by itself, possibly for hours.
    if (m.type === "system" && m.subtype === "api_retry") {
      const usage = (
        m as { usage_limit?: { rate_limit_type?: string; resets_at?: number } }
      ).usage_limit;
      if (!usage) return [];
      told = true;
      return [refusal(usage.rate_limit_type, usage.resets_at, true)];
    }
    if (m.type !== "assistant") return [];
    if ((m as { error?: string }).error !== "rate_limit") return [];
    const content = Array.isArray(m.message?.content) ? m.message.content : [];
    if (!rejected && !content.some((b) => LIMIT_TEXT.test(b.text ?? "")))
      return [];
    told = true;
    return [refusal(rejected?.rateLimitType, rejected?.resetsAt)];
  };
}
