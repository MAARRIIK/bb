import { assertAgentTeamControlHasExecution } from "../teams/agent-team-thread-ownership.js";
import { getThread, type DbQueryConnection } from "@bb/db";
import { ApiError } from "../../errors.js";

export function assertProviderThreadExecution(
  db: DbQueryConnection,
  threadId: string,
): void {
  const thread = getThread(db, threadId);
  if (thread === null)
    throw new ApiError(404, "thread_not_found", "Thread not found");
  if (thread.executionKind !== "provider")
    throw new ApiError(
      409,
      "team_origin_native_action",
      "This conversation routes work through its project team",
    );
  assertAgentTeamControlHasExecution(db, threadId);
}
