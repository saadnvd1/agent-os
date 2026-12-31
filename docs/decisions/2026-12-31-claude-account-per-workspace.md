# A Claude account per workspace

**Decision.** AgentOS keeps a list of Claude accounts: the built-in `main` (this
machine's own sign-in, which sets no token) and any number of others, each a
name and a tokenvault reference. A workspace runs its Claude agents on one of
them. The token is read when an agent process starts and passed as
`CLAUDE_CODE_OAUTH_TOKEN`; only the reference is stored.

**No silent switching.** A token that can't be read, or an account that is
turned off, fails the start with a message naming the account. Queued tasks
wait and start when it's back on; other starts fail; running agents carry on.
This applies to `main` too. An account a workspace uses can't be removed.
Automatic switching is a separate feature and nothing here assumes two
accounts.

**Windows.** Readings, the weekly estimate, brakes, queue and loops are per
account. Every window the account currently reports is judged, weekly
included. "Currently reports" means sampled within 15 minutes of that
account's newest sample: accounts differ, and one can report both windows
while another reports only the weekly one. A window that isn't reported
neither blocks nor counts as an error. This changes one rule in
`2026-10-13-agentos-samples-usage-window.md`: an account with nothing sampled
no longer refuses starts, since the start is what takes the first sample. A
stale window near its cap still refuses until it resets.

**What uses which account.** Chat and terminal Claude sessions, orchestrators
and workspace one-shot calls use the workspace's account. Sessions with no
workspace use `main`. Sessions on another provider or a routed model never get
the token. Command and model discovery, and the daily rollup's weekly figure,
stay on `main`. A terminal session on an SSH host can't use a non-main account
and says so. An agent's own shell can read the token it runs on, as it can any
variable in its environment.

**Resume across accounts.** A conversation started on `main`, with signed
thinking, resumed under a second account through the SDK and was accepted
without `--allow-account-switch`, so AgentOS doesn't pass it.

**Restarts.** An idle chat with a background shell command survives a server
restart, including one onto a new build: the worker and the command keep
running and the chat answers afterwards. A restart during a turn was not
tested.

**Alternatives.** Swapping the machine's sign-in (moves every agent at once);
storing tokens in the database (a second place for a secret to leak from);
falling back to `main` when a token is missing (spends the wrong subscription
without saying so).
