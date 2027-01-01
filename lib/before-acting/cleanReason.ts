import { redact } from "../orchestrator/untrusted";

const MAX = 200;
const ANSI = /\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?|.)/g;
// Control characters and the invisible ones that reorder or hide text.
const HIDDEN =
  /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

// The first line a command printed, safe to show: one line, no colour or
// control codes, nothing token-shaped.
export function cleanReason(output: string): string {
  const line =
    output
      .replace(ANSI, "")
      .split(/\r?\n|\r/)
      .map((l) => l.replace(HIDDEN, " ").trim())
      .find(Boolean) ?? "";
  return redact(line).slice(0, MAX);
}
