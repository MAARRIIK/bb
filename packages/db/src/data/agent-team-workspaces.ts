import { createHash } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { agentTeamWorkspaceSnapshotSchema, canonicalizeHostPath, isAbsoluteHostPath, isHostPathWithin,
  isAgentTeamControllerGraphDefinition, type AgentTeamDefinition, type AgentTeamWorkspaceSnapshot } from "@bb/domain";
import type { DbQueryConnection } from "../connection.js";
import { agentTeamRequests, agentTeamTasks, agentTeamTaskExecutions, environments, hosts, threads } from "../schema.js";
import { AgentTeamStateError } from "./agent-teams.js";

type WorkspaceRequest = Pick<typeof agentTeamRequests.$inferSelect, "snapshot" | "workspaceSnapshot" | "projectId" | "originEnvironmentId" | "originHostId">;
function policyOf(definition: AgentTeamDefinition) {
  return isAgentTeamControllerGraphDefinition(definition) ? definition.workspacePolicy : undefined;
}
function policyHash(policy: NonNullable<ReturnType<typeof policyOf>>) {
  return createHash("sha256").update(JSON.stringify(policy)).digest("hex");
}
function livePlacement(db: DbQueryConnection, args: { roleId: string; environmentId: string; hostId: string; projectId: string }) {
  const env = db.select().from(environments).where(eq(environments.id, args.environmentId)).get();
  const host = db.select().from(hosts).where(eq(hosts.id, args.hostId)).get();
  if (!env || env.projectId !== args.projectId || env.hostId !== args.hostId || env.status !== "ready" ||
    env.retireAt !== null || env.teardownStatus !== null || !env.path || !isAbsoluteHostPath(env.path) ||
    !host || host.destroyedAt !== null || host.phase !== "active")
    throw new AgentTeamStateError("stopped", "Assigned workspace or host is unavailable");
  return { roleId: args.roleId, environmentId: env.id, hostId: env.hostId, cwd: canonicalizeHostPath(env.path),
    isWorktree: env.isWorktree, branchName: env.branchName, baseBranch: env.baseBranch,
    providerId: env.environmentProviderId, instanceKey: env.environmentProviderInstanceKey, attempt: env.attempt };
}
export function freezeAgentTeamWorkspaces(db: DbQueryConnection, args: Omit<WorkspaceRequest, "workspaceSnapshot">): AgentTeamWorkspaceSnapshot | null {
  const policy = policyOf(args.snapshot);
  if (!policy) return null;
  if (args.originEnvironmentId === null || args.originHostId === null)
    throw new AgentTeamStateError("invalid", "Workspace policy requires a bound origin");
  const placements = policy.assignments.map((item) => livePlacement(db, {
    roleId: item.roleId, projectId: args.projectId, hostId: args.originHostId!,
    environmentId: item.environment.type === "origin" ? args.originEnvironmentId! : item.environment.environmentId,
  })).sort((a, b) => a.roleId < b.roleId ? -1 : a.roleId > b.roleId ? 1 : 0);
  return agentTeamWorkspaceSnapshotSchema.parse({ version: 1, policyHash: policyHash(policy), placements });
}
export function requireAgentTeamWorkspace(db: DbQueryConnection, request: WorkspaceRequest, roleId: string) {
  const policy = policyOf(request.snapshot);
  if (!policy) {
    if (request.workspaceSnapshot !== null) throw new AgentTeamStateError("conflict", "Workspace snapshot has no accepted policy");
    return { environmentId: request.originEnvironmentId, hostId: request.originHostId };
  }
  if (request.workspaceSnapshot === null) throw new AgentTeamStateError("conflict", "Accepted workspace snapshot is missing");
  const snapshot = agentTeamWorkspaceSnapshotSchema.parse(request.workspaceSnapshot);
  if (snapshot.policyHash !== policyHash(policy) || snapshot.placements.length !== policy.assignments.length ||
    new Set(snapshot.placements.map((item) => item.roleId)).size !== snapshot.placements.length)
    throw new AgentTeamStateError("conflict", "Accepted workspace policy changed");
  for (const assignment of policy.assignments) {
    const expected = snapshot.placements.find((item) => item.roleId === assignment.roleId);
    if (!expected || expected.hostId !== request.originHostId ||
      expected.environmentId !== (assignment.environment.type === "origin" ? request.originEnvironmentId : assignment.environment.environmentId))
      throw new AgentTeamStateError("conflict", "Accepted workspace assignment changed");
  }
  const expected = snapshot.placements.find((item) => item.roleId === roleId);
  if (!expected) throw new AgentTeamStateError("invalid", "The role has no assigned workspace");
  const current = livePlacement(db, { ...expected, projectId: request.projectId });
  if (JSON.stringify(current) !== JSON.stringify(expected))
    throw new AgentTeamStateError("conflict", "Assigned workspace identity changed");
  return { environmentId: expected.environmentId, hostId: expected.hostId, cwd: expected.cwd };
}
export function agentTeamWorkspaceCapacityWait(db: DbQueryConnection, threadId: string): boolean {
  const occupiedPath = sql<string | null>`coalesce((SELECT json_extract(p.value, '$.cwd') FROM json_each(${agentTeamRequests.workspaceSnapshot}, '$.placements') p WHERE json_extract(p.value, '$.roleId') = ${agentTeamTasks.roleId} LIMIT 1), ${environments.path})`;
  const occupiedHost = sql<string | null>`coalesce((SELECT json_extract(p.value, '$.hostId') FROM json_each(${agentTeamRequests.workspaceSnapshot}, '$.placements') p WHERE json_extract(p.value, '$.roleId') = ${agentTeamTasks.roleId} LIMIT 1), ${environments.hostId})`;
  const candidate = db.select({ path: occupiedPath, hostId: occupiedHost, snapshot: agentTeamRequests.workspaceSnapshot }).from(threads)
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .leftJoin(agentTeamTaskExecutions, eq(agentTeamTaskExecutions.threadId, threads.id))
    .leftJoin(agentTeamTasks, eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId))
    .leftJoin(agentTeamRequests, eq(agentTeamRequests.id, agentTeamTasks.requestId))
    .where(eq(threads.id, threadId)).get();
  if (!candidate?.path || !candidate.hostId) return false;
  const rows = db.select({ path: occupiedPath }).from(threads)
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .leftJoin(agentTeamTaskExecutions, eq(agentTeamTaskExecutions.threadId, threads.id))
    .leftJoin(agentTeamTasks, eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId))
    .leftJoin(agentTeamRequests, eq(agentTeamRequests.id, agentTeamTasks.requestId))
    .where(and(ne(threads.id, threadId), eq(occupiedHost, candidate.hostId),
      candidate.snapshot == null ? sql`${agentTeamRequests.workspaceSnapshot} IS NOT NULL` : undefined,
      sql`(${threads.status} IN ('starting','active','stopping') OR
        EXISTS (SELECT 1 FROM agent_team_graph_decisions d JOIN agent_team_graph_scopes s ON s.id = d.scope_id WHERE d.target_thread_id = ${threads.id} AND d.capacity_state = 'held' AND s.closed_at IS NULL))`))
    .all();
  return rows.some((row) => row.path !== null && (
    isHostPathWithin({ rootPath: candidate.path!, candidatePath: row.path }) ||
    isHostPathWithin({ rootPath: row.path, candidatePath: candidate.path! })
  ));
}
