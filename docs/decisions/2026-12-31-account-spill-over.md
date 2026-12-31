# Moving sessions between Claude accounts

**Decision.** A Claude chat whose account is nearly full, or refused a turn for
its limit, carries on with the same conversation on another account with room.
On by default. This replaces the "no silent switching" rule of
[a Claude account per workspace](2026-12-31-claude-account-per-workspace.md)
for a full account only: an account that is turned off, or a home account whose
token can't be read, still fails the start.

**Why sticky.** A move probably re-reads the whole conversation at full price.
A session stays on its account until that one is near the limit (95%), and
goes back to its home only once its prompt cache has expired anyway. Use only
falls at a reset, so it can't flap.

**Judging an account.** Every window it currently reports, on the last value
seen: use only rises until the reset. A reading's `status` is the whole
event's, not that window's, so a window is full only by its percentage. A
refusal is its own fact (`account_refusals`), per model family when only that
family's limit was hit.

**How it moves.** The worker's existing retire: it closes between turns and the
next one resumes the conversation on the account chosen then. Background work
ends with the process, so a near-limit move waits for it (30 minutes), then
stays put until a turn is refused.

**After a refusal.** AgentOS queues "continue from where you stopped" ahead of
everything waiting. The refused message is never resent: its tools may have
run. If the continue is refused before doing anything, the session holds until
the reset. A guest's prompt and a compaction get no continue.

**Holds** live in SQLite (`session_accounts`), so they survive a restart. A
server ticker releases them, a few at a time.

**Starts** are refused only when no account the workspace may use has room.

**Not covered.** Running terminal sessions aren't moved: AgentOS doesn't own
their turn boundary, so a relaunch could cut off typing or a tool. SSH hosts
only have their own login. An account with paid extra usage is treated as full
at 100%, so its sessions wait rather than spend it. Discovery and the daily
rollup stay on main.

**Alternative rejected.** Balancing sessions across accounts by use: it moves
conversations constantly and pays the re-read each time.

## Added after review

- The statusline's limits file is read only while there is one account: with more, a terminal session on another could write its figures there.
- A session has at most one queued continue.
- A resume whose agent fails to start is held and retried with a backoff (30 seconds, doubling to 30 minutes), showing the error.
- A refusal with no reset time never borrows another window's: it is retried after 30 minutes.
