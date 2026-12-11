import {
  requireAgentTeamWorkspace,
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
  const sections: string[] = [
    "Team server policy: Advisor is opt-in for this execution and its advice never accepts a managed result. Team memory links to the current project store; global memory requires explicit selection. Do not copy memory into rules automatically.",
  ];
  if (context.request.workspaceSnapshot !== null) {
    const workspace = requireAgentTeamWorkspace(db, context.request, context.task.roleId);
    sections.push("Assigned workspace: " + workspace.environmentId + ". Exclusive writer ownership applies only to this workspace. " +
      "Modify files only within the assigned cwd. Other workspaces and worktrees are not implicit write targets. " +
      "Do not merge or edit another role's workspace without an explicit user-authorized operation.");
  }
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
