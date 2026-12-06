import {
  getAgentTeamExecutionMode,
  type AgentTeamDefinition,
} from "@bb/domain";
import { ApiError } from "../../errors.js";

export function isAgentTeamChatExecutionSupported(
  definition: AgentTeamDefinition,
): boolean {
  return (
    getAgentTeamExecutionMode(definition) === "manual-v0" &&
    definition.edges.length === 0
  );
}

export function requireAgentTeamChatExecutionSupported(
  definition: AgentTeamDefinition,
): void {
  if (!isAgentTeamChatExecutionSupported(definition))
    throw new ApiError(
      409,
      "agent_team_graph_unsupported",
      "Graph execution is not supported yet. Save the graph as a draft and attach a team without graph mode or graph edges.",
    );
}
