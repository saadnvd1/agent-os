/**
 * A terminal Claude session's account, added to the command the browser asked
 * to run. tmux runs that command only when it creates the session, so one
 * already running keeps the account it started on.
 */

import { execFile } from "child_process";
import type { AttachSpec } from "../hosts/attach";
import { launchAccount } from "./for-session";
import { accountShell, remoteAccountShell, sessionAccount } from "./resolve";
import { getSessionRow } from "./session";
import { recordAccountStart } from "./starts";

export function applyAccount(spec: AttachSpec, remote: boolean): void {
  const session = spec.sessionId ? getSessionRow(spec.sessionId) : undefined;
  if (session?.agent_type !== "claude" || session.model_provider) return;
  // An ssh host has only its own login, so nothing moves there.
  const account = remote ? sessionAccount(session) : launchAccount(session);
  spec.command = `${(remote ? remoteAccountShell : accountShell)(account)}${spec.command}`;
  if (remote) return;
  // Asked before the attach runs: a missing session is one it's about to
  // create.
  execFile("tmux", ["has-session", "-t", `=${spec.sessionName}`], (error) => {
    if (error) recordAccountStart(session.id, account.id, "terminal");
  });
}
