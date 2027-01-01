# Agents on two linked machines message each other

## Context

An orchestrator couldn't message a session started on a linked machine, and
only a task it had put there could message it back. The refusal was on
purpose: a server-side send to the other machine's chat arrived as an ordinary
client send, so an agent's words read as the user's.

## Decision

- **The receiving server sets the origin.** A relayed message is delivered by
  the machine that gets it, which writes the whole line: origin `peer`, the
  sender's name, the other machine's name from its own device or link record,
  the body fenced as untrusted, and that it can't approve, answer an ask, pass a
  gate or clear a hard line. The request has no field for any of that.
- **One direction of connection.** The linking machine sends its own through the
  task message route and pulls the other's through the held-replies route. The
  linked machine only stores; it gets no link, token or address.
- **The sending session is proven.** Each agent gets `AGENTOS_SESSION_KEY`, an
  HMAC of its id under a server secret, and a message leaves the machine only
  with a matching one. It stops a session naming another; processes of the same
  OS user can still read each other's environment.
- **Scope is decided by the linking machine.** A remote project maps to a local
  one by repository, then folder, and the sender's workspace (or project) must
  hold it. The linked machine is told only the names and ids of the
  orchestrators each session may message, and the linking machine checks the
  recipient again on the pull. A linked machine's own orchestrator can only be
  replied to.
- **Once.** Every message has a UUID, stored before delivery. A terminal marked
  as being typed into is never typed into again; the message waits in the inbox.
- **An older machine gets nothing** (capability `session-relay-1`): its routes
  would show the text as the user's.

The orchestrator's messages to a task it holds there keep their own form: they
are its direction to its own task, so they aren't fenced as a stranger's.

## If either machine may lead later

The relay names a counterpart, not a direction, and ids are UUIDs. Leading from
either machine still needs a shared workspace identity, one leader at a time,
a handover of the leader's state, and a way for the linked side's requests to be
pulled and separately authorized.
