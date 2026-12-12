import { and, eq, isNull, desc, sql, count } from "drizzle-orm";
import {
  AgentTeamStateError,
  agentTeamRequests,
  agentTeamTasks,
  threads,
  agentTeams,
  getAgentTeam,
  projectAgentTeamBindings,
  saveAgentTeamDefinition,
  archiveAgentTeamDefinition,
  getProviderAccountBinding,
  getHost,
  setProjectAgentTeam,
  type DbConnection,
} from "@bb/db";
import { agentTeamDefinitionSchema, isAgentTeamControllerGraphDefinition, supportsTeamChatDefinition } from "@bb/domain";
import type {
  SaveAgentTeamRequest,
  ArchiveAgentTeamRequest,
  SetProjectAgentTeamRequest,
  ProjectAgentTeamsResponse,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import { requireAgentTeamChatExecutionSupported } from "./agent-team-chat-capabilities.js";
import { requirePublicStandardProject } from "../lib/entity-lookup.js";

function configurationOperation<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof AgentTeamStateError)
      throw new ApiError(
        error.code === "not_found" ? 404 : error.code === "invalid" ? 400 : 409,
        `agent_team_${error.code}`,
        error.message,
      );
    throw error;
  }
}

function latestTeamSummaries(db: DbConnection, projectId: string) {
  const ranked = db
    .select({
      id: agentTeamRequests.id,
      originThreadId: agentTeamRequests.originThreadId,
      teamId: agentTeamRequests.teamId,
      status: agentTeamRequests.status,
      rank: sql<number>`row_number() over (partition by ${agentTeamRequests.teamId} order by ${desc(agentTeamRequests.createdAt)}, ${desc(agentTeamRequests.id)})`.as(
        "request_rank",
      ),
    })
    .from(agentTeamRequests)
    .innerJoin(threads, eq(threads.id, agentTeamRequests.originThreadId))
    .innerJoin(agentTeams, eq(agentTeams.id, agentTeamRequests.teamId))
    .where(
      and(
        eq(agentTeamRequests.projectId, projectId),
        eq(threads.projectId, projectId),
        eq(agentTeams.projectId, projectId),
        isNull(agentTeams.archivedAt),
        eq(threads.visibility, "visible"),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
      ),
    )
    .as("ranked");
  return db
    .select({
      teamId: ranked.teamId,
      latest: { requestId: ranked.id, threadId: ranked.originThreadId },
      status: ranked.status,
      total: count(agentTeamTasks.id),
      completed:
        sql<number>`count(case when ${agentTeamTasks.status} = 'completed' then 1 end)`.mapWith(
          Number,
        ),
    })
    .from(ranked)
    .leftJoin(agentTeamTasks, eq(agentTeamTasks.requestId, ranked.id))
    .where(eq(ranked.rank, 1))
    .groupBy(ranked.teamId, ranked.status, ranked.id, ranked.originThreadId)
    .orderBy(ranked.teamId)
    .all();
}

export function readProjectAgentTeams(
  db: DbConnection,
  projectId: string,
  summaries = false,
  controllerRoute = false,
): ProjectAgentTeamsResponse {
  requirePublicStandardProject(db, projectId);
  const teams = db
      .select()
      .from(agentTeams)
      .where(
        and(eq(agentTeams.projectId, projectId), isNull(agentTeams.archivedAt)),
      )
      .orderBy(...(summaries ? [agentTeams.createdAt, agentTeams.id] : [agentTeams.id]))
      .all()
      .map((row) => agentTeamDefinitionSchema.parse(row.definition));
  const binding = db
        .select()
        .from(projectAgentTeamBindings)
        .where(eq(projectAgentTeamBindings.projectId, projectId))
        .get() ?? null;
  const attached = controllerRoute ? teams.find(team=>team.id===binding?.teamId) : undefined;
  return {
    teams, binding,
    ...(summaries ? { summaries: latestTeamSummaries(db, projectId) } : {}),
    ...(controllerRoute ? {controllerRoute: attached && isAgentTeamControllerGraphDefinition(attached) && supportsTeamChatDefinition(attached)
      ? { teamId: attached.id, revision: attached.revision } : null} : {}),
  };
}

export function readProjectAgentTeam(
  db: DbConnection,
  projectId: string,
  teamId: string,
) {
  requirePublicStandardProject(db, projectId);
  const team = getAgentTeam(db, teamId);
  if (team === null || team.projectId !== projectId || team.archivedAt !== null)
    throw new ApiError(404, "agent_team_not_found", "Team not found");
  return team.definition;
}

export function saveProjectAgentTeam(
  db: DbConnection,
  projectId: string,
  args: SaveAgentTeamRequest,
) {
  requirePublicStandardProject(db, projectId);
  if (args.definition.projectId !== projectId)
    throw new ApiError(
      400,
      "agent_team_invalid",
      "Team must belong to this project",
    );
  const previous = getAgentTeam(db, args.definition.id);
  if (
    "execution" in args.definition &&
    args.definition.execution.graph.version === 2
  ) {
    for (const node of args.definition.execution.graph.nodes) {
      const role = args.definition.roles.find(
        (item) => item.id === node.roleId,
      );
      if (
        node.kind === "controller"
          ? node.roleId !== args.definition.entryRoleId
          : role?.kind !== "worker"
      )
        throw new ApiError(
          400,
          "agent_team_invalid",
          "The controller must use the chief role and stages must use worker roles",
        );
    }
  }
  if (previous !== null && previous.projectId !== projectId)
    throw new ApiError(404, "agent_team_not_found", "Team not found");
  for (const role of args.definition.roles) {
    if (role.accountBindingId === null) continue;
    const binding = getProviderAccountBinding(db, role.accountBindingId);
    const host = binding === null ? null : getHost(db, binding.hostId);
    if (
      binding === null ||
      binding.revokedAt !== null ||
      binding.providerId !== role.providerId ||
      host === null ||
      host.destroyedAt !== null
    )
      throw new ApiError(
        400,
        "agent_team_invalid",
        "A selected team role account is unavailable",
      );
  }
  const assignment = args.assignment;
  if (!assignment)
    return configurationOperation(() => saveAgentTeamDefinition(db, args).definition);
  return configurationOperation(() =>
    db.transaction(() => {
      if (!assignment.attached) {
        const current = db.select().from(projectAgentTeamBindings)
          .where(eq(projectAgentTeamBindings.projectId, projectId)).get();
        if (current?.teamId !== args.definition.id)
          throw new AgentTeamStateError("conflict", "Project team changed");
      }
      const saved = saveAgentTeamDefinition(db, args).definition;
      configureProjectAgentTeam(db, projectId, {
        teamId: assignment.attached ? saved.id : null,
        expectedRevision: assignment.expectedRevision,
        expectedTeamRevision: assignment.attached ? saved.revision : null,
      });
      return saved;
    }, { behavior: "immediate" }),
  );
}

export function configureProjectAgentTeam(
  db: DbConnection,
  projectId: string,
  args: SetProjectAgentTeamRequest,
) {
  return configurationOperation(() =>
    db.transaction(
      () => {
        requirePublicStandardProject(db, projectId);
        if (args.teamId === null) {
          if (args.expectedTeamRevision !== null)
            throw new ApiError(
              400,
              "agent_team_invalid",
              "Detaching requires no team revision",
            );
        } else {
          const team = readProjectAgentTeam(db, projectId, args.teamId);
          if (team.revision !== args.expectedTeamRevision)
            throw new AgentTeamStateError("conflict", "Team revision changed");
          requireAgentTeamChatExecutionSupported(team);
        }
        return setProjectAgentTeam(db, {
          projectId,
          teamId: args.teamId,
          expectedRevision: args.expectedRevision,
        });
      },
      { behavior: "immediate" },
    ),
  );
}

export function archiveProjectAgentTeam(
  db: DbConnection,
  projectId: string,
  teamId: string,
  args: ArchiveAgentTeamRequest,
) {
  requirePublicStandardProject(db, projectId);
  return configurationOperation(() =>
    archiveAgentTeamDefinition(db, { projectId, teamId, ...args }),
  );
}
