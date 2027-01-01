/**
 * The relay's heartbeat with no browser open: each linked machine's listing,
 * what waits to go to it, and what it holds for here.
 */

import { hostLink, linkedHostIds } from "../../hosts/remote-api";
import { peerTmuxSessions } from "../../hosts/peer-sessions";
import { pullHeldReplies } from "../../tasks/held-replies";
import { pump } from "./outbox";

export async function relayTick(): Promise<void> {
  await Promise.all(
    [...linkedHostIds()].map(async (hostId) => {
      const link = hostLink(hostId);
      if (!link) return;
      await peerTmuxSessions(link).catch(() => undefined);
      await pump(hostId);
      await pullHeldReplies(link);
    })
  );
}
