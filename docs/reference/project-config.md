# Project config (`agentos.json`)

A project describes how its sessions run in `agentos.json` at the repository
root. Every field is optional:

```json
{
  "ports": { "RAILS_PORT": 3000, "VITE_PORT": 3100 },
  "env": { "STORAGE_PROVIDER": "disk" },
  "copy": [".env", "config/master.key"],
  "clone": ["node_modules"],
  "setup": ["bin/setup"],
  "dev": "bin/dev",
  "ready": { "url": "/up", "port": "RAILS_PORT" },
  "test": "bundle exec rspec",
  "browse": { "login": "/dev/login", "map": "docs/browsing.md" },
  "database": { "from": "app_development", "env": "DATABASE_NAME" },
  "notes": ["Kill your own server by port: lsof -ti tcp:$RAILS_PORT"],
  "merge": { "method": "squash" },
  "deploy": {
    "deployed": "~/.deploy/deployed",
    "health": "https://app.example.com/up"
  }
}
```

Without `copy`, a new worktree gets every root `.env*` (not `*.example`) and the main checkout's gitignored `CLAUDE.md`. With a `copy` list, only what it names is copied, so a project that wants its private notes in worktrees must name `CLAUDE.md` in it.

`caches` lists build caches seeded into each new worktree from the main
checkout, so its first typecheck or build starts warm; `*` is allowed in the
last segment (`*.tsbuildinfo`) and `[]` turns seeding off. Without it a Node
project gets `*.tsbuildinfo` and, with Next, `.next/cache` and `.next/dev/cache`
(per workspace folder too); the vitest cache is not a default, it only orders
tests. Seeding is copy-on-write (an APFS clone, or a reflink), or a plain copy
under 512 MB (`AGENTOS_CACHE_COPY_MAX_MB`) on a filesystem with neither. A cache
is seeded only when it was written since the worktree's base commit and is
under 1 GB (`AGENTOS_CACHE_CLONE_MAX_MB`): an old or huge one made the first
build slower than starting empty. It is never hardlinked or symlinked, so
nothing a worktree writes reaches the main checkout, and it is skipped when git
doesn't ignore it or the worktree already has it. It never fails a setup, and
`AGENTOS_NO_BUILD_CACHES=1` switches it off. Other stacks add their defaults in
`lib/worktree-deps/caches.ts`.

`fast.waitFor` names the CI checks a **fast** project's merge waits for, as
GitHub shows them on the PR (matched exactly):

```json
{ "fast": { "waitFor": ["Static"] } }
```

The PR merges once every named check has passed on its exact head commit,
without waiting for the rest of CI. A failed one holds the merge. One that
never appears, or doesn't finish within 10 minutes, stops holding it, so a CI
outage can't block the project. With none named a fast PR merges as soon as it
opens. Production projects ignore it.

Once a named check has failed on a commit, only a pass of every named check
merges it, however long a re-run takes. A skipped named check counts as
passed only once all of CI passes. If the config file can't be read, a fast
project's merges are refused until it is fixed (`sign_off` with `direct` still
merges). A name is one line of up to 100 characters. See
[Fast projects](orchestrator.md).

`merge` sets the project's merge method and branch clean-up (see
[Merging settings](../guides/tasks.md)).

`deploy` is how [Away mode](orchestrator.md) checks a merge went live: `deployed`
is a file your deploy writes the deployed commit to, `failed` (optional) one it
writes a commit whose deploy failed to, and `health` (optional) a URL that
answers 2xx once the server is back (a path alone is this AgentOS server's own,
as this repository's `agentos.json` uses with `scripts/autodeploy`'s state
files). A merge counts as deployed once the `deployed` commit contains it and
`health` answers; as failed when the `failed` commit contains it, the server
doesn't come back within 3 minutes (or, when its health answer has a
`startedAt`, hasn't restarted since the merge), or it isn't deployed `within_minutes`
(30) after the merge. No `deployed` file on the machine means nothing deploys
there, and nothing is checked.

Every task and worktree session takes a **port slot**, and each named port is
`base + slot` (a project with no `ports` still gets a `PORT` from 3100), so
parallel sessions never share a dev server port. The slot is kept on the
session and freed when it's done or deleted (an archived or merged one's once
its agent has stopped). The ports and
`env` are exported to the setup commands, the agent and its terminals; a port
always wins over an `env` entry of the same name, and `env` can't set names a
shell, runtime, git or the agent reads (`PATH`, `NODE_OPTIONS`, `TERM`,
`GIT_*`, `ANTHROPIC_*`, `AGENTOS_*`…): a config that sets one, such as
`NODE_OPTIONS` or `TERM`, is refused, and the error names the variable and why. The agent's brief gets a
short **Running this project** section (just its ports when the project has
no `agentos.json`): its ports, the dev command, how to
wait for `ready` in one backgrounded call, the test command, the login URL on
its own port, the browsing map and the notes. Only declared fields are
mentioned, and `env` values never are. Keep secrets out of the file: it is
committed.

Ports are judged per machine: a linked machine's sessions never block a port
here, and a port the Dev Servers panel runs a server on is never handed out.
Before starting a server the agent runs **`aos port [NAME|PORT]`**: it says
whether its ports are free, names who holds a taken one (a session, the panel,
a Windows process under WSL 2, or a PID and folder outside AgentOS), moves the
session's port to the next free one, and repeats the brief's lines with the new
value (exit 3 when it moved one or the port named is someone else's).

A session's ports stay the same on every call. To run more than one server at
once (parallel test runs), get one port per server with **`aos port --new`**:
each call prints a different free port, reserved for the session (`--json` adds
`expiresInSeconds`). A reservation is held while something listens on it,
lapses after 5 minutes if nothing does, and is released when the session ends.
A session holds at most 20. A
`package.json` server script, `agentos.json` `dev` or Vite config that
hardcodes a port (`-p 3000`, `--port=3000`, `PORT=3000`, `server.port`) gets a
line in the brief with the command to run on the session's own port instead.

With `database`, every task and worktree session gets its **own Postgres
database**, a copy of `from` named `<from>_aos_<hash of the session>`, made
before setup runs and exported as `env` (default `DATABASE_NAME`, plus
`PGPORT`/`DATABASE_PORT` and `PGHOST`/`DATABASE_HOST` when `port`/`host` are
set), so one session's migrations never reach another's. It's copied with
`pg_dump` into a database created from `template0`, not `createdb -T <from>`,
which refuses while the dev server is connected to `from`. Only a local server
is used (`host` may be `localhost`, `127.0.0.1`, `::1` or one socket folder), and
`from` must be a plain database name. A copy left by an earlier start of the
same session is reused. When Postgres isn't answering or the copy fails, the
session still starts, without one, and its brief says so. The copy is dropped
when the session is done, merged, dropped, moved away or deleted, and only one AgentOS made
for that session (its comment names the session): `from` and any other
database are never touched.

The file is validated against
[agentos.schema.json](../../lib/project-config/agentos.schema.json); a broken one
fails the setup with every bad field named, rather than being ignored. Without
an `agentos.json`, a `.dispatch.json` is read with the same meanings, then the
legacy `.agent-os/worktrees.json` and `.agent-os.json`. The config is always
read from the main checkout, so an agent can't change its own environment by
editing it, and the merge gates flag an edit to it as agent config. The full
schema, including the fields later releases implement (MCP servers, apps,
recipes), is in
[docs/decisions/2026-10-10-agentos-json.md](../decisions/2026-10-10-agentos-json.md).

## iOS simulator for tasks

On a Mac, a task on an iOS app can boot a simulator of its own, put a debug
build of its worktree on it, tap through screens, read the accessibility tree
and take screenshots, to check a UI fix before anyone installs a release
build. A project opts in with a `simulator` block in `agentos.json`:

```json
{
  "ports": { "METRO_PORT": 8100 },
  "simulator": {
    "start": "npm run sim",
    "app": "com.example.app",
    "device": "iPhone 17"
  }
}
```

`start` runs in the task's worktree with `SIMULATOR_UDID` (and the task's
ports) in its environment. It builds if needed, installs the app on that
device and exits 0 once the app is up; AgentOS builds nothing itself, because
the project knows its native fingerprint and what to cache. `app` is the
bundle id, and `device` the model (default `iPhone 17`).

A project without the block gets nothing: no brief lines and no tools. A task
declares nothing and chooses nothing; it runs:

```bash
aos sim open [--no-wait]   # make its simulator, run start; waits until it is up
aos sim status | close
aos sim snapshot -i        # accessibility tree with @e1, @e2... refs
aos sim click @e3 | fill @e5 "text" | scroll | swipe | back | home | find | wait
aos sim screenshot [path]  # prints a PNG path under ~/.agent-os/simulators/<task>/shots
aos sim logs --last 2m     # the app's recent log
```

- **Driving** is [agent-device](https://github.com/callstack/agent-device) (MIT),
  pinned and installed on first use into `~/.agent-os/tools`, with its own
  state dir. Only the commands above are accepted; the device and session are
  filled in by the server, so a task can only reach its own simulator.
- **One simulator per task**, cloned from a base device AgentOS makes once on
  the newest iOS runtime. At most two are booted at once across all tasks
  (`AGENTOS_SIMULATOR_MAX`); one idle for 15 minutes is shut down and boots
  again on its next command. The XCTest runner builds the first time per Xcode
  version (minutes), then is cached.
- **Cleanup**: a task's simulator is deleted when it is done, signed off,
  dropped, deleted or moved away, and shut down when stopped. A sweep at start
  and every 5 minutes also removes those of tasks that ended or crashed.
  Devices are named with a per-database prefix and only those are ever
  touched, so a dev instance and the real one never reap each other's.
- **Mac only.** On any other machine, including a linked one a task was moved
  to, the brief says the simulator is unavailable and `aos sim` says the same;
  nothing is forwarded between machines.
- **Optional.** No merge, review or release check reads simulator state.
  Screenshots are written outside the worktree, and the brief tells the task
  not to put them in commits or PR bodies unless they belong there.

## Ask before acting

```json
{ "before_acting": { "run": ["tools/may-act"], "files": ["tools"] } }
```

AgentOS runs the command before it merges, starts queued work or runs a schedule for the project. Exit 0 goes ahead. Anything else, no answer in 15 seconds, or a command that can't run holds the action, and the first line it printed is the reason.

| Key     | Meaning                                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------------- |
| `run`   | The command and its arguments, never a shell line. The first item is a file in the repository.                      |
| `files` | Every file or folder the command needs. Default: the command itself. At most 50 files and 1 MB.                     |
| `for`   | `"project"` (default), or `"workspace"` to answer for every project in the workspace and for schedules without one. |

**Where it comes from.** The setting and `files` are read from origin's default branch, never from a branch, a worktree or an uncommitted edit, and copied into a temporary folder for each run. A file not listed in `files` isn't there. AgentOS fetches that branch at most every 5 minutes, and always right before a merge. A repository whose first `before_acting` was just merged is covered once something fetches it.

**What the command gets.** `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_ALL` and `TMPDIR`; no AgentOS variables, keys, tokens or ssh agent, and nothing about the PR or task. If it talks to your git host, use an https remote with a stored sign-in.

**What it doesn't protect against.** With `HOME` the command can read anything your user can, and it has the network: it is not a sandbox. Programs on the machine and files it opens by absolute path aren't pinned. A process already running as your user could move the git ref.

**While it says no:**

- Armed PRs stay armed and aren't judged, reviewed or counted; they merge after a yes if their gates still pass.
- `sign_off` and `done` refuse with "Held"; call them again later.
- Queued tasks wait in line, and starts by an agent join the queue.
- A recurring schedule skips that run and records why. A one-off runs later.
- In the app, Sign off & merge, Start now and Run now show the reason and let you go ahead, which is also how you merge a fix for a broken command.

AgentOS asks again every minute. The orchestrator gets one event when a hold starts and one when it ends.

Not asked: starting a new task or recipe yourself, resuming or continuing work that already started, and merges made outside AgentOS (on GitHub, or `gh` in a shell).
