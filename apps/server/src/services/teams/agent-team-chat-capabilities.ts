import {
  captureAgentTeamChatIntentInTransaction,
  captureAgentTeamControllerGraphChatIntentInTransaction,
} from "@bb/db";
import {
  isAgentTeamControllerGraphDefinition,
  supportsTeamChatDefinition,
  type AgentTeamDefinition,
} from "@bb/domain";
import { ApiError } from "../../errors.js";

export function isAgentTeamChatExecutionSupported(
  definition: AgentTeamDefinition,
): boolean {
  return supportsTeamChatDefinition(definition);
}

export function requireAgentTeamChatExecutionSupported(
  definition: AgentTeamDefinition,
): void {
  if (!isAgentTeamChatExecutionSupported(definition))
    throw new ApiError(
      409,
      "agent_team_graph_unsupported",
      "Choose a controller graph with valid routes and an account for every role, or a manual team without edges.",
    );
}

export function captureChatIntent(
  ...[tx, args]: Parameters<typeof captureAgentTeamChatIntentInTransaction>
) {
  requireAgentTeamChatExecutionSupported(args.route.snapshot);
  return isAgentTeamControllerGraphDefinition(args.route.snapshot)
    ? captureAgentTeamControllerGraphChatIntentInTransaction(tx, {
        ...args,
        compilerVersion: "controller-regions-v1",
      })
    : captureAgentTeamChatIntentInTransaction(tx, args);
}
