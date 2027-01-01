/** What this machine tells a linking one about its sessions' projects. */

import { getAllProjects } from "../../projects";
import { isRemoteHost } from "../../hosts";
import { projectRef, type ProjectRef } from "../../tasks/project-ref";
import { RELAY_CAPABILITY } from "./types";

const TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; ref: ProjectRef | null }>();

export async function relayFacts() {
  const projectRefs: Record<string, ProjectRef> = {};
  for (const p of getAllProjects()) {
    if (p.is_uncategorized || isRemoteHost(p.host_id)) continue;
    let hit = cache.get(p.id);
    if (!hit || Date.now() - hit.at >= TTL_MS) {
      // One outside the home folder has no name another machine can use.
      hit = { at: Date.now(), ref: await projectRef(p).catch(() => null) };
      cache.set(p.id, hit);
    }
    if (hit.ref) projectRefs[p.id] = hit.ref;
  }
  return { projectRefs, capabilities: [RELAY_CAPABILITY] };
}
