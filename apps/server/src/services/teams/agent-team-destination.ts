import { getAgentTeamThreadOwner } from "./agent-team-thread-ownership.js";
import { eq } from "drizzle-orm";
import {
  getAgentTeam,
  getActiveAgentTeamChatLaunchForOrigin,
  projectAgentTeamBindings,
  type DbConnection,
} from "@bb/db";
import type { AgentTeamDestination } from "@bb/server-contract";
import { isAgentTeamChatExecutionSupported } from "./agent-team-chat-capabilities.js";
import { requirePublicThread } from "../lib/entity-lookup.js";

export function readAgentTeamDestination(
  db: DbConnection,
  threadId: string,
): AgentTeamDestination {
  const thread = requirePublicThread(db, threadId);
  const launch = getActiveAgentTeamChatLaunchForOrigin(db, threadId);
  const activeTeamLaunch =
    launch === null
      ? null
      : {
          launchId: launch.id,
          requestId: launch.requestId,
          requestGeneration: launch.admissionRequestGeneration,
          rootTaskId: launch.rootTaskId,
          rootTaskGeneration: launch.rootTaskGeneration,
        };
  if (getAgentTeamThreadOwner(db, threadId) !== null)
    return { kind: "provider", reason: "managed", activeTeamLaunch };
  const binding = db
    .select()
    .from(projectAgentTeamBindings)
    .where(eq(projectAgentTeamBindings.projectId, thread.projectId))
    .get();
  const team =
    binding?.teamId == null ? null : getAgentTeam(db, binding.teamId);
  if (
    team === null ||
    team.archivedAt !== null ||
    team.projectId !== thread.projectId ||
    !isAgentTeamChatExecutionSupported(team.definition)
  )
    return binding?.teamId != null || thread.executionKind === "team-origin"
      ? { kind: "team-unconfigured", activeTeamLaunch }
      : { kind: "provider", reason: "project-default", activeTeamLaunch };
  return {
    kind: "team",
    teamId: team.id,
    name: team.name,
    revision: team.revision,
    entryRoleId: team.definition.entryRoleId,
    activeTeamLaunch,
  };
}
