import type { AgentTeamDefinition } from "@bb/domain";
import { ApiError } from "../../errors.js";

export function isAgentTeamChatExecutionSupported(
  definition: AgentTeamDefinition,
): boolean {
  return definition.edges.length === 0;
}

export function requireAgentTeamChatExecutionSupported(
  definition: AgentTeamDefinition,
): void {
  if (!isAgentTeamChatExecutionSupported(definition))
    throw new ApiError(
      409,
      "agent_team_graph_unsupported",
      "Graph transitions are not supported yet. Save the graph as a draft and attach a team without graph edges.",
    );
}
