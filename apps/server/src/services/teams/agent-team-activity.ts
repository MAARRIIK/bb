import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import {
  agentTeamActivitySchema, agentTeamActivityCursorSchema,
  type AgentTeamActivityQuery, type AgentTeamActivity,
} from "@bb/domain";
import {
  agentTeamRequests, agentTeamTasks, agentTeamTaskExecutions, agentTeamManagedInputs,
  agentTeamTaskResults, agentTeamGraphScopes, agentTeamGraphDecisions, queuedTaskRuns,
  events, threads, threadRunStates, threadRunDispatches, getAgentTeamRequest, type DbConnection,
} from "@bb/db";
import { requirePublicThread } from "../lib/entity-lookup.js";
import { ApiError } from "../../errors.js";

export function readAgentTeamActivity(db: DbConnection, threadId: string, query: AgentTeamActivityQuery): AgentTeamActivity | null {
  requirePublicThread(db, threadId);
  let cursor: ReturnType<typeof agentTeamActivityCursorSchema.parse> | null = null;
  if (query.cursor !== undefined) {
    try { cursor = agentTeamActivityCursorSchema.parse(JSON.parse(query.cursor)); }
    catch { throw new ApiError(400, "invalid_activity_cursor", "Invalid team activity cursor"); }
  }
  return db.transaction((tx) => {
    const executionOwner = tx.select({ requestId: agentTeamTasks.requestId }).from(agentTeamTaskExecutions)
      .innerJoin(agentTeamTasks, eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId))
      .where(eq(agentTeamTaskExecutions.threadId, threadId)).get();
    const controlOwner = tx.select({ requestId: agentTeamGraphScopes.requestId }).from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.controlThreadId, threadId)).get();
    if (executionOwner && controlOwner && executionOwner.requestId !== controlOwner.requestId)
      throw new ApiError(409, "team_owner_conflict", "Team ownership is inconsistent");
    const ownerRequestId = executionOwner?.requestId ?? controlOwner?.requestId;
    const selected = (ownerRequestId ? getAgentTeamRequest(tx, ownerRequestId) : null) ?? tx.select().from(agentTeamRequests)
      .where(and(eq(agentTeamRequests.originThreadId, threadId),
        query.requestId === undefined ? undefined : eq(agentTeamRequests.id, query.requestId)))
      .orderBy(desc(agentTeamRequests.createdAt), desc(agentTeamRequests.id)).get();
    if (!selected || (query.requestId !== undefined && selected.id !== query.requestId)) {
      if (query.requestId !== undefined) throw new ApiError(404, "team_request_not_found", "Team request not found");
      return null;
    }
    const request = getAgentTeamRequest(tx, selected.id)!;
    if (cursor && cursor[0] !== request.id)
      throw new ApiError(400, "invalid_activity_cursor", "Activity cursor belongs to another request");
    if (cursor && cursor[1] !== request.generation)
      throw new ApiError(409, "team_activity_changed", "Team generation changed; restart pagination");
    const scope = tx.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.requestId, request.id)).get();
    const executionKey = sql<string>`coalesce(${agentTeamTaskExecutions.id}, '')`;
    const inputKey = sql<string>`coalesce(${agentTeamManagedInputs.id}, '')`;
    const rows = tx.select({ task: agentTeamTasks, execution: agentTeamTaskExecutions,
      input: agentTeamManagedInputs, run: queuedTaskRuns, result: agentTeamTaskResults, runtimeStatus: threads.status, stopAckedAt: threadRunStates.stopAckedAt,
      dispatch: threadRunDispatches })
      .from(agentTeamTasks)
      .leftJoin(agentTeamTaskExecutions, eq(agentTeamTaskExecutions.taskId, agentTeamTasks.id))
      .leftJoin(threads, eq(threads.id, agentTeamTaskExecutions.threadId))
      .leftJoin(threadRunStates, eq(threadRunStates.threadId, threads.id))
      .leftJoin(agentTeamManagedInputs, eq(agentTeamManagedInputs.executionId, agentTeamTaskExecutions.id))
      .leftJoin(queuedTaskRuns, and(eq(queuedTaskRuns.queuedMessageId, agentTeamManagedInputs.queuedMessageId),
        eq(queuedTaskRuns.threadId, agentTeamTaskExecutions.threadId)))
      .leftJoin(agentTeamTaskResults, eq(agentTeamTaskResults.inputId, agentTeamManagedInputs.id))
      .leftJoin(threadRunDispatches, and(eq(threadRunDispatches.threadId, agentTeamTaskExecutions.threadId), eq(threadRunDispatches.requestId, queuedTaskRuns.requestId)))
      .where(and(eq(agentTeamTasks.requestId, request.id), cursor === null ? undefined : or(
        gt(agentTeamTasks.id, cursor[2]),
        and(eq(agentTeamTasks.id, cursor[2]), gt(executionKey, cursor[3])),
        and(eq(agentTeamTasks.id, cursor[2]), eq(executionKey, cursor[3]), gt(inputKey, cursor[4])),
      )))
      .orderBy(asc(agentTeamTasks.id), asc(executionKey), asc(inputKey)).limit(query.limit + 1).all();
    const page = rows.slice(0, query.limit);
    const identities = page.flatMap(({ execution, run }) => execution && run?.turnId && run.providerId ? [and(
      eq(events.threadId, execution.threadId), eq(events.turnId, run.turnId), eq(events.providerId, run.providerId),
      run.providerSessionId === null ? isNull(events.providerSessionId) : eq(events.providerSessionId, run.providerSessionId),
    )] : []);
    const latestStarted = tx.select({ threadId: events.threadId, sequence: sql<number>`max(${events.sequence})`.as("max_sequence") })
      .from(events).where(and(eq(events.type, "turn/started"), isNull(events.parentToolCallId), or(...identities)))
      .groupBy(events.threadId, events.turnId, events.providerId, events.providerSessionId).as("latest_started");
    const starts = identities.length === 0 ? [] : tx.select({ threadId: events.threadId, turnId: events.turnId,
      providerId: events.providerId, providerSessionId: events.providerSessionId, providerThreadId: events.providerThreadId })
      .from(latestStarted).innerJoin(events, and(eq(events.threadId, latestStarted.threadId), eq(events.sequence, latestStarted.sequence))).all();
    const nativeKey = (thread: string, turn: string | null, provider: string | null, session: string | null) => JSON.stringify([thread, turn, provider, session]);
    const nativeThreads = new Map(starts.map((row) => [nativeKey(row.threadId, row.turnId, row.providerId, row.providerSessionId), row.providerThreadId]));
    const decisions = !scope || page.length === 0 ? [] : tx.select({ id: agentTeamGraphDecisions.id,
      targetTaskId: agentTeamGraphDecisions.targetTaskId, targetInputId: agentTeamGraphDecisions.targetInputId,
      targetKind: agentTeamGraphDecisions.targetKind, targetNodeId: agentTeamGraphDecisions.targetNodeId,
      kind: agentTeamGraphDecisions.kind, edgeId: agentTeamGraphDecisions.edgeId, sourceInputId: agentTeamGraphDecisions.sourceInputId, sourceResultId: agentTeamGraphDecisions.sourceResultId,
      targetTaskGeneration: agentTeamGraphDecisions.targetTaskGeneration, requestGeneration: agentTeamGraphDecisions.requestGeneration, targetThreadId: agentTeamGraphDecisions.targetThreadId,
      state: agentTeamGraphDecisions.state, capacityState: agentTeamGraphDecisions.capacityState, createdAt: agentTeamGraphDecisions.createdAt })
      .from(agentTeamGraphDecisions).where(and(eq(agentTeamGraphDecisions.scopeId, scope.id),
        inArray(agentTeamGraphDecisions.targetTaskId, [...new Set(page.map((row) => row.task.id))]),
        or(eq(agentTeamGraphDecisions.targetKind, "stage"),
          inArray(agentTeamGraphDecisions.targetInputId, page.flatMap((row) => row.input ? [row.input.id] : [])),
          page.some((row) => row.input === null) ? isNull(agentTeamGraphDecisions.targetInputId) : undefined)))
      .orderBy(desc(agentTeamGraphDecisions.createdAt), desc(agentTeamGraphDecisions.id)).all();
    const sourceResultIds = decisions.flatMap((item) => item.sourceResultId ? [item.sourceResultId] : []);
    const sourceResults = sourceResultIds.length ? tx.select({ id: agentTeamTaskResults.id, inputId: agentTeamTaskResults.inputId }).from(agentTeamTaskResults).where(inArray(agentTeamTaskResults.id, sourceResultIds)).all() : [];
    const sourceInputIds = [...new Set([...decisions.flatMap((item) => item.sourceInputId ? [item.sourceInputId] : []), ...sourceResults.map((item) => item.inputId)])];
    const sourceInputs = sourceInputIds.length ? tx.select({ id: agentTeamManagedInputs.id, executionId: agentTeamManagedInputs.executionId, taskId: agentTeamTaskExecutions.taskId }).from(agentTeamManagedInputs).innerJoin(agentTeamTaskExecutions, eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId)).where(inArray(agentTeamManagedInputs.id, sourceInputIds)).all() : [];
    const items = page.map(({ task, execution, input, run, result, runtimeStatus, stopAckedAt, dispatch }) => {
      const providerThreadId = execution && run ? nativeThreads.get(nativeKey(execution.threadId, run.turnId, run.providerId, run.providerSessionId)) ?? null : null;
      const decision = decisions.find((item) => item.targetTaskId === task.id &&
        item.targetTaskGeneration === (execution?.taskGeneration ?? task.generation) && item.requestGeneration === (execution?.requestGeneration ?? request.generation) &&
        (execution === null || item.targetThreadId === execution.threadId) &&
        (input === null ? item.targetInputId === null : item.targetInputId === input.id || item.targetKind === "stage"));
      const sourceInputId = sourceResults.find((item) => item.id === decision?.sourceResultId)?.inputId ?? decision?.sourceInputId;
      const sourceInput = sourceInputs.find((item) => item.id === sourceInputId);
      const role = request.snapshot.roles.find((item) => item.id === task.roleId);
      const generationCurrent = (execution === null || (execution.taskGeneration === task.generation &&
        execution.requestGeneration === request.generation)) && (input === null ||
        (input.taskGeneration === task.generation && input.requestGeneration === request.generation));
      const visit = scope?.regionState?.visits.find((item) => item.id === decision?.id);
      const branch = scope?.regionState?.branches.find((item) => item.id === visit?.branchId);
      const diagnostic = runtimeStatus === "stopping" || (execution?.stopRequestedAt != null && execution.stopSettledAt === null) ? "stopping-awaiting-terminal" :
        !generationCurrent ? "stale-generation" :
        request.status === "cancelled" || task.status === "cancelled" ? "cancelled" :
        run?.state === "failed" || task.status === "failed" || request.status === "failed" ? "failed" :
        result?.verdict === "unverified" ? "awaiting-verification" :
        input?.yieldRequestedAt != null && !result ? "waiting-children" :
        dispatch?.state === "uncertain" ? "native-dispatch-uncertain" :
        run?.state === "running" ? run.turnId === null ? "awaiting-native-acceptance" : "native-running" :
        result || run?.state === "succeeded" || task.status === "completed" ? "settled" :
        execution ? "queued" : "awaiting-execution";
      return {
        task: { id: task.id, parentTaskId: task.parentTaskId, roleId: task.roleId, status: task.status, generation: task.generation,
          title: Array.from(task.prompt.trim().split(/\r\n|\n|\r/u, 1)[0]!.replace(/\s+/gu, " ")).slice(0, 200).join("") || null },
        activityAt: Math.max(task.createdAt, generationCurrent ? task.updatedAt : task.createdAt,
          execution?.createdAt ?? 0, input?.createdAt ?? 0, input?.yieldRequestedAt ?? 0,
          result?.createdAt ?? 0, result?.verifiedAt ?? 0, run?.updatedAt ?? 0,
          execution?.stopRequestedAt ?? 0, execution?.stopSettledAt ?? 0, stopAckedAt ?? 0,
          decision?.createdAt ?? 0, dispatch?.updatedAt ?? 0),
        configuredRole: role ? { id: role.id, name: role.name, providerId: role.providerId, model: role.model } : null,
        execution: execution ? { id: execution.id, attempt: execution.attempt, threadId: execution.threadId,
          taskGeneration: execution.taskGeneration, requestGeneration: execution.requestGeneration,
          stopRequestedAt: execution.stopRequestedAt, stopSettledAt: execution.stopSettledAt, stopOutcome: execution.stopOutcome, runtimeStatus, stopAckedAt } : null,
        input: input ? { id: input.id, queuedMessageId: input.queuedMessageId, kind: input.kind, yieldRequested: input.yieldRequestedAt !== null } : null,
        native: run ? { originalRequestId: run.originalRequestId, requestId: run.requestId, providerId: run.providerId,
          providerSessionId: run.providerSessionId, providerRunId: run.turnId, providerThreadId,
          dispatchExecutionId: dispatch?.executionId ?? null, dispatchState: dispatch?.state ?? null, state: run.state } : null,
        result: result ? { id: result.id, status: result.terminalState, verdict: result.verdict } : null,
        decision: decision ? { id: decision.id, nodeId: decision.targetNodeId, kind: decision.kind, edgeId: decision.edgeId,
          sourceInputId: sourceInputId ?? null, sourceResultId: decision.sourceResultId, sourceExecutionId: sourceInput?.executionId ?? null, sourceTaskId: sourceInput?.taskId ?? null,
          state: decision.state, capacityState: decision.capacityState } : null,
        branch: branch && visit ? { id: branch.id, epoch: visit.branchEpoch, phase: branch.phase, visitPhase: visit.phase,
          current: generationCurrent && scope?.requestGeneration === request.generation && branch.phase === "open" && visit.phase === "open" && branch.epoch === visit.branchEpoch && branch.currentVisitId === visit.id } : null,
        generationCurrent, diagnostic,
      };
    });
    const last = page.at(-1);
    return agentTeamActivitySchema.parse({
      version: 1,
      request: { id: request.id, teamId: request.teamId, projectId: request.projectId,
        originThreadId: request.originThreadId, status: request.status, generation: request.generation,
        definitionRevision: request.snapshot.revision },
      policy: { advisorActivation: "explicit-thread", memoryScope: "project", memoryProjectId: request.projectId,
        globalMemory: "explicit-selection", advisorVerdict: "advice-only" },
      graph: scope ? { id: scope.id, compilerVersion: scope.compilerVersion, graphVersion: scope.graphVersion, phase: scope.phase,
        requestGeneration: scope.requestGeneration, cancelEpoch: scope.cancelEpoch,
        nodes: "execution" in request.snapshot ? request.snapshot.execution.graph.nodes.map(({ id, roleId }) => ({ id, roleId })) : [],
        edges: "execution" in request.snapshot ? request.snapshot.execution.graph.edges.map((edge) => "producer" in edge
          ? { id: edge.id, fromNodeId: edge.from.nodeId, toNodeId: edge.to.nodeId, trigger: edge.producer === "controller-dispatch" ? "dispatch" : edge.trigger }
          : { id: edge.id, fromNodeId: edge.fromNodeId, toNodeId: edge.toNodeId, trigger: edge.trigger }) : [],
      } : null,
      items, nextCursor: rows.length > query.limit && last
        ? JSON.stringify([request.id, request.generation, last.task.id, last.execution?.id ?? "", last.input?.id ?? ""]) : null,
    });
  });
}
