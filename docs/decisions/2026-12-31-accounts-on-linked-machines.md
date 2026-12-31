# Claude accounts on linked machines

**Decision.** Work sent to a linked machine takes the **name** of its home
account with it. That machine runs it on its own account of that name. The
token, and where it's kept, never leave the machine that holds them.

**Why a name.** Workspaces, accounts and logins are each machine's own, so a
session there had no workspace to take an account from and ran on that
machine's own login. Sending a name needs no shared setup and no secret.

**The rules.**

- Give each machine an account with the same name. Each needs its own token, in
  its tokenvault or its Keychain (`lib/models/secrets.ts`). Environment
  variables aren't accepted.
- No single account of that name there, or one that's turned off, refuses the
  start or move before anything is cloned or created. It never falls back to
  that machine's own login.
- **Main** carries nothing: that machine's own setup decides.
- The home is kept (`session_home_accounts`) only when the machine's workspace
  would have picked another, and a fork gets a copy of it (other work a session starts does not). An account that
  unfinished work was sent with can't be removed.
- Moving a task carries the account it has there, so it comes back to the same
  one. A machine on an older version ignores the name; the sender logs that.
- A queued task placed on a linked machine that refuses the name skips that
  machine and stays queued.
- Sessions already running on a linked machine aren't changed.

**Seeing it.** The machine that runs a session reports its account and why it
waits; the one mirroring it keeps both (`mirror_accounts`), and its
orchestrator never reads such a session as idle. Settings lists each linked
machine's accounts from `GET /api/accounts/summary`: names, whether each is on,
the use last seen and recent moves. Changes are made on that machine.

**Not shared: readings.** A rate-limit event reports the whole account's use,
so each machine learns the true figure whenever one of its agents runs. An idle
machine's figure is stale until then; two machines filling one account both
move when they cross the line or are refused.

**Setting one up on macOS.** Keychain items are only readable from a login
session: add the token there, and check that AgentOS's own service can read it.
