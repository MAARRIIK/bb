import {
  AgentTeamStateError,
  getAgentTeamRuntimeContext,
  getAgentTeamGraphRuntimeInstructions,
  type DbQueryConnection,
} from "@bb/db";
import { buildAgentTeamRoleInstructions } from "@bb/domain";
import { ApiError } from "../../errors.js";

export function resolveAgentTeamRoleInstructions(
  db: DbQueryConnection,
  threadId: string,
): string | null {
  let context;
  try {
    context = getAgentTeamRuntimeContext(db, threadId);
  } catch (error) {
    if (error instanceof AgentTeamStateError)
      throw new ApiError(
        409,
        "agent_team_execution_unavailable",
        "The accepted team execution is no longer available",
      );
    throw error;
  }
  if (context === null) return null;
  let instructions;
  try {
    instructions =
      getAgentTeamGraphRuntimeInstructions(db, {
        executionId: context.execution.id,
      }) ??
      buildAgentTeamRoleInstructions({
        definition: context.request.snapshot,
        roleId: context.task.roleId,
        ancestorRoleIds: context.ancestorRoleIds,
      });
  } catch {
    throw new ApiError(
      409,
      "agent_team_instructions_unavailable",
      "The accepted team role instructions cannot be applied",
    );
  }
  const sections: string[] = [];
  if (instructions.systemPrompt.length > 0)
    sections.push(
      "Accepted team role instructions:",
      instructions.systemPrompt,
    );
  if (instructions.rules.length > 0)
    sections.push("Inherited team and role rules:", instructions.rules);
  if (sections.length === 0) return null;
  return [
    "The following instructions apply to this accepted team task. They supplement the existing IDE and workspace instructions without replacing them.",
    ...sections,
  ].join("\n\n");
}
