import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNull,
  notInArray,
  sql,
} from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  AgentTeamControllerCompileError,
  agentTeamControllerDispatchInputSchema,
  buildAgentTeamControllerStageInstructions,
  compileAgentTeamControllerVertical,
  isAgentTeamControllerGraphDefinition,
  isAgentTeamGraphDefinition,
  jsonObjectSchema,
  threadProvisionEnvironmentIntentSchema,
  promptInputSchema,
  type AgentTeamCompiledControllerVertical,
  type AgentTeamControllerGraphDefinition,
  type ClientTurnRequestId,
  type ProviderSessionSource,
} from "@bb/domain";
import {
  rootConnectionOf,
  type DbQueryConnection,
  type DbTransaction,
} from "../connection.js";
import { createQueuedThreadMessageId, createThreadId } from "../ids.js";
import {
  agentTeamChatLaunches,
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  agentTeamManagedInputs,
  agentTeamRequests,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  agentTeamTaskCancellations,
  agentTeamTasks,
  environments,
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
  getAgentTeamExecutionByThread,
  getAgentTeamManagedInput,
  getAgentTeamRequest,
  getAgentTeamTask,
  requireAgentTeamManagedInputRunInTransaction,
  hashAgentTeamQueuedExecution,
  requireAgentTeamRoleAccountBinding,
  getAgentTeamReadyYieldOutcomes,
  listReadyCancellationsForTasks,
  enqueueAgentTeamContinuationInTransaction,
} from "./agent-teams.js";
import { hashAgentTeamGraphPayload } from "./agent-team-graph.js";
import { bindThreadProviderAccountInTransaction } from "./provider-account-bindings.js";
import {
  createQueuedThreadMessageInTransaction,
  getQueuedThreadMessage,
  type CreateQueuedThreadMessageInput,
} from "./queued-thread-messages.js";
import { getThread } from "./threads.js";

type Scope = typeof agentTeamGraphScopes.$inferSelect;
type Decision = typeof agentTeamGraphDecisions.$inferSelect;
type Request = NonNullable<ReturnType<typeof getAgentTeamRequest>>;
type Task = NonNullable<ReturnType<typeof getAgentTeamTask>>;

function requireNow(now: number): void {
  if (!Number.isSafeInteger(now) || now < 0)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid controller graph timestamp",
    );
}
function compile(request: Request): AgentTeamCompiledControllerVertical {
  if (
    request.permissionCeiling === null ||
    !isAgentTeamControllerGraphDefinition(request.snapshot)
  )
    throw new AgentTeamStateError(
      "invalid",
      "Controller graph requires its explicitly accepted request ceiling",
    );
  if (request.executionHash === null || request.sourceInput === null)
    throw new AgentTeamStateError(
      "invalid",
      "Controller graph requires frozen prepared execution input",
    );
  try {
    return compileAgentTeamControllerVertical({
      definition: request.snapshot,
      requestPermissionCeiling: request.permissionCeiling,
    });
  } catch (error) {
    if (error instanceof AgentTeamControllerCompileError)
      throw new AgentTeamStateError("invalid", error.message);
    throw error;
  }
}
export function requireAgentTeamControllerRootContext(
  db: DbQueryConnection,
  requestId: string,
  ownerTaskId: string,
) {
  const request = getAgentTeamRequest(db, requestId);
  const task = getAgentTeamTask(db, ownerTaskId);
  if (request === null || task === null)
    throw new AgentTeamStateError(
      "not_found",
      "Controller graph owner is unavailable",
    );
  if (
    !isAgentTeamControllerGraphDefinition(request.snapshot) ||
    task.requestId !== request.id ||
    task.parentTaskId !== null ||
    task.depth !== 0 ||
    task.roleId !== request.snapshot.entryRoleId
  )
    throw new AgentTeamStateError(
      "conflict",
      "Controller scope requires its exact root task",
    );
  const definition: AgentTeamControllerGraphDefinition = request.snapshot;
  const compiled = compile(request);
  const role = definition.roles.find(
    (role) => role.id === compiled.controller.roleId,
  )!;
  if (
    task.permissionCeiling !== role.permissionMode ||
    definition.roles.some((role) => role.accountBindingId === null)
  )
    throw new AgentTeamStateError(
      "invalid",
      "Controller graph requires its frozen role permissions and explicit accounts",
    );
  return { request, task, definition, role, compiled };
}
export function requireAgentTeamControllerScopeContext(
  db: DbQueryConnection,
  scopeId: string,
) {
  const scope = db
    .select()
    .from(agentTeamGraphScopes)
    .where(eq(agentTeamGraphScopes.id, scopeId))
    .get();
  if (scope === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Controller scope is unavailable",
    );
  const context = requireAgentTeamControllerRootContext(
    db,
    scope.requestId,
    scope.ownerTaskId,
  );
  const { request, task, definition, role, compiled } = context;
  if (
    scope.parentScopeId !== null ||
    scope.graphVersion !== 2 ||
    scope.compilerVersion !== compiled.version ||
    scope.compiledPlanHash !== hashAgentTeamGraphPayload(compiled) ||
    scope.definitionHash !== hashAgentTeamGraphPayload(definition) ||
    scope.graphHash !== hashAgentTeamGraphPayload(definition.execution) ||
    scope.ownerRoleHash !==
      hashAgentTeamGraphPayload({
        role,
        account: request.roleAccountBindings?.[role.id] ?? null,
        permissionCeiling: task.permissionCeiling,
      }) ||
    scope.originEnvironmentId !== request.originEnvironmentId ||
    scope.originHostId !== request.originHostId
  )
    throw new AgentTeamStateError(
      "conflict",
      "Controller scope differs from its accepted compiler contract",
    );
  return { ...context, scope };
}
function requireScopeWork(db: DbQueryConnection, scopeId: string, now: number) {
  requireNow(now);
  const context = requireAgentTeamControllerScopeContext(db, scopeId);
  const { scope, request, task, role } = context;
  if (
    scope.closedAt !== null ||
    ["closed", "cancel_pending", "finalizing"].includes(scope.phase) ||
    scope.requestGeneration !== request.generation ||
    scope.ownerGeneration !== task.generation ||
    scope.deadlineAt <= now ||
    scope.createdAt > now ||
    ["completed", "failed", "cancelled"].includes(request.status) ||
    ["completed", "failed", "cancelled"].includes(task.status)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Controller scope no longer accepts new work",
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
  const execution = getAgentTeamExecutionByThread(db, scope.controlThreadId);
  if (
    control === null ||
    origin === null ||
    control.projectId !== request.projectId ||
    control.providerId !== role.providerId ||
    control.environmentId !== scope.originEnvironmentId ||
    control.parentThreadId !== origin.id ||
    control.lifecycleOwnerThreadId !== origin.id ||
    control.modelOverride !== role.model ||
    control.reasoningLevelOverride !== role.reasoningLevel ||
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
    host.destroyedAt !== null ||
    execution?.stopRequestedAt != null
  )
    throw new AgentTeamStateError(
      "stopped",
      "Controller graph frozen placement is unavailable",
    );
  requireAgentTeamRoleAccountBinding(db, {
    request,
    roleId: role.id,
    threadId: control.id,
  });
  return { ...context, control };
}
function targetRoleHash(
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  roleId: string,
): string {
  const role = context.definition.roles.find((role) => role.id === roleId);
  if (role === undefined)
    throw new AgentTeamStateError(
      "invalid",
      "Compiled graph target role is unavailable",
    );
  return hashAgentTeamGraphPayload({
    role,
    account: context.request.roleAccountBindings?.[role.id] ?? null,
    permissionCeiling: role.permissionMode,
    requestPermissionCeiling: context.request.permissionCeiling,
    compiledPlanHash: context.scope.compiledPlanHash,
  });
}
function bootstrapSourceHash(
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
): string {
  return hashAgentTeamGraphPayload({
    kind: "controller-bootstrap",
    requestId: context.request.id,
    requestGeneration: context.scope.requestGeneration,
    executionHash: context.request.executionHash,
    input: context.request.input,
    sourceInput: context.request.sourceInput,
    payloadHash: context.request.payloadHash,
    compiledPlanHash: context.scope.compiledPlanHash,
  });
}
function getDecision(db: DbQueryConnection, id: string): Decision {
  const decision = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.id, id))
    .get();
  if (decision === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Controller decision is unavailable",
    );
  return decision;
}
export function reserveAgentTeamControllerBootstrapInTransaction(
  tx: DbTransaction,
  args: { scopeId: string; now: number },
) {
  requireNow(args.now);
  const context = requireAgentTeamControllerScopeContext(tx, args.scopeId);
  const { scope, request, task, compiled } = context;
  const previous = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.kind, "bootstrap"),
      ),
    )
    .get();
  if (previous !== undefined) {
    if (
      previous.targetKind !== "control" ||
      previous.targetTaskId !== task.id ||
      previous.targetTaskGeneration !== scope.ownerGeneration ||
      previous.targetThreadId !== scope.controlThreadId ||
      previous.sourceHash !== bootstrapSourceHash(context) ||
      previous.payloadHash !== hashAgentTeamGraphPayload(request.input) ||
      previous.targetRoleHash !==
        targetRoleHash(context, compiled.controller.roleId) ||
      previous.targetQueuedMessageId === null
    )
      throw new AgentTeamStateError(
        "conflict",
        "Controller bootstrap receipt differs from its original input",
      );
    return { scope, request, task, decision: previous, created: false };
  }
  requireScopeWork(tx, scope.id, args.now);
  if (
    scope.phase !== "parked" ||
    scope.waitEpoch !== 0 ||
    scope.cancelEpoch !== 0 ||
    scope.currentControlInputId !== null ||
    getAgentTeamExecutionByThread(tx, scope.controlThreadId) !== null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Controller original input has already been consumed",
    );
  const input = request.input.map((part) => promptInputSchema.parse(part));
  const decision = tx
    .insert(agentTeamGraphDecisions)
    .values({
      id: "team_graph_decision_" + nanoid(),
      scopeId: scope.id,
      decisionKey: "controller-bootstrap",
      kind: "bootstrap",
      targetKind: "control",
      state: "reserved",
      capacityState: "dormant",
      requestGeneration: scope.requestGeneration,
      ownerGeneration: scope.ownerGeneration,
      waitEpoch: 0,
      cancelEpoch: 0,
      graphHash: scope.graphHash,
      sourceInputId: null,
      sourceResultId: null,
      verifierInputId: null,
      edgeId: null,
      sourceHash: bootstrapSourceHash(context),
      targetNodeId: compiled.controller.nodeId,
      targetRoleId: compiled.controller.roleId,
      targetRoleHash: targetRoleHash(context, compiled.controller.roleId),
      targetTaskId: task.id,
      targetTaskGeneration: task.generation,
      targetThreadId: scope.controlThreadId,
      targetQueuedMessageId: createQueuedThreadMessageId(),
      targetInputId: null,
      input,
      payloadHash: hashAgentTeamGraphPayload(input),
      createdAt: args.now,
      updatedAt: args.now,
    })
    .returning()
    .get();
  return { scope, request, task, decision, created: true };
}

function controlInstructions(
  context: ReturnType<typeof requireAgentTeamControllerRootContext>,
): { systemPrompt: string; rules: string; utf16Length: number } {
  const rules = [
    context.definition.instructions.rules,
    context.role.instructions.rules,
  ]
    .filter((text) => text.length > 0)
    .join("\n\n");
  const systemPrompt = context.role.instructions.systemPrompt;
  const utf16Length = [systemPrompt, rules]
    .filter((text) => text.length > 0)
    .join("\n\n").length;
  if (utf16Length > 32768)
    throw new AgentTeamStateError(
      "invalid",
      "Controller instructions exceed the application budget",
    );
  return { systemPrompt, rules, utf16Length };
}
export function getAgentTeamGraphRuntimeInstructions(
  db: DbQueryConnection,
  args: { executionId: string },
): { systemPrompt: string; rules: string; utf16Length: number } | null {
  const execution = db
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, args.executionId))
    .get();
  if (execution === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Managed graph execution is unavailable",
    );
  const task = getAgentTeamTask(db, execution.taskId);
  const request =
    task === null ? null : getAgentTeamRequest(db, task.requestId);
  if (request === null || task === null)
    throw new AgentTeamStateError(
      "conflict",
      "Managed graph task ownership is unavailable",
    );
  if (!isAgentTeamGraphDefinition(request.snapshot)) return null;
  const scope = db
    .select()
    .from(agentTeamGraphScopes)
    .where(
      and(
        eq(agentTeamGraphScopes.requestId, request.id),
        eq(agentTeamGraphScopes.requestGeneration, execution.requestGeneration),
        isNull(agentTeamGraphScopes.parentScopeId),
      ),
    )
    .get();
  if (scope === undefined || scope.graphVersion !== 2)
    throw new AgentTeamStateError(
      "invalid",
      "Graph runtime instructions require their compiled controller scope",
    );
  const context = requireScopeWork(db, scope.id, Date.now());
  if (
    execution.taskGeneration !== task.generation ||
    execution.requestGeneration !== request.generation ||
    execution.stopRequestedAt !== null ||
    ["completed", "failed", "cancelled"].includes(task.status)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph runtime instructions belong to a stopped execution",
    );
  if (task.id === scope.ownerTaskId) {
    if (execution.threadId !== scope.controlThreadId)
      throw new AgentTeamStateError(
        "conflict",
        "Controller execution belongs to another thread",
      );
    return controlInstructions(context);
  }
  const descendants: string[] = [];
  let stage: Task = task;
  while (stage.parentTaskId !== scope.ownerTaskId) {
    descendants.unshift(stage.roleId);
    if (
      stage.parentTaskId === null ||
      descendants.length >= context.definition.limits.maxDepth
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph descendant has no bounded compiled stage owner",
      );
    const parent = getAgentTeamTask(db, stage.parentTaskId);
    if (
      parent === null ||
      parent.requestId !== request.id ||
      ["completed", "failed", "cancelled"].includes(parent.status)
    )
      throw new AgentTeamStateError(
        "stopped",
        "Graph descendant parent is unavailable",
      );
    stage = parent;
  }
  const decision = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.targetTaskId, stage.id),
        eq(agentTeamGraphDecisions.targetKind, "stage"),
      ),
    )
    .get();
  if (
    decision === undefined ||
    decision.state !== "bound" ||
    decision.targetInputId === null ||
    decision.targetNodeId === null ||
    decision.targetTaskGeneration !== stage.generation ||
    decision.requestGeneration !== scope.requestGeneration ||
    decision.ownerGeneration !== scope.ownerGeneration ||
    decision.cancelEpoch !== scope.cancelEpoch ||
    decision.graphHash !== scope.graphHash ||
    decision.targetRoleId !== stage.roleId ||
    decision.targetRoleHash !== targetRoleHash(context, stage.roleId)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph stage instructions have no matching compiled decision",
    );
  return buildAgentTeamControllerStageInstructions({
    definition: context.definition,
    requestPermissionCeiling: context.compiled.requestPermissionCeiling,
    stageNodeId: decision.targetNodeId,
    descendantRoleIds: descendants,
  });
}

function dispatchSourceHash(
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  input: typeof agentTeamManagedInputs.$inferSelect,
  requestId: ClientTurnRequestId,
  turnId: string,
  source: ProviderSessionSource,
  edgeId: string,
  prompt: string,
): string {
  return hashAgentTeamGraphPayload({
    kind: "controller-dispatch",
    scopeId: context.scope.id,
    sourceInputId: input.id,
    sourceInputHash: input.queuedContentHash,
    sourceTaskGeneration: input.taskGeneration,
    sourceRequestGeneration: input.requestGeneration,
    requestId,
    turnId,
    source,
    edgeId,
    prompt,
    compiledPlanHash: context.scope.compiledPlanHash,
  });
}
export function recordAgentTeamControllerDispatchInTransaction(
  tx: DbTransaction,
  args: {
    inputId: string;
    requestId: ClientTurnRequestId;
    turnId: string;
    source: ProviderSessionSource;
    edgeId: string;
    prompt: string;
    now: number;
  },
) {
  requireNow(args.now);
  const command = agentTeamControllerDispatchInputSchema.parse({
    edgeId: args.edgeId,
    prompt: args.prompt,
  });
  const caller = requireAgentTeamManagedInputRunInTransaction(tx, args);
  const sourceDecision = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.targetInputId, caller.input.id),
        eq(agentTeamGraphDecisions.kind, "bootstrap"),
        eq(agentTeamGraphDecisions.targetKind, "control"),
      ),
    )
    .get();
  if (sourceDecision === undefined)
    throw new AgentTeamStateError(
      "invalid",
      "Controller dispatch requires its original admitted control input",
    );
  const context = requireScopeWork(tx, sourceDecision.scopeId, args.now);
  const { scope, request, task, compiled, definition } = context;
  if (
    caller.request.id !== request.id ||
    caller.task.id !== task.id ||
    caller.execution.threadId !== scope.controlThreadId ||
    sourceDecision.state !== "bound" ||
    sourceDecision.targetQueuedMessageId !== caller.input.queuedMessageId ||
    sourceDecision.sourceHash !== bootstrapSourceHash(context) ||
    sourceDecision.payloadHash !== hashAgentTeamGraphPayload(request.input) ||
    sourceDecision.payloadHash !==
      hashAgentTeamGraphPayload(sourceDecision.input) ||
    sourceDecision.targetRoleHash !==
      targetRoleHash(context, compiled.controller.roleId) ||
    sourceDecision.targetTaskId !== task.id ||
    sourceDecision.targetTaskGeneration !== scope.ownerGeneration ||
    sourceDecision.requestGeneration !== scope.requestGeneration ||
    sourceDecision.ownerGeneration !== scope.ownerGeneration ||
    sourceDecision.graphHash !== scope.graphHash ||
    compiled.dispatch.edgeId !== command.edgeId
  )
    throw new AgentTeamStateError(
      "conflict",
      "Controller dispatch caller differs from its frozen compiler producer",
    );
  const sourceHash = dispatchSourceHash(
    context,
    caller.input,
    args.requestId,
    args.turnId,
    args.source,
    command.edgeId,
    command.prompt,
  );
  const decisionKey = JSON.stringify([
    "controller-dispatch",
    "bootstrap",
    command.edgeId,
  ]);
  const previous = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.decisionKey, decisionKey),
      ),
    )
    .get();
  if (previous !== undefined) {
    const child = getAgentTeamTask(tx, previous.targetTaskId);
    if (
      previous.kind !== "controller-dispatch" ||
      previous.sourceInputId !== caller.input.id ||
      previous.sourceHash !== sourceHash ||
      previous.targetNodeId !== compiled.dispatch.targetNodeId ||
      previous.targetRoleId !== compiled.dispatch.targetRoleId ||
      previous.targetRoleHash !==
        targetRoleHash(context, compiled.dispatch.targetRoleId) ||
      child === null ||
      child.requestId !== request.id ||
      child.parentTaskId !== task.id ||
      child.roleId !== compiled.dispatch.targetRoleId ||
      child.prompt !== command.prompt ||
      child.permissionCeiling !==
        definition.roles.find(
          (role) => role.id === compiled.dispatch.targetRoleId,
        )?.permissionMode
    )
      throw new AgentTeamStateError(
        "conflict",
        "Controller dispatch command has already been used with another payload",
      );
    return { scope, task: child, decision: previous, created: false };
  }
  if (
    scope.phase !== "active" ||
    scope.waitEpoch !== sourceDecision.waitEpoch ||
    scope.cancelEpoch !== sourceDecision.cancelEpoch ||
    scope.currentControlInputId !== caller.input.id ||
    caller.input.yieldRequestedAt !== null ||
    caller.run.state !== "running" ||
    caller.thread === null ||
    caller.thread.status !== "active" ||
    caller.thread.archivedAt !== null ||
    caller.thread.deletedAt !== null ||
    caller.thread.providerId !== args.source.providerId ||
    caller.thread.providerSessionId !== args.source.providerSessionId
  )
    throw new AgentTeamStateError(
      "stopped",
      "Only the current admitted controller input can dispatch and wait",
    );
  const role = definition.roles.find(
    (role) => role.id === compiled.dispatch.targetRoleId,
  )!;
  requireAgentTeamRoleAccountBinding(tx, { request, roleId: role.id });
  buildAgentTeamControllerStageInstructions({
    definition,
    requestPermissionCeiling: compiled.requestPermissionCeiling,
    stageNodeId: compiled.dispatch.targetNodeId,
    descendantRoleIds: [],
  });
  const taskCount = tx
    .select({ count: count() })
    .from(agentTeamTasks)
    .where(eq(agentTeamTasks.requestId, request.id))
    .get()!.count;
  const visits = tx
    .select({ count: count() })
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.targetKind, "stage"),
        eq(
          agentTeamGraphDecisions.targetNodeId,
          compiled.dispatch.targetNodeId,
        ),
      ),
    )
    .get()!.count;
  const traversals = tx
    .select({ count: count() })
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.edgeId, command.edgeId),
      ),
    )
    .get()!.count;
  if (
    taskCount >= definition.limits.maxTasks ||
    definition.limits.maxDepth < 1 ||
    scope.transitionCount >= definition.execution.graph.limits.maxTransitions ||
    visits >= definition.execution.graph.limits.maxVisitsPerNode ||
    traversals >= definition.execution.graph.limits.maxTraversalsPerEdge
  )
    throw new AgentTeamStateError(
      "limit",
      "Controller dispatch exceeds its accepted task or transition budgets",
    );
  const child = tx
    .insert(agentTeamTasks)
    .values({
      id: "team_task_" + nanoid(),
      requestId: request.id,
      parentTaskId: task.id,
      roleId: role.id,
      delegationKey: JSON.stringify([
        task.id,
        "graph-controller:" + scope.id + ":" + decisionKey,
      ]),
      prompt: command.prompt,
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
  const input = [{ type: "text" as const, text: command.prompt, mentions: [] }];
  const decision = tx
    .insert(agentTeamGraphDecisions)
    .values({
      id: "team_graph_decision_" + nanoid(),
      scopeId: scope.id,
      decisionKey,
      kind: "controller-dispatch",
      targetKind: "stage",
      state: "reserved",
      capacityState: "dormant",
      requestGeneration: scope.requestGeneration,
      ownerGeneration: scope.ownerGeneration,
      waitEpoch: scope.waitEpoch + 1,
      cancelEpoch: scope.cancelEpoch,
      graphHash: scope.graphHash,
      sourceInputId: caller.input.id,
      sourceResultId: null,
      verifierInputId: null,
      edgeId: command.edgeId,
      sourceHash,
      targetNodeId: compiled.dispatch.targetNodeId,
      targetRoleId: role.id,
      targetRoleHash: targetRoleHash(context, role.id),
      targetTaskId: child.id,
      targetTaskGeneration: child.generation,
      targetThreadId: createThreadId(),
      targetQueuedMessageId: createQueuedThreadMessageId(),
      targetInputId: null,
      input,
      payloadHash: hashAgentTeamGraphPayload(input),
      createdAt: args.now,
      updatedAt: args.now,
    })
    .returning()
    .get();
  const waited = tx
    .update(agentTeamManagedInputs)
    .set({ awaitedTaskIds: [child.id], yieldRequestedAt: args.now })
    .where(
      and(
        eq(agentTeamManagedInputs.id, caller.input.id),
        isNull(agentTeamManagedInputs.yieldRequestedAt),
      ),
    )
    .run().changes;
  const advanced = tx
    .update(agentTeamGraphScopes)
    .set({
      phase: "blocked",
      waitEpoch: scope.waitEpoch + 1,
      transitionCount: scope.transitionCount + 1,
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
      ),
    )
    .run().changes;
  if (waited !== 1 || advanced !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Controller dispatch input or epoch changed",
    );
  return {
    scope: tx
      .select()
      .from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.id, scope.id))
      .get()!,
    task: child,
    decision,
    created: true,
  };
}

function threadQuiescent(
  db: DbQueryConnection,
  threadId: string,
  admittedQueueId?: string,
): boolean {
  const thread = getThread(db, threadId);
  return (
    thread !== null &&
    ["idle", "pending"].includes(thread.status) &&
    db
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(
        and(
          eq(queuedThreadMessages.threadId, threadId),
          admittedQueueId === undefined
            ? undefined
            : sql`${queuedThreadMessages.id} <> ${admittedQueueId}`,
        ),
      )
      .get() === undefined &&
    db
      .select({ id: threadTurnRequests.requestId })
      .from(threadTurnRequests)
      .where(eq(threadTurnRequests.threadId, threadId))
      .get() === undefined &&
    db
      .select({ id: threadRunDispatches.requestId })
      .from(threadRunDispatches)
      .where(
        and(
          eq(threadRunDispatches.threadId, threadId),
          eq(threadRunDispatches.state, "uncertain"),
        ),
      )
      .get() === undefined &&
    db
      .select({ id: threadRunStates.threadId })
      .from(threadRunStates)
      .where(
        and(
          eq(threadRunStates.threadId, threadId),
          sql`(${threadRunStates.heldTurnId} IS NOT NULL OR (${threadRunStates.stopRequestedAt} IS NOT NULL AND ${threadRunStates.stopAckedAt} IS NULL))`,
        ),
      )
      .get() === undefined &&
    db
      .select({ id: queuedTaskRuns.queuedMessageId })
      .from(queuedTaskRuns)
      .where(
        and(
          eq(queuedTaskRuns.threadId, threadId),
          admittedQueueId === undefined
            ? undefined
            : sql`${queuedTaskRuns.queuedMessageId} <> ${admittedQueueId}`,
          notInArray(queuedTaskRuns.state, [
            "succeeded",
            "failed",
            "cancelled",
          ]),
        ),
      )
      .get() === undefined
  );
}
function sourceTransport(
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  db: DbQueryConnection,
  decision: Decision,
) {
  if (decision.sourceInputId === null)
    throw new AgentTeamStateError(
      "conflict",
      "Controller dispatch has no persisted source input",
    );
  const input = getAgentTeamManagedInput(db, decision.sourceInputId);
  const execution =
    input === null
      ? undefined
      : db
          .select()
          .from(agentTeamTaskExecutions)
          .where(eq(agentTeamTaskExecutions.id, input.executionId))
          .get();
  const run =
    input === null
      ? undefined
      : db
          .select()
          .from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
          .get();
  const bootstrap =
    input === null
      ? undefined
      : db
          .select()
          .from(agentTeamGraphDecisions)
          .where(
            and(
              eq(agentTeamGraphDecisions.scopeId, context.scope.id),
              eq(agentTeamGraphDecisions.kind, "bootstrap"),
              eq(agentTeamGraphDecisions.targetInputId, input.id),
            ),
          )
          .get();
  if (
    input === null ||
    execution === undefined ||
    run === undefined ||
    bootstrap === undefined ||
    execution.taskId !== context.scope.ownerTaskId ||
    execution.threadId !== context.scope.controlThreadId ||
    execution.taskGeneration !== context.scope.ownerGeneration ||
    execution.requestGeneration !== context.scope.requestGeneration ||
    input.taskGeneration !== context.scope.ownerGeneration ||
    input.requestGeneration !== context.scope.requestGeneration ||
    run.threadId !== execution.threadId ||
    run.requestId === null ||
    run.turnId === null ||
    run.providerId === null ||
    bootstrap.targetKind !== "control" ||
    bootstrap.targetQueuedMessageId !== input.queuedMessageId ||
    bootstrap.sourceHash !== bootstrapSourceHash(context) ||
    bootstrap.payloadHash !==
      hashAgentTeamGraphPayload(context.request.input) ||
    input.yieldRequestedAt === null ||
    input.awaitedTaskIds.length !== 1 ||
    input.awaitedTaskIds[0] !== decision.targetTaskId
  )
    throw new AgentTeamStateError(
      "conflict",
      "Controller stage has no exact admitted wait source",
    );
  return {
    input,
    execution,
    run,
    bootstrap,
    requestId: run.requestId,
    turnId: run.turnId,
    source: {
      providerId: run.providerId,
      providerSessionId: run.providerSessionId,
    },
  };
}
function pendingStartupMatches(
  stored: string | null,
  environmentId: string,
  payloadHash: string,
): boolean {
  if (stored === null) return true;
  try {
    const value: unknown = JSON.parse(stored);
    const object = jsonObjectSchema.safeParse(value);
    if (!object.success) return false;
    const data = object.data;
    const allowed = [
      "kind",
      "environmentIntent",
      "fork",
      "startedOnBehalfOf",
      "titleProvided",
      "providerInput",
    ];
    if (
      Object.keys(data).some((key) => !allowed.includes(key)) ||
      data.kind !== "pending" ||
      data.fork !== null ||
      data.startedOnBehalfOf !== null ||
      typeof data.titleProvided !== "boolean"
    )
      return false;
    const environment = threadProvisionEnvironmentIntentSchema.safeParse(
      data.environmentIntent,
    );
    if (
      !environment.success ||
      environment.data.type !== "reuse" ||
      environment.data.environmentId !== environmentId
    )
      return false;
    if (data.providerInput !== undefined) {
      const input = promptInputSchema.array().safeParse(data.providerInput);
      if (
        !input.success ||
        hashAgentTeamGraphPayload(input.data) !== payloadHash
      )
        return false;
    }
    return true;
  } catch {
    return false;
  }
}
export function requireAgentTeamControllerDecisionForMaterialization(
  db: DbQueryConnection,
  args: { decisionId: string; now: number },
) {
  const decision = getDecision(db, args.decisionId);
  const context = requireScopeWork(db, decision.scopeId, args.now);
  const { scope, request, compiled, definition } = context;
  const task = getAgentTeamTask(db, decision.targetTaskId);
  const role = definition.roles.find(
    (role) => role.id === decision.targetRoleId,
  );
  if (
    task === null ||
    role === undefined ||
    !["reserved", "bound"].includes(decision.state) ||
    decision.requestGeneration !== scope.requestGeneration ||
    decision.ownerGeneration !== scope.ownerGeneration ||
    decision.cancelEpoch !== scope.cancelEpoch ||
    decision.graphHash !== scope.graphHash ||
    decision.targetQueuedMessageId === null ||
    decision.targetTaskGeneration !== task.generation ||
    task.requestId !== request.id ||
    task.roleId !== role.id ||
    task.permissionCeiling !== role.permissionMode ||
    decision.payloadHash !== hashAgentTeamGraphPayload(decision.input) ||
    decision.targetRoleHash !== targetRoleHash(context, role.id) ||
    ["completed", "failed", "cancelled"].includes(task.status)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Controller decision differs from its frozen target or generation",
    );
  if (decision.kind === "bootstrap") {
    if (
      decision.targetKind !== "control" ||
      decision.targetTaskId !== scope.ownerTaskId ||
      decision.targetThreadId !== scope.controlThreadId ||
      decision.targetNodeId !== compiled.controller.nodeId ||
      decision.targetRoleId !== compiled.controller.roleId ||
      decision.sourceInputId !== null ||
      decision.sourceResultId !== null ||
      decision.verifierInputId !== null ||
      decision.edgeId !== null ||
      decision.waitEpoch !== 0 ||
      decision.sourceHash !== bootstrapSourceHash(context) ||
      decision.payloadHash !== hashAgentTeamGraphPayload(request.input)
    )
      throw new AgentTeamStateError(
        "conflict",
        "Controller bootstrap differs from its original execution input",
      );
    if (
      decision.state === "reserved" &&
      (scope.phase !== "parked" ||
        scope.waitEpoch !== 0 ||
        scope.currentControlInputId !== null ||
        !threadQuiescent(db, scope.controlThreadId))
    )
      throw new AgentTeamStateError(
        "stopped",
        "Controller original input is no longer available for initial binding",
      );
  } else if (decision.kind === "controller-dispatch") {
    const source = sourceTransport(context, db, decision);
    if (
      decision.targetKind !== "stage" ||
      task.parentTaskId !== scope.ownerTaskId ||
      task.depth !== 1 ||
      decision.edgeId !== compiled.dispatch.edgeId ||
      decision.targetNodeId !== compiled.dispatch.targetNodeId ||
      decision.targetRoleId !== compiled.dispatch.targetRoleId ||
      decision.waitEpoch !== source.bootstrap.waitEpoch + 1 ||
      decision.waitEpoch !== scope.waitEpoch ||
      scope.currentControlInputId !== source.input.id ||
      decision.sourceHash !==
        dispatchSourceHash(
          context,
          source.input,
          source.requestId,
          source.turnId,
          source.source,
          decision.edgeId,
          task.prompt,
        ) ||
      decision.payloadHash !==
        hashAgentTeamGraphPayload([
          { type: "text", text: task.prompt, mentions: [] },
        ])
    )
      throw new AgentTeamStateError(
        "conflict",
        "Controller stage differs from its dispatch producer and exact wait epoch",
      );
    if (
      !["succeeded", "failed", "cancelled"].includes(source.run.state) ||
      !threadQuiescent(db, scope.controlThreadId)
    )
      throw new AgentTeamStateError(
        "stopped",
        "Controller transport still owns inference capacity",
      );
  } else
    throw new AgentTeamStateError(
      "invalid",
      "This controller decision producer is not enabled in the initial vertical",
    );
  const accountBinding = requireAgentTeamRoleAccountBinding(db, {
    request,
    roleId: role.id,
  });
  if (accountBinding === null)
    throw new AgentTeamStateError(
      "stopped",
      "Controller target requires its accepted explicit account",
    );
  const target = getThread(db, decision.targetThreadId);
  if (target !== null) {
    const parent =
      decision.targetKind === "control"
        ? request.originThreadId
        : scope.controlThreadId;
    const lifetime = parent;
    if (
      target.projectId !== request.projectId ||
      target.environmentId !== scope.originEnvironmentId ||
      target.providerId !== role.providerId ||
      target.executionKind !== "provider" ||
      target.parentThreadId !== parent ||
      target.lifecycleOwnerThreadId !== lifetime ||
      target.sourceThreadId !== null ||
      target.originKind !== null ||
      target.deletedAt !== null ||
      target.archivedAt !== null
    )
      throw new AgentTeamStateError(
        "conflict",
        "Controller target thread differs from its frozen graph lineage",
      );
    const existing = getAgentTeamExecutionByThread(db, target.id);
    if (
      decision.state === "reserved" &&
      (target.status !== "pending" ||
        target.providerSessionId !== null ||
        existing !== null ||
        !pendingStartupMatches(
          target.startupContext,
          scope.originEnvironmentId,
          decision.payloadHash,
        ) ||
        db
          .select({ id: queuedThreadMessages.id })
          .from(queuedThreadMessages)
          .where(eq(queuedThreadMessages.threadId, target.id))
          .get() !== undefined)
    )
      throw new AgentTeamStateError(
        "conflict",
        "Controller decision requires its pristine unstarted target",
      );
  } else if (decision.targetKind === "control")
    throw new AgentTeamStateError(
      "not_found",
      "Controller bootstrap cannot replace its accepted control thread",
    );
  const launch = db
    .select()
    .from(agentTeamChatLaunches)
    .where(eq(agentTeamChatLaunches.requestId, request.id))
    .get();
  const instructions =
    decision.targetKind === "control"
      ? controlInstructions(context)
      : buildAgentTeamControllerStageInstructions({
          definition,
          requestPermissionCeiling: compiled.requestPermissionCeiling,
          stageNodeId: compiled.dispatch.targetNodeId,
          descendantRoleIds: [],
        });
  return {
    decision,
    scope,
    request,
    task,
    role,
    accountBinding,
    definition,
    queuedMessageId: decision.targetQueuedMessageId,
    environmentId: scope.originEnvironmentId,
    hostId: scope.originHostId,
    serviceTier: launch?.entryServiceTier ?? "default",
    clientLanguage: launch?.clientLanguage ?? null,
    instructions,
  };
}
export function holdAgentTeamControllerDecisionCapacityInTransaction(
  tx: DbTransaction,
  args: { decisionId: string; now: number },
) {
  const context = requireAgentTeamControllerDecisionForMaterialization(
    tx,
    args,
  );
  const { scope, decision } = context;
  if (decision.state === "bound") return { decision, created: false };
  if (decision.capacityState === "released")
    throw new AgentTeamStateError(
      "stopped",
      "Controller capacity reservation has already been released",
    );
  if (decision.capacityState === "held") return { decision, created: false };
  if (decision.kind === "controller-dispatch") {
    const source = sourceTransport(
      requireAgentTeamControllerScopeContext(tx, scope.id),
      tx,
      decision,
    );
    if (!threadQuiescent(tx, scope.controlThreadId))
      throw new AgentTeamStateError(
        "stopped",
        "Controller source has not released its native turn",
      );
    tx.update(agentTeamGraphDecisions)
      .set({ capacityState: "released", updatedAt: args.now })
      .where(
        and(
          eq(agentTeamGraphDecisions.id, source.bootstrap.id),
          eq(agentTeamGraphDecisions.capacityState, "held"),
        ),
      )
      .run();
  }
  const held = tx
    .select({ count: count() })
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.capacityState, "held"),
      ),
    )
    .get()!.count;
  if (held >= 1)
    throw new AgentTeamStateError(
      "limit",
      "Sequential controller graph already owns an inference reservation",
    );
  tx.update(agentTeamGraphDecisions)
    .set({ capacityState: "held", updatedAt: args.now })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, decision.id),
        eq(agentTeamGraphDecisions.capacityState, "dormant"),
      ),
    )
    .run();
  return { decision: getDecision(tx, decision.id), created: true };
}

export function assertAgentTeamGraphQueuedInputInTransaction(
  tx: DbTransaction,
  args: { decisionId: string; input: CreateQueuedThreadMessageInput },
): void {
  const context = requireAgentTeamControllerDecisionForMaterialization(tx, {
    decisionId: args.decisionId,
    now: Date.now(),
  });
  const { decision, role } = context;
  const input = args.input;
  const payload = {
    kind: "inline",
    ...(context.clientLanguage === null
      ? {}
      : { clientLanguage: context.clientLanguage }),
  };
  if (
    decision.state !== "reserved" ||
    decision.capacityState !== "held" ||
    input.id !== decision.targetQueuedMessageId ||
    input.threadId !== decision.targetThreadId ||
    input.target !== undefined ||
    input.providerId !== role.providerId ||
    input.providerSessionId !== null ||
    input.providerSwitchPolicy !== "manual" ||
    input.model !== role.model ||
    input.reasoningLevel !== role.reasoningLevel ||
    input.permissionMode !== role.permissionMode ||
    input.serviceTier !== context.serviceTier ||
    input.dependsOnQueuedMessageIds.length !== 0 ||
    input.waitingOn !== null ||
    input.sendAt !== null ||
    input.systemNotice !== null ||
    input.deliveryMode !== "queue" ||
    input.senderThreadId != null ||
    input.origin != null ||
    input.originPluginId != null ||
    input.requestedBy != null ||
    input.coalesce != null ||
    hashAgentTeamGraphPayload(input.content) !== decision.payloadHash ||
    hashAgentTeamGraphPayload(input.payload) !==
      hashAgentTeamGraphPayload(payload)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph queued input differs from its persisted compiler decision",
    );
}
export function bindAgentTeamGraphDecisionInTransaction(
  tx: DbTransaction,
  args: { decisionId: string; now: number },
) {
  const context = requireAgentTeamControllerDecisionForMaterialization(
    tx,
    args,
  );
  const { decision, scope, request, task, role } = context;
  if (decision.targetInputId !== null) {
    const input = getAgentTeamManagedInput(tx, decision.targetInputId);
    const execution =
      input === null
        ? undefined
        : tx
            .select()
            .from(agentTeamTaskExecutions)
            .where(eq(agentTeamTaskExecutions.id, input.executionId))
            .get();
    if (
      decision.state !== "bound" ||
      input === null ||
      execution === undefined ||
      input.queuedMessageId !== decision.targetQueuedMessageId ||
      input.taskGeneration !== decision.targetTaskGeneration ||
      input.requestGeneration !== decision.requestGeneration ||
      execution.taskId !== task.id ||
      execution.taskGeneration !== decision.targetTaskGeneration ||
      execution.requestGeneration !== decision.requestGeneration ||
      execution.threadId !== decision.targetThreadId ||
      execution.queuedMessageId !== decision.targetQueuedMessageId ||
      input.queuedContentHash !== execution.queuedContentHash
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph binding receipt differs from its execution input",
      );
    return {
      execution,
      input,
      queue: getQueuedThreadMessage(tx, input.queuedMessageId),
      decision,
      created: false,
    };
  }
  if (decision.state !== "reserved")
    throw new AgentTeamStateError(
      "conflict",
      "Graph decision cannot create another managed input",
    );
  holdAgentTeamControllerDecisionCapacityInTransaction(tx, args);
  const thread = getThread(tx, decision.targetThreadId);
  if (thread === null)
    throw new AgentTeamStateError(
      "not_found",
      "Graph target thread must be created with its persisted decision identity",
    );
  bindThreadProviderAccountInTransaction(tx, {
    threadId: thread.id,
    snapshot: context.accountBinding,
  });
  requireAgentTeamRoleAccountBinding(tx, {
    request,
    roleId: role.id,
    threadId: thread.id,
  });
  tx.update(threads)
    .set({
      modelOverride: role.model,
      reasoningLevelOverride: role.reasoningLevel,
      updatedAt: args.now,
    })
    .where(eq(threads.id, thread.id))
    .run();
  const payload = {
    providerId: role.providerId,
    model: role.model,
    reasoningLevel: role.reasoningLevel,
    permissionMode: role.permissionMode,
    serviceTier: context.serviceTier,
    providerSwitchPolicy: "manual" as const,
    content: decision.input,
  };
  const queue = createQueuedThreadMessageInTransaction(tx, {
    ...payload,
    id: context.queuedMessageId,
    agentTeamGraphDecisionId: decision.id,
    threadId: thread.id,
    providerSessionId: null,
    dependsOnQueuedMessageIds: [],
    waitingOn: null,
    sendAt: null,
    payload: {
      kind: "inline",
      ...(context.clientLanguage === null
        ? {}
        : { clientLanguage: context.clientLanguage }),
    },
    systemNotice: null,
    deliveryMode: "queue",
  });
  const execution = tx
    .insert(agentTeamTaskExecutions)
    .values({
      id: "team_execution_" + nanoid(),
      taskId: task.id,
      attempt: 1,
      taskGeneration: task.generation,
      requestGeneration: request.generation,
      threadId: thread.id,
      queuedMessageId: queue.id,
      queuedContentHash: hashAgentTeamQueuedExecution(payload),
      createdAt: args.now,
    })
    .returning()
    .get();
  const input = tx
    .insert(agentTeamManagedInputs)
    .values({
      id: "team_input_" + nanoid(),
      executionId: execution.id,
      queuedMessageId: queue.id,
      kind: "initial",
      idempotencyKey: "initial",
      taskGeneration: task.generation,
      requestGeneration: request.generation,
      queuedContentHash: execution.queuedContentHash,
      awaitedTaskIds: [],
      resultIds: [],
      cancellationIds: [],
      yieldRequestedAt: null,
      createdAt: args.now,
    })
    .returning()
    .get();
  const bound = tx
    .update(agentTeamGraphDecisions)
    .set({
      state: "bound",
      targetInputId: input.id,
      capacityState: "held",
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, decision.id),
        eq(agentTeamGraphDecisions.state, "reserved"),
        isNull(agentTeamGraphDecisions.targetInputId),
      ),
    )
    .run().changes;
  if (bound !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Graph decision was bound concurrently",
    );
  if (decision.targetKind === "control") {
    const compiled = requireAgentTeamControllerScopeContext(
      tx,
      scope.id,
    ).compiled;
    if (
      scope.controlTurnCount >=
      context.definition.execution.graph.limits.maxControlTurns
    )
      throw new AgentTeamStateError(
        "limit",
        "Controller inference input budget is exhausted",
      );
    tx.update(agentTeamGraphScopes)
      .set({
        currentControlInputId: input.id,
        controlTurnCount: scope.controlTurnCount + 1,
        phase: "active",
        updatedAt: args.now,
      })
      .where(
        and(
          eq(agentTeamGraphScopes.id, scope.id),
          eq(agentTeamGraphScopes.waitEpoch, decision.waitEpoch),
          eq(agentTeamGraphScopes.compilerVersion, compiled.version),
        ),
      )
      .run();
  }
  tx.update(agentTeamTasks)
    .set({ status: "queued", updatedAt: args.now })
    .where(eq(agentTeamTasks.id, task.id))
    .run();
  return {
    execution,
    input,
    queue,
    decision: getDecision(tx, decision.id),
    created: true,
  };
}

export function requireAgentTeamControllerStageTaskContext(
  db: DbQueryConnection,
  taskId: string,
  now: number,
) {
  const task = getAgentTeamTask(db, taskId);
  const request =
    task === null ? null : getAgentTeamRequest(db, task.requestId);
  if (task === null || request === null)
    throw new AgentTeamStateError("not_found", "Graph task is unavailable");
  if (!isAgentTeamControllerGraphDefinition(request.snapshot))
    throw new AgentTeamStateError(
      "invalid",
      "Task has no controller stage authority",
    );
  const scope = db
    .select()
    .from(agentTeamGraphScopes)
    .where(
      and(
        eq(agentTeamGraphScopes.requestId, request.id),
        eq(agentTeamGraphScopes.requestGeneration, request.generation),
        isNull(agentTeamGraphScopes.parentScopeId),
      ),
    )
    .get();
  if (scope === undefined)
    throw new AgentTeamStateError("stopped", "Graph task scope is unavailable");
  const context = requireScopeWork(db, scope.id, now);
  const descendants: string[] = [];
  let stage = task;
  for (let depth = 0; stage.parentTaskId !== scope.ownerTaskId; depth++) {
    if (
      depth >= request.snapshot.limits.maxDepth ||
      stage.parentTaskId === null ||
      stage.id === scope.ownerTaskId
    )
      throw new AgentTeamStateError(
        "invalid",
        "Graph delegation requires a compiled worker stage ancestor",
      );
    descendants.unshift(stage.roleId);
    const parent = getAgentTeamTask(db, stage.parentTaskId);
    if (
      parent === null ||
      parent.requestId !== request.id ||
      ["completed", "failed", "cancelled"].includes(parent.status)
    )
      throw new AgentTeamStateError(
        "stopped",
        "Graph delegation parent is unavailable",
      );
    stage = parent;
  }
  const decision = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.targetTaskId, stage.id),
        eq(agentTeamGraphDecisions.targetKind, "stage"),
      ),
    )
    .get();
  if (
    decision === undefined ||
    decision.targetNodeId === null ||
    decision.targetInputId === null ||
    decision.state !== "bound"
  )
    throw new AgentTeamStateError(
      "invalid",
      "Graph worker has no bound compiler stage",
    );
  requireAgentTeamControllerDecisionForMaterialization(db, {
    decisionId: decision.id,
    now,
  });
  if (
    task.generation < 0 ||
    ["completed", "failed", "cancelled"].includes(task.status)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph worker task is no longer live",
    );
  const role = request.snapshot.roles.find(
    (candidate) => candidate.id === task.roleId,
  );
  if (
    role === undefined ||
    role.permissionMode !== task.permissionCeiling ||
    task.depth !== descendants.length + 1
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph worker differs from its accepted role path",
    );
  requireAgentTeamRoleAccountBinding(db, { request, roleId: task.roleId });
  const instructions = buildAgentTeamControllerStageInstructions({
    definition: context.definition,
    requestPermissionCeiling: context.compiled.requestPermissionCeiling,
    stageNodeId: decision.targetNodeId,
    descendantRoleIds: descendants,
  });
  return {
    ...context,
    task,
    stage,
    decision,
    descendantRoleIds: descendants,
    instructions,
  };
}
function requireFrozenYieldMembership(
  db: DbQueryConnection,
  source: typeof agentTeamManagedInputs.$inferSelect,
  continuation: typeof agentTeamManagedInputs.$inferSelect,
  execution: typeof agentTeamTaskExecutions.$inferSelect,
): Array<typeof agentTeamTaskResults.$inferSelect> {
  if (
    source.awaitedTaskIds.length === 0 ||
    source.awaitedTaskIds.length > 1000 ||
    new Set(source.awaitedTaskIds).size !== source.awaitedTaskIds.length ||
    new Set(continuation.resultIds).size !== continuation.resultIds.length ||
    new Set(continuation.cancellationIds).size !==
      continuation.cancellationIds.length
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph continuation membership is not a bounded unique child set",
    );
  const parentTask = getAgentTeamTask(db, execution.taskId);
  if (parentTask === null)
    throw new AgentTeamStateError(
      "conflict",
      "Graph continuation parent task is unavailable",
    );
  const children = db
    .select()
    .from(agentTeamTasks)
    .where(
      and(
        inArray(agentTeamTasks.id, source.awaitedTaskIds),
        eq(agentTeamTasks.parentTaskId, execution.taskId),
        eq(agentTeamTasks.requestId, parentTask.requestId),
      ),
    )
    .all();
  if (children.length !== source.awaitedTaskIds.length)
    throw new AgentTeamStateError(
      "conflict",
      "Graph continuation source has foreign child membership",
    );
  const childById = new Map(children.map((child) => [child.id, child]));
  const results =
    continuation.resultIds.length === 0
      ? []
      : db
          .select()
          .from(agentTeamTaskResults)
          .where(inArray(agentTeamTaskResults.id, continuation.resultIds))
          .all();
  const cancellations = listReadyCancellationsForTasks(
    db,
    source.awaitedTaskIds,
    source.requestGeneration,
  ).filter((cancellation) =>
    continuation.cancellationIds.includes(cancellation.id),
  );
  if (
    results.length !== continuation.resultIds.length ||
    cancellations.length !== continuation.cancellationIds.length
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph continuation membership has no persisted result or settled cancellation proof",
    );
  const represented = new Set(
    cancellations.map((cancellation) => cancellation.taskId),
  );
  for (const result of results) {
    const child = childById.get(result.taskId);
    if (
      child === undefined ||
      result.requestGeneration !== source.requestGeneration
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph continuation has foreign raw result membership",
      );
    if (result.taskGeneration !== child.generation) {
      const fence = db
        .select({ id: agentTeamTaskCancellations.id })
        .from(agentTeamTaskCancellations)
        .where(
          and(
            eq(agentTeamTaskCancellations.taskId, child.id),
            eq(
              agentTeamTaskCancellations.taskGeneration,
              result.taskGeneration,
            ),
            eq(
              agentTeamTaskCancellations.cancelledGeneration,
              child.generation,
            ),
            eq(
              agentTeamTaskCancellations.requestGeneration,
              source.requestGeneration,
            ),
          ),
        )
        .get();
      if (fence === undefined)
        throw new AgentTeamStateError(
          "conflict",
          "Graph continuation raw history has no exact generation fence",
        );
    }
    represented.add(child.id);
  }
  if (children.some((child) => !represented.has(child.id)))
    throw new AgentTeamStateError(
      "conflict",
      "Graph continuation omits an awaited child outcome",
    );
  return results;
}
export function requireAgentTeamControllerManagedInputChain(
  db: DbQueryConnection,
  inputId: string,
) {
  const input = getAgentTeamManagedInput(db, inputId);
  const execution =
    input === null
      ? undefined
      : db
          .select()
          .from(agentTeamTaskExecutions)
          .where(eq(agentTeamTaskExecutions.id, input.executionId))
          .get();
  if (input === null || execution === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Graph managed input is unavailable",
    );
  let current = input;
  const seen = new Set<string>();
  for (let depth = 0; depth < 1000; depth++) {
    if (
      seen.has(current.id) ||
      current.executionId !== execution.id ||
      current.taskGeneration !== execution.taskGeneration ||
      current.requestGeneration !== execution.requestGeneration
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph continuation chain differs from its execution",
      );
    seen.add(current.id);
    if (current.kind === "initial") {
      if (
        current.idempotencyKey !== "initial" ||
        current.queuedMessageId !== execution.queuedMessageId ||
        current.queuedContentHash !== execution.queuedContentHash ||
        current.resultIds.length !== 0 ||
        current.cancellationIds.length !== 0
      )
        throw new AgentTeamStateError(
          "conflict",
          "Graph initial binding receipt changed",
        );
      return { input, execution, initial: current };
    }
    if (!current.idempotencyKey.startsWith("yield:"))
      throw new AgentTeamStateError(
        "invalid",
        "Graph continuation lacks an immutable yield link",
      );
    const source = getAgentTeamManagedInput(
      db,
      current.idempotencyKey.slice(6),
    );
    if (
      source === null ||
      source.executionId !== execution.id ||
      source.yieldRequestedAt === null
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph continuation source is unavailable",
      );
    const parentTask = getAgentTeamTask(db, execution.taskId);
    const request =
      parentTask === null
        ? null
        : getAgentTeamRequest(db, parentTask.requestId);
    const role = request?.snapshot.roles.find(
      (candidate) => candidate.id === parentTask?.roleId,
    );
    const sourceRun = db
      .select()
      .from(queuedTaskRuns)
      .where(eq(queuedTaskRuns.queuedMessageId, source.queuedMessageId))
      .get();
    if (
      sourceRun === undefined ||
      sourceRun.threadId !== execution.threadId ||
      sourceRun.state !== "succeeded" ||
      sourceRun.requestId === null ||
      sourceRun.turnId === null ||
      sourceRun.providerId === null ||
      role === undefined ||
      sourceRun.providerId !== role.providerId
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph continuation yield has no exact parent native terminal proof",
      );
    const frozenResults = requireFrozenYieldMembership(
      db,
      source,
      current,
      execution,
    );
    for (const member of frozenResults) {
      const result = db
        .select()
        .from(agentTeamTaskResults)
        .where(eq(agentTeamTaskResults.id, member.id))
        .get();
      const resultInput =
        result === undefined
          ? null
          : getAgentTeamManagedInput(db, result.inputId);
      const resultExecution =
        resultInput === null
          ? undefined
          : db
              .select()
              .from(agentTeamTaskExecutions)
              .where(eq(agentTeamTaskExecutions.id, resultInput.executionId))
              .get();
      const resultRun =
        resultInput === null
          ? undefined
          : db
              .select()
              .from(queuedTaskRuns)
              .where(
                eq(queuedTaskRuns.queuedMessageId, resultInput.queuedMessageId),
              )
              .get();
      if (
        result === undefined ||
        resultInput === null ||
        resultExecution === undefined ||
        resultRun === undefined ||
        resultExecution.taskId !== result.taskId ||
        resultExecution.taskGeneration !== resultInput.taskGeneration ||
        resultExecution.requestGeneration !== resultInput.requestGeneration ||
        resultRun.threadId !== resultExecution.threadId ||
        result.taskGeneration !== resultInput.taskGeneration ||
        result.requestGeneration !== resultInput.requestGeneration ||
        result.actualRequestId !== resultRun.requestId ||
        result.turnId !== resultRun.turnId ||
        result.providerId !== resultRun.providerId ||
        result.providerSessionId !== resultRun.providerSessionId ||
        result.terminalState !== resultRun.state
      )
        throw new AgentTeamStateError(
          "conflict",
          "Graph continuation raw member has no exact native terminal proof",
        );
    }

    current = source;
  }
  throw new AgentTeamStateError(
    "limit",
    "Graph continuation chain exceeds its bounded validation budget",
  );
}
function requireGraphInputLeaf(
  db: DbQueryConnection,
  inputId: string,
  executionId: string,
): void {
  if (
    db
      .select({ id: agentTeamManagedInputs.id })
      .from(agentTeamManagedInputs)
      .where(
        and(
          eq(agentTeamManagedInputs.executionId, executionId),
          eq(agentTeamManagedInputs.idempotencyKey, "yield:" + inputId),
        ),
      )
      .get() !== undefined
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph input has already yielded to its canonical continuation",
    );
}
export function assertAgentTeamControllerYieldChildrenQuiescent(
  db: DbQueryConnection,
  inputId: string,
  admittedQueueId?: string,
): void {
  const input = getAgentTeamManagedInput(db, inputId);
  if (input === null)
    throw new AgentTeamStateError("not_found", "Graph yield is unavailable");
  const execution = db
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, input.executionId))
    .get();
  if (
    execution === undefined ||
    !threadQuiescent(db, execution.threadId, admittedQueueId)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph yield parent transport is not quiescent",
    );
  const outcomes = getAgentTeamReadyYieldOutcomes(db, input);
  if (outcomes === null)
    throw new AgentTeamStateError(
      "stopped",
      "Graph yield outcomes are not ready",
    );
  for (const taskId of input.awaitedTaskIds) {
    const child = db
      .select()
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.taskId, taskId))
      .get();
    if (child !== undefined && !threadQuiescent(db, child.threadId))
      throw new AgentTeamStateError(
        "stopped",
        "Graph child transport is not quiescent",
      );
  }
}
export function getAgentTeamGraphInputDisposition(
  db: DbQueryConnection,
  inputId: string,
) {
  const input = getAgentTeamManagedInput(db, inputId);
  if (input === null)
    throw new AgentTeamStateError("not_found", "Graph input is unavailable");
  const execution = db
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, input.executionId))
    .get();
  const task =
    execution === undefined ? null : getAgentTeamTask(db, execution.taskId);
  const request =
    task === null ? null : getAgentTeamRequest(db, task.requestId);
  if (execution === undefined || task === null || request === null)
    throw new AgentTeamStateError(
      "conflict",
      "Graph input ownership is unavailable",
    );
  if (!isAgentTeamGraphDefinition(request.snapshot)) return null;
  const scope = db
    .select()
    .from(agentTeamGraphScopes)
    .where(
      and(
        eq(agentTeamGraphScopes.requestId, request.id),
        eq(agentTeamGraphScopes.requestGeneration, execution.requestGeneration),
        isNull(agentTeamGraphScopes.parentScopeId),
      ),
    )
    .get();
  if (scope === undefined || scope.graphVersion !== 2)
    throw new AgentTeamStateError(
      "invalid",
      "Graph input has no compiled controller owner",
    );
  requireAgentTeamControllerScopeContext(db, scope.id);
  const decision = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.targetInputId, input.id),
      ),
    )
    .get();
  if (decision !== undefined) {
    if (
      decision.targetTaskId !== task.id ||
      decision.targetThreadId !== execution.threadId ||
      decision.targetTaskGeneration !== input.taskGeneration ||
      decision.requestGeneration !== input.requestGeneration ||
      input.queuedMessageId !== decision.targetQueuedMessageId
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph input differs from its bound decision",
      );
    const kind =
      decision.targetKind === "stage"
        ? ("stage" as const)
        : decision.kind === "bootstrap"
          ? input.yieldRequestedAt === null
            ? ("controller-bootstrap" as const)
            : ("controller-wait" as const)
          : decision.kind === "review"
            ? ("controller-review" as const)
            : decision.kind === "finalize"
              ? ("controller-finalize" as const)
              : null;
    if (kind === null)
      throw new AgentTeamStateError(
        "invalid",
        "Graph control input has no supported disposition",
      );
    return { kind, scopeId: scope.id, decisionId: decision.id };
  }
  if (task.id === scope.ownerTaskId)
    throw new AgentTeamStateError(
      "invalid",
      "Controller input requires its persisted compiler producer",
    );
  let ancestor: Task = task;
  for (let depth = 0; depth < request.snapshot.limits.maxDepth; depth++) {
    const stage = db
      .select()
      .from(agentTeamGraphDecisions)
      .where(
        and(
          eq(agentTeamGraphDecisions.scopeId, scope.id),
          eq(agentTeamGraphDecisions.targetTaskId, ancestor.id),
          eq(agentTeamGraphDecisions.targetKind, "stage"),
        ),
      )
      .get();
    if (stage !== undefined) {
      const chain = requireAgentTeamControllerManagedInputChain(db, input.id);
      if (
        ancestor.id === task.id &&
        (chain.initial.id !== stage.targetInputId ||
          chain.execution.threadId !== stage.targetThreadId)
      )
        throw new AgentTeamStateError(
          "conflict",
          "Stage continuation differs from its initial decision binding",
        );
      return {
        kind:
          ancestor.id === task.id
            ? ("stage" as const)
            : ("manual-descendant" as const),
        scopeId: scope.id,
        decisionId: stage.id,
      };
    }
    if (
      ancestor.parentTaskId === null ||
      ancestor.parentTaskId === scope.ownerTaskId
    )
      break;
    const parent = getAgentTeamTask(db, ancestor.parentTaskId);
    if (parent === null || parent.requestId !== request.id) break;
    ancestor = parent;
  }
  throw new AgentTeamStateError(
    "invalid",
    "Graph input has no persisted stage ancestry",
  );
}
export function assertAgentTeamControllerManagedInputInTransaction(
  tx: DbTransaction,
  inputId: string,
): void {
  const disposition = getAgentTeamGraphInputDisposition(tx, inputId);
  if (disposition === null) return;
  if (
    disposition.kind === "stage" ||
    disposition.kind === "manual-descendant"
  ) {
    const chain = requireAgentTeamControllerManagedInputChain(tx, inputId);
    const context = requireAgentTeamControllerStageTaskContext(
      tx,
      chain.execution.taskId,
      Date.now(),
    );
    requireGraphInputLeaf(tx, inputId, chain.execution.id);
    if (chain.execution.stopRequestedAt !== null)
      throw new AgentTeamStateError(
        "stopped",
        "Graph worker execution has a Stop intent",
      );
    requireAgentTeamRoleAccountBinding(tx, {
      request: context.request,
      roleId: context.task.roleId,
      threadId: chain.execution.threadId,
    });
    if (
      disposition.kind === "stage" &&
      context.decision.capacityState !== "held"
    ) {
      if (
        chain.input.kind !== "child-results" ||
        context.decision.capacityState !== "released"
      )
        throw new AgentTeamStateError(
          "stopped",
          "Graph stage has no current inference admission",
        );
      const sourceId = chain.input.idempotencyKey.slice(6);
      assertAgentTeamControllerYieldChildrenQuiescent(
        tx,
        sourceId,
        chain.input.queuedMessageId,
      );
      if (
        tx
          .select({ id: agentTeamGraphDecisions.id })
          .from(agentTeamGraphDecisions)
          .where(
            and(
              eq(agentTeamGraphDecisions.scopeId, context.scope.id),
              eq(agentTeamGraphDecisions.capacityState, "held"),
            ),
          )
          .get() !== undefined
      )
        throw new AgentTeamStateError(
          "limit",
          "Sequential graph already owns an inference reservation",
        );
      tx.update(agentTeamGraphDecisions)
        .set({ capacityState: "held", updatedAt: Date.now() })
        .where(
          and(
            eq(agentTeamGraphDecisions.id, context.decision.id),
            eq(agentTeamGraphDecisions.capacityState, "released"),
          ),
        )
        .run();
    }
    return;
  }
  const context = requireAgentTeamControllerDecisionForMaterialization(tx, {
    decisionId: disposition.decisionId,
    now: Date.now(),
  });
  const input = getAgentTeamManagedInput(tx, inputId)!;
  if (
    context.decision.state !== "bound" ||
    context.decision.targetInputId !== input.id ||
    context.decision.capacityState !== "held" ||
    (context.decision.targetKind === "control" &&
      (context.scope.currentControlInputId !== input.id ||
        context.scope.waitEpoch !== context.decision.waitEpoch ||
        context.scope.phase !== "active"))
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph native admission no longer owns its current compiler input",
    );
}
export function settleAgentTeamControllerStageTransportInTransaction(
  tx: DbTransaction,
  args: { inputId: string; now: number },
): boolean {
  requireNow(args.now);
  const selectedInput = getAgentTeamManagedInput(tx, args.inputId);
  const selectedExecution =
    selectedInput === null
      ? undefined
      : tx
          .select()
          .from(agentTeamTaskExecutions)
          .where(eq(agentTeamTaskExecutions.id, selectedInput.executionId))
          .get();
  if (selectedInput === null || selectedExecution === undefined) return false;
  const decision = tx
    .select({ decision: agentTeamGraphDecisions })
    .from(agentTeamGraphDecisions)
    .innerJoin(
      agentTeamGraphScopes,
      eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId),
    )
    .where(
      and(
        eq(agentTeamGraphScopes.graphVersion, 2),
        eq(agentTeamGraphDecisions.targetKind, "stage"),
        eq(agentTeamGraphDecisions.targetTaskId, selectedExecution.taskId),
        eq(agentTeamGraphDecisions.targetThreadId, selectedExecution.threadId),
      ),
    )
    .get()?.decision;
  if (
    decision === undefined ||
    decision.capacityState !== "held" ||
    !["bound", "cancel_pending"].includes(decision.state)
  )
    return false;
  const { scope } = requireAgentTeamControllerScopeContext(
    tx,
    decision.scopeId,
  );
  const input = getAgentTeamManagedInput(tx, args.inputId);
  const execution =
    input === null
      ? undefined
      : tx
          .select()
          .from(agentTeamTaskExecutions)
          .where(eq(agentTeamTaskExecutions.id, input.executionId))
          .get();
  const run =
    input === null
      ? undefined
      : tx
          .select()
          .from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
          .get();
  if (
    input === null ||
    execution === undefined ||
    run === undefined ||
    execution.taskId !== decision.targetTaskId ||
    execution.threadId !== decision.targetThreadId ||
    execution.taskGeneration !== decision.targetTaskGeneration ||
    execution.requestGeneration !== decision.requestGeneration ||
    input.taskGeneration !== decision.targetTaskGeneration ||
    input.requestGeneration !== decision.requestGeneration ||
    run.threadId !== execution.threadId ||
    run.requestId === null ||
    run.providerId === null ||
    !["succeeded", "failed", "cancelled"].includes(run.state) ||
    !threadQuiescent(tx, execution.threadId)
  )
    return false;
  const chain = requireAgentTeamControllerManagedInputChain(tx, input.id);
  if (
    chain.initial.id !== decision.targetInputId ||
    chain.initial.queuedMessageId !== decision.targetQueuedMessageId
  )
    return false;
  requireGraphInputLeaf(tx, input.id, execution.id);
  if (
    scope.phase === "cancel_pending" ||
    decision.state === "cancel_pending" ||
    execution.stopRequestedAt !== null ||
    run.state === "cancelled"
  ) {
    if (
      execution.stopRequestedAt === null ||
      execution.stopSettledAt === null ||
      execution.stopSettledAt < execution.stopRequestedAt ||
      execution.stopOutcome === null ||
      execution.stopProviderId !== run.providerId ||
      execution.stopProviderSessionId !== run.providerSessionId
    )
      return false;
  } else if (input.yieldRequestedAt !== null && run.state === "succeeded") {
    if (
      input.awaitedTaskIds.length === 0 ||
      input.awaitedTaskIds.length > 1000 ||
      new Set(input.awaitedTaskIds).size !== input.awaitedTaskIds.length
    )
      return false;
    const children = tx
      .select({ id: agentTeamTasks.id })
      .from(agentTeamTasks)
      .where(
        and(
          inArray(agentTeamTasks.id, input.awaitedTaskIds),
          eq(agentTeamTasks.parentTaskId, execution.taskId),
          eq(agentTeamTasks.requestId, scope.requestId),
        ),
      )
      .all();
    if (children.length !== input.awaitedTaskIds.length) return false;
  } else {
    const result = tx
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.inputId, input.id))
      .get();
    if (
      result === undefined ||
      result.taskId !== execution.taskId ||
      result.taskGeneration !== input.taskGeneration ||
      result.requestGeneration !== input.requestGeneration ||
      result.actualRequestId !== run.requestId ||
      result.turnId !== run.turnId ||
      result.providerId !== run.providerId ||
      result.providerSessionId !== run.providerSessionId ||
      result.terminalState !== run.state
    )
      return false;
  }
  return (
    tx
      .update(agentTeamGraphDecisions)
      .set({ capacityState: "released", updatedAt: args.now })
      .where(
        and(
          eq(agentTeamGraphDecisions.id, decision.id),
          eq(agentTeamGraphDecisions.capacityState, "held"),
        ),
      )
      .run().changes === 1
  );
}
export function reconcileAgentTeamControllerInputInTransaction(
  tx: DbTransaction,
  args: { inputId: string; now: number },
): { handled: boolean; decisionIds: string[]; wakeThreadIds: string[] } {
  requireNow(args.now);
  const disposition = getAgentTeamGraphInputDisposition(tx, args.inputId);
  if (disposition?.kind === "stage") {
    settleAgentTeamControllerStageTransportInTransaction(tx, args);
    const stageInput = getAgentTeamManagedInput(tx, args.inputId)!;
    if (stageInput.yieldRequestedAt !== null) {
      let wakeThreadIds: string[] = [];
      if (getAgentTeamReadyYieldOutcomes(tx, stageInput) !== null) {
        try {
          const continuation = enqueueAgentTeamContinuationInTransaction(tx, {
            yieldInputId: stageInput.id,
          });
          if (continuation !== null)
            wakeThreadIds = [continuation.execution.threadId];
        } catch (error) {
          if (
            !(error instanceof AgentTeamStateError) ||
            !["stopped", "not_found"].includes(error.code)
          )
            throw error;
        }
      }
      return { handled: true, decisionIds: [], wakeThreadIds };
    }
  }
  if (
    disposition === null ||
    disposition.kind === "stage" ||
    disposition.kind === "manual-descendant"
  )
    return { handled: false, decisionIds: [], wakeThreadIds: [] };
  const context = requireAgentTeamControllerScopeContext(
    tx,
    disposition.scopeId,
  );
  const { scope, request, task } = context;
  const input = getAgentTeamManagedInput(tx, args.inputId)!;
  const run = tx
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
    .get();
  if (
    scope.phase === "closed" ||
    scope.phase === "cancel_pending" ||
    request.generation !== scope.requestGeneration ||
    task.generation !== scope.ownerGeneration
  )
    return { handled: true, decisionIds: [], wakeThreadIds: [] };
  if (
    run === undefined ||
    !["succeeded", "failed", "cancelled"].includes(run.state) ||
    !threadQuiescent(tx, scope.controlThreadId)
  )
    return { handled: true, decisionIds: [], wakeThreadIds: [] };
  tx.update(agentTeamGraphDecisions)
    .set({ capacityState: "released", updatedAt: args.now })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, disposition.decisionId),
        eq(agentTeamGraphDecisions.capacityState, "held"),
      ),
    )
    .run();
  if (input.yieldRequestedAt === null) {
    tx.update(agentTeamGraphScopes)
      .set({ phase: "blocked", updatedAt: args.now })
      .where(eq(agentTeamGraphScopes.id, scope.id))
      .run();
    return { handled: true, decisionIds: [], wakeThreadIds: [] };
  }
  const decision = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.sourceInputId, input.id),
        eq(agentTeamGraphDecisions.kind, "controller-dispatch"),
      ),
    )
    .get();
  if (decision === undefined)
    throw new AgentTeamStateError(
      "conflict",
      "Controller wait has no atomic dispatch receipt",
    );
  if (decision.state === "reserved")
    return { handled: true, decisionIds: [decision.id], wakeThreadIds: [] };
  const queued =
    decision.targetQueuedMessageId === null
      ? null
      : getQueuedThreadMessage(tx, decision.targetQueuedMessageId);
  return {
    handled: true,
    decisionIds: [],
    wakeThreadIds: queued === null ? [] : [decision.targetThreadId],
  };
}
function limit(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 128)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid controller recovery page limit",
    );
}
type ReadyDecisionPosition = { at: number; id: string };
const readyDecisionScans = new WeakMap<
  DbQueryConnection,
  { after: ReadyDecisionPosition | null; through: ReadyDecisionPosition }
>();
export function listAgentTeamGraphDecisionsReady(
  db: DbQueryConnection,
  args: { limit: number; excludeDecisionIds?: readonly string[] },
): Decision[] {
  limit(args.limit);
  const now = Date.now();
  const connection = rootConnectionOf(db) ?? db;
  let range = readyDecisionScans.get(connection);
  const load = (
    after: ReadyDecisionPosition | null,
    through: ReadyDecisionPosition | null,
    last: boolean,
  ) =>
    db
      .select({ decision: agentTeamGraphDecisions })
      .from(agentTeamGraphDecisions)
      .innerJoin(
        agentTeamGraphScopes,
        eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId),
      )
      .innerJoin(
        agentTeamRequests,
        eq(agentTeamRequests.id, agentTeamGraphScopes.requestId),
      )
      .where(
        and(
          eq(agentTeamGraphScopes.graphVersion, 2),
          eq(agentTeamGraphDecisions.state, "reserved"),
          inArray(agentTeamGraphDecisions.kind, [
            "bootstrap",
            "controller-dispatch",
          ]),
          notInArray(agentTeamGraphScopes.phase, [
            "closed",
            "cancel_pending",
            "finalizing",
          ]),
          eq(
            agentTeamGraphScopes.requestGeneration,
            agentTeamRequests.generation,
          ),
          eq(
            agentTeamGraphDecisions.requestGeneration,
            agentTeamGraphScopes.requestGeneration,
          ),
          eq(
            agentTeamGraphDecisions.ownerGeneration,
            agentTeamGraphScopes.ownerGeneration,
          ),
          eq(
            agentTeamGraphDecisions.cancelEpoch,
            agentTeamGraphScopes.cancelEpoch,
          ),
          sql`${agentTeamGraphScopes.deadlineAt}>${now}`,
          after === null
            ? undefined
            : sql`(${agentTeamGraphDecisions.createdAt} > ${after.at} OR (${agentTeamGraphDecisions.createdAt} = ${after.at} AND ${agentTeamGraphDecisions.id} > ${after.id}))`,
          through === null
            ? undefined
            : sql`(${agentTeamGraphDecisions.createdAt} < ${through.at} OR (${agentTeamGraphDecisions.createdAt} = ${through.at} AND ${agentTeamGraphDecisions.id} <= ${through.id}))`,
          args.excludeDecisionIds?.length
            ? notInArray(agentTeamGraphDecisions.id, [
                ...args.excludeDecisionIds,
              ])
            : undefined,
        ),
      )
      .orderBy(
        last
          ? desc(agentTeamGraphDecisions.createdAt)
          : agentTeamGraphDecisions.createdAt,
        last ? desc(agentTeamGraphDecisions.id) : agentTeamGraphDecisions.id,
      )
      .limit(last ? 1 : args.limit)
      .all();
  const begin = () => {
    const last = load(null, null, true)[0]?.decision;
    return last === undefined
      ? undefined
      : { after: null, through: { at: last.createdAt, id: last.id } };
  };
  range ??= begin();
  if (range === undefined) {
    readyDecisionScans.delete(connection);
    return [];
  }
  let rows = load(range.after, range.through, false);
  if (rows.length === 0 && range.after !== null) {
    range = begin();
    if (range === undefined) {
      readyDecisionScans.delete(connection);
      return [];
    }
    rows = load(null, range.through, false);
  }
  const last = rows.at(-1)?.decision;
  if (
    last === undefined ||
    rows.length < args.limit ||
    (last.createdAt === range.through.at && last.id === range.through.id)
  )
    readyDecisionScans.delete(connection);
  else
    readyDecisionScans.set(connection, {
      after: { at: last.createdAt, id: last.id },
      through: range.through,
    });
  return rows.flatMap(({ decision }) => {
    try {
      requireAgentTeamControllerDecisionForMaterialization(db, {
        decisionId: decision.id,
        now,
      });
      return [decision];
    } catch (error) {
      if (error instanceof AgentTeamStateError) return [];
      throw error;
    }
  });
}
export function listAgentTeamGraphScopesNeedingSettlement(
  db: DbQueryConnection,
  args: { limit: number; excludeScopeIds?: readonly string[] },
): Scope[] {
  limit(args.limit);
  return db
    .select()
    .from(agentTeamGraphScopes)
    .where(
      and(
        eq(agentTeamGraphScopes.graphVersion, 2),
        eq(agentTeamGraphScopes.phase, "cancel_pending"),
        args.excludeScopeIds?.length
          ? notInArray(agentTeamGraphScopes.id, [...args.excludeScopeIds])
          : undefined,
      ),
    )
    .orderBy(agentTeamGraphScopes.updatedAt, agentTeamGraphScopes.id)
    .limit(args.limit)
    .all();
}

export function fenceAgentTeamControllerScopeCancelledInTransaction(
  tx: DbTransaction,
  args: { scopeId: string; now: number },
): Scope {
  requireNow(args.now);
  const { scope, request, task } = requireAgentTeamControllerScopeContext(
    tx,
    args.scopeId,
  );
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
      "Controller cancellation requires the actual core request/task fence",
    );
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
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        isNull(agentTeamGraphDecisions.targetInputId),
      ),
    )
    .run();
  tx.update(agentTeamGraphDecisions)
    .set({
      state: "cancel_pending",
      capacityState: sql`CASE WHEN EXISTS (SELECT 1 FROM agent_team_managed_inputs input JOIN queued_task_runs run ON run.queued_message_id = input.queued_message_id JOIN agent_team_task_executions execution ON execution.id = input.execution_id WHERE input.id = ${agentTeamGraphDecisions.targetInputId} AND run.request_id IS NOT NULL AND execution.stop_requested_at IS NOT NULL AND execution.stop_settled_at IS NULL) THEN 'held' ELSE ${agentTeamGraphDecisions.capacityState} END`,
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        sql`${agentTeamGraphDecisions.targetInputId} IS NOT NULL`,
        sql`${agentTeamGraphDecisions.state} <> 'cancelled'`,
      ),
    )
    .run();
  return tx
    .select()
    .from(agentTeamGraphScopes)
    .where(eq(agentTeamGraphScopes.id, scope.id))
    .get()!;
}
export function listAgentTeamControllerCapacityReservations(
  db: DbQueryConnection,
): { id: string; hostId: string }[] {
  return db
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
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamGraphDecisions.targetTaskId),
    )
    .leftJoin(
      agentTeamManagedInputs,
      eq(agentTeamManagedInputs.id, agentTeamGraphDecisions.targetInputId),
    )
    .leftJoin(
      agentTeamTaskExecutions,
      eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId),
    )
    .where(
      and(
        eq(agentTeamGraphScopes.graphVersion, 2),
        isNull(agentTeamGraphScopes.closedAt),
        eq(agentTeamGraphDecisions.capacityState, "held"),
        eq(agentTeamTasks.requestId, agentTeamRequests.id),
        eq(
          agentTeamGraphDecisions.requestGeneration,
          agentTeamGraphScopes.requestGeneration,
        ),
        eq(
          agentTeamGraphDecisions.ownerGeneration,
          agentTeamGraphScopes.ownerGeneration,
        ),
        eq(agentTeamGraphDecisions.graphHash, agentTeamGraphScopes.graphHash),
        sql`(
      (${agentTeamGraphDecisions.state} = 'reserved' AND ${agentTeamGraphDecisions.targetInputId} IS NULL AND ${agentTeamGraphScopes.phase} NOT IN ('cancel_pending','closed','finalizing') AND ${agentTeamGraphDecisions.cancelEpoch} = ${agentTeamGraphScopes.cancelEpoch} AND ${agentTeamGraphDecisions.waitEpoch} = ${agentTeamGraphScopes.waitEpoch} AND ${agentTeamGraphScopes.requestGeneration} = ${agentTeamRequests.generation} AND ${agentTeamGraphDecisions.targetTaskGeneration} = ${agentTeamTasks.generation})
      OR (${agentTeamGraphDecisions.state} IN ('bound','cancel_pending') AND ${agentTeamManagedInputs.queuedMessageId} = ${agentTeamGraphDecisions.targetQueuedMessageId} AND ${agentTeamTaskExecutions.taskId} = ${agentTeamGraphDecisions.targetTaskId} AND ${agentTeamTaskExecutions.threadId} = ${agentTeamGraphDecisions.targetThreadId} AND ${agentTeamTaskExecutions.taskGeneration} = ${agentTeamGraphDecisions.targetTaskGeneration} AND ${agentTeamTaskExecutions.requestGeneration} = ${agentTeamGraphDecisions.requestGeneration} AND ${agentTeamManagedInputs.taskGeneration} = ${agentTeamGraphDecisions.targetTaskGeneration} AND ${agentTeamManagedInputs.requestGeneration} = ${agentTeamGraphDecisions.requestGeneration})
    )`,
      ),
    )
    .orderBy(agentTeamGraphScopes.id, agentTeamGraphDecisions.id)
    .all();
}

export function getAgentTeamControllerStageConcurrencyLimit(
  tx: DbTransaction,
  inputId: string,
): number | null {
  const disposition = getAgentTeamGraphInputDisposition(tx, inputId);
  if (disposition?.kind !== "stage") return null;
  assertAgentTeamControllerManagedInputInTransaction(tx, inputId);
  return requireAgentTeamControllerScopeContext(tx, disposition.scopeId)
    .definition.execution.graph.limits.maxConcurrentStages;
}
