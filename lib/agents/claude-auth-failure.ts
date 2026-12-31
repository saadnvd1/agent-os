/**
 * The Claude CLI's own words when its sign-in has lapsed, in one place: chat,
 * the Settings check and the agent probe all read them from here. Saved
 * credentials can look fine while the token behind them is expired.
 */

export const CLAUDE_LOGIN_HINT = "Run `claude auth login` in a terminal";

const AUTH_FAILURE =
  /failed to authenticate|oauth session expired|could not be refreshed|invalid api key|please run \/login|not logged in/i;

export function isClaudeAuthFailure(text: string | undefined): boolean {
  return !!text && AUTH_FAILURE.test(text);
}

// The fix first, the CLI's text kept as detail. Anything else is untouched.
// `account` names a session on a token of its own (lib/accounts): signing
// this machine in again wouldn't help it.
export function claudeAuthMessage(raw: string, account?: string): string {
  if (!isClaudeAuthFailure(raw)) return raw;
  if (account)
    return `The token for the Claude account "${account}" was refused. Replace it in your secrets store, then retry.\n\n${raw.trim()}`;
  return `Claude is signed out. Run \`claude auth login\` in a terminal on the machine AgentOS runs on, then retry.\n\n${raw.trim()}`;
}

// Set by a Claude call that failed to sign in (this process only), until a
// later one succeeds.
let failedAt: number | null = null;

export const noteClaudeAuthFailure = () => {
  failedAt = Date.now();
};
export const clearClaudeAuthFailure = () => {
  failedAt = null;
};
export const claudeAuthFailed = () => failedAt !== null;
