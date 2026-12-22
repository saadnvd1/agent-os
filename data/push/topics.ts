import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { WATCHED_TABLES } from "@/lib/db/changes";
import { sessionKeys } from "../sessions/keys";
import { taskKeys } from "../tasks/keys";
import { projectKeys } from "../projects/keys";
import { hostKeys } from "../hosts/keys";
import { gitKeys } from "../git/keys";
import { devServerKeys } from "../dev-servers/keys";
import { busKeys } from "../bus";
import { orchestratorKeys } from "../orchestrators";
import { ruleKeys } from "../orchestrators/rules";
import { workspaceKeys } from "../workspaces";
import { scheduleKeys } from "../schedules";
import { recipeKeys } from "../recipes";
import { featureKeys } from "../features";
import { archivedKeys } from "../done";
import { awayKeys } from "../away";
import { bookmarkKeys } from "../bookmarks/keys";
import { learningCardsKeys } from "../learning-cards";
import { claimKeys } from "../claims/keys";
import { analystKeys } from "../analyst/keys";
import { loopKeys } from "../loops/keys";

// What each pushed topic (a table that changed, lib/db/changes.ts, or a
// pushed view) means the browser should refetch. Only queries on screen
// refetch; the rest are marked stale for next time.
function keysFor(topic: string): QueryKey[] {
  if (topic.startsWith("setup:"))
    return [[...sessionKeys.all, "setup", topic.slice(6)]];
  if (topic.startsWith("git:")) {
    const dir = topic.slice(4);
    return [gitKeys.status(dir), [...gitKeys.all, "multi-status"]];
  }
  switch (topic) {
    case "sessions":
      return [
        sessionKeys.all,
        taskKeys.list(),
        orchestratorKeys.all,
        archivedKeys.all,
        busKeys.peers(),
      ];
    case "projects":
      return [projectKeys.all, sessionKeys.all];
    case "groups":
    case "session_groups":
      return [sessionKeys.all];
    case "workspaces":
      return [workspaceKeys.all, orchestratorKeys.all];
    case "hosts":
      return [hostKeys.list()];
    case "discovered":
      return [hostKeys.discovered()];
    case "task_queue":
      return [taskKeys.all];
    case "stacks":
    case "stack_items":
      // Retired tables the triggers still watch; nothing shows them now.
      return [taskKeys.all];
    case "bus_messages":
      return [busKeys.messages()];
    case "schedules":
    case "schedule_runs":
      return [scheduleKeys.all];
    case "recipes":
    case "recipe_runs":
      return [recipeKeys.all];
    case "features":
    case "feature_pieces":
      return [featureKeys.all, taskKeys.all, sessionKeys.all];
    case "orchestrator_asks":
    case "orchestrator_questions":
    case "needs_you_dismissed":
      return [orchestratorKeys.all];
    case "orchestrator_rules":
      return [ruleKeys.all];
    case "away_periods":
      return [awayKeys.all];
    case "dev_servers":
      return [devServerKeys.all];
    case "learning_cards":
      return [learningCardsKeys.all, orchestratorKeys.all];
    case "work_claims":
      return [claimKeys.all, sessionKeys.all];
    case "analyst_links":
      return [analystKeys.all, sessionKeys.all];
    case "analyst_recommendations":
      return [analystKeys.all];
    case "task_loops":
      return [loopKeys.all, sessionKeys.all];
    case "task_loop_criteria":
    case "task_loop_cycles":
      return [loopKeys.all];
    case "chat_bookmarks":
      return [bookmarkKeys.all];
    default:
      return [];
  }
}

// `fetchedBefore`: only queries whose data is older than that time.
export function invalidateTopics(
  queryClient: QueryClient,
  topics: readonly string[],
  fetchedBefore?: number
): void {
  const seen = new Set<string>();
  for (const topic of topics)
    for (const queryKey of keysFor(topic)) {
      const id = JSON.stringify(queryKey);
      if (seen.has(id)) continue;
      seen.add(id);
      void queryClient.invalidateQueries({
        queryKey,
        ...(fetchedBefore !== undefined && {
          predicate: (q) => q.state.dataUpdatedAt < fetchedBefore,
        }),
      });
    }
}

// Every pushed topic but git folders: after a gap the stream can't replay.
// Every table the triggers watch is in it, so a new one can't be left out.
export const ALL_TOPICS = [...new Set([...WATCHED_TABLES, "discovered"])];

export { keysFor as topicKeys };
