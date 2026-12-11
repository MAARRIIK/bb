import { experimentalTeamContextSchema, type ExperimentalTeamContext } from "@bb/domain";
import { ApiError } from "../../errors.js";
import type { PluginCliContext } from "@get-bb/plugin-sdk";
import type { DbQueryConnection } from "@bb/db";
import { getAgentTeamThreadOwner } from "./agent-team-thread-ownership.js";

export function resolveAgentTeamPolicyContext(db: DbQueryConnection, threadId: string): ExperimentalTeamContext | null {
  const owner = getAgentTeamThreadOwner(db, threadId);
  if (!owner) return null;
  return Object.freeze(experimentalTeamContextSchema.parse({
    requestId: owner.request.id, taskId: owner.task.id, roleId: owner.task.roleId,
    executionId: owner.execution?.id ?? null,
    requestGeneration: owner.request.generation, taskGeneration: owner.task.generation,
    advisorActivation: "explicit-thread", memoryScope: "project", memoryProjectId: owner.request.projectId,
  }));
}

export function resolveAgentTeamCliContext(db: DbQueryConnection, ctx: PluginCliContext): PluginCliContext {
  const team = ctx.threadId ? resolveAgentTeamPolicyContext(db, ctx.threadId) : null;
  if (team && ctx.projectId !== undefined && ctx.projectId !== team.memoryProjectId)
    throw new ApiError(403, "managed_project_mismatch", "Managed CLI context must use its accepted project");
  if (!team) return ctx.experimental_teamContext === undefined ? ctx : { ...ctx, experimental_teamContext: null };
  return { ...ctx, projectId: team.memoryProjectId, experimental_teamContext: team };
}
