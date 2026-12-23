import { untrusted } from "./untrusted";
import {
  PROJECT_TIERS,
  setProjectTier,
  type ProjectTier,
} from "../project-tier";
import { addNote } from "./notes";
import { fastWaitFor } from "./fast-checks";
import { workspaceProjects } from "./brief";
import { workspaceProject } from "./targets";

const line = (p: { id: string; name: string }, tier: ProjectTier) => {
  const waitFor = tier === "fast" ? fastWaitFor(p.id) : [];
  const fast = waitFor.length
    ? ` (merges once ${untrusted("agentos.json", waitFor.join(", "))} passes on its PR)`
    : " (merges when its PR opens)";
  return `- ${p.name}: ${tier}${tier === "fast" ? fast : " (CI, review and scope gate its merges)"}`;
};

// project_tier: read one project's tier, or all of the workspace's; with a
// tier, set it (Saad's call: only when he says so).
export function projectTierTool(
  workspaceId: string,
  projectRef?: string,
  tier?: (typeof PROJECT_TIERS)[number]
): string {
  if (!projectRef) {
    if (tier) throw new Error("Say which project to set");
    const all = workspaceProjects(workspaceId);
    return all.length
      ? all.map((p) => line(p, p.tier)).join("\n")
      : "No projects in this workspace.";
  }
  const project = workspaceProject(workspaceId, projectRef);
  if (!tier) return line(project, project.tier);
  if (tier === project.tier) return line(project, project.tier);
  setProjectTier(project.id, tier);
  addNote(workspaceId, `Set ${project.name} to ${tier}.`);
  return `Set ${project.name} to ${tier}.\n${line(project, tier)}`;
}
