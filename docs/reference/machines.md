# Machines

Link another machine that runs AgentOS and its sessions show up next to
yours, with the same rows, menu and address. Their chats and terminals are
relayed through this server. Pick the machine on a draft to start a session
or task there, even for a project that only lives here (it finds or clones
the repository), and move a running terminal task between machines.

![A linked machine's sessions listed under its name in the sidebar](../../screenshots/machines.png)

Open the sidebar menu (⋯) → **Machines** and add one with a name and an ssh
target (`user@host` or an alias from `~/.ssh/config`). Requirements: key-based
ssh from the machine running AgentOS (no password prompts), and tmux on the
remote machine. **Test connection** checks both.

New projects can then pick a machine. Their sessions run in tmux there and
attach over one reused ssh connection per machine. Folders match across
machines relative to `~`, so `~/dev/app` on your laptop and on a server are
the same project.

On other machines, files, git, worktrees, dev servers and summarize are not
available yet; the terminal, status, rename and send-keys are.

## Names, and which machine you're on

Every screen names the machine serving the dashboard by its real hostname,
for example `spark-54423f (host)`: the Machines dialog, the draft's Machine
chip and Work across machines all read one source. Rename any machine from
its row (the pencil); renaming this one sets the name Work across machines
shows to your other machines too. A linked machine reports its OS, hostname
and addresses (`GET /api/machine`, allowed to linked machines), which show
under its name and are kept while it is offline.

**You're here** marks the machine your browser is on. The server only claims
it when the connection says so: an unproxied request from this machine, or one
from an address a linked machine reported. Through Connect or a proxy it can't
tell, so tap the pin on a row to say which machine you're using; that is
remembered in this browser.

A machine linked over Tailscale or ssh counts as linked in "On your AgentOS
account" too (matched by Connect id, else by name), so it isn't offered
**Link** again.

## Agents and models follow the machine

The draft's Agent menu lists the agents and models of the machine picked,
grouped by agent, as that machine reports them (installed, signed in, the
models each agent offers, including what OpenCode or Pi list). Models served by
a local Ollama appear in their own group; picking one switches the draft to the
agent that runs it (OpenCode, else Pi), and one nothing here can run is greyed
out. Change the machine and the agent falls back to one it has. A machine on an
older AgentOS can't report, and the menu says so. Tasks on another machine run
Claude Code only.

The machine switcher under the workspace name narrows the sidebar to one
machine's sessions and starts new scratch chats there.

## Sessions on a linked machine

Once a machine is linked (below), this AgentOS talks to the AgentOS running
there instead of running tmux over ssh. That machine owns its sessions: their
processes, chats and state. This one is a client of it, over HTTP and
WebSockets with the link's device token, and only ever connects out to it.

- The sessions its AgentOS runs are sessions here: each is mirrored (same id)
  as soon as it's listed, with the same row, menu and address as a local one.
  One whose folder is in a project you have for that machine sits with that
  project's sessions; the rest are listed under the machine's name. Its
  orchestrator and its tasks stay with it. **Elsewhere** is only for tmux
  sessions no AgentOS started.
- From the menu, rename, done (and its undo) and delete run on that machine.
  Fork, fresh start, move to project and check-ins are shown disabled with
  the reason. A new session started here on that machine is started by its
  AgentOS and opens in chat, like a local one.
- A session for a project here can start on a linked machine too: pick it in
  the draft's Machine chip. That machine finds the project by its repository
  or folder, or clones it, as for tasks. A machine that can't (no remote, a
  folder there that isn't a repository, no clone access, unreachable) is
  greyed out in the chip with the reason. The session sits with the project
  here.
- Starts are safe to retry: the draft's id is the start's key and the
  session's id, so a resend, or this machine retrying a start whose answer
  was lost, gets the session the first one made instead of a second.
- Terminals attach through its `/ws/terminal`, relayed by this server; one
  connection per session however many views show it, with flow control
  carried through. A dropped connection retries for two minutes, then says so.
- Chats open in the chat view through its `/ws/chat`, retried the same way
  while the chat stays open. Schedules and your own `aos send` aren't relayed
  there; agents' messages are (below).
- The orchestrator asks that machine for a linked task's screen before
  clearing it; a screen it can't get counts as possibly blocked.
- A session or task sent there runs on its Claude account of the same name as
  the one it has here, or is refused; its account and any wait for one show
  here ([accounts on linked machines](../decisions/2026-12-31-accounts-on-linked-machines.md)).
- ssh stays for machines that aren't linked. A row that can't be opened
  (the machine unreachable, a name tmux can't attach) is greyed out and says why.

## Messages between machines

Agents on two linked machines message each other with `aos send`, and an
orchestrator with its `send` tool. Each message arrives marked as from an agent
on the other machine, fenced as untrusted: never as you, and it can't approve
anything.

- **Who:** sessions and tasks there whose project is also in your workspace here
  (matched by repository, then folder). `aos peers` lists them. Use
  `<machine>/<name>` when a name exists on both.
- **Replies:** the linked machine only stores what it sends; this one collects
  it within a few seconds, or about a minute with no browser open.
- **Away:** messages wait and are retried for a day, then the sender is told.
- **Limits:** 30,000 characters; 30 messages per pair and 120 per machine in 10
  minutes.
- Both machines need a current AgentOS, and a session started before the update
  needs a restart first.

## Tasks on another machine

A machine that runs its own AgentOS can take tasks. Run AgentOS there (any
port behind your own front door, or plain 3011 on loopback plus a proxy), then
press **Link** (the chain icon) next to it in Machines. Linking asks that
AgentOS for a pairing code over ssh, where its loopback is trusted, and keeps
the device token it gets back. The token goes straight into this machine's
database and is never shown.

Once linked:

- **New task → Run on** picks the machine (`aos task --on devbox <project> ...`
  does the same). That machine creates the worktree, runs the agent and opens
  the PR on its own. This one lists the task in the sidebar and Tasks with its
  live state, opens its chat (or terminal) through that machine's AgentOS,
  and sends sign-off and drop to it (pinned to the reviewed commit). Opened
  while it still sets up, it shows that machine's setup steps and joins the
  agent once it starts. Tasks open as chats unless Terminal is picked.
- **Move** carries a running task between this machine and a linked one,
  either way. The source stops the agent, commits anything uncommitted as
  `wip: moving to <machine>`, pushes the branch and hands over Claude's
  conversation. The target finds the project by its git remote, then by its
  folder relative to `~`, and clones it when it has neither. It checks the
  branch out (reusing a worktree still on it), rewrites the conversation's
  paths and resumes it with `--resume`. The source keeps its row, marked moved.
  If the target refuses, the agent resumes where it was. If the source can't
  tell whether it arrived (a timeout, a restart), the task stays **Moving**:
  press Move again to finish it, or **Resume here**, which first asks the
  other machine whether it arrived. Tasks waiting on you (an escalated gate or
  an open ask) don't move yet.
- **Ports belong to the machine a task runs on.** The machine that runs it
  gives it a port slot from its own sessions and listeners, so the same slot on
  two machines never collides, and a linked machine's sessions never block a
  port here. A task that finds its port taken runs `aos port`, which names the
  holder on that machine and gives it a free one (`aos port --new` gives one
  more, for running several servers at once); that machine's health
  watcher tells an agent that waits on a port someone else holds.
- **An orchestrator's task moves too**, by the orchestrator's `move` tool (`task`,
  `machine`; `here` brings it back) or the Move button. Its state is re-keyed to
  the task's new session id in the same step it lands: brief and scope changes,
  plan file and phase, gate checks and failure counts, asks, wakes, queue
  order, arm, model and provider. Both machines need an AgentOS that can do
  it, and the arriving one must have the task's provider. The machine it lands
  on holds it for the orchestrator's machine alone: only that device can
  merge, arm, message, stop, done or read it, and the arriving machine's own
  orchestrator, armed merges and bulk done skip it. The orchestrator keeps
  judging the PR at its head, reads BLOCKED lines and open approvals from the
  task's chat there, and gets PR, CI, idle and plan events by polling that
  machine. Its messages arrive marked as from the orchestrator, never as
  yours. The task can `aos send` its orchestrator back: the machine it runs
  on only stores the message, and the orchestrator's machine pulls it and
  delivers it as that task's own. Moving it back stops its agent there and
  removes its worktree when nothing in it would be lost. Guards (write guard, shell deny list, attribution settings) run in
  the task's worker on either machine, and the task can't merge or push to
  the default branch. Moving counts toward the brakes and Pause refuses the
  tool.
- **A chat task moves the same way**, between turns: a running turn is let
  finish (up to 3 minutes, else the move is refused and it carries on here),
  and one waiting on your answer isn't moved. What's sent to it while its
  turn finishes waits in its queue and goes with it; once the move has packed
  the queue, sends are refused until it arrives. Its chat history, queue,
  access and plan settings go
  with it, and on arrival a chat worker resumes the same Claude conversation.
  Both machines need an AgentOS that can move chat tasks.

Works for any project. Requests to the other machine carry its device token,
so it can sit behind a proxy that never trusts loopback. Linking needs this
machine or the tailnet, and only pairs with the ssh target's own host name.
The orchestrator starts tasks on its own machine and moves them afterwards.

### Linking through AgentOS Connect

With AgentOS Connect Pro, Machines lists every machine on your account under
**On your AgentOS account**, online or not, with no ssh or tailnet needed.
Press **Link** next to one: this machine shows a 6-digit code, and the other
one shows a banner (and a row in its Machines) asking you to type it. Typing
it there needs that machine itself, its tailnet or a device with **Can
approve**. The other machine then shows a second code, which you type back
here to finish: only then does this machine link it. On a box with no
browser, `agent-os link accept 482913` takes the code and prints the one to
type back; `agent-os link` lists the account's machines and what's waiting,
and `agent-os link <name>` starts a link from the terminal and asks for the
code back. Three wrong codes end the request and each step lasts 5 minutes.
Both machines then list each other as linked, and you get a "New machine
linked" push. A machine already linked whose keys changed is refused until
you unlink it.

**Unlink** (or `agent-os unlink <name>`) works from either machine, after you
confirm (linking again needs a fresh pairing): it stops
trusting the other one here at once, then tells it, so it drops this one too
and its Machines says "Unlinked by <name>". If it can't be told (it's
offline), its next call here is refused and it learns then. The machine stays
listed, unlinked, while it still has projects or sessions; remove it after.
**Activity** on a linked machine lists every call between the two, both
ways, for 30 days.

A link is suspended, not removed, when the other machine leaves your Connect
account or your plan no longer includes linking (with an **Upgrade** link):
calls both ways are refused, and it comes back by itself, with no new codes,
when the machine is listed again with the same keys or the plan allows it. If
the Connect service can't be reached, links keep working on the keys they
paired with; after a day, Machines says since when it couldn't check. Calls between
machines linked this way are still being wired up; until then tasks run on
machines linked over ssh. How it's kept safe: [Security](security.md).

#### Work claims over Connect

Machines linked through Connect swap work claims (repo, branch, a one-line goal
and file paths, never code) once a minute, over the same signed envelope as
everything else. A suspended or unlinked link is skipped and the claims that
came through it are dropped at the next tick. A machine linked both ways is
asked once per tick, over its token link first. `claims.share` off stops it on
every link.
