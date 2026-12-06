import { and, eq, isNull, notInArray } from "drizzle-orm";
import { AGENT_TEAM_RESULT_OPERATION, threadScope } from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import {
  agentTeamManagedInputs,
  agentTeamOriginDeliveries,
  agentTeamRequests,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  agentTeamTasks,
  projects,
  threadRunStates,
  threads,
} from "../schema.js";
import { AgentTeamStateError } from "./agent-teams.js";
import { appendStoredThreadEventInTransaction } from "./events.js";

export function getAgentTeamOriginDelivery(
  db: DbQueryConnection,
  resultId: string,
) {
  return (
    db
      .select()
      .from(agentTeamOriginDeliveries)
      .where(eq(agentTeamOriginDeliveries.resultId, resultId))
      .get() ?? null
  );
}

export function listAgentTeamResultsNeedingOriginDelivery(
  db: DbQueryConnection,
  args: { limit: number; excludeResultIds: readonly string[] },
) {
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 1000)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid origin delivery page limit",
    );
  return db
    .select({ resultId: agentTeamTaskResults.id })
    .from(agentTeamTaskResults)
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskResults.taskId),
    )
    .leftJoin(
      agentTeamOriginDeliveries,
      eq(agentTeamOriginDeliveries.resultId, agentTeamTaskResults.id),
    )
    .where(
      and(
        isNull(agentTeamTasks.parentTaskId),
        isNull(agentTeamOriginDeliveries.resultId),
        args.excludeResultIds.length > 0
          ? notInArray(agentTeamTaskResults.id, [...args.excludeResultIds])
          : undefined,
      ),
    )
    .orderBy(agentTeamTaskResults.createdAt, agentTeamTaskResults.id)
    .limit(args.limit)
    .all();
}

export function deliverAgentTeamResultToOriginInTransaction(
  tx: DbTransaction,
  args: { resultId: string },
) {
  const existing = getAgentTeamOriginDelivery(tx, args.resultId);
  if (existing) return { receipt: existing, created: false };
  const context = tx
    .select({
      result: agentTeamTaskResults,
      task: agentTeamTasks,
      request: agentTeamRequests,
      input: agentTeamManagedInputs,
      execution: agentTeamTaskExecutions,
    })
    .from(agentTeamTaskResults)
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskResults.taskId),
    )
    .innerJoin(
      agentTeamRequests,
      eq(agentTeamRequests.id, agentTeamTasks.requestId),
    )
    .innerJoin(
      agentTeamManagedInputs,
      eq(agentTeamManagedInputs.id, agentTeamTaskResults.inputId),
    )
    .innerJoin(
      agentTeamTaskExecutions,
      eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId),
    )
    .where(eq(agentTeamTaskResults.id, args.resultId))
    .get();
  if (!context)
    throw new AgentTeamStateError("not_found", "Team result not found");
  const { result, task, request, input, execution } = context;
  if (task.parentTaskId !== null)
    throw new AgentTeamStateError(
      "invalid",
      "Only a root team result can be delivered to its origin",
    );
  const origin = tx
    .select()
    .from(threads)
    .where(eq(threads.id, request.originThreadId))
    .get();
  const project = tx
    .select()
    .from(projects)
    .where(eq(projects.id, request.projectId))
    .get();
  const source = tx
    .select()
    .from(threads)
    .where(eq(threads.id, execution.threadId))
    .get();
  const runState = tx
    .select({ stopRequestedAt: threadRunStates.stopRequestedAt })
    .from(threadRunStates)
    .where(eq(threadRunStates.threadId, execution.threadId))
    .get();
  let reason: string | null = null;
  if (!origin || origin.deletedAt !== null) reason = "deleted-origin";
  else if (origin.projectId !== request.projectId) reason = "foreign-project";
  else if (origin.archivedAt !== null) reason = "archived-origin";
  else if (!project || project.deletedAt !== null) reason = "archived-project";
  else if (
    result.taskGeneration !== task.generation ||
    result.requestGeneration !== request.generation ||
    input.taskGeneration !== result.taskGeneration ||
    input.requestGeneration !== result.requestGeneration ||
    execution.taskGeneration !== result.taskGeneration ||
    execution.requestGeneration !== result.requestGeneration
  )
    reason = "stale-generation";
  else if (execution.taskId !== task.id) reason = "execution-mismatch";
  else if (
    request.status === "cancelled" ||
    task.status === "cancelled" ||
    result.terminalState === "cancelled"
  )
    reason = "cancelled";
  else if (
    execution.stopRequestedAt !== null ||
    runState?.stopRequestedAt != null ||
    source?.status === "stopping"
  )
    reason = "stopped";
  else if (
    !source ||
    source.deletedAt !== null ||
    source.archivedAt !== null ||
    source.projectId !== request.projectId
  )
    reason = "unavailable-execution";
  const verdictLabel =
    result.verdict === "unverified"
      ? "unverified raw report"
      : result.verdict === "accepted"
        ? "explicitly accepted report"
        : "explicitly rejected report";
  const eventSequence =
    reason !== null
      ? null
      : appendStoredThreadEventInTransaction(tx, {
          threadId: request.originThreadId,
          scope: threadScope(),
          type: "system/operation",
          data: {
            operation: AGENT_TEAM_RESULT_OPERATION,
            operationId: AGENT_TEAM_RESULT_OPERATION + ":" + result.id,
            status:
              result.terminalState === "failed" || result.verdict === "rejected"
                ? "failed"
                : result.verdict === "accepted"
                  ? "completed"
                  : "received",
            message: `Team result: ${verdictLabel} (${result.terminalState}).\n\n${result.output}`,
            metadata: {
              resultId: result.id,
              requestId: request.id,
              teamId: request.teamId,
              originThreadId: request.originThreadId,
              originRequestId: request.originRequestId,
              taskId: task.id,
              roleId: task.roleId,
              taskGeneration: result.taskGeneration,
              requestGeneration: result.requestGeneration,
              inputId: input.id,
              executionId: execution.id,
              executionThreadId: execution.threadId,
              actualRequestId: result.actualRequestId,
              turnId: result.turnId,
              source: {
                providerId: result.providerId,
                providerSessionId: result.providerSessionId,
              },
              terminalState: result.terminalState,
              verdict: result.verdict,
              outputTruncated: result.outputTruncated,
              outputEventSequence: result.outputEventSequence,
              evidence:
                result.evidence === null
                  ? null
                  : {
                      summary: result.evidence.summary,
                      references: result.evidence.references,
                    },
              verifierKind: result.verifierKind,
              verifierInputId: result.verifierInputId,
              verifiedAt: result.verifiedAt,
            },
          },
        });
  const receipt = tx
    .insert(agentTeamOriginDeliveries)
    .values({
      resultId: result.id,
      requestId: request.id,
      originThreadId: request.originThreadId,
      eventSequence,
      status: reason === null ? "delivered" : "suppressed",
      reason,
      createdAt: Date.now(),
    })
    .returning()
    .get();
  return { receipt, created: true };
}
