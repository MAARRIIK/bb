import {
  requireAgentTeamControllerRootContext,
  requireAgentTeamControllerScopeContext,
  requireAgentTeamControllerDecisionForMaterialization,
  holdAgentTeamControllerDecisionCapacityInTransaction,
  listAgentTeamControllerCapacityReservations,
  fenceAgentTeamControllerScopeCancelledInTransaction,
} from "./agent-team-controller-graph.js";
import { alias } from "drizzle-orm/sqlite-core";
import { isDeepStrictEqual } from "node:util";
import { createThreadId } from "../ids.js";
import { createHash } from "node:crypto";
import {
  and,
  count,
  eq,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  isAgentTeamGraphDefinition,
  permissionModeRank,
  promptInputSchema,
  type AgentTeamGraphDefinition,
} from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import {
  agentTeamChatLaunches,
  agentTeamChatIntents,
  threadMessageMutations,
  agentTeamRequests,
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  agentTeamManagedInputs,
  agentTeamTaskExecutions,
  agentTeamTasks,
  environments,
  events,
  hosts,
  queuedTaskRuns,
  queuedThreadMessages,
  threadRunDispatches,
  threadRunStates,
  threadTurnRequests,
  threads,
} from "../schema.js";
import {
  AgentTeamStateError,
  assertAgentTeamRequestAcceptsWork,
  executionWasNeverAdmitted,
  getAgentTeamExecutionByThread,
  getAgentTeamRequest,
  getAgentTeamTask,
  listReadyCancellationsForTasks,
  requireAgentTeamRoleAccountBinding,
} from "./agent-teams.js";
import {
  bindThreadProviderAccountInTransaction,
  getThreadProviderAccountBinding,
} from "./provider-account-bindings.js";
import { getThread } from "./threads.js";

export type AgentTeamGraphScopeRow = typeof agentTeamGraphScopes.$inferSelect;
export type AgentTeamGraphDecisionRow =
  typeof agentTeamGraphDecisions.$inferSelect;

function requireTime(now: number): void {
  if (!Number.isSafeInteger(now) || now < 0)
    throw new AgentTeamStateError("invalid", "Invalid graph timestamp");
}
function requireGeneration(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new AgentTeamStateError("invalid", "Invalid graph generation");
}
function hash(value: unknown): string {
  const serialized = JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : item,
  );
  if (serialized === undefined)
    throw new AgentTeamStateError("invalid", "Invalid graph hash payload");
  return createHash("sha256").update(serialized).digest("hex");
}
export { hash as hashAgentTeamGraphPayload };

function requireRootGraphContext(
  db: DbQueryConnection,
  requestId: string,
  ownerTaskId: string,
) {
  const request = getAgentTeamRequest(db, requestId);
  const task = getAgentTeamTask(db, ownerTaskId);
  if (request === null || task === null)
    throw new AgentTeamStateError(
      "not_found",
      "Graph ownership is unavailable",
    );
  if (
    !isAgentTeamGraphDefinition(request.snapshot) ||
    request.snapshot.execution.graph.version !== 1 ||
    task.requestId !== request.id ||
    task.parentTaskId !== null ||
    task.depth !== 0 ||
    task.roleId !== request.snapshot.entryRoleId
  )
    throw new AgentTeamStateError(
      "invalid",
      "Graph scope requires its accepted root control task",
    );
  const definition: AgentTeamGraphDefinition = request.snapshot;
  const role = definition.roles.find(
    (candidate) => candidate.id === task.roleId,
  );
  if (role === undefined || role.permissionMode !== task.permissionCeiling)
    throw new AgentTeamStateError(
      "invalid",
      "Graph owner permission exceeds its accepted ceiling",
    );
  return { request, task, definition, role };
}
function roleHash(
  context: {
    definition: AgentTeamGraphDefinition;
    request: NonNullable<ReturnType<typeof getAgentTeamRequest>>;
    task: NonNullable<ReturnType<typeof getAgentTeamTask>>;
  },
  roleId: string,
): string {
  const role = context.definition.roles.find(
    (candidate) => candidate.id === roleId,
  );
  if (role === undefined)
    throw new AgentTeamStateError(
      "invalid",
      "Graph target role is unavailable",
    );
  return hash({
    role,
    account: context.request.roleAccountBindings?.[role.id] ?? null,
    permissionCeiling: context.task.permissionCeiling,
  });
}
export function getAgentTeamGraphScope(
  db: DbQueryConnection,
  scopeId: string,
): AgentTeamGraphScopeRow | null {
  return (
    db
      .select()
      .from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.id, scopeId))
      .get() ?? null
  );
}
function requireScopeContext(db: DbQueryConnection, scopeId: string) {
  const scope = getAgentTeamGraphScope(db, scopeId);
  if (scope === null)
    throw new AgentTeamStateError("not_found", "Graph scope is unavailable");
  if (scope.graphVersion === 2)
    return requireAgentTeamControllerScopeContext(db, scope.id);
  const owner = getAgentTeamTask(db, scope.ownerTaskId);
  if (owner === null || owner.requestId !== scope.requestId)
    throw new AgentTeamStateError(
      "conflict",
      "Graph scope owner belongs to another request",
    );
  const context = requireRootGraphContext(
    db,
    scope.requestId,
    scope.ownerTaskId,
  );
  if (
    scope.parentScopeId !== null ||
    scope.graphVersion !== 1 ||
    scope.definitionHash !== hash(context.definition) ||
    scope.graphHash !== hash(context.definition.execution) ||
    scope.ownerRoleHash !== roleHash(context, context.role.id) ||
    scope.originEnvironmentId !== context.request.originEnvironmentId ||
    scope.originHostId !== context.request.originHostId
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph scope differs from its frozen ownership",
    );
  return { ...context, scope };
}

function requireScopeWork(db: DbQueryConnection, scopeId: string, now: number) {
  requireTime(now);
  const context = requireScopeContext(db, scopeId);
  const { scope, request, task } = context;
  if (
    ["closed", "cancel_pending", "finalizing"].includes(scope.phase) ||
    scope.deadlineAt <= now ||
    request.generation !== scope.requestGeneration ||
    task.generation !== scope.ownerGeneration ||
    ["completed", "failed", "cancelled"].includes(request.status) ||
    ["completed", "failed", "cancelled"].includes(task.status)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph scope no longer accepts work",
    );
  assertAgentTeamRequestAcceptsWork(db, request.id);
  const control = getThread(db, scope.controlThreadId);
  const origin = getThread(db, request.originThreadId);
  const environment = db
    .select()
    .from(environments)
    .where(eq(environments.id, scope.originEnvironmentId))
    .get();
  const host = db
    .select()
    .from(hosts)
    .where(eq(hosts.id, scope.originHostId))
    .get();
  if (
    control === null ||
    origin === null ||
    control.projectId !== request.projectId ||
    control.providerId !== context.role.providerId ||
    control.environmentId !== scope.originEnvironmentId ||
    control.parentThreadId !== origin.id ||
    control.lifecycleOwnerThreadId !== origin.id ||
    control.modelOverride !== context.role.model ||
    control.reasoningLevelOverride !== context.role.reasoningLevel ||
    control.deletedAt !== null ||
    control.archivedAt !== null ||
    origin.deletedAt !== null ||
    origin.archivedAt !== null ||
    origin.environmentId !== scope.originEnvironmentId ||
    environment === undefined ||
    environment.projectId !== request.projectId ||
    environment.hostId !== scope.originHostId ||
    environment.status !== "ready" ||
    environment.retireAt !== null ||
    environment.teardownStatus !== null ||
    host === undefined ||
    host.destroyedAt !== null
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph frozen placement is unavailable",
    );
  requireAgentTeamRoleAccountBinding(db, {
    request,
    roleId: context.role.id,
    threadId: control.id,
  });
  return { ...context, control };
}

function registerGraphScopeForVersionInTransaction(
  tx: DbTransaction,
  args: {
    requestId: string;
    requestGeneration: number;
    ownerTaskId: string;
    ownerGeneration: number;
    controlThreadId: string;
    now: number;
  },
  graphVersion: 1 | 2,
  compilerVersion: NonNullable<
    AgentTeamGraphScopeRow["compilerVersion"]
  > = "controller-sequential-v1",
): { scope: AgentTeamGraphScopeRow; created: boolean } {
  requireTime(args.now);
  requireGeneration(args.requestGeneration);
  requireGeneration(args.ownerGeneration);
  const controllerContext =
    graphVersion === 2
      ? requireAgentTeamControllerRootContext(
          tx,
          args.requestId,
          args.ownerTaskId,
          compilerVersion,
        )
      : null;
  const context =
    controllerContext ??
    requireRootGraphContext(tx, args.requestId, args.ownerTaskId);
  const existing = tx
    .select()
    .from(agentTeamGraphScopes)
    .where(
      and(
        eq(agentTeamGraphScopes.requestId, args.requestId),
        eq(agentTeamGraphScopes.requestGeneration, args.requestGeneration),
        isNull(agentTeamGraphScopes.parentScopeId),
      ),
    )
    .get();
  if (existing !== undefined) {
    if (
      existing.graphVersion !== graphVersion ||
      (graphVersion === 2 && existing.compilerVersion !== compilerVersion) ||
      existing.ownerTaskId !== args.ownerTaskId ||
      existing.ownerGeneration !== args.ownerGeneration ||
      existing.controlThreadId !== args.controlThreadId
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph scope identity has already been registered",
      );
    requireScopeContext(tx, existing.id);
    return { scope: existing, created: false };
  }
  const { request, task, role, definition } = context;
  if (
    request.generation !== args.requestGeneration ||
    task.generation !== args.ownerGeneration ||
    ["completed", "failed", "cancelled"].includes(request.status) ||
    ["completed", "failed", "cancelled"].includes(task.status) ||
    request.originEnvironmentId === null ||
    request.originHostId === null
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph scope ownership is no longer live",
    );
  if (definition.roles.some((role) => role.accountBindingId === null))
    throw new AgentTeamStateError(
      "invalid",
      "Graph ownership requires explicit frozen role accounts",
    );
  assertAgentTeamRequestAcceptsWork(tx, request.id);
  const control = getThread(tx, args.controlThreadId);
  const origin = getThread(tx, request.originThreadId);
  const environment = tx
    .select()
    .from(environments)
    .where(eq(environments.id, request.originEnvironmentId))
    .get();
  const host = tx
    .select()
    .from(hosts)
    .where(eq(hosts.id, request.originHostId))
    .get();
  if (
    control === null ||
    origin === null ||
    control.projectId !== request.projectId ||
    control.environmentId !== request.originEnvironmentId ||
    control.parentThreadId !== origin.id ||
    control.providerId !== role.providerId ||
    control.executionKind !== "provider" ||
    control.status !== "pending" ||
    control.startupContext !== null ||
    control.sourceThreadId !== null ||
    control.originKind !== null ||
    control.providerSessionId !== null ||
    control.deletedAt !== null ||
    control.archivedAt !== null ||
    (control.lifecycleOwnerThreadId !== null &&
      control.lifecycleOwnerThreadId !== origin.id) ||
    origin.deletedAt !== null ||
    origin.archivedAt !== null ||
    origin.environmentId !== request.originEnvironmentId ||
    environment === undefined ||
    environment.projectId !== request.projectId ||
    environment.hostId !== request.originHostId ||
    environment.status !== "ready" ||
    environment.retireAt !== null ||
    environment.teardownStatus !== null ||
    host === undefined ||
    host.destroyedAt !== null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph control thread must be its pristine frozen child",
    );
  if (
    getAgentTeamExecutionByThread(tx, control.id) !== null ||
    tx
      .select({ id: agentTeamGraphScopes.id })
      .from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.controlThreadId, control.id))
      .get() !== undefined ||
    tx
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.threadId, control.id))
      .get() !== undefined ||
    tx
      .select({ id: events.id })
      .from(events)
      .where(eq(events.threadId, control.id))
      .get() !== undefined ||
    tx
      .select({ id: threadTurnRequests.requestId })
      .from(threadTurnRequests)
      .where(eq(threadTurnRequests.threadId, control.id))
      .get() !== undefined ||
    tx
      .select({ id: threadRunDispatches.requestId })
      .from(threadRunDispatches)
      .where(eq(threadRunDispatches.threadId, control.id))
      .get() !== undefined ||
    tx
      .select({ id: threadRunStates.threadId })
      .from(threadRunStates)
      .where(
        and(
          eq(threadRunStates.threadId, control.id),
          sql`(${threadRunStates.heldTurnId} IS NOT NULL OR ${threadRunStates.stopRequestedAt} IS NOT NULL)`,
        ),
      )
      .get() !== undefined
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph control thread already owns work",
    );
  if (
    tx
      .select({ id: threadMessageMutations.clientMutationId })
      .from(threadMessageMutations)
      .where(eq(threadMessageMutations.threadId, control.id))
      .get() !== undefined ||
    tx
      .select({ id: queuedTaskRuns.queuedMessageId })
      .from(queuedTaskRuns)
      .where(eq(queuedTaskRuns.threadId, control.id))
      .get() !== undefined ||
    tx
      .select({ id: agentTeamChatIntents.id })
      .from(agentTeamChatIntents)
      .where(eq(agentTeamChatIntents.originThreadId, control.id))
      .get() !== undefined
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph control thread already owns accepted input",
    );
  if (
    tx
      .select({ id: threads.id })
      .from(threads)
      .where(
        or(
          eq(threads.parentThreadId, control.id),
          eq(threads.sourceThreadId, control.id),
          eq(threads.lifecycleOwnerThreadId, control.id),
        ),
      )
      .get() !== undefined
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph control thread already has incoming lineage",
    );
  const account = requireAgentTeamRoleAccountBinding(tx, {
    request,
    roleId: role.id,
  });
  if (account !== null)
    bindThreadProviderAccountInTransaction(tx, {
      threadId: control.id,
      snapshot: account,
    });
  else if (getThreadProviderAccountBinding(tx, control.id) !== null)
    throw new AgentTeamStateError(
      "conflict",
      "Graph control account differs from its accepted role",
    );
  const deadlineAt =
    request.createdAt + definition.execution.graph.limits.deadlineMs;
  if (
    !Number.isSafeInteger(deadlineAt) ||
    deadlineAt <= args.now ||
    args.now < request.createdAt
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph scope deadline has expired",
    );
  const scope = tx
    .insert(agentTeamGraphScopes)
    .values({
      id: "team_graph_scope_" + nanoid(),
      requestId: request.id,
      requestGeneration: args.requestGeneration,
      ownerTaskId: task.id,
      ownerGeneration: args.ownerGeneration,
      parentScopeId: null,
      controlThreadId: control.id,
      originEnvironmentId: request.originEnvironmentId,
      originHostId: request.originHostId,
      graphVersion,
      compilerVersion: controllerContext?.compiled.version ?? null,
      compiledPlanHash:
        controllerContext === null ? null : hash(controllerContext.compiled),
      fanoutState:
        compilerVersion === "controller-fanout-v1"
          ? {
              version: 1,
              revision: 0,
              nextReadyOrdinal: 1,
              forkReviewDecisionId: null,
              fairness: { lastAdmitted: null, controlPreferenceUsed: false },
              aggregateFailure: null,
              closeWorkIntent: null,
              tokens: [],
            }
          : null,
      currentControlInputId: null,
      definitionHash: hash(definition),
      graphHash: hash(definition.execution),
      ownerRoleHash: roleHash(context, role.id),
      phase: "parked",
      waitEpoch: 0,
      cancelEpoch: 0,
      transitionCount: 0,
      controlTurnCount: 0,
      deadlineAt,
      closedAt: null,
      createdAt: args.now,
      updatedAt: args.now,
    })
    .returning()
    .get();
  tx.update(threads)
    .set({
      modelOverride: role.model,
      reasoningLevelOverride: role.reasoningLevel,
      lifecycleOwnerThreadId: origin.id,
    })
    .where(eq(threads.id, control.id))
    .run();
  return { scope, created: true };
}

type GraphScopeRegistration = Parameters<
  typeof registerGraphScopeForVersionInTransaction
>[1];

export function registerAgentTeamGraphScopeInTransaction(
  tx: DbTransaction,
  args: GraphScopeRegistration,
) {
  return registerGraphScopeForVersionInTransaction(tx, args, 1);
}

export function registerAgentTeamControllerGraphScopeInTransaction(
  tx: DbTransaction,
  args: GraphScopeRegistration,
) {
  return registerGraphScopeForVersionInTransaction(tx, args, 2);
}

export function registerAgentTeamControllerReworkGraphScopeInTransaction(
  tx: DbTransaction,
  args: GraphScopeRegistration,
) {
  return registerGraphScopeForVersionInTransaction(
    tx,
    args,
    2,
    "controller-sequential-rework-v1",
  );
}

export function registerAgentTeamControllerCyclesGraphScopeInTransaction(
  tx: DbTransaction,
  args: GraphScopeRegistration,
) {
  return registerGraphScopeForVersionInTransaction(
    tx,
    args,
    2,
    "controller-sequential-cycles-v1",
  );
}

export function registerAgentTeamControllerFanoutGraphScopeInTransaction(
  tx: DbTransaction,
  args: Parameters<
    typeof registerAgentTeamControllerCyclesGraphScopeInTransaction
  >[1],
) {
  return registerGraphScopeForVersionInTransaction(
    tx,
    args,
    2,
    "controller-fanout-v1",
  );
}

export function registerAgentTeamControllerRegionsGraphScopeInTransaction(
  tx: DbTransaction, args: Parameters<typeof registerAgentTeamControllerGraphScopeInTransaction>[1],
) { return registerGraphScopeForVersionInTransaction(tx, args, 2, "controller-regions-v1"); }

export function getAgentTeamGraphScopeByRequest(
  db: DbQueryConnection,
  args: { requestId: string; requestGeneration: number },
) {
  return (
    db
      .select()
      .from(agentTeamGraphScopes)
      .where(
        and(
          eq(agentTeamGraphScopes.requestId, args.requestId),
          eq(agentTeamGraphScopes.requestGeneration, args.requestGeneration),
          isNull(agentTeamGraphScopes.parentScopeId),
        ),
      )
      .get() ?? null
  );
}

export function getManagedAgentTeamThreadOwner(
  db: DbQueryConnection,
  threadId: string,
) {
  const execution = getAgentTeamExecutionByThread(db, threadId);
  const scope = db
    .select()
    .from(agentTeamGraphScopes)
    .where(eq(agentTeamGraphScopes.controlThreadId, threadId))
    .get();
  if (scope !== undefined) {
    const context = requireScopeContext(db, scope.id);
    if (
      execution !== null &&
      (execution.taskId !== scope.ownerTaskId ||
        execution.taskGeneration !== scope.ownerGeneration ||
        execution.requestGeneration !== scope.requestGeneration)
    )
      throw new AgentTeamStateError(
        "conflict",
        "Control execution differs from its graph ownership",
      );
    return {
      kind: "graph-control" as const,
      scope,
      request: context.request,
      task: context.task,
      execution,
    };
  }
  if (execution === null) return null;
  const task = getAgentTeamTask(db, execution.taskId);
  const request =
    task === null ? null : getAgentTeamRequest(db, task.requestId);
  if (task === null || request === null)
    throw new AgentTeamStateError(
      "conflict",
      "Managed execution ownership is unavailable",
    );
  return { kind: "execution" as const, scope: null, request, task, execution };
}
export function assertThreadIsNotAgentTeamGraphControl(
  db: DbQueryConnection,
  threadId: string,
): void {
  if (getManagedAgentTeamThreadOwner(db, threadId)?.kind === "graph-control")
    throw new AgentTeamStateError(
      "invalid",
      "Graph control input requires its persisted graph decision",
    );
}

export function fenceCancelledAgentTeamGraphScopeInTransaction(
  tx: DbTransaction,
  args: { scopeId: string; now: number },
): AgentTeamGraphScopeRow {
  requireTime(args.now);
  const { scope, request, task } = requireScopeContext(tx, args.scopeId);
  if (scope.graphVersion === 2)
    return fenceAgentTeamControllerScopeCancelledInTransaction(tx, args);
  if (scope.phase === "closed" || scope.phase === "cancel_pending")
    return scope;
  if (
    request.status !== "cancelled" ||
    task.status !== "cancelled" ||
    request.generation !== scope.requestGeneration + 1 ||
    task.generation !== scope.ownerGeneration + 1
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph cancellation needs its exact task/request fence",
    );
  const scopeCancellation = listReadyCancellationsForTasks(
    tx,
    [task.id],
    scope.requestGeneration,
  );
  if (!scopeCancellation.some((receipt) => receipt.taskId === task.id)) {
    const pending = tx
      .select({ id: agentTeamTaskExecutions.id })
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.taskId, task.id))
      .get();
    if (pending === undefined)
      throw new AgentTeamStateError(
        "conflict",
        "Graph cancellation has no durable owner proof",
      );
  }
  tx.update(agentTeamGraphScopes)
    .set({
      phase: "cancel_pending",
      cancelEpoch: scope.cancelEpoch + 1,
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
      ),
    )
    .run();
  tx.update(agentTeamGraphDecisions)
    .set({ state: "cancelled", capacityState: "released", updatedAt: args.now })
    .where(eq(agentTeamGraphDecisions.scopeId, scope.id))
    .run();
  return getAgentTeamGraphScope(tx, scope.id)!;
}
export function closeCancelledAgentTeamGraphScopeInTransaction(
  tx: DbTransaction,
  args: { scopeId: string; now: number },
) {
  const scope = fenceCancelledAgentTeamGraphScopeInTransaction(tx, args);
  if (scope.phase === "closed")
    return { kind: "closed" as const, created: false, scope };
  const control = getThread(tx, scope.controlThreadId);
  const unissuedControl = scope.compilerVersion === "controller-regions-v1" &&
    control?.status === "error" && scope.currentControlInputId !== null
    ? tx.select({ id: agentTeamManagedInputs.id }).from(agentTeamManagedInputs)
      .innerJoin(queuedTaskRuns, eq(queuedTaskRuns.queuedMessageId, agentTeamManagedInputs.queuedMessageId))
      .innerJoin(agentTeamTaskExecutions, eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId))
      .leftJoin(threadRunDispatches, eq(threadRunDispatches.requestId, queuedTaskRuns.requestId))
      .where(and(eq(agentTeamManagedInputs.id, scope.currentControlInputId),
        eq(agentTeamTaskExecutions.taskId, scope.ownerTaskId),
        eq(agentTeamTaskExecutions.threadId, scope.controlThreadId),
        eq(agentTeamTaskExecutions.stopOutcome, "runtime-ack"),
        sql`${queuedTaskRuns.requestId} IS NOT NULL AND ${queuedTaskRuns.originalRequestId} = ${queuedTaskRuns.requestId}`,
        isNull(queuedTaskRuns.turnId), eq(queuedTaskRuns.state, "cancelled"),
        isNull(threadRunDispatches.requestId))).get()
    : undefined;
  if (
    control === null ||
    (!["pending", "idle"].includes(control.status) && unissuedControl === undefined) ||
    tx
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.threadId, scope.controlThreadId))
      .get() !== undefined ||
    tx
      .select({ id: threadTurnRequests.requestId })
      .from(threadTurnRequests)
      .where(eq(threadTurnRequests.threadId, scope.controlThreadId))
      .get() !== undefined ||
    tx
      .select({ id: threadRunDispatches.requestId })
      .from(threadRunDispatches)
      .where(
        and(
          eq(threadRunDispatches.threadId, scope.controlThreadId),
          eq(threadRunDispatches.state, "uncertain"),
        ),
      )
      .get() !== undefined ||
    tx
      .select({ id: threadRunStates.threadId })
      .from(threadRunStates)
      .where(
        and(
          eq(threadRunStates.threadId, scope.controlThreadId),
          sql`(${threadRunStates.heldTurnId} IS NOT NULL OR (${threadRunStates.stopRequestedAt} IS NOT NULL AND ${threadRunStates.stopAckedAt} IS NULL))`,
        ),
      )
      .get() !== undefined
  )
    return { kind: "waiting" as const, scope };
  const tasks = tx
    .select()
    .from(agentTeamTasks)
    .where(eq(agentTeamTasks.requestId, scope.requestId))
    .all();
  const cancellations = listReadyCancellationsForTasks(
    tx,
    tasks.map((task) => task.id),
    scope.requestGeneration,
  );
  for (const task of tasks) {
    if (!["completed", "failed", "cancelled"].includes(task.status))
      return { kind: "waiting" as const, scope };
    const executions = tx
      .select()
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.taskId, task.id))
      .all();
    if (
      executions.length === 0 &&
      !cancellations.some(
        (receipt) =>
          receipt.taskId === task.id &&
          receipt.delivery.kind === "not-admitted",
      )
    )
      return { kind: "waiting" as const, scope };
    for (const execution of executions) {
      const stopped =
        execution.stopRequestedAt !== null &&
        execution.stopSettledAt !== null &&
        execution.stopSettledAt >= execution.stopRequestedAt &&
        execution.stopOutcome !== null &&
        execution.stopProviderId !== null;
      if (
        !stopped &&
        !executionWasNeverAdmitted(
          tx,
          execution,
          execution.taskGeneration,
          execution.requestGeneration,
        )
      )
        return { kind: "waiting" as const, scope };
      if (
        tx
          .select({ id: threadTurnRequests.requestId })
          .from(threadTurnRequests)
          .where(eq(threadTurnRequests.threadId, execution.threadId))
          .get() !== undefined ||
        tx
          .select({ id: threadRunDispatches.requestId })
          .from(threadRunDispatches)
          .where(
            and(
              eq(threadRunDispatches.threadId, execution.threadId),
              eq(threadRunDispatches.state, "uncertain"),
            ),
          )
          .get() !== undefined ||
        tx
          .select({ id: threadRunStates.threadId })
          .from(threadRunStates)
          .where(
            and(
              eq(threadRunStates.threadId, execution.threadId),
              sql`${threadRunStates.heldTurnId} IS NOT NULL`,
            ),
          )
          .get() !== undefined ||
        tx
          .select({ id: queuedThreadMessages.id })
          .from(queuedThreadMessages)
          .where(eq(queuedThreadMessages.threadId, execution.threadId))
          .get() !== undefined ||
        tx
          .select({ id: queuedTaskRuns.queuedMessageId })
          .from(queuedTaskRuns)
          .where(
            and(
              eq(queuedTaskRuns.threadId, execution.threadId),
              notInArray(queuedTaskRuns.state, [
                "succeeded",
                "failed",
                "cancelled",
              ]),
            ),
          )
          .get() !== undefined
      )
        return { kind: "waiting" as const, scope };
    }
  }
  if (scope.graphVersion === 2)
    tx.update(agentTeamGraphDecisions)
      .set({
        state: "cancelled",
        capacityState: "released",
        updatedAt: args.now,
      })
      .where(eq(agentTeamGraphDecisions.scopeId, scope.id))
      .run();
  tx.update(agentTeamGraphScopes)
    .set({ phase: "closed", closedAt: args.now, updatedAt: args.now })
    .where(eq(agentTeamGraphScopes.id, scope.id))
    .run();
  return {
    kind: "closed" as const,
    created: true,
    scope: getAgentTeamGraphScope(tx, scope.id)!,
  };
}

export function getAgentTeamGraphDecision(
  db: DbQueryConnection,
  decisionId: string,
): AgentTeamGraphDecisionRow | null {
  return (
    db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, decisionId))
      .get() ?? null
  );
}
function bootstrapSourceHash(
  context: ReturnType<typeof requireScopeContext>,
): string {
  return hash({
    requestId: context.request.id,
    requestGeneration: context.scope.requestGeneration,
    input: context.request.input,
    executionHash: context.request.executionHash,
    graphHash: context.scope.graphHash,
  });
}
export function reserveAgentTeamGraphBootstrapDecisionInTransaction(
  tx: DbTransaction,
  args: { scopeId: string; now: number },
) {
  const context = requireScopeWork(tx, args.scopeId, args.now);
  const { scope, request, task, definition } = context;
  if (scope.graphVersion !== 1 || definition.execution.graph.version !== 1)
    throw new AgentTeamStateError(
      "invalid",
      "Version1 bootstrap cannot execute a controller graph",
    );
  const previous = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.decisionKey, "bootstrap"),
      ),
    )
    .get();
  if (previous !== undefined) {
    const checked =
      requireAgentTeamGraphDecisionForMaterializationInTransaction(tx, {
        decisionId: previous.id,
        now: args.now,
      });
    return { ...checked, created: false };
  }
  const node = definition.execution.graph.nodes.find(
    (candidate) => candidate.id === definition.execution.graph.entryNodeId,
  )!;
  const role = definition.roles.find(
    (candidate) => candidate.id === node.roleId,
  )!;
  if (
    scope.phase !== "parked" ||
    scope.waitEpoch !== 0 ||
    scope.cancelEpoch !== 0 ||
    permissionModeRank(role.permissionMode) >
      permissionModeRank(task.permissionCeiling) ||
    definition.limits.maxDepth < 1
  )
    throw new AgentTeamStateError(
      "invalid",
      "Graph bootstrap exceeds its owner authority",
    );
  requireAgentTeamRoleAccountBinding(tx, { request, roleId: role.id });
  const taskCount = tx
    .select({ count: count() })
    .from(agentTeamTasks)
    .where(eq(agentTeamTasks.requestId, request.id))
    .get()!.count;
  const childCount = tx
    .select({ count: count() })
    .from(agentTeamTasks)
    .where(eq(agentTeamTasks.parentTaskId, task.id))
    .get()!.count;
  if (
    taskCount >= definition.limits.maxTasks ||
    childCount >=
      Math.min(
        definition.limits.maxTasks - 1,
        1 + definition.execution.graph.limits.maxTransitions,
      )
  )
    throw new AgentTeamStateError(
      "limit",
      "Graph stage task budget is exhausted",
    );
  const rules = [
    definition.instructions.rules,
    context.role.instructions.rules,
    role.instructions.systemPrompt,
    role.instructions.rules,
  ]
    .filter((text) => text.length > 0)
    .join("\n\n");
  if (rules.length > 32_768)
    throw new AgentTeamStateError(
      "invalid",
      "Graph stage instructions exceed the application budget",
    );
  const content = request.input.map((part) => promptInputSchema.parse(part));
  const prompt =
    content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n\n") || "Execute the frozen graph input";
  if (prompt.length > 100_000)
    throw new AgentTeamStateError(
      "invalid",
      "Graph stage prompt exceeds the task budget",
    );
  const delegationKey = JSON.stringify([
    task.id,
    "graph:" + scope.id + ":bootstrap",
  ]);
  if (
    tx
      .select({ id: agentTeamTasks.id })
      .from(agentTeamTasks)
      .where(
        and(
          eq(agentTeamTasks.requestId, request.id),
          eq(agentTeamTasks.delegationKey, delegationKey),
        ),
      )
      .get() !== undefined
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph bootstrap task has no matching decision receipt",
    );
  const target = tx
    .insert(agentTeamTasks)
    .values({
      id: "team_task_" + nanoid(),
      requestId: request.id,
      parentTaskId: task.id,
      roleId: role.id,
      delegationKey,
      prompt,
      depth: 1,
      permissionCeiling: role.permissionMode,
      status: "accepted",
      generation: 0,
      result: null,
      createdAt: args.now,
      updatedAt: args.now,
    })
    .returning()
    .get();
  const decision = tx
    .insert(agentTeamGraphDecisions)
    .values({
      id: "team_graph_decision_" + nanoid(),
      scopeId: scope.id,
      decisionKey: "bootstrap",
      kind: "bootstrap",
      targetKind: "stage",
      state: "reserved",
      capacityState: "dormant",
      requestGeneration: scope.requestGeneration,
      ownerGeneration: scope.ownerGeneration,
      waitEpoch: scope.waitEpoch,
      cancelEpoch: scope.cancelEpoch,
      graphHash: scope.graphHash,
      sourceResultId: null,
      verifierInputId: null,
      edgeId: null,
      sourceHash: bootstrapSourceHash(context),
      targetNodeId: node.id,
      targetRoleId: role.id,
      targetRoleHash: roleHash(context, role.id),
      targetTaskId: target.id,
      targetTaskGeneration: target.generation,
      targetThreadId: createThreadId(),
      targetInputId: null,
      input: content,
      payloadHash: hash(content),
      createdAt: args.now,
      updatedAt: args.now,
    })
    .returning()
    .get();
  return { scope, request, task: target, decision, created: true };
}
export function requireAgentTeamGraphDecisionForMaterializationInTransaction(
  tx: DbQueryConnection,
  args: { decisionId: string; now: number },
) {
  const decision = getAgentTeamGraphDecision(tx, args.decisionId);
  if (decision === null)
    throw new AgentTeamStateError("not_found", "Graph decision is unavailable");
  const decisionScope = getAgentTeamGraphScope(tx, decision.scopeId);
  if (decisionScope?.graphVersion === 2)
    return requireAgentTeamControllerDecisionForMaterialization(tx, args);
  const context = requireScopeWork(tx, decision.scopeId, args.now);
  const { scope, request, definition } = context;
  const task = getAgentTeamTask(tx, decision.targetTaskId);
  const role = definition.roles.find(
    (candidate) => candidate.id === decision.targetRoleId,
  );
  if (decision.kind !== "bootstrap" || decision.targetKind !== "stage")
    throw new AgentTeamStateError(
      "invalid",
      "This graph decision kind is not executable in the foundation unit",
    );
  if (
    decision.state !== "reserved" ||
    decision.requestGeneration !== scope.requestGeneration ||
    decision.ownerGeneration !== scope.ownerGeneration ||
    decision.waitEpoch !== scope.waitEpoch ||
    decision.cancelEpoch !== scope.cancelEpoch ||
    decision.graphHash !== scope.graphHash ||
    decision.sourceResultId !== null ||
    decision.verifierInputId !== null ||
    decision.edgeId !== null ||
    decision.targetNodeId !== definition.execution.graph.entryNodeId ||
    decision.targetRoleId !==
      definition.execution.graph.nodes.find(
        (node) => node.id === definition.execution.graph.entryNodeId,
      )?.roleId ||
    decision.sourceHash !== bootstrapSourceHash(context) ||
    decision.payloadHash !== hash(decision.input) ||
    !isDeepStrictEqual(decision.input, request.input) ||
    decision.targetRoleHash !== roleHash(context, decision.targetRoleId) ||
    role === undefined ||
    task === null ||
    task.requestId !== request.id ||
    task.parentTaskId !== scope.ownerTaskId ||
    task.depth !== 1 ||
    task.generation !== decision.targetTaskGeneration ||
    task.roleId !== role.id ||
    task.prompt !==
      (decision.input
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n\n") || "Execute the frozen graph input") ||
    task.permissionCeiling !== role.permissionMode ||
    permissionModeRank(role.permissionMode) >
      permissionModeRank(context.task.permissionCeiling) ||
    task.delegationKey !==
      JSON.stringify([scope.ownerTaskId, "graph:" + scope.id + ":bootstrap"]) ||
    ["completed", "failed", "cancelled"].includes(task.status)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph decision differs from its frozen source or target",
    );
  const accountBinding = requireAgentTeamRoleAccountBinding(tx, {
    request,
    roleId: role.id,
  });
  if (getThread(tx, decision.targetThreadId) !== null)
    throw new AgentTeamStateError(
      "conflict",
      "Graph target materialization requires the next versioned binding unit",
    );
  const launch = tx
    .select()
    .from(agentTeamChatLaunches)
    .where(eq(agentTeamChatLaunches.requestId, request.id))
    .get();
  return {
    scope,
    request,
    task,
    decision,
    definition,
    role,
    accountBinding,
    environmentId: scope.originEnvironmentId,
    hostId: scope.originHostId,
    serviceTier: launch?.entryServiceTier ?? "default",
    clientLanguage: launch?.clientLanguage ?? null,
    instructions: null,
    queuedMessageId: decision.targetQueuedMessageId,
  };
}
export function holdAgentTeamGraphDecisionCapacityInTransaction(
  tx: DbTransaction,
  args: { decisionId: string; now: number },
) {
  const controllerDecision = getAgentTeamGraphDecision(tx, args.decisionId);
  if (
    controllerDecision !== null &&
    getAgentTeamGraphScope(tx, controllerDecision.scopeId)?.graphVersion === 2
  )
    return holdAgentTeamControllerDecisionCapacityInTransaction(tx, args);
  const context = requireAgentTeamGraphDecisionForMaterializationInTransaction(
    tx,
    args,
  );
  const { scope, decision } = context;
  const control = getThread(tx, scope.controlThreadId)!;
  if (
    !["pending", "idle"].includes(control.status) ||
    tx
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.threadId, control.id))
      .get() !== undefined ||
    tx
      .select({ id: threadTurnRequests.requestId })
      .from(threadTurnRequests)
      .where(eq(threadTurnRequests.threadId, control.id))
      .get() !== undefined ||
    tx
      .select({ id: threadRunDispatches.requestId })
      .from(threadRunDispatches)
      .where(
        and(
          eq(threadRunDispatches.threadId, control.id),
          eq(threadRunDispatches.state, "uncertain"),
        ),
      )
      .get() !== undefined ||
    tx
      .select({ id: threadRunStates.threadId })
      .from(threadRunStates)
      .where(
        and(
          eq(threadRunStates.threadId, control.id),
          sql`(${threadRunStates.heldTurnId} IS NOT NULL OR (${threadRunStates.stopRequestedAt} IS NOT NULL AND ${threadRunStates.stopAckedAt} IS NULL))`,
        ),
      )
      .get() !== undefined
  )
    throw new AgentTeamStateError(
      "stopped",
      "The graph control turn still owns admission capacity",
    );
  const held = tx
    .select({ count: count() })
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.capacityState, "held"),
        sql`${agentTeamGraphDecisions.id} <> ${decision.id}`,
      ),
    )
    .get()!.count;
  if (held >= context.definition.execution.graph.limits.maxConcurrentStages)
    throw new AgentTeamStateError(
      "limit",
      "Graph prospective capacity is exhausted",
    );
  if (decision.capacityState === "released")
    throw new AgentTeamStateError(
      "stopped",
      "Graph capacity claim is already released",
    );
  if (decision.capacityState === "held") return { decision, created: false };
  tx.update(agentTeamGraphDecisions)
    .set({ capacityState: "held", updatedAt: args.now })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, decision.id),
        eq(agentTeamGraphDecisions.capacityState, "dormant"),
      ),
    )
    .run();
  return {
    decision: getAgentTeamGraphDecision(tx, decision.id)!,
    created: true,
  };
}

export function listAgentTeamGraphCapacityReservations(
  db: DbQueryConnection,
): { id: string; hostId: string }[] {
  const owner = alias(agentTeamTasks, "graph_capacity_owner");
  const target = alias(agentTeamTasks, "graph_capacity_target");
  const legacy = db
    .select({
      id: agentTeamGraphDecisions.targetThreadId,
      hostId: agentTeamGraphScopes.originHostId,
    })
    .from(agentTeamGraphDecisions)
    .innerJoin(
      agentTeamGraphScopes,
      eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId),
    )
    .innerJoin(
      agentTeamRequests,
      eq(agentTeamRequests.id, agentTeamGraphScopes.requestId),
    )
    .innerJoin(owner, eq(owner.id, agentTeamGraphScopes.ownerTaskId))
    .innerJoin(target, eq(target.id, agentTeamGraphDecisions.targetTaskId))
    .where(
      and(
        eq(agentTeamGraphScopes.graphVersion, 1),
        eq(agentTeamGraphDecisions.capacityState, "held"),
        inArray(agentTeamGraphDecisions.state, ["reserved", "bound"]),
        eq(agentTeamGraphDecisions.targetKind, "stage"),
        eq(agentTeamGraphDecisions.kind, "bootstrap"),
        notInArray(agentTeamGraphScopes.phase, [
          "cancel_pending",
          "closed",
          "finalizing",
        ]),
        eq(
          agentTeamGraphDecisions.requestGeneration,
          agentTeamGraphScopes.requestGeneration,
        ),
        eq(
          agentTeamGraphDecisions.ownerGeneration,
          agentTeamGraphScopes.ownerGeneration,
        ),
        eq(agentTeamGraphDecisions.waitEpoch, agentTeamGraphScopes.waitEpoch),
        eq(
          agentTeamGraphDecisions.cancelEpoch,
          agentTeamGraphScopes.cancelEpoch,
        ),
        eq(agentTeamGraphDecisions.graphHash, agentTeamGraphScopes.graphHash),
        eq(
          agentTeamRequests.generation,
          agentTeamGraphScopes.requestGeneration,
        ),
        eq(owner.generation, agentTeamGraphScopes.ownerGeneration),
        eq(owner.requestId, agentTeamRequests.id),
        eq(target.requestId, agentTeamRequests.id),
        eq(target.parentTaskId, owner.id),
        eq(target.generation, agentTeamGraphDecisions.targetTaskGeneration),
        eq(target.roleId, agentTeamGraphDecisions.targetRoleId),
        notInArray(owner.status, ["completed", "failed", "cancelled"]),
        notInArray(target.status, ["completed", "failed", "cancelled"]),
        notInArray(agentTeamRequests.status, [
          "completed",
          "failed",
          "cancelled",
        ]),
        sql`json_extract(${agentTeamRequests.snapshot}, '$.execution.mode') = 'graph-v1'`,
        eq(
          agentTeamRequests.originEnvironmentId,
          agentTeamGraphScopes.originEnvironmentId,
        ),
        eq(agentTeamRequests.originHostId, agentTeamGraphScopes.originHostId),
        sql`${agentTeamGraphScopes.deadlineAt} > ${Date.now()}`,
      ),
    )
    .orderBy(agentTeamGraphScopes.id, agentTeamGraphDecisions.id)
    .all();
  return [
    ...new Map(
      [...legacy, ...listAgentTeamControllerCapacityReservations(db)].map(
        (row) => [row.id, row],
      ),
    ).values(),
  ];
}
