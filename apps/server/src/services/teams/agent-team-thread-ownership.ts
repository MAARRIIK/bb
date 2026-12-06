import {
  AgentTeamStateError,
  getManagedAgentTeamThreadOwner,
  type DbQueryConnection,
} from "@bb/db";
import { ApiError } from "../../errors.js";

export function getAgentTeamThreadOwner(
  db: DbQueryConnection,
  threadId: string,
) {
  try {
    return getManagedAgentTeamThreadOwner(db, threadId);
  } catch (error) {
    if (!(error instanceof AgentTeamStateError)) throw error;
    throw new ApiError(
      409,
      "agent_team_thread_owner_conflict",
      "The conversation's managed team ownership is unavailable or inconsistent.",
    );
  }
}

export function assertAgentTeamControlHasExecution(
  db: DbQueryConnection,
  threadId: string,
): void {
  const owner = getAgentTeamThreadOwner(db, threadId);
  if (owner?.kind === "graph-control" && owner.execution === null)
    throw new ApiError(
      409,
      "agent_team_control_input_required",
      "The team control conversation requires its exact scheduled managed input.",
    );
}

export function assertThreadIsNotAgentTeamGraphControl(
  db: DbQueryConnection,
  threadId: string,
): void {
  if (getAgentTeamThreadOwner(db, threadId)?.kind === "graph-control")
    throw new ApiError(
      409,
      "agent_team_control_managed",
      "The team control conversation is managed by its accepted request.",
    );
}
