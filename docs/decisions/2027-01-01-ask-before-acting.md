# Ask a project before acting

**Decision.** `before_acting` in agentos.json names a command from origin's default branch that has to exit 0 before AgentOS merges, starts queued work or runs a schedule. It is general: AgentOS has no idea of what the command decides.

- A person acting in the app is warned and can go ahead, so a broken command can't lock a project.
- A held recurring schedule is skipped and recorded; a one-off runs late.
- One command can answer for a workspace (`"for": "workspace"`).
- A new or changed command needs no approval per machine: merged code already runs there through `setup`. The orchestrator is told instead.
- The last check sits inside the one function that merges, as a required argument.

**Rejected.** A full checkout per question (slow on large repositories). A cached copy per commit (a file that could be edited between runs). `git archive` (attributes and filters can change the bytes; files are written from their blobs). Refusing `arm` while held (every PR would need arming again).
