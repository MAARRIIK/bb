import { requireAgentTeamWorkspace } from "./agent-team-workspaces.js";
import { z } from "zod";
import {
  and,
  count,
  desc,
  eq,
  gt,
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
  compileAgentTeamControllerReworkVertical,
  compileAgentTeamControllerCyclesVertical,
  compileAgentTeamControllerFanoutVertical,
  compileAgentTeamControllerRegions,
  buildAgentTeamControllerRegionsStageInstructions,
  type AgentTeamCompiledControllerRegions,
  agentTeamRegionStateSchema,
  createAgentTeamRegionState,
  requireAgentTeamRegionVisit,
  advanceAgentTeamRegion,
  cancelAgentTeamRegionBranch,
  buildAgentTeamControllerFanoutStageInstructions,
  type AgentTeamCompiledControllerFanoutVertical,
  buildAgentTeamControllerCyclesStageInstructions,
  type AgentTeamCompiledControllerCyclesVertical,
  classifyAgentTeamControllerReworkLimit,
  buildAgentTeamControllerReworkStageInstructions,
  isAgentTeamControllerGraphDefinition,
  isAgentTeamGraphDefinition,
  jsonObjectSchema,
  threadProvisionEnvironmentIntentSchema,
  turnRequestEventDataSchema,
  clientTurnRequestIdSchema,
  resolvedThreadExecutionOptionsSchema,
  promptInputSchema,
  threadEventTurnStatusSchema,
  type AgentTeamCompiledControllerVertical,
  type AgentTeamCompiledControllerReworkVertical,
  type AgentTeamControllerGraphDefinition,
  type ClientTurnRequestId,
  type ProviderSessionSource,
  type SystemThreadInterruptedReason,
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
  getAgentTeamExecutionByThread,
  getAgentTeamManagedInput,
  getAgentTeamRequest,
  getAgentTeamTask,
  requireAgentTeamManagedInputRunInTransaction,
  hashAgentTeamQueuedExecution,
  requireAgentTeamRoleAccountBinding,
  getAgentTeamReadyYieldOutcomes,
  verifyAgentTeamResultInTransaction,
  getAgentTeamResultByInput,
  getAgentTeamTurnFinalMessage,
  normalizeAgentTeamResultOutput,
  listReadyCancellationsForTasks,
  enqueueAgentTeamContinuationInTransaction,
} from "./agent-teams.js";
import { hashAgentTeamGraphPayload } from "./agent-team-graph.js";
import {
  bindThreadProviderAccountInTransaction,
  getThreadProviderAccountBinding,
} from "./provider-account-bindings.js";
import {
  createQueuedThreadMessageInTransaction,
  getQueuedThreadMessage,
  refreshQueuedTaskDependencyWaitsInTransaction,
  type CreateQueuedThreadMessageInput,
} from "./queued-thread-messages.js";
import { getThread } from "./threads.js";
import { getActiveStoredTurnId, hasRootStoredTurnStarted } from "./events.js";
import { getStoredTurnCompletionForProviderSession } from "./queued-task-runs.js";

import {
  completeAgentTeamFanoutReviewDisposition,
  getAgentTeamFanoutReviewHashes,
  parseAgentTeamFanoutScopeState,
  parseAgentTeamFanoutBranchMetadata,
  parseAgentTeamFanoutAdmissionLease,
  parseAgentTeamFanoutBranchReviewStopReceipt,
  hashAgentTeamFanoutActivationIntent,
  type AgentTeamFanoutState,
  type AgentTeamFanoutReceiptDraft,
  completeAgentTeamFanoutFinalSnapshot,
  completeAgentTeamFanoutFinalSourceManifest,
  completeAgentTeamFanoutFinalEnvelope,
  parseAgentTeamFanoutFinalEnvelope,
} from "./agent-team-controller-fanout-state.js";

import { readThreadRunState } from "./thread-run-state.js";

function isRegionScope(db: DbQueryConnection, scopeId: string): boolean {
  return db.select({ version: agentTeamGraphScopes.compilerVersion }).from(agentTeamGraphScopes)
    .where(eq(agentTeamGraphScopes.id, scopeId)).get()?.version === "controller-regions-v1";
}
function regionState(scope: Scope) {
  if (scope.compilerVersion !== "controller-regions-v1" || scope.regionState === null)
    throw new AgentTeamStateError("conflict", "Region scope has no persisted state");
  return agentTeamRegionStateSchema.parse(scope.regionState);
}
function liveRegionVisit(scope: Scope, visitId: string) {
  try { return requireAgentTeamRegionVisit(regionState(scope), visitId); }
  catch (error) {
    if (error instanceof Error && error.message === "Controller region: stale_visit")
      throw new AgentTeamStateError("stopped", "Region branch visit is retired");
    throw error;
  }
}
function prepareRegionBranchStop(tx: DbTransaction, taskId: string, now: number) {
  const found = tx.select({ scope: agentTeamGraphScopes, decision: agentTeamGraphDecisions }).from(agentTeamGraphDecisions)
    .innerJoin(agentTeamGraphScopes, eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId))
    .where(and(eq(agentTeamGraphScopes.compilerVersion, "controller-regions-v1"),
      eq(agentTeamGraphDecisions.targetKind, "stage"), eq(agentTeamGraphDecisions.targetTaskId, taskId))).get();
  if (!found) return;
  const state = regionState(found.scope);
  const visit = state.visits.find((item) => item.id === found.decision.id);
  if (!visit) throw new AgentTeamStateError("conflict", "Region Stop has no owned visit");
  const branch = state.branches.find((item) => item.id === visit.branchId)!;
  if (branch.phase === "closed" || branch.epoch !== visit.branchEpoch)
    throw new AgentTeamStateError("conflict", "branch_closed");
  if (state.phase !== "failed") saveRegionState(tx, found.scope, cancelAgentTeamRegionBranch(state, branch.id, branch.epoch), now);
}
function pendingRegionNativeStop(db: DbQueryConnection, threadId: string) {
  const found = db.select({ scope: agentTeamGraphScopes, execution: agentTeamTaskExecutions })
    .from(agentTeamTaskExecutions).innerJoin(agentTeamTasks, eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId))
    .innerJoin(agentTeamGraphScopes, and(eq(agentTeamGraphScopes.requestId, agentTeamTasks.requestId),
      eq(agentTeamGraphScopes.requestGeneration, agentTeamTaskExecutions.requestGeneration)))
    .where(and(eq(agentTeamGraphScopes.compilerVersion, "controller-regions-v1"),
      isNull(agentTeamGraphScopes.closedAt), eq(agentTeamTaskExecutions.threadId, threadId))).get();
  if (!found || found.execution.stopRequestedAt === null) return false;
  const run = db.select({ run: queuedTaskRuns }).from(queuedTaskRuns)
    .innerJoin(agentTeamManagedInputs, eq(agentTeamManagedInputs.queuedMessageId, queuedTaskRuns.queuedMessageId))
    .where(eq(agentTeamManagedInputs.executionId, found.execution.id))
    .orderBy(desc(agentTeamManagedInputs.createdAt), desc(agentTeamManagedInputs.id)).get()?.run;
  if (!run || run.requestId === null || run.originalRequestId === null) return false;
  if (run.turnId === null) {
    const dispatch = db.select().from(threadRunDispatches).where(and(eq(threadRunDispatches.threadId, threadId),
      eq(threadRunDispatches.requestId, run.requestId))).get();
    if (dispatch?.state === "not-started") return false;
  } else if (run.providerId !== null && hasRootStoredTurnStarted(db, { threadId, turnId: run.turnId }) &&
    getStoredTurnCompletionForProviderSession(db, { threadId, turnId: run.turnId,
      source: { providerId: run.providerId, providerSessionId: run.providerSessionId } }) !== null) return false;
  return true;
}

function saveRegionState(tx: DbTransaction, scope: Scope, state: ReturnType<typeof regionState>, now: number) {
  const changed = tx.update(agentTeamGraphScopes).set({ regionState: state, updatedAt: now })
    .where(and(eq(agentTeamGraphScopes.id, scope.id),
      eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
      sql`${agentTeamGraphScopes.regionState} IS ${scope.regionState === null ? null : JSON.stringify(scope.regionState)}`)).run().changes;
  if (changed !== 1) throw new AgentTeamStateError("conflict", "Region state changed concurrently");
}
function regionVerificationSourceHash(
  raw: ReturnType<typeof loadControllerRawStageResult>,
  review: typeof agentTeamManagedInputs.$inferSelect,
  run: typeof queuedTaskRuns.$inferSelect,
  outcome: "success" | "failure" | "rework",
  evidence: ControllerVerificationArgs["evidence"],
) {
  if (raw.run.originalRequestId === null || run.originalRequestId === null)
    throw new AgentTeamStateError("conflict", "Region source has no original request-issued admission");
  return hashAgentTeamGraphPayload({
    version: 1,
    verification: controllerVerificationSourceHash(raw, raw.result, review, run, outcome, evidence),
    workerOriginalRequestId: raw.run.originalRequestId,
    chiefOriginalRequestId: run.originalRequestId,
  });
}
function regionSourceHash(db: DbQueryConnection, scopeId: string, receipt: ReturnType<typeof regionState>["receipts"][number]) {
  const raw = loadControllerRawStageResult(db, receipt.resultId, Date.now(), true);
  const review = getAgentTeamManagedInput(db, receipt.reviewInputId);
  const run = review === null ? undefined : db.select().from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, review.queuedMessageId)).get();
  const control = db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.targetInputId, receipt.reviewInputId)).get();
  if (raw.scope.id !== scopeId || !review || !run || !control || control.kind !== "review" ||
    control.sourceResultId !== raw.result.id || control.sourceInputId !== raw.input.id ||
    review.resultIds.length !== 1 || review.resultIds[0] !== raw.result.id ||
    raw.stageDecision.id !== receipt.visitId || raw.result.verifierInputId !== review.id ||
    raw.result.verdict !== (receipt.outcome === "rework" ? "rejected" : "accepted"))
    throw new AgentTeamStateError("conflict", "Region receipt lost its exact verified source");
  if (raw.result.evidence === null) throw new AgentTeamStateError("conflict", "Verified region source has no evidence");
  return regionVerificationSourceHash(raw, review, run, receipt.outcome, raw.result.evidence);
}
function requireRegionProducerSettled(db: DbQueryConnection, scope: Scope, receipt: ReturnType<typeof regionState>["receipts"][number]) {
  if (regionSourceHash(db, scope.id, receipt) !== receipt.sourceHash)
    throw new AgentTeamStateError("conflict", "Region receipt source hash changed");
  const input = getAgentTeamManagedInput(db, receipt.reviewInputId)!;
  const run = db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId)).get();
  const producer = db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.targetInputId, input.id)).get();
  if (!run || run.state !== "succeeded" || !producer || producer.capacityState !== "released" ||
    (scope.currentControlInputId === input.id && !threadQuiescent(db, scope.controlThreadId, undefined, input.id)))
    throw new AgentTeamStateError("stopped", "Region producing chief has not successfully settled");
}
function requireRegionDecision(db: DbQueryConnection, decision: Decision, now: number) {
  const context = requireScopeWork(db, decision.scopeId, now, true);
  const { scope, definition, request, compiled } = context;
  if (compiled.version !== "controller-regions-v1") throw new AgentTeamStateError("invalid", "Wrong region compiler");
  const state = regionState(scope);
  const task = getAgentTeamTask(db, decision.targetTaskId);
  const role = definition.roles.find((item) => item.id === decision.targetRoleId);
  if (!task || !role || !["reserved", "bound"].includes(decision.state) ||
    decision.requestGeneration !== scope.requestGeneration || decision.ownerGeneration !== scope.ownerGeneration ||
    decision.cancelEpoch !== scope.cancelEpoch || decision.graphHash !== scope.graphHash ||
    decision.targetTaskGeneration !== task.generation || task.requestId !== request.id || task.roleId !== role.id ||
    task.permissionCeiling !== role.permissionMode ||
    decision.targetRoleHash !== targetRoleHash(context, role.id) || decision.payloadHash !== hashAgentTeamGraphPayload(decision.input) ||
    decision.targetQueuedMessageId === null)
    throw new AgentTeamStateError("conflict", "Region decision lost its frozen target");
  if (decision.targetKind === "stage") {
    const { visit } = liveRegionVisit(scope, decision.id);
    if (visit.nodeId !== decision.targetNodeId || task.parentTaskId !== scope.ownerTaskId || task.depth !== 1 ||
      compiled.stages.find((node) => node.nodeId === visit.nodeId)?.roleId !== role.id)
      throw new AgentTeamStateError("conflict", "Region decision lost its visit and branch");
    const producer = state.receipts.find((receipt) => receipt.successorIds.includes(decision.id));
    if (!producer || decision.sourceResultId !== producer.resultId || decision.verifierInputId !== producer.reviewInputId ||
      decision.sourceInputId !== producer.reviewInputId || decision.sourceHash !== producer.sourceHash)
      throw new AgentTeamStateError("conflict", "Region successor has no exact producing receipt");
    const source = state.visits.find((item) => item.id === producer.visitId);
    const edge = compiled.outcomes.find((item) => item.sourceNodeId === source?.nodeId &&
      item.trigger === producer.outcome && item.target.nodeId === visit.nodeId);
    if (!edge || decision.edgeId !== edge.edgeId) throw new AgentTeamStateError("conflict", "Region successor edge changed");
    requireRegionProducerSettled(db, scope, producer);
  } else {
    const owner = state.controls.find((item) => item.decisionId === decision.id);
    if (!owner || decision.targetTaskId !== scope.ownerTaskId || decision.targetThreadId !== scope.controlThreadId ||
      decision.waitEpoch !== scope.waitEpoch || decision.targetNodeId !== null ||
      (decision.state === "reserved" && scope.currentControlInputId !== owner.previousInputId) ||
      (decision.state === "bound" && scope.currentControlInputId !== decision.targetInputId))
      throw new AgentTeamStateError("conflict", "Region control lost its exact current owner");
    if (decision.kind === "review") {
      const raw = loadControllerRawStageResult(db, decision.sourceResultId!, now, true);
      const visit = state.visits.find((item) => item.id === owner.sourceVisitId);
      if (!visit || visit.id !== raw.stageDecision.id || decision.sourceInputId !== raw.input.id ||
        decision.sourceHash !== reviewSourceHash(raw) ||
        (decision.state === "reserved" && (state.phase !== "open" || visit.phase !== "open")))
        throw new AgentTeamStateError("conflict", "Region review has no exact raw visit");
    } else if (decision.kind === "finalize") {
      if (state.phase !== "complete" || state.branches.some((branch) => !["arrived", "closed"].includes(branch.phase)) ||
        state.forks.some((fork) => fork.phase !== "fired"))
        throw new AgentTeamStateError("stopped", "Region final requires every selected branch and join");
      const receipt = state.receipts.find((item) => item.visitId === owner.sourceVisitId && item.disposition === "complete");
      if (!receipt || decision.sourceHash !== receipt.sourceHash || decision.sourceResultId !== receipt.resultId)
        throw new AgentTeamStateError("conflict", "Region final lost its complete receipt");
      requireRegionProducerSettled(db, scope, receipt);
      for (const source of state.receipts) requireRegionProducerSettled(db, scope, source);
      const active = db.select({ id: agentTeamGraphDecisions.id }).from(agentTeamGraphDecisions)
        .where(and(eq(agentTeamGraphDecisions.scopeId, scope.id), eq(agentTeamGraphDecisions.targetKind, "stage"),
          eq(agentTeamGraphDecisions.capacityState, "held"))).get();
      if (active) throw new AgentTeamStateError("stopped", "Region final still has admitted stage work");
    } else throw new AgentTeamStateError("invalid", "Unsupported region control producer");
    if (decision.state === "reserved" && !threadQuiescent(db, scope.controlThreadId))
      throw new AgentTeamStateError("stopped", "Region chief is still running");
  }
  const accountBinding = requireAgentTeamRoleAccountBinding(db, { request, roleId: role.id });
  if (!accountBinding) throw new AgentTeamStateError("stopped", "Region role account is unavailable");
  const workspace = requireAgentTeamWorkspace(db, request, role.id);
  const target = getThread(db, decision.targetThreadId);
  if (target !== null && (target.projectId !== request.projectId || target.environmentId !== workspace.environmentId ||
    target.providerId !== role.providerId || target.executionKind !== "provider" ||
    target.parentThreadId !== (decision.targetKind === "control" ? request.originThreadId : scope.controlThreadId) ||
    target.lifecycleOwnerThreadId !== target.parentThreadId || target.sourceThreadId !== null || target.originKind !== null ||
    target.deletedAt !== null || target.archivedAt !== null))
    throw new AgentTeamStateError("conflict", "Region target thread lineage changed");
  const execution = getAgentTeamExecutionByThread(db, scope.controlThreadId);
  if (!execution) throw new AgentTeamStateError("conflict", "Region requires its original chief execution");
  if (decision.sourceResultId === null) throw new AgentTeamStateError("conflict", "Region decision has no source result");
  const raw = loadControllerRawStageResult(db, decision.sourceResultId, now, true);
  const result = raw.result;
  const launch = db.select().from(agentTeamChatLaunches).where(eq(agentTeamChatLaunches.requestId, request.id)).get();
  const owner = state.controls.find((item) => item.decisionId === decision.id);
  return { ...raw, ...context, decision, task, role, accountBinding, execution, result,
    queuedMessageId: decision.targetQueuedMessageId, environmentId: workspace.environmentId!, hostId: workspace.hostId!,
    serviceTier: launch?.entryServiceTier ?? "default", clientLanguage: launch?.clientLanguage ?? null,
    previousControlInputId: owner?.previousInputId ?? scope.currentControlInputId!,
    instructions: decision.targetKind === "control" ? controlInstructions(context) :
      buildAgentTeamControllerRegionsStageInstructions({ definition, requestPermissionCeiling: compiled.requestPermissionCeiling,
        stageNodeId: decision.targetNodeId!, descendantRoleIds: [] }),
  };
}
function reserveRegionReview(tx: DbTransaction, raw: ReturnType<typeof loadControllerRawStageResult>, now: number) {
  const { scope, result, stageDecision, compiled } = raw;
  const previous = tx.select().from(agentTeamGraphDecisions).where(and(eq(agentTeamGraphDecisions.scopeId, scope.id),
    eq(agentTeamGraphDecisions.kind, "review"), eq(agentTeamGraphDecisions.sourceResultId, result.id))).get();
  if (previous) {
    if (previous.sourceHash !== reviewSourceHash(raw)) throw new AgentTeamStateError("conflict", "Region raw review source changed");
    return { scope, decision: previous, created: false };
  }
  const state = regionState(scope);
  liveRegionVisit(scope, stageDecision.id);
  const pending = tx.select({ id: agentTeamGraphDecisions.id }).from(agentTeamGraphDecisions)
    .where(and(eq(agentTeamGraphDecisions.scopeId, scope.id), eq(agentTeamGraphDecisions.targetKind, "control"),
      eq(agentTeamGraphDecisions.state, "reserved"))).get();
  if (result.verdict !== "unverified" || scope.phase !== "blocked" || scope.currentControlInputId === null || pending ||
    !threadQuiescent(tx, scope.controlThreadId) || !threadQuiescent(tx, raw.execution.threadId, undefined, raw.input.id))
    throw new AgentTeamStateError("stopped", "Region raw report waits for its serial chief review");
  settleAgentTeamControllerStageTransportInTransaction(tx, { inputId: raw.input.id, now });
  if (getDecision(tx, stageDecision.id).capacityState !== "released")
    throw new AgentTeamStateError("stopped", "Region raw source still holds native capacity");
  if (scope.controlTurnCount >= raw.definition.execution.graph.limits.maxControlTurns)
    throw new AgentTeamStateError("limit", "Region control budget exhausted");
  const input = [{ type: "text" as const, mentions: [], text: "Review exact raw result " + result.id +
    ". Use managed_results and managed_verify; choose success/failure explicitly or reject for bounded rework." }];
  const decision = tx.insert(agentTeamGraphDecisions).values({
    id: "team_graph_decision_" + nanoid(), scopeId: scope.id, decisionKey: reviewKey(result.id, scope.cancelEpoch),
    kind: "review", targetKind: "control", state: "reserved", capacityState: "dormant",
    requestGeneration: scope.requestGeneration, ownerGeneration: scope.ownerGeneration, waitEpoch: scope.waitEpoch + 1,
    cancelEpoch: scope.cancelEpoch, graphHash: scope.graphHash, sourceInputId: raw.input.id, sourceResultId: result.id,
    verifierInputId: null, edgeId: null, sourceHash: reviewSourceHash(raw), targetNodeId: null,
    targetRoleId: compiled.controller.roleId, targetRoleHash: targetRoleHash(raw, compiled.controller.roleId),
    targetTaskId: scope.ownerTaskId, targetTaskGeneration: scope.ownerGeneration, targetThreadId: scope.controlThreadId,
    targetQueuedMessageId: createQueuedThreadMessageId(), targetInputId: null,
    input, payloadHash: hashAgentTeamGraphPayload(input), createdAt: now, updatedAt: now,
  }).returning().get();
  state.controls.push({ decisionId: decision.id, kind: "review", previousInputId: scope.currentControlInputId, sourceVisitId: stageDecision.id });
  state.revision++;
  saveRegionState(tx, scope, state, now);
  tx.update(agentTeamGraphScopes).set({ waitEpoch: decision.waitEpoch }).where(eq(agentTeamGraphScopes.id, scope.id)).run();
  return { scope: { ...scope, waitEpoch: decision.waitEpoch, regionState: state }, decision: getDecision(tx, decision.id), created: true };
}
function regionVerificationOwnership(db: DbQueryConnection, args: ControllerVerificationArgs) {
  if (args.verifier.kind !== "managed-input") return null;
  const selected = db.select({ id: agentTeamGraphDecisions.id }).from(agentTeamGraphDecisions)
    .innerJoin(agentTeamGraphScopes, eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId))
    .where(and(eq(agentTeamGraphDecisions.targetInputId, args.verifier.inputId),
      eq(agentTeamGraphDecisions.kind, "review"), eq(agentTeamGraphScopes.compilerVersion, "controller-regions-v1"))).get();
  if (!selected) return null;
  const purpose = getAgentTeamGraphInputDisposition(db, args.verifier.inputId);
  if (purpose?.kind !== "controller-review") return null;
  const context = requireAgentTeamControllerScopeContext(db, purpose.scopeId);
  if (context.compiled.version !== "controller-regions-v1") return null;
  const decision = getDecision(db, purpose.decisionId);
  const raw = loadControllerRawStageResult(db, args.resultId, Date.now(), true);
  const review = getAgentTeamManagedInput(db, args.verifier.inputId);
  const execution = review === null ? undefined : db.select().from(agentTeamTaskExecutions).where(eq(agentTeamTaskExecutions.id, review.executionId)).get();
  const run = review === null ? undefined : db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, review.queuedMessageId)).get();
  if (!review || !execution || !run || run.requestId === null || run.turnId === null || run.providerId === null ||
    decision.scopeId !== raw.scope.id || decision.sourceResultId !== raw.result.id || decision.sourceInputId !== raw.input.id ||
    decision.targetInputId !== review.id || review.resultIds.length !== 1 || review.resultIds[0] !== raw.result.id ||
    review.cancellationIds.length || execution.taskId !== context.scope.ownerTaskId || execution.threadId !== context.scope.controlThreadId ||
    review.taskGeneration !== context.scope.ownerGeneration || review.requestGeneration !== context.scope.requestGeneration)
    throw new AgentTeamStateError("conflict", "Region verification lost exact review membership");
  if (args.verdict === "accepted" ? args.outcome !== "success" && args.outcome !== "failure" : Object.hasOwn(args, "outcome"))
    throw new AgentTeamStateError("invalid", "Region accepted review requires success/failure; rejected review forbids outcome");
  const outcome = args.verdict === "rejected" ? "rework" as const : args.outcome!;
  const sourceHash = regionVerificationSourceHash(raw, review, run, outcome, args.evidence);
  const state = regionState(context.scope);
  const receipt = state.receipts.find((item) => item.visitId === raw.stageDecision.id);
  if (receipt) {
    if (receipt.resultId !== raw.result.id || receipt.reviewInputId !== review.id || receipt.sourceHash !== sourceHash || receipt.outcome !== outcome)
      throw new AgentTeamStateError("conflict", "Region verdict receipt is immutable");
  } else {
    liveRegionVisit(context.scope, raw.stageDecision.id);
    if (context.scope.currentControlInputId !== review.id || context.scope.waitEpoch !== decision.waitEpoch ||
      context.scope.phase !== "active" || run.state !== "running" || review.yieldRequestedAt !== null ||
      raw.result.verdict !== "unverified" || raw.stageDecision.capacityState !== "released")
      throw new AgentTeamStateError("stopped", "Only the current admitted region review may produce work");
  }
  return { ...context, compiled: context.compiled, raw, review, run, decision, outcome, sourceHash, receipt, state, evidence: args.evidence };
}
function recordRegionVerification(tx: DbTransaction, ownership: NonNullable<ReturnType<typeof regionVerificationOwnership>>, now: number) {
  if (ownership.receipt) return;
  const { scope, raw, review, compiled } = ownership;
  const taskCount = tx.select({ count: count() }).from(agentTeamTasks).where(eq(agentTeamTasks.requestId, scope.requestId)).get()!.count;
  const planned = advanceAgentTeamRegion({ compiled, state: ownership.state, visitId: raw.stageDecision.id,
    resultId: raw.result.id, reviewInputId: review.id, sourceHash: ownership.sourceHash, outcome: ownership.outcome,
    taskCount,
    createVisitId: () => "team_graph_decision_" + nanoid() });
  const targets = planned.visits;
  if (taskCount + targets.length > ownership.definition.limits.maxTasks)
    throw new AgentTeamStateError("limit", "Region successor tasks exceed the accepted request limit");
  for (const visit of targets) {
    const node = compiled.stages.find((item) => item.nodeId === visit.nodeId)!;
    const edge = compiled.outcomes.find((item) => item.sourceNodeId === raw.stageDecision.targetNodeId &&
      item.trigger === ownership.outcome && item.target.nodeId === visit.nodeId);
    if (!edge) throw new AgentTeamStateError("conflict", "Region successor has no exact selected edge");
    const role = ownership.definition.roles.find((item) => item.id === node.roleId)!;
    requireAgentTeamRoleAccountBinding(tx, { request: ownership.request, roleId: role.id });
    const sources = visit.sourceVisitIds.map((id) => {
      const receipt = planned.state.receipts.find((item) => item.visitId === id);
      if (!receipt) throw new AgentTeamStateError("conflict", "Region join lost an exact arrival receipt");
      const result = tx.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.id, receipt.resultId)).get();
      if (!result || (result.verdict === "unverified" && result.id !== raw.result.id)) throw new AgentTeamStateError("conflict", "Region source is unverified");
      if (result.id !== raw.result.id && regionSourceHash(tx, scope.id, receipt) !== receipt.sourceHash)
        throw new AgentTeamStateError("conflict", "Region join arrival source changed");
      return { resultId: result.id, outcome: receipt.outcome, evidence: result.id === raw.result.id ? ownership.evidence : result.evidence, output: result.output };
    });
    const bootstrap = getDecision(tx, planned.state.visits[0]!.id);
    const prompt = "Execute stage " + visit.nodeId + " for the exact accepted business specification.\n" +
      getAgentTeamTask(tx, bootstrap.targetTaskId)!.prompt + "\nVerified incoming sources:\n" + JSON.stringify(sources);
    if (prompt.length > 100000) throw new AgentTeamStateError("limit", "Exact region sources exceed the stage prompt limit");
    const task = tx.insert(agentTeamTasks).values({ id: "team_task_" + nanoid(), requestId: scope.requestId,
      parentTaskId: scope.ownerTaskId, roleId: role.id, delegationKey: "region:" + visit.id, prompt, depth: 1,
      permissionCeiling: role.permissionMode, status: "accepted", generation: 0, result: null, createdAt: now, updatedAt: now }).returning().get();
    const input = [{ type: "text" as const, text: prompt, mentions: [] }];
    tx.insert(agentTeamGraphDecisions).values({ id: visit.id, scopeId: scope.id, decisionKey: "region:" + visit.id,
      kind: "result-edge", targetKind: "stage", state: "reserved", capacityState: "dormant",
      requestGeneration: scope.requestGeneration, ownerGeneration: scope.ownerGeneration, waitEpoch: scope.waitEpoch,
      cancelEpoch: scope.cancelEpoch, graphHash: scope.graphHash, sourceInputId: review.id, sourceResultId: raw.result.id,
      verifierInputId: review.id, edgeId: edge.edgeId, sourceHash: ownership.sourceHash, targetNodeId: visit.nodeId,
      targetRoleId: role.id, targetRoleHash: targetRoleHash(ownership, role.id), targetTaskId: task.id, targetTaskGeneration: 0,
      targetThreadId: createThreadId(), targetQueuedMessageId: createQueuedThreadMessageId(), targetInputId: null,
      input, payloadHash: hashAgentTeamGraphPayload(input), createdAt: now, updatedAt: now }).run();
  }
  if (planned.state.phase === "complete") {
    const id = "team_graph_decision_" + nanoid();
    const input = [{ type: "text" as const, mentions: [], text: "All selected region branches and joins have explicit verified outcomes. " +
      "Finalize the original objective in this same conversation using the checked evidence. Do not start new work." }];
    tx.insert(agentTeamGraphDecisions).values({ id, scopeId: scope.id, decisionKey: "region-final:" + scope.cancelEpoch,
      kind: "finalize", targetKind: "control", state: "reserved", capacityState: "dormant",
      requestGeneration: scope.requestGeneration, ownerGeneration: scope.ownerGeneration, waitEpoch: scope.waitEpoch + 1,
      cancelEpoch: scope.cancelEpoch, graphHash: scope.graphHash, sourceInputId: review.id, sourceResultId: raw.result.id,
      verifierInputId: review.id, edgeId: null, sourceHash: ownership.sourceHash, targetNodeId: null,
      targetRoleId: compiled.controller.roleId, targetRoleHash: targetRoleHash(ownership, compiled.controller.roleId),
      targetTaskId: scope.ownerTaskId, targetTaskGeneration: scope.ownerGeneration, targetThreadId: scope.controlThreadId,
      targetQueuedMessageId: createQueuedThreadMessageId(), targetInputId: null, input, payloadHash: hashAgentTeamGraphPayload(input),
      createdAt: now, updatedAt: now }).run();
    planned.state.controls.push({ decisionId: id, kind: "finalize", previousInputId: review.id, sourceVisitId: raw.stageDecision.id });
  }
  saveRegionState(tx, scope, planned.state, now);
  tx.update(agentTeamGraphScopes).set({ transitionCount: planned.state.transitions, updatedAt: now }).where(eq(agentTeamGraphScopes.id, scope.id)).run();
}
function reconcileRegionControl(tx: DbTransaction, inputId: string, disposition: NonNullable<ReturnType<typeof getAgentTeamGraphInputDisposition>>, now: number) {
  const { scope, request, task } = requireAgentTeamControllerScopeContext(tx, disposition.scopeId);
  if (scope.closedAt !== null || scope.phase === "cancel_pending" || scope.requestGeneration !== request.generation || scope.ownerGeneration !== task.generation)
    return { handled: true, decisionIds: [], wakeThreadIds: [] };
  const input = getAgentTeamManagedInput(tx, inputId)!;
  const run = tx.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId)).get();
  if (scope.currentControlInputId !== inputId || !run || !["succeeded", "failed", "cancelled"].includes(run.state) ||
    !threadQuiescent(tx, scope.controlThreadId, undefined, inputId)) return { handled: true, decisionIds: [], wakeThreadIds: [] };
  if (scope.phase === "finalizing" && disposition.kind === "controller-review") {
    const pending = tx.select().from(agentTeamGraphDecisions).where(and(eq(agentTeamGraphDecisions.scopeId, scope.id),
      eq(agentTeamGraphDecisions.kind, "finalize"), eq(agentTeamGraphDecisions.state, "reserved"))).all();
    return { handled: true, decisionIds: pending.map((decision) => decision.id), wakeThreadIds: [] };
  }
  tx.update(agentTeamGraphDecisions).set({ capacityState: "released", updatedAt: now })
    .where(eq(agentTeamGraphDecisions.id, disposition.decisionId)).run();
  if (disposition.kind === "controller-finalize")
    return { handled: run.state !== "succeeded", decisionIds: [], wakeThreadIds: [] };
  const state = regionState(scope);
  const receipt = state.receipts.find((item) => item.reviewInputId === inputId);
  if (run.state !== "succeeded") {
    state.phase = "failed"; state.failure = "chief-native-failed"; state.revision++;
    saveRegionState(tx, scope, state, now);
  }
  const final = state.phase === "complete" && receipt?.disposition === "complete" && run.state === "succeeded";
  tx.update(agentTeamGraphScopes).set({ phase: final ? "finalizing" : "blocked",
    waitEpoch: final ? scope.waitEpoch + 1 : scope.waitEpoch, updatedAt: now }).where(eq(agentTeamGraphScopes.id, scope.id)).run();
  const finals = final ? tx.select().from(agentTeamGraphDecisions).where(and(eq(agentTeamGraphDecisions.scopeId, scope.id),
    eq(agentTeamGraphDecisions.kind, "finalize"))).all().map((decision) => decision.id) : [];
  return { handled: true, decisionIds: run.state === "succeeded" ? [...(receipt?.successorIds ?? []), ...finals] : [], wakeThreadIds: [] };
}
function assertRegionManagedInput(tx: DbTransaction, inputId: string, disposition: NonNullable<ReturnType<typeof getAgentTeamGraphInputDisposition>>) {
  const input = getAgentTeamManagedInput(tx, inputId)!;
  if (disposition.kind === "stage" || disposition.kind === "manual-descendant") {
    const chain = requireAgentTeamControllerManagedInputChain(tx, inputId);
    requireGraphInputLeaf(tx, inputId, chain.execution.id);
    const context = requireAgentTeamControllerStageTaskContext(tx, chain.execution.taskId, Date.now());
    if (chain.execution.stopRequestedAt !== null) throw new AgentTeamStateError("stopped", "Region execution has a Stop intent");
    liveRegionVisit(context.scope, context.decision.id);
    requireAgentTeamRoleAccountBinding(tx, { request: context.request, roleId: context.task.roleId, threadId: chain.execution.threadId });
    if (input.kind === "child-results" && context.decision.capacityState !== "held")
      assertAgentTeamControllerYieldChildrenQuiescent(tx, input.idempotencyKey.slice(6), input.queuedMessageId);
    return;
  }
  const context = disposition.kind === "controller-bootstrap" || disposition.kind === "controller-wait"
    ? requireControllerDecisionForPhase(tx, { decisionId: disposition.decisionId, now: Date.now() }, null)
    : requireRegionDecision(tx, getDecision(tx, disposition.decisionId), Date.now());
  if (context.decision.state !== "bound" || context.decision.targetInputId !== inputId ||
    context.scope.currentControlInputId !== inputId || context.scope.waitEpoch !== context.decision.waitEpoch)
    throw new AgentTeamStateError("stopped", "Region control input lost its current epoch");
}
function recordRegionAdmission(tx: DbTransaction, args: {
  changedQueuedMessageIds: readonly string[]; threadId: string; now: number;
}) {
  for (const queueId of args.changedQueuedMessageIds) {
    const input = tx.select({ input: agentTeamManagedInputs }).from(agentTeamManagedInputs)
      .innerJoin(agentTeamTaskExecutions, eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId))
      .innerJoin(agentTeamTasks, eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId))
      .innerJoin(agentTeamGraphScopes, and(eq(agentTeamGraphScopes.requestId, agentTeamTasks.requestId),
        eq(agentTeamGraphScopes.requestGeneration, agentTeamTaskExecutions.requestGeneration)))
      .where(and(eq(agentTeamManagedInputs.queuedMessageId, queueId), eq(agentTeamGraphScopes.compilerVersion, "controller-regions-v1"))).get()?.input;
    if (!input) continue;
    const purpose = getAgentTeamGraphInputDisposition(tx, input.id);
    if (!purpose || purpose.kind === "manual-descendant") continue;
    if (!isRegionScope(tx, purpose.scopeId)) continue;
    const decision = getDecision(tx, purpose.decisionId);
    if (decision.targetThreadId !== args.threadId) throw new AgentTeamStateError("conflict", "Region admission thread changed");
    tx.update(agentTeamGraphDecisions).set({ capacityState: "held", updatedAt: args.now })
      .where(and(eq(agentTeamGraphDecisions.id, decision.id), inArray(agentTeamGraphDecisions.capacityState, ["dormant", "released", "held"]))).run();
  }
}


type Scope = typeof agentTeamGraphScopes.$inferSelect;
type CompilerVersion = NonNullable<Scope["compilerVersion"]>;
type CompiledController =
  | AgentTeamCompiledControllerVertical
  | AgentTeamCompiledControllerReworkVertical
  | AgentTeamCompiledControllerCyclesVertical
  | AgentTeamCompiledControllerFanoutVertical
  | AgentTeamCompiledControllerRegions;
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
function compile(
  request: Request,
  version: CompilerVersion,
): CompiledController {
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
    return (
      version === "controller-regions-v1"
        ? compileAgentTeamControllerRegions
        : version === "controller-fanout-v1"
        ? compileAgentTeamControllerFanoutVertical
        : version === "controller-sequential-cycles-v1"
          ? compileAgentTeamControllerCyclesVertical
          : version === "controller-sequential-rework-v1"
            ? compileAgentTeamControllerReworkVertical
            : compileAgentTeamControllerVertical
    )({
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
  compilerVersion: CompilerVersion = "controller-sequential-v1",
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
  const compiled = compile(request, compilerVersion);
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
  if (scope.compilerVersion === null)
    throw new AgentTeamStateError(
      "conflict",
      "Controller scope compiler version is unavailable",
    );
  const context = requireAgentTeamControllerRootContext(
    db,
    scope.requestId,
    scope.ownerTaskId,
    scope.compilerVersion,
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
function requireScopeWork(
  db: DbQueryConnection,
  scopeId: string,
  now: number,
  allowFinalizing = false,
) {
  requireNow(now);
  const context = requireAgentTeamControllerScopeContext(db, scopeId);
  const { scope, request, task, role } = context;
  if (
    scope.closedAt !== null ||
    ["closed", "cancel_pending"].includes(scope.phase) ||
    (scope.phase === "finalizing" && !allowFinalizing) ||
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
  parseReworkReceipt(decision);
  parseAcceptedReceipt(decision);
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

function stageInstructions(
  compiled: CompiledController,
  args: Parameters<typeof buildAgentTeamControllerStageInstructions>[0],
) {
  return (
    compiled.version === "controller-regions-v1"
      ? buildAgentTeamControllerRegionsStageInstructions
      : compiled.version === "controller-fanout-v1"
      ? buildAgentTeamControllerFanoutStageInstructions
      : compiled.version === "controller-sequential-cycles-v1"
        ? buildAgentTeamControllerCyclesStageInstructions
        : compiled.version === "controller-sequential-rework-v1"
          ? buildAgentTeamControllerReworkStageInstructions
          : buildAgentTeamControllerStageInstructions
  )(args);
}

function controlInstructions(
  context: ReturnType<typeof requireAgentTeamControllerRootContext>,
): { systemPrompt: string; rules: string; utf16Length: number } {
  const rules = [
    context.definition.instructions.rules,
    context.role.instructions.rules,
    ...(context.compiled.version === "controller-regions-v1" ? [
      "On controller-review, inspect only the exact managed_results membership and verify its business outcome success/failure, or reject for configured bounded self-rework. End this native review turn after verification; the server atomically reserves all matching edges or records exhaustion. A waiting join is not final. Joins correlate only selected members of one fork instance, close their child branches and resume the parent branch. Do not dispatch or emit a root report from review. Only the server-issued controller-finalize input authorizes the final report in this same conversation.",
    ] : []),
    ...(context.compiled.version === "controller-fanout-v1"
      ? [
          "For an accepted stage report on controller-review, managed_verify requires your explicit business outcome success or failure supported by evidence, independent of raw native transport status; rejected review forbids outcome and uses only its configured rework policy. End this current native review turn after any committed fork-reserved, branch-arrived, controller-return, rework-reserved, or exhausted disposition; never create a root report or manually dispatch from review. A branch-arrived disposition covers only its own branch and is not final; the next server-selected review waits for actual chief native settlement. On controller-finalize, read only your owned managed_results plus canonical spec/source proof and emit the explicit final report; managed_verify, dispatch, delegate, and yield are forbidden on final.",
        ]
      : []),
    ...(context.compiled.version === "controller-sequential-cycles-v1"
      ? [
          "For an accepted stage report, managed_verify requires your explicit business outcome success or failure supported by evidence, independent of raw native succeeded or failed. Rejected review forbids outcome and uses only its explicit self-rework route. Each call returns an immutable acceptedOutcomeDisposition or reworkDisposition. End this current native review turn after any reserved, controller-return, or budget-exhausted disposition; never create a root report or dispatch from a blocked review. Full canonical specification and verified source reports are available through paginated managed_results stage context.",
        ]
      : []),
    ...(context.compiled.version === "controller-sequential-rework-v1"
      ? [
          "For a rejected stage report, managed_verify atomically returns an immutable reworkDisposition: reserved or budget-exhausted. In either case, end this current native review turn. Do not dispatch, delegate, finalize, or create a root report from the blocked review. A reserved rework resumes through the exact new stage visit; exhaustion creates no successor and remains blocked. Read complete immutable report evidence and the original business activation prompt through managed_results.",
        ]
      : []),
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
  const context = requireScopeWork(
    db,
    scope.id,
    Date.now(),
    task.id === scope.ownerTaskId,
  );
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
  return stageInstructions(context.compiled, {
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
  stageInstructions(compiled, {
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
  if (compiled.version === "controller-regions-v1") {
    saveRegionState(tx, scope, createAgentTeamRegionState(decision.id, decision.targetNodeId!, compiled.dispatch.edgeId), args.now);
  }
  if (compiled.version === "controller-fanout-v1") {
    const provenance = {
      version: 1 as const,
      kind: "prefix" as const,
      originalBusinessRootDecisionId: decision.id,
      parentBranchRootDecisionId: null,
      capturedBranchCancelEpoch: 0,
      inheritedPrefixReworks: 0,
    };
    const branchState = {
      version: 1 as const,
      revision: 0,
      branchCancelEpoch: 0,
      currentVisitDecisionId: decision.id,
      phase: "open" as const,
      arrival: null,
      failure: null,
      stop: null,
    };
    const linked = tx
      .update(agentTeamGraphDecisions)
      .set({
        branchRootDecisionId: decision.id,
        branchProvenance: provenance,
        branchState,
      })
      .where(
        and(
          eq(agentTeamGraphDecisions.id, decision.id),
          isNull(agentTeamGraphDecisions.branchRootDecisionId),
          isNull(agentTeamGraphDecisions.branchProvenance),
          isNull(agentTeamGraphDecisions.branchState),
        ),
      )
      .run().changes;
    if (linked !== 1)
      throw new AgentTeamStateError(
        "conflict",
        "Fanout initial branch provenance changed during dispatch",
      );
  }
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

function exactFailedManagedInput(
  db: DbQueryConnection,
  threadId: string,
  inputId: string,
): boolean {
  return (
    db
      .select({ id: agentTeamManagedInputs.id })
      .from(agentTeamManagedInputs)
      .innerJoin(
        agentTeamTaskExecutions,
        eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId),
      )
      .innerJoin(
        agentTeamTasks,
        eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId),
      )
      .innerJoin(
        agentTeamRequests,
        eq(agentTeamRequests.id, agentTeamTasks.requestId),
      )
      .innerJoin(threads, eq(threads.id, agentTeamTaskExecutions.threadId))
      .innerJoin(
        queuedTaskRuns,
        eq(
          queuedTaskRuns.queuedMessageId,
          agentTeamManagedInputs.queuedMessageId,
        ),
      )
      .where(
        and(
          eq(agentTeamManagedInputs.id, inputId),
          eq(agentTeamTaskExecutions.threadId, threadId),
          eq(queuedTaskRuns.threadId, threadId),
          eq(queuedTaskRuns.state, "failed"),
          sql`${queuedTaskRuns.requestId} IS NOT NULL AND ${queuedTaskRuns.providerId} IS NOT NULL AND ${queuedTaskRuns.turnId} IS NOT NULL`,
          eq(queuedTaskRuns.providerId, threads.providerId),
          sql`${queuedTaskRuns.providerSessionId} IS ${threads.providerSessionId}`,
          isNull(threads.deletedAt),
          isNull(threads.archivedAt),
          eq(agentTeamManagedInputs.taskGeneration, agentTeamTasks.generation),
          eq(
            agentTeamManagedInputs.requestGeneration,
            agentTeamRequests.generation,
          ),
          eq(
            agentTeamTaskExecutions.taskGeneration,
            agentTeamManagedInputs.taskGeneration,
          ),
          eq(
            agentTeamTaskExecutions.requestGeneration,
            agentTeamManagedInputs.requestGeneration,
          ),
          isNull(agentTeamTaskExecutions.stopRequestedAt),
        ),
      )
      .get() !== undefined
  );
}
function threadQuiescent(
  db: DbQueryConnection,
  threadId: string,
  admittedQueueId?: string,
  terminalFailureInputId?: string,
  confirmedStoppedFailure = false,
): boolean {
  const thread = getThread(db, threadId);
  return (
    thread !== null &&
    (["idle", "pending"].includes(thread.status) ||
      (thread.status === "error" &&
        terminalFailureInputId !== undefined &&
        (exactFailedManagedInput(db, threadId, terminalFailureInputId) ||
          (confirmedStoppedFailure && thread.deletedAt === null && thread.archivedAt === null)))) &&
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
type FanoutColdIssuedProof = {
  decisionId: string;
  inputId: string;
  executionId: string;
  threadId: string;
};

function requireFanoutColdIssuedProof(
  db: DbQueryConnection,
  decision: Decision,
  input: typeof agentTeamManagedInputs.$inferSelect,
  execution: typeof agentTeamTaskExecutions.$inferSelect,
  run: typeof queuedTaskRuns.$inferSelect,
  requestId: ClientTurnRequestId,
  source: ProviderSessionSource,
): FanoutColdIssuedProof | null {
  const thread = getThread(db, execution.threadId);
  if (thread?.status !== "starting" || decision.kind !== "result-edge" || decision.targetKind !== "stage") return null;
  const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
  if (
    decision.kind !== "result-edge" || decision.targetKind !== "stage" ||
    decision.state !== "bound" || decision.capacityState !== "dormant" ||
    decision.targetThreadId !== thread.id || decision.targetTaskId !== execution.taskId ||
    decision.targetInputId !== input.id || decision.targetQueuedMessageId !== input.queuedMessageId ||
    input.kind !== "initial" || input.executionId !== execution.id ||
    getQueuedThreadMessage(db, input.queuedMessageId) !== null ||
    lease.admission !== null || lease.stop !== null || lease.intent.kind !== "stage" ||
    lease.binding.inputId !== input.id || lease.binding.executionId !== execution.id ||
    lease.binding.queuedMessageId !== input.queuedMessageId ||
    run.threadId !== thread.id || run.queuedMessageId !== input.queuedMessageId ||
    run.state !== "running" || run.originalRequestId !== requestId || run.requestId !== requestId ||
    run.turnId !== null || run.providerId !== source.providerId || run.providerSessionId !== source.providerSessionId ||
    thread.providerId !== source.providerId || thread.providerSessionId !== source.providerSessionId
  )
    throw new AgentTeamStateError("conflict", "Cold fanout admission has no exact initial request-issued tuple");
  requireGraphInputLeaf(db, input.id, execution.id);
  const requestEvents = db.select().from(events).where(and(
    eq(events.threadId, thread.id), eq(events.type, "client/turn/requested"),
    sql`json_extract(${events.data}, '$.requestId') = ${requestId}`,
  )).limit(2).all();
  const latest = db.select({ sequence: events.sequence }).from(events).where(and(
    eq(events.threadId, thread.id), eq(events.type, "client/turn/requested"),
  )).orderBy(desc(events.sequence)).get();
  const event = requestEvents[0];
  if (
    requestEvents.length !== 1 || event === undefined || latest?.sequence !== event.sequence ||
    event.scopeKind !== "thread" || event.turnId !== null || event.environmentId !== thread.environmentId ||
    event.providerId !== source.providerId || event.providerSessionId !== source.providerSessionId
  )
    throw new AgentTeamStateError("conflict", "Cold fanout admission has no exact current native-start event");
  let eventData: unknown;
  let startupData: unknown;
  try {
    eventData = JSON.parse(event.data);
    startupData = thread.startupContext === null ? null : JSON.parse(thread.startupContext);
  } catch {
    throw new AgentTeamStateError("conflict", "Cold fanout native-start proof is malformed");
  }
  const native = turnRequestEventDataSchema.safeParse(eventData);
  const startup = z.object({
    kind: z.literal("provisioning"),
    request: z.object({
      clientRequestId: clientTurnRequestIdSchema,
      environmentIntent: threadProvisionEnvironmentIntentSchema,
      fork: z.null(), input: promptInputSchema.array(), execution: resolvedThreadExecutionOptionsSchema,
      inputGroups: z.undefined().optional(),
      initiator: turnRequestEventDataSchema.shape.initiator,
      clientLanguage: turnRequestEventDataSchema.shape.clientLanguage,
      seedWithoutRun: z.literal(false),
    }),
    state: z.object({
      provisioningId: z.string().min(1), environmentId: z.null(),
      provisionEventSequence: z.null(), workspaceReadyEventSequence: z.null(),
    }),
  }).safeParse(startupData);
  if (!native.success || !startup.success)
    throw new AgentTeamStateError("conflict", "Cold fanout native-start proof is malformed");
  const nativeExecution = resolvedThreadExecutionOptionsSchema.safeParse(native.data.execution);
  if (!nativeExecution.success)
    throw new AgentTeamStateError("conflict", "Cold fanout native-start execution is not current");
  const queuedHash = (content: typeof native.data.input, resolved: typeof startup.data.request.execution) =>
    hashAgentTeamQueuedExecution({ ...resolved, providerId: source.providerId, providerSwitchPolicy: "manual", content });
  if (
    native.data.requestId !== requestId || native.data.source !== "spawn" ||
    native.data.target.kind !== "thread-start" || native.data.request.method !== "thread/start" ||
    native.data.retryOfRequestId !== undefined || native.data.retryAttempt !== undefined ||
    native.data.inputGroups !== undefined || native.data.senderThreadId !== null ||
    native.data.systemMessageKind !== undefined || native.data.systemMessageSubject !== undefined ||
    startup.data.request.clientRequestId !== requestId ||
    startup.data.request.initiator !== native.data.initiator ||
    (startup.data.request.clientLanguage ?? null) !== (native.data.clientLanguage ?? null) ||
    startup.data.request.environmentIntent.type !== "reuse" ||
    startup.data.request.environmentIntent.environmentId !== thread.environmentId ||
    queuedHash(native.data.input, nativeExecution.data) !== input.queuedContentHash ||
    queuedHash(startup.data.request.input, startup.data.request.execution) !== input.queuedContentHash
  )
    throw new AgentTeamStateError("conflict", "Cold fanout native-start proof differs from its frozen managed input");
  return { decisionId: decision.id, inputId: input.id, executionId: execution.id, threadId: thread.id };
}

export function requireAgentTeamControllerDecisionForMaterialization(
  db: DbQueryConnection,
  args: { decisionId: string; now: number },
) {
  return requireControllerDecisionForPhase(db, args, null);
}
function requireControllerDecisionForPhase(
  db: DbQueryConnection,
  args: { decisionId: string; now: number },
  coldIssued: FanoutColdIssuedProof | null,
) {
  const decision = getDecision(db, args.decisionId);
  if (isRegionScope(db, decision.scopeId) &&
    decision.kind !== "bootstrap" && decision.kind !== "controller-dispatch") return requireRegionDecision(db, decision, args.now);
  if (decision.kind === "review")
    return requireControllerReviewDecision(db, decision, args.now);
  if (decision.kind === "result-edge" || decision.kind === "finalize")
    return requireControllerOutcomeDecision(db, decision, args.now, coldIssued);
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
  const workspace = requireAgentTeamWorkspace(db, request, role.id);
  const target = getThread(db, decision.targetThreadId);
  if (target !== null) {
    const parent =
      decision.targetKind === "control"
        ? request.originThreadId
        : scope.controlThreadId;
    const lifetime = parent;
    if (
      target.projectId !== request.projectId ||
      target.environmentId !== workspace.environmentId ||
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
          workspace.environmentId!,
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
      : stageInstructions(compiled, {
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
    environmentId: workspace.environmentId!,
    hostId: workspace.hostId!,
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
  if (scope.compilerVersion === "controller-fanout-v1" || scope.compilerVersion === "controller-regions-v1")
    return { decision: getDecision(tx, decision.id), created: false };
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
    decision.capacityState !==
      ((context.scope.compilerVersion === "controller-fanout-v1" || context.scope.compilerVersion === "controller-regions-v1")
        ? "dormant"
        : "held") ||
    input.id !== decision.targetQueuedMessageId ||
    input.threadId !== decision.targetThreadId ||
    input.target !== undefined ||
    input.providerId !== role.providerId ||
    input.providerSessionId !==
      (decision.targetKind === "control" && decision.kind !== "bootstrap"
        ? getThread(tx, decision.targetThreadId)?.providerSessionId
        : null) ||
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
      capacityState:
        (scope.compilerVersion === "controller-fanout-v1" || scope.compilerVersion === "controller-regions-v1") ? "dormant" : "held",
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
        controlTurnCount:
          scope.controlTurnCount +
          (scope.compilerVersion === "controller-fanout-v1" ? 0 : 1),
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
  if (scope.compilerVersion === "controller-fanout-v1")
    bindFanoutAdmissionLeaseInTransaction(tx, decision.id, input, args.now);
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
  return requireControllerStageTaskContext(db, taskId, now, null);
}
function requireControllerStageTaskContext(
  db: DbQueryConnection,
  taskId: string,
  now: number,
  coldIssued: FanoutColdIssuedProof | null,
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
  requireControllerDecisionForPhase(db, { decisionId: decision.id, now }, coldIssued);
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
  const instructions = stageInstructions(context.compiled, {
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
  if (isRegionScope(tx, disposition.scopeId))
    return assertRegionManagedInput(tx, inputId, disposition);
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
      context.compiled.version === "controller-fanout-v1" &&
      disposition.kind === "stage" &&
      context.decision.capacityState !== "held"
    ) {
      requireFanoutQueuedLease(tx, context.decision, chain.input);
      return;
    }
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
    context.scope.compilerVersion === "controller-fanout-v1" &&
    context.decision.capacityState !== "held"
  )
    requireFanoutQueuedLease(tx, context.decision, input);
  if (
    context.decision.state !== "bound" ||
    context.decision.targetInputId !== input.id ||
    (context.decision.capacityState !== "held" &&
      context.scope.compilerVersion !== "controller-fanout-v1") ||
    (context.decision.targetKind === "control" &&
      (context.scope.currentControlInputId !== input.id ||
        context.scope.waitEpoch !== context.decision.waitEpoch ||
        context.scope.phase !==
          (disposition.kind === "controller-finalize"
            ? "finalizing"
            : "active")))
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
  const rawStop = decision?.branchRootDecisionId == null ? null : getDecision(tx, decision.branchRootDecisionId).branchState?.stop;
  if (rawStop != null && rawStop.reviewStopOperationId === null)
    return reconcileAgentTeamControllerRawBranchStopInTransaction(tx, { taskId: selectedExecution.taskId, now: args.now });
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
    !threadQuiescent(tx, execution.threadId, undefined, input.id)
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
  if (
    disposition?.kind === "controller-review" ||
    disposition?.kind === "controller-finalize"
  )
    return reconcileControllerReviewOrFinalize(
      tx,
      args.inputId,
      disposition,
      args.now,
    );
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
  if (disposition?.kind === "stage") {
    const result = getAgentTeamResultByInput(tx, args.inputId);
    if (
      result !== null &&
      ["succeeded", "failed"].includes(result.terminalState)
    ) {
      try {
        const review = reserveAgentTeamControllerReviewInTransaction(tx, {
          resultId: result.id,
          now: args.now,
        });
        return {
          handled: true,
          decisionIds:
            review.decision.state === "reserved" &&
            (review.decision.branchProvenance?.kind !== "fork-member" ||
              parseAgentTeamFanoutScopeState(
                review.scope.fanoutState,
                "controller-fanout-v1",
              ).tokens.some(
                (token) =>
                  token.spec.kind === "review" &&
                  token.state === "reserved" &&
                  token.binding?.kind === "decision" &&
                  token.binding.controlDecisionId === review.decision.id,
              ))
              ? [review.decision.id]
              : [],
          wakeThreadIds: [],
        };
      } catch (error) {
        if (!(error instanceof AgentTeamStateError) || error.code !== "stopped")
          throw error;
        return { handled: true, decisionIds: [], wakeThreadIds: [] };
      }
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
            "review",
            "result-edge",
            "finalize",
          ]),
          sql`(${agentTeamGraphScopes.phase} NOT IN ('closed','cancel_pending','finalizing') OR (${agentTeamGraphScopes.phase} = 'finalizing' AND ${agentTeamGraphDecisions.kind} = 'finalize'))`,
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
      capacityState: sql`CASE WHEN EXISTS (SELECT 1 FROM agent_team_managed_inputs input JOIN queued_task_runs run ON run.queued_message_id = input.queued_message_id JOIN agent_team_task_executions execution ON execution.id = input.execution_id WHERE input.id = ${agentTeamGraphDecisions.targetInputId} AND (${agentTeamGraphDecisions.targetKind} = 'stage' OR input.id = ${scope.currentControlInputId}) AND run.request_id IS NOT NULL AND execution.stop_requested_at IS NOT NULL AND execution.stop_settled_at IS NULL) THEN 'held' ELSE ${agentTeamGraphDecisions.capacityState} END`,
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
      (${agentTeamGraphDecisions.state} = 'reserved' AND ${agentTeamGraphDecisions.targetInputId} IS NULL AND (${agentTeamGraphScopes.phase} NOT IN ('cancel_pending','closed','finalizing') OR (${agentTeamGraphScopes.phase} = 'finalizing' AND ${agentTeamGraphDecisions.kind} = 'finalize')) AND ${agentTeamGraphDecisions.cancelEpoch} = ${agentTeamGraphScopes.cancelEpoch} AND ${agentTeamGraphDecisions.waitEpoch} = ${agentTeamGraphScopes.waitEpoch} AND ${agentTeamGraphScopes.requestGeneration} = ${agentTeamRequests.generation} AND ${agentTeamGraphDecisions.targetTaskGeneration} = ${agentTeamTasks.generation})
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

function requireControllerRawStageResult(
  db: DbQueryConnection,
  resultId: string,
  now: number,
  allowFinalizing = false,
) {
  const context = loadControllerRawStageResult(
    db,
    resultId,
    now,
    allowFinalizing,
  );
  if (
    context.compiled.version === "controller-fanout-v1" &&
    context.stageDecision.kind === "result-edge"
  )
    requireFanoutStageBranch(db, context, context.stageDecision, resultId);
  return context;
}
function requireFanoutIssuedReviewSource(
  db: DbQueryConnection,
  decision: Decision,
  now: number,
) {
  if (decision.sourceResultId === null || decision.targetInputId === null)
    throw new AgentTeamStateError(
      "conflict",
      "Issued fanout review has no exact bound raw source",
    );
  const context = loadControllerRawStageResult(
    db,
    decision.sourceResultId,
    now,
  );
  const input = getAgentTeamManagedInput(db, decision.targetInputId);
  if (
    context.compiled.version !== "controller-fanout-v1" ||
    input === null ||
    input.kind !== "child-results" ||
    input.resultIds.length !== 1 ||
    input.resultIds[0] !== context.result.id ||
    input.cancellationIds.length !== 0 ||
    decision.sourceInputId !== context.input.id ||
    decision.sourceHash !== reviewSourceHash(context) ||
    decision.branchRootDecisionId !==
      context.stageDecision.branchRootDecisionId ||
    hashAgentTeamGraphPayload(decision.branchProvenance) !==
      hashAgentTeamGraphPayload(context.stageDecision.branchProvenance) ||
    context.stageDecision.capacityState !== "released" ||
    !threadQuiescent(
      db,
      context.execution.threadId,
      undefined,
      context.input.id,
    )
  )
    throw new AgentTeamStateError(
      "conflict",
      "Issued fanout review lost its exact settled raw and branch source",
    );
  return context;
}
function loadControllerRawStageResult(
  db: DbQueryConnection,
  resultId: string,
  now: number,
  allowFinalizing = false,
) {
  const result = db
    .select()
    .from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, resultId))
    .get();
  if (result === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Graph raw result is unavailable",
    );
  const input = getAgentTeamManagedInput(db, result.inputId);
  if (input === null)
    throw new AgentTeamStateError(
      "conflict",
      "Graph raw result input is unavailable",
    );
  const chain = requireAgentTeamControllerManagedInputChain(db, input.id);
  const decision = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.targetTaskId, result.taskId),
        eq(agentTeamGraphDecisions.targetKind, "stage"),
      ),
    )
    .get();
  if (decision === undefined)
    throw new AgentTeamStateError(
      "invalid",
      "Only a compiled top-level stage raw result can produce a controller review",
    );
  const context = requireScopeWork(db, decision.scopeId, now, allowFinalizing);
  const { scope } = context;
  const task = getAgentTeamTask(db, result.taskId);
  const run = db
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
    .get();
  if (
    task === null ||
    run === undefined ||
    task.parentTaskId !== scope.ownerTaskId ||
    task.requestId !== context.request.id ||
    task.generation !== result.taskGeneration ||
    result.requestGeneration !== scope.requestGeneration ||
    chain.initial.id !== decision.targetInputId ||
    chain.execution.taskId !== task.id ||
    chain.execution.threadId !== decision.targetThreadId ||
    decision.state !== "bound" ||
    decision.requestGeneration !== scope.requestGeneration ||
    decision.ownerGeneration !== scope.ownerGeneration ||
    decision.cancelEpoch !== scope.cancelEpoch ||
    decision.graphHash !== scope.graphHash ||
    decision.targetTaskGeneration !== task.generation ||
    decision.targetRoleHash !== targetRoleHash(context, task.roleId) ||
    run.threadId !== chain.execution.threadId ||
    run.requestId !== result.actualRequestId ||
    run.turnId !== result.turnId ||
    run.providerId !== result.providerId ||
    run.providerSessionId !== result.providerSessionId ||
    run.state !== result.terminalState ||
    !["succeeded", "failed"].includes(result.terminalState) ||
    chain.execution.stopRequestedAt !== null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph raw result differs from its exact compiled stage and native transport",
    );
  requireGraphInputLeaf(db, input.id, chain.execution.id);
  if (
    context.compiled.version === "controller-sequential-rework-v1" ||
    context.compiled.version === "controller-sequential-cycles-v1"
  )
    stageBranch(db, context, decision);
  return {
    ...context,
    result,
    input,
    execution: chain.execution,
    stage: task,
    stageDecision: decision,
    run,
  };
}
function requireFanoutProducingReviewOwnership(
  db: DbQueryConnection,
  producer: Decision,
  args: ControllerVerificationArgs,
) {
  const ownership = collectFanoutVerificationOwnership(db, args, {
    scopeId: producer.scopeId,
    decisionId: producer.id,
  });
  if (
    ownership === null ||
    ownership.reviewDecision.id !== producer.id ||
    ownership.reviewRun.state !== "succeeded" ||
    producer.capacityState !== "released" ||
    ownership.scope.waitEpoch < producer.waitEpoch ||
    ownership.scope.currentControlInputId === null
  )
    throw new AgentTeamStateError(
      "stopped",
      "Fork source has not retained its exact successful producing chief settlement",
    );
  requireFanoutReviewVisitAuthority(db, ownership);
  if (ownership.stage.id !== ownership.canonical.id) requireFanoutMemberConsumedReview(db, ownership);
  const { scope } = ownership;
  const currentInputId = scope.currentControlInputId;
  if (currentInputId === null)
    throw new AgentTeamStateError(
      "conflict",
      "Historical producing review lost its current chief anchor",
    );
  if (currentInputId === ownership.review.id) {
    if (
      !threadQuiescent(
        db,
        scope.controlThreadId,
        undefined,
        ownership.review.id,
      )
    )
      throw new AgentTeamStateError(
        "stopped",
        "Producing chief native transport is not yet quiescent",
      );
  } else {
    const current = getAgentTeamManagedInput(db, currentInputId);
    const decisions = db
      .select()
      .from(agentTeamGraphDecisions)
      .where(
        and(
          eq(agentTeamGraphDecisions.scopeId, scope.id),
          eq(agentTeamGraphDecisions.targetInputId, currentInputId),
        ),
      )
      .limit(2)
      .all();
    const successor = decisions[0];
    if (
      current === null ||
      decisions.length !== 1 ||
      successor === undefined ||
      successor.kind !== "review" ||
      successor.targetKind !== "control" ||
      successor.state !== "bound" ||
      successor.targetThreadId !== scope.controlThreadId ||
      successor.targetTaskId !== scope.ownerTaskId ||
      successor.targetTaskGeneration !== scope.ownerGeneration ||
      successor.requestGeneration !== scope.requestGeneration ||
      successor.ownerGeneration !== scope.ownerGeneration ||
      successor.cancelEpoch !== scope.cancelEpoch ||
      successor.graphHash !== scope.graphHash ||
      (successor.waitEpoch !== scope.waitEpoch &&
        !hasExactBranchStopPendingAnchor(db, ownership, successor) &&
        !hasExactSettledMemberPendingAnchor(db, ownership, successor, current) &&
        !hasExactReworkPendingAnchor(db, ownership, successor, current)) ||
      successor.waitEpoch <= producer.waitEpoch ||
      successor.targetQueuedMessageId !== current.queuedMessageId ||
      current.executionId !== ownership.reviewExecution.id ||
      current.taskGeneration !== scope.ownerGeneration ||
      current.requestGeneration !== scope.requestGeneration ||
      successor.payloadHash !== hashAgentTeamGraphPayload(successor.input) ||
      successor.targetRoleHash !==
        targetRoleHash(ownership, ownership.compiled.controller.roleId)
    )
      throw new AgentTeamStateError(
        "conflict",
        "Historical fork producer has no exact later same-chief control anchor",
      );
    requireGraphInputLeaf(db, current.id, current.executionId);
  }
  return ownership;
}
function requireSelectedFanoutReview(
  db: DbQueryConnection,
  context: ReturnType<typeof requireControllerRawStageResult>,
  decision: Decision,
) {
  const { stageDecision } = context;
  const branch = requireFanoutStageBranch(db, context, stageDecision, context.result.id);
  return requireSelectedFanoutReviewToken(context, decision, branch);
}
function requireSelectedFanoutReviewToken(
  context: ReturnType<typeof requireControllerRawStageResult>,
  decision: Decision,
  branch: ReturnType<typeof requireFanoutStageBranch>,
): string {
  const { scope, stageDecision } = context;
  const state = parseAgentTeamFanoutScopeState(
    scope.fanoutState,
    "controller-fanout-v1",
  );
  const token = state.tokens.find(
    (item) =>
      item.spec.kind === "review" &&
      item.spec.stageDecisionId === stageDecision.id,
  );
  if (
    token === undefined ||
    token.spec.kind !== "review" ||
    token.spec.branchRootDecisionId !== branch.root.id ||
    token.spec.branchEpoch !== branch.rootMetadata.state!.branchCancelEpoch ||
    decision.branchRootDecisionId !== branch.root.id ||
    hashAgentTeamGraphPayload(decision.branchProvenance) !==
      hashAgentTeamGraphPayload(stageDecision.branchProvenance) ||
    decision.waitEpoch !== scope.waitEpoch ||
    decision.readyOrdinal === null ||
    scope.currentControlInputId === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout review does not own its exact selected branch and epoch",
    );
  if (decision.targetInputId === null) {
    if (
      scope.phase !== "blocked" ||
      token.state !== "reserved" ||
      token.binding?.kind !== "decision" ||
      token.binding.controlDecisionId !== decision.id
    )
      throw new AgentTeamStateError(
        "stopped",
        "Pending fanout review has no exact selected control-token binding",
      );
  } else if (
    scope.currentControlInputId !== decision.targetInputId ||
    (token.state === "reserved"
      ? token.binding?.kind !== "input" ||
        token.binding.controlDecisionId !== decision.id ||
        token.binding.inputId !== decision.targetInputId ||
        token.binding.queuedMessageId !== decision.targetQueuedMessageId
      : token.state !== "consumed" ||
        token.admission.kind !== "control" ||
        token.admission.controlDecisionId !== decision.id ||
        token.admission.inputId !== decision.targetInputId ||
        token.admission.queuedMessageId !== decision.targetQueuedMessageId)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Bound fanout review lost its exact owned input token",
    );
  return scope.currentControlInputId;
}
function activatePendingControllerReviewInTransaction(
  tx: DbTransaction,
  args: { scopeId: string; now: number },
): { decision: Decision | null; created: boolean } {
  const context = requireScopeWork(tx, args.scopeId, args.now);
  const { scope } = context;
  if (
    context.compiled.version !== "controller-fanout-v1" ||
    scope.phase !== "blocked" ||
    scope.currentControlInputId === null
  )
    return { decision: null, created: false };
  const current = getAgentTeamManagedInput(tx, scope.currentControlInputId);
  const previous = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.targetInputId, scope.currentControlInputId),
      ),
    )
    .limit(2)
    .all();
  const currentDecision = previous[0];
  const stopAnchor = currentDecision === undefined ? null : settledBranchReviewStopAnchor(tx, currentDecision);
  const producer = stopAnchor?.fork ?? currentDecision;
  if (
    current === null ||
    previous.length !== 1 ||
    producer === undefined ||
    producer.kind !== "review" ||
    producer.reviewFanoutDisposition === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Pending activation has no exact completed current chief producer",
    );
  const stored = getAgentTeamFanoutReviewHashes(
    producer.reviewFanoutDisposition,
  );
  const source = tx
    .select()
    .from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, stored.receipt.sourceResultId))
    .get();
  if (source === undefined || source.evidence === null)
    throw new AgentTeamStateError(
      "conflict",
      "Pending activation lost its verified producing source",
    );
  const verification: ControllerVerificationArgs = {
    resultId: source.id,
    verdict: stored.receipt.verdict,
    ...(stored.receipt.verdict === "accepted"
      ? { outcome: stored.receipt.trigger }
      : {}),
    evidence: source.evidence,
    verifier: { kind: "managed-input", inputId: producer.targetInputId! },
  };
  const ownership = requireFanoutProducingReviewOwnership(
    tx,
    producer,
    verification,
  );
  const receipt = requireCommittedFanoutReceipt(tx, ownership, verification);
  if (receipt.receipt.kind !== "rework-reserved" &&
    forkReceiptForSettledFanoutAnchor(tx, ownership, receipt.receipt) === null)
    return { decision: null, created: false };
  const { state } = requireFanoutLedger(tx, ownership);
  const selectedTokens = state.tokens.filter(
    (token) => token.state === "reserved" && token.binding?.kind === "decision",
  );
  if (selectedTokens.length > 1)
    throw new AgentTeamStateError(
      "conflict",
      "Multiple pending reviews claim the serial chief activation",
    );
  const selectedToken = selectedTokens[0];
  if (selectedToken !== undefined) {
    if (
      selectedToken.state !== "reserved" ||
      selectedToken.binding?.kind !== "decision"
    )
      throw new AgentTeamStateError(
        "conflict",
        "Selected pending token changed binding",
      );
    const selected = getDecision(tx, selectedToken.binding.controlDecisionId);
    if (selected.sourceResultId === null)
      throw new AgentTeamStateError(
        "conflict",
        "Selected pending review lost its source",
      );
    const raw = requireControllerRawStageResult(
      tx,
      selected.sourceResultId,
      args.now,
    );
    requireSelectedFanoutReview(tx, raw, selected);
    return { decision: selected, created: false };
  }
  const heldControl = tx
    .select({ id: agentTeamGraphDecisions.id })
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.targetKind, "control"),
        eq(agentTeamGraphDecisions.capacityState, "held"),
      ),
    )
    .limit(1)
    .get();
  if (heldControl !== undefined)
    throw new AgentTeamStateError(
      "stopped",
      "Pending review cannot activate while a chief native lease remains held",
    );
  const bound = context.definition.limits.maxTasks;
  const pending = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.kind, "review"),
        eq(agentTeamGraphDecisions.state, "reserved"),
        isNull(agentTeamGraphDecisions.targetInputId),
        sql`${agentTeamGraphDecisions.readyOrdinal} IS NOT NULL`,
        sql`${agentTeamGraphDecisions.branchRootDecisionId} IS NOT NULL`,
      ),
    )
    .orderBy(agentTeamGraphDecisions.readyOrdinal, agentTeamGraphDecisions.id)
    .limit(bound + 1)
    .all();
  if (pending.length > bound)
    throw new AgentTeamStateError(
      "conflict",
      "Pending review facts exceed accepted task cardinality",
    );
  const selected = pending[0];
  if (selected === undefined) return { decision: null, created: false };
  if (
    selected.sourceResultId === null ||
    selected.readyOrdinal === null ||
    selected.admissionLease !== null ||
    selected.capacityState !== "dormant"
  )
    throw new AgentTeamStateError(
      "conflict",
      "Pending review is not an unbound dormant raw fact",
    );
  const raw = requireControllerRawStageResult(
    tx,
    selected.sourceResultId,
    args.now,
  );
  const replay = reservePendingControllerReviewInTransaction(tx, raw, args.now);
  if (replay.created || replay.decision.id !== selected.id)
    throw new AgentTeamStateError(
      "conflict",
      "Pending selection changed its exact immutable raw fact",
    );
  const token = state.tokens.find(
    (item) =>
      item.spec.kind === "review" &&
      item.spec.stageDecisionId === raw.stageDecision.id,
  );
  if (
    token === undefined ||
    token.state !== "reserved" ||
    token.spec.kind !== "review" ||
    token.binding !== null ||
    token.spec.branchRootDecisionId !== selected.branchRootDecisionId ||
    token.spec.branchEpoch !==
      parseAgentTeamFanoutBranchMetadata(raw.stageDecision).provenance
        .capturedBranchCancelEpoch
  )
    throw new AgentTeamStateError(
      "conflict",
      "Pending review has no unspent exact owned control hold",
    );
  const heldStages = tx
    .select({ value: count() })
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.targetKind, "stage"),
        eq(agentTeamGraphDecisions.capacityState, "held"),
      ),
    )
    .get()!.value;
  if (
    state.fairness.controlPreferenceUsed &&
    heldStages < context.definition.execution.graph.limits.maxConcurrentStages
  ) {
    const olderStages = tx
      .select()
      .from(agentTeamGraphDecisions)
      .where(
        and(
          eq(agentTeamGraphDecisions.scopeId, scope.id),
          eq(agentTeamGraphDecisions.targetKind, "stage"),
          inArray(agentTeamGraphDecisions.state, ["reserved", "bound"]),
          eq(agentTeamGraphDecisions.capacityState, "dormant"),
          sql`${agentTeamGraphDecisions.readyOrdinal} < ${selected.readyOrdinal}`,
        ),
      )
      .orderBy(agentTeamGraphDecisions.readyOrdinal, agentTeamGraphDecisions.id)
      .limit(bound + 1)
      .all();
    if (olderStages.length > bound)
      throw new AgentTeamStateError(
        "conflict",
        "Fairness candidates exceed accepted task cardinality",
      );
    for (const stage of olderStages) {
      try {
        requireAgentTeamControllerDecisionForMaterialization(tx, {
          decisionId: stage.id,
          now: args.now,
        });
        if (stage.state === "reserved")
          return { decision: null, created: false };
        const run =
          stage.targetQueuedMessageId === null
            ? undefined
            : tx
                .select()
                .from(queuedTaskRuns)
                .where(
                  eq(
                    queuedTaskRuns.queuedMessageId,
                    stage.targetQueuedMessageId,
                  ),
                )
                .get();
        if (run?.state === "queued" && run.originalRequestId === null)
          return { decision: null, created: false };
      } catch (error) {
        if (
          !(error instanceof AgentTeamStateError) ||
          !["stopped", "not_found"].includes(error.code)
        )
          throw error;
      }
    }
  }
  const next = {
    ...state,
    revision: state.revision + 1,
    tokens: state.tokens.map((item) =>
      item.spec.tokenKey === token.spec.tokenKey
        ? {
            spec: item.spec,
            state: "reserved" as const,
            binding: {
              kind: "decision" as const,
              controlDecisionId: selected.id,
            },
          }
        : item,
    ),
  };
  parseAgentTeamFanoutScopeState(next, "controller-fanout-v1");
  const picked = tx
    .update(agentTeamGraphDecisions)
    .set({ waitEpoch: scope.waitEpoch + 1, updatedAt: args.now })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, selected.id),
        eq(agentTeamGraphDecisions.waitEpoch, selected.waitEpoch),
        eq(agentTeamGraphDecisions.state, "reserved"),
        isNull(agentTeamGraphDecisions.targetInputId),
        eq(agentTeamGraphDecisions.sourceHash, selected.sourceHash!),
        eq(agentTeamGraphDecisions.readyOrdinal, selected.readyOrdinal),
      ),
    )
    .run().changes;
  const changed = tx
    .update(agentTeamGraphScopes)
    .set({
      waitEpoch: scope.waitEpoch + 1,
      fanoutState: next,
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
        eq(agentTeamGraphScopes.currentControlInputId, current.id),
        eq(agentTeamGraphScopes.requestGeneration, scope.requestGeneration),
        eq(agentTeamGraphScopes.ownerGeneration, scope.ownerGeneration),
        eq(agentTeamGraphScopes.phase, "blocked"),
        sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(scope.fanoutState)}`,
      ),
    )
    .run().changes;
  if (picked !== 1 || changed !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Pending activation lost its single chief epoch and owned token CAS",
    );
  return { decision: getDecision(tx, selected.id), created: true };
}

export function hasPendingAgentTeamControllerRawBranchNativeStop(db: DbQueryConnection, threadId: string): boolean {
  if (pendingRegionNativeStop(db, threadId)) return true;
  const stages = db.select({ stage: agentTeamGraphDecisions }).from(agentTeamGraphDecisions)
    .innerJoin(agentTeamGraphScopes, eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId))
    .where(and(eq(agentTeamGraphDecisions.targetThreadId, threadId),
      eq(agentTeamGraphDecisions.targetKind, "stage"), eq(agentTeamGraphScopes.compilerVersion, "controller-fanout-v1"),
      isNull(agentTeamGraphScopes.closedAt), notInArray(agentTeamGraphScopes.phase, ["closed", "cancel_pending"])))
    .limit(2).all();
  if (stages.length !== 1) return false;
  const stage = stages[0]!.stage;
  const stop = stage.branchRootDecisionId === null ? null : getDecision(db, stage.branchRootDecisionId).branchState?.stop;
  if (stop == null || stop.reviewStopOperationId !== null || stop.state !== "requested") return false;
  const authority = rawBranchStopAuthority(db, stage, stop.operationId, stop.requestedAt, stop.retiredBranchEpoch);
  if (authority.hash !== stop.sourceProofHash)
    throw new AgentTeamStateError("conflict", "Raw native Stop lost captured branch authority");
  if (authority.lease.admission === null) return false;
  const dispatch = authority.run.requestId === null ? undefined : db.select().from(threadRunDispatches)
    .where(and(eq(threadRunDispatches.requestId, authority.run.requestId), eq(threadRunDispatches.threadId, threadId))).get();
  return dispatch?.state !== "not-started";
}

function exactRawBranchTaskCancellation(db: DbQueryConnection, stage: Decision, task: Task, generation: number): boolean {
  if (task.status !== "cancelled" || task.generation !== generation + 1 || stage.branchRootDecisionId === null) return false;
  const stop = getDecision(db, stage.branchRootDecisionId).branchState?.stop;
  if (stop == null || stop.reviewStopOperationId !== null) return false;
  const authority = rawBranchStopAuthority(db, stage, stop.operationId, stop.requestedAt, stop.retiredBranchEpoch);
  if (authority.hash !== stop.sourceProofHash) return false;
  const cancellation = db.select().from(agentTeamTaskCancellations).where(and(
    eq(agentTeamTaskCancellations.taskId, task.id), eq(agentTeamTaskCancellations.taskGeneration, generation),
    eq(agentTeamTaskCancellations.cancelledGeneration, task.generation),
    eq(agentTeamTaskCancellations.requestGeneration, stage.requestGeneration),
    eq(agentTeamTaskCancellations.executionId, authority.execution.id),
  )).get();
  return cancellation !== undefined && authority.execution.stopRequestedAt !== null &&
    cancellation.stopRequestedAt === authority.execution.stopRequestedAt;
}

export function listAgentTeamControllerRawBranchStopWakeThreadIds(db: DbQueryConnection, taskId: string): string[] {
  const stage = db.select().from(agentTeamGraphDecisions).where(and(
    eq(agentTeamGraphDecisions.targetTaskId, taskId), eq(agentTeamGraphDecisions.targetKind, "stage"),
  )).get();
  if (stage?.branchRootDecisionId == null) return [];
  const stop = getDecision(db, stage.branchRootDecisionId).branchState?.stop;
  if (stop?.state !== "settled" || stop.reviewStopOperationId !== null) return [];
  const authority = rawBranchStopAuthority(db, stage, stop.operationId, stop.requestedAt, stop.retiredBranchEpoch);
  if (authority.hash !== stop.sourceProofHash) throw new AgentTeamStateError("conflict", "Raw Stop wake lost source authority");
  if (stage.branchProvenance?.kind !== "fork-member") return [];
  const fork = getAgentTeamFanoutReviewHashes(getDecision(db, stage.branchProvenance.forkReviewDecisionId).reviewFanoutDisposition).receipt;
  if (fork.kind !== "fork-reserved" || fork.membershipHash !== stage.branchProvenance.membershipHash)
    throw new AgentTeamStateError("conflict", "Raw Stop wake lost its immutable fork membership");
  return db.select({ threadId: agentTeamGraphDecisions.targetThreadId }).from(agentTeamGraphDecisions).where(and(
    eq(agentTeamGraphDecisions.scopeId, stage.scopeId), eq(agentTeamGraphDecisions.targetKind, "stage"),
    inArray(agentTeamGraphDecisions.id, fork.members.map((member) => member.targetDecisionId)),
    eq(agentTeamGraphDecisions.state, "bound"), eq(agentTeamGraphDecisions.capacityState, "dormant"),
  )).all().map((entry) => entry.threadId);
}

function rawBranchStopAuthority(db: DbQueryConnection, stage: Decision,
  operationId: string, requestedAt: number, retiredBranchEpoch: number) {
  const context = requireAgentTeamControllerScopeContext(db, stage.scopeId);
  const { scope } = context;
  const branch = parseAgentTeamFanoutBranchMetadata(stage);
  const root = getDecision(db, branch.rootDecisionId);
  const rootBranch = parseAgentTeamFanoutBranchMetadata(root);
  const input = stage.targetInputId === null ? null : getAgentTeamManagedInput(db, stage.targetInputId);
  const execution = input === null ? undefined : db.select().from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, input.executionId)).get();
  const run = input === null ? undefined : db.select().from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId)).get();
  const lease = parseAgentTeamFanoutAdmissionLease(stage.admissionLease);
  const state = parseAgentTeamFanoutScopeState(scope.fanoutState, "controller-fanout-v1");
  const token = state.tokens.find((entry) => entry.spec.kind === "review" && entry.spec.stageDecisionId === stage.id);
  if (context.compiled.version !== "controller-fanout-v1" || branch.provenance.kind !== "fork-member" ||
    rootBranch.state === null || root.scopeId !== scope.id || rootBranch.state.currentVisitDecisionId !== stage.id ||
    hashAgentTeamGraphPayload(root.branchProvenance) !== hashAgentTeamGraphPayload(stage.branchProvenance) ||
    stage.requestGeneration !== scope.requestGeneration || stage.ownerGeneration !== scope.ownerGeneration ||
    stage.cancelEpoch !== scope.cancelEpoch || stage.graphHash !== scope.graphHash ||
    root.requestGeneration !== scope.requestGeneration || root.ownerGeneration !== scope.ownerGeneration ||
    root.cancelEpoch !== scope.cancelEpoch || root.graphHash !== scope.graphHash ||
    stage.targetTaskId === scope.ownerTaskId || input === null || execution === undefined || run === undefined ||
    input.kind !== "initial" || input.queuedMessageId !== stage.targetQueuedMessageId ||
    input.taskGeneration !== stage.targetTaskGeneration || input.requestGeneration !== scope.requestGeneration ||
    execution.taskId !== stage.targetTaskId || execution.threadId !== stage.targetThreadId ||
    execution.taskGeneration !== stage.targetTaskGeneration || execution.requestGeneration !== scope.requestGeneration ||
    execution.queuedMessageId !== input.queuedMessageId || execution.queuedContentHash !== input.queuedContentHash ||
    hashAgentTeamGraphPayload(stage.input) !== stage.payloadHash ||
    run.threadId !== execution.threadId || lease.intent.kind !== "stage" ||
    lease.intent.decisionId !== stage.id || lease.intent.queuedMessageId !== stage.targetQueuedMessageId ||
    lease.intent.payloadHash !== stage.payloadHash || lease.intent.ownerSourceHash !== stage.sourceHash ||
    lease.intent.readyOrdinal !== stage.readyOrdinal || lease.binding.inputId !== input.id ||
    lease.binding.executionId !== execution.id || lease.binding.queuedMessageId !== input.queuedMessageId ||
    lease.intent.stageDecisionId !== stage.id || lease.intent.branchRootDecisionId !== root.id ||
    lease.intent.branchEpoch !== retiredBranchEpoch || lease.stop !== null ||
    token?.spec.kind !== "review" || token.spec.branchRootDecisionId !== root.id ||
    token.spec.branchEpoch !== retiredBranchEpoch || token.spec.scopeCancelEpoch !== scope.cancelEpoch)
    throw new AgentTeamStateError("conflict", "Raw branch Stop lost its exact source, binding or token");
  if (lease.admission === null ? run.requestId !== null || run.originalRequestId !== null ||
    run.providerId !== null || run.providerSessionId !== null || run.turnId !== null :
    lease.admission.kind !== "stage" || lease.admission.stageDecisionId !== stage.id ||
    lease.admission.inputId !== input.id || lease.admission.executionId !== execution.id ||
    lease.admission.originalRequestId !== run.originalRequestId || lease.admission.requestId !== run.requestId ||
    lease.admission.providerId !== run.providerId || lease.admission.providerSessionId !== run.providerSessionId)
    throw new AgentTeamStateError("conflict", "Raw branch Stop native admission identity changed");
  requireGraphInputLeaf(db, input.id, execution.id);
  const hash = hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-raw-branch-stop", version: 1, operationId, requestedAt, retiredBranchEpoch,
    scope: { id: scope.id, graphHash: scope.graphHash, compiledPlanHash: scope.compiledPlanHash,
      requestId: scope.requestId, requestGeneration: scope.requestGeneration, ownerTaskId: scope.ownerTaskId,
      ownerGeneration: scope.ownerGeneration, cancelEpoch: scope.cancelEpoch },
    stage: { id: stage.id, payloadHash: stage.payloadHash, sourceHash: stage.sourceHash,
      targetTaskId: stage.targetTaskId, targetThreadId: stage.targetThreadId,
      targetRoleId: stage.targetRoleId, targetRoleHash: stage.targetRoleHash,
      taskGeneration: stage.targetTaskGeneration, branchProvenance: stage.branchProvenance },
    input: { id: input.id, queuedMessageId: input.queuedMessageId, queuedContentHash: input.queuedContentHash,
      executionId: input.executionId, taskGeneration: input.taskGeneration, requestGeneration: input.requestGeneration },
    lease, tokenSpec: token.spec,
  });
  return { context, root, branch: rootBranch.state, input, execution, run, lease, state, token, hash };
}

export function prepareAgentTeamControllerRawBranchStopInTransaction(
  tx: DbTransaction, args: { taskId: string; operationId: string; now: number },
): boolean {
  requireNow(args.now);
  prepareRegionBranchStop(tx, args.taskId, args.now);
  const stages = tx.select({ stage: agentTeamGraphDecisions }).from(agentTeamGraphDecisions)
    .innerJoin(agentTeamGraphScopes, eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId))
    .where(and(eq(agentTeamGraphDecisions.targetTaskId, args.taskId),
      eq(agentTeamGraphDecisions.targetKind, "stage"),
      eq(agentTeamGraphScopes.compilerVersion, "controller-fanout-v1"),
      isNull(agentTeamGraphScopes.closedAt))).limit(2).all();
  if (stages.length === 0) return false;
  if (stages.length !== 1) throw new AgentTeamStateError("conflict", "Raw branch Stop has ambiguous visits");
  const stage = stages[0]!.stage;
  if (stage.branchProvenance?.kind !== "fork-member" || stage.branchRootDecisionId === null) return false;
  const root = getDecision(tx, stage.branchRootDecisionId);
  const prior = root.branchState?.stop;
  if (prior !== null && prior !== undefined) {
    if (prior.reviewStopOperationId !== null) return false;
    const authority = rawBranchStopAuthority(tx, stage, prior.operationId, prior.requestedAt, prior.retiredBranchEpoch);
    if (authority.hash !== prior.sourceProofHash)
      throw new AgentTeamStateError("conflict", "Raw branch Stop cannot recapture its source");
    return true;
  }
  const context = requireScopeWork(tx, stage.scopeId, args.now);
  const live = requireFanoutStageBranch(tx, context, stage);
  if (stage.state !== "bound" || live.rootMetadata.state?.phase !== "open")
    throw new AgentTeamStateError("stopped", "Raw branch Stop requires the exact current worker visit");
  const branch = live.rootMetadata.state;
  const authority = rawBranchStopAuthority(tx, stage, args.operationId, args.now, branch.branchCancelEpoch);
  if (authority.token.state !== "reserved" || authority.token.binding?.kind === "input")
    throw new AgentTeamStateError("stopped", "Raw branch Stop cannot supersede an issued chief review");
  if (authority.token.binding !== null) {
    const review = getDecision(tx, authority.token.binding.controlDecisionId);
    if (review.state !== "reserved" || review.targetInputId !== null || review.capacityState !== "dormant")
      throw new AgentTeamStateError("conflict", "Raw branch Stop pending review ownership changed");
    tx.update(agentTeamGraphDecisions).set({ state: "cancelled", capacityState: "released", updatedAt: args.now })
      .where(eq(agentTeamGraphDecisions.id, review.id)).run();
  }
  const stop = { version: 1 as const, purpose: "graph-branch" as const, operationId: args.operationId,
    branchRootDecisionId: root.id, retiredBranchEpoch: branch.branchCancelEpoch,
    newBranchEpoch: branch.branchCancelEpoch + 1, sourceProofHash: authority.hash,
    targetVisitDecisionIds: [stage.id], reviewStopOperationId: null, requestedAt: args.now, state: "requested" as const };
  const failure = { version: 1 as const, reason: "branch-cancelled" as const, sourceDecisionId: stage.id,
    sourceInputId: authority.input.id, sourceProofHash: authority.hash, branchRootDecisionId: root.id,
    scopeCancelEpoch: context.scope.cancelEpoch, branchEpoch: stop.newBranchEpoch, decidedAt: args.now };
  const nextBranch = { ...branch, revision: branch.revision + 1, branchCancelEpoch: stop.newBranchEpoch,
    phase: "cancel-pending" as const, stop, failure };
  parseAgentTeamFanoutBranchMetadata({ ...root, branchState: nextBranch });
  const nextState = parseAgentTeamFanoutScopeState({ ...authority.state, revision: authority.state.revision + 1,
    aggregateFailure: authority.state.aggregateFailure ?? failure }, "controller-fanout-v1");
  tx.update(agentTeamGraphDecisions).set({ state: "cancel_pending", updatedAt: args.now })
    .where(eq(agentTeamGraphDecisions.id, stage.id)).run();
  const retired = tx.update(agentTeamGraphDecisions).set({ branchState: nextBranch, updatedAt: args.now }).where(and(
    eq(agentTeamGraphDecisions.id, root.id), sql`${agentTeamGraphDecisions.branchState} = ${JSON.stringify(root.branchState)}`,
  )).run().changes;
  const fenced = tx.update(agentTeamGraphScopes).set({ fanoutState: nextState, updatedAt: args.now }).where(and(
    eq(agentTeamGraphScopes.id, context.scope.id),
    sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(context.scope.fanoutState)}`,
  )).run().changes;
  if (retired !== 1 || fenced !== 1) throw new AgentTeamStateError("conflict", "Raw branch Stop lost source CAS");
  return true;
}

export function reconcileAgentTeamControllerRawBranchStopInTransaction(
  tx: DbTransaction, args: { taskId: string; now: number },
): boolean {
  requireNow(args.now);
  const stages = tx.select({ stage: agentTeamGraphDecisions }).from(agentTeamGraphDecisions)
    .innerJoin(agentTeamGraphScopes, eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId))
    .where(and(eq(agentTeamGraphDecisions.targetTaskId, args.taskId),
      eq(agentTeamGraphDecisions.targetKind, "stage"),
      eq(agentTeamGraphScopes.compilerVersion, "controller-fanout-v1"), isNull(agentTeamGraphScopes.closedAt)))
    .limit(2).all();
  if (stages.length !== 1) return false;
  const stage = stages[0]!.stage;
  const root = stage.branchRootDecisionId === null ? null : getDecision(tx, stage.branchRootDecisionId);
  const stop = root?.branchState?.stop;
  if (stop == null || stop.reviewStopOperationId !== null) return false;
  const authority = rawBranchStopAuthority(tx, stage, stop.operationId, stop.requestedAt, stop.retiredBranchEpoch);
  const { branch, input, execution, run, state, token, context } = authority;
  if (stop.sourceProofHash !== authority.hash || branch.branchCancelEpoch !== stop.newBranchEpoch ||
    stop.targetVisitDecisionIds.length !== 1 || stop.targetVisitDecisionIds[0] !== stage.id ||
    branch.failure?.sourceProofHash !== authority.hash || branch.failure.sourceDecisionId !== stage.id ||
    branch.failure.sourceInputId !== input.id)
    throw new AgentTeamStateError("conflict", "Raw branch Stop lost its durable authority");
  if (stop.state === "settled") return false;
  const cancellation = listReadyCancellationsForTasks(tx, [args.taskId], context.scope.requestGeneration)
    .find((receipt) => receipt.executionId === execution.id && receipt.taskGeneration === execution.taskGeneration);
  if (execution.stopRequestedAt === null || !["succeeded", "failed", "cancelled"].includes(run.state)) return false;
  const notAdmitted = authority.lease.admission === null && cancellation?.delivery.kind === "not-admitted";
  if (!notAdmitted && (execution.stopSettledAt === null || execution.stopSettledAt < execution.stopRequestedAt ||
    execution.stopOutcome === null || execution.stopProviderId !== run.providerId ||
    execution.stopProviderSessionId !== run.providerSessionId)) return false;
  let confirmedStoppedFailure = false;
  if (!notAdmitted) {
    if (run.turnId === null) {
      const dispatch = tx.select().from(threadRunDispatches).where(and(
        eq(threadRunDispatches.requestId, run.requestId!), eq(threadRunDispatches.threadId, execution.threadId),
      )).get();
      if (dispatch?.state !== "not-started") return false;
    } else {
      const completed = getStoredTurnCompletionForProviderSession(tx, {
        threadId: execution.threadId, turnId: run.turnId,
        source: { providerId: run.providerId!, providerSessionId: run.providerSessionId },
      });
      if (completed === null || !hasRootStoredTurnStarted(tx, { threadId: execution.threadId, turnId: run.turnId })) return false;
      let value: unknown;
      try { value = JSON.parse(completed.data); } catch { return false; }
      const terminal = z.object({ status: z.enum(["completed", "interrupted", "failed"]) }).safeParse(value);
      if (!terminal.success) return false;
      const thread = getThread(tx, execution.threadId);
      confirmedStoppedFailure = terminal.data.status === "failed" && run.state === "cancelled" &&
        execution.stopOutcome === "runtime-ack" &&
        thread !== null && thread.providerId === run.providerId &&
        thread.providerSessionId === run.providerSessionId;
    }
  }
  if (!threadQuiescent(tx, execution.threadId, undefined, input.id, confirmedStoppedFailure)) return false;
  if (token.state !== "reserved")
    throw new AgentTeamStateError("conflict", "Raw branch Stop lost its unconsumed review token");
  const nextState = parseAgentTeamFanoutScopeState({ ...state, revision: state.revision + 1,
    tokens: state.tokens.map((entry) => entry.spec.tokenKey !== token.spec.tokenKey ? entry : {
      spec: entry.spec, state: "released", release: {
        kind: notAdmitted ? "not-admitted-owned-review" : "worker-stop-ack",
        operationId: stop.operationId, sourceProofHash: authority.hash,
        scopeCancelEpoch: context.scope.cancelEpoch, branchEpoch: stop.retiredBranchEpoch,
        ownedDecisionId: stage.id, ownedInputId: input.id, settledAt: args.now,
      },
    }),
  }, "controller-fanout-v1");
  tx.update(agentTeamGraphDecisions).set({ capacityState: "released", state: "cancelled", updatedAt: args.now })
    .where(eq(agentTeamGraphDecisions.id, stage.id)).run();
  const settled = tx.update(agentTeamGraphDecisions).set({ branchState: {
    ...branch, revision: branch.revision + 1, phase: "settled", stop: { ...stop, state: "settled" },
  }, updatedAt: args.now }).where(and(eq(agentTeamGraphDecisions.id, authority.root.id),
    sql`${agentTeamGraphDecisions.branchState} = ${JSON.stringify(authority.root.branchState)}`,
  )).run().changes;
  const released = tx.update(agentTeamGraphScopes).set({ fanoutState: nextState, updatedAt: args.now }).where(and(
    eq(agentTeamGraphScopes.id, context.scope.id),
    sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(context.scope.fanoutState)}`,
  )).run().changes;
  if (settled !== 1 || released !== 1) throw new AgentTeamStateError("conflict", "Raw branch Stop settlement lost CAS");
  return true;
}

function requireFanoutStageBranch(
  db: DbQueryConnection,
  context: ReturnType<typeof requireScopeWork>,
  stage: Decision,
  settledRawResultId: string | null = null,
) {
  const metadata = parseAgentTeamFanoutBranchMetadata(stage);
  const root = getDecision(db, metadata.rootDecisionId);
  const rootMetadata = parseAgentTeamFanoutBranchMetadata(root);
  if (
    context.compiled.version !== "controller-fanout-v1" ||
    root.scopeId !== context.scope.id ||
    root.requestGeneration !== context.scope.requestGeneration ||
    root.ownerGeneration !== context.scope.ownerGeneration ||
    root.cancelEpoch !== context.scope.cancelEpoch ||
    root.graphHash !== context.scope.graphHash ||
    rootMetadata.state === null ||
    rootMetadata.state.currentVisitDecisionId !== stage.id ||
    rootMetadata.state.branchCancelEpoch !==
      metadata.provenance.capturedBranchCancelEpoch ||
    rootMetadata.state.failure !== null ||
    rootMetadata.state.stop !== null ||
    hashAgentTeamGraphPayload(root.branchProvenance) !==
      hashAgentTeamGraphPayload(stage.branchProvenance)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout raw source is outside its exact current live branch",
    );
  if (stage.id !== root.id) {
    requireFanoutReworkDecision(db, stage, Date.now(), null, settledRawResultId);
    return { metadata, root, rootMetadata };
  }
  if (metadata.provenance.kind === "prefix") {
    if (
      stage.kind !== "controller-dispatch" ||
      root.id !== stage.id ||
      metadata.provenance.originalBusinessRootDecisionId !== stage.id
    )
      throw new AgentTeamStateError(
        "stopped",
        "Only the initial fanout prefix visit is enabled in this unit",
      );
  } else {
    if (
      stage.kind !== "result-edge" ||
      root.id !== stage.id ||
      stage.sourceResultId === null ||
      stage.verifierInputId === null
    )
      throw new AgentTeamStateError(
        "stopped",
        "Only original reserved fork member visits are enabled in this unit",
      );
    const producer = getDecision(db, metadata.provenance.forkReviewDecisionId);
    const source = db
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, stage.sourceResultId))
      .get();
    if (
      producer.scopeId !== context.scope.id ||
      producer.targetInputId !== stage.verifierInputId ||
      producer.reviewFanoutDisposition === null ||
      source === undefined ||
      source.evidence === null
    )
      throw new AgentTeamStateError(
        "conflict",
        "Fanout branch lost its exact immutable fork producer",
      );
    const stored = getAgentTeamFanoutReviewHashes(
      producer.reviewFanoutDisposition,
    );
    const args: ControllerVerificationArgs = {
      resultId: source.id,
      verdict: stored.receipt.verdict,
      ...(stored.receipt.verdict === "accepted"
        ? { outcome: stored.receipt.trigger }
        : {}),
      evidence: source.evidence,
      verifier: { kind: "managed-input", inputId: stage.verifierInputId },
    };
    const ownership = requireFanoutProducingReviewOwnership(db, producer, args);
    if (
      ownership === null ||
      ownership.reviewDecision.id !== producer.id ||
      ownership.reviewRun.state !== "succeeded" ||
      producer.capacityState !== "released"
    )
      throw new AgentTeamStateError(
        "conflict",
        "Fanout branch fork producer ownership changed",
      );
    const committed = requireCommittedFanoutReceipt(db, ownership, args);
    if (
      committed.receipt.kind !== "fork-reserved" ||
      !committed.receipt.members.some(
        (member) => member.targetDecisionId === stage.id,
      )
    )
      throw new AgentTeamStateError(
        "conflict",
        "Fanout branch is outside its complete immutable membership",
      );
  }
  return { metadata, root, rootMetadata };
}
function reservePendingControllerReviewInTransaction(
  tx: DbTransaction,
  context: ReturnType<typeof requireControllerRawStageResult>,
  now: number,
) {
  const { scope, result, stageDecision, task, compiled } = context;
  const branch = requireFanoutStageBranch(tx, context, stageDecision, result.id);

  const key = reviewKey(result.id, scope.cancelEpoch);
  const sourceHash = reviewSourceHash(context);
  const input = [
    {
      type: "text" as const,
      text: `Review the exact raw stage result ${result.id} from task ${result.taskId} (${result.terminalState}). This report is unverified. Read its evidence and use managed_verify before selecting the compiled outcome.\n\n[Provider output is preserved in managed_results for this exact input; inspect it there.]`,
      mentions: [],
    },
  ];
  const previous = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.decisionKey, key),
      ),
    )
    .get();
  const state = parseAgentTeamFanoutScopeState(
    scope.fanoutState,
    "controller-fanout-v1",
  );
  if (previous !== undefined) {
    if (
      previous.kind !== "review" ||
      previous.targetKind !== "control" ||
      !["reserved", "bound"].includes(previous.state) ||
      previous.sourceResultId !== result.id ||
      previous.sourceInputId !== context.input.id ||
      previous.sourceHash !== sourceHash ||
      previous.targetTaskId !== task.id ||
      previous.targetTaskGeneration !== task.generation ||
      previous.targetThreadId !== scope.controlThreadId ||
      previous.targetRoleId !== compiled.controller.roleId ||
      previous.targetRoleHash !==
        targetRoleHash(context, compiled.controller.roleId) ||
      previous.requestGeneration !== scope.requestGeneration ||
      previous.ownerGeneration !== scope.ownerGeneration ||
      previous.cancelEpoch !== scope.cancelEpoch ||
      previous.graphHash !== scope.graphHash ||
      previous.branchRootDecisionId !== branch.root.id ||
      hashAgentTeamGraphPayload(previous.branchProvenance) !==
        hashAgentTeamGraphPayload(stageDecision.branchProvenance) ||
      previous.readyOrdinal === null ||
      previous.readyOrdinal < 1 ||
      previous.readyOrdinal >= state.nextReadyOrdinal ||
      previous.targetQueuedMessageId === null ||
      previous.payloadHash !== hashAgentTeamGraphPayload(previous.input) ||
      previous.payloadHash !== hashAgentTeamGraphPayload(input)
    )
      throw new AgentTeamStateError(
        "conflict",
        "Pending fanout review changed its exact immutable raw and branch source",
      );
    return { scope, decision: previous, created: false };
  }
  if (
    result.verdict !== "unverified" ||
    !threadQuiescent(
      tx,
      context.execution.threadId,
      undefined,
      context.input.id,
    )
  )
    throw new AgentTeamStateError(
      "stopped",
      "Pending fanout raw source has not retained terminal native settlement",
    );
  settleAgentTeamControllerStageTransportInTransaction(tx, {
    inputId: context.input.id,
    now,
  });
  if (getDecision(tx, stageDecision.id).capacityState !== "released")
    throw new AgentTeamStateError(
      "stopped",
      "Pending fanout source still owns native inference",
    );
  const decision = tx
    .insert(agentTeamGraphDecisions)
    .values({
      id: "team_graph_decision_" + nanoid(),
      scopeId: scope.id,
      decisionKey: key,
      kind: "review",
      targetKind: "control",
      state: "reserved",
      capacityState: "dormant",
      requestGeneration: scope.requestGeneration,
      ownerGeneration: scope.ownerGeneration,
      waitEpoch: scope.waitEpoch,
      cancelEpoch: scope.cancelEpoch,
      graphHash: scope.graphHash,
      sourceInputId: context.input.id,
      sourceResultId: result.id,
      verifierInputId: null,
      edgeId: null,
      sourceHash,
      targetNodeId: null,
      targetRoleId: compiled.controller.roleId,
      targetRoleHash: targetRoleHash(context, compiled.controller.roleId),
      targetTaskId: task.id,
      targetTaskGeneration: task.generation,
      targetThreadId: scope.controlThreadId,
      targetQueuedMessageId: createQueuedThreadMessageId(),
      targetInputId: null,
      branchRootDecisionId: branch.root.id,
      branchProvenance: stageDecision.branchProvenance,
      readyOrdinal: state.nextReadyOrdinal,
      input,
      payloadHash: hashAgentTeamGraphPayload(input),
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  const next = {
    ...state,
    revision: state.revision + 1,
    nextReadyOrdinal: state.nextReadyOrdinal + 1,
  };
  parseAgentTeamFanoutScopeState(next, "controller-fanout-v1");
  const changed = tx
    .update(agentTeamGraphScopes)
    .set({ fanoutState: next, updatedAt: now })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
        eq(agentTeamGraphScopes.requestGeneration, scope.requestGeneration),
        eq(agentTeamGraphScopes.ownerGeneration, scope.ownerGeneration),
        eq(agentTeamGraphScopes.phase, scope.phase),
        sql`${agentTeamGraphScopes.currentControlInputId} IS ${scope.currentControlInputId}`,
        sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(scope.fanoutState)}`,
      ),
    )
    .run().changes;
  if (changed !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Pending fanout raw fact lost its exact ordinal and scope CAS",
    );
  return { scope: { ...scope, fanoutState: next }, decision, created: true };
}

function reviewKey(resultId: string, cancelEpoch: number): string {
  return JSON.stringify(["review", resultId, cancelEpoch]);
}
function reviewSourceHash(
  context: ReturnType<typeof requireControllerRawStageResult>,
): string {
  const { result, input, execution, stageDecision, scope } = context;
  return hashAgentTeamGraphPayload({
    kind: "review",
    scopeId: scope.id,
    compiledPlanHash: scope.compiledPlanHash,
    resultId: result.id,
    sourceInputId: input.id,
    sourceInputHash: input.queuedContentHash,
    sourceExecutionId: execution.id,
    sourceDecisionId: stageDecision.id,
    taskGeneration: result.taskGeneration,
    requestGeneration: result.requestGeneration,
    actualRequestId: result.actualRequestId,
    turnId: result.turnId,
    providerId: result.providerId,
    providerSessionId: result.providerSessionId,
    terminalState: result.terminalState,
    output: result.output,
    outputEventSequence: result.outputEventSequence,
    outputTruncated: result.outputTruncated,
    cancelEpoch: scope.cancelEpoch,
  });
}
export function reserveAgentTeamControllerReviewInTransaction(
  tx: DbTransaction,
  args: { resultId: string; now: number },
) {
  requireNow(args.now);
  const context = requireControllerRawStageResult(tx, args.resultId, args.now);
  const { scope, result, stageDecision, task, compiled } = context;
  if (compiled.version === "controller-regions-v1") return reserveRegionReview(tx, context, args.now);
  if (
    compiled.version === "controller-fanout-v1" &&
    stageDecision.kind === "result-edge"
  ) {
    const pending = reservePendingControllerReviewInTransaction(
      tx,
      context,
      args.now,
    );
    const state = parseAgentTeamFanoutScopeState(
      pending.scope.fanoutState,
      "controller-fanout-v1",
    );
    if (
      pending.scope.currentControlInputId !== null &&
      !state.tokens.some(
        (token) =>
          token.state === "reserved" && token.binding?.kind === "decision",
      )
    )
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: pending.scope.currentControlInputId,
        now: args.now,
      });
    return {
      ...pending,
      scope: requireAgentTeamControllerScopeContext(tx, scope.id).scope,
      decision: getDecision(tx, pending.decision.id),
    };
  }
  const key = reviewKey(result.id, scope.cancelEpoch);
  const previous = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.decisionKey, key),
      ),
    )
    .get();
  if (previous !== undefined) {
    if (
      previous.kind !== "review" ||
      previous.sourceResultId !== result.id ||
      previous.sourceHash !== reviewSourceHash(context) ||
      previous.targetTaskId !== task.id ||
      previous.targetThreadId !== scope.controlThreadId ||
      previous.targetRoleHash !==
        targetRoleHash(context, compiled.controller.roleId)
    )
      throw new AgentTeamStateError(
        "conflict",
        "Controller review producer has changed provenance",
      );
    return { scope, decision: previous, created: false };
  }
  if (
    result.verdict !== "unverified" ||
    scope.phase !== "blocked" ||
    scope.waitEpoch !== stageDecision.waitEpoch ||
    scope.currentControlInputId !== stageDecision.sourceInputId
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph raw result no longer owns the current controller wait",
    );
  if (
    !threadQuiescent(
      tx,
      context.execution.threadId,
      undefined,
      context.input.id,
    ) ||
    !threadQuiescent(tx, scope.controlThreadId)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph result transport must settle before controller review",
    );
  settleAgentTeamControllerStageTransportInTransaction(tx, {
    inputId: context.input.id,
    now: args.now,
  });
  if (getDecision(tx, stageDecision.id).capacityState !== "released")
    throw new AgentTeamStateError(
      "stopped",
      "Graph stage still holds native inference capacity",
    );
  if (
    scope.controlTurnCount >=
    context.definition.execution.graph.limits.maxControlTurns
  )
    throw new AgentTeamStateError(
      "limit",
      "Controller inference input budget is exhausted",
    );
  const input = [
    {
      type: "text" as const,
      text: `Review the exact raw stage result ${result.id} from task ${result.taskId} (${result.terminalState}). This report is unverified. Read its evidence and use managed_verify before selecting the compiled outcome.\n\n[Provider output is preserved in managed_results for this exact input; inspect it there.]`,
      mentions: [],
    },
  ];
  const decision = tx
    .insert(agentTeamGraphDecisions)
    .values({
      id: "team_graph_decision_" + nanoid(),
      scopeId: scope.id,
      decisionKey: key,
      kind: "review",
      targetKind: "control",
      state: "reserved",
      capacityState: "dormant",
      requestGeneration: scope.requestGeneration,
      ownerGeneration: scope.ownerGeneration,
      waitEpoch: scope.waitEpoch + 1,
      cancelEpoch: scope.cancelEpoch,
      graphHash: scope.graphHash,
      sourceInputId: context.input.id,
      sourceResultId: result.id,
      verifierInputId: null,
      edgeId: null,
      sourceHash: reviewSourceHash(context),
      targetNodeId: null,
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
  const updated = tx
    .update(agentTeamGraphScopes)
    .set({ waitEpoch: decision.waitEpoch, updatedAt: args.now })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
      ),
    )
    .run().changes;
  if (updated !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Controller review wait epoch changed",
    );
  return {
    scope: { ...scope, waitEpoch: decision.waitEpoch },
    decision,
    created: true,
  };
}
function requireControllerReviewDecision(
  db: DbQueryConnection,
  decision: Decision,
  now: number,
) {
  if (isRegionScope(db, decision.scopeId))
    return requireRegionDecision(db, decision, now);
  if (decision.sourceResultId === null)
    throw new AgentTeamStateError(
      "conflict",
      "Controller review requires its exact raw result",
    );
  const context = requireControllerRawStageResult(
    db,
    decision.sourceResultId,
    now,
  );
  const { scope, compiled, role, request } = context;
  const previousControlInputId =
    compiled.version === "controller-fanout-v1" &&
    context.stageDecision.kind === "result-edge"
      ? requireSelectedFanoutReview(db, context, decision)
      : context.stageDecision.sourceInputId!;
  if (
    decision.kind !== "review" ||
    decision.targetKind !== "control" ||
    !["reserved", "bound"].includes(decision.state) ||
    decision.targetTaskId !== scope.ownerTaskId ||
    decision.targetThreadId !== scope.controlThreadId ||
    decision.targetTaskGeneration !== scope.ownerGeneration ||
    decision.requestGeneration !== scope.requestGeneration ||
    decision.ownerGeneration !== scope.ownerGeneration ||
    decision.cancelEpoch !== scope.cancelEpoch ||
    decision.graphHash !== scope.graphHash ||
    decision.targetRoleId !== compiled.controller.roleId ||
    decision.targetNodeId !== null ||
    decision.sourceInputId !== context.input.id ||
    decision.sourceHash !== reviewSourceHash(context) ||
    decision.targetRoleHash !== targetRoleHash(context, role.id) ||
    decision.payloadHash !== hashAgentTeamGraphPayload(decision.input) ||
    decision.targetQueuedMessageId === null ||
    decision.waitEpoch !== scope.waitEpoch ||
    (decision.state === "reserved" &&
      scope.currentControlInputId !== previousControlInputId) ||
    (decision.state === "bound" &&
      scope.currentControlInputId !== decision.targetInputId)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Controller review differs from its frozen source and current input epoch",
    );
  if (
    decision.state === "reserved" &&
    (!threadQuiescent(db, scope.controlThreadId) ||
      !threadQuiescent(
        db,
        context.execution.threadId,
        undefined,
        context.input.id,
      ))
  )
    throw new AgentTeamStateError(
      "stopped",
      "Controller review source transport is not quiescent",
    );
  const execution = getAgentTeamExecutionByThread(db, scope.controlThreadId);
  const bootstrap = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.kind, "bootstrap"),
      ),
    )
    .get();
  const initial =
    bootstrap?.targetInputId == null
      ? null
      : getAgentTeamManagedInput(db, bootstrap.targetInputId);
  if (
    execution === null ||
    initial === null ||
    initial.executionId !== execution.id ||
    execution.taskId !== scope.ownerTaskId ||
    execution.taskGeneration !== scope.ownerGeneration ||
    execution.requestGeneration !== scope.requestGeneration ||
    execution.stopRequestedAt !== null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Controller review must resume the original chief execution",
    );
  const accountBinding = requireAgentTeamRoleAccountBinding(db, {
    request,
    roleId: role.id,
    threadId: scope.controlThreadId,
  });
  if (accountBinding === null)
    throw new AgentTeamStateError(
      "stopped",
      "Controller review accepted account is unavailable",
    );
  const launch = db
    .select()
    .from(agentTeamChatLaunches)
    .where(eq(agentTeamChatLaunches.requestId, request.id))
    .get();
  return {
    ...context,
    decision,
    execution,
    role,
    accountBinding,
    queuedMessageId: decision.targetQueuedMessageId,
    environmentId: scope.originEnvironmentId,
    hostId: scope.originHostId,
    serviceTier: launch?.entryServiceTier ?? "default",
    clientLanguage: launch?.clientLanguage ?? null,
    instructions: controlInstructions(context),
    previousControlInputId,
  };
}
export function bindAgentTeamControllerControlInputInTransaction(
  tx: DbTransaction,
  args: { decisionId: string; now: number },
) {
  const decision = getDecision(tx, args.decisionId);
  const finalContext = decision.kind === "finalize" &&
    requireAgentTeamControllerScopeContext(tx, decision.scopeId).compiled.version === "controller-fanout-v1"
    ? requireFanoutFinalDecision(tx, decision, args.now) : null;
  const context = finalContext ?? (
    isRegionScope(tx, decision.scopeId)
      ? requireRegionDecision(tx, decision, args.now) : decision.kind === "finalize"
      ? requireControllerOutcomeDecision(tx, decision, args.now)
      : requireControllerReviewDecision(tx, decision, args.now));
  const { execution, scope, role, accountBinding } = context;
  if (decision.targetInputId !== null) {
    const input = getAgentTeamManagedInput(tx, decision.targetInputId);
    if (
      input === null ||
      input.executionId !== execution.id ||
      input.queuedMessageId !== decision.targetQueuedMessageId ||
      input.kind !==
        (decision.kind === "finalize" ? "initial" : "child-results") ||
      (decision.kind === "finalize"
        ? input.resultIds.length !== 0
        : input.resultIds.length !== 1 ||
          input.resultIds[0] !== decision.sourceResultId) ||
      input.cancellationIds.length !== 0 ||
      input.taskGeneration !== scope.ownerGeneration ||
      input.requestGeneration !== scope.requestGeneration
    )
      throw new AgentTeamStateError(
        "conflict",
        "Controller review binding receipt changed",
      );
    return {
      execution,
      input,
      queue: getQueuedThreadMessage(tx, input.queuedMessageId),
      decision,
      created: false,
    };
  }
  holdAgentTeamControllerDecisionCapacityInTransaction(tx, args);
  const thread = getThread(tx, scope.controlThreadId)!;
  bindThreadProviderAccountInTransaction(tx, {
    threadId: thread.id,
    snapshot: accountBinding,
  });
  const payload = {
    providerId: role.providerId,
    providerSessionId: thread.providerSessionId,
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
  const input = tx
    .insert(agentTeamManagedInputs)
    .values({
      id: "team_input_" + nanoid(),
      executionId: execution.id,
      queuedMessageId: queue.id,
      kind: decision.kind === "finalize" ? "initial" : "child-results",
      idempotencyKey: "graph:" + decision.decisionKey,
      taskGeneration: scope.ownerGeneration,
      requestGeneration: scope.requestGeneration,
      queuedContentHash: hashAgentTeamQueuedExecution(payload),
      awaitedTaskIds: [],
      resultIds: decision.kind === "finalize" ? [] : [context.result.id],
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
      capacityState:
        (scope.compilerVersion === "controller-fanout-v1" || scope.compilerVersion === "controller-regions-v1") ? "dormant" : "held",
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
      "Controller review was bound concurrently",
    );
  const advanced = tx
    .update(agentTeamGraphScopes)
    .set({
      currentControlInputId: input.id,
      controlTurnCount:
        scope.controlTurnCount +
        (scope.compilerVersion === "controller-fanout-v1" ? 0 : 1),
      phase: decision.kind === "finalize" ? "finalizing" : "active",
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.waitEpoch, decision.waitEpoch),
        eq(agentTeamGraphScopes.cancelEpoch, decision.cancelEpoch),
        eq(
          agentTeamGraphScopes.currentControlInputId,
          context.previousControlInputId,
        ),
        eq(
          agentTeamGraphScopes.phase,
          decision.kind === "finalize" ? "finalizing" : "blocked",
        ),
      ),
    )
    .run().changes;
  if (advanced !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Controller current review ownership changed during binding",
    );
  if (scope.compilerVersion === "controller-fanout-v1") {
    if (finalContext !== null) bindFanoutFinalLeaseInTransaction(tx, getDecision(tx, decision.id), input, args.now, finalContext);
    else bindFanoutAdmissionLeaseInTransaction(tx, decision.id, input, args.now);
  }
  tx.update(agentTeamTasks)
    .set({ status: "queued", updatedAt: args.now })
    .where(eq(agentTeamTasks.id, scope.ownerTaskId))
    .run();
  return {
    execution,
    input,
    queue,
    decision: getDecision(tx, decision.id),
    created: true,
  };
}
type ControllerReviewPosition = { at: number; id: string };
const controllerReviewScans = new WeakMap<
  DbQueryConnection,
  { after: ControllerReviewPosition | null; through: ControllerReviewPosition }
>();
export function listAgentTeamControllerResultsNeedingReview(
  db: DbQueryConnection,
  args: { limit: number; excludeResultIds?: readonly string[] },
) {
  limit(args.limit);
  const connection = rootConnectionOf(db) ?? db;
  let range = controllerReviewScans.get(connection);
  const load = (
    after: ControllerReviewPosition | null,
    through: ControllerReviewPosition | null,
    last: boolean,
  ) =>
    db
      .select({ result: agentTeamTaskResults })
      .from(agentTeamTaskResults)
      .innerJoin(
        agentTeamTasks,
        eq(agentTeamTasks.id, agentTeamTaskResults.taskId),
      )
      .innerJoin(
        agentTeamGraphDecisions,
        and(
          eq(agentTeamGraphDecisions.targetTaskId, agentTeamTasks.id),
          eq(agentTeamGraphDecisions.targetKind, "stage"),
        ),
      )
      .innerJoin(
        agentTeamGraphScopes,
        eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId),
      )
      .where(
        and(
          eq(agentTeamGraphScopes.graphVersion, 2),
          eq(agentTeamTaskResults.verdict, "unverified"),
          inArray(agentTeamTaskResults.terminalState, ["succeeded", "failed"]),
          eq(agentTeamTaskResults.taskGeneration, agentTeamTasks.generation),
          eq(
            agentTeamTaskResults.requestGeneration,
            agentTeamGraphScopes.requestGeneration,
          ),
          notInArray(agentTeamGraphScopes.phase, [
            "closed",
            "cancel_pending",
            "finalizing",
          ]),
          sql`NOT EXISTS (SELECT 1 FROM agent_team_graph_decisions review WHERE review.scope_id = ${agentTeamGraphScopes.id} AND review.kind = 'review' AND review.source_result_id = ${agentTeamTaskResults.id})`,
          after === null
            ? undefined
            : sql`(${agentTeamTaskResults.createdAt} > ${after.at} OR (${agentTeamTaskResults.createdAt} = ${after.at} AND ${agentTeamTaskResults.id} > ${after.id}))`,
          through === null
            ? undefined
            : sql`(${agentTeamTaskResults.createdAt} < ${through.at} OR (${agentTeamTaskResults.createdAt} = ${through.at} AND ${agentTeamTaskResults.id} <= ${through.id}))`,
          args.excludeResultIds?.length
            ? notInArray(agentTeamTaskResults.id, [...args.excludeResultIds])
            : undefined,
        ),
      )
      .orderBy(
        last
          ? desc(agentTeamTaskResults.createdAt)
          : agentTeamTaskResults.createdAt,
        last ? desc(agentTeamTaskResults.id) : agentTeamTaskResults.id,
      )
      .limit(last ? 1 : args.limit)
      .all();
  const begin = () => {
    const last = load(null, null, true)[0]?.result;
    return last === undefined
      ? undefined
      : { after: null, through: { at: last.createdAt, id: last.id } };
  };
  range ??= begin();
  if (range === undefined) {
    controllerReviewScans.delete(connection);
    return [];
  }
  let rows = load(range.after, range.through, false);
  if (rows.length === 0 && range.after !== null) {
    range = begin();
    if (range === undefined) {
      controllerReviewScans.delete(connection);
      return [];
    }
    rows = load(null, range.through, false);
  }
  const last = rows.at(-1)?.result;
  if (
    last === undefined ||
    rows.length < args.limit ||
    (last.createdAt === range.through.at && last.id === range.through.id)
  )
    controllerReviewScans.delete(connection);
  else
    controllerReviewScans.set(connection, {
      after: { at: last.createdAt, id: last.id },
      through: range.through,
    });
  return rows.flatMap(({ result }) => {
    try {
      const context = requireControllerRawStageResult(
        db,
        result.id,
        Date.now(),
      );
      if (context.compiled.version === "controller-regions-v1") {
        const state = regionState(context.scope);
        return state.phase === "open" && state.visits.some((visit) => visit.id === context.stageDecision.id && visit.phase === "open") &&
          context.scope.phase === "blocked" && threadQuiescent(db, context.scope.controlThreadId) &&
          threadQuiescent(db, context.execution.threadId, undefined, context.input.id) ? [{ resultId: result.id }] : [];
      }
      return context.scope.phase === "blocked" &&
        context.scope.waitEpoch === context.stageDecision.waitEpoch &&
        context.scope.currentControlInputId ===
          context.stageDecision.sourceInputId &&
        threadQuiescent(
          db,
          context.execution.threadId,
          undefined,
          context.input.id,
        ) &&
        threadQuiescent(db, context.scope.controlThreadId)
        ? [{ resultId: result.id }]
        : [];
    } catch (error) {
      if (error instanceof AgentTeamStateError) return [];
      throw error;
    }
  });
}

export function getAgentTeamGraphRuntimeInputDisposition(
  db: DbQueryConnection,
  args: { executionId: string },
) {
  const execution = db
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, args.executionId))
    .get();
  const task =
    execution === undefined ? null : getAgentTeamTask(db, execution.taskId);
  const request =
    task === null ? null : getAgentTeamRequest(db, task.requestId);
  if (execution === undefined || task === null || request === null)
    throw new AgentTeamStateError(
      "not_found",
      "Managed graph runtime input ownership is unavailable",
    );
  if (!isAgentTeamControllerGraphDefinition(request.snapshot)) return null;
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
  if (scope === undefined)
    throw new AgentTeamStateError(
      "stopped",
      "Graph runtime input has no current scope",
    );
  if (task.id !== scope.ownerTaskId) {
    const input = db
      .select()
      .from(agentTeamManagedInputs)
      .where(
        and(
          eq(agentTeamManagedInputs.executionId, execution.id),
          eq(agentTeamManagedInputs.idempotencyKey, "initial"),
        ),
      )
      .get();
    if (input === undefined)
      throw new AgentTeamStateError(
        "conflict",
        "Graph runtime stage has no initial input",
      );
    return getAgentTeamGraphInputDisposition(db, input.id);
  }
  const input =
    scope.currentControlInputId === null
      ? null
      : getAgentTeamManagedInput(db, scope.currentControlInputId);
  if (
    input === null ||
    input.executionId !== execution.id ||
    execution.threadId !== scope.controlThreadId ||
    input.taskGeneration !== scope.ownerGeneration ||
    input.requestGeneration !== scope.requestGeneration
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph runtime controller input differs from its authoritative scope binding",
    );
  return getAgentTeamGraphInputDisposition(db, input.id);
}

type ControllerVerificationArgs = {
  resultId: string;
  verdict: "accepted" | "rejected";
  outcome?: "success" | "failure";
  evidence: { summary: string; references: string[] };
  verifier: { kind: "owner" } | { kind: "managed-input"; inputId: string };
};
const reworkBudgetReasons = [
  "reworks-per-branch",
  "transitions",
  "traversals-per-edge",
  "visits-per-node",
  "tasks",
  "control-turns",
] as const;
const reworkReceiptFields = {
  version: z.literal(1),
  sourceStageDecisionId: z.string().min(1).max(128),
  branchRootDecisionId: z.string().min(1).max(128),
  edgeId: z.string().min(1).max(128),
  nextReworkOrdinal: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  verificationSourceHash: z.string().regex(/^[0-9a-f]{64}$/),
  decidedAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
};
const reworkReceiptSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...reworkReceiptFields,
      kind: z.literal("reserved"),
      stageDecisionId: z.string().min(1).max(128),
    }),
    z.strictObject({
      ...reworkReceiptFields,
      kind: z.literal("budget-exhausted"),
      exceeded: z
        .array(z.enum(reworkBudgetReasons))
        .min(1)
        .max(reworkBudgetReasons.length),
    }),
  ])
  .superRefine((receipt, issue) => {
    if (receipt.kind !== "budget-exhausted") return;
    let previous = -1;
    for (const reason of receipt.exceeded) {
      const ordinal = reworkBudgetReasons.indexOf(reason);
      if (ordinal <= previous)
        issue.addIssue({
          code: "custom",
          message:
            "Rework budget reasons must be unique and canonically ordered",
        });
      previous = ordinal;
    }
  });
type ReworkReceipt = z.infer<typeof reworkReceiptSchema>;

function parseReworkReceipt(decision: Decision): ReworkReceipt | null {
  if (decision.reviewReworkDisposition === null) return null;
  const parsed = reworkReceiptSchema.safeParse(
    decision.reviewReworkDisposition,
  );
  if (decision.kind !== "review" || !parsed.success)
    throw new AgentTeamStateError(
      "conflict",
      "Graph review rework disposition is malformed",
    );
  return parsed.data;
}
type ReworkTarget = Pick<
  Decision,
  | "targetNodeId"
  | "targetRoleId"
  | "targetRoleHash"
  | "targetTaskId"
  | "targetTaskGeneration"
  | "targetThreadId"
  | "targetQueuedMessageId"
  | "payloadHash"
>;

function reworkVerificationHash(
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  result: typeof agentTeamTaskResults.$inferSelect,
  review: typeof agentTeamManagedInputs.$inferSelect,
  run: typeof queuedTaskRuns.$inferSelect,
  evidence: ControllerVerificationArgs["evidence"],
  receipt: ReworkReceipt,
  cancelEpoch: number,
  target: ReworkTarget | null,
) {
  if ((receipt.kind === "reserved") !== (target !== null))
    throw new AgentTeamStateError(
      "conflict",
      "Rework receipt and target hash disagree",
    );
  return hashAgentTeamGraphPayload({
    kind: "controller-rejected-rework",
    version: context.compiled.version,
    verification: controllerVerificationSourceHash(
      context,
      result,
      review,
      run,
      receipt.edgeId,
      evidence,
    ),
    verdict: "rejected",
    requestGeneration: context.scope.requestGeneration,
    ownerGeneration: context.scope.ownerGeneration,
    cancelEpoch,
    sourceStageDecisionId: receipt.sourceStageDecisionId,
    branchRootDecisionId: receipt.branchRootDecisionId,
    edgeId: receipt.edgeId,
    nextReworkOrdinal: receipt.nextReworkOrdinal,
    decidedAt: receipt.decidedAt,
    target:
      target === null
        ? null
        : {
            nodeId: target.targetNodeId,
            roleId: target.targetRoleId,
            roleHash: target.targetRoleHash,
            taskId: target.targetTaskId,
            taskGeneration: target.targetTaskGeneration,
            threadId: target.targetThreadId,
            queuedMessageId: target.targetQueuedMessageId,
            payloadHash: target.payloadHash,
          },
    disposition:
      receipt.kind === "reserved"
        ? { kind: receipt.kind, stageDecisionId: receipt.stageDecisionId }
        : { kind: receipt.kind, exceeded: receipt.exceeded },
  });
}
function reworkRoute(
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  stage: Decision,
) {
  if (
    context.compiled.version !== "controller-sequential-rework-v1" &&
    context.compiled.version !== "controller-sequential-cycles-v1"
  )
    throw new AgentTeamStateError(
      "invalid",
      "Rejected graph reports require explicit rework which is not enabled in this sequential subset",
    );
  const route = context.compiled.rework.routes.find(
    (candidate) => candidate.sourceNodeId === stage.targetNodeId,
  );
  const edge = context.definition.execution.graph.edges.find(
    (candidate) => candidate.id === route?.edgeId,
  );
  if (
    route === undefined ||
    edge === undefined ||
    edge.producer !== "stage-outcome" ||
    edge.trigger !== "rework" ||
    edge.to.kind !== "stage" ||
    edge.to.nodeId !== stage.targetNodeId ||
    edge.from.nodeId !== stage.targetNodeId ||
    route.targetRoleId !== stage.targetRoleId
  )
    throw new AgentTeamStateError(
      "conflict",
      "Rejected report has no exact compiled self-rework route",
    );
  return edge;
}
export type AgentTeamControllerAcceptedOutcomeDisposition = NonNullable<
  Decision["reviewAcceptedOutcomeDisposition"]
>;
const acceptedBudgetReasons = [
  "transitions",
  "traversals-per-edge",
  "visits-per-node",
  "tasks",
  "control-turns",
] as const;
const acceptedReceiptFields = {
  version: z.literal(1),
  sourceStageDecisionId: z.string().min(1).max(128),
  sourceResultId: z.string().min(1).max(128),
  sourceInputId: z.string().min(1).max(128),
  verifierInputId: z.string().min(1).max(128),
  branchRootDecisionId: z.string().min(1).max(128),
  edgeId: z.string().min(1).max(128),
  trigger: z.enum(["success", "failure"]),
  verificationSourceHash: z.string().regex(/^[0-9a-f]{64}$/),
  decidedAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
};
const acceptedReceiptSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...acceptedReceiptFields,
      kind: z.literal("stage-reserved"),
      targetDecisionId: z.string().min(1).max(128),
    }),
    z.strictObject({
      ...acceptedReceiptFields,
      kind: z.literal("controller-return"),
      targetDecisionId: z.string().min(1).max(128),
    }),
    z.strictObject({
      ...acceptedReceiptFields,
      kind: z.literal("budget-exhausted"),
      exceeded: z
        .array(z.enum(acceptedBudgetReasons))
        .min(1)
        .max(acceptedBudgetReasons.length),
    }),
  ])
  .superRefine((receipt, issue) => {
    if (receipt.kind !== "budget-exhausted") return;
    let previous = -1;
    for (const reason of receipt.exceeded) {
      const ordinal = acceptedBudgetReasons.indexOf(reason);
      if (ordinal <= previous)
        issue.addIssue({
          code: "custom",
          message:
            "Accepted budget reasons must be unique and canonically ordered",
        });
      previous = ordinal;
    }
  });
function parseAcceptedReceipt(
  decision: Decision,
): AgentTeamControllerAcceptedOutcomeDisposition | null {
  if (decision.reviewAcceptedOutcomeDisposition === null) return null;
  const parsed = acceptedReceiptSchema.safeParse(
    decision.reviewAcceptedOutcomeDisposition,
  );
  if (
    decision.kind !== "review" ||
    decision.reviewReworkDisposition !== null ||
    !parsed.success
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph accepted outcome disposition is malformed",
    );
  return parsed.data;
}
function cyclesOutcomeEdge(
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  stage: Decision,
  trigger: "success" | "failure",
) {
  if (context.compiled.version !== "controller-sequential-cycles-v1")
    throw new AgentTeamStateError(
      "invalid",
      "Explicit business outcomes require the cycles compiler",
    );
  const selected = context.compiled.outcomes.find(
    (candidate) =>
      candidate.sourceNodeId === stage.targetNodeId &&
      candidate.trigger === trigger,
  );
  const edge = context.definition.execution.graph.edges.find(
    (candidate) => candidate.id === selected?.edgeId,
  );
  if (
    selected === undefined ||
    edge === undefined ||
    edge.producer !== "stage-outcome" ||
    edge.trigger !== trigger ||
    edge.from.nodeId !== stage.targetNodeId ||
    edge.to.kind !== selected.target.kind ||
    edge.to.nodeId !== selected.target.nodeId
  )
    throw new AgentTeamStateError(
      "conflict",
      "Explicit business outcome differs from the frozen compiled route",
    );
  return edge;
}
function acceptedVerificationHash(
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  result: typeof agentTeamTaskResults.$inferSelect,
  review: typeof agentTeamManagedInputs.$inferSelect,
  run: typeof queuedTaskRuns.$inferSelect,
  evidence: ControllerVerificationArgs["evidence"],
  receipt: AgentTeamControllerAcceptedOutcomeDisposition,
  producer: Decision,
  target:
    | (ReworkTarget &
        Pick<
          Decision,
          | "id"
          | "decisionKey"
          | "kind"
          | "targetKind"
          | "sourceInputId"
          | "sourceResultId"
          | "verifierInputId"
          | "waitEpoch"
          | "cancelEpoch"
        >)
    | null,
) {
  if ((receipt.kind === "budget-exhausted") !== (target === null))
    throw new AgentTeamStateError(
      "conflict",
      "Accepted outcome receipt and target disagree",
    );
  return hashAgentTeamGraphPayload({
    kind: "controller-accepted-business-outcome-v1",
    version: context.compiled.version,
    verification: controllerVerificationSourceHash(
      context,
      result,
      review,
      run,
      receipt.edgeId,
      evidence,
    ),
    requestGeneration: producer.requestGeneration,
    ownerGeneration: producer.ownerGeneration,
    cancelEpoch: producer.cancelEpoch,
    waitEpoch: producer.waitEpoch,
    reviewDecisionId: producer.id,
    reviewSourceHash: producer.sourceHash,
    sourceStageDecisionId: receipt.sourceStageDecisionId,
    sourceResultId: receipt.sourceResultId,
    sourceInputId: receipt.sourceInputId,
    verifierInputId: receipt.verifierInputId,
    branchRootDecisionId: receipt.branchRootDecisionId,
    edgeId: receipt.edgeId,
    trigger: receipt.trigger,
    decidedAt: receipt.decidedAt,
    disposition:
      receipt.kind === "budget-exhausted"
        ? { kind: receipt.kind, exceeded: receipt.exceeded }
        : { kind: receipt.kind, targetDecisionId: receipt.targetDecisionId },
    target:
      target === null
        ? null
        : {
            id: target.id,
            decisionKey: target.decisionKey,
            kind: target.kind,
            targetKind: target.targetKind,
            sourceInputId: target.sourceInputId,
            sourceResultId: target.sourceResultId,
            verifierInputId: target.verifierInputId,
            waitEpoch: target.waitEpoch,
            cancelEpoch: target.cancelEpoch,
            nodeId: target.targetNodeId,
            roleId: target.targetRoleId,
            roleHash: target.targetRoleHash,
            taskId: target.targetTaskId,
            taskGeneration: target.targetTaskGeneration,
            threadId: target.targetThreadId,
            queuedMessageId: target.targetQueuedMessageId,
            payloadHash: target.payloadHash,
          },
  });
}
function validateAcceptedProof(
  db: DbQueryConnection,
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  stage: Decision,
  producer: Decision,
  result: typeof agentTeamTaskResults.$inferSelect,
  review: typeof agentTeamManagedInputs.$inferSelect,
  run: typeof queuedTaskRuns.$inferSelect,
  receipt: AgentTeamControllerAcceptedOutcomeDisposition,
  effect: Decision | null,
  evidence: ControllerVerificationArgs["evidence"],
) {
  const edge = cyclesOutcomeEdge(context, stage, receipt.trigger);
  if (
    receipt.sourceStageDecisionId !== stage.id ||
    receipt.sourceResultId !== result.id ||
    receipt.sourceInputId !== result.inputId ||
    receipt.verifierInputId !== review.id ||
    receipt.edgeId !== edge.id ||
    producer.scopeId !== context.scope.id ||
    producer.kind !== "review" ||
    producer.sourceResultId !== result.id ||
    producer.sourceInputId !== result.inputId ||
    producer.targetInputId !== review.id ||
    producer.targetQueuedMessageId !== review.queuedMessageId ||
    producer.targetTaskId !== context.scope.ownerTaskId ||
    producer.targetThreadId !== context.scope.controlThreadId ||
    review.kind !== "child-results" ||
    review.resultIds.length !== 1 ||
    review.resultIds[0] !== result.id ||
    review.cancellationIds.length !== 0 ||
    run.threadId !== context.scope.controlThreadId ||
    run.requestId === null ||
    run.turnId === null ||
    run.providerId === null ||
    !["succeeded", "failed"].includes(result.terminalState) ||
    receipt.verificationSourceHash !==
      acceptedVerificationHash(
        context,
        result,
        review,
        run,
        evidence,
        receipt,
        producer,
        effect,
      )
  )
    throw new AgentTeamStateError(
      "conflict",
      "Accepted outcome lost its exact immutable business verification proof",
    );
  if (receipt.kind === "budget-exhausted") {
    if (effect !== null)
      throw new AgentTeamStateError(
        "conflict",
        "Accepted exhaustion cannot own a target",
      );
    return edge;
  }
  if (effect === null)
    throw new AgentTeamStateError(
      "conflict",
      "Accepted outcome target is unavailable",
    );
  const task = getAgentTeamTask(db, effect.targetTaskId);
  const toStage = receipt.kind === "stage-reserved";
  const node =
    edge.to.kind === "stage"
      ? context.definition.execution.graph.nodes.find(
          (candidate) => candidate.id === edge.to.nodeId,
        )
      : null;
  const roleId = toStage ? node?.roleId : context.compiled.controller.roleId;
  if (
    task === null ||
    receipt.targetDecisionId !== effect.id ||
    effect.scopeId !== context.scope.id ||
    effect.kind !== (toStage ? "result-edge" : "finalize") ||
    effect.targetKind !== (toStage ? "stage" : "control") ||
    edge.to.kind !== (toStage ? "stage" : "controller") ||
    effect.edgeId !== (toStage ? edge.id : null) ||
    effect.targetNodeId !== (toStage ? edge.to.nodeId : null) ||
    effect.targetRoleId !== roleId ||
    effect.targetRoleHash !== targetRoleHash(context, effect.targetRoleId) ||
    effect.sourceInputId !== review.id ||
    effect.sourceResultId !== result.id ||
    effect.verifierInputId !== review.id ||
    effect.sourceHash !== receipt.verificationSourceHash ||
    effect.createdAt !== receipt.decidedAt ||
    effect.waitEpoch !== producer.waitEpoch + 1 ||
    effect.cancelEpoch !== producer.cancelEpoch ||
    effect.requestGeneration !== producer.requestGeneration ||
    effect.ownerGeneration !== producer.ownerGeneration ||
    effect.graphHash !== context.scope.graphHash ||
    effect.payloadHash !== hashAgentTeamGraphPayload(effect.input) ||
    task.requestId !== context.scope.requestId ||
    task.roleId !== roleId ||
    (toStage
      ? task.parentTaskId !== context.scope.ownerTaskId ||
        task.depth !== 1 ||
        effect.targetTaskId === stage.targetTaskId ||
        effect.targetTaskGeneration !== 0 ||
        effect.payloadHash !==
          hashAgentTeamGraphPayload([
            { type: "text", text: task.prompt, mentions: [] },
          ])
      : effect.targetTaskId !== context.scope.ownerTaskId ||
        effect.targetTaskGeneration !== context.scope.ownerGeneration ||
        effect.targetThreadId !== context.scope.controlThreadId)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Accepted outcome target differs from its immutable disposition",
    );
  return edge;
}
function requireAcceptedReceipt(
  db: DbQueryConnection,
  ownership: NonNullable<ReturnType<typeof controllerVerificationOwnership>>,
) {
  const { scope, stage, result, review, reviewDecision, run } = ownership;
  const receipt = parseAcceptedReceipt(reviewDecision);
  if (
    receipt === null ||
    result.verdict !== "accepted" ||
    result.evidence === null ||
    result.verifierKind !== "managed-input" ||
    result.verifierInputId !== review.id
  )
    throw new AgentTeamStateError(
      "conflict",
      "Verified accepted report has no immutable business disposition",
    );
  const effects = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.sourceResultId, result.id),
        eq(agentTeamGraphDecisions.verifierInputId, review.id),
        inArray(agentTeamGraphDecisions.kind, ["result-edge", "finalize"]),
      ),
    )
    .limit(2)
    .all();
  if (effects.length !== (receipt.kind === "budget-exhausted" ? 0 : 1))
    throw new AgentTeamStateError(
      "conflict",
      "Accepted outcome effect cardinality changed",
    );
  const effect = effects[0] ?? null;
  validateAcceptedProof(
    db,
    ownership,
    stage,
    reviewDecision,
    result,
    review,
    run,
    receipt,
    effect,
    result.evidence,
  );
  if (receipt.branchRootDecisionId !== stageBranch(db, ownership, stage).root)
    throw new AgentTeamStateError(
      "conflict",
      "Accepted outcome lost its exact initial branch",
    );
  return { receipt, effect };
}
function ordinaryCyclesPrompt(
  specification: { stageDecisionId: string; taskId: string; prompt: string },
  targetRoleId: string,
  result: typeof agentTeamTaskResults.$inferSelect,
  evidence: ControllerVerificationArgs["evidence"],
  edgeId: string,
  outcome: "success" | "failure",
) {
  return `Continue the verified business flow as role ${targetRoleId}. This is a new ordinary stage visit. Follow your frozen role instructions.\nCanonical initial business specification ${specification.taskId} (${specification.stageDecisionId}) excerpt; the complete immutable specification is available through managed_results stage context:\n${specification.prompt.slice(0, 8000)}\nIncoming verified business outcome: ${outcome}; selected edge: ${edgeId}; source result: ${result.id}; raw native terminal state: ${result.terminalState}.\nRecorded verification evidence excerpt:\n${JSON.stringify({ summary: evidence.summary.slice(0, 8000), references: evidence.references.slice(0, 16).map((reference) => reference.slice(0, 512)) })}\nRaw report excerpt (full immutable report available through paginated managed_results; original provider output truncated: ${result.outputTruncated}):\n${result.output.slice(0, 16000)}`;
}

function stageBranch(
  db: DbQueryConnection,
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  source: Decision,
) {
  const { scope, compiled, definition } = context;
  if (compiled.version === "controller-fanout-v1")
    throw new AgentTeamStateError(
      "stopped",
      "Fanout ancestry requires its exact branch reader unit",
    );
  const visited = new Set<string>();
  const reworks: ReworkReceipt[] = [];
  const validatedReviewIds = new Set<string>();
  const ancestry: {
    stageDecisionId: string;
    reviewDecisionId: string;
    resultId: string;
    verificationSourceHash: string;
  }[] = [];
  const acceptedRoots: string[] = [];
  const ordinaryChecks: {
    prompt: string;
    roleId: string;
    result: typeof agentTeamTaskResults.$inferSelect;
    evidence: ControllerVerificationArgs["evidence"];
    edgeId: string;
    trigger: "success" | "failure";
  }[] = [];
  let activation: {
    stageDecisionId: string;
    taskId: string;
    prompt: string;
  } | null = null;
  let current = source;
  for (
    let depth = 0;
    depth <=
    (compiled.version === "controller-sequential-cycles-v1"
      ? Math.min(
          definition.limits.maxTasks,
          definition.execution.graph.limits.maxControlTurns,
          1000,
        )
      : definition.execution.graph.limits.maxTransitions);
    depth++
  ) {
    const task = getAgentTeamTask(db, current.targetTaskId);
    if (
      visited.has(current.id) ||
      current.scopeId !== scope.id ||
      current.targetKind !== "stage" ||
      current.requestGeneration !== scope.requestGeneration ||
      current.ownerGeneration !== scope.ownerGeneration ||
      current.graphHash !== scope.graphHash ||
      current.cancelEpoch !== source.cancelEpoch ||
      current.targetRoleHash !==
        targetRoleHash(context, current.targetRoleId) ||
      current.payloadHash !== hashAgentTeamGraphPayload(current.input) ||
      task === null ||
      task.requestId !== scope.requestId ||
      task.parentTaskId !== scope.ownerTaskId ||
      task.roleId !== current.targetRoleId ||
      current.payloadHash !==
        hashAgentTeamGraphPayload([
          { type: "text", text: task.prompt, mentions: [] },
        ])
    )
      throw new AgentTeamStateError(
        "conflict",
        "Rework branch contains foreign or cyclic stage provenance",
      );
    visited.add(current.id);
    if (current.kind === "controller-dispatch") {
      if (
        current.edgeId !== compiled.dispatch.edgeId ||
        current.targetNodeId !== compiled.dispatch.targetNodeId ||
        current.targetRoleId !== compiled.dispatch.targetRoleId ||
        current.sourceResultId !== null ||
        reworks.some(
          (receipt, index) =>
            receipt.branchRootDecisionId !== current.id ||
            receipt.nextReworkOrdinal !== reworks.length - index,
        )
      )
        throw new AgentTeamStateError(
          "conflict",
          "Rework branch is not rooted at its exact initial D dispatch",
        );
      const sourceTransportIdentity = sourceTransport(context, db, current);
      if (
        current.waitEpoch !== sourceTransportIdentity.bootstrap.waitEpoch + 1 ||
        current.sourceHash !==
          dispatchSourceHash(
            context,
            sourceTransportIdentity.input,
            sourceTransportIdentity.requestId,
            sourceTransportIdentity.turnId,
            sourceTransportIdentity.source,
            current.edgeId,
            task.prompt,
          )
      )
        throw new AgentTeamStateError(
          "conflict",
          "Initial D branch dispatch source hash changed",
        );
      if (activation === null && current.targetNodeId === source.targetNodeId)
        activation = {
          stageDecisionId: current.id,
          taskId: task.id,
          prompt: task.prompt,
        };
      if (activation === null)
        throw new AgentTeamStateError(
          "conflict",
          "Rework original business activation is unavailable",
        );
      const canonicalSpecification = {
        stageDecisionId: current.id,
        taskId: task.id,
        prompt: task.prompt,
      };
      if (acceptedRoots.some((root) => root !== current.id))
        throw new AgentTeamStateError(
          "conflict",
          "Accepted lineage changed its initial branch",
        );
      for (const check of ordinaryChecks) {
        if (
          check.prompt !==
          ordinaryCyclesPrompt(
            canonicalSpecification,
            check.roleId,
            check.result,
            check.evidence,
            check.edgeId,
            check.trigger,
          )
        )
          throw new AgentTeamStateError(
            "conflict",
            "Ordinary activation changed its canonical business specification",
          );
      }
      return {
        canonicalSpecification,
        ancestry,
        root: current.id,
        committedReworks: reworks.length,
        activation,
        validatedReviewIds,
      };
    }
    if (
      current.kind !== "result-edge" ||
      current.sourceResultId === null ||
      current.verifierInputId === null
    )
      throw new AgentTeamStateError(
        "conflict",
        "Rework branch stage has no exact source result",
      );
    const result = db
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, current.sourceResultId))
      .get();
    const review = getAgentTeamManagedInput(db, current.verifierInputId);
    const run =
      review === null
        ? undefined
        : db
            .select()
            .from(queuedTaskRuns)
            .where(eq(queuedTaskRuns.queuedMessageId, review.queuedMessageId))
            .get();
    const producer = db
      .select()
      .from(agentTeamGraphDecisions)
      .where(
        and(
          eq(agentTeamGraphDecisions.scopeId, scope.id),
          eq(agentTeamGraphDecisions.kind, "review"),
          eq(agentTeamGraphDecisions.targetInputId, current.verifierInputId),
        ),
      )
      .get();
    const previous =
      result === undefined
        ? undefined
        : db
            .select()
            .from(agentTeamGraphDecisions)
            .where(
              and(
                eq(agentTeamGraphDecisions.scopeId, scope.id),
                eq(agentTeamGraphDecisions.targetKind, "stage"),
                eq(agentTeamGraphDecisions.targetTaskId, result.taskId),
              ),
            )
            .get();
    if (
      result === undefined ||
      review === null ||
      producer === undefined ||
      previous === undefined ||
      run === undefined ||
      result.evidence === null ||
      result.requestGeneration !== current.requestGeneration ||
      result.taskGeneration !== previous.targetTaskGeneration ||
      result.verifierKind !== "managed-input" ||
      result.verifierInputId !== review.id ||
      producer.sourceResultId !== result.id ||
      producer.sourceInputId !== result.inputId ||
      producer.cancelEpoch !== current.cancelEpoch ||
      producer.requestGeneration !== scope.requestGeneration ||
      producer.ownerGeneration !== scope.ownerGeneration ||
      producer.targetTaskId !== scope.ownerTaskId ||
      producer.targetThreadId !== scope.controlThreadId ||
      current.sourceInputId !== review.id ||
      current.waitEpoch !== producer.waitEpoch + 1 ||
      review.resultIds.length !== 1 ||
      review.resultIds[0] !== result.id ||
      !["succeeded", "failed"].includes(result.terminalState)
    )
      throw new AgentTeamStateError(
        "conflict",
        "Rework branch lost its exact immutable review producer",
      );
    if (result.verdict === "rejected") {
      const receipt = parseReworkReceipt(producer);
      const edge = reworkRoute(context, previous);
      if (
        receipt === null ||
        receipt.kind !== "reserved" ||
        receipt.stageDecisionId !== current.id ||
        receipt.sourceStageDecisionId !== previous.id ||
        receipt.edgeId !== edge.id ||
        current.edgeId !== edge.id ||
        current.targetNodeId !== previous.targetNodeId ||
        receipt.verificationSourceHash !== current.sourceHash ||
        receipt.verificationSourceHash !==
          reworkVerificationHash(
            context,
            result,
            review,
            run,
            result.evidence,
            receipt,
            producer.cancelEpoch,
            current,
          )
      )
        throw new AgentTeamStateError(
          "conflict",
          "Rework branch receipt differs from its frozen stage and verification hash",
        );
      reworks.push(receipt);
      validatedReviewIds.add(producer.id);
      ancestry.push({
        stageDecisionId: previous.id,
        reviewDecisionId: producer.id,
        resultId: result.id,
        verificationSourceHash: receipt.verificationSourceHash,
      });
    } else if (compiled.version === "controller-sequential-cycles-v1") {
      const receipt = parseAcceptedReceipt(producer);
      if (
        receipt === null ||
        receipt.kind !== "stage-reserved" ||
        result.verdict !== "accepted"
      )
        throw new AgentTeamStateError(
          "conflict",
          "Ordinary stage lacks its immutable accepted producer",
        );
      validateAcceptedProof(
        db,
        context,
        previous,
        producer,
        result,
        review,
        run,
        receipt,
        current,
        result.evidence,
      );
      acceptedRoots.push(receipt.branchRootDecisionId);
      validatedReviewIds.add(producer.id);
      ancestry.push({
        stageDecisionId: previous.id,
        reviewDecisionId: producer.id,
        resultId: result.id,
        verificationSourceHash: receipt.verificationSourceHash,
      });
      ordinaryChecks.push({
        prompt: task.prompt,
        roleId: task.roleId,
        result,
        evidence: result.evidence,
        edgeId: receipt.edgeId,
        trigger: receipt.trigger,
      });
      if (activation === null)
        activation = {
          stageDecisionId: current.id,
          taskId: task.id,
          prompt: task.prompt,
        };
    } else {
      const edge = controllerOutcomeEdge(context, result, previous);
      if (
        result.verdict !== "accepted" ||
        edge.to.kind !== "stage" ||
        compiled.recovery === null ||
        edge.id !== compiled.recovery.edgeId ||
        current.edgeId !== edge.id ||
        current.targetNodeId !== compiled.recovery.targetNodeId ||
        current.sourceHash !==
          controllerVerificationSourceHash(
            context,
            result,
            review,
            run,
            edge.id,
            result.evidence,
          ) ||
        parseReworkReceipt(producer) !== null ||
        task.prompt !==
          `Recover from the accepted failed stage report ${result.id} of task ${result.taskId}.\nComplete recorded controller verification evidence:\n${JSON.stringify(result.evidence)}\n[Exact stored raw report; original provider output truncated: ${result.outputTruncated}]\n${result.output}\n[End exact stored raw report]`
      )
        throw new AgentTeamStateError(
          "conflict",
          "Sequential F routing changed the frozen initial-D branch",
        );
      if (activation === null && current.targetNodeId === source.targetNodeId)
        activation = {
          stageDecisionId: current.id,
          taskId: task.id,
          prompt: task.prompt,
        };
    }
    current = previous;
  }
  throw new AgentTeamStateError(
    "conflict",
    "Rework branch exceeds its accepted traversal validation bound",
  );
}
function requireReworkReceipt(
  db: DbQueryConnection,
  ownership: NonNullable<ReturnType<typeof controllerVerificationOwnership>>,
) {
  const receipt = parseReworkReceipt(ownership.reviewDecision);
  const { scope, result, review, stage, run } = ownership;
  const edge = reworkRoute(ownership, stage);
  const branch = stageBranch(db, ownership, stage);
  const effects = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.sourceResultId, result.id),
        eq(agentTeamGraphDecisions.verifierInputId, review.id),
        inArray(agentTeamGraphDecisions.kind, ["result-edge", "finalize"]),
      ),
    )
    .all();
  if (
    receipt === null ||
    result.verdict !== "rejected" ||
    result.evidence === null ||
    result.verifierKind !== "managed-input" ||
    result.verifierInputId !== review.id ||
    receipt.sourceStageDecisionId !== stage.id ||
    receipt.branchRootDecisionId !== branch.root ||
    receipt.nextReworkOrdinal !== branch.committedReworks + 1 ||
    receipt.edgeId !== edge.id ||
    receipt.verificationSourceHash !==
      reworkVerificationHash(
        ownership,
        result,
        review,
        run,
        result.evidence,
        receipt,
        ownership.reviewDecision.cancelEpoch,
        receipt.kind === "reserved"
          ? (effects.find((effect) => effect.id === receipt.stageDecisionId) ??
              null)
          : null,
      )
  )
    throw new AgentTeamStateError(
      "conflict",
      "Verified rejected graph report has no immutable matching rework disposition",
    );
  if (receipt.kind === "budget-exhausted") {
    if (effects.length !== 0)
      throw new AgentTeamStateError(
        "conflict",
        "Exhausted rework disposition cannot own a stage effect",
      );
    return { receipt, effect: null };
  }
  const effect = effects[0];
  const task =
    effect === undefined ? null : getAgentTeamTask(db, effect.targetTaskId);
  if (
    effects.length !== 1 ||
    effect === undefined ||
    task === null ||
    effect.id !== receipt.stageDecisionId ||
    effect.kind !== "result-edge" ||
    effect.targetKind !== "stage" ||
    effect.edgeId !== edge.id ||
    effect.targetNodeId !== stage.targetNodeId ||
    effect.targetRoleId !== stage.targetRoleId ||
    effect.targetTaskId === stage.targetTaskId ||
    effect.targetTaskGeneration !== 0 ||
    task.parentTaskId !== scope.ownerTaskId ||
    task.requestId !== scope.requestId ||
    task.roleId !== stage.targetRoleId ||
    effect.sourceInputId !== review.id ||
    effect.sourceHash !== receipt.verificationSourceHash ||
    effect.createdAt !== receipt.decidedAt ||
    effect.graphHash !== scope.graphHash ||
    effect.requestGeneration !== scope.requestGeneration ||
    effect.ownerGeneration !== scope.ownerGeneration ||
    effect.cancelEpoch !== ownership.reviewDecision.cancelEpoch ||
    effect.waitEpoch !== ownership.reviewDecision.waitEpoch + 1 ||
    effect.payloadHash !== hashAgentTeamGraphPayload(effect.input) ||
    effect.targetRoleHash !== targetRoleHash(ownership, stage.targetRoleId)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Rejected rework reservation differs from its immutable review receipt",
    );
  return { receipt, effect };
}
export function getAgentTeamControllerReworkSourceResult(
  db: DbQueryConnection,
  inputId: string,
): {
  result: typeof agentTeamTaskResults.$inferSelect;
  activation: { stageDecisionId: string; taskId: string; prompt: string };
} | null {
  const disposition = getAgentTeamGraphInputDisposition(db, inputId);
  if (disposition?.kind !== "stage") return null;
  const chain = requireAgentTeamControllerManagedInputChain(db, inputId);
  const context = requireAgentTeamControllerStageTaskContext(
    db,
    chain.execution.taskId,
    Date.now(),
  );
  if (
    context.compiled.version !== "controller-sequential-rework-v1" ||
    context.decision.kind !== "result-edge"
  )
    return null;
  const effect = context.decision;
  if (
    effect.sourceResultId === null ||
    effect.verifierInputId === null ||
    effect.targetInputId !== chain.initial.id
  )
    throw new AgentTeamStateError(
      "conflict",
      "Rework source read has no exact initial stage binding",
    );
  requireGraphInputLeaf(db, inputId, chain.execution.id);
  const run = db
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, chain.input.queuedMessageId))
    .get();
  const thread = getThread(db, chain.execution.threadId);
  if (
    run === undefined ||
    thread === null ||
    run.state !== "running" ||
    run.requestId === null ||
    run.turnId === null ||
    run.providerId === null ||
    run.threadId !== chain.execution.threadId ||
    thread.status !== "active" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    run.providerId !== thread.providerId ||
    run.providerSessionId !== thread.providerSessionId ||
    chain.execution.stopRequestedAt !== null
  )
    throw new AgentTeamStateError(
      "stopped",
      "Only the current admitted rework stage can read its predecessor",
    );
  requireAgentTeamRoleAccountBinding(db, {
    request: context.request,
    roleId: context.task.roleId,
    threadId: thread.id,
  });
  const result = db
    .select()
    .from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, effect.sourceResultId))
    .get();
  if (result === undefined)
    throw new AgentTeamStateError(
      "conflict",
      "Exact rework predecessor result is unavailable",
    );
  if (result.verdict !== "rejected") return null;
  if (result.evidence === null)
    throw new AgentTeamStateError(
      "conflict",
      "Exact rework predecessor evidence is unavailable",
    );
  const ownership = controllerVerificationOwnership(db, {
    resultId: result.id,
    verdict: "rejected",
    evidence: result.evidence,
    verifier: { kind: "managed-input", inputId: effect.verifierInputId },
  });
  if (
    ownership === null ||
    requireReworkReceipt(db, ownership).effect?.id !== effect.id
  )
    throw new AgentTeamStateError(
      "conflict",
      "Rework predecessor differs from its immutable reserved activation",
    );
  const branch = stageBranch(db, context, effect);
  return { result, activation: branch.activation };
}

export function getAgentTeamControllerCurrentReworkDisposition(
  db: DbQueryConnection,
  scopeId: string,
): ReworkReceipt | null {
  const currentScope = db
    .select()
    .from(agentTeamGraphScopes)
    .where(eq(agentTeamGraphScopes.id, scopeId))
    .get();
  if (currentScope === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Current rework scope is unavailable",
    );
  if (
    currentScope.phase === "closed" ||
    currentScope.phase === "cancel_pending"
  )
    return null;
  const request = getAgentTeamRequest(db, currentScope.requestId);
  const owner = getAgentTeamTask(db, currentScope.ownerTaskId);
  if (request === null || owner === null)
    throw new AgentTeamStateError(
      "conflict",
      "Current rework scope owner is unavailable",
    );
  const execution = getAgentTeamExecutionByThread(
    db,
    currentScope.controlThreadId,
  );
  if (
    request.generation !== currentScope.requestGeneration ||
    owner.generation !== currentScope.ownerGeneration ||
    request.status === "cancelled" ||
    owner.status === "cancelled" ||
    execution?.stopRequestedAt != null
  )
    return null;
  const context = requireAgentTeamControllerScopeContext(db, scopeId);
  if (context.scope.currentControlInputId === null) return null;
  const decision = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scopeId),
        eq(agentTeamGraphDecisions.kind, "review"),
        eq(
          agentTeamGraphDecisions.targetInputId,
          context.scope.currentControlInputId,
        ),
      ),
    )
    .get();
  if (decision === undefined || parseReworkReceipt(decision) === null)
    return null;
  const result =
    decision.sourceResultId === null
      ? undefined
      : db
          .select()
          .from(agentTeamTaskResults)
          .where(eq(agentTeamTaskResults.id, decision.sourceResultId))
          .get();
  if (result === undefined || result.evidence === null)
    throw new AgentTeamStateError(
      "conflict",
      "Rework disposition source evidence is unavailable",
    );
  const ownership = controllerVerificationOwnership(db, {
    resultId: result.id,
    verdict: "rejected",
    evidence: result.evidence,
    verifier: {
      kind: "managed-input",
      inputId: context.scope.currentControlInputId,
    },
  });
  if (ownership === null)
    throw new AgentTeamStateError(
      "conflict",
      "Rework disposition has no controller verification owner",
    );
  const verified = requireReworkReceipt(db, ownership);
  if (
    decision.cancelEpoch !== context.scope.cancelEpoch ||
    context.scope.phase !== "blocked"
  )
    throw new AgentTeamStateError(
      "conflict",
      "Current rework disposition lost its exact active review epoch",
    );
  if (decision.waitEpoch + 1 !== context.scope.waitEpoch) {
    if (
      verified.receipt.kind === "reserved" &&
      verified.effect !== null &&
      context.scope.waitEpoch === decision.waitEpoch + 2
    ) {
      const successors = db
        .select()
        .from(agentTeamGraphDecisions)
        .where(
          and(
            eq(agentTeamGraphDecisions.scopeId, scopeId),
            eq(agentTeamGraphDecisions.kind, "review"),
            eq(agentTeamGraphDecisions.state, "reserved"),
            eq(agentTeamGraphDecisions.waitEpoch, context.scope.waitEpoch),
            eq(agentTeamGraphDecisions.cancelEpoch, context.scope.cancelEpoch),
          ),
        )
        .all();
      if (successors.length === 1) {
        const next = requireControllerReviewDecision(
          db,
          successors[0]!,
          Date.now(),
        );
        if (
          next.stageDecision.id === verified.effect.id &&
          next.result.taskId === verified.effect.targetTaskId &&
          next.scope.currentControlInputId === decision.targetInputId
        )
          return null;
      }
    }
    throw new AgentTeamStateError(
      "conflict",
      "Current rework disposition lost its exact active review epoch",
    );
  }
  return verified.receipt;
}

export function getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
  db: DbQueryConnection,
  scopeId: string,
): AgentTeamControllerAcceptedOutcomeDisposition | null {
  const currentScope = db
    .select()
    .from(agentTeamGraphScopes)
    .where(eq(agentTeamGraphScopes.id, scopeId))
    .get();
  if (currentScope === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Current accepted outcome scope is unavailable",
    );
  if (
    currentScope.phase === "closed" ||
    currentScope.phase === "cancel_pending"
  )
    return null;
  const request = getAgentTeamRequest(db, currentScope.requestId);
  const owner = getAgentTeamTask(db, currentScope.ownerTaskId);
  if (request === null || owner === null)
    throw new AgentTeamStateError(
      "conflict",
      "Current accepted outcome scope owner is unavailable",
    );
  const execution = getAgentTeamExecutionByThread(
    db,
    currentScope.controlThreadId,
  );
  if (
    request.generation !== currentScope.requestGeneration ||
    owner.generation !== currentScope.ownerGeneration ||
    request.status === "cancelled" ||
    owner.status === "cancelled" ||
    execution?.stopRequestedAt != null
  )
    return null;
  if (currentScope.compilerVersion !== "controller-sequential-cycles-v1")
    return null;
  const context = requireAgentTeamControllerScopeContext(db, scopeId);
  if (context.scope.currentControlInputId === null) return null;
  const decision = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scopeId),
        eq(agentTeamGraphDecisions.kind, "review"),
        eq(
          agentTeamGraphDecisions.targetInputId,
          context.scope.currentControlInputId,
        ),
      ),
    )
    .get();
  if (decision === undefined || parseAcceptedReceipt(decision) === null)
    return null;
  const result =
    decision.sourceResultId === null
      ? undefined
      : db
          .select()
          .from(agentTeamTaskResults)
          .where(eq(agentTeamTaskResults.id, decision.sourceResultId))
          .get();
  if (result === undefined || result.evidence === null)
    throw new AgentTeamStateError(
      "conflict",
      "Accepted outcome disposition source evidence is unavailable",
    );
  const ownership = controllerVerificationOwnership(db, {
    resultId: result.id,
    verdict: "accepted",
    outcome: parseAcceptedReceipt(decision)!.trigger,
    evidence: result.evidence,
    verifier: {
      kind: "managed-input",
      inputId: context.scope.currentControlInputId,
    },
  });
  if (ownership === null)
    throw new AgentTeamStateError(
      "conflict",
      "Accepted outcome disposition has no controller verification owner",
    );
  const verified = requireAcceptedReceipt(db, ownership);
  if (
    decision.cancelEpoch !== context.scope.cancelEpoch ||
    context.scope.phase !==
      (verified.receipt.kind === "controller-return" ? "finalizing" : "blocked")
  )
    throw new AgentTeamStateError(
      "conflict",
      "Current accepted outcome disposition lost its exact active review epoch",
    );
  if (decision.waitEpoch + 1 !== context.scope.waitEpoch) {
    if (
      verified.receipt.kind === "stage-reserved" &&
      verified.effect !== null &&
      context.scope.waitEpoch === decision.waitEpoch + 2
    ) {
      const successors = db
        .select()
        .from(agentTeamGraphDecisions)
        .where(
          and(
            eq(agentTeamGraphDecisions.scopeId, scopeId),
            eq(agentTeamGraphDecisions.kind, "review"),
            eq(agentTeamGraphDecisions.state, "reserved"),
            eq(agentTeamGraphDecisions.waitEpoch, context.scope.waitEpoch),
            eq(agentTeamGraphDecisions.cancelEpoch, context.scope.cancelEpoch),
          ),
        )
        .all();
      if (successors.length === 1) {
        const next = requireControllerReviewDecision(
          db,
          successors[0]!,
          Date.now(),
        );
        if (
          next.stageDecision.id === verified.effect.id &&
          next.result.taskId === verified.effect.targetTaskId &&
          next.scope.currentControlInputId === decision.targetInputId
        )
          return null;
      }
    }
    throw new AgentTeamStateError(
      "conflict",
      "Current accepted outcome disposition lost its exact active review epoch",
    );
  }
  return verified.receipt;
}

export type AgentTeamControllerStageSourceContext = {
  canonicalSpecification: {
    stageDecisionId: string;
    taskId: string;
    prompt: string;
  };
  ordinaryActivation:
    | { kind: "canonical"; stageDecisionId: string; taskId: string }
    | {
        kind: "activation";
        stageDecisionId: string;
        taskId: string;
        prompt: string;
      };
  currentStage: {
    stageDecisionId: string;
    nodeId: string;
    roleId: string;
    roleHash: string;
    instructionsRevision: number;
  };
  incoming: null | {
    reviewDecisionId: string;
    sourceStageDecisionId: string;
    sourceResultId: string;
    sourceInputId: string;
    verifierInputId: string;
    edgeId: string;
    verificationSourceHash: string;
    verdict: "accepted" | "rejected";
    businessOutcome: "success" | "failure" | null;
  };
  ancestry: {
    stageDecisionId: string;
    reviewDecisionId: string;
    resultId: string;
    verificationSourceHash: string;
  }[];
};
function fanoutStageSourceBranch(
  db: DbQueryConnection,
  context: ReturnType<typeof requireAgentTeamControllerStageTaskContext>,
) {
  const { decision, scope } = context;
  const branch = requireFanoutStageBranch(db, context, decision);
  const canonical = getDecision(
    db,
    branch.metadata.provenance.originalBusinessRootDecisionId,
  );
  const task = getAgentTeamTask(db, canonical.targetTaskId);
  const activation = getAgentTeamTask(db, decision.targetTaskId);
  if (
    task === null ||
    activation === null ||
    canonical.scopeId !== scope.id ||
    canonical.kind !== "controller-dispatch" ||
    canonical.targetKind !== "stage" ||
    canonical.requestGeneration !== scope.requestGeneration ||
    canonical.ownerGeneration !== scope.ownerGeneration ||
    canonical.cancelEpoch !== scope.cancelEpoch ||
    canonical.graphHash !== scope.graphHash ||
    canonical.targetTaskGeneration !== task.generation ||
    task.requestId !== scope.requestId ||
    task.parentTaskId !== scope.ownerTaskId ||
    canonical.payloadHash !== hashAgentTeamGraphPayload(canonical.input) ||
    canonical.payloadHash !==
      hashAgentTeamGraphPayload([
        { type: "text", text: task.prompt, mentions: [] },
      ])
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout source lost its complete canonical business specification",
    );
  const ancestry: AgentTeamControllerStageSourceContext["ancestry"] = fanoutOwnReworkAncestors(
    db, scope.id, branch.root.id, decision.id, context.definition.execution.graph.limits.maxControlTurns,
  );
  if (branch.metadata.provenance.kind === "fork-member") {
    const producer = getDecision(
      db,
      branch.metadata.provenance.forkReviewDecisionId,
    );
    const { receipt } = getAgentTeamFanoutReviewHashes(
      producer.reviewFanoutDisposition,
    );
    if (
      receipt.kind !== "fork-reserved" ||
      receipt.originalBusinessRootDecisionId !== canonical.id
    )
      throw new AgentTeamStateError(
        "conflict",
        "Fanout source ancestry changed its canonical root",
      );
    ancestry.push({
      stageDecisionId: receipt.sourceStageDecisionId,
      reviewDecisionId: producer.id,
      resultId: receipt.sourceResultId,
      verificationSourceHash: receipt.verificationSourceHash,
    });
    const source = getDecision(db, receipt.sourceStageDecisionId);
    ancestry.push(...fanoutOwnReworkAncestors(db, scope.id, canonical.id, source.id,
      context.definition.execution.graph.limits.maxControlTurns));
  }
  return {
    canonicalSpecification: {
      stageDecisionId: canonical.id,
      taskId: task.id,
      prompt: task.prompt,
    },
    activation: {
      stageDecisionId: decision.id,
      taskId: activation.id,
      prompt: activation.prompt,
    },
    ancestry,
  };
}
function regionStageSourceBranch(
  db: DbQueryConnection,
  context: ReturnType<typeof requireAgentTeamControllerStageTaskContext>,
) {
  const { scope, decision } = context;
  const state = regionState(scope);
  const { visit } = liveRegionVisit(scope, decision.id);
  if (decision.capacityState !== "held")
    throw new AgentTeamStateError("stopped", "Region source requires an admitted stage");
  const canonical = getDecision(db, state.visits[0]!.id);
  const task = getAgentTeamTask(db, canonical.targetTaskId)!;
  const activation = getAgentTeamTask(db, decision.targetTaskId)!;
  const ancestry: AgentTeamControllerStageSourceContext["ancestry"] = [];
  const seen = new Set<string>();
  const pending = [...visit.sourceVisitIds].sort((a, b) =>
    Number(state.receipts.find((item) => item.visitId === b)?.resultId === decision.sourceResultId) -
    Number(state.receipts.find((item) => item.visitId === a)?.resultId === decision.sourceResultId));
  for (let index = 0; index < pending.length; index++) {
    const id = pending[index]!;
    if (seen.has(id)) continue;
    seen.add(id);
    const source = state.visits.find((item) => item.id === id);
    const receipt = state.receipts.find((item) => item.visitId === id);
    if (!source || !receipt)
      throw new AgentTeamStateError("conflict", "Region source ancestry lost a verified visit");
    requireRegionProducerSettled(db, scope, receipt);
    const review = db.select().from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.targetInputId, receipt.reviewInputId)).get();
    if (!review) throw new AgentTeamStateError("conflict", "Region source ancestry lost its verifier");
    ancestry.push({ stageDecisionId: id, reviewDecisionId: review.id,
      resultId: receipt.resultId, verificationSourceHash: receipt.sourceHash });
    pending.push(...source.sourceVisitIds.filter((parent) => !seen.has(parent)));
  }
  return {
    canonicalSpecification: { stageDecisionId: canonical.id, taskId: task.id, prompt: task.prompt },
    activation: { stageDecisionId: decision.id, taskId: activation.id, prompt: activation.prompt },
    ancestry,
  };
}
function requireStageSourceAccess(db: DbQueryConnection, inputId: string) {
  const disposition = getAgentTeamGraphInputDisposition(db, inputId);
  if (disposition?.kind !== "stage") return null;
  const chain = requireAgentTeamControllerManagedInputChain(db, inputId);
  const context = requireAgentTeamControllerStageTaskContext(
    db,
    chain.execution.taskId,
    Date.now(),
  );
  if (
    context.compiled.version !== "controller-sequential-cycles-v1" &&
    context.compiled.version !== "controller-fanout-v1" &&
    context.compiled.version !== "controller-regions-v1"
  )
    return null;
  if (context.decision.targetInputId !== chain.initial.id)
    throw new AgentTeamStateError(
      "conflict",
      "Cycles source context lost its exact initial stage binding",
    );
  requireGraphInputLeaf(db, inputId, chain.execution.id);
  const run = db
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, chain.input.queuedMessageId))
    .get();
  const thread = getThread(db, chain.execution.threadId);
  if (
    run === undefined ||
    thread === null ||
    run.state !== "running" ||
    run.requestId === null ||
    run.turnId === null ||
    run.providerId === null ||
    run.threadId !== chain.execution.threadId ||
    thread.status !== "active" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    run.providerId !== thread.providerId ||
    run.providerSessionId !== thread.providerSessionId ||
    chain.execution.stopRequestedAt !== null
  )
    throw new AgentTeamStateError(
      "stopped",
      "Only the current admitted cycles stage leaf can read its source context",
    );
  requireAgentTeamRoleAccountBinding(db, {
    request: context.request,
    roleId: context.task.roleId,
    threadId: thread.id,
  });
  if (context.compiled.version === "controller-fanout-v1") {
    const lease = parseAgentTeamFanoutAdmissionLease(
      context.decision.admissionLease,
    );
    if (
      context.decision.capacityState !== "held" ||
      lease.intent.kind !== "stage" ||
      lease.intent.ownerSourceHash !==
        fanoutStageInputSourceHash(db, context.decision, chain.input) ||
      lease.binding.inputId !== inputId ||
      lease.binding.executionId !== chain.execution.id ||
      lease.binding.queuedMessageId !== chain.input.queuedMessageId ||
      lease.admission === null ||
      lease.admission.kind !== "stage" ||
      lease.admission.requestId !== lease.admission.originalRequestId ||
      lease.admission.originalRequestId !== run.originalRequestId ||
      lease.admission.providerId !== run.providerId ||
      lease.admission.providerSessionId !== run.providerSessionId
    )
      throw new AgentTeamStateError(
        "stopped",
        "Fanout source requires its exact current issued stage lease",
      );
  }
  const branch =
    context.compiled.version === "controller-regions-v1"
      ? regionStageSourceBranch(db, context)
      : context.compiled.version === "controller-fanout-v1"
      ? fanoutStageSourceBranch(db, context)
      : stageBranch(db, context, context.decision);
  return { context, chain, branch };
}
export function getAgentTeamControllerStageSourceContext(
  db: DbQueryConnection,
  inputId: string,
): AgentTeamControllerStageSourceContext | null {
  const access = requireStageSourceAccess(db, inputId);
  if (access === null) return null;
  const { context, branch } = access;
  const nearest = branch.ancestry[0];
  let incoming: AgentTeamControllerStageSourceContext["incoming"] = null;
  if (nearest !== undefined) {
    const producer = getDecision(db, nearest.reviewDecisionId);
    const result = db
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, nearest.resultId))
      .get();
    const receipt = parseAcceptedReceipt(producer);
    const regionReceipt = context.compiled.version === "controller-regions-v1"
      ? regionState(context.scope).receipts.find((item) => item.resultId === nearest.resultId)
      : null;
    const fanoutReceipt =
      context.compiled.version === "controller-fanout-v1"
        ? getAgentTeamFanoutReviewHashes(producer.reviewFanoutDisposition)
            .receipt
        : null;
    if (
      result === undefined ||
      producer.targetInputId === null ||
      producer.sourceInputId !== result.inputId ||
      (result.verdict !== "accepted" && result.verdict !== "rejected")
    )
      throw new AgentTeamStateError(
        "conflict",
        "Cycles source context lost its verified immediate predecessor",
      );
    incoming = {
      reviewDecisionId: producer.id,
      sourceStageDecisionId: nearest.stageDecisionId,
      sourceResultId: result.id,
      sourceInputId: result.inputId,
      verifierInputId: producer.targetInputId,
      edgeId:
        regionReceipt ? context.decision.edgeId! : fanoutReceipt?.kind === "fork-reserved"
          ? context.decision.edgeId!
          : fanoutReceipt?.kind === "rework-reserved" ? fanoutReceipt.edgeId
          : (receipt?.edgeId ?? parseReworkReceipt(producer)!.edgeId),
      verificationSourceHash: nearest.verificationSourceHash,
      verdict: result.verdict,
      businessOutcome:
        regionReceipt ? (regionReceipt.outcome === "rework" ? null : regionReceipt.outcome) : fanoutReceipt?.verdict === "accepted"
          ? fanoutReceipt.trigger
          : (receipt?.trigger ?? null),
    };
  }
  return {
    canonicalSpecification: branch.canonicalSpecification,
    ordinaryActivation:
      branch.activation.stageDecisionId ===
      branch.canonicalSpecification.stageDecisionId
        ? {
            kind: "canonical",
            stageDecisionId: branch.activation.stageDecisionId,
            taskId: branch.activation.taskId,
          }
        : { kind: "activation", ...branch.activation },
    currentStage: {
      stageDecisionId: context.decision.id,
      nodeId: context.decision.targetNodeId!,
      roleId: context.task.roleId,
      roleHash: context.decision.targetRoleHash,
      instructionsRevision: context.definition.roles.find(
        (role) => role.id === context.task.roleId,
      )!.instructions.revision,
    },
    incoming,
    ancestry: branch.ancestry,
  };
}
export function listAgentTeamControllerStageSourceResults(
  db: DbQueryConnection,
  args: { inputId: string; afterResultId?: string; limit: number },
) {
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 100)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid cycles source page limit",
    );
  const access = requireStageSourceAccess(db, args.inputId);
  if (access === null) return [];
  const resultIds = access.branch.ancestry.map((ancestor) => ancestor.resultId);
  if (
    args.afterResultId !== undefined &&
    !resultIds.includes(args.afterResultId) &&
    !access.chain.input.resultIds.includes(args.afterResultId)
  )
    throw new AgentTeamStateError(
      "invalid",
      "Cycles source cursor is outside this exact ancestry and owned input",
    );
  if (resultIds.length === 0) return [];
  return db
    .select()
    .from(agentTeamTaskResults)
    .where(
      and(
        inArray(agentTeamTaskResults.id, resultIds),
        args.afterResultId === undefined
          ? undefined
          : gt(agentTeamTaskResults.id, args.afterResultId),
      ),
    )
    .orderBy(agentTeamTaskResults.id)
    .limit(args.limit)
    .all();
}

function controllerOutcomeEdge(
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  result: typeof agentTeamTaskResults.$inferSelect,
  stage: Decision,
) {
  const trigger =
    result.terminalState === "succeeded"
      ? "success"
      : result.terminalState === "failed"
        ? "failure"
        : null;
  const edge = context.definition.execution.graph.edges.find(
    (candidate) =>
      candidate.producer === "stage-outcome" &&
      candidate.from.nodeId === stage.targetNodeId &&
      candidate.trigger === trigger,
  );
  if (edge === undefined || edge.producer !== "stage-outcome")
    throw new AgentTeamStateError(
      "invalid",
      "Only an exact succeeded or failed raw stage report has a compiled business outcome",
    );
  return edge;
}
function controllerVerificationSourceHash(
  context: ReturnType<typeof requireAgentTeamControllerScopeContext>,
  result: typeof agentTeamTaskResults.$inferSelect,
  review: typeof agentTeamManagedInputs.$inferSelect,
  run: typeof queuedTaskRuns.$inferSelect,
  edgeId: string,
  evidence: ControllerVerificationArgs["evidence"],
) {
  return hashAgentTeamGraphPayload({
    kind: "controller-verification",
    scopeId: context.scope.id,
    compiledPlanHash: context.scope.compiledPlanHash,
    resultId: result.id,
    sourceInputId: result.inputId,
    taskGeneration: result.taskGeneration,
    requestGeneration: result.requestGeneration,
    actualRequestId: result.actualRequestId,
    turnId: result.turnId,
    providerId: result.providerId,
    providerSessionId: result.providerSessionId,
    terminalState: result.terminalState,
    output: result.output,
    outputEventSequence: result.outputEventSequence,
    outputTruncated: result.outputTruncated,
    verifierInputId: review.id,
    verifierInputHash: review.queuedContentHash,
    verifierRequestId: run.requestId,
    verifierTurnId: run.turnId,
    verifierProviderId: run.providerId,
    verifierProviderSessionId: run.providerSessionId,
    edgeId,
    evidence,
  });
}
function controllerVerificationOwnership(
  db: DbQueryConnection,
  args: ControllerVerificationArgs,
) {
  const outcomeProvided = Object.hasOwn(args, "outcome");
  const verifierPurpose =
    args.verifier.kind === "managed-input"
      ? getAgentTeamGraphInputDisposition(db, args.verifier.inputId)
      : null;
  const verifierScope =
    verifierPurpose?.kind === "controller-review"
      ? db
          .select()
          .from(agentTeamGraphScopes)
          .where(eq(agentTeamGraphScopes.id, verifierPurpose.scopeId))
          .get()
      : undefined;
  const acceptsOutcome =
    (verifierScope?.compilerVersion === "controller-sequential-cycles-v1" ||
      verifierScope?.compilerVersion === "controller-fanout-v1") &&
    args.verdict === "accepted";
  if (
    acceptsOutcome
      ? !outcomeProvided ||
        (args.outcome !== "success" && args.outcome !== "failure")
      : outcomeProvided
  )
    throw new AgentTeamStateError(
      "invalid",
      "Business outcome is required only for an accepted cycles chief review and forbidden elsewhere",
    );
  const result = db
    .select()
    .from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, args.resultId))
    .get();
  const task =
    result === undefined ? null : getAgentTeamTask(db, result.taskId);
  const request =
    task === null ? null : getAgentTeamRequest(db, task.requestId);
  if (result === undefined || task === null || request === null)
    throw new AgentTeamStateError(
      "not_found",
      "Graph verification result ownership is unavailable",
    );
  if (!isAgentTeamControllerGraphDefinition(request.snapshot)) return null;
  if (task.parentTaskId === null) {
    if (
      args.verifier.kind !== "owner" ||
      getAgentTeamGraphInputDisposition(db, result.inputId)?.kind !==
        "controller-finalize"
    )
      throw new AgentTeamStateError(
        "invalid",
        "Only the genuine final chief report may receive owner verification",
      );
    return null;
  }
  if (args.verifier.kind === "owner")
    throw new AgentTeamStateError(
      "invalid",
      "Graph child reports require their admitted immediate parent verification",
    );
  const disposition = getAgentTeamGraphInputDisposition(
    db,
    args.verifier.inputId,
  );
  const stage = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.targetTaskId, task.id),
        eq(agentTeamGraphDecisions.targetKind, "stage"),
      ),
    )
    .get();
  if (stage === undefined) {
    if (
      disposition?.kind !== "stage" &&
      disposition?.kind !== "manual-descendant"
    )
      throw new AgentTeamStateError(
        "invalid",
        "Graph descendant result requires its immediate worker parent",
      );
    return null;
  }
  if (disposition?.kind !== "controller-review")
    throw new AgentTeamStateError(
      "invalid",
      "Top-level graph reports require their exact controller review input",
    );
  const decision = getDecision(db, disposition.decisionId);
  const context = requireAgentTeamControllerScopeContext(db, stage.scopeId);
  const review = getAgentTeamManagedInput(db, args.verifier.inputId);
  const execution =
    review === null
      ? undefined
      : db
          .select()
          .from(agentTeamTaskExecutions)
          .where(eq(agentTeamTaskExecutions.id, review.executionId))
          .get();
  const run =
    review === null
      ? undefined
      : db
          .select()
          .from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, review.queuedMessageId))
          .get();
  if (
    review === null ||
    execution === undefined ||
    run === undefined ||
    decision.scopeId !== stage.scopeId ||
    decision.sourceResultId !== result.id ||
    decision.sourceInputId !== result.inputId ||
    decision.targetInputId !== review.id ||
    decision.targetTaskId !== context.scope.ownerTaskId ||
    execution.taskId !== context.scope.ownerTaskId ||
    execution.threadId !== context.scope.controlThreadId ||
    review.kind !== "child-results" ||
    review.resultIds.length !== 1 ||
    review.resultIds[0] !== result.id ||
    review.cancellationIds.length !== 0 ||
    run.threadId !== execution.threadId ||
    run.requestId === null ||
    run.turnId === null ||
    run.providerId === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph result verification has no exact parent input and native source",
    );
  if (
    context.compiled.version === "controller-sequential-rework-v1" ||
    context.compiled.version === "controller-sequential-cycles-v1"
  )
    stageBranch(db, context, stage);
  const edge =
    args.verdict === "rejected"
      ? reworkRoute(context, stage)
      : context.compiled.version === "controller-sequential-cycles-v1"
        ? cyclesOutcomeEdge(context, stage, args.outcome!)
        : controllerOutcomeEdge(context, result, stage);
  const sourceHash = controllerVerificationSourceHash(
    context,
    result,
    review,
    run,
    edge.id,
    args.evidence,
  );
  return {
    ...context,
    result,
    stage,
    reviewDecision: decision,
    review,
    execution,
    run,
    edge,
    sourceHash,
  };
}
export function assertAgentTeamControllerVerificationAuthority(
  db: DbQueryConnection,
  args: ControllerVerificationArgs,
): void {
  const region = regionVerificationOwnership(db, args);
  if (region !== null) return;
  const fanout = fanoutVerificationOwnership(db, args);
  if (fanout !== null) {
    if (fanout.result.verdict !== "unverified")
      requireCommittedFanoutReceipt(db, fanout, args);
    return;
  }
  const context = controllerVerificationOwnership(db, args);
  if (context === null || context.result.verdict === "unverified") return;
  if (
    context.compiled.version === "controller-sequential-cycles-v1" &&
    context.result.verdict === "accepted"
  ) {
    const committed = requireAcceptedReceipt(db, context);
    if (committed.receipt.trigger !== args.outcome)
      throw new AgentTeamStateError(
        "conflict",
        "Accepted business outcome cannot be replaced",
      );
    return;
  }
  if (context.result.verdict === "rejected") {
    requireReworkReceipt(db, context);
    return;
  }
  const effect = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, context.scope.id),
        eq(agentTeamGraphDecisions.sourceResultId, context.result.id),
        eq(agentTeamGraphDecisions.verifierInputId, context.review.id),
        inArray(agentTeamGraphDecisions.kind, ["result-edge", "finalize"]),
      ),
    )
    .get();
  if (
    effect === undefined ||
    effect.sourceHash !== context.sourceHash ||
    context.result.verifierKind !== "managed-input" ||
    context.result.verifierInputId !== context.review.id
  )
    throw new AgentTeamStateError(
      "conflict",
      "Verified graph result has no immutable atomic outcome producer",
    );
}
function recordRejectedReworkInTransaction(
  tx: DbTransaction,
  ownership: NonNullable<ReturnType<typeof controllerVerificationOwnership>>,
  args: ControllerVerificationArgs,
) {
  const {
    scope,
    compiled,
    definition,
    request,
    result,
    review,
    reviewDecision,
    stage,
    run,
  } = ownership;
  if (
    compiled.version !== "controller-sequential-rework-v1" &&
    compiled.version !== "controller-sequential-cycles-v1"
  )
    throw new AgentTeamStateError(
      "invalid",
      "Rejected graph reports require explicit rework which is not enabled in this sequential subset",
    );
  const edge = reworkRoute(ownership, stage);
  if (parseReworkReceipt(reviewDecision) !== null)
    throw new AgentTeamStateError(
      "conflict",
      "Review rework disposition is immutable and already committed",
    );
  if (
    !threadQuiescent(tx, stage.targetThreadId, undefined, result.inputId) ||
    stage.capacityState !== "released"
  )
    throw new AgentTeamStateError(
      "stopped",
      "Rejected report source has not settled its exact native transport",
    );
  requireAgentTeamRoleAccountBinding(tx, {
    request,
    roleId: stage.targetRoleId,
    threadId: stage.targetThreadId,
  });
  const branch = stageBranch(tx, ownership, stage);
  const previous = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.kind, "review"),
        sql`${agentTeamGraphDecisions.reviewReworkDisposition} IS NOT NULL`,
      ),
    )
    .limit(definition.execution.graph.limits.maxControlTurns + 1)
    .all();
  if (previous.length > definition.execution.graph.limits.maxControlTurns)
    throw new AgentTeamStateError(
      "conflict",
      "Rework receipts exceed the accepted control-turn validation bound",
    );
  let committedReworks = 0;
  for (const producer of previous) {
    const parsed = parseReworkReceipt(producer)!;
    if (
      parsed.kind !== "reserved" ||
      parsed.branchRootDecisionId !== branch.root ||
      !branch.validatedReviewIds.has(producer.id)
    )
      throw new AgentTeamStateError(
        "conflict",
        "Current review is stale against its complete validated rework lineage",
      );
    committedReworks++;
  }
  if (committedReworks !== branch.committedReworks)
    throw new AgentTeamStateError(
      "conflict",
      "Current review is stale against its committed sequential rework lineage",
    );
  const policy = classifyAgentTeamControllerReworkLimit({
    compiled,
    sourceNodeId: stage.targetNodeId!,
    committedReworks,
  });
  const traversals = tx
    .select({ count: count() })
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.edgeId, edge.id),
      ),
    )
    .get()!.count;
  const visits = tx
    .select({ count: count() })
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.targetKind, "stage"),
        eq(agentTeamGraphDecisions.targetNodeId, stage.targetNodeId!),
      ),
    )
    .get()!.count;
  const tasks = tx
    .select({ count: count() })
    .from(agentTeamTasks)
    .where(eq(agentTeamTasks.requestId, request.id))
    .get()!.count;
  const limits = definition.execution.graph.limits;
  const exceeded: (typeof reworkBudgetReasons)[number][] = [];
  if (policy.kind === "budget-exhausted") exceeded.push("reworks-per-branch");
  if (scope.transitionCount >= limits.maxTransitions)
    exceeded.push("transitions");
  if (traversals >= limits.maxTraversalsPerEdge)
    exceeded.push("traversals-per-edge");
  if (visits >= limits.maxVisitsPerNode) exceeded.push("visits-per-node");
  if (tasks >= definition.limits.maxTasks) exceeded.push("tasks");
  if (scope.controlTurnCount >= limits.maxControlTurns)
    exceeded.push("control-turns");
  const now = Date.now();
  const common = {
    version: 1 as const,
    sourceStageDecisionId: stage.id,
    branchRootDecisionId: branch.root,
    edgeId: edge.id,
    nextReworkOrdinal: committedReworks + 1,
    verificationSourceHash: "0".repeat(64),
    decidedAt: now,
  };
  const receipt: ReworkReceipt =
    exceeded.length === 0
      ? {
          ...common,
          kind: "reserved",
          stageDecisionId: "team_graph_decision_" + nanoid(),
        }
      : { ...common, kind: "budget-exhausted", exceeded };
  if (receipt.kind === "reserved") {
    const targetRole = definition.roles.find(
      (role) => role.id === stage.targetRoleId,
    )!;
    stageInstructions(compiled, {
      definition,
      requestPermissionCeiling: compiled.requestPermissionCeiling,
      stageNodeId: stage.targetNodeId!,
      descendantRoleIds: [],
    });
    const prompt = `Rework the rejected stage report ${result.id} of task ${result.taskId}. This is a new explicit business visit; preserve the exact previous raw report and verification.\nOriginal business activation ${branch.activation.taskId} (${branch.activation.stageDecisionId}) excerpt; the complete immutable original activation prompt is available in managed_results rework context:\n${branch.activation.prompt.slice(0, 8000)}\nRecorded verification evidence excerpt:\n${JSON.stringify({ summary: args.evidence.summary.slice(0, 8000), references: args.evidence.references.slice(0, 16).map((reference) => reference.slice(0, 512)) })}\nRaw report excerpt (full immutable report is available through managed_results for result ${result.id}; original provider output truncated: ${result.outputTruncated}):\n${result.output.slice(0, 16000)}`;
    const decisionKey = JSON.stringify([
      "rework",
      scope.id,
      scope.requestGeneration,
      scope.cancelEpoch,
      result.id,
      review.id,
      stage.id,
      edge.id,
      branch.root,
      receipt.nextReworkOrdinal,
    ]);
    const task = tx
      .insert(agentTeamTasks)
      .values({
        id: "team_task_" + nanoid(),
        requestId: request.id,
        parentTaskId: scope.ownerTaskId,
        roleId: targetRole.id,
        delegationKey: JSON.stringify([
          scope.ownerTaskId,
          "graph-result:" + scope.id + ":" + decisionKey,
        ]),
        prompt,
        depth: 1,
        permissionCeiling: targetRole.permissionMode,
        status: "accepted",
        generation: 0,
        result: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const input = [{ type: "text" as const, text: prompt, mentions: [] }];
    const decision = {
      id: receipt.stageDecisionId,
      scopeId: scope.id,
      decisionKey,
      kind: "result-edge",
      targetKind: "stage",
      state: "reserved",
      capacityState: "dormant",
      requestGeneration: scope.requestGeneration,
      ownerGeneration: scope.ownerGeneration,
      waitEpoch: scope.waitEpoch + 1,
      cancelEpoch: scope.cancelEpoch,
      graphHash: scope.graphHash,
      sourceInputId: review.id,
      sourceResultId: result.id,
      verifierInputId: review.id,
      edgeId: edge.id,
      sourceHash: receipt.verificationSourceHash,
      targetNodeId: stage.targetNodeId,
      targetRoleId: targetRole.id,
      targetRoleHash: targetRoleHash(ownership, targetRole.id),
      targetTaskId: task.id,
      targetTaskGeneration: 0,
      targetThreadId: createThreadId(),
      targetQueuedMessageId: createQueuedThreadMessageId(),
      targetInputId: null,
      input,
      payloadHash: hashAgentTeamGraphPayload(input),
      createdAt: now,
      updatedAt: now,
    } satisfies typeof agentTeamGraphDecisions.$inferInsert;
    receipt.verificationSourceHash = reworkVerificationHash(
      ownership,
      result,
      review,
      run,
      args.evidence,
      receipt,
      reviewDecision.cancelEpoch,
      decision,
    );
    decision.sourceHash = receipt.verificationSourceHash;
    tx.insert(agentTeamGraphDecisions).values(decision).run();
    const yielded = tx
      .update(agentTeamManagedInputs)
      .set({ awaitedTaskIds: [task.id], yieldRequestedAt: now })
      .where(
        and(
          eq(agentTeamManagedInputs.id, review.id),
          isNull(agentTeamManagedInputs.yieldRequestedAt),
        ),
      )
      .run().changes;
    if (yielded !== 1)
      throw new AgentTeamStateError(
        "conflict",
        "Controller rejected rework yield changed concurrently",
      );
  }
  if (receipt.kind === "budget-exhausted")
    receipt.verificationSourceHash = reworkVerificationHash(
      ownership,
      result,
      review,
      run,
      args.evidence,
      receipt,
      reviewDecision.cancelEpoch,
      null,
    );
  const written = tx
    .update(agentTeamGraphDecisions)
    .set({ reviewReworkDisposition: receipt, updatedAt: now })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, reviewDecision.id),
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.sourceResultId, result.id),
        eq(agentTeamGraphDecisions.targetInputId, review.id),
        eq(agentTeamGraphDecisions.waitEpoch, scope.waitEpoch),
        eq(agentTeamGraphDecisions.cancelEpoch, scope.cancelEpoch),
        isNull(agentTeamGraphDecisions.reviewReworkDisposition),
        isNull(agentTeamGraphDecisions.reviewAcceptedOutcomeDisposition),
      ),
    )
    .run().changes;
  if (written !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Immutable rejected review disposition changed concurrently",
    );
  const advanced = tx
    .update(agentTeamGraphScopes)
    .set({
      phase: "blocked",
      waitEpoch: scope.waitEpoch + 1,
      transitionCount:
        scope.transitionCount + (receipt.kind === "reserved" ? 1 : 0),
      updatedAt: now,
    })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.currentControlInputId, review.id),
        eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
        eq(agentTeamGraphScopes.requestGeneration, scope.requestGeneration),
        eq(agentTeamGraphScopes.ownerGeneration, scope.ownerGeneration),
        eq(agentTeamGraphScopes.phase, "active"),
      ),
    )
    .run().changes;
  if (advanced !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Rejected review lost its exact current input epoch",
    );
}

function recordAcceptedCyclesInTransaction(
  tx: DbTransaction,
  ownership: NonNullable<ReturnType<typeof controllerVerificationOwnership>>,
  args: ControllerVerificationArgs,
) {
  const {
    scope,
    compiled,
    definition,
    request,
    result,
    review,
    reviewDecision,
    stage,
    run,
    edge,
  } = ownership;
  if (
    compiled.version !== "controller-sequential-cycles-v1" ||
    args.outcome === undefined ||
    args.verdict !== "accepted"
  )
    throw new AgentTeamStateError(
      "invalid",
      "Accepted cycles review requires an explicit business outcome",
    );
  if (
    parseAcceptedReceipt(reviewDecision) !== null ||
    parseReworkReceipt(reviewDecision) !== null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Review disposition is immutable and already committed",
    );
  if (
    !threadQuiescent(tx, stage.targetThreadId, undefined, result.inputId) ||
    stage.capacityState !== "released"
  )
    throw new AgentTeamStateError(
      "stopped",
      "Accepted business source has not settled its exact native transport",
    );
  requireAgentTeamRoleAccountBinding(tx, {
    request,
    roleId: stage.targetRoleId,
    threadId: stage.targetThreadId,
  });
  const branch = stageBranch(tx, ownership, stage);
  const committed = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.kind, "review"),
        sql`${agentTeamGraphDecisions.reviewAcceptedOutcomeDisposition} IS NOT NULL`,
      ),
    )
    .limit(definition.execution.graph.limits.maxControlTurns + 1)
    .all();
  if (committed.length > definition.execution.graph.limits.maxControlTurns)
    throw new AgentTeamStateError(
      "conflict",
      "Accepted receipts exceed the frozen control-turn bound",
    );
  let traversals = 0;
  for (const previous of committed) {
    const receipt = parseAcceptedReceipt(previous)!;
    if (
      !branch.validatedReviewIds.has(previous.id) ||
      receipt.branchRootDecisionId !== branch.root ||
      receipt.kind !== "stage-reserved"
    )
      throw new AgentTeamStateError(
        "conflict",
        "Accepted review is stale against its complete validated branch",
      );
    if (receipt.edgeId === edge.id) traversals++;
  }
  const toStage = edge.to.kind === "stage";
  const node = toStage
    ? definition.execution.graph.nodes.find(
        (candidate) => candidate.id === edge.to.nodeId,
      )
    : null;
  const roleId = toStage ? node?.roleId : compiled.controller.roleId;
  const targetRole = definition.roles.find(
    (candidate) => candidate.id === roleId,
  );
  if (targetRole === undefined)
    throw new AgentTeamStateError(
      "conflict",
      "Accepted target role is unavailable",
    );
  const limits = definition.execution.graph.limits;
  const exceeded: (typeof acceptedBudgetReasons)[number][] = [];
  if (scope.transitionCount >= limits.maxTransitions)
    exceeded.push("transitions");
  if (traversals >= limits.maxTraversalsPerEdge)
    exceeded.push("traversals-per-edge");
  if (toStage) {
    const visits = tx
      .select({ count: count() })
      .from(agentTeamGraphDecisions)
      .where(
        and(
          eq(agentTeamGraphDecisions.scopeId, scope.id),
          eq(agentTeamGraphDecisions.targetKind, "stage"),
          eq(agentTeamGraphDecisions.targetNodeId, edge.to.nodeId),
        ),
      )
      .get()!.count;
    const tasks = tx
      .select({ count: count() })
      .from(agentTeamTasks)
      .where(eq(agentTeamTasks.requestId, request.id))
      .get()!.count;
    if (visits >= limits.maxVisitsPerNode) exceeded.push("visits-per-node");
    if (tasks >= definition.limits.maxTasks) exceeded.push("tasks");
  }
  if (scope.controlTurnCount >= limits.maxControlTurns)
    exceeded.push("control-turns");
  const now = Date.now();
  const common = {
    version: 1 as const,
    sourceStageDecisionId: stage.id,
    sourceResultId: result.id,
    sourceInputId: result.inputId,
    verifierInputId: review.id,
    branchRootDecisionId: branch.root,
    edgeId: edge.id,
    trigger: args.outcome,
    verificationSourceHash: "0".repeat(64),
    decidedAt: now,
  };
  const receipt: AgentTeamControllerAcceptedOutcomeDisposition =
    exceeded.length > 0
      ? { ...common, kind: "budget-exhausted", exceeded }
      : {
          ...common,
          kind: toStage ? "stage-reserved" : "controller-return",
          targetDecisionId: "team_graph_decision_" + nanoid(),
        };
  let target: typeof agentTeamGraphDecisions.$inferInsert | null = null;
  if (receipt.kind !== "budget-exhausted") {
    requireAgentTeamRoleAccountBinding(tx, { request, roleId: targetRole.id });
    let targetTask = ownership.task;
    let targetThreadId = scope.controlThreadId;
    let input: Decision["input"];
    const decisionKey = JSON.stringify([
      "accepted-business-outcome",
      scope.id,
      scope.requestGeneration,
      scope.cancelEpoch,
      result.id,
      review.id,
      stage.id,
      edge.id,
      args.outcome,
      branch.root,
    ]);
    if (toStage) {
      stageInstructions(compiled, {
        definition,
        requestPermissionCeiling: compiled.requestPermissionCeiling,
        stageNodeId: edge.to.nodeId,
        descendantRoleIds: [],
      });
      const prompt = ordinaryCyclesPrompt(
        branch.canonicalSpecification,
        targetRole.id,
        result,
        args.evidence,
        edge.id,
        args.outcome,
      );
      if (prompt.length > 100000)
        throw new AgentTeamStateError(
          "limit",
          "Business activation exceeds its worker prompt budget",
        );
      targetTask = tx
        .insert(agentTeamTasks)
        .values({
          id: "team_task_" + nanoid(),
          requestId: request.id,
          parentTaskId: scope.ownerTaskId,
          roleId: targetRole.id,
          delegationKey: JSON.stringify([
            scope.ownerTaskId,
            "graph-result:" + scope.id + ":" + decisionKey,
          ]),
          prompt,
          depth: 1,
          permissionCeiling: targetRole.permissionMode,
          status: "accepted",
          generation: 0,
          result: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      targetThreadId = createThreadId();
      input = [{ type: "text", text: prompt, mentions: [] }];
    } else {
      input = [
        {
          type: "text",
          text: `Finalize the verified business ${args.outcome} outcome of stage report ${result.id}, selected edge ${edge.id}; raw native terminal state ${result.terminalState} is independent transport evidence. This is the explicit final report input in the same chief conversation. Summarize the checked business outcome and evidence for the original user; do not dispatch or delegate new work.`,
          mentions: [],
        },
      ];
    }
    const decision = {
      id: receipt.targetDecisionId,
      scopeId: scope.id,
      decisionKey,
      kind: toStage ? "result-edge" : "finalize",
      targetKind: toStage ? "stage" : "control",
      state: "reserved",
      capacityState: "dormant",
      requestGeneration: scope.requestGeneration,
      ownerGeneration: scope.ownerGeneration,
      waitEpoch: scope.waitEpoch + 1,
      cancelEpoch: scope.cancelEpoch,
      graphHash: scope.graphHash,
      sourceInputId: review.id,
      sourceResultId: result.id,
      verifierInputId: review.id,
      edgeId: toStage ? edge.id : null,
      sourceHash: receipt.verificationSourceHash,
      targetNodeId: toStage ? edge.to.nodeId : null,
      targetRoleId: targetRole.id,
      targetRoleHash: targetRoleHash(ownership, targetRole.id),
      targetTaskId: targetTask.id,
      targetTaskGeneration: targetTask.generation,
      targetThreadId,
      targetQueuedMessageId: createQueuedThreadMessageId(),
      targetInputId: null,
      input,
      payloadHash: hashAgentTeamGraphPayload(input),
      createdAt: now,
      updatedAt: now,
    } satisfies typeof agentTeamGraphDecisions.$inferInsert;
    receipt.verificationSourceHash = acceptedVerificationHash(
      ownership,
      result,
      review,
      run,
      args.evidence,
      receipt,
      reviewDecision,
      decision,
    );
    decision.sourceHash = receipt.verificationSourceHash;
    target = decision;
    tx.insert(agentTeamGraphDecisions).values(decision).run();
    if (toStage) {
      const changed = tx
        .update(agentTeamManagedInputs)
        .set({ awaitedTaskIds: [targetTask.id], yieldRequestedAt: now })
        .where(
          and(
            eq(agentTeamManagedInputs.id, review.id),
            isNull(agentTeamManagedInputs.yieldRequestedAt),
          ),
        )
        .run().changes;
      if (changed !== 1)
        throw new AgentTeamStateError(
          "conflict",
          "Accepted stage yield changed concurrently",
        );
    }
  } else
    receipt.verificationSourceHash = acceptedVerificationHash(
      ownership,
      result,
      review,
      run,
      args.evidence,
      receipt,
      reviewDecision,
      null,
    );
  const written = tx
    .update(agentTeamGraphDecisions)
    .set({ reviewAcceptedOutcomeDisposition: receipt, updatedAt: now })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, reviewDecision.id),
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.sourceResultId, result.id),
        eq(agentTeamGraphDecisions.sourceInputId, result.inputId),
        eq(agentTeamGraphDecisions.targetInputId, review.id),
        eq(agentTeamGraphDecisions.waitEpoch, scope.waitEpoch),
        eq(agentTeamGraphDecisions.cancelEpoch, scope.cancelEpoch),
        eq(agentTeamGraphDecisions.requestGeneration, scope.requestGeneration),
        eq(agentTeamGraphDecisions.ownerGeneration, scope.ownerGeneration),
        eq(agentTeamGraphDecisions.sourceHash, reviewDecision.sourceHash!),
        isNull(agentTeamGraphDecisions.reviewAcceptedOutcomeDisposition),
        isNull(agentTeamGraphDecisions.reviewReworkDisposition),
      ),
    )
    .run().changes;
  if (written !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Accepted disposition changed concurrently",
    );
  const advanced = tx
    .update(agentTeamGraphScopes)
    .set({
      phase: receipt.kind === "controller-return" ? "finalizing" : "blocked",
      waitEpoch: scope.waitEpoch + 1,
      transitionCount: scope.transitionCount + (target === null ? 0 : 1),
      updatedAt: now,
    })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.currentControlInputId, review.id),
        eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
        eq(agentTeamGraphScopes.requestGeneration, scope.requestGeneration),
        eq(agentTeamGraphScopes.ownerGeneration, scope.ownerGeneration),
        eq(agentTeamGraphScopes.phase, "active"),
      ),
    )
    .run().changes;
  if (advanced !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Accepted review lost its exact current input epoch",
    );
}

function fanoutStageInputSourceHash(
  db: DbQueryConnection,
  decision: Decision,
  input: typeof agentTeamManagedInputs.$inferSelect,
): string {
  if (input.id === decision.targetInputId) return decision.sourceHash;
  const chain = requireAgentTeamControllerManagedInputChain(db, input.id);
  if (chain.initial.id !== decision.targetInputId)
    throw new AgentTeamStateError(
      "conflict",
      "Fanout continuation source lacks exact immutable lineage",
    );
  const hops: string[] = [];
  let current = input;
  for (let depth = 0; depth < 1000; depth++) {
    if (current.id === chain.initial.id)
      return hashAgentTeamGraphPayload({
        domain: "agent-team-fanout-stage-continuation-source",
        version: 1,
        kind: "managed-stage-continuation",
        decisionId: decision.id,
        decisionSourceHash: decision.sourceHash,
        requestGeneration: decision.requestGeneration,
        taskGeneration: decision.targetTaskGeneration,
        cancelEpoch: decision.cancelEpoch,
        initialInputId: chain.initial.id,
        hops,
      });
    if (
      current.kind !== "child-results" ||
      !current.idempotencyKey.startsWith("yield:")
    )
      throw new AgentTeamStateError(
        "conflict",
        "Fanout continuation source has no exact yield ancestry",
      );
    const source = getAgentTeamManagedInput(
      db,
      current.idempotencyKey.slice(6),
    );
    const run =
      source === null
        ? undefined
        : db
            .select()
            .from(queuedTaskRuns)
            .where(eq(queuedTaskRuns.queuedMessageId, source.queuedMessageId))
            .get();
    if (
      source === null ||
      run === undefined ||
      run.state !== "succeeded" ||
      run.requestId === null ||
      run.turnId === null ||
      run.providerId === null
    )
      throw new AgentTeamStateError(
        "stopped",
        "Fanout continuation source has no exact successful native yield",
      );
    const members =
      current.resultIds.length === 0
        ? []
        : db
            .select()
            .from(agentTeamTaskResults)
            .where(inArray(agentTeamTaskResults.id, current.resultIds))
            .orderBy(agentTeamTaskResults.id)
            .all();
    hops.push(
      hashAgentTeamGraphPayload({
        domain: "agent-team-fanout-stage-continuation-yield-hop",
        version: 1,
        inputId: current.id,
        executionId: current.executionId,
        queuedMessageId: current.queuedMessageId,
        queuedContentHash: current.queuedContentHash,
        resultIds: current.resultIds,
        cancellationIds: current.cancellationIds,
        sourceInputId: source.id,
        sourceQueueId: source.queuedMessageId,
        sourceInputHash: source.queuedContentHash,
        awaitedTaskIds: source.awaitedTaskIds,
        sourceNative: {
          originalRequestId: run.originalRequestId,
          requestId: run.requestId,
          turnId: run.turnId,
          providerId: run.providerId,
          providerSessionId: run.providerSessionId,
          terminalState: run.state,
        },
        members: members.map((result) => ({
          id: result.id,
          taskId: result.taskId,
          inputId: result.inputId,
          taskGeneration: result.taskGeneration,
          requestGeneration: result.requestGeneration,
          actualRequestId: result.actualRequestId,
          turnId: result.turnId,
          providerId: result.providerId,
          providerSessionId: result.providerSessionId,
          terminalState: result.terminalState,
          output: result.output,
          outputTruncated: result.outputTruncated,
          outputEventSequence: result.outputEventSequence,
        })),
      }),
    );
    current = source;
  }
  throw new AgentTeamStateError(
    "limit",
    "Fanout source exceeds the validated continuation bound",
  );
}
function requireFanoutReleasedYield(db: DbQueryConnection, decision: Decision) {
  const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
  const source =
    lease.binding.inputId === null
      ? null
      : getAgentTeamManagedInput(db, lease.binding.inputId);
  const run =
    source === null
      ? undefined
      : db
          .select()
          .from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, source.queuedMessageId))
          .get();
  if (
    decision.state !== "bound" ||
    decision.capacityState !== "released" ||
    lease.intent.kind !== "stage" ||
    lease.intent.stageDecisionId !== decision.id ||
    lease.intent.decisionId !== decision.id ||
    lease.intent.payloadHash !== decision.payloadHash ||
    (source !== null &&
      lease.intent.ownerSourceHash !==
        fanoutStageInputSourceHash(db, decision, source)) ||
    lease.binding.readyOrdinal !== decision.readyOrdinal ||
    lease.admission === null ||
    lease.admission.kind !== "stage" ||
    source === null ||
    source.yieldRequestedAt === null ||
    source.queuedMessageId !== lease.binding.queuedMessageId ||
    source.executionId !== lease.binding.executionId ||
    run === undefined ||
    run.state !== "succeeded" ||
    run.turnId === null ||
    run.threadId !== decision.targetThreadId ||
    run.originalRequestId !== lease.admission.originalRequestId ||
    run.requestId !== lease.admission.requestId ||
    run.providerId !== lease.admission.providerId ||
    run.providerSessionId !== lease.admission.providerSessionId
  )
    throw new AgentTeamStateError(
      "stopped",
      "Fanout continuation requires exact released admitted yield proof",
    );
  const chain = requireAgentTeamControllerManagedInputChain(db, source.id);
  if (
    chain.initial.id !== decision.targetInputId ||
    chain.initial.queuedMessageId !== decision.targetQueuedMessageId ||
    chain.execution.threadId !== decision.targetThreadId ||
    chain.execution.taskId !== decision.targetTaskId ||
    chain.execution.taskGeneration !== decision.targetTaskGeneration ||
    chain.execution.requestGeneration !== decision.requestGeneration ||
    chain.execution.stopRequestedAt !== null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout released yield changed its exact execution lineage",
    );
  const continuation = db
    .select()
    .from(agentTeamManagedInputs)
    .where(
      and(
        eq(agentTeamManagedInputs.executionId, chain.execution.id),
        eq(agentTeamManagedInputs.idempotencyKey, "yield:" + source.id),
      ),
    )
    .get();
  assertAgentTeamControllerYieldChildrenQuiescent(
    db,
    source.id,
    continuation?.queuedMessageId,
  );
  return { lease, source, chain };
}
export function bindAgentTeamControllerStageContinuationInTransaction(
  tx: DbTransaction,
  inputId: string,
): void {
  const purpose = getAgentTeamGraphInputDisposition(tx, inputId);
  if (purpose?.kind !== "stage") return;
  if (
    requireAgentTeamControllerScopeContext(tx, purpose.scopeId).compiled
      .version !== "controller-fanout-v1"
  )
    return;
  const chain = requireAgentTeamControllerManagedInputChain(tx, inputId);
  const context = requireAgentTeamControllerStageTaskContext(
    tx,
    chain.execution.taskId,
    Date.now(),
  );
  if (context.compiled.version !== "controller-fanout-v1") return;
  const { decision, scope } = context;
  if (
    chain.input.kind !== "child-results" ||
    decision.targetInputId !== chain.initial.id
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout continuation has no exact initial stage anchor",
    );
  requireGraphInputLeaf(tx, inputId, chain.execution.id);
  const old = requireFanoutReleasedYield(tx, decision);
  const branch = requireFanoutStageBranch(tx, context, decision);
  if (
    old.lease.intent.kind !== "stage" ||
    old.lease.intent.branchRootDecisionId !== branch.root.id ||
    old.lease.intent.branchEpoch !==
      branch.rootMetadata.state!.branchCancelEpoch
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout released yield lost its exact branch lease",
    );
  if (chain.input.idempotencyKey !== "yield:" + old.source.id)
    throw new AgentTeamStateError(
      "conflict",
      "Fanout continuation does not follow its last exact admitted yield",
    );
  const state = parseAgentTeamFanoutScopeState(
    scope.fanoutState,
    "controller-fanout-v1",
  );
  if (state.closeWorkIntent !== null)
    throw new AgentTeamStateError(
      "stopped",
      "Fanout continuation is fenced by scope closure",
    );
  const run = tx
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, chain.input.queuedMessageId))
    .get();
  if (
    run === undefined ||
    run.state !== "queued" ||
    run.originalRequestId !== null ||
    run.threadId !== chain.execution.threadId
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout continuation lacks its canonical queued native run",
    );
  const ordinal = state.nextReadyOrdinal;
  const intent = {
    kind: "stage" as const,
    decisionId: decision.id,
    stageDecisionId: decision.id,
    queuedMessageId: chain.input.queuedMessageId,
    payloadHash: decision.payloadHash,
    ownerSourceHash: fanoutStageInputSourceHash(tx, decision, chain.input),
    readyOrdinal: ordinal,
    branchRootDecisionId: branch.root.id,
    branchEpoch: branch.rootMetadata.state!.branchCancelEpoch,
  };
  const lease = parseAgentTeamFanoutAdmissionLease({
    version: 1,
    intent,
    intentHash: hashAgentTeamFanoutActivationIntent(intent),
    binding: {
      inputId,
      queuedMessageId: chain.input.queuedMessageId,
      executionId: chain.execution.id,
      readyOrdinal: ordinal,
    },
    admission: null,
    stop: null,
  });
  const changed = tx
    .update(agentTeamGraphDecisions)
    .set({
      capacityState: "dormant",
      admissionLease: lease,
      readyOrdinal: ordinal,
      updatedAt: Date.now(),
    })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, decision.id),
        eq(agentTeamGraphDecisions.state, "bound"),
        eq(agentTeamGraphDecisions.capacityState, "released"),
        eq(agentTeamGraphDecisions.targetInputId, chain.initial.id),
        eq(agentTeamGraphDecisions.cancelEpoch, scope.cancelEpoch),
        sql`${agentTeamGraphDecisions.admissionLease} = ${JSON.stringify(decision.admissionLease)}`,
      ),
    )
    .run().changes;
  const next = {
    ...state,
    revision: state.revision + 1,
    nextReadyOrdinal: ordinal + 1,
  };
  parseAgentTeamFanoutScopeState(next, "controller-fanout-v1");
  const advanced = tx
    .update(agentTeamGraphScopes)
    .set({ fanoutState: next, updatedAt: Date.now() })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
        eq(agentTeamGraphScopes.requestGeneration, scope.requestGeneration),
        eq(agentTeamGraphScopes.ownerGeneration, scope.ownerGeneration),
        sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(scope.fanoutState)}`,
      ),
    )
    .run().changes;
  if (changed !== 1 || advanced !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Fanout continuation rearm lost exact prior yield and scope CAS",
    );
}
function bindFanoutAdmissionLeaseInTransaction(
  tx: DbTransaction,
  decisionId: string,
  input: typeof agentTeamManagedInputs.$inferSelect,
  now: number,
): void {
  const decision = getDecision(tx, decisionId);
  const context = requireAgentTeamControllerScopeContext(tx, decision.scopeId);
  if (context.compiled.version !== "controller-fanout-v1") return;
  const state = parseAgentTeamFanoutScopeState(
    context.scope.fanoutState,
    "controller-fanout-v1",
  );
  if (
    decision.state !== "bound" ||
    decision.targetInputId !== input.id ||
    decision.targetQueuedMessageId !== input.queuedMessageId ||
    decision.admissionLease !== null ||
    hashAgentTeamGraphPayload(decision.input) !== decision.payloadHash
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout lease binding differs from actual new decision input",
    );
  const ordinal = decision.readyOrdinal ?? state.nextReadyOrdinal;
  const common = {
    decisionId: decision.id,
    queuedMessageId: input.queuedMessageId,
    payloadHash: decision.payloadHash,
    ownerSourceHash: decision.sourceHash,
    readyOrdinal: ordinal,
  };
  let intent: Parameters<typeof hashAgentTeamFanoutActivationIntent>[0];
  let branchRootDecisionId = decision.branchRootDecisionId;
  let branchProvenance = decision.branchProvenance;
  let tokens = state.tokens;
  if (decision.kind === "bootstrap")
    intent = { ...common, kind: "bootstrap", chiefEpoch: decision.waitEpoch };
  else if (decision.targetKind === "stage") {
    const metadata = parseAgentTeamFanoutBranchMetadata(decision);
    const root = getDecision(tx, metadata.rootDecisionId);
    const rootMetadata = parseAgentTeamFanoutBranchMetadata(root);
    if (
      rootMetadata.state === null ||
      rootMetadata.state.currentVisitDecisionId !== decision.id ||
      rootMetadata.state.branchCancelEpoch !==
        metadata.provenance.capturedBranchCancelEpoch ||
      rootMetadata.state.failure !== null ||
      rootMetadata.state.stop !== null
    )
      throw new AgentTeamStateError(
        "stopped",
        "Fanout worker lease is outside its current live branch",
      );
    intent = {
      ...common,
      kind: "stage",
      branchRootDecisionId: root.id,
      branchEpoch: rootMetadata.state.branchCancelEpoch,
      stageDecisionId: decision.id,
    };
  } else if (decision.kind === "review" && decision.sourceResultId !== null) {
    const result = tx
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, decision.sourceResultId))
      .get();
    const source =
      result === undefined
        ? undefined
        : tx
            .select()
            .from(agentTeamGraphDecisions)
            .where(
              and(
                eq(agentTeamGraphDecisions.scopeId, decision.scopeId),
                eq(agentTeamGraphDecisions.targetKind, "stage"),
                eq(agentTeamGraphDecisions.targetTaskId, result.taskId),
              ),
            )
            .get();
    if (source === undefined)
      throw new AgentTeamStateError(
        "conflict",
        "Fanout review lease has no actual stage source",
      );
    const metadata = parseAgentTeamFanoutBranchMetadata(source);
    const root = getDecision(tx, metadata.rootDecisionId);
    const rootMetadata = parseAgentTeamFanoutBranchMetadata(root);
    if (
      rootMetadata.state === null ||
      rootMetadata.state.currentVisitDecisionId !== source.id ||
      rootMetadata.state.branchCancelEpoch !==
        metadata.provenance.capturedBranchCancelEpoch ||
      rootMetadata.state.stop !== null ||
      rootMetadata.state.failure !== null
    )
      throw new AgentTeamStateError(
        "stopped",
        "Fanout review lease is outside its current live branch",
      );
    branchRootDecisionId = root.id;
    branchProvenance = source.branchProvenance;
    let key: string | null = null;
    let ownerSourceHash = decision.sourceHash;
    if (source.kind !== "controller-dispatch") {
      const token = state.tokens.find(
        (token) =>
          token.spec.kind === "review" &&
          token.spec.stageDecisionId === source.id,
      );
      if (
        token === undefined ||
        token.state !== "reserved" ||
        token.spec.branchRootDecisionId !== root.id ||
        token.spec.branchEpoch !== rootMetadata.state.branchCancelEpoch ||
        token.binding?.kind !== "decision" ||
        token.binding.controlDecisionId !== decision.id
      )
        throw new AgentTeamStateError(
          "conflict",
          "Fanout noninitial review has no reserved owned control token",
        );
      const ownerId =
        token.spec.owner.kind === "fork"
          ? token.spec.owner.forkReviewDecisionId
          : token.spec.owner.ownerReviewDecisionId;
      ownerSourceHash = getAgentTeamFanoutReviewHashes(
        getDecision(tx, ownerId).reviewFanoutDisposition,
      ).payloadHash;
      key = token.spec.tokenKey;
      tokens = state.tokens.map((item) => {
        if (item.spec.tokenKey !== key) return item;
        if (item.state !== "reserved")
          throw new AgentTeamStateError(
            "conflict",
            "Fanout control token already left its reserved binding state",
          );
        return {
          spec: item.spec,
          state: "reserved" as const,
          binding: {
            kind: "input" as const,
            controlDecisionId: decision.id,
            inputId: input.id,
            queuedMessageId: input.queuedMessageId,
          },
        };
      });
    } else if (
      metadata.provenance.kind !== "prefix" ||
      source.id !== metadata.provenance.originalBusinessRootDecisionId
    )
      throw new AgentTeamStateError(
        "conflict",
        "Fanout initial review cannot replace a missing rework token",
      );
    intent = {
      ...common,
      ownerSourceHash,
      kind: "review",
      branchRootDecisionId: root.id,
      branchEpoch: rootMetadata.state.branchCancelEpoch,
      chiefEpoch: decision.waitEpoch,
      tokenKey: key,
    };
  } else
    throw new AgentTeamStateError(
      "stopped",
      "Fanout final activation requires its immutable completed snapshot unit",
    );
  const lease = parseAgentTeamFanoutAdmissionLease({
    version: 1,
    intent,
    intentHash: hashAgentTeamFanoutActivationIntent(intent),
    binding: {
      inputId: input.id,
      queuedMessageId: input.queuedMessageId,
      executionId: input.executionId,
      readyOrdinal: ordinal,
    },
    admission: null,
    stop: null,
  });
  const linked = tx
    .update(agentTeamGraphDecisions)
    .set({
      readyOrdinal: ordinal,
      admissionLease: lease,
      branchRootDecisionId,
      branchProvenance,
      updatedAt: now,
    })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, decision.id),
        isNull(agentTeamGraphDecisions.admissionLease),
        eq(agentTeamGraphDecisions.targetInputId, input.id),
      ),
    )
    .run().changes;
  const next = {
    ...state,
    revision: state.revision + 1,
    nextReadyOrdinal:
      decision.readyOrdinal === null ? ordinal + 1 : state.nextReadyOrdinal,
    tokens,
  };
  parseAgentTeamFanoutScopeState(next, "controller-fanout-v1");
  const changed = tx
    .update(agentTeamGraphScopes)
    .set({ fanoutState: next, updatedAt: now })
    .where(
      and(
        eq(agentTeamGraphScopes.id, context.scope.id),
        eq(agentTeamGraphScopes.cancelEpoch, context.scope.cancelEpoch),
        eq(agentTeamGraphScopes.waitEpoch, context.scope.waitEpoch),
        sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(context.scope.fanoutState)}`,
      ),
    )
    .run().changes;
  if (linked !== 1 || changed !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Fanout dormant lease lost its exact scope/decision CAS",
    );
}
function requireFanoutQueuedLease(
  db: DbQueryConnection,
  decision: Decision,
  input: typeof agentTeamManagedInputs.$inferSelect,
): void {
  const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
  const chain =
    decision.targetKind === "stage"
      ? requireAgentTeamControllerManagedInputChain(db, input.id)
      : null;
  if (chain !== null) requireGraphInputLeaf(db, input.id, chain.execution.id);
  const run = db
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
    .get();
  if (
    lease.intent.decisionId !== decision.id ||
    (chain !== null &&
      lease.intent.ownerSourceHash !==
        fanoutStageInputSourceHash(db, decision, input)) ||
    lease.intent.payloadHash !== hashAgentTeamGraphPayload(decision.input) ||
    lease.binding.inputId !== input.id ||
    lease.binding.queuedMessageId !== input.queuedMessageId ||
    lease.binding.executionId !== input.executionId ||
    lease.binding.readyOrdinal !== decision.readyOrdinal ||
    decision.targetInputId !== (chain?.initial.id ?? input.id) ||
    (chain !== null &&
      (decision.targetQueuedMessageId !== chain.initial.queuedMessageId ||
        decision.targetTaskId !== chain.execution.taskId ||
        decision.targetThreadId !== chain.execution.threadId)) ||
    run === undefined ||
    run.state !== "queued" ||
    run.originalRequestId !== null ||
    lease.admission !== null ||
    decision.capacityState !== "dormant"
  )
    throw new AgentTeamStateError(
      "stopped",
      "Fanout queued input does not own its exact dormant admission lease",
    );
}
export function recordAgentTeamControllerInputAdmittedInTransaction(
  tx: DbTransaction,
  args: {
    changedQueuedMessageIds: readonly string[];
    requestId: ClientTurnRequestId;
    source: ProviderSessionSource;
    threadId: string;
    now: number;
  },
): void {
  if (args.changedQueuedMessageIds.length === 0) return;
  requireNow(args.now);
  recordRegionAdmission(tx, args);
  const requiredInputs = tx
    .select({
      canonicalRun: queuedTaskRuns,
      input: agentTeamManagedInputs,
      execution: agentTeamTaskExecutions,
      task: agentTeamTasks,
      scope: agentTeamGraphScopes,
    })
    .from(queuedTaskRuns)
    .leftJoin(
      agentTeamTaskExecutions,
      eq(agentTeamTaskExecutions.threadId, queuedTaskRuns.threadId),
    )
    .leftJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId),
    )
    .leftJoin(
      agentTeamManagedInputs,
      eq(
        agentTeamManagedInputs.queuedMessageId,
        queuedTaskRuns.queuedMessageId,
      ),
    )
    .innerJoin(
      agentTeamGraphScopes,
      and(
        eq(agentTeamGraphScopes.compilerVersion, "controller-fanout-v1"),
        isNull(agentTeamGraphScopes.parentScopeId),
        sql`${agentTeamGraphScopes.id} IN (
        SELECT candidate_scope.id FROM agent_team_graph_scopes candidate_scope
        WHERE candidate_scope.control_thread_id = ${queuedTaskRuns.threadId}
        UNION
        SELECT association.scope_id FROM agent_team_graph_decisions association
        WHERE association.target_kind = 'stage' AND association.target_thread_id = ${queuedTaskRuns.threadId}
        UNION
        SELECT candidate_scope.id FROM agent_team_graph_scopes candidate_scope
        WHERE candidate_scope.request_id = ${agentTeamTasks.requestId} AND candidate_scope.parent_scope_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM agent_team_graph_scopes direct_scope WHERE direct_scope.control_thread_id = ${queuedTaskRuns.threadId})
          AND NOT EXISTS (SELECT 1 FROM agent_team_graph_decisions association WHERE association.target_kind = 'stage' AND association.target_thread_id = ${queuedTaskRuns.threadId})
        LIMIT 3
      )`,
      ),
    )
    .where(
      and(
        eq(queuedTaskRuns.threadId, args.threadId),
        inArray(queuedTaskRuns.queuedMessageId, [
          ...args.changedQueuedMessageIds,
        ]),
      ),
    )
    .limit(args.changedQueuedMessageIds.length * 2 + 1)
    .all();
  const seenQueues = new Set<string>();
  for (const required of requiredInputs) {
    const { input, execution } = required;
    if (
      input === null ||
      execution === null ||
      required.task === null ||
      seenQueues.has(required.canonicalRun.queuedMessageId) ||
      input.executionId !== execution.id ||
      input.requestGeneration !== required.scope.requestGeneration ||
      execution.requestGeneration !== required.scope.requestGeneration ||
      required.task.requestId !== required.scope.requestId ||
      required.task.generation !== input.taskGeneration ||
      execution.taskGeneration !== input.taskGeneration ||
      execution.stopRequestedAt !== null
    )
      throw new AgentTeamStateError(
        "conflict",
        "Required fanout native queue has missing, stale or mismatched actual input/execution/task ownership",
      );
    seenQueues.add(required.canonicalRun.queuedMessageId);
    const purpose = getAgentTeamGraphInputDisposition(tx, input.id);
    if (purpose === null || purpose.scopeId !== required.scope.id)
      throw new AgentTeamStateError(
        "conflict",
        "Required fanout managed input has no exact scope purpose",
      );
    if (purpose.kind === "manual-descendant") {
      requireScopeWork(tx, required.scope.id, args.now, true);
      assertAgentTeamControllerManagedInputInTransaction(tx, input.id);
      continue;
    }
    const associations = tx
      .select()
      .from(agentTeamGraphDecisions)
      .where(
        and(
          eq(agentTeamGraphDecisions.scopeId, required.scope.id),
          purpose.kind === "stage"
            ? eq(agentTeamGraphDecisions.id, purpose.decisionId)
            : eq(agentTeamGraphDecisions.targetInputId, input.id),
        ),
      )
      .limit(2)
      .all();
    if (associations.length !== 1 || associations[0]!.id !== purpose.decisionId)
      throw new AgentTeamStateError(
        "conflict",
        "Required fanout managed input must own exactly one decision and admission lease",
      );
    const decision = associations[0]!;
    if (purpose.kind === "stage") {
      const chain = requireAgentTeamControllerManagedInputChain(tx, input.id);
      if (
        chain.initial.id !== decision.targetInputId ||
        chain.initial.queuedMessageId !== decision.targetQueuedMessageId
      )
        throw new AgentTeamStateError(
          "conflict",
          "Fanout issued continuation changed its immutable stage anchor",
        );
      const coldIssued = requireFanoutColdIssuedProof(
        tx, decision, input, execution, required.canonicalRun, args.requestId, args.source,
      );
      requireControllerStageTaskContext(tx, execution.taskId, args.now, coldIssued);
    }
    const context = requireScopeWork(tx, decision.scopeId, args.now, true);
    if (context.compiled.version !== "controller-fanout-v1")
      throw new AgentTeamStateError(
        "conflict",
        "Fanout admission changed its stored compiler",
      );
    const state = parseAgentTeamFanoutScopeState(
      context.scope.fanoutState,
      "controller-fanout-v1",
    );
    const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
    const run = required.canonicalRun;
    const thread = getThread(tx, args.threadId);
    const task = getAgentTeamTask(tx, execution.taskId);
    if (
      state.closeWorkIntent !== null ||
      decision.state !== "bound" ||
      decision.capacityState !== "dormant" ||
      decision.cancelEpoch !== context.scope.cancelEpoch ||
      decision.requestGeneration !== context.scope.requestGeneration ||
      decision.ownerGeneration !== context.scope.ownerGeneration ||
      decision.graphHash !== context.scope.graphHash ||
      execution.stopRequestedAt !== null ||
      execution.requestGeneration !== context.scope.requestGeneration ||
      input.requestGeneration !== context.scope.requestGeneration ||
      input.taskGeneration !== decision.targetTaskGeneration ||
      execution.taskGeneration !== decision.targetTaskGeneration ||
      execution.taskId !== decision.targetTaskId ||
      execution.threadId !== args.threadId ||
      decision.targetThreadId !== args.threadId ||
      task === null ||
      task.generation !== decision.targetTaskGeneration ||
      task.roleId !== decision.targetRoleId ||
      task.requestId !== context.request.id ||
      decision.targetRoleHash !== targetRoleHash(context, task.roleId) ||
      thread === null ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      thread.environmentId !== context.scope.originEnvironmentId ||
      thread.projectId !== context.request.projectId ||
      thread.providerId !== args.source.providerId ||
      thread.providerSessionId !== args.source.providerSessionId ||
      lease.intent.decisionId !== decision.id ||
      lease.intent.payloadHash !== decision.payloadHash ||
      hashAgentTeamGraphPayload(decision.input) !== decision.payloadHash ||
      lease.binding.inputId !== input.id ||
      lease.binding.queuedMessageId !== input.queuedMessageId ||
      lease.binding.executionId !== execution.id ||
      lease.binding.readyOrdinal !== decision.readyOrdinal ||
      lease.admission !== null ||
      run === undefined ||
      run.state !== "running" ||
      run.originalRequestId !== args.requestId ||
      run.requestId !== args.requestId ||
      run.turnId !== null ||
      run.threadId !== args.threadId ||
      run.providerId !== args.source.providerId ||
      run.providerSessionId !== args.source.providerSessionId
    )
      throw new AgentTeamStateError(
        "conflict",
        "Fanout request-issued claim differs from current exact input/native/lease proof",
      );
    requireGraphInputLeaf(tx, input.id, execution.id);
    requireAgentTeamRoleAccountBinding(tx, {
      request: context.request,
      roleId: decision.targetRoleId,
      threadId: args.threadId,
    });
    const control = decision.targetKind === "control";
    if (!control && hasUnsettledCurrentBranchReviewStop(tx, context.scope))
      throw new AgentTeamStateError("stopped", "Successor native admission waits for exact current branch review Stop settlement");
    const held = tx
      .select({ value: count() })
      .from(agentTeamGraphDecisions)
      .where(
        and(
          eq(agentTeamGraphDecisions.scopeId, context.scope.id),
          eq(agentTeamGraphDecisions.targetKind, control ? "control" : "stage"),
          eq(agentTeamGraphDecisions.capacityState, "held"),
        ),
      )
      .get()!.value;
    if (
      held >=
      (control
        ? 1
        : context.definition.execution.graph.limits.maxConcurrentStages)
    )
      throw new AgentTeamStateError(
        "limit",
        control
          ? "Fanout chief already owns its serial native inference"
          : "Fanout actual stage inference capacity is occupied",
      );
    let sourceVisitId: string | null = null;
    let branchEpoch: number | null = null;
    if (lease.intent.kind !== "bootstrap" && lease.intent.kind !== "final") {
      const root = getDecision(tx, lease.intent.branchRootDecisionId);
      const metadata = parseAgentTeamFanoutBranchMetadata(root);
      if (
        root.scopeId !== context.scope.id ||
        metadata.state === null ||
        metadata.state.branchCancelEpoch !== lease.intent.branchEpoch ||
        metadata.state.failure !== null ||
        metadata.state.stop !== null ||
        (lease.intent.kind === "stage" &&
          metadata.state.currentVisitDecisionId !== decision.id)
      )
        throw new AgentTeamStateError(
          "stopped",
          "Fanout actual admission no longer owns its current branch",
        );
      branchEpoch = lease.intent.branchEpoch;
      if (lease.intent.kind === "review") {
        const source = requireFanoutIssuedReviewSource(tx, decision, args.now);
        if (
          source.stageDecision.id !== metadata.state.currentVisitDecisionId ||
          source.stageDecision.branchRootDecisionId !== root.id
        )
          throw new AgentTeamStateError(
            "conflict",
            "Fanout actual review lease differs from its current source visit",
          );
        sourceVisitId = source.stageDecision.id;
      }
    }
    let tokens = state.tokens;
    let expectedOwnerSourceHash =
      decision.targetKind === "stage"
        ? fanoutStageInputSourceHash(tx, decision, input)
        : decision.sourceHash;
    if (
      control &&
      (context.scope.currentControlInputId !== input.id ||
        context.scope.waitEpoch !== decision.waitEpoch ||
        context.scope.phase !== (lease.intent.kind === "final" ? "finalizing" : "active") ||
        lease.intent.kind === "stage")
    )
      throw new AgentTeamStateError(
        "stopped",
        "Fanout chief admission is not its exact current control input",
      );
    if (control) {
      if (lease.intent.kind === "final") {
        const finalIntent = lease.intent;
        const token = state.tokens.find((entry) => entry.spec.tokenKey === finalIntent.tokenKey);
        const envelope = parseAgentTeamFanoutFinalEnvelope(finalIntent.snapshot);
        const owner = getDecision(tx, fanoutFinalOwnerId(envelope));
        const receipt = getAgentTeamFanoutReviewHashes(owner.reviewFanoutDisposition).receipt;
        const specs = receipt.kind === "fork-reserved" ? receipt.tokenSpecs
          : receipt.kind === "controller-return" ? [receipt.tokenSpec] : [];
        if (decision.kind !== "finalize" || decision.targetKind !== "control" ||
          lease.intent.currentChiefInputId !== decision.verifierInputId ||
          lease.intent.currentChiefResultId !== decision.sourceResultId ||
          lease.intent.ownerSourceHash !== envelope.snapshotHash || decision.sourceHash !== envelope.snapshotHash ||
          token?.state !== "reserved" || token.spec.kind !== "final" || token.spec.scopeCancelEpoch !== context.scope.cancelEpoch ||
          token.binding?.kind !== "input" || token.binding.controlDecisionId !== decision.id ||
          token.binding.inputId !== input.id || token.binding.queuedMessageId !== input.queuedMessageId ||
          owner.scopeId !== context.scope.id ||
          !specs.some((spec) => hashAgentTeamGraphPayload(spec) === hashAgentTeamGraphPayload(token.spec)))
          throw new AgentTeamStateError("conflict", "Final request-issued hook cannot consume another visit or final token");
        expectedOwnerSourceHash = envelope.snapshotHash;
      } else if (lease.intent.kind === "review" && lease.intent.tokenKey !== null) {
        const key = lease.intent.tokenKey;
        const token = state.tokens.find((token) => token.spec.tokenKey === key);
        if (
          token === undefined ||
          token.state !== "reserved" ||
          token.spec.kind !== "review" ||
          token.spec.branchRootDecisionId !==
            lease.intent.branchRootDecisionId ||
          token.spec.stageDecisionId !== sourceVisitId ||
          token.binding?.kind !== "input" ||
          token.binding.controlDecisionId !== decision.id ||
          token.binding.inputId !== input.id ||
          token.binding.queuedMessageId !== input.queuedMessageId ||
          token.spec.branchEpoch !== branchEpoch ||
          token.spec.scopeCancelEpoch !== context.scope.cancelEpoch
        )
          throw new AgentTeamStateError(
            "conflict",
            "Fanout actual review cannot consume another member or final token",
          );
        const ownerId =
          token.spec.owner.kind === "fork"
            ? token.spec.owner.forkReviewDecisionId
            : token.spec.owner.ownerReviewDecisionId;
        const owner = getDecision(tx, ownerId);
        const owned = getAgentTeamFanoutReviewHashes(
          owner.reviewFanoutDisposition,
        );
        const specs =
          owned.receipt.kind === "fork-reserved"
            ? owned.receipt.tokenSpecs
            : owned.receipt.kind === "rework-reserved" ||
                owned.receipt.kind === "controller-return"
              ? [owned.receipt.tokenSpec]
              : [];
        if (
          owner.scopeId !== context.scope.id ||
          owner.kind !== "review" ||
          !specs.some(
            (spec) =>
              spec.tokenKey === token.spec.tokenKey &&
              hashAgentTeamGraphPayload(spec) ===
                hashAgentTeamGraphPayload(token.spec),
          )
        )
          throw new AgentTeamStateError(
            "conflict",
            "Fanout actual control token differs from immutable owner receipt",
          );
        expectedOwnerSourceHash = owned.payloadHash;
      } else if (decision.kind !== "bootstrap") {
        if (
          decision.kind !== "review" ||
          decision.sourceResultId === null ||
          lease.intent.kind !== "review"
        )
          throw new AgentTeamStateError(
            "conflict",
            "Fanout control admission has no genuine initial source or reserved token",
          );
        const result = tx
          .select()
          .from(agentTeamTaskResults)
          .where(eq(agentTeamTaskResults.id, decision.sourceResultId))
          .get();
        const source =
          result === undefined
            ? undefined
            : tx
                .select()
                .from(agentTeamGraphDecisions)
                .where(
                  and(
                    eq(agentTeamGraphDecisions.scopeId, context.scope.id),
                    eq(agentTeamGraphDecisions.targetTaskId, result.taskId),
                    eq(agentTeamGraphDecisions.kind, "controller-dispatch"),
                  ),
                )
                .get();
        if (
          source === undefined ||
          source.id !== lease.intent.branchRootDecisionId
        )
          throw new AgentTeamStateError(
            "conflict",
            "Missing fanout rework token cannot become an initial admission",
          );
      }
      const reserved = state.tokens.filter(
        (token) => token.state === "reserved",
      ).length;
      const consuming =
        (lease.intent.kind === "final" || (lease.intent.kind === "review" && lease.intent.tokenKey !== null))
          ? 1
          : 0;
      if (
        context.scope.controlTurnCount + reserved + 1 - consuming >
        context.definition.execution.graph.limits.maxControlTurns
      )
        throw new AgentTeamStateError(
          "limit",
          "Fanout actual control admission exceeds protected headroom",
        );
    }
    if (lease.intent.ownerSourceHash !== expectedOwnerSourceHash)
      throw new AgentTeamStateError(
        "conflict",
        "Fanout actual admission owner/source hash changed",
      );
    if ((decision.targetKind === "stage") !== (lease.intent.kind === "stage"))
      throw new AgentTeamStateError(
        "conflict",
        "Fanout admission intent kind differs from actual target",
      );
    const commonProof = {
      queuedMessageId: input.queuedMessageId,
      inputId: input.id,
      executionId: execution.id,
      originalRequestId: args.requestId,
      requestId: args.requestId,
      providerId: args.source.providerId,
      providerSessionId: args.source.providerSessionId,
      requestGeneration: context.scope.requestGeneration,
      scopeCancelEpoch: context.scope.cancelEpoch,
      readyOrdinal: lease.binding.readyOrdinal,
      issuedAt: args.now,
    };
    const proof =
      lease.intent.kind === "stage"
        ? {
            ...commonProof,
            kind: "stage" as const,
            stageDecisionId: decision.id,
            branchEpoch: lease.intent.branchEpoch,
          }
        : {
            ...commonProof,
            kind: "control" as const,
            controlDecisionId: decision.id,
            chiefEpoch: lease.intent.chiefEpoch,
            branchEpoch,
          };
    if (
      control &&
      (lease.intent.kind === "final" || (lease.intent.kind === "review" && lease.intent.tokenKey !== null))
    ) {
      const key = lease.intent.tokenKey;
      tokens = state.tokens.map((token) =>
        token.spec.tokenKey === key
          ? { spec: token.spec, state: "consumed" as const, admission: proof }
          : token,
      );
    }
    const nextLease = parseAgentTeamFanoutAdmissionLease({
      ...lease,
      admission: proof,
    });
    const nextState: AgentTeamFanoutState = {
      ...state,
      revision: state.revision + 1,
      tokens,
      fairness: {
        lastAdmitted: {
          readyOrdinal: lease.binding.readyOrdinal,
          kind: lease.intent.kind,
          inputId: input.id,
          admissionProofHash: hashAgentTeamGraphPayload({
            domain: "agent-team-fanout-request-issued",
            version: 1,
            proof,
          }),
        },
        controlPreferenceUsed: lease.intent.kind === "review",
      },
    };
    parseAgentTeamFanoutScopeState(nextState, "controller-fanout-v1");
    const claimed = tx
      .update(agentTeamGraphDecisions)
      .set({
        capacityState: "held",
        admissionLease: nextLease,
        updatedAt: args.now,
      })
      .where(
        and(
          eq(agentTeamGraphDecisions.id, decision.id),
          eq(agentTeamGraphDecisions.capacityState, "dormant"),
          eq(agentTeamGraphDecisions.targetInputId, decision.targetInputId!),
          sql`${agentTeamGraphDecisions.admissionLease} = ${JSON.stringify(decision.admissionLease)}`,
        ),
      )
      .run().changes;
    const counted = tx
      .update(agentTeamGraphScopes)
      .set({
        fanoutState: nextState,
        controlTurnCount: context.scope.controlTurnCount + (control ? 1 : 0),
        updatedAt: args.now,
      })
      .where(
        and(
          eq(agentTeamGraphScopes.id, context.scope.id),
          eq(agentTeamGraphScopes.cancelEpoch, context.scope.cancelEpoch),
          eq(
            agentTeamGraphScopes.controlTurnCount,
            context.scope.controlTurnCount,
          ),
          sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(context.scope.fanoutState)}`,
        ),
      )
      .run().changes;
    if (claimed !== 1 || counted !== 1)
      throw new AgentTeamStateError(
        "conflict",
        "Fanout actual admission lost its decision/scope CAS",
      );
    const actualControls = tx
      .select({ value: count() })
      .from(agentTeamGraphDecisions)
      .innerJoin(
        agentTeamManagedInputs,
        eq(agentTeamManagedInputs.id, agentTeamGraphDecisions.targetInputId),
      )
      .innerJoin(
        agentTeamTaskExecutions,
        eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId),
      )
      .innerJoin(
        queuedTaskRuns,
        eq(
          queuedTaskRuns.queuedMessageId,
          agentTeamManagedInputs.queuedMessageId,
        ),
      )
      .where(
        and(
          eq(agentTeamGraphDecisions.scopeId, context.scope.id),
          eq(agentTeamGraphDecisions.targetKind, "control"),
          eq(agentTeamTaskExecutions.taskId, context.scope.ownerTaskId),
          eq(agentTeamTaskExecutions.threadId, context.scope.controlThreadId),
          sql`${queuedTaskRuns.originalRequestId} IS NOT NULL`,
        ),
      )
      .get()!.value;
    if (actualControls !== context.scope.controlTurnCount + (control ? 1 : 0))
      throw new AgentTeamStateError(
        "conflict",
        "Fanout actual control count differs from request-issued queue rows",
      );
    if (lease.intent.kind === "final") requireFanoutFinalDecision(tx, getDecision(tx, decision.id), args.now);
  }
}

function fanoutVerificationOwnership(
  db: DbQueryConnection,
  args: ControllerVerificationArgs,
) {
  if (args.verifier.kind !== "managed-input") return null;
  const purpose = getAgentTeamGraphInputDisposition(db, args.verifier.inputId);
  if (purpose?.kind !== "controller-review") return null;
  const context = requireAgentTeamControllerScopeContext(db, purpose.scopeId);
  if (context.compiled.version !== "controller-fanout-v1") return null;
  if (context.scope.currentControlInputId !== args.verifier.inputId)
    throw new AgentTeamStateError(
      "stopped",
      "Fanout verification requires its exact current chief input",
    );
  const ownership = collectFanoutVerificationOwnership(db, args, purpose);
  if (ownership !== null) {
    requireFanoutReviewVisitAuthority(db, ownership);
    if (ownership.stage.id !== ownership.canonical.id) requireFanoutMemberConsumedReview(db, ownership);
  }
  return ownership;
}
function collectFanoutVerificationOwnership(
  db: DbQueryConnection,
  args: ControllerVerificationArgs,
  purpose: { scopeId: string; decisionId: string },
) {
  if (args.verifier.kind !== "managed-input") return null;
  const context = requireAgentTeamControllerScopeContext(db, purpose.scopeId);
  if (context.compiled.version !== "controller-fanout-v1") return null;
  const compiled = context.compiled;
  const outcomeProvided = Object.hasOwn(args, "outcome");
  if (
    args.verdict === "accepted"
      ? !outcomeProvided ||
        (args.outcome !== "success" && args.outcome !== "failure")
      : outcomeProvided
  )
    throw new AgentTeamStateError(
      "invalid",
      "Accepted fanout review requires explicit business outcome; rejected review forbids it",
    );
  const result = db
    .select()
    .from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, args.resultId))
    .get();
  if (result === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Fanout source result is unavailable",
    );
  const chain = requireAgentTeamControllerManagedInputChain(db, result.inputId);
  const stage = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, context.scope.id),
        eq(agentTeamGraphDecisions.targetTaskId, result.taskId),
        eq(agentTeamGraphDecisions.targetKind, "stage"),
      ),
    )
    .get();
  const review = getAgentTeamManagedInput(db, args.verifier.inputId);
  const reviewDecision = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.id, purpose.decisionId))
    .get();
  const sourceTask = getAgentTeamTask(db, result.taskId);
  const sourceRun = db
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, chain.input.queuedMessageId))
    .get();
  const reviewExecution =
    review === null
      ? undefined
      : db
          .select()
          .from(agentTeamTaskExecutions)
          .where(eq(agentTeamTaskExecutions.id, review.executionId))
          .get();
  const reviewRun =
    review === null
      ? undefined
      : db
          .select()
          .from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, review.queuedMessageId))
          .get();
  if (
    stage === undefined ||
    sourceTask === null ||
    review === null ||
    reviewDecision === undefined ||
    sourceRun === undefined ||
    reviewRun === undefined ||
    reviewExecution === undefined ||
    result.inputId !== chain.input.id ||
    chain.initial.id !== stage.targetInputId ||
    chain.execution.taskId !== sourceTask.id ||
    chain.execution.threadId !== stage.targetThreadId ||
    sourceTask.requestId !== context.request.id ||
    sourceTask.parentTaskId !== context.scope.ownerTaskId ||
    sourceTask.generation !== result.taskGeneration ||
    result.requestGeneration !== context.scope.requestGeneration ||
    stage.state !== "bound" ||
    stage.graphHash !== context.scope.graphHash ||
    stage.requestGeneration !== context.scope.requestGeneration ||
    stage.ownerGeneration !== context.scope.ownerGeneration ||
    stage.cancelEpoch !== context.scope.cancelEpoch ||
    context.request.generation !== context.scope.requestGeneration ||
    context.task.generation !== context.scope.ownerGeneration ||
    context.scope.closedAt !== null ||
    ["closed", "cancel_pending"].includes(context.scope.phase) ||
    stage.targetTaskGeneration !== sourceTask.generation ||
    stage.targetRoleHash !== targetRoleHash(context, sourceTask.roleId) ||
    sourceRun.threadId !== chain.execution.threadId ||
    sourceRun.originalRequestId === null ||
    result.turnId === null ||
    sourceRun.requestId !== result.actualRequestId ||
    sourceRun.turnId !== result.turnId ||
    sourceRun.providerId !== result.providerId ||
    sourceRun.providerSessionId !== result.providerSessionId ||
    sourceRun.state !== result.terminalState ||
    !["succeeded", "failed"].includes(result.terminalState) ||
    chain.execution.stopRequestedAt !== null ||
    reviewDecision.kind !== "review" ||
    reviewDecision.state !== "bound" ||
    reviewDecision.scopeId !== context.scope.id ||
    reviewDecision.sourceResultId !== result.id ||
    reviewDecision.sourceInputId !== result.inputId ||
    reviewDecision.targetInputId !== review.id ||
    reviewDecision.targetQueuedMessageId !== review.queuedMessageId ||
    reviewDecision.targetThreadId !== context.scope.controlThreadId ||
    reviewDecision.targetTaskId !== context.scope.ownerTaskId ||
    reviewDecision.cancelEpoch !== context.scope.cancelEpoch ||
    reviewDecision.requestGeneration !== context.scope.requestGeneration ||
    reviewDecision.ownerGeneration !== context.scope.ownerGeneration ||
    reviewDecision.graphHash !== context.scope.graphHash ||
    reviewDecision.targetRoleHash !==
      targetRoleHash(context, compiled.controller.roleId) ||
    reviewDecision.payloadHash !==
      hashAgentTeamGraphPayload(reviewDecision.input) ||
    reviewExecution.taskId !== context.scope.ownerTaskId ||
    reviewExecution.threadId !== context.scope.controlThreadId ||
    reviewExecution.taskGeneration !== context.scope.ownerGeneration ||
    reviewExecution.requestGeneration !== context.scope.requestGeneration ||
    reviewExecution.stopRequestedAt !== null ||
    review.kind !== "child-results" ||
    review.resultIds.length !== 1 ||
    review.resultIds[0] !== result.id ||
    review.cancellationIds.length !== 0 ||
    reviewRun.threadId !== context.scope.controlThreadId ||
    reviewRun.originalRequestId === null ||
    reviewRun.requestId === null ||
    reviewRun.turnId === null ||
    reviewRun.providerId === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout verification differs from exact stage/raw/verifier/native ownership",
    );
  requireGraphInputLeaf(db, chain.input.id, chain.execution.id);
  const branch = parseAgentTeamFanoutBranchMetadata(stage);
  const root = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.id, branch.rootDecisionId))
    .get();
  if (root === undefined || root.scopeId !== context.scope.id)
    throw new AgentTeamStateError(
      "conflict",
      "Fanout branch root is outside its source scope",
    );
  const rootMetadata = parseAgentTeamFanoutBranchMetadata(root);
  if (
    rootMetadata.state === null ||
    hashAgentTeamGraphPayload(root.branchProvenance) !==
      hashAgentTeamGraphPayload(stage.branchProvenance) ||
    rootMetadata.state.branchCancelEpoch !==
      branch.provenance.capturedBranchCancelEpoch
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout review source is not its exact current branch visit",
    );
  const member = branch.provenance.kind === "fork-member";
  if (member ? stage.kind !== "result-edge"
    : stage.id === root.id ? stage.kind !== "controller-dispatch" : stage.kind !== "result-edge")
    throw new AgentTeamStateError(
      "stopped",
      "Fanout review requires its initial prefix or exact accepted original member return",
    );
  const canonical = getDecision(db, branch.provenance.originalBusinessRootDecisionId);
  const canonicalTask = getAgentTeamTask(db, canonical.targetTaskId);
  if (
    canonicalTask === null || canonical.scopeId !== context.scope.id ||
    canonical.kind !== "controller-dispatch" || canonical.targetKind !== "stage" ||
    canonical.requestGeneration !== context.scope.requestGeneration ||
    canonical.ownerGeneration !== context.scope.ownerGeneration || canonical.cancelEpoch !== context.scope.cancelEpoch ||
    canonical.graphHash !== context.scope.graphHash || canonical.targetTaskGeneration !== canonicalTask.generation ||
    canonicalTask.requestId !== context.request.id || canonicalTask.parentTaskId !== context.scope.ownerTaskId ||
    canonicalTask.roleId !== canonical.targetRoleId ||
    canonical.targetRoleId !== compiled.dispatch.targetRoleId || canonical.targetNodeId !== compiled.dispatch.targetNodeId ||
    canonical.targetRoleHash !== targetRoleHash(context, canonicalTask.roleId) ||
    canonical.payloadHash !== hashAgentTeamGraphPayload(canonical.input) ||
    canonical.payloadHash !== hashAgentTeamGraphPayload([{ type: "text", text: canonicalTask.prompt, mentions: [] }])
  )
    throw new AgentTeamStateError("conflict", "Fanout canonical business activation differs from initial dispatch");
  const sourceReviewHash = hashAgentTeamGraphPayload({
    kind: "review",
    scopeId: context.scope.id,
    compiledPlanHash: context.scope.compiledPlanHash,
    resultId: result.id,
    sourceInputId: chain.input.id,
    sourceInputHash: chain.input.queuedContentHash,
    sourceExecutionId: chain.execution.id,
    sourceDecisionId: stage.id,
    taskGeneration: result.taskGeneration,
    requestGeneration: result.requestGeneration,
    actualRequestId: result.actualRequestId,
    turnId: result.turnId,
    providerId: result.providerId,
    providerSessionId: result.providerSessionId,
    terminalState: result.terminalState,
    output: result.output,
    outputEventSequence: result.outputEventSequence,
    outputTruncated: result.outputTruncated,
    cancelEpoch: context.scope.cancelEpoch,
  });
  if (reviewDecision.sourceHash !== sourceReviewHash)
    throw new AgentTeamStateError(
      "conflict",
      "Fanout pending review raw-source signature changed",
    );
  const selected =
    args.verdict === "accepted"
      ? compiled.outcomes.filter(
          (edge) =>
            edge.sourceNodeId === stage.targetNodeId &&
            edge.trigger === args.outcome,
        )
      : [];
  if (member && args.verdict === "accepted" && (selected.length !== 1 || selected[0]?.target.kind !== "controller"))
    throw new AgentTeamStateError("stopped", "Member verdict requires one compiled direct controller return");
  const selectedEdgeSetHash = hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-selected-outcome",
    version: 1,
    scopeId: context.scope.id,
    sourceStageDecisionId: stage.id,
    verdict: args.verdict,
    ...(args.verdict === "accepted" ? { outcome: args.outcome } : {}),
    edges: selected,
  });
  const baseVerificationSourceHash = fanoutVerificationSourceHash({
    scope: context.scope, canonical, canonicalTask, result, chain, review, reviewDecision, reviewRun,
    root, branch: rootMetadata, selectedEdgeSetHash,
  }, args, sourceReviewHash);
  const stored = reviewDecision.reviewFanoutDisposition;
  const verificationSourceHash = stored?.kind === "rework-reserved"
    ? fanoutReworkVerificationHash(baseVerificationSourceHash, stored.edgeId, stored.nextReworkOrdinal,
      fanoutReworkTargetProjection(db, getDecision(db, stored.targetDecisionId)))
    : baseVerificationSourceHash;
  const ownership = {
    ...context,
    compiled,
    canonical,
    result,
    stage,
    sourceTask,
    chain,
    sourceRun,
    review,
    reviewDecision,
    reviewExecution,
    reviewRun,
    root,
    branch: rootMetadata,
    canonicalTask,
    selected,
    selectedEdgeSetHash,
    verificationSourceHash,
  };
  return ownership;
}
function fanoutVerificationSourceHash(
  context: Pick<NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>,
    "scope" | "canonical" | "canonicalTask" | "result" | "chain" | "review" | "reviewDecision" | "reviewRun" | "root" | "branch" | "selectedEdgeSetHash">,
  args: ControllerVerificationArgs,
  sourceReviewHash: string,
): string {
  const { canonical, canonicalTask, result, review, reviewDecision, reviewRun, root, selectedEdgeSetHash } = context;
  const branchState = context.branch.state;
  if (branchState === null) throw new AgentTeamStateError("conflict", "Verification hash lost current branch state");
  return hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-verification",
    version: 1,
    scopeId: context.scope.id,
    compiledPlanHash: context.scope.compiledPlanHash,
    businessSpecification: {
      rootDecisionId: canonical.id,
      taskId: canonicalTask.id,
      prompt: canonicalTask.prompt,
    },
    sourceReviewHash,
    raw: {
      id: result.id,
      inputId: result.inputId,
      taskGeneration: result.taskGeneration,
      requestGeneration: result.requestGeneration,
      actualRequestId: result.actualRequestId,
      turnId: result.turnId,
      providerId: result.providerId,
      providerSessionId: result.providerSessionId,
      terminalState: result.terminalState,
      output: result.output,
      outputEventSequence: result.outputEventSequence,
      outputTruncated: result.outputTruncated,
    },
    verifier: {
      decisionId: reviewDecision.id,
      inputId: review.id,
      inputHash: review.queuedContentHash,
      originalRequestId: reviewRun.originalRequestId,
      requestId: reviewRun.requestId,
      turnId: reviewRun.turnId,
      providerId: reviewRun.providerId,
      providerSessionId: reviewRun.providerSessionId,
    },
    branchRootDecisionId: root.id,
    branchEpoch: branchState.branchCancelEpoch,
    verdict: args.verdict,
    ...(args.verdict === "accepted" ? { outcome: args.outcome } : {}),
    selectedEdgeSetHash,
    evidence: args.evidence,
  });
}

type FanoutMemberArrival = Extract<NonNullable<Decision["reviewFanoutDisposition"]>, { kind: "branch-arrived" }>;

function requireFanoutMemberOriginalFork(
  db: DbQueryConnection,
  context: NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>,
): Extract<NonNullable<Decision["reviewFanoutDisposition"]>, { kind: "fork-reserved" }> {
  const provenance = context.branch.provenance;
  if (provenance.kind !== "fork-member")
    throw new AgentTeamStateError("conflict", "Member arrival requires immutable fork provenance");
  const producer = getDecision(db, provenance.forkReviewDecisionId);
  const stored = getAgentTeamFanoutReviewHashes(producer.reviewFanoutDisposition);
  const source = db.select().from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, stored.receipt.sourceResultId)).get();
  if (source === undefined || source.evidence === null || producer.targetInputId === null)
    throw new AgentTeamStateError("conflict", "Member arrival lost its original verified fork source");
  const verification: ControllerVerificationArgs = {
    resultId: source.id, verdict: stored.receipt.verdict,
    ...(stored.receipt.verdict === "accepted" ? { outcome: stored.receipt.trigger } : {}),
    evidence: source.evidence, verifier: { kind: "managed-input", inputId: producer.targetInputId },
  };
  const original = requireFanoutProducingReviewOwnership(db, producer, verification);
  const committed = requireCommittedFanoutReceipt(db, original, verification);
  const receipt = committed.receipt;
  if (receipt.kind !== "fork-reserved" ||
    receipt.originalBusinessRootDecisionId !== context.canonical.id ||
    receipt.membershipHash !== provenance.membershipHash ||
    receipt.inheritedPrefixReworks !== provenance.inheritedPrefixReworks ||
    !receipt.members.some((member) => member.targetDecisionId === context.root.id &&
      member.branchRootDecisionId === context.root.id && member.ordinal === provenance.ordinal))
    throw new AgentTeamStateError("conflict", "Member arrival differs from its complete original fork membership");
  return receipt;
}

function requireFanoutMemberConsumedReview(db: DbQueryConnection, context: FanoutReviewOwnership): void {
  const { state } = requireFanoutLedger(db, context);
  if (context.branch.provenance.kind === "fork-member") {
    const fork = requireFanoutMemberOriginalFork(db, context);
    validateFanoutMemberConsumedReview(db, context, fork, state);
  } else validateFanoutVisitConsumedReview(db, context, state);
}
function validateFanoutMemberConsumedReview(db: DbQueryConnection, context: FanoutReviewOwnership,
  fork: Extract<FanoutReviewReceipt, { kind: "fork-reserved" }>, state: AgentTeamFanoutState): void {
  const provenance = context.branch.provenance;
  if (provenance.kind !== "fork-member" || provenance.membershipHash !== fork.membershipHash ||
    provenance.inheritedPrefixReworks !== fork.inheritedPrefixReworks ||
    !fork.members.some((member) => member.branchRootDecisionId === context.root.id && member.ordinal === provenance.ordinal))
    throw new AgentTeamStateError("conflict", "Visit review lost its original fork branch membership");
  validateFanoutVisitConsumedReview(db, context, state);
}
function validateFanoutVisitConsumedReview(db: DbQueryConnection, context: FanoutReviewOwnership,
  state: AgentTeamFanoutState): void {
  const lease = parseAgentTeamFanoutAdmissionLease(context.reviewDecision.admissionLease);
  const token = state.tokens.find((entry) => entry.spec.kind === "review" && entry.spec.stageDecisionId === context.stage.id);
  if (token?.state !== "consumed" || token.spec.kind !== "review")
    throw new AgentTeamStateError("conflict", "Visit verdict has no exact consumed review token");
  const ownerId = token.spec.owner.kind === "fork" ? token.spec.owner.forkReviewDecisionId : token.spec.owner.ownerReviewDecisionId;
  const owner = getDecision(db, ownerId);
  const hashes = getAgentTeamFanoutReviewHashes(owner.reviewFanoutDisposition);
  const receipt = hashes.receipt;
  const specs = receipt.kind === "fork-reserved" ? receipt.tokenSpecs : receipt.kind === "rework-reserved" ? [receipt.tokenSpec] : [];
  const branch = context.branch.state;
  if (branch === null || branch.stop !== null || owner.scopeId !== context.scope.id || owner.kind !== "review" ||
    !specs.some((spec) => hashAgentTeamGraphPayload(spec) === hashAgentTeamGraphPayload(token.spec)) ||
    token.spec.sourceReceiptHash !== hashes.authorityHash || token.spec.branchRootDecisionId !== context.root.id ||
    token.spec.branchEpoch !== branch.branchCancelEpoch || token.spec.scopeCancelEpoch !== context.scope.cancelEpoch ||
    (receipt.kind === "rework-reserved" && (receipt.targetDecisionId !== context.stage.id ||
      receipt.originalBusinessRootDecisionId !== context.canonical.id || receipt.sourceBranchRootDecisionId !== context.root.id ||
      context.stage.sourceHash !== hashes.payloadHash)) ||
    lease.intent.kind !== "review" || lease.intent.tokenKey !== token.spec.tokenKey ||
    lease.intentHash !== hashAgentTeamFanoutActivationIntent(lease.intent) ||
    lease.intent.decisionId !== context.reviewDecision.id || lease.intent.queuedMessageId !== context.review.queuedMessageId ||
    lease.intent.payloadHash !== context.reviewDecision.payloadHash || lease.intent.ownerSourceHash !== hashes.payloadHash ||
    lease.intent.branchRootDecisionId !== context.root.id || lease.intent.branchEpoch !== branch.branchCancelEpoch ||
    lease.intent.chiefEpoch !== context.reviewDecision.waitEpoch ||
    context.reviewDecision.branchRootDecisionId !== context.root.id ||
    hashAgentTeamGraphPayload(context.reviewDecision.branchProvenance) !== hashAgentTeamGraphPayload(context.stage.branchProvenance) ||
    lease.binding.inputId !== context.review.id || lease.binding.queuedMessageId !== context.review.queuedMessageId ||
    lease.binding.executionId !== context.reviewExecution.id || lease.admission === null ||
    hashAgentTeamGraphPayload(token.admission) !== hashAgentTeamGraphPayload(lease.admission) ||
    token.admission.kind !== "control" || token.admission.controlDecisionId !== context.reviewDecision.id ||
    token.admission.inputId !== context.review.id || token.admission.queuedMessageId !== context.review.queuedMessageId ||
    token.admission.executionId !== context.reviewExecution.id || token.admission.originalRequestId !== context.reviewRun.originalRequestId ||
    token.admission.requestId !== token.admission.originalRequestId || token.admission.providerId !== context.reviewRun.providerId ||
    token.admission.providerSessionId !== context.reviewRun.providerSessionId ||
    token.admission.requestGeneration !== context.scope.requestGeneration || token.admission.scopeCancelEpoch !== context.scope.cancelEpoch ||
    token.admission.chiefEpoch !== context.reviewDecision.waitEpoch || token.admission.branchEpoch !== branch.branchCancelEpoch ||
    token.admission.readyOrdinal !== lease.binding.readyOrdinal)
    throw new AgentTeamStateError("conflict", "Visit verdict differs from its immutable owning review receipt and native admission");
  requireAgentTeamRoleAccountBinding(db, { request: context.request, roleId: context.stage.targetRoleId, threadId: context.stage.targetThreadId });
  requireAgentTeamRoleAccountBinding(db, { request: context.request, roleId: context.compiled.controller.roleId, threadId: context.scope.controlThreadId });
}

function fanoutArrivalNativeSources(
  db: DbQueryConnection,
  context: NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>,
): Pick<FanoutMemberArrival["arrival"], "rawNativeSource" | "reviewNativeSource"> {
  const { scope, result, reviewRun, sourceRun, review, reviewDecision, reviewExecution, chain, stage, root, branch } = context;
  const originalRequestId = sourceRun.originalRequestId;
  const reviewOriginalRequestId = reviewRun.originalRequestId;
  const reviewRequestId = reviewRun.requestId;
  const reviewTurnId = reviewRun.turnId;
  const reviewProviderId = reviewRun.providerId;
  if (branch.state === null ||
    result.outputEventSequence === null || result.turnId === null ||
    originalRequestId === null || reviewOriginalRequestId === null || reviewRequestId === null ||
    reviewTurnId === null || reviewProviderId === null)
    throw new AgentTeamStateError("conflict", "Member arrival requires actual raw event and exact admitted return source");
  const event = getAgentTeamTurnFinalMessage(db, {
    threadId: chain.execution.threadId, turnId: result.turnId,
    source: { providerId: result.providerId, providerSessionId: result.providerSessionId },
  });
  if (event === null || event.sequence !== result.outputEventSequence)
    throw new AgentTeamStateError("conflict", "Member arrival raw event proof is unavailable");
  let value: unknown;
  try { value = JSON.parse(event.data); }
  catch { throw new AgentTeamStateError("conflict", "Member arrival raw event payload is malformed"); }
  const message = z.object({ item: z.object({ type: z.literal("agentMessage"), text: z.string() }) }).safeParse(value);
  if (!message.success)
    throw new AgentTeamStateError("conflict", "Member arrival raw event has no canonical native output");
  const output = normalizeAgentTeamResultOutput(message.data.item.text);
  if (output.output !== result.output || output.outputTruncated !== result.outputTruncated)
    throw new AgentTeamStateError("conflict", "Member arrival raw output differs from canonical native event");
  const identity = {
    scopeId: scope.id, compiledPlanHash: scope.compiledPlanHash, graphHash: scope.graphHash,
    requestGeneration: scope.requestGeneration, ownerGeneration: scope.ownerGeneration,
    scopeCancelEpoch: scope.cancelEpoch, branchRootDecisionId: root.id, branchEpoch: branch.state.branchCancelEpoch,
  };
  const raw = {
    originalRequestId, requestId: result.actualRequestId, turnId: result.turnId,
    providerId: result.providerId, providerSessionId: result.providerSessionId,
    eventSequence: result.outputEventSequence, outputHash: hashAgentTeamGraphPayload(message.data.item.text),
    outputTruncated: result.outputTruncated,
  };
  const chief = {
    reviewDecisionId: reviewDecision.id, inputId: review.id,
    originalRequestId: reviewOriginalRequestId, requestId: reviewRequestId, turnId: reviewTurnId,
    providerId: reviewProviderId, providerSessionId: reviewRun.providerSessionId,
  };
  return {
    rawNativeSource: { ...raw, proofHash: hashAgentTeamGraphPayload({
      domain: "agent-team-fanout-arrival-raw", version: 1, ...identity,
      stageDecisionId: stage.id, resultId: result.id, inputId: result.inputId,
      queuedMessageId: chain.input.queuedMessageId, executionId: chain.execution.id,
      terminalState: result.terminalState, native: raw,
    }) },
    reviewNativeSource: { ...chief, proofHash: hashAgentTeamGraphPayload({
      domain: "agent-team-fanout-arrival-review", version: 1, ...identity,
      queuedMessageId: review.queuedMessageId, executionId: reviewExecution.id,
      admission: reviewDecision.admissionLease?.admission, native: chief,
    }) },
  };
}

function fanoutMemberArrivalDraft(
  db: DbQueryConnection,
  context: NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>,
  outcome: "success" | "failure",
): Omit<FanoutMemberArrival["arrival"], "arrivalReceiptHash"> {
  const branch = context.branch.state;
  const edge = context.selected[0];
  const nodeId = context.stage.targetNodeId;
  if (context.branch.provenance.kind !== "fork-member" || branch === null || nodeId === null ||
    context.selected.length !== 1 || edge?.target.kind !== "controller")
    throw new AgentTeamStateError("conflict", "Member arrival requires its exact compiled controller return");
  return { branchRootDecisionId: context.root.id, branchEpoch: branch.branchCancelEpoch,
    currentVisitDecisionId: context.stage.id, nodeId, roleId: context.stage.targetRoleId,
    rawResultId: context.result.id, rawInputId: context.result.inputId, verdict: "accepted",
    businessOutcome: outcome, selectedReturnEdgeId: edge.edgeId, ...fanoutArrivalNativeSources(db, context) };
}
function requireCommittedFanoutMemberArrival(
  db: DbQueryConnection,
  context: NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>,
  receipt: FanoutMemberArrival,
): void {
  const fork = requireFanoutMemberOriginalFork(db, context);
  validateCommittedFanoutMemberArrival(db, context, receipt, fork);
}

function validateCommittedFanoutMemberArrival(
  db: DbQueryConnection,
  context: NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>,
  receipt: FanoutMemberArrival,
  fork: Extract<NonNullable<Decision["reviewFanoutDisposition"]>, { kind: "fork-reserved" }>,
): void {
  if (context.branch.provenance.kind !== "fork-member")
    throw new AgentTeamStateError("conflict", "Committed arrival lost original fork provenance");
  const branch = context.branch.state;
  const { arrivalReceiptHash, ...arrival } = receipt.arrival;
  void arrivalReceiptHash;
  if (receipt.forkReviewDecisionId !== context.branch.provenance.forkReviewDecisionId ||
    receipt.membershipHash !== fork.membershipHash || branch === null ||
    !["arrived", "settled"].includes(branch.phase) || branch.arrival === null ||
    hashAgentTeamGraphPayload(branch.arrival.fact) !== hashAgentTeamGraphPayload(receipt.arrival) ||
    hashAgentTeamGraphPayload(arrival) !== hashAgentTeamGraphPayload(fanoutMemberArrivalDraft(db, context, receipt.trigger)))
    throw new AgentTeamStateError("conflict", "Committed member arrival differs from its immutable branch/raw/review proof");
}

function fanoutMemberSuccessfulSettlementProof(
  context: Pick<NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>,
    "scope" | "root" | "review" | "reviewDecision" | "reviewExecution" | "reviewRun">,
  receipt: FanoutMemberArrival,
): string {
  return hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-arrival-successful-review-settlement", version: 1,
    scopeId: context.scope.id, compiledPlanHash: context.scope.compiledPlanHash, graphHash: context.scope.graphHash,
    requestGeneration: context.scope.requestGeneration, ownerGeneration: context.scope.ownerGeneration,
    scopeCancelEpoch: context.scope.cancelEpoch, forkReviewDecisionId: receipt.forkReviewDecisionId,
    membershipHash: receipt.membershipHash, arrivalReceiptHash: receipt.arrival.arrivalReceiptHash,
    branchRootDecisionId: context.root.id, branchEpoch: receipt.sourceBranchEpoch,
    reviewDecisionId: context.reviewDecision.id, inputId: context.review.id,
    queuedMessageId: context.review.queuedMessageId, executionId: context.reviewExecution.id,
    admission: context.reviewDecision.admissionLease?.admission,
    originalRequestId: context.reviewRun.originalRequestId, requestId: context.reviewRun.requestId,
    turnId: context.reviewRun.turnId, providerId: context.reviewRun.providerId,
    providerSessionId: context.reviewRun.providerSessionId, terminalState: "succeeded",
  });
}

function settleFanoutMemberArrivalInTransaction(
  tx: DbTransaction,
  context: NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>,
  receipt: FanoutMemberArrival,
  now: number,
): void {
  const branch = context.branch.state;
  if (branch === null || branch.arrival === null || context.reviewRun.state !== "succeeded")
    throw new AgentTeamStateError("stopped", "Only actual successful member chief transport may settle its arrival");
  const proof = fanoutMemberSuccessfulSettlementProof(context, receipt);
  if (branch.phase === "settled") {
    if (branch.arrival.successfulReviewSettlementProofHash !== proof)
      throw new AgentTeamStateError("conflict", "Settled member arrival changed successful native proof");
    return;
  }
  if (branch.phase !== "arrived" || branch.arrival.successfulReviewSettlementProofHash !== null)
    throw new AgentTeamStateError("conflict", "Member arrival settlement is outside its exact unspent branch state");
  const changed = tx.update(agentTeamGraphDecisions).set({ branchState: {
    ...branch, phase: "settled", revision: branch.revision + 1,
    arrival: { ...branch.arrival, successfulReviewSettlementProofHash: proof },
  }, updatedAt: now }).where(and(
    eq(agentTeamGraphDecisions.id, context.root.id),
    sql`${agentTeamGraphDecisions.branchState} = ${JSON.stringify(context.root.branchState)}`,
    eq(agentTeamGraphDecisions.cancelEpoch, context.scope.cancelEpoch),
  )).run().changes;
  if (changed !== 1) throw new AgentTeamStateError("conflict", "Member arrival lost its exact successful settlement CAS");
}

function forkReceiptForSettledFanoutAnchor(
  db: DbQueryConnection,
  context: NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>,
  receipt: NonNullable<Decision["reviewFanoutDisposition"]>,
): Extract<NonNullable<Decision["reviewFanoutDisposition"]>, { kind: "fork-reserved" }> | null {
  if (receipt.kind === "fork-reserved") return receipt;
  if (receipt.kind !== "branch-arrived") return null;
  const branch = context.branch.state;
  if (branch?.phase !== "settled" || branch.arrival?.successfulReviewSettlementProofHash !==
    fanoutMemberSuccessfulSettlementProof(context, receipt))
    throw new AgentTeamStateError("stopped", "Member chief anchor has no exact successful arrival settlement");
  return requireFanoutMemberOriginalFork(db, context);
}

function hasExactSettledMemberPendingAnchor(
  db: DbQueryConnection,
  original: NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>,
  current: Decision,
  input: NonNullable<ReturnType<typeof getAgentTeamManagedInput>>,
): boolean {
  const { scope } = original;
  if (scope.phase !== "blocked" || current.waitEpoch + 1 !== scope.waitEpoch ||
    current.capacityState !== "released" || current.sourceResultId === null)
    return false;
  const fork = getAgentTeamFanoutReviewHashes(original.reviewDecision.reviewFanoutDisposition).receipt;
  const receipt = getAgentTeamFanoutReviewHashes(current.reviewFanoutDisposition).receipt;
  if (fork.kind !== "fork-reserved" || receipt.kind !== "branch-arrived" ||
    receipt.forkReviewDecisionId !== original.reviewDecision.id || receipt.membershipHash !== fork.membershipHash)
    return false;
  const state = parseAgentTeamFanoutScopeState(scope.fanoutState, "controller-fanout-v1");
  const selectedTokens = state.tokens.filter((token) => token.state === "reserved" && token.binding?.kind === "decision");
  const selectedToken = selectedTokens[0];
  if (selectedTokens.length !== 1 || selectedToken?.state !== "reserved" ||
    selectedToken.binding?.kind !== "decision" || selectedToken.spec.kind !== "review" ||
    !fork.tokenSpecs.some((spec) => hashAgentTeamGraphPayload(spec) === hashAgentTeamGraphPayload(selectedToken.spec)))
    return false;
  const selected = getDecision(db, selectedToken.binding.controlDecisionId);
  if (selected.scopeId !== scope.id || selected.state !== "reserved" || selected.capacityState !== "dormant" ||
    selected.targetInputId !== null || selected.admissionLease !== null || selected.waitEpoch !== scope.waitEpoch ||
    selected.sourceResultId === null || selected.kind !== "review")
    return false;
  const pending = loadControllerRawStageResult(db, selected.sourceResultId, Date.now());
  const metadata = parseAgentTeamFanoutBranchMetadata(pending.stageDecision);
  const root = getDecision(db, metadata.rootDecisionId);
  const rootMetadata = parseAgentTeamFanoutBranchMetadata(root);
  const pendingProvenance = metadata.provenance;
  if (pendingProvenance.kind !== "fork-member" || rootMetadata.state === null ||
    rootMetadata.state.phase !== "open" || rootMetadata.state.failure !== null || rootMetadata.state.stop !== null ||
    rootMetadata.state.currentVisitDecisionId !== pending.stageDecision.id ||
    rootMetadata.state.branchCancelEpoch !== pendingProvenance.capturedBranchCancelEpoch ||
    pendingProvenance.forkReviewDecisionId !== original.reviewDecision.id ||
    pendingProvenance.membershipHash !== fork.membershipHash ||
    pending.result.verdict !== "unverified" || selected.sourceHash !== reviewSourceHash(pending) ||
    selected.sourceInputId !== pending.input.id || selected.sourceResultId !== pending.result.id ||
    !fork.members.some((member) => member.targetDecisionId === pending.stageDecision.id &&
      member.branchRootDecisionId === root.id && member.ordinal === pendingProvenance.ordinal))
    return false;
  requireSelectedFanoutReviewToken(pending, selected, { metadata, root, rootMetadata });
  const raw = loadControllerRawStageResult(db, current.sourceResultId, Date.now());
  const chain = requireAgentTeamControllerManagedInputChain(db, raw.result.inputId);
  const branchRoot = getDecision(db, receipt.sourceBranchRootDecisionId);
  const branch = parseAgentTeamFanoutBranchMetadata(branchRoot);
  const run = db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId)).get();
  const execution = db.select().from(agentTeamTaskExecutions).where(eq(agentTeamTaskExecutions.id, input.executionId)).get();
  const control = getThread(db, scope.controlThreadId);
  if (control === null || run === undefined || execution === undefined || execution.id !== original.reviewExecution.id ||
    execution.stopRequestedAt !== null || run.state !== "succeeded" ||
    control.providerId !== run.providerId || control.providerSessionId !== run.providerSessionId ||
    !threadQuiescent(db, scope.controlThreadId, undefined, input.id) ||
    current.sourceHash !== reviewSourceHash(raw) || current.sourceInputId !== raw.input.id ||
    raw.result.verdict !== "accepted" || raw.result.evidence === null || raw.result.verifierInputId !== input.id ||
    raw.result.verifierKind !== "managed-input" || receipt.sourceStageDecisionId !== raw.stageDecision.id ||
    receipt.sourceResultId !== raw.result.id || receipt.sourceInputId !== raw.input.id || receipt.verifierInputId !== input.id ||
    receipt.originalBusinessRootDecisionId !== original.canonical.id ||
    branch.provenance.kind !== "fork-member" || branch.provenance.forkReviewDecisionId !== original.reviewDecision.id ||
    branch.state?.phase !== "settled" || branch.state.currentVisitDecisionId !== raw.stageDecision.id ||
    branch.state.branchCancelEpoch !== branch.provenance.capturedBranchCancelEpoch ||
    hashAgentTeamGraphPayload(raw.stageDecision.branchProvenance) !== hashAgentTeamGraphPayload(branchRoot.branchProvenance))
    return false;
  const selectedEdges = original.compiled.outcomes.filter((edge) => edge.sourceNodeId === raw.stageDecision.targetNodeId &&
    edge.trigger === receipt.trigger);
  const selectedEdgeSetHash = hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-selected-outcome", version: 1, scopeId: scope.id,
    sourceStageDecisionId: raw.stageDecision.id, verdict: "accepted", outcome: receipt.trigger, edges: selectedEdges,
  });
  const currentContext = {
    ...original, result: raw.result, stage: raw.stageDecision, sourceTask: raw.stage, chain,
    sourceRun: raw.run, review: input, reviewDecision: current, reviewExecution: execution, reviewRun: run,
    root: branchRoot, branch, selected: selectedEdges, selectedEdgeSetHash,
  };
  const verification: ControllerVerificationArgs = {
    resultId: raw.result.id, verdict: "accepted", outcome: receipt.trigger,
    evidence: raw.result.evidence, verifier: { kind: "managed-input", inputId: input.id },
  };
  if (receipt.verificationSourceHash !== fanoutVerificationSourceHash(currentContext, verification, reviewSourceHash(raw)) ||
    receipt.sourceBranchEpoch !== branch.state.branchCancelEpoch ||
    branch.state.arrival?.successfulReviewSettlementProofHash !== fanoutMemberSuccessfulSettlementProof(currentContext, receipt))
    return false;
  validateFanoutMemberConsumedReview(db, currentContext, fork, state);
  validateCommittedFanoutMemberArrival(db, currentContext, receipt, fork);
  return true;
}

type FanoutReviewOwnership = NonNullable<ReturnType<typeof collectFanoutVerificationOwnership>>;
type FanoutReviewReceipt = NonNullable<Decision["reviewFanoutDisposition"]>;
type FanoutFinalEnvelope = ReturnType<typeof parseAgentTeamFanoutFinalEnvelope>;

function fanoutProducingReviewProof(context: FanoutReviewOwnership, receipt: FanoutReviewReceipt): string {
  return hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-producing-review-success", version: 1,
    scopeId: context.scope.id, compiledPlanHash: context.scope.compiledPlanHash,
    graphHash: context.scope.graphHash, requestGeneration: context.scope.requestGeneration,
    ownerGeneration: context.scope.ownerGeneration, cancelEpoch: context.scope.cancelEpoch,
    reviewDecisionId: context.reviewDecision.id, inputId: context.review.id,
    queuedMessageId: context.review.queuedMessageId, executionId: context.reviewExecution.id,
    receiptPayloadHash: getAgentTeamFanoutReviewHashes(receipt).payloadHash,
    admission: context.reviewDecision.admissionLease?.admission,
    originalRequestId: context.reviewRun.originalRequestId, requestId: context.reviewRun.requestId,
    turnId: context.reviewRun.turnId, providerId: context.reviewRun.providerId,
    providerSessionId: context.reviewRun.providerSessionId, terminalState: "succeeded",
  });
}
function requireFanoutHistoricalReviewRows(db: DbQueryConnection, decisionId: string) {
  const decision = getDecision(db, decisionId);
  const stored = getAgentTeamFanoutReviewHashes(decision.reviewFanoutDisposition);
  const result = db.select().from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, stored.receipt.sourceResultId)).get();
  if (decision.kind !== "review" || decision.targetInputId === null || result === undefined || result.evidence === null)
    throw new AgentTeamStateError("conflict", "Final history has no exact committed review/raw evidence");
  const verification: ControllerVerificationArgs = {
    resultId: result.id, verdict: stored.receipt.verdict,
    ...(stored.receipt.verdict === "accepted" ? { outcome: stored.receipt.trigger } : {}),
    evidence: result.evidence, verifier: { kind: "managed-input", inputId: decision.targetInputId },
  };
  const context = collectFanoutVerificationOwnership(db, verification, { scopeId: decision.scopeId, decisionId });
  if (context === null || context.reviewRun.state !== "succeeded" || decision.capacityState !== "released")
    throw new AgentTeamStateError("stopped", "Final history requires its exact successful producing native review");
  if (context.branch.state === null || context.branch.state.failure !== null || context.branch.state.stop !== null)
    throw new AgentTeamStateError("stopped", "Final history is fenced by its exact branch failure or Stop");
  requireFanoutReviewVisitAuthority(db, context);
  const committed = requireCommittedFanoutReceiptBase(db, context, verification);
  return { context, committed, verification };
}
function fanoutFinalSourceManifest(db: DbQueryConnection, context: FanoutReviewOwnership, receipt: FanoutReviewReceipt) {
  if (receipt.kind !== "fork-reserved" && receipt.kind !== "controller-return")
    throw new AgentTeamStateError("conflict", "Final source manifest requires the exact original successful owner");
  const hashes = getAgentTeamFanoutReviewHashes(receipt);
  const native = fanoutArrivalNativeSources(db, context);
  return completeAgentTeamFanoutFinalSourceManifest({
    version: 1,
    owner: receipt.kind === "fork-reserved" ? {
      kind: "fork", forkReviewDecisionId: context.reviewDecision.id,
      forkReceiptAuthorityHash: hashes.authorityHash, forkReceiptPayloadHash: hashes.payloadHash,
      membershipHash: receipt.membershipHash,
    } : {
      kind: "prefix", ownerReviewDecisionId: context.reviewDecision.id,
      ownerReceiptAuthorityHash: hashes.authorityHash, ownerReceiptPayloadHash: hashes.payloadHash,
    },
    prefixSource: {
      sourceStageDecisionId: context.stage.id, sourceTaskId: context.sourceTask.id,
      sourceInputId: context.result.inputId, sourceResultId: context.result.id,
      sourceQueuedMessageId: context.chain.input.queuedMessageId, sourceExecutionId: context.chain.execution.id,
      taskGeneration: context.result.taskGeneration, requestGeneration: context.result.requestGeneration,
      rawReviewSourceHash: context.reviewDecision.sourceHash!, verificationSourceHash: receipt.verificationSourceHash,
      ...native, reviewNativeSource: { ...native.reviewNativeSource,
        successfulSettlementProofHash: fanoutProducingReviewProof(context, receipt) },
    },
  });
}
function fanoutPrefixSettledArrival(db: DbQueryConnection, context: FanoutReviewOwnership,
  receipt: Extract<FanoutReviewReceipt, { kind: "controller-return" }>) {
  const branch = context.branch.state;
  const nodeId = context.stage.targetNodeId;
  if (branch === null || branch.failure !== null || branch.stop !== null || branch.phase !== "open" ||
    branch.currentVisitDecisionId !== context.stage.id || nodeId === null || context.selected.length !== 1 ||
    context.selected[0]?.edgeId !== receipt.edgeId || context.selected[0].target.kind !== "controller")
    throw new AgentTeamStateError("conflict", "Final prefix lost its exact compiled controller return");
  const native = fanoutArrivalNativeSources(db, context);
  return {
    branchRootDecisionId: context.root.id, branchEpoch: branch.branchCancelEpoch,
    currentVisitDecisionId: context.stage.id, nodeId, roleId: context.stage.targetRoleId,
    rawResultId: context.result.id, rawInputId: context.result.inputId,
    verdict: "accepted" as const, businessOutcome: receipt.trigger, selectedReturnEdgeId: receipt.edgeId,
    arrivalReceiptHash: getAgentTeamFanoutReviewHashes(receipt).authorityHash,
    ...native, reviewNativeSource: { ...native.reviewNativeSource,
      successfulSettlementProofHash: fanoutProducingReviewProof(context, receipt) },
  };
}
function reconstructFanoutFinalEnvelope(db: DbQueryConnection, scopeId: string, ownerReviewDecisionId: string): FanoutFinalEnvelope {
  const { context: owner, committed } = requireFanoutHistoricalReviewRows(db, ownerReviewDecisionId);
  const receipt = committed.receipt;
  const { scope } = owner;
  if (scope.id !== scopeId || !["blocked", "finalizing"].includes(scope.phase) ||
    scope.fanoutState === null || scope.fanoutState.aggregateFailure !== null || scope.fanoutState.closeWorkIntent !== null)
    throw new AgentTeamStateError("stopped", "Successful final snapshot is fenced by scope or aggregate failure");
  const businessSpecificationHash = hashAgentTeamGraphPayload({
    stageDecisionId: owner.canonical.id, taskId: owner.canonicalTask.id, prompt: owner.canonicalTask.prompt,
  });
  const common = { version: 1 as const, businessSpecificationRootDecisionId: owner.canonical.id, businessSpecificationHash };
  let settledSnapshot: ReturnType<typeof completeAgentTeamFanoutFinalSnapshot>;
  if (receipt.kind === "fork-reserved") {
    const { state } = requireFanoutLedger(db, owner);
    const members = receipt.members.map((member) => {
      const root = getDecision(db, member.branchRootDecisionId);
      const branch = parseAgentTeamFanoutBranchMetadata(root);
      if (branch.state?.phase !== "settled" || branch.state.failure !== null || branch.state.stop !== null ||
        branch.state.arrival === null || branch.state.arrival.successfulReviewSettlementProofHash === null ||
        branch.provenance.kind !== "fork-member" || branch.provenance.forkReviewDecisionId !== ownerReviewDecisionId ||
        branch.provenance.membershipHash !== receipt.membershipHash || branch.provenance.ordinal !== member.ordinal)
        throw new AgentTeamStateError("stopped", "Final snapshot waits for every exact successful settled member");
      const fact = branch.state.arrival.fact;
      const { context, committed: verified } = requireFanoutHistoricalReviewRows(db, fact.reviewNativeSource.reviewDecisionId);
      validateFanoutMemberConsumedReview(db, context, receipt, state);
      if (verified.receipt.kind !== "branch-arrived")
        throw new AgentTeamStateError("conflict", "Final member has no immutable arrival receipt");
      validateCommittedFanoutMemberArrival(db, context, verified.receipt, receipt);
      if (context.root.id !== member.branchRootDecisionId || context.stage.id !== branch.state.currentVisitDecisionId ||
        branch.state.arrival.successfulReviewSettlementProofHash !== fanoutMemberSuccessfulSettlementProof(context, verified.receipt))
        throw new AgentTeamStateError("conflict", "Final member native settlement differs from frozen branch authority");
      return { ...fact, ordinal: member.ordinal, reviewNativeSource: { ...fact.reviewNativeSource,
        successfulSettlementProofHash: branch.state.arrival.successfulReviewSettlementProofHash } };
    });
    settledSnapshot = completeAgentTeamFanoutFinalSnapshot({ ...common, kind: "fork", forkReviewDecisionId: ownerReviewDecisionId,
      membershipHash: receipt.membershipHash, members });
  } else if (receipt.kind === "controller-return") {
    settledSnapshot = completeAgentTeamFanoutFinalSnapshot({ ...common, kind: "prefix", ownerReviewDecisionId,
      source: fanoutPrefixSettledArrival(db, owner, receipt) });
  } else throw new AgentTeamStateError("stopped", "Exhausted or rework-producing review cannot authorize a successful final");
  return completeAgentTeamFanoutFinalEnvelope({ version: 2, settledSnapshot,
    sourceManifest: fanoutFinalSourceManifest(db, owner, receipt) });
}
function fanoutFinalOwnerId(envelope: FanoutFinalEnvelope): string {
  const owner = envelope.sourceManifest.owner;
  return owner.kind === "fork" ? owner.forkReviewDecisionId : owner.ownerReviewDecisionId;
}
function fanoutFinalResultIds(envelope: FanoutFinalEnvelope): string[] {
  const snapshot = envelope.settledSnapshot;
  return [...new Set([envelope.sourceManifest.prefixSource.sourceResultId,
    ...(snapshot.kind === "fork" ? snapshot.members.map((member) => member.rawResultId) : [snapshot.source.rawResultId])])].sort();
}
function requireFanoutFinalDecision(db: DbQueryConnection, decision: Decision, now: number) {
  const context = requireScopeWork(db, decision.scopeId, now, true);
  const { scope, request, compiled, definition } = context;
  const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
  const intent = lease.intent;
  if (compiled.version !== "controller-fanout-v1" || intent.kind !== "final" || decision.kind !== "finalize" ||
    decision.targetKind !== "control" || !["reserved", "bound"].includes(decision.state) || scope.phase !== "finalizing" ||
    scope.fanoutState === null || scope.fanoutState.aggregateFailure !== null || scope.fanoutState.closeWorkIntent !== null ||
    decision.cancelEpoch !== scope.cancelEpoch || decision.requestGeneration !== scope.requestGeneration ||
    decision.ownerGeneration !== scope.ownerGeneration || decision.graphHash !== scope.graphHash ||
    decision.waitEpoch !== scope.waitEpoch || intent.chiefEpoch !== scope.waitEpoch ||
    decision.targetTaskId !== scope.ownerTaskId || decision.targetThreadId !== scope.controlThreadId ||
    decision.targetTaskGeneration !== scope.ownerGeneration || decision.targetRoleId !== compiled.controller.roleId ||
    decision.targetRoleHash !== targetRoleHash(context, compiled.controller.roleId) ||
    decision.payloadHash !== hashAgentTeamGraphPayload(decision.input) || intent.payloadHash !== decision.payloadHash ||
    intent.decisionId !== decision.id || intent.queuedMessageId !== decision.targetQueuedMessageId ||
    decision.targetQueuedMessageId === null || decision.readyOrdinal !== lease.binding.readyOrdinal)
    throw new AgentTeamStateError("conflict", "Final decision differs from its exact scope/intent/accepted chief");
  const envelope = parseAgentTeamFanoutFinalEnvelope(intent.snapshot);
  if (decision.sourceHash !== envelope.snapshotHash || intent.ownerSourceHash !== envelope.snapshotHash ||
    hashAgentTeamGraphPayload(reconstructFanoutFinalEnvelope(db, scope.id, fanoutFinalOwnerId(envelope))) !== hashAgentTeamGraphPayload(envelope))
    throw new AgentTeamStateError("conflict", "Final intent source manifest or settled membership changed");
  const priorRows = db.select({ id: agentTeamGraphDecisions.id }).from(agentTeamGraphDecisions)
    .where(and(eq(agentTeamGraphDecisions.scopeId, scope.id), eq(agentTeamGraphDecisions.targetInputId, intent.currentChiefInputId)))
    .limit(2).all();
  if (priorRows.length !== 1) throw new AgentTeamStateError("conflict", "Final intent has no unique actual preceding review");
  const prior = requireFanoutHistoricalReviewRows(db, priorRows[0]!.id);
  const expectedProof = prior.committed.receipt.kind === "branch-arrived"
    ? fanoutMemberSuccessfulSettlementProof(prior.context, prior.committed.receipt)
    : fanoutProducingReviewProof(prior.context, prior.committed.receipt);
  if (prior.context.review.id !== intent.currentChiefInputId || prior.context.result.id !== intent.currentChiefResultId ||
    decision.sourceResultId !== prior.context.result.id || decision.sourceInputId !== prior.context.review.id ||
    decision.verifierInputId !== prior.context.review.id || decision.waitEpoch !== prior.context.reviewDecision.waitEpoch + 1 ||
    intent.currentChiefSourceProofHash !== expectedProof)
    throw new AgentTeamStateError("conflict", "Final activation lost its exact successful preceding chief input");
  const execution = getAgentTeamExecutionByThread(db, scope.controlThreadId);
  const role = definition.roles.find((entry) => entry.id === compiled.controller.roleId);
  if (execution === null || role === undefined || execution.id !== prior.context.reviewExecution.id ||
    execution.taskId !== scope.ownerTaskId || execution.taskGeneration !== scope.ownerGeneration ||
    execution.requestGeneration !== scope.requestGeneration || execution.stopRequestedAt !== null ||
    lease.binding.executionId !== execution.id ||
    (decision.targetInputId === null ? scope.currentControlInputId !== intent.currentChiefInputId || lease.binding.inputId !== null || lease.binding.queuedMessageId !== null
      : scope.currentControlInputId !== decision.targetInputId || lease.binding.inputId !== decision.targetInputId ||
        lease.binding.queuedMessageId !== decision.targetQueuedMessageId))
    throw new AgentTeamStateError("stopped", "Final activation must reuse the exact accepted chief execution and current input");
  const owner = envelope.sourceManifest.owner;
  const ownerId = owner.kind === "fork" ? owner.forkReviewDecisionId : owner.ownerReviewDecisionId;
  const ownerHashes = getAgentTeamFanoutReviewHashes(getDecision(db, ownerId).reviewFanoutDisposition);
  const state = parseAgentTeamFanoutScopeState(scope.fanoutState, "controller-fanout-v1");
  const token = state.tokens.find((entry) => entry.spec.tokenKey === intent.tokenKey);
  const specs = ownerHashes.receipt.kind === "fork-reserved" ? ownerHashes.receipt.tokenSpecs
    : ownerHashes.receipt.kind === "controller-return" ? [ownerHashes.receipt.tokenSpec] : [];
  if (token?.spec.kind !== "final" || token.spec.scopeCancelEpoch !== scope.cancelEpoch ||
    scope.controlTurnCount !== scope.waitEpoch - (token.state === "reserved" ? 1 : 0) ||
    !specs.some((spec) => hashAgentTeamGraphPayload(spec) === hashAgentTeamGraphPayload(token.spec)) ||
    (token.state === "reserved" ? decision.targetInputId === null
      ? token.binding?.kind !== "decision" || token.binding.controlDecisionId !== decision.id
      : token.binding?.kind !== "input" || token.binding.controlDecisionId !== decision.id ||
        token.binding.inputId !== decision.targetInputId || token.binding.queuedMessageId !== decision.targetQueuedMessageId
      : token.state !== "consumed" || lease.admission === null || token.admission.kind !== "control" ||
        token.admission.controlDecisionId !== decision.id || token.admission.inputId !== decision.targetInputId ||
        token.admission.queuedMessageId !== decision.targetQueuedMessageId || token.admission.executionId !== execution.id ||
        hashAgentTeamGraphPayload(token.admission) !== hashAgentTeamGraphPayload(lease.admission)))
    throw new AgentTeamStateError("conflict", "Final activation has no exact original protected final token");
  const accountBinding = requireAgentTeamRoleAccountBinding(db, { request, roleId: role.id, threadId: scope.controlThreadId });
  if (accountBinding === null) throw new AgentTeamStateError("stopped", "Final accepted chief account is unavailable");
  const launch = db.select().from(agentTeamChatLaunches).where(eq(agentTeamChatLaunches.requestId, request.id)).get();
  return { ...context, decision, result: prior.context.result, input: prior.context.chain.input,
    stage: prior.context.stage, execution, role, accountBinding, envelope,
    previousControlInputId: intent.currentChiefInputId, queuedMessageId: decision.targetQueuedMessageId,
    environmentId: scope.originEnvironmentId, hostId: scope.originHostId,
    serviceTier: launch?.entryServiceTier ?? "default", clientLanguage: launch?.clientLanguage ?? null,
    instructions: controlInstructions(context) };
}

function reserveFanoutFinalInTransaction(tx: DbTransaction, current: FanoutReviewOwnership,
  receipt: FanoutReviewReceipt, now: number): Decision | null {
  const { scope } = current;
  if (scope.phase === "finalizing") {
    const existing = tx.select().from(agentTeamGraphDecisions).where(and(
      eq(agentTeamGraphDecisions.scopeId, scope.id), eq(agentTeamGraphDecisions.kind, "finalize"),
      eq(agentTeamGraphDecisions.cancelEpoch, scope.cancelEpoch),
    )).limit(2).all();
    if (existing.length !== 1) throw new AgentTeamStateError("conflict", "Finalizing scope lost its unique frozen final decision");
    requireFanoutFinalDecision(tx, existing[0]!, now);
    return existing[0]!;
  }
  if (scope.phase !== "blocked" || scope.fanoutState === null ||
    scope.fanoutState.aggregateFailure !== null || scope.fanoutState.closeWorkIntent !== null ||
    scope.currentControlInputId !== current.review.id || current.reviewRun.state !== "succeeded" ||
    current.reviewDecision.capacityState !== "released" ||
    !threadQuiescent(tx, scope.controlThreadId, undefined, current.review.id)) return null;
  const ownerId = scope.fanoutState.forkReviewDecisionId ?? current.reviewDecision.id;
  let envelope: FanoutFinalEnvelope;
  try { envelope = reconstructFanoutFinalEnvelope(tx, scope.id, ownerId); }
  catch (error) {
    if (error instanceof AgentTeamStateError && error.code === "stopped") return null;
    throw error;
  }
  const { state } = requireFanoutLedger(tx, current);
  const token = state.tokens.find((entry) => entry.spec.kind === "final" &&
    (entry.spec.owner.kind === "fork" ? entry.spec.owner.forkReviewDecisionId : entry.spec.owner.ownerReviewDecisionId) === ownerId);
  if (token?.state !== "reserved" || token.binding !== null || token.spec.kind !== "final")
    throw new AgentTeamStateError("conflict", "Successful final has no unused exact protected final hold");
  const id = "team_graph_decision_" + nanoid();
  const queuedMessageId = createQueuedThreadMessageId();
  try { requireControllerFinalQuiescence(tx, scope, { id, targetQueuedMessageId: queuedMessageId }); }
  catch (error) {
    if (error instanceof AgentTeamStateError && error.code === "stopped") return null;
    throw error;
  }
  const proof = receipt.kind === "branch-arrived" ? fanoutMemberSuccessfulSettlementProof(current, receipt)
    : fanoutProducingReviewProof(current, receipt);
  const input = [{ type: "text" as const, text:
    "Produce the final answer for the original business specification. Read the exact frozen final source context and all its paginated managed_results before reporting. This is the only finalization input; do not dispatch or delegate new work.", mentions: [] }];
  const ordinal = state.nextReadyOrdinal;
  const intent = {
    kind: "final" as const, decisionId: id, queuedMessageId, payloadHash: hashAgentTeamGraphPayload(input),
    ownerSourceHash: envelope.snapshotHash, readyOrdinal: ordinal, chiefEpoch: scope.waitEpoch + 1,
    tokenKey: token.spec.tokenKey, snapshot: envelope, currentChiefSourceProofHash: proof,
    currentChiefInputId: current.review.id, currentChiefResultId: current.result.id,
  };
  const lease = parseAgentTeamFanoutAdmissionLease({ version: 1, intent,
    intentHash: hashAgentTeamFanoutActivationIntent(intent), binding: {
      inputId: null, queuedMessageId: null, executionId: current.reviewExecution.id, readyOrdinal: ordinal,
    }, admission: null, stop: null });
  tx.insert(agentTeamGraphDecisions).values({
    id, scopeId: scope.id, decisionKey: JSON.stringify(["fanout-final-v2", ownerId, envelope.snapshotHash]),
    kind: "finalize", targetKind: "control", state: "reserved", capacityState: "dormant",
    requestGeneration: scope.requestGeneration, ownerGeneration: scope.ownerGeneration, waitEpoch: scope.waitEpoch + 1,
    cancelEpoch: scope.cancelEpoch, graphHash: scope.graphHash, sourceInputId: current.review.id,
    sourceResultId: current.result.id, verifierInputId: current.review.id, edgeId: null,
    sourceHash: envelope.snapshotHash, targetNodeId: null,
    targetRoleId: current.compiled.controller.roleId, targetRoleHash: targetRoleHash(current, current.compiled.controller.roleId),
    targetTaskId: scope.ownerTaskId, targetTaskGeneration: scope.ownerGeneration, targetThreadId: scope.controlThreadId,
    targetQueuedMessageId: queuedMessageId, targetInputId: null, input, payloadHash: intent.payloadHash,
    readyOrdinal: ordinal, admissionLease: lease, createdAt: now, updatedAt: now,
  }).run();
  const next = parseAgentTeamFanoutScopeState({ ...state, revision: state.revision + 1,
    nextReadyOrdinal: ordinal + 1, tokens: state.tokens.map((entry) => entry.spec.tokenKey === token.spec.tokenKey
      ? { spec: entry.spec, state: "reserved", binding: { kind: "decision", controlDecisionId: id } } : entry),
  }, "controller-fanout-v1");
  const changed = tx.update(agentTeamGraphScopes).set({ phase: "finalizing", waitEpoch: scope.waitEpoch + 1,
    fanoutState: next, updatedAt: now }).where(and(
      eq(agentTeamGraphScopes.id, scope.id), eq(agentTeamGraphScopes.phase, "blocked"),
      eq(agentTeamGraphScopes.currentControlInputId, current.review.id), eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch),
      eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch), eq(agentTeamGraphScopes.controlTurnCount, scope.controlTurnCount),
      sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(scope.fanoutState)}`,
  )).run().changes;
  if (changed !== 1) throw new AgentTeamStateError("conflict", "Final reservation lost exact current chief and protected-token scope CAS");
  return getDecision(tx, id);
}
function bindFanoutFinalLeaseInTransaction(tx: DbTransaction, decision: Decision,
  input: typeof agentTeamManagedInputs.$inferSelect, now: number,
  context: ReturnType<typeof requireFanoutFinalDecision>): void {
  const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
  if (hashAgentTeamGraphPayload(decision.admissionLease) !== hashAgentTeamGraphPayload(context.decision.admissionLease))
    throw new AgentTeamStateError("conflict", "Final bind changed its validated reserved lease");
  const state = parseAgentTeamFanoutScopeState(context.scope.fanoutState, "controller-fanout-v1");
  if (lease.intent.kind !== "final" || lease.binding.inputId !== null || lease.binding.queuedMessageId !== null ||
    lease.admission !== null || decision.targetInputId !== input.id || input.executionId !== context.execution.id)
    throw new AgentTeamStateError("conflict", "Final lease binding differs from its reserved immutable snapshot");
  const nextLease = parseAgentTeamFanoutAdmissionLease({ ...lease,
    binding: { ...lease.binding, inputId: input.id, queuedMessageId: input.queuedMessageId } });
  const linked = tx.update(agentTeamGraphDecisions).set({ admissionLease: nextLease, updatedAt: now }).where(and(
    eq(agentTeamGraphDecisions.id, decision.id), eq(agentTeamGraphDecisions.targetInputId, input.id),
    sql`${agentTeamGraphDecisions.admissionLease} = ${JSON.stringify(decision.admissionLease)}`,
  )).run().changes;
  const tokenKey = lease.intent.tokenKey;
  const next = parseAgentTeamFanoutScopeState({ ...state, revision: state.revision + 1,
    tokens: state.tokens.map((entry) => entry.spec.tokenKey === tokenKey
      ? { spec: entry.spec, state: "reserved", binding: { kind: "input", controlDecisionId: decision.id,
        inputId: input.id, queuedMessageId: input.queuedMessageId } } : entry),
  }, "controller-fanout-v1");
  const changed = tx.update(agentTeamGraphScopes).set({ fanoutState: next, updatedAt: now }).where(and(
    eq(agentTeamGraphScopes.id, context.scope.id), eq(agentTeamGraphScopes.currentControlInputId, input.id),
    eq(agentTeamGraphScopes.waitEpoch, decision.waitEpoch), eq(agentTeamGraphScopes.cancelEpoch, decision.cancelEpoch),
    sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(context.scope.fanoutState)}`,
  )).run().changes;
  if (linked !== 1 || changed !== 1) throw new AgentTeamStateError("conflict", "Final bind lost exact lease/token/current-input CAS");
}

export function getAgentTeamControllerFinalSourceContext(db: DbQueryConnection, inputId: string) {
  const purpose = getAgentTeamGraphInputDisposition(db, inputId);
  if (purpose?.kind !== "controller-finalize") return null;
  const root = requireAgentTeamControllerScopeContext(db, purpose.scopeId);
  if (root.compiled.version !== "controller-fanout-v1") return null;
  const decision = getDecision(db, purpose.decisionId);
  const context = requireFanoutFinalDecision(db, decision, Date.now());
  const input = getAgentTeamManagedInput(db, inputId);
  const run = input === null ? undefined : db.select().from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId)).get();
  const thread = getThread(db, context.scope.controlThreadId);
  const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
  if (input === null || input.id !== context.scope.currentControlInputId || input.id !== decision.targetInputId ||
    input.executionId !== context.execution.id || input.kind !== "initial" || input.taskGeneration !== context.scope.ownerGeneration ||
    input.requestGeneration !== context.scope.requestGeneration || run === undefined || run.state !== "running" ||
    run.requestId === null || run.turnId === null || run.providerId === null || run.originalRequestId === null ||
    thread === null || thread.status !== "active" || thread.providerId !== run.providerId || thread.providerSessionId !== run.providerSessionId ||
    decision.capacityState !== "held" || lease.admission?.kind !== "control" ||
    lease.admission.originalRequestId !== run.originalRequestId || lease.admission.providerId !== run.providerId ||
    lease.admission.providerSessionId !== run.providerSessionId)
    throw new AgentTeamStateError("stopped", "Final sources require the exact current admitted final native input");
  requireGraphInputLeaf(db, input.id, input.executionId);
  const owner = requireFanoutHistoricalReviewRows(db, fanoutFinalOwnerId(context.envelope)).context;
  return {
    kind: "controller-finalize" as const, scopeId: context.scope.id, compilerVersion: "controller-fanout-v1" as const,
    finalDecisionId: decision.id, finalInputId: input.id,
    canonicalSpecification: { stageDecisionId: owner.canonical.id, taskId: owner.canonicalTask.id,
      prompt: owner.canonicalTask.prompt, businessSpecificationHash: context.envelope.settledSnapshot.businessSpecificationHash },
    snapshot: context.envelope, sourceResultIds: fanoutFinalResultIds(context.envelope),
  };
}
export function listAgentTeamControllerFinalSourceResults(db: DbQueryConnection,
  args: { inputId: string; afterResultId?: string; limit: number }) {
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 100)
    throw new AgentTeamStateError("invalid", "Final source result limit is invalid");
  const context = getAgentTeamControllerFinalSourceContext(db, args.inputId);
  if (context === null) return [];
  if (args.afterResultId !== undefined && !context.sourceResultIds.includes(args.afterResultId))
    throw new AgentTeamStateError("invalid", "Final source cursor is outside frozen membership");
  return db.select().from(agentTeamTaskResults).where(and(
    inArray(agentTeamTaskResults.id, context.sourceResultIds),
    args.afterResultId === undefined ? undefined : gt(agentTeamTaskResults.id, args.afterResultId),
  )).orderBy(agentTeamTaskResults.id).limit(args.limit).all();
}

function fanoutReworkTargetProjection(db: DbQueryConnection, decision: Decision) {
  const task = getAgentTeamTask(db, decision.targetTaskId);
  if (task === null || decision.kind !== "result-edge" || decision.targetKind !== "stage" ||
    decision.targetQueuedMessageId === null || task.generation !== decision.targetTaskGeneration ||
    task.roleId !== decision.targetRoleId || decision.payloadHash !== hashAgentTeamGraphPayload(decision.input) ||
    decision.payloadHash !== hashAgentTeamGraphPayload([{ type: "text", text: task.prompt, mentions: [] }]))
    throw new AgentTeamStateError("conflict", "Rework target differs from its actual immutable task payload");
  return {
    decisionId: decision.id, decisionKey: decision.decisionKey, graphHash: decision.graphHash,
    scopeId: decision.scopeId, requestGeneration: decision.requestGeneration,
    ownerGeneration: decision.ownerGeneration, cancelEpoch: decision.cancelEpoch,
    sourceInputId: decision.sourceInputId, sourceResultId: decision.sourceResultId, verifierInputId: decision.verifierInputId,
    edgeId: decision.edgeId, nodeId: decision.targetNodeId, roleId: decision.targetRoleId, roleHash: decision.targetRoleHash,
    taskId: task.id, taskGeneration: task.generation, taskRequestId: task.requestId, parentTaskId: task.parentTaskId,
    threadId: decision.targetThreadId, queuedMessageId: decision.targetQueuedMessageId,
    payloadHash: decision.payloadHash, branchRootDecisionId: decision.branchRootDecisionId,
    branchProvenance: decision.branchProvenance,
  };
}
function fanoutReworkVerificationHash(baseHash: string, edgeId: string, nextReworkOrdinal: number,
  target: ReturnType<typeof fanoutReworkTargetProjection>): string {
  return hashAgentTeamGraphPayload({ domain: "agent-team-fanout-rework-verification", version: 1,
    baseVerificationSourceHash: baseHash, edgeId, nextReworkOrdinal, target });
}
function fanoutBranchReworkLineage(db: DbQueryConnection, context: FanoutReviewOwnership) {
  const { receipts } = requireFanoutLedger(db, context);
  const reworks = [...receipts.values()].filter((item) => item.receipt.kind === "rework-reserved" &&
    item.receipt.sourceBranchRootDecisionId === context.root.id);
  const inherited = context.branch.provenance.inheritedPrefixReworks;
  const visited = new Set<string>();
  const visits = [context.root.id];
  let current = context.root.id;
  for (let count = 0; count <= context.definition.execution.graph.limits.maxReworksPerBranch; count++) {
    const next = reworks.filter((item) => item.receipt.sourceStageDecisionId === current);
    if (next.length > 1) throw new AgentTeamStateError("conflict", "Rework source has multiple committed successors");
    const item = next[0];
    if (item === undefined) break;
    if (item.receipt.kind !== "rework-reserved" || visited.has(item.review.id))
      throw new AgentTeamStateError("conflict", "Rework lineage repeats a committed business transition");
    const receipt = item.receipt;
    const target = getDecision(db, receipt.targetDecisionId);
    const projection = fanoutReworkTargetProjection(db, target);
    const source = getDecision(db, current);
    const route = context.compiled.rework.routes.find((entry) => entry.sourceNodeId === source.targetNodeId);
    if (route?.edgeId !== receipt.edgeId || receipt.nextReworkOrdinal !== inherited + visited.size + 1 ||
      projection.scopeId !== context.scope.id || projection.graphHash !== context.scope.graphHash ||
      projection.requestGeneration !== context.scope.requestGeneration || projection.ownerGeneration !== context.scope.ownerGeneration ||
      projection.cancelEpoch !== context.scope.cancelEpoch || projection.branchRootDecisionId !== context.root.id ||
      projection.sourceInputId !== receipt.verifierInputId || projection.verifierInputId !== receipt.verifierInputId ||
      projection.sourceResultId !== receipt.sourceResultId || projection.edgeId !== receipt.edgeId ||
      projection.nodeId !== source.targetNodeId || projection.roleId !== source.targetRoleId ||
      projection.roleHash !== targetRoleHash(context, source.targetRoleId) ||
      projection.taskRequestId !== context.request.id || projection.parentTaskId !== context.scope.ownerTaskId ||
      hashAgentTeamGraphPayload(projection.branchProvenance) !== hashAgentTeamGraphPayload(source.branchProvenance) ||
      target.sourceHash !== item.payloadHash || receipt.tokenSpec.kind !== "review" ||
      receipt.tokenSpec.stageDecisionId !== target.id || receipt.tokenSpec.branchRootDecisionId !== context.root.id ||
      receipt.tokenSpec.owner.kind !== "prefix" || receipt.tokenSpec.owner.ownerReviewDecisionId !== item.review.id ||
      receipt.tokenSpec.sourceReceiptHash !== item.authorityHash)
      throw new AgentTeamStateError("conflict", "Rework lineage differs from its compiled route and immutable owned receipt");
    visited.add(item.review.id); current = target.id; visits.push(current);
  }
  if (visited.size !== reworks.length || current !== context.branch.state?.currentVisitDecisionId)
    throw new AgentTeamStateError("conflict", "Branch current visit differs from complete committed rework lineage");
  return { inherited, committed: visited.size, visits };
}
function requireFanoutReviewVisitAuthority(db: DbQueryConnection, context: FanoutReviewOwnership): void {
  const lineage = fanoutBranchReworkLineage(db, context);
  if (!lineage.visits.includes(context.stage.id))
    throw new AgentTeamStateError("conflict", "Review source is outside its complete immutable branch visits");
  if (context.result.verdict === "unverified" && context.branch.state?.currentVisitDecisionId !== context.stage.id)
    throw new AgentTeamStateError("stopped", "Only the exact current branch visit may publish a new verdict");
}
function recordFanoutReworkInTransaction(tx: DbTransaction, context: FanoutReviewOwnership,
  args: ControllerVerificationArgs): void {
  const { scope, compiled, definition, review, reviewDecision, result, root, stage } = context;
  const { state, receipts } = requireFanoutLedger(tx, context);
  const lineage = fanoutBranchReworkLineage(tx, context);
  const route = compiled.rework.routes.find((entry) => entry.sourceNodeId === stage.targetNodeId);
  if (route?.edgeId === null || route === undefined)
    throw new AgentTeamStateError("conflict", "Configured rework producer requires its exact compiled self route");
  const edgeId = route.edgeId;
  const nextReworkOrdinal = lineage.inherited + lineage.committed + 1;
  const limits = definition.execution.graph.limits;
  const reasons: Extract<AgentTeamFanoutReceiptDraft, { kind: "exhausted"; verdict: "rejected"; edgeId: string }>["exhaustion"]["reasons"] = [];
  if (nextReworkOrdinal > limits.maxReworksPerBranch) reasons.push("reworks-per-branch");
  if (scope.transitionCount + 1 > limits.maxTransitions) reasons.push("transitions");
  const traversals = [...receipts.values()].flatMap((entry) => entry.receipt.charges.edgeTraversals)
    .filter((entry) => entry.edgeId === edgeId).reduce((sum, entry) => sum + entry.units, 0);
  if (traversals + 1 > limits.maxTraversalsPerEdge) reasons.push("traversals-per-edge");
  const visits = tx.select({ value: count() }).from(agentTeamGraphDecisions).where(and(
    eq(agentTeamGraphDecisions.scopeId, scope.id), eq(agentTeamGraphDecisions.targetKind, "stage"),
    eq(agentTeamGraphDecisions.targetNodeId, stage.targetNodeId!),
  )).get()!.value;
  if (visits + 1 > limits.maxVisitsPerNode) reasons.push("visits-per-node");
  const tasks = tx.select({ value: count() }).from(agentTeamTasks).where(eq(agentTeamTasks.requestId, context.request.id)).get()!.value;
  if (tasks + 1 > definition.limits.maxTasks) reasons.push("tasks");
  if (scope.controlTurnCount + state.tokens.filter((entry) => entry.state === "reserved").length + 1 > limits.maxControlTurns)
    reasons.push("control-turns");
  const now = Date.now();
  const common = {
    version: 1 as const, sourceStageDecisionId: stage.id, sourceResultId: result.id, sourceInputId: result.inputId,
    verifierInputId: review.id, originalBusinessRootDecisionId: context.canonical.id,
    sourceBranchRootDecisionId: root.id, sourceBranchEpoch: context.branch.state!.branchCancelEpoch,
    verificationSourceHash: context.verificationSourceHash, decidedAt: now,
  };
  let receipt: FanoutReviewReceipt;
  let nextVisit: string | null = null;
  if (reasons.length > 0) {
    receipt = completeAgentTeamFanoutReviewDisposition({ ...common, kind: "exhausted", verdict: "rejected", edgeId,
      exhaustion: { kind: "budgets", reasons }, charges: { transitions: 0, tasks: 0, controlHolds: 0, edgeTraversals: [], nodeVisits: [] } });
  } else {
    const role = definition.roles.find((entry) => entry.id === stage.targetRoleId);
    if (role === undefined) throw new AgentTeamStateError("conflict", "Rework role disappeared from accepted definition");
    requireAgentTeamRoleAccountBinding(tx, { request: context.request, roleId: role.id });
    const prompt = `Rework rejected report ${result.id} of the current branch visit. Preserve the full original business specification and immutable rejected evidence available through managed_results. Recorded review evidence: ${args.evidence.summary}`;
    const task = tx.insert(agentTeamTasks).values({ id: "team_task_" + nanoid(), requestId: context.request.id,
      parentTaskId: scope.ownerTaskId, roleId: role.id,
      delegationKey: JSON.stringify(["fanout-rework-v1", reviewDecision.id, edgeId, nextReworkOrdinal]),
      prompt, depth: 1, permissionCeiling: role.permissionMode, status: "accepted", generation: 0,
      result: null, createdAt: now, updatedAt: now }).returning().get();
    const input = [{ type: "text" as const, text: prompt, mentions: [] }];
    const target = tx.insert(agentTeamGraphDecisions).values({
      id: "team_graph_decision_" + nanoid(), scopeId: scope.id,
      decisionKey: JSON.stringify(["fanout-rework-v1", reviewDecision.id, edgeId, nextReworkOrdinal]),
      kind: "result-edge", targetKind: "stage", state: "reserved", capacityState: "dormant",
      requestGeneration: scope.requestGeneration, ownerGeneration: scope.ownerGeneration, waitEpoch: scope.waitEpoch,
      cancelEpoch: scope.cancelEpoch, graphHash: scope.graphHash, sourceInputId: review.id,
      sourceResultId: result.id, verifierInputId: review.id, edgeId, sourceHash: context.verificationSourceHash,
      targetNodeId: stage.targetNodeId, targetRoleId: role.id, targetRoleHash: targetRoleHash(context, role.id),
      targetTaskId: task.id, targetTaskGeneration: 0, targetThreadId: createThreadId(),
      targetQueuedMessageId: createQueuedThreadMessageId(), targetInputId: null,
      input, payloadHash: hashAgentTeamGraphPayload(input), branchRootDecisionId: root.id,
      branchProvenance: stage.branchProvenance, readyOrdinal: state.nextReadyOrdinal, createdAt: now, updatedAt: now,
    }).returning().get();
    const verificationSourceHash = fanoutReworkVerificationHash(context.verificationSourceHash, edgeId,
      nextReworkOrdinal, fanoutReworkTargetProjection(tx, target));
    receipt = completeAgentTeamFanoutReviewDisposition({ ...common, verificationSourceHash, kind: "rework-reserved", verdict: "rejected",
      edgeId, targetDecisionId: target.id, nextReworkOrdinal,
      tokenSpec: { tokenKey: JSON.stringify(["prefix-control-v1", reviewDecision.id, "review", target.id]),
        owner: { kind: "prefix", ownerReviewDecisionId: reviewDecision.id }, capacity: 1,
        membershipHash: null, scopeCancelEpoch: scope.cancelEpoch, kind: "review",
        stageDecisionId: target.id, branchRootDecisionId: root.id, branchEpoch: common.sourceBranchEpoch },
      charges: { transitions: 1, tasks: 1, controlHolds: 1,
        edgeTraversals: [{ edgeId, units: 1 }], nodeVisits: [{ nodeId: stage.targetNodeId!, units: 1 }] },
    });
    tx.update(agentTeamGraphDecisions).set({ sourceHash: getAgentTeamFanoutReviewHashes(receipt).payloadHash })
      .where(eq(agentTeamGraphDecisions.id, target.id)).run();
    nextVisit = target.id;
  }
  const hashes = getAgentTeamFanoutReviewHashes(receipt);
  const failure = receipt.kind === "exhausted" ? {
    version: 1 as const, reason: "budget-exhausted" as const, sourceDecisionId: reviewDecision.id,
    sourceInputId: review.id, sourceProofHash: hashes.payloadHash, branchRootDecisionId: root.id,
    scopeCancelEpoch: scope.cancelEpoch, branchEpoch: common.sourceBranchEpoch, decidedAt: now,
  } : null;
  const tokens: AgentTeamFanoutState["tokens"] = receipt.kind === "rework-reserved"
    ? [...state.tokens, { spec: receipt.tokenSpec, state: "reserved" as const, binding: null }].sort((a, b) =>
      a.spec.tokenKey < b.spec.tokenKey ? -1 : a.spec.tokenKey > b.spec.tokenKey ? 1 : 0) : state.tokens;
  const next = parseAgentTeamFanoutScopeState({ ...state, revision: state.revision + 1,
    nextReadyOrdinal: state.nextReadyOrdinal + (nextVisit === null ? 0 : 1), tokens,
    aggregateFailure: state.aggregateFailure ?? failure }, "controller-fanout-v1");
  const committed = tx.update(agentTeamGraphDecisions).set({ reviewFanoutDisposition: receipt,
    branchRootDecisionId: root.id, branchProvenance: stage.branchProvenance, updatedAt: now }).where(and(
      eq(agentTeamGraphDecisions.id, reviewDecision.id), eq(agentTeamGraphDecisions.targetInputId, review.id),
      isNull(agentTeamGraphDecisions.reviewFanoutDisposition), isNull(agentTeamGraphDecisions.reviewReworkDisposition),
      isNull(agentTeamGraphDecisions.reviewAcceptedOutcomeDisposition),
  )).run().changes;
  const changed = tx.update(agentTeamGraphScopes).set({ phase: "blocked", fanoutState: next,
    transitionCount: scope.transitionCount + receipt.charges.transitions, updatedAt: now }).where(and(
      eq(agentTeamGraphScopes.id, scope.id), eq(agentTeamGraphScopes.currentControlInputId, review.id),
      eq(agentTeamGraphScopes.phase, "active"), eq(agentTeamGraphScopes.waitEpoch, reviewDecision.waitEpoch),
      eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch), eq(agentTeamGraphScopes.controlTurnCount, scope.controlTurnCount),
      eq(agentTeamGraphScopes.transitionCount, scope.transitionCount),
      sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(scope.fanoutState)}`,
  )).run().changes;
  const branch = context.branch.state!;
  const advanced = tx.update(agentTeamGraphDecisions).set({ branchState: {
    ...branch, revision: branch.revision + 1,
    ...(nextVisit === null ? { phase: "settled" as const, failure } : { currentVisitDecisionId: nextVisit }),
  }, updatedAt: now }).where(and(eq(agentTeamGraphDecisions.id, root.id),
    sql`${agentTeamGraphDecisions.branchState} = ${JSON.stringify(root.branchState)}`)).run().changes;
  if (committed !== 1 || changed !== 1 || advanced !== 1)
    throw new AgentTeamStateError("conflict", "Rework verdict lost exact source/target/token/scope/branch CAS");
}

function hasExactReworkPendingAnchor(db: DbQueryConnection, original: FanoutReviewOwnership,
  current: Decision, input: NonNullable<ReturnType<typeof getAgentTeamManagedInput>>): boolean {
  const { scope } = original;
  if (scope.phase !== "blocked" || current.waitEpoch + 1 !== scope.waitEpoch || current.capacityState !== "released") return false;
  const fork = getAgentTeamFanoutReviewHashes(original.reviewDecision.reviewFanoutDisposition).receipt;
  const currentReceipt = getAgentTeamFanoutReviewHashes(current.reviewFanoutDisposition);
  const receipt = currentReceipt.receipt;
  if (fork.kind !== "fork-reserved" || receipt.kind !== "rework-reserved") return false;
  const state = parseAgentTeamFanoutScopeState(scope.fanoutState, "controller-fanout-v1");
  const bound = state.tokens.filter((entry) => entry.state === "reserved" && entry.binding?.kind === "decision");
  const token = bound[0];
  if (bound.length !== 1 || token?.state !== "reserved" || token.spec.kind !== "review" || token.binding?.kind !== "decision") return false;
  const ownRework = token.spec.owner.kind === "prefix" && token.spec.owner.ownerReviewDecisionId === current.id &&
    token.spec.sourceReceiptHash === currentReceipt.authorityHash &&
    hashAgentTeamGraphPayload(token.spec) === hashAgentTeamGraphPayload(receipt.tokenSpec);
  if (!ownRework && !fork.tokenSpecs.some((spec) => hashAgentTeamGraphPayload(spec) === hashAgentTeamGraphPayload(token.spec))) return false;
  const selected = getDecision(db, token.binding.controlDecisionId);
  if (selected.scopeId !== scope.id || selected.state !== "reserved" || selected.capacityState !== "dormant" ||
    selected.targetInputId !== null || selected.admissionLease !== null || selected.sourceResultId === null || selected.waitEpoch !== scope.waitEpoch)
    return false;
  const raw = loadControllerRawStageResult(db, selected.sourceResultId, Date.now());
  const metadata = parseAgentTeamFanoutBranchMetadata(raw.stageDecision);
  const root = getDecision(db, metadata.rootDecisionId);
  const rootMetadata = parseAgentTeamFanoutBranchMetadata(root);
  const provenance = metadata.provenance;
  if (provenance.kind !== "fork-member" || provenance.forkReviewDecisionId !== original.reviewDecision.id ||
    provenance.membershipHash !== fork.membershipHash || rootMetadata.state?.phase !== "open" ||
    rootMetadata.state.currentVisitDecisionId !== raw.stageDecision.id || raw.result.verdict !== "unverified" ||
    selected.sourceHash !== reviewSourceHash(raw) || selected.sourceInputId !== raw.input.id ||
    !fork.members.some((member) => member.branchRootDecisionId === root.id && member.ordinal === provenance.ordinal) ||
    (ownRework && (raw.stageDecision.id !== receipt.targetDecisionId || root.id !== receipt.sourceBranchRootDecisionId))) return false;
  requireSelectedFanoutReviewToken(raw, selected, { metadata, root, rootMetadata });
  const result = db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.id, receipt.sourceResultId)).get();
  if (result?.verdict !== "rejected" || result.evidence === null || result.verifierInputId !== input.id) return false;
  const args: ControllerVerificationArgs = { resultId: result.id, verdict: "rejected", evidence: result.evidence,
    verifier: { kind: "managed-input", inputId: input.id } };
  const context = collectFanoutVerificationOwnership(db, args, { scopeId: scope.id, decisionId: current.id });
  if (context === null || context.reviewRun.state !== "succeeded" || context.review.id !== input.id ||
    context.reviewExecution.id !== original.reviewExecution.id || !threadQuiescent(db, scope.controlThreadId, undefined, input.id)) return false;
  requireFanoutReviewVisitAuthority(db, context);
  validateFanoutMemberConsumedReview(db, context, fork, state);
  const committed = requireCommittedFanoutReceiptBase(db, context, args);
  return committed.receipt.kind === "rework-reserved" && committed.receipt.targetDecisionId === context.branch.state?.currentVisitDecisionId;
}
function fanoutOwnReworkAncestors(db: DbQueryConnection, scopeId: string, branchRootDecisionId: string,
  currentVisitDecisionId: string, maxVisits: number): AgentTeamControllerStageSourceContext["ancestry"] {
  const rows = db.select().from(agentTeamGraphDecisions).where(and(
    eq(agentTeamGraphDecisions.scopeId, scopeId), eq(agentTeamGraphDecisions.kind, "review"),
    eq(agentTeamGraphDecisions.branchRootDecisionId, branchRootDecisionId),
    sql`${agentTeamGraphDecisions.reviewFanoutDisposition} IS NOT NULL`,
  )).limit(maxVisits + 1).all();
  if (rows.length > maxVisits) throw new AgentTeamStateError("conflict", "Rework ancestry exceeds accepted control budget");
  const result: AgentTeamControllerStageSourceContext["ancestry"] = [];
  let visit = currentVisitDecisionId;
  for (let count = 0; count <= maxVisits; count++) {
    const owners = rows.filter((row) => row.reviewFanoutDisposition?.kind === "rework-reserved" &&
      row.reviewFanoutDisposition.targetDecisionId === visit);
    if (owners.length === 0) return result;
    if (owners.length !== 1) throw new AgentTeamStateError("conflict", "Rework visit has ambiguous source ancestry");
    const owner = owners[0]!;
    const receipt = getAgentTeamFanoutReviewHashes(owner.reviewFanoutDisposition).receipt;
    if (receipt.kind !== "rework-reserved") throw new AgentTeamStateError("conflict", "Rework ancestry changed receipt purpose");
    result.push({ stageDecisionId: receipt.sourceStageDecisionId, reviewDecisionId: owner.id,
      resultId: receipt.sourceResultId, verificationSourceHash: receipt.verificationSourceHash });
    visit = receipt.sourceStageDecisionId;
  }
  throw new AgentTeamStateError("conflict", "Rework ancestry repeats or exceeds its accepted bound");
}

function requireFanoutLedger(
  db: DbQueryConnection,
  context: NonNullable<ReturnType<typeof fanoutVerificationOwnership>>,
) {
  const state = parseAgentTeamFanoutScopeState(
    context.scope.fanoutState,
    "controller-fanout-v1",
  );
  const limit = context.definition.execution.graph.limits.maxControlTurns;
  const reviews = db
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, context.scope.id),
        eq(agentTeamGraphDecisions.kind, "review"),
        sql`${agentTeamGraphDecisions.reviewFanoutDisposition} IS NOT NULL`,
      ),
    )
    .limit(limit + 1)
    .all();
  if (reviews.length > limit)
    throw new AgentTeamStateError(
      "conflict",
      "Fanout receipts exceed accepted control budget",
    );
  const actualAdmissions = db
    .select({ decision: agentTeamGraphDecisions, run: queuedTaskRuns })
    .from(agentTeamGraphDecisions)
    .innerJoin(
      agentTeamManagedInputs,
      eq(agentTeamManagedInputs.id, agentTeamGraphDecisions.targetInputId),
    )
    .innerJoin(
      agentTeamTaskExecutions,
      eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId),
    )
    .innerJoin(
      queuedTaskRuns,
      eq(
        queuedTaskRuns.queuedMessageId,
        agentTeamManagedInputs.queuedMessageId,
      ),
    )
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, context.scope.id),
        eq(agentTeamGraphDecisions.targetKind, "control"),
        eq(agentTeamTaskExecutions.taskId, context.scope.ownerTaskId),
        eq(agentTeamTaskExecutions.threadId, context.scope.controlThreadId),
        sql`${queuedTaskRuns.originalRequestId} IS NOT NULL`,
      ),
    )
    .limit(limit + 1)
    .all();
  if (
    actualAdmissions.length !== context.scope.controlTurnCount ||
    actualAdmissions.length > limit
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout control count differs from actual request-issued inputs",
    );
  let initialAdmissions = 0;
  for (const admitted of actualAdmissions) {
    if (admitted.decision.kind === "bootstrap") {
      initialAdmissions++;
      continue;
    }
    if (
      admitted.decision.kind !== "review" ||
      admitted.decision.sourceResultId === null
    )
      continue;
    const source = db
      .select({ taskId: agentTeamTaskResults.taskId })
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, admitted.decision.sourceResultId))
      .get();
    const stage =
      source === undefined
        ? undefined
        : db
            .select({ kind: agentTeamGraphDecisions.kind })
            .from(agentTeamGraphDecisions)
            .where(
              and(
                eq(agentTeamGraphDecisions.scopeId, context.scope.id),
                eq(agentTeamGraphDecisions.targetKind, "stage"),
                eq(agentTeamGraphDecisions.targetTaskId, source.taskId),
              ),
            )
            .get();
    if (stage?.kind === "controller-dispatch") initialAdmissions++;
  }
  if (
    initialAdmissions > 2 ||
    state.tokens.filter((token) => token.state === "consumed").length +
      initialAdmissions !==
      context.scope.controlTurnCount
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout consumed tokens differ from actual initial and reserved control admissions",
    );
  const receipts = new Map(
    reviews.map((review) => [
      review.id,
      {
        review,
        ...getAgentTeamFanoutReviewHashes(review.reviewFanoutDisposition),
      },
    ]),
  );
  for (const token of state.tokens) {
    const owner =
      token.spec.owner.kind === "fork"
        ? token.spec.owner.forkReviewDecisionId
        : token.spec.owner.ownerReviewDecisionId;
    const receipt = receipts.get(owner)?.receipt;
    const specs =
      receipt?.kind === "fork-reserved"
        ? receipt.tokenSpecs
        : receipt?.kind === "controller-return" ||
            receipt?.kind === "rework-reserved"
          ? [receipt.tokenSpec]
          : [];
    if (
      !specs.some(
        (spec) =>
          spec.tokenKey === token.spec.tokenKey &&
          hashAgentTeamGraphPayload(spec) ===
            hashAgentTeamGraphPayload(token.spec),
      )
    )
      throw new AgentTeamStateError(
        "conflict",
        "Fanout control hold has no exact immutable owned receipt",
      );
  }
  for (const item of receipts.values()) {
    const specs =
      item.receipt.kind === "fork-reserved"
        ? item.receipt.tokenSpecs
        : item.receipt.kind === "controller-return" ||
            item.receipt.kind === "rework-reserved"
          ? [item.receipt.tokenSpec]
          : [];
    for (const spec of specs)
      if (
        !state.tokens.some(
          (token) =>
            token.spec.tokenKey === spec.tokenKey &&
            hashAgentTeamGraphPayload(token.spec) ===
              hashAgentTeamGraphPayload(spec),
        )
      )
        throw new AgentTeamStateError(
          "conflict",
          "Fanout immutable receipt lost its protected control hold",
        );
  }
  return { state, receipts };
}
function requireCommittedFanoutReceipt(
  db: DbQueryConnection,
  context: NonNullable<ReturnType<typeof fanoutVerificationOwnership>>,
  args: ControllerVerificationArgs,
) {
  requireFanoutReviewVisitAuthority(db, context);
  const receipt = requireCommittedFanoutReceiptBase(db, context, args);
  if (receipt.receipt.kind === "branch-arrived") requireCommittedFanoutMemberArrival(db, context, receipt.receipt);
  return receipt;
}
function requireCommittedFanoutReceiptBase(
  db: DbQueryConnection,
  context: NonNullable<ReturnType<typeof fanoutVerificationOwnership>>,
  args: ControllerVerificationArgs,
) {
  const receipt = getAgentTeamFanoutReviewHashes(
    context.reviewDecision.reviewFanoutDisposition,
  );
  if (
    context.reviewDecision.reviewReworkDisposition !== null ||
    context.reviewDecision.reviewAcceptedOutcomeDisposition !== null ||
    receipt.receipt.sourceStageDecisionId !== context.stage.id ||
    receipt.receipt.sourceResultId !== context.result.id ||
    receipt.receipt.sourceInputId !== context.result.inputId ||
    receipt.receipt.verifierInputId !== context.review.id ||
    receipt.receipt.originalBusinessRootDecisionId !== context.canonical.id ||
    receipt.receipt.sourceBranchRootDecisionId !== context.root.id ||
    receipt.receipt.sourceBranchEpoch !==
      context.branch.state?.branchCancelEpoch ||
    receipt.receipt.verdict !== args.verdict ||
    receipt.receipt.verificationSourceHash !== context.verificationSourceHash ||
    (receipt.receipt.verdict === "accepted" &&
      receipt.receipt.trigger !== args.outcome) ||
    context.result.verifierInputId !== context.review.id ||
    context.result.verifierKind !== "managed-input"
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout committed review differs from exact immutable source and business choice",
    );
  const ledger = requireFanoutLedger(db, context);
  if (
    receipt.receipt.kind === "exhausted" &&
    (ledger.state.aggregateFailure?.sourceDecisionId !==
      context.reviewDecision.id ||
      ledger.state.aggregateFailure.sourceProofHash !== receipt.payloadHash ||
      context.branch.state?.failure?.sourceDecisionId !==
        context.reviewDecision.id ||
      context.branch.state.failure.sourceProofHash !== receipt.payloadHash)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fanout exhausted review lost its complete immutable failure binding",
    );
  if (receipt.receipt.kind === "fork-reserved") {
    const membership = hashAgentTeamGraphPayload({
      domain: "agent-team-fanout-membership",
      version: 1,
      forkReviewDecisionId: context.reviewDecision.id,
      originalBusinessRootDecisionId: context.root.id,
      selectedEdgeSetHash: context.selectedEdgeSetHash,
      inheritedPrefixReworks: receipt.receipt.inheritedPrefixReworks,
      members: receipt.receipt.members,
    });
    if (
      receipt.receipt.membershipHash !== membership ||
      receipt.receipt.selectedEdgeSetHash !== context.selectedEdgeSetHash ||
      receipt.receipt.inheritedPrefixReworks !== fanoutBranchReworkLineage(db, context).committed
    )
      throw new AgentTeamStateError(
        "conflict",
        "Fanout membership hash changed",
      );
    for (const member of receipt.receipt.members) {
      const target = db
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, member.targetDecisionId))
        .get();
      const task = getAgentTeamTask(db, member.taskId);
      if (
        target === undefined ||
        task === null ||
        target.scopeId !== context.scope.id ||
        target.kind !== "result-edge" ||
        target.targetKind !== "stage" ||
        target.decisionKey !==
          JSON.stringify([
            "fanout-member-v1",
            context.reviewDecision.id,
            member.edgeId,
          ]) ||
        target.requestGeneration !== context.scope.requestGeneration ||
        target.ownerGeneration !== context.scope.ownerGeneration ||
        target.cancelEpoch !== context.scope.cancelEpoch ||
        target.graphHash !== context.scope.graphHash ||
        target.sourceResultId !== context.result.id ||
        target.verifierInputId !== context.review.id ||
        target.sourceInputId !== context.review.id ||
        target.sourceHash !== receipt.payloadHash ||
        target.edgeId !== member.edgeId ||
        target.targetNodeId !== member.nodeId ||
        target.targetRoleId !== member.roleId ||
        target.targetRoleHash !== member.roleHash ||
        target.targetTaskId !== member.taskId ||
        target.targetTaskGeneration !== member.taskGeneration ||
        target.targetThreadId !== member.threadId ||
        target.targetQueuedMessageId !== member.queuedMessageId ||
        target.branchRootDecisionId !== member.branchRootDecisionId ||
        target.payloadHash !== member.payloadHash ||
        hashAgentTeamGraphPayload(target.input) !== member.payloadHash ||
        task.parentTaskId !== context.scope.ownerTaskId ||
        task.requestId !== context.request.id ||
        (task.generation !== member.taskGeneration && !exactRawBranchTaskCancellation(db, target, task, member.taskGeneration)) ||
        task.roleId !== member.roleId ||
        hashAgentTeamGraphPayload([
          { type: "text", text: task.prompt, mentions: [] },
        ]) !== member.payloadHash
      )
        throw new AgentTeamStateError(
          "conflict",
          "Fanout member differs from its immutable complete receipt",
        );
      const branch = parseAgentTeamFanoutBranchMetadata(target);
      if (
        branch.provenance.kind !== "fork-member" ||
        branch.provenance.forkReviewDecisionId !== context.reviewDecision.id ||
        branch.provenance.membershipHash !== membership ||
        branch.provenance.ordinal !== member.ordinal ||
        branch.provenance.originalBusinessRootDecisionId !== context.root.id ||
        branch.provenance.inheritedPrefixReworks !== receipt.receipt.inheritedPrefixReworks
      )
        throw new AgentTeamStateError(
          "conflict",
          "Fanout member branch provenance changed",
        );
    }
  }
  return receipt;
}
function recordFanoutVerificationInTransaction(
  tx: DbTransaction,
  context: NonNullable<ReturnType<typeof fanoutVerificationOwnership>>,
  args: ControllerVerificationArgs,
): void {
  const live = requireScopeWork(tx, context.scope.id, Date.now(), true);
  const {
    scope,
    compiled,
    definition,
    review,
    reviewDecision,
    result,
    stage,
    root,
    verificationSourceHash,
  } = context;
  const { state, receipts } = requireFanoutLedger(tx, context);
  if (
    live.scope.phase !== "active" ||
    scope.currentControlInputId !== review.id ||
    scope.waitEpoch !== reviewDecision.waitEpoch ||
    scope.cancelEpoch !== reviewDecision.cancelEpoch ||
    context.reviewRun.state !== "running" ||
    review.yieldRequestedAt !== null ||
    result.verdict !== "unverified" ||
    reviewDecision.reviewFanoutDisposition !== null ||
    reviewDecision.reviewReworkDisposition !== null ||
    reviewDecision.reviewAcceptedOutcomeDisposition !== null ||
    (state.aggregateFailure !== null && (state.aggregateFailure.reason !== "branch-cancelled" ||
      state.aggregateFailure.branchRootDecisionId === context.root.id)) ||
    state.closeWorkIntent !== null ||
    context.branch.state?.phase !== "open" ||
    context.branch.state.failure !== null ||
    context.branch.state.stop !== null
  )
    throw new AgentTeamStateError(
      "stopped",
      "Only current live fanout review may commit one outcome",
    );
  if (
    stage.capacityState !== "released" ||
    !threadQuiescent(tx, stage.targetThreadId, undefined, result.inputId)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Fanout source native transport has not settled",
    );
  requireAgentTeamRoleAccountBinding(tx, {
    request: context.request,
    roleId: stage.targetRoleId,
    threadId: stage.targetThreadId,
  });
  const now = Date.now();
  const emptyCharges = {
    transitions: 0,
    tasks: 0,
    controlHolds: 0,
    edgeTraversals: [],
    nodeVisits: [],
  };
  const common = {
    version: 1 as const,
    sourceStageDecisionId: stage.id,
    sourceResultId: result.id,
    sourceInputId: result.inputId,
    verifierInputId: review.id,
    originalBusinessRootDecisionId: context.canonical.id,
    sourceBranchRootDecisionId: root.id,
    sourceBranchEpoch: context.branch.state.branchCancelEpoch,
    verificationSourceHash,
    decidedAt: now,
    charges: emptyCharges,
  };
  let draft: AgentTeamFanoutReceiptDraft;
  const allocated: {
    decisionId: string;
    task: typeof agentTeamTasks.$inferSelect;
    edge: (typeof compiled.outcomes)[number];
    ordinal: number;
    threadId: string;
    queuedMessageId: string;
    input: { type: "text"; text: string; mentions: never[] }[];
    payloadHash: string;
  }[] = [];
  if (args.verdict === "rejected") {
    const route = compiled.rework.routes.find(
      (route) => route.sourceNodeId === stage.targetNodeId,
    );
    if (route === undefined)
      throw new AgentTeamStateError(
        "conflict",
        "Fanout source has no compiled rework policy",
      );
    if (route.edgeId !== null) {
      recordFanoutReworkInTransaction(tx, context, args);
      return;
    }
    draft = {
      ...common,
      kind: "exhausted",
      verdict: "rejected",
      route: null,
      exhaustion: { kind: "rework_disabled" },
    };
  } else {
    const selected = context.selected;
    const inheritedPrefixReworks = fanoutBranchReworkLineage(tx, context).committed;
    const fork =
      selected.length === 2 &&
      selected.every((edge) => edge.target.kind === "stage");
    if (
      !fork &&
      (selected.length !== 1 || selected[0]?.target.kind !== "controller")
    )
      throw new AgentTeamStateError(
        "conflict",
        "Fanout business outcome differs from complete compiled edge set",
      );
    const taskUnits = fork ? 2 : 0;
    const transitions = fork ? 2 : 1;
    const member = context.branch.provenance.kind === "fork-member";
    const controlHolds = member ? 0 : fork ? 3 : 1;
    const reasons: Extract<
      AgentTeamFanoutReceiptDraft,
      { kind: "exhausted"; verdict: "accepted" }
    >["exhaustion"]["reasons"] = [];
    if (
      scope.transitionCount + transitions >
      definition.execution.graph.limits.maxTransitions
    )
      reasons.push("transitions");
    const traversals = new Map<string, number>();
    for (const item of receipts.values())
      for (const charge of item.receipt.charges.edgeTraversals)
        traversals.set(
          charge.edgeId,
          (traversals.get(charge.edgeId) ?? 0) + charge.units,
        );
    if (
      selected.some(
        (edge) =>
          (traversals.get(edge.edgeId) ?? 0) + 1 >
          definition.execution.graph.limits.maxTraversalsPerEdge,
      )
    )
      reasons.push("traversals-per-edge");
    if (
      fork &&
      selected.some(
        (edge) =>
          tx
            .select({ value: count() })
            .from(agentTeamGraphDecisions)
            .where(
              and(
                eq(agentTeamGraphDecisions.scopeId, scope.id),
                eq(agentTeamGraphDecisions.targetKind, "stage"),
                eq(agentTeamGraphDecisions.targetNodeId, edge.target.nodeId),
              ),
            )
            .get()!.value +
            1 >
          definition.execution.graph.limits.maxVisitsPerNode,
      )
    )
      reasons.push("visits-per-node");
    const taskCount = tx
      .select({ value: count() })
      .from(agentTeamTasks)
      .where(eq(agentTeamTasks.requestId, context.request.id))
      .get()!.value;
    if (taskCount + taskUnits > definition.limits.maxTasks)
      reasons.push("tasks");
    if (
      scope.controlTurnCount +
        state.tokens.filter((token) => token.state === "reserved").length +
        controlHolds >
      definition.execution.graph.limits.maxControlTurns
    )
      reasons.push("control-turns");
    if (reasons.length > 0)
      draft = {
        ...common,
        kind: "exhausted",
        verdict: "accepted",
        trigger: args.outcome!,
        selectedEdgeSetHash: context.selectedEdgeSetHash,
        exhaustion: { kind: "budgets", reasons },
      };
    else if (fork) {
      for (const [ordinal, edge] of selected.entries()) {
        const role = definition.roles.find(
          (role) => role.id === edge.target.roleId,
        );
        if (role === undefined)
          throw new AgentTeamStateError(
            "conflict",
            "Fanout target role is unavailable",
          );
        requireAgentTeamRoleAccountBinding(tx, {
          request: context.request,
          roleId: role.id,
        });
        const prompt = [
          "Canonical business specification excerpt from initial dispatch " +
            root.id +
            ":",
          context.canonicalTask.prompt.slice(0, 8000),
          "Target role: " + role.name,
          role.instructions.rules,
          "Verified incoming report " + result.id + ":",
          args.evidence.summary.slice(0, 8000),
          result.output.slice(0, 16000),
        ].join("\n\n");
        if (prompt.length > 100000)
          throw new AgentTeamStateError(
            "limit",
            "Fanout activation exceeds bounded worker prompt",
          );
        const task = tx
          .insert(agentTeamTasks)
          .values({
            id: "team_task_" + nanoid(),
            requestId: context.request.id,
            parentTaskId: scope.ownerTaskId,
            roleId: role.id,
            delegationKey: JSON.stringify([
              scope.ownerTaskId,
              "fanout-member",
              reviewDecision.id,
              edge.edgeId,
            ]),
            prompt,
            depth: 1,
            permissionCeiling: role.permissionMode,
            status: "accepted",
            generation: 0,
            result: null,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .get();
        const input = [{ type: "text" as const, text: prompt, mentions: [] }];
        allocated.push({
          decisionId: "team_graph_decision_" + nanoid(),
          task,
          edge,
          ordinal,
          threadId: createThreadId(),
          queuedMessageId: createQueuedThreadMessageId(),
          input,
          payloadHash: hashAgentTeamGraphPayload(input),
        });
      }
      const members = allocated.map((member) => ({
        edgeId: member.edge.edgeId,
        ordinal: member.ordinal,
        branchRootDecisionId: member.decisionId,
        targetDecisionId: member.decisionId,
        nodeId: member.edge.target.nodeId,
        roleId: member.edge.target.roleId,
        roleHash: targetRoleHash(context, member.edge.target.roleId),
        taskId: member.task.id,
        taskGeneration: 0 as const,
        threadId: member.threadId,
        queuedMessageId: member.queuedMessageId,
        payloadHash: member.payloadHash,
      }));
      const membershipHash = hashAgentTeamGraphPayload({
        domain: "agent-team-fanout-membership",
        version: 1,
        forkReviewDecisionId: reviewDecision.id,
        originalBusinessRootDecisionId: root.id,
        selectedEdgeSetHash: context.selectedEdgeSetHash,
        inheritedPrefixReworks,
        members,
      });
      const owner = {
        kind: "fork" as const,
        forkReviewDecisionId: reviewDecision.id,
      };
      const tokenSpecs: Extract<
        AgentTeamFanoutReceiptDraft,
        { kind: "fork-reserved" }
      >["tokenSpecs"] = [
        ...members.map((member) => ({
          tokenKey: JSON.stringify([
            "fanout-control-v1",
            reviewDecision.id,
            "review",
            member.targetDecisionId,
          ]),
          owner,
          capacity: 1 as const,
          membershipHash,
          scopeCancelEpoch: scope.cancelEpoch,
          kind: "review" as const,
          stageDecisionId: member.targetDecisionId,
          branchRootDecisionId: member.branchRootDecisionId,
          branchEpoch: 0,
        })),
        {
          tokenKey: JSON.stringify([
            "fanout-control-v1",
            reviewDecision.id,
            "final",
          ]),
          owner,
          capacity: 1 as const,
          membershipHash,
          scopeCancelEpoch: scope.cancelEpoch,
          kind: "final" as const,
          branchRootDecisionId: null,
          branchEpoch: null,
        },
      ].sort((a, b) =>
        a.tokenKey < b.tokenKey ? -1 : a.tokenKey > b.tokenKey ? 1 : 0,
      );
      draft = {
        ...common,
        kind: "fork-reserved",
        verdict: "accepted",
        trigger: args.outcome!,
        selectedEdgeSetHash: context.selectedEdgeSetHash,
        membershipHash,
        inheritedPrefixReworks,
        members,
        tokenSpecs,
        charges: {
          transitions: 2,
          tasks: 2,
          controlHolds: 3,
          edgeTraversals: members.map((member) => ({
            edgeId: member.edgeId,
            units: 1,
          })),
          nodeVisits: members
            .map((member) => ({ nodeId: member.nodeId, units: 1 }))
            .sort((a, b) =>
              a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0,
            ),
        },
      };
    } else if (member) {
      const provenance = context.branch.provenance;
      if (provenance.kind !== "fork-member")
        throw new AgentTeamStateError("conflict", "Member arrival lost its fork provenance");
      draft = {
        ...common, kind: "branch-arrived", verdict: "accepted", trigger: args.outcome!,
        edgeId: selected[0]!.edgeId, forkReviewDecisionId: provenance.forkReviewDecisionId,
        membershipHash: provenance.membershipHash,
        arrival: fanoutMemberArrivalDraft(tx, context, args.outcome!),
        charges: { transitions: 1, tasks: 0, controlHolds: 0,
          edgeTraversals: [{ edgeId: selected[0]!.edgeId, units: 1 }], nodeVisits: [] },
      };
    } else {
      const edge = selected[0]!;
      draft = {
        ...common,
        kind: "controller-return",
        verdict: "accepted",
        trigger: args.outcome!,
        edgeId: edge.edgeId,
        tokenSpec: {
          tokenKey: JSON.stringify([
            "prefix-control-v1",
            reviewDecision.id,
            "final",
          ]),
          owner: { kind: "prefix", ownerReviewDecisionId: reviewDecision.id },
          capacity: 1,
          membershipHash: null,
          scopeCancelEpoch: scope.cancelEpoch,
          kind: "final",
          branchRootDecisionId: null,
          branchEpoch: null,
        },
        charges: {
          transitions: 1,
          tasks: 0,
          controlHolds: 1,
          edgeTraversals: [{ edgeId: edge.edgeId, units: 1 }],
          nodeVisits: [],
        },
      };
    }
  }
  const receipt = completeAgentTeamFanoutReviewDisposition(draft);
  const hashes = getAgentTeamFanoutReviewHashes(receipt);
  if (receipt.kind === "fork-reserved")
    for (const item of allocated) {
      const member = receipt.members[item.ordinal]!;
      tx.insert(agentTeamGraphDecisions)
        .values({
          id: item.decisionId,
          scopeId: scope.id,
          decisionKey: JSON.stringify([
            "fanout-member-v1",
            reviewDecision.id,
            item.edge.edgeId,
          ]),
          kind: "result-edge",
          targetKind: "stage",
          state: "reserved",
          capacityState: "dormant",
          requestGeneration: scope.requestGeneration,
          ownerGeneration: scope.ownerGeneration,
          waitEpoch: scope.waitEpoch,
          cancelEpoch: scope.cancelEpoch,
          graphHash: scope.graphHash,
          sourceInputId: review.id,
          sourceResultId: result.id,
          verifierInputId: review.id,
          edgeId: item.edge.edgeId,
          sourceHash: hashes.payloadHash,
          targetNodeId: item.edge.target.nodeId,
          targetRoleId: item.edge.target.roleId,
          targetRoleHash: member.roleHash,
          targetTaskId: item.task.id,
          targetTaskGeneration: 0,
          targetThreadId: item.threadId,
          targetQueuedMessageId: item.queuedMessageId,
          targetInputId: null,
          input: item.input,
          payloadHash: item.payloadHash,
          branchRootDecisionId: item.decisionId,
          branchProvenance: {
            version: 1,
            kind: "fork-member",
            originalBusinessRootDecisionId: root.id,
            parentBranchRootDecisionId: null,
            capturedBranchCancelEpoch: 0,
            inheritedPrefixReworks: receipt.inheritedPrefixReworks,
            forkReviewDecisionId: reviewDecision.id,
            ordinal: item.ordinal,
            membershipHash: receipt.membershipHash,
          },
          branchState: {
            version: 1,
            revision: 0,
            branchCancelEpoch: 0,
            currentVisitDecisionId: item.decisionId,
            phase: "open",
            arrival: null,
            failure: null,
            stop: null,
          },
          readyOrdinal: state.nextReadyOrdinal + item.ordinal,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
  const specs =
    receipt.kind === "fork-reserved"
      ? receipt.tokenSpecs
      : receipt.kind === "controller-return"
        ? [receipt.tokenSpec]
        : [];
  const tokens: AgentTeamFanoutState["tokens"] = [
    ...state.tokens,
    ...specs.map((spec) => ({
      spec,
      state: "reserved" as const,
      binding: null,
    })),
  ].sort((a, b) =>
    a.spec.tokenKey < b.spec.tokenKey
      ? -1
      : a.spec.tokenKey > b.spec.tokenKey
        ? 1
        : 0,
  );
  const failure =
    receipt.kind === "exhausted"
      ? {
          version: 1 as const,
          reason:
            receipt.exhaustion.kind === "rework_disabled"
              ? ("rework_disabled" as const)
              : ("budget-exhausted" as const),
          sourceDecisionId: reviewDecision.id,
          sourceInputId: review.id,
          sourceProofHash: hashes.payloadHash,
          branchRootDecisionId: root.id,
          scopeCancelEpoch: scope.cancelEpoch,
          branchEpoch: context.branch.state.branchCancelEpoch,
          decidedAt: now,
        }
      : null;
  const nextState: AgentTeamFanoutState = {
    ...state,
    revision: state.revision + 1,
    nextReadyOrdinal: state.nextReadyOrdinal + allocated.length,
    forkReviewDecisionId:
      receipt.kind === "fork-reserved"
        ? reviewDecision.id
        : state.forkReviewDecisionId,
    tokens,
    aggregateFailure: state.aggregateFailure ?? failure,
  };
  parseAgentTeamFanoutScopeState(nextState, "controller-fanout-v1");
  const committed = tx
    .update(agentTeamGraphDecisions)
    .set({
      reviewFanoutDisposition: receipt,
      branchRootDecisionId: root.id,
      branchProvenance: stage.branchProvenance,
      updatedAt: now,
    })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, reviewDecision.id),
        isNull(agentTeamGraphDecisions.reviewFanoutDisposition),
        isNull(agentTeamGraphDecisions.reviewReworkDisposition),
        isNull(agentTeamGraphDecisions.reviewAcceptedOutcomeDisposition),
        eq(agentTeamGraphDecisions.state, "bound"),
        eq(agentTeamGraphDecisions.targetInputId, review.id),
      ),
    )
    .run().changes;
  const advanced = tx
    .update(agentTeamGraphScopes)
    .set({
      fanoutState: nextState,
      transitionCount: scope.transitionCount + receipt.charges.transitions,
      phase: "blocked",
      updatedAt: now,
    })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.waitEpoch, reviewDecision.waitEpoch),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
        eq(agentTeamGraphScopes.controlTurnCount, scope.controlTurnCount),
        eq(agentTeamGraphScopes.transitionCount, scope.transitionCount),
        eq(agentTeamGraphScopes.currentControlInputId, review.id),
        eq(agentTeamGraphScopes.phase, "active"),
        sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(scope.fanoutState)}`,
      ),
    )
    .run().changes;
  const rootChanged = tx
    .update(agentTeamGraphDecisions)
    .set({
      branchState: {
        ...context.branch.state,
        revision: context.branch.state.revision + 1,
        ...(receipt.kind === "branch-arrived" ? {
          phase: "arrived" as const,
          arrival: { fact: receipt.arrival, successfulReviewSettlementProofHash: null },
        } : failure === null ? {} : { failure, phase: "settled" as const }),
      },
      updatedAt: now,
    })
    .where(
      and(
        eq(agentTeamGraphDecisions.id, root.id),
        sql`${agentTeamGraphDecisions.branchState} = ${JSON.stringify(root.branchState)}`,
      ),
    )
    .run().changes;
  if (committed !== 1 || advanced !== 1 || rootChanged !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Fanout verification lost its source/receipt/scope/branch CAS",
    );
}

export function recordAgentTeamControllerVerificationInTransaction(
  tx: DbTransaction,
  args: ControllerVerificationArgs,
): void {
  const region = regionVerificationOwnership(tx, args);
  if (region !== null) { recordRegionVerification(tx, region, Date.now()); return; }
  const fanout = fanoutVerificationOwnership(tx, args);
  if (fanout !== null) {
    recordFanoutVerificationInTransaction(tx, fanout, args);
    return;
  }
  const ownership = controllerVerificationOwnership(tx, args);
  if (ownership === null) return;
  const context = requireControllerReviewDecision(
    tx,
    ownership.reviewDecision,
    Date.now(),
  );
  const { scope, definition, request, compiled, role } = context;
  if (compiled.version === "controller-fanout-v1" || compiled.version === "controller-regions-v1")
    throw new AgentTeamStateError(
      "conflict",
      "Concurrent review reached a legacy single-edge producer",
    );
  const { edge, result, review, run, sourceHash } = ownership;
  if (
    scope.phase !== "active" ||
    scope.currentControlInputId !== review.id ||
    ownership.reviewDecision.waitEpoch !== scope.waitEpoch ||
    ownership.reviewDecision.cancelEpoch !== scope.cancelEpoch ||
    review.yieldRequestedAt !== null ||
    result.verdict !== "unverified" ||
    run.state !== "running" ||
    !["succeeded", "failed"].includes(result.terminalState)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Only the current admitted controller review may choose an outcome",
    );
  if (args.verdict === "rejected") {
    recordRejectedReworkInTransaction(tx, ownership, args);
    return;
  }
  if (compiled.version === "controller-sequential-cycles-v1") {
    recordAcceptedCyclesInTransaction(tx, ownership, args);
    return;
  }
  const traversals = tx
    .select({ count: count() })
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.edgeId, edge.id),
      ),
    )
    .get()!.count;
  if (
    scope.transitionCount >= definition.execution.graph.limits.maxTransitions ||
    traversals >= definition.execution.graph.limits.maxTraversalsPerEdge ||
    scope.controlTurnCount >= definition.execution.graph.limits.maxControlTurns
  )
    throw new AgentTeamStateError(
      "limit",
      "Graph verification exceeds accepted transition or control budgets",
    );
  const now = Date.now();
  const toStage = edge.to.kind === "stage";
  const targetNode =
    edge.to.kind === "stage"
      ? definition.execution.graph.nodes.find(
          (node) => node.id === edge.to.nodeId,
        )
      : null;
  const targetRole =
    targetNode === null || targetNode === undefined
      ? role
      : definition.roles.find(
          (candidate) => candidate.id === targetNode.roleId,
        );
  if (
    targetRole === undefined ||
    (toStage &&
      (compiled.recovery === null ||
        edge.id !== compiled.recovery.edgeId ||
        targetNode?.id !== compiled.recovery.targetNodeId))
  )
    throw new AgentTeamStateError(
      "invalid",
      "Graph verification target is outside the compiled sequential subset",
    );
  let targetTask = context.task;
  let targetThreadId = scope.controlThreadId;
  let input: Decision["input"];
  const decisionKey = JSON.stringify([
    toStage ? "result-edge" : "finalize",
    result.id,
    edge.id,
    scope.cancelEpoch,
  ]);
  if (toStage) {
    const tasks = tx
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
          eq(agentTeamGraphDecisions.targetNodeId, targetNode!.id),
          eq(agentTeamGraphDecisions.targetKind, "stage"),
        ),
      )
      .get()!.count;
    if (
      tasks >= definition.limits.maxTasks ||
      visits >= definition.execution.graph.limits.maxVisitsPerNode
    )
      throw new AgentTeamStateError(
        "limit",
        "Graph recovery exceeds accepted task or visit budgets",
      );
    requireAgentTeamRoleAccountBinding(tx, { request, roleId: targetRole.id });
    const prompt = `Recover from the accepted failed stage report ${result.id} of task ${result.taskId}.\nComplete recorded controller verification evidence:\n${JSON.stringify(args.evidence)}\n[Exact stored raw report; original provider output truncated: ${result.outputTruncated}]\n${result.output}\n[End exact stored raw report]`;
    if (prompt.length > 100_000)
      throw new AgentTeamStateError(
        "limit",
        "Complete recovery source and verification evidence exceed the accepted worker prompt budget",
      );
    targetTask = tx
      .insert(agentTeamTasks)
      .values({
        id: "team_task_" + nanoid(),
        requestId: request.id,
        parentTaskId: scope.ownerTaskId,
        roleId: targetRole.id,
        delegationKey: JSON.stringify([
          scope.ownerTaskId,
          "graph-result:" + scope.id + ":" + decisionKey,
        ]),
        prompt,
        depth: 1,
        permissionCeiling: targetRole.permissionMode,
        status: "accepted",
        generation: 0,
        result: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    targetThreadId = createThreadId();
    input = [{ type: "text", text: prompt, mentions: [] }];
  } else {
    if (edge.to.nodeId !== compiled.controller.nodeId)
      throw new AgentTeamStateError(
        "invalid",
        "Graph return must attach to this controller review",
      );
    input = [
      {
        type: "text",
        text: `Finalize the accepted request after the verified ${result.terminalState} stage report ${result.id}. This is the explicit final report input in the same chief conversation. Summarize the checked outcome and evidence for the original user; do not dispatch or delegate new work.`,
        mentions: [],
      },
    ];
  }
  tx.insert(agentTeamGraphDecisions)
    .values({
      id: "team_graph_decision_" + nanoid(),
      scopeId: scope.id,
      decisionKey,
      kind: toStage ? "result-edge" : "finalize",
      targetKind: toStage ? "stage" : "control",
      state: "reserved",
      capacityState: "dormant",
      requestGeneration: scope.requestGeneration,
      ownerGeneration: scope.ownerGeneration,
      waitEpoch: scope.waitEpoch + 1,
      cancelEpoch: scope.cancelEpoch,
      graphHash: scope.graphHash,
      sourceInputId: review.id,
      sourceResultId: result.id,
      verifierInputId: review.id,
      edgeId: toStage ? edge.id : null,
      sourceHash,
      targetNodeId: toStage ? targetNode!.id : null,
      targetRoleId: targetRole.id,
      targetRoleHash: targetRoleHash(context, targetRole.id),
      targetTaskId: targetTask.id,
      targetTaskGeneration: targetTask.generation,
      targetThreadId,
      targetQueuedMessageId: createQueuedThreadMessageId(),
      targetInputId: null,
      input,
      payloadHash: hashAgentTeamGraphPayload(input),
      createdAt: now,
      updatedAt: now,
    })
    .run();
  if (toStage) {
    const yielded = tx
      .update(agentTeamManagedInputs)
      .set({ awaitedTaskIds: [targetTask.id], yieldRequestedAt: now })
      .where(
        and(
          eq(agentTeamManagedInputs.id, review.id),
          isNull(agentTeamManagedInputs.yieldRequestedAt),
        ),
      )
      .run().changes;
    if (yielded !== 1)
      throw new AgentTeamStateError(
        "conflict",
        "Controller recovery yield changed concurrently",
      );
  }
  const advanced = tx
    .update(agentTeamGraphScopes)
    .set({
      phase: toStage ? "blocked" : "finalizing",
      waitEpoch: scope.waitEpoch + 1,
      transitionCount: scope.transitionCount + 1,
      updatedAt: now,
    })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.currentControlInputId, review.id),
        eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
        eq(agentTeamGraphScopes.phase, "active"),
      ),
    )
    .run().changes;
  if (advanced !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Controller verified outcome lost its current input epoch",
    );
}
export function verifyAgentTeamControllerResultInTransaction(
  tx: DbTransaction,
  args: {
    inputId: string;
    requestId: ClientTurnRequestId;
    turnId: string;
    source: ProviderSessionSource;
    resultId: string;
    verdict: "accepted" | "rejected";
    outcome?: "success" | "failure";
    evidence: ControllerVerificationArgs["evidence"];
    now: number;
  },
) {
  requireNow(args.now);
  const caller = requireAgentTeamManagedInputRunInTransaction(tx, args);
  const purpose = getAgentTeamGraphInputDisposition(tx, caller.input.id);
  if (purpose?.kind !== "controller-review")
    throw new AgentTeamStateError(
      "invalid",
      "Graph verification requires its persisted review input purpose",
    );
  const previousResult = tx
    .select()
    .from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, args.resultId))
    .get();
  if (previousResult?.verdict === "unverified")
    requireScopeWork(tx, purpose.scopeId, args.now, true);
  const result = verifyAgentTeamResultInTransaction(tx, {
    resultId: args.resultId,
    verdict: args.verdict,
    ...(Object.hasOwn(args, "outcome") ? { outcome: args.outcome } : {}),
    evidence: args.evidence,
    verifier: { kind: "managed-input", inputId: caller.input.id },
  });
  if (isRegionScope(tx, purpose.scopeId)) {
    const owned = regionVerificationOwnership(tx, { resultId: result.id, verdict: args.verdict,
      ...(Object.hasOwn(args, "outcome") ? { outcome: args.outcome } : {}), evidence: args.evidence,
      verifier: { kind: "managed-input", inputId: caller.input.id } });
    if (!owned?.receipt) throw new AgentTeamStateError("conflict", "Region review has no committed receipt");
    return { result, decisionIds: owned.receipt.successorIds, wakeThreadIds: [] as string[],
      reworkDisposition: null, acceptedOutcomeDisposition: null, regionDisposition: owned.receipt };
  }
  if (
    requireAgentTeamControllerScopeContext(tx, purpose.scopeId).compiled
      .version === "controller-fanout-v1"
  ) {
    const ownership = fanoutVerificationOwnership(tx, {
      resultId: result.id,
      verdict: args.verdict,
      ...(Object.hasOwn(args, "outcome") ? { outcome: args.outcome } : {}),
      evidence: args.evidence,
      verifier: { kind: "managed-input", inputId: caller.input.id },
    });
    if (ownership === null)
      throw new AgentTeamStateError(
        "conflict",
        "Fanout verified report lost its exact source owner",
      );
    const committed = requireCommittedFanoutReceipt(tx, ownership, {
      resultId: result.id,
      verdict: args.verdict,
      ...(Object.hasOwn(args, "outcome") ? { outcome: args.outcome } : {}),
      evidence: args.evidence,
      verifier: { kind: "managed-input", inputId: caller.input.id },
    });
    return {
      result,
      decisionIds:
        committed.receipt.kind === "fork-reserved"
          ? committed.receipt.members.map((member) => member.targetDecisionId)
          : committed.receipt.kind === "rework-reserved" ? [committed.receipt.targetDecisionId] : [],
      wakeThreadIds: [] as string[],
      reworkDisposition: null,
      acceptedOutcomeDisposition: null,
      fanoutDisposition: committed.receipt,
    };
  }
  if (result.verdict === "rejected") {
    const ownership = controllerVerificationOwnership(tx, {
      resultId: result.id,
      verdict: "rejected",
      evidence: args.evidence,
      verifier: { kind: "managed-input", inputId: caller.input.id },
    });
    if (ownership === null)
      throw new AgentTeamStateError(
        "conflict",
        "Rejected review has no controller owner",
      );
    const outcome = requireReworkReceipt(tx, ownership);
    return {
      result,
      decisionIds:
        outcome.effect?.state === "reserved" ? [outcome.effect.id] : [],
      wakeThreadIds: [] as string[],
      reworkDisposition: outcome.receipt,
      acceptedOutcomeDisposition: null,
    };
  }
  const context = requireAgentTeamControllerScopeContext(tx, purpose.scopeId);
  if (context.compiled.version === "controller-sequential-cycles-v1") {
    const ownership = controllerVerificationOwnership(tx, {
      resultId: result.id,
      verdict: "accepted",
      outcome: args.outcome,
      evidence: args.evidence,
      verifier: { kind: "managed-input", inputId: caller.input.id },
    });
    if (ownership === null)
      throw new AgentTeamStateError(
        "conflict",
        "Accepted cycles review has no owner",
      );
    const outcome = requireAcceptedReceipt(tx, ownership);
    return {
      result,
      decisionIds:
        outcome.effect?.state === "reserved" ? [outcome.effect.id] : [],
      wakeThreadIds: [] as string[],
      reworkDisposition: null,
      acceptedOutcomeDisposition: outcome.receipt,
    };
  }
  const decisions = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.sourceResultId, result.id),
        eq(agentTeamGraphDecisions.verifierInputId, caller.input.id),
        inArray(agentTeamGraphDecisions.kind, ["result-edge", "finalize"]),
      ),
    )
    .all();
  if (decisions.length !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Graph verification requires one atomic compiled outcome receipt",
    );
  const wakeThreadIds: string[] = [];
  return {
    result,
    decisionIds: decisions
      .filter((decision) => decision.state === "reserved")
      .map((decision) => decision.id),
    wakeThreadIds,
    reworkDisposition: null,
    acceptedOutcomeDisposition: null,
  };
}

function requireFanoutReworkDecision(
  db: DbQueryConnection,
  decision: Decision,
  now: number,
  coldIssued: FanoutColdIssuedProof | null,
  settledRawResultId: string | null = null,
) {
  const context = requireScopeWork(db, decision.scopeId, now);
  const { scope, request, compiled, definition } = context;
  if (
    compiled.version !== "controller-fanout-v1" ||
    decision.kind !== "result-edge" ||
    decision.targetKind !== "stage" ||
    decision.sourceResultId === null ||
    decision.verifierInputId === null ||
    !["reserved", "bound"].includes(decision.state)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Only reserved fork members can materialize in this activation unit",
    );
  const result = db
    .select()
    .from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, decision.sourceResultId))
    .get();
  const review = getAgentTeamManagedInput(db, decision.verifierInputId);
  const producer =
    review === null
      ? undefined
      : db
          .select()
          .from(agentTeamGraphDecisions)
          .where(
            and(
              eq(agentTeamGraphDecisions.scopeId, scope.id),
              eq(agentTeamGraphDecisions.targetInputId, review.id),
              eq(agentTeamGraphDecisions.kind, "review"),
            ),
          )
          .get();
  if (
    result === undefined ||
    result.evidence === null ||
    review === null ||
    producer === undefined ||
    producer.reviewFanoutDisposition === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fork member has no exact completed producing review",
    );
  const stored = getAgentTeamFanoutReviewHashes(
    producer.reviewFanoutDisposition,
  );
  const verification: ControllerVerificationArgs = {
    resultId: result.id,
    verdict: stored.receipt.verdict,
    ...(stored.receipt.verdict === "accepted"
      ? { outcome: stored.receipt.trigger }
      : {}),
    evidence: result.evidence,
    verifier: { kind: "managed-input", inputId: review.id },
  };
  const ownership = requireFanoutProducingReviewOwnership(
    db,
    producer,
    verification,
  );
  if (ownership === null || ownership.reviewDecision.id !== producer.id)
    throw new AgentTeamStateError(
      "conflict",
      "Fork member producing review ownership changed",
    );
  const committed = requireCommittedFanoutReceipt(db, ownership, verification);
  if (committed.receipt.kind !== "rework-reserved" || committed.receipt.targetDecisionId !== decision.id ||
    decision.sourceHash !== committed.payloadHash ||
    ownership.branch.state?.currentVisitDecisionId !== decision.id)
    throw new AgentTeamStateError("conflict", "Rework target differs from its current immutable reservation");
  if (
    ownership.reviewRun.state !== "succeeded" ||
    producer.capacityState !== "released"
  )
    throw new AgentTeamStateError(
      "stopped",
      "Fork member waits for exact successful producing chief settlement",
    );
  const raw = loadControllerRawStageResult(db, result.id, now);
  if (
    raw.stageDecision.capacityState !== "released" ||
    !threadQuiescent(db, raw.execution.threadId, undefined, raw.input.id)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Fork member source stage has not retained exact native settlement",
    );
  const task = getAgentTeamTask(db, decision.targetTaskId);
  const role = definition.roles.find(
    (candidate) => candidate.id === decision.targetRoleId,
  );
  if (
    task === null ||
    role === undefined ||
    task.permissionCeiling !== role.permissionMode ||
    decision.targetRoleHash !== targetRoleHash(context, role.id) ||
    ["completed", "failed", "cancelled"].includes(task.status) ||
    decision.targetQueuedMessageId === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fork member target no longer matches its frozen role task",
    );
  if (decision.capacityState === "released") {
    if (settledRawResultId === null) requireFanoutReleasedYield(db, decision);
    else {
      const terminal = loadControllerRawStageResult(db, settledRawResultId, now);
      if (terminal.stageDecision.id !== decision.id || terminal.input.yieldRequestedAt !== null ||
        !threadQuiescent(db, terminal.execution.threadId, undefined, terminal.input.id))
        throw new AgentTeamStateError("stopped", "Rework raw review requires its exact terminal leaf and settled transport release");
    }
  }
  const stage = ownership.stage;
  const execution = ownership.reviewExecution;
  const accountBinding = requireAgentTeamRoleAccountBinding(db, {
    request,
    roleId: role.id,
  });
  if (accountBinding === null)
    throw new AgentTeamStateError(
      "stopped",
      "Graph outcome target accepted account is unavailable",
    );
  const target = getThread(db, decision.targetThreadId);
  if (decision.targetKind === "stage" && target !== null) {
    if (
      target.projectId !== request.projectId ||
      target.environmentId !== scope.originEnvironmentId ||
      target.parentThreadId !== scope.controlThreadId ||
      target.lifecycleOwnerThreadId !== scope.controlThreadId ||
      target.providerId !== role.providerId ||
      target.deletedAt !== null ||
      target.archivedAt !== null ||
      target.executionKind !== "provider" ||
      target.sourceThreadId !== null ||
      target.originKind !== null ||
      (!["pending", "idle", "active"].includes(target.status) &&
        !(target.status === "starting" && coldIssued?.decisionId === decision.id &&
          coldIssued.inputId === decision.targetInputId && coldIssued.threadId === target.id &&
          coldIssued.executionId === getAgentTeamManagedInput(db, coldIssued.inputId)?.executionId)) ||
      (decision.state === "bound"
        ? target.modelOverride !== role.model ||
          target.reasoningLevelOverride !== role.reasoningLevel
        : (target.modelOverride !== null &&
            target.modelOverride !== role.model) ||
          (target.reasoningLevelOverride !== null &&
            target.reasoningLevelOverride !== role.reasoningLevel)) ||
      (decision.state === "reserved" &&
        (target.status !== "pending" ||
          target.providerSessionId !== null ||
          getAgentTeamExecutionByThread(db, target.id) !== null ||
          !pendingStartupMatches(
            target.startupContext,
            scope.originEnvironmentId,
            decision.payloadHash,
          )))
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph recovery target differs from its frozen thread lineage",
      );
  }
  if (
    target !== null &&
    (decision.state === "bound" ||
      getThreadProviderAccountBinding(db, target.id) !== null)
  )
    requireAgentTeamRoleAccountBinding(db, {
      request,
      roleId: role.id,
      threadId: target.id,
    });
  const launch = db
    .select()
    .from(agentTeamChatLaunches)
    .where(eq(agentTeamChatLaunches.requestId, request.id))
    .get();
  const instructions = stageInstructions(compiled, {
    definition,
    requestPermissionCeiling: compiled.requestPermissionCeiling,
    stageNodeId: decision.targetNodeId!,
    descendantRoleIds: [],
  });
  return {
    ...context,
    decision,
    result,
    stageDecision: stage,
    review,
    execution,
    task,
    role,
    accountBinding,
    previousControlInputId: review.id,
    queuedMessageId: decision.targetQueuedMessageId,
    environmentId: scope.originEnvironmentId,
    hostId: scope.originHostId,
    serviceTier: launch?.entryServiceTier ?? "default",
    clientLanguage: launch?.clientLanguage ?? null,
    instructions,
  };
}
function requireFanoutMemberDecision(
  db: DbQueryConnection,
  decision: Decision,
  now: number,
  coldIssued: FanoutColdIssuedProof | null,
) {
  const context = requireScopeWork(db, decision.scopeId, now);
  const { scope, request, compiled, definition } = context;
  if ((decision.state === "reserved" || decision.capacityState === "dormant") &&
    hasUnsettledCurrentBranchReviewStop(db, scope))
    throw new AgentTeamStateError("stopped", "Successor activation waits for exact current branch review Stop settlement");
  if (
    compiled.version !== "controller-fanout-v1" ||
    decision.kind !== "result-edge" ||
    decision.targetKind !== "stage" ||
    decision.sourceResultId === null ||
    decision.verifierInputId === null ||
    !["reserved", "bound"].includes(decision.state)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Only reserved fork members can materialize in this activation unit",
    );
  const result = db
    .select()
    .from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, decision.sourceResultId))
    .get();
  const review = getAgentTeamManagedInput(db, decision.verifierInputId);
  const producer =
    review === null
      ? undefined
      : db
          .select()
          .from(agentTeamGraphDecisions)
          .where(
            and(
              eq(agentTeamGraphDecisions.scopeId, scope.id),
              eq(agentTeamGraphDecisions.targetInputId, review.id),
              eq(agentTeamGraphDecisions.kind, "review"),
            ),
          )
          .get();
  if (
    result === undefined ||
    result.evidence === null ||
    review === null ||
    producer === undefined ||
    producer.reviewFanoutDisposition === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fork member has no exact completed producing review",
    );
  const stored = getAgentTeamFanoutReviewHashes(
    producer.reviewFanoutDisposition,
  );
  if (stored.receipt.kind === "rework-reserved") return requireFanoutReworkDecision(db, decision, now, coldIssued);
  const verification: ControllerVerificationArgs = {
    resultId: result.id,
    verdict: stored.receipt.verdict,
    ...(stored.receipt.verdict === "accepted"
      ? { outcome: stored.receipt.trigger }
      : {}),
    evidence: result.evidence,
    verifier: { kind: "managed-input", inputId: review.id },
  };
  const ownership = requireFanoutProducingReviewOwnership(
    db,
    producer,
    verification,
  );
  if (ownership === null || ownership.reviewDecision.id !== producer.id)
    throw new AgentTeamStateError(
      "conflict",
      "Fork member producing review ownership changed",
    );
  const committed = requireCommittedFanoutReceipt(db, ownership, verification);
  if (
    committed.receipt.kind !== "fork-reserved" ||
    !committed.receipt.members.some(
      (member) => member.targetDecisionId === decision.id,
    )
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fork member is outside its complete immutable membership",
    );
  if (
    ownership.reviewRun.state !== "succeeded" ||
    producer.capacityState !== "released"
  )
    throw new AgentTeamStateError(
      "stopped",
      "Fork member waits for exact successful producing chief settlement",
    );
  const raw = requireControllerRawStageResult(db, result.id, now);
  if (
    raw.stageDecision.capacityState !== "released" ||
    !threadQuiescent(db, raw.execution.threadId, undefined, raw.input.id)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Fork member source stage has not retained exact native settlement",
    );
  const task = getAgentTeamTask(db, decision.targetTaskId);
  const role = definition.roles.find(
    (candidate) => candidate.id === decision.targetRoleId,
  );
  if (
    task === null ||
    role === undefined ||
    task.permissionCeiling !== role.permissionMode ||
    decision.targetRoleHash !== targetRoleHash(context, role.id) ||
    ["completed", "failed", "cancelled"].includes(task.status) ||
    decision.targetQueuedMessageId === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Fork member target no longer matches its frozen role task",
    );
  if (decision.capacityState === "released")
    requireFanoutReleasedYield(db, decision);
  const stage = ownership.stage;
  const execution = ownership.reviewExecution;
  const accountBinding = requireAgentTeamRoleAccountBinding(db, {
    request,
    roleId: role.id,
  });
  if (accountBinding === null)
    throw new AgentTeamStateError(
      "stopped",
      "Graph outcome target accepted account is unavailable",
    );
  const target = getThread(db, decision.targetThreadId);
  if (decision.targetKind === "stage" && target !== null) {
    if (
      target.projectId !== request.projectId ||
      target.environmentId !== scope.originEnvironmentId ||
      target.parentThreadId !== scope.controlThreadId ||
      target.lifecycleOwnerThreadId !== scope.controlThreadId ||
      target.providerId !== role.providerId ||
      target.deletedAt !== null ||
      target.archivedAt !== null ||
      target.executionKind !== "provider" ||
      target.sourceThreadId !== null ||
      target.originKind !== null ||
      (!["pending", "idle", "active"].includes(target.status) &&
        !(target.status === "starting" && coldIssued?.decisionId === decision.id &&
          coldIssued.inputId === decision.targetInputId && coldIssued.threadId === target.id &&
          coldIssued.executionId === getAgentTeamManagedInput(db, coldIssued.inputId)?.executionId)) ||
      (decision.state === "bound"
        ? target.modelOverride !== role.model ||
          target.reasoningLevelOverride !== role.reasoningLevel
        : (target.modelOverride !== null &&
            target.modelOverride !== role.model) ||
          (target.reasoningLevelOverride !== null &&
            target.reasoningLevelOverride !== role.reasoningLevel)) ||
      (decision.state === "reserved" &&
        (target.status !== "pending" ||
          target.providerSessionId !== null ||
          getAgentTeamExecutionByThread(db, target.id) !== null ||
          !pendingStartupMatches(
            target.startupContext,
            scope.originEnvironmentId,
            decision.payloadHash,
          )))
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph recovery target differs from its frozen thread lineage",
      );
  }
  if (
    target !== null &&
    (decision.state === "bound" ||
      getThreadProviderAccountBinding(db, target.id) !== null)
  )
    requireAgentTeamRoleAccountBinding(db, {
      request,
      roleId: role.id,
      threadId: target.id,
    });
  const launch = db
    .select()
    .from(agentTeamChatLaunches)
    .where(eq(agentTeamChatLaunches.requestId, request.id))
    .get();
  const instructions = stageInstructions(compiled, {
    definition,
    requestPermissionCeiling: compiled.requestPermissionCeiling,
    stageNodeId: decision.targetNodeId!,
    descendantRoleIds: [],
  });
  return {
    ...context,
    decision,
    result,
    stageDecision: stage,
    review,
    execution,
    task,
    role,
    accountBinding,
    previousControlInputId: review.id,
    queuedMessageId: decision.targetQueuedMessageId,
    environmentId: scope.originEnvironmentId,
    hostId: scope.originHostId,
    serviceTier: launch?.entryServiceTier ?? "default",
    clientLanguage: launch?.clientLanguage ?? null,
    instructions,
  };
}
function requireControllerOutcomeDecision(
  db: DbQueryConnection,
  decision: Decision,
  now: number,
  coldIssued: FanoutColdIssuedProof | null = null,
) {
  const context = requireScopeWork(
    db,
    decision.scopeId,
    now,
    decision.kind === "finalize",
  );
  const { scope, request, compiled, definition } = context;
  if (compiled.version === "controller-fanout-v1")
    return decision.kind === "finalize" ? requireFanoutFinalDecision(db, decision, now)
      : requireFanoutMemberDecision(db, decision, now, coldIssued);
  const result =
    decision.sourceResultId === null
      ? undefined
      : db
          .select()
          .from(agentTeamTaskResults)
          .where(eq(agentTeamTaskResults.id, decision.sourceResultId))
          .get();
  const review =
    decision.verifierInputId === null
      ? null
      : getAgentTeamManagedInput(db, decision.verifierInputId);
  const execution = getAgentTeamExecutionByThread(db, scope.controlThreadId);
  const stage =
    result === undefined
      ? undefined
      : db
          .select()
          .from(agentTeamGraphDecisions)
          .where(
            and(
              eq(agentTeamGraphDecisions.scopeId, scope.id),
              eq(agentTeamGraphDecisions.targetTaskId, result.taskId),
              eq(agentTeamGraphDecisions.targetKind, "stage"),
            ),
          )
          .get();
  const sourceTask =
    result === undefined ? null : getAgentTeamTask(db, result.taskId);
  const reviewDecision =
    review === null
      ? undefined
      : db
          .select()
          .from(agentTeamGraphDecisions)
          .where(
            and(
              eq(agentTeamGraphDecisions.scopeId, scope.id),
              eq(agentTeamGraphDecisions.targetInputId, review.id),
              eq(agentTeamGraphDecisions.kind, "review"),
            ),
          )
          .get();
  const run =
    review === null
      ? undefined
      : db
          .select()
          .from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, review.queuedMessageId))
          .get();
  if (
    result === undefined ||
    review === null ||
    execution === null ||
    stage === undefined ||
    sourceTask === null ||
    reviewDecision === undefined ||
    run === undefined ||
    !["accepted", "rejected"].includes(result.verdict) ||
    result.evidence === null ||
    result.verifierKind !== "managed-input" ||
    result.verifierInputId !== review.id ||
    result.taskGeneration !== sourceTask.generation ||
    result.requestGeneration !== scope.requestGeneration ||
    sourceTask.parentTaskId !== scope.ownerTaskId ||
    review.executionId !== execution.id ||
    execution.taskId !== scope.ownerTaskId ||
    execution.taskGeneration !== scope.ownerGeneration ||
    execution.requestGeneration !== scope.requestGeneration ||
    execution.stopRequestedAt !== null ||
    reviewDecision.sourceResultId !== result.id ||
    reviewDecision.sourceInputId !== result.inputId ||
    reviewDecision.targetTaskId !== scope.ownerTaskId ||
    reviewDecision.targetThreadId !== scope.controlThreadId ||
    reviewDecision.targetQueuedMessageId !== review.queuedMessageId ||
    review.kind !== "child-results" ||
    review.resultIds.length !== 1 ||
    review.resultIds[0] !== result.id ||
    review.cancellationIds.length !== 0 ||
    run.threadId !== scope.controlThreadId ||
    run.requestId === null ||
    run.turnId === null ||
    run.providerId === null ||
    decision.sourceInputId !== review.id ||
    !["reserved", "bound"].includes(decision.state) ||
    decision.requestGeneration !== scope.requestGeneration ||
    decision.ownerGeneration !== scope.ownerGeneration ||
    decision.cancelEpoch !== scope.cancelEpoch ||
    decision.graphHash !== scope.graphHash ||
    decision.waitEpoch !== scope.waitEpoch ||
    decision.waitEpoch !== reviewDecision.waitEpoch + 1 ||
    decision.payloadHash !== hashAgentTeamGraphPayload(decision.input) ||
    decision.targetQueuedMessageId === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph outcome decision differs from its accepted exact review producer",
    );
  const raw = requireControllerRawStageResult(
    db,
    result.id,
    now,
    decision.kind === "finalize",
  );
  if (
    !threadQuiescent(db, raw.execution.threadId, undefined, raw.input.id) ||
    raw.stageDecision.capacityState !== "released"
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph outcome source stage has not retained exact native settlement",
    );
  const edge =
    result.verdict === "rejected"
      ? reworkRoute(context, stage)
      : context.compiled.version === "controller-sequential-cycles-v1"
        ? cyclesOutcomeEdge(
            context,
            stage,
            parseAcceptedReceipt(reviewDecision)!.trigger,
          )
        : controllerOutcomeEdge(context, result, stage);
  if (
    context.compiled.version === "controller-sequential-cycles-v1" &&
    result.verdict === "accepted"
  ) {
    const receipt = parseAcceptedReceipt(reviewDecision);
    const ownership = controllerVerificationOwnership(db, {
      resultId: result.id,
      verdict: "accepted",
      outcome: receipt?.trigger,
      evidence: result.evidence,
      verifier: { kind: "managed-input", inputId: review.id },
    });
    if (
      ownership === null ||
      requireAcceptedReceipt(db, ownership).effect?.id !== decision.id
    )
      throw new AgentTeamStateError(
        "conflict",
        "Accepted materialization has no immutable matching business target",
      );
  }
  if (result.verdict === "rejected") {
    const ownership = controllerVerificationOwnership(db, {
      resultId: result.id,
      verdict: "rejected",
      evidence: result.evidence,
      verifier: { kind: "managed-input", inputId: review.id },
    });
    if (
      ownership === null ||
      requireReworkReceipt(db, ownership).effect?.id !== decision.id
    )
      throw new AgentTeamStateError(
        "conflict",
        "Rejected outcome does not match its immutable exact rework reservation",
      );
  }
  if (
    result.verdict === "accepted" &&
    compiled.version !== "controller-sequential-cycles-v1" &&
    decision.sourceHash !==
      controllerVerificationSourceHash(
        context,
        result,
        review,
        run,
        edge.id,
        result.evidence,
      )
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph outcome verification provenance changed",
    );
  if (run.state !== "succeeded")
    throw new AgentTeamStateError(
      "stopped",
      "Graph outcome waits for successful native review settlement",
    );
  const task = getAgentTeamTask(db, decision.targetTaskId);
  const role = definition.roles.find(
    (candidate) => candidate.id === decision.targetRoleId,
  );
  if (
    task === null ||
    role === undefined ||
    task.requestId !== request.id ||
    task.generation !== decision.targetTaskGeneration ||
    task.roleId !== role.id ||
    task.permissionCeiling !== role.permissionMode ||
    decision.targetRoleHash !== targetRoleHash(context, role.id) ||
    ["completed", "failed", "cancelled"].includes(task.status)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph outcome target no longer matches its frozen role task",
    );
  if (decision.kind === "result-edge") {
    if (
      edge.to.kind !== "stage" ||
      (result.verdict === "accepted"
        ? compiled.version === "controller-sequential-cycles-v1"
          ? edge.to.kind !== "stage" ||
            decision.targetNodeId !== edge.to.nodeId ||
            definition.execution.graph.nodes.find(
              (node) => node.id === edge.to.nodeId,
            )?.roleId !== decision.targetRoleId
          : compiled.recovery === null ||
            edge.id !== compiled.recovery.edgeId ||
            decision.targetNodeId !== compiled.recovery.targetNodeId ||
            decision.targetRoleId !== compiled.recovery.targetRoleId
        : decision.targetNodeId !== stage.targetNodeId ||
          decision.targetRoleId !== stage.targetRoleId) ||
      decision.edgeId !== edge.id ||
      decision.targetKind !== "stage" ||
      task.parentTaskId !== scope.ownerTaskId ||
      task.depth !== 1 ||
      review.yieldRequestedAt === null ||
      review.awaitedTaskIds.length !== 1 ||
      review.awaitedTaskIds[0] !== task.id ||
      scope.currentControlInputId !== review.id ||
      scope.phase !== "blocked"
    )
      throw new AgentTeamStateError(
        "conflict",
        "Recovery stage has no exact compiled failure and chief wait",
      );
  } else if (decision.kind === "finalize") {
    if (
      result.verdict !== "accepted" ||
      edge.to.kind !== "controller" ||
      edge.to.nodeId !== compiled.controller.nodeId ||
      decision.targetKind !== "control" ||
      decision.targetTaskId !== scope.ownerTaskId ||
      decision.targetThreadId !== scope.controlThreadId ||
      decision.targetNodeId !== null ||
      decision.edgeId !== null ||
      decision.targetRoleId !== compiled.controller.roleId ||
      scope.phase !== "finalizing" ||
      (decision.state === "reserved"
        ? scope.currentControlInputId !== review.id
        : scope.currentControlInputId !== decision.targetInputId)
    )
      throw new AgentTeamStateError(
        "conflict",
        "Finalization requires its exact controller return and current input",
      );
    requireControllerFinalQuiescence(db, scope, decision);
  } else
    throw new AgentTeamStateError(
      "invalid",
      "Unsupported graph outcome decision producer",
    );
  if (
    !threadQuiescent(
      db,
      scope.controlThreadId,
      decision.kind === "finalize" && decision.state === "bound"
        ? decision.targetQueuedMessageId
        : undefined,
    )
  )
    throw new AgentTeamStateError(
      "stopped",
      "Graph outcome still waits for the source chief native transport",
    );
  const accountBinding = requireAgentTeamRoleAccountBinding(db, {
    request,
    roleId: role.id,
    ...(decision.targetKind === "control"
      ? { threadId: scope.controlThreadId }
      : {}),
  });
  if (accountBinding === null)
    throw new AgentTeamStateError(
      "stopped",
      "Graph outcome target accepted account is unavailable",
    );
  const target = getThread(db, decision.targetThreadId);
  if (decision.targetKind === "stage" && target !== null) {
    if (
      target.projectId !== request.projectId ||
      target.environmentId !== scope.originEnvironmentId ||
      target.parentThreadId !== scope.controlThreadId ||
      target.lifecycleOwnerThreadId !== scope.controlThreadId ||
      target.providerId !== role.providerId ||
      target.deletedAt !== null ||
      target.archivedAt !== null ||
      target.executionKind !== "provider" ||
      target.sourceThreadId !== null ||
      target.originKind !== null ||
      !["pending", "idle", "active"].includes(target.status) ||
      (decision.state === "bound"
        ? target.modelOverride !== role.model ||
          target.reasoningLevelOverride !== role.reasoningLevel
        : (target.modelOverride !== null &&
            target.modelOverride !== role.model) ||
          (target.reasoningLevelOverride !== null &&
            target.reasoningLevelOverride !== role.reasoningLevel)) ||
      (decision.state === "reserved" &&
        (target.status !== "pending" ||
          target.providerSessionId !== null ||
          getAgentTeamExecutionByThread(db, target.id) !== null ||
          !pendingStartupMatches(
            target.startupContext,
            scope.originEnvironmentId,
            decision.payloadHash,
          )))
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph recovery target differs from its frozen thread lineage",
      );
  }
  if (
    target !== null &&
    (decision.state === "bound" ||
      getThreadProviderAccountBinding(db, target.id) !== null)
  )
    requireAgentTeamRoleAccountBinding(db, {
      request,
      roleId: role.id,
      threadId: target.id,
    });
  const launch = db
    .select()
    .from(agentTeamChatLaunches)
    .where(eq(agentTeamChatLaunches.requestId, request.id))
    .get();
  const instructions =
    decision.targetKind === "control"
      ? controlInstructions(context)
      : stageInstructions(compiled, {
          definition,
          requestPermissionCeiling: compiled.requestPermissionCeiling,
          stageNodeId: decision.targetNodeId!,
          descendantRoleIds: [],
        });
  return {
    ...context,
    decision,
    result,
    stageDecision: stage,
    review,
    execution,
    task,
    role,
    accountBinding,
    previousControlInputId: review.id,
    queuedMessageId: decision.targetQueuedMessageId,
    environmentId: scope.originEnvironmentId,
    hostId: scope.originHostId,
    serviceTier: launch?.entryServiceTier ?? "default",
    clientLanguage: launch?.clientLanguage ?? null,
    instructions,
  };
}
function requireControllerFinalQuiescence(
  db: DbQueryConnection,
  scope: Scope,
  decision: Pick<Decision, "id" | "targetQueuedMessageId">,
): void {
  const unfinished = db
    .select({ id: agentTeamTasks.id })
    .from(agentTeamTasks)
    .where(
      and(
        eq(agentTeamTasks.requestId, scope.requestId),
        sql`${agentTeamTasks.id} <> ${scope.ownerTaskId}`,
        notInArray(agentTeamTasks.status, ["completed", "failed", "cancelled"]),
      ),
    )
    .get();
  const unverified = db
    .select({ id: agentTeamTaskResults.id })
    .from(agentTeamTaskResults)
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskResults.taskId),
    )
    .where(
      and(
        eq(agentTeamTasks.requestId, scope.requestId),
        sql`${agentTeamTasks.id} <> ${scope.ownerTaskId}`,
        eq(agentTeamTaskResults.verdict, "unverified"),
      ),
    )
    .get();
  const pending = db
    .select({ id: agentTeamGraphDecisions.id })
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        sql`${agentTeamGraphDecisions.id} <> ${decision.id}`,
        sql`(${agentTeamGraphDecisions.state} IN ('pending','reserved','cancel_pending') OR ${agentTeamGraphDecisions.capacityState} = 'held')`,
      ),
    )
    .get();
  const uncertain = db
    .select({ id: threadRunDispatches.requestId })
    .from(threadRunDispatches)
    .innerJoin(
      agentTeamTaskExecutions,
      eq(agentTeamTaskExecutions.threadId, threadRunDispatches.threadId),
    )
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId),
    )
    .where(
      and(
        eq(agentTeamTasks.requestId, scope.requestId),
        eq(threadRunDispatches.state, "uncertain"),
      ),
    )
    .get();
  const active = db
    .select({ id: queuedTaskRuns.queuedMessageId })
    .from(queuedTaskRuns)
    .innerJoin(
      agentTeamTaskExecutions,
      eq(agentTeamTaskExecutions.threadId, queuedTaskRuns.threadId),
    )
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId),
    )
    .where(
      and(
        eq(agentTeamTasks.requestId, scope.requestId),
        sql`${queuedTaskRuns.queuedMessageId} <> ${decision.targetQueuedMessageId}`,
        notInArray(queuedTaskRuns.state, ["succeeded", "failed", "cancelled"]),
      ),
    )
    .get();
  if (
    unfinished !== undefined ||
    unverified !== undefined ||
    pending !== undefined ||
    uncertain !== undefined ||
    active !== undefined
  )
    throw new AgentTeamStateError(
      "stopped",
      "Finalization requires verified members and no unfinished graph or native work",
    );
}
function reconcileControllerReviewOrFinalize(
  tx: DbTransaction,
  inputId: string,
  disposition: NonNullable<
    ReturnType<typeof getAgentTeamGraphInputDisposition>
  >,
  now: number,
) {
  const input = getAgentTeamManagedInput(tx, inputId)!;
  const context = requireAgentTeamControllerScopeContext(
    tx,
    disposition.scopeId,
  );
  const { scope } = context;
  if (context.compiled.version === "controller-regions-v1") return reconcileRegionControl(tx, inputId, disposition, now);
  const decision = getDecision(tx, disposition.decisionId);
  if (decision.admissionLease?.stop != null)
    return { handled: true, decisionIds: [], wakeThreadIds: [] };
  if (
    disposition.kind === "controller-finalize" &&
    getAgentTeamResultByInput(tx, input.id) !== null
  )
    return { handled: false, decisionIds: [], wakeThreadIds: [] };
  if (
    scope.phase === "closed" ||
    scope.phase === "cancel_pending" ||
    scope.requestGeneration !== context.request.generation ||
    scope.ownerGeneration !== context.task.generation ||
    scope.currentControlInputId !== input.id ||
    decision.cancelEpoch !== scope.cancelEpoch ||
    decision.targetInputId !== input.id ||
    decision.targetQueuedMessageId !== input.queuedMessageId ||
    decision.targetTaskId !== scope.ownerTaskId ||
    decision.targetThreadId !== scope.controlThreadId ||
    decision.targetTaskGeneration !== scope.ownerGeneration ||
    decision.requestGeneration !== scope.requestGeneration ||
    input.taskGeneration !== scope.ownerGeneration ||
    input.requestGeneration !== scope.requestGeneration
  )
    return { handled: true, decisionIds: [], wakeThreadIds: [] };
  const run = tx
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
    .get();
  const execution = tx
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, input.executionId))
    .get();
  const control = getThread(tx, scope.controlThreadId);
  if (
    run === undefined ||
    execution === undefined ||
    control === null ||
    run.threadId !== scope.controlThreadId ||
    run.requestId === null ||
    run.turnId === null ||
    run.providerId === null ||
    execution.taskId !== scope.ownerTaskId ||
    execution.threadId !== scope.controlThreadId ||
    execution.taskGeneration !== scope.ownerGeneration ||
    execution.requestGeneration !== scope.requestGeneration ||
    control.providerId !== run.providerId ||
    control.providerSessionId !== run.providerSessionId ||
    !["succeeded", "failed", "cancelled"].includes(run.state) ||
    !threadQuiescent(tx, scope.controlThreadId, undefined, input.id) ||
    execution.stopRequestedAt !== null ||
    run.state === "cancelled"
  )
    return { handled: true, decisionIds: [], wakeThreadIds: [] };
  const release = () =>
    tx
      .update(agentTeamGraphDecisions)
      .set({ capacityState: "released", updatedAt: now })
      .where(
        and(
          eq(agentTeamGraphDecisions.id, decision.id),
          eq(agentTeamGraphDecisions.targetInputId, input.id),
          eq(agentTeamGraphDecisions.cancelEpoch, scope.cancelEpoch),
          eq(agentTeamGraphDecisions.capacityState, "held"),
        ),
      )
      .run();
  const block = () => {
    const changed = tx
      .update(agentTeamGraphScopes)
      .set({ phase: "blocked", updatedAt: now })
      .where(
        and(
          eq(agentTeamGraphScopes.id, scope.id),
          eq(agentTeamGraphScopes.currentControlInputId, input.id),
          eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch),
          eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
          eq(agentTeamGraphScopes.requestGeneration, scope.requestGeneration),
          eq(agentTeamGraphScopes.ownerGeneration, scope.ownerGeneration),
        ),
      )
      .run().changes;
    if (changed !== 1)
      throw new AgentTeamStateError(
        "conflict",
        "Controller settlement lost exact current input epoch",
      );
  };
  if (disposition.kind === "controller-finalize") {
    if (scope.waitEpoch !== decision.waitEpoch || scope.phase !== "finalizing")
      return { handled: true, decisionIds: [], wakeThreadIds: [] };
    if (run.state !== "succeeded") {
      release();
      block();
      return { handled: true, decisionIds: [], wakeThreadIds: [] };
    }
    requireControllerOutcomeDecision(tx, decision, now);
    release();
    return { handled: false, decisionIds: [], wakeThreadIds: [] };
  }
  if (context.compiled.version === "controller-fanout-v1") {
    if (scope.phase === "finalizing") {
      const finals = tx.select().from(agentTeamGraphDecisions).where(and(
        eq(agentTeamGraphDecisions.scopeId, scope.id), eq(agentTeamGraphDecisions.kind, "finalize"),
        eq(agentTeamGraphDecisions.cancelEpoch, scope.cancelEpoch),
      )).limit(2).all();
      if (finals.length !== 1) throw new AgentTeamStateError("conflict", "Final recovery lost its exact selected final input");
      requireFanoutFinalDecision(tx, finals[0]!, now);
      return { handled: true, decisionIds: finals[0]!.state === "reserved" ? [finals[0]!.id] : [], wakeThreadIds: [] };
    }

    if (decision.reviewFanoutDisposition === null) {
      release();
      block();
      return { handled: true, decisionIds: [], wakeThreadIds: [] };
    }
    const stored = getAgentTeamFanoutReviewHashes(
      decision.reviewFanoutDisposition,
    );
    const result = tx
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, stored.receipt.sourceResultId))
      .get();
    if (result === undefined || result.evidence === null)
      throw new AgentTeamStateError(
        "conflict",
        "Fanout settlement has no exact verified source evidence",
      );
    const verification: ControllerVerificationArgs = {
      resultId: result.id,
      verdict: stored.receipt.verdict,
      ...(stored.receipt.verdict === "accepted"
        ? { outcome: stored.receipt.trigger }
        : {}),
      evidence: result.evidence,
      verifier: { kind: "managed-input", inputId: input.id },
    };
    const ownership = fanoutVerificationOwnership(tx, verification);
    if (ownership === null || ownership.reviewDecision.id !== decision.id)
      throw new AgentTeamStateError(
        "conflict",
        "Fanout settlement lost its exact producing review",
      );
    const committed = requireCommittedFanoutReceipt(
      tx,
      ownership,
      verification,
    );
    if (committed.receipt.kind === "rework-reserved") {
      release(); block();
      const next = run.state === "succeeded" ? activatePendingControllerReviewInTransaction(tx, { scopeId: scope.id, now }) : { decision: null };
      return { handled: true,
        decisionIds: run.state === "succeeded" ? [next.decision?.id ?? committed.receipt.targetDecisionId] : [], wakeThreadIds: [] };
    }
    if (run.state === "succeeded" && committed.receipt.kind === "branch-arrived")
      settleFanoutMemberArrivalInTransaction(tx, ownership, committed.receipt, now);
    release();
    block();
    const refreshedOwnership = run.state === "succeeded"
      ? collectFanoutVerificationOwnership(tx, verification, { scopeId: scope.id, decisionId: decision.id })
      : ownership;
    const fork = run.state === "succeeded" && refreshedOwnership !== null
      ? forkReceiptForSettledFanoutAnchor(tx, refreshedOwnership, committed.receipt)
      : null;
    const pending =
      fork !== null
        ? activatePendingControllerReviewInTransaction(tx, {
            scopeId: scope.id,
            now,
          })
        : { decision: null };
    if (run.state === "succeeded" && pending.decision === null && refreshedOwnership !== null &&
      (committed.receipt.kind === "branch-arrived" || committed.receipt.kind === "controller-return")) {
      const final = reserveFanoutFinalInTransaction(tx, refreshedOwnership, committed.receipt, now);
      if (final !== null) return { handled: true, decisionIds: [final.id], wakeThreadIds: [] };
    }
    const members = fork === null || pending.decision !== null
      ? [] : fork.members.map((member) => getDecision(tx, member.targetDecisionId));
    const wakeThreadIds = members.filter((member) => {
      if (member.state !== "bound" || member.capacityState !== "dormant" || member.targetQueuedMessageId === null)
        return false;
      const queue = getQueuedThreadMessage(tx, member.targetQueuedMessageId);
      if (queue === null || queue.threadId !== member.targetThreadId) return false;
      const queued = tx.select().from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, queue.id)).get();
      return queued?.state === "queued" && queued.originalRequestId === null;
    }).map((member) => member.targetThreadId);
    return {
      handled: true,
      decisionIds: pending.decision !== null ? [pending.decision.id]
        : members.filter((member) => member.state === "reserved").map((member) => member.id),
      wakeThreadIds,
    };
  }
  const persistedAccepted = parseAcceptedReceipt(decision);
  if (persistedAccepted !== null) {
    const current = getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
      tx,
      scope.id,
    );
    if (current === null)
      return { handled: true, decisionIds: [], wakeThreadIds: [] };
    if (
      scope.waitEpoch !== decision.waitEpoch + 1 ||
      scope.phase !==
        (current.kind === "controller-return" ? "finalizing" : "blocked")
    )
      throw new AgentTeamStateError(
        "conflict",
        "Accepted review settlement lost its exact immutable current disposition",
      );
    if (current.kind === "budget-exhausted") {
      release();
      return { handled: true, decisionIds: [], wakeThreadIds: [] };
    }
  }
  const persistedRework = parseReworkReceipt(decision);
  if (persistedRework !== null) {
    const current = getAgentTeamControllerCurrentReworkDisposition(
      tx,
      scope.id,
    );
    if (current === null)
      return { handled: true, decisionIds: [], wakeThreadIds: [] };
    if (scope.waitEpoch !== decision.waitEpoch + 1 || scope.phase !== "blocked")
      throw new AgentTeamStateError(
        "conflict",
        "Rework review settlement lost its exact immutable current disposition",
      );
    if (current.kind === "budget-exhausted") {
      release();
      return { handled: true, decisionIds: [], wakeThreadIds: [] };
    }
  }
  const effects = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(
      and(
        eq(agentTeamGraphDecisions.scopeId, scope.id),
        eq(agentTeamGraphDecisions.verifierInputId, input.id),
        inArray(agentTeamGraphDecisions.kind, ["result-edge", "finalize"]),
      ),
    )
    .all();
  if (effects.length > 1)
    throw new AgentTeamStateError(
      "conflict",
      "Controller review must settle one immutable business effect",
    );
  const effect = effects[0];
  if (effect === undefined) {
    if (
      scope.waitEpoch !== decision.waitEpoch ||
      !["active", "blocked"].includes(scope.phase)
    )
      return { handled: true, decisionIds: [], wakeThreadIds: [] };
    release();
    block();
    return { handled: true, decisionIds: [], wakeThreadIds: [] };
  }
  if (
    effect.waitEpoch !== scope.waitEpoch ||
    effect.waitEpoch !== decision.waitEpoch + 1 ||
    effect.cancelEpoch !== scope.cancelEpoch ||
    effect.sourceInputId !== input.id ||
    effect.sourceResultId === null ||
    effect.sourceResultId !== decision.sourceResultId ||
    scope.phase !== (effect.kind === "finalize" ? "finalizing" : "blocked")
  )
    return { handled: true, decisionIds: [], wakeThreadIds: [] };
  const result = tx
    .select()
    .from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, effect.sourceResultId))
    .get();
  if (
    result === undefined ||
    result.evidence === null ||
    (persistedRework === null
      ? result.verdict !== "accepted"
      : result.verdict !== "rejected")
  )
    throw new AgentTeamStateError(
      "conflict",
      "Controller settlement has no accepted exact raw member",
    );
  assertAgentTeamControllerVerificationAuthority(tx, {
    resultId: result.id,
    ...(persistedAccepted === null
      ? {}
      : { outcome: persistedAccepted.trigger }),
    verdict: result.verdict === "rejected" ? "rejected" : "accepted",
    evidence: result.evidence,
    verifier: { kind: "managed-input", inputId: input.id },
  });
  release();
  if (run.state !== "succeeded") {
    block();
    return { handled: true, decisionIds: [], wakeThreadIds: [] };
  }
  return {
    handled: true,
    decisionIds: effect.state === "reserved" ? [effect.id] : [],
    wakeThreadIds: [],
  };
}
export function closeAgentTeamControllerFinalResultInTransaction(
  tx: DbTransaction,
  inputId: string,
  now: number,
): void {
  const disposition = getAgentTeamGraphInputDisposition(tx, inputId);
  if (disposition?.kind !== "controller-finalize") return;
  const scope = requireAgentTeamControllerScopeContext(
    tx,
    disposition.scopeId,
  ).scope;
  const result = getAgentTeamResultByInput(tx, inputId);
  if (
    result === null ||
    result.taskId !== scope.ownerTaskId ||
    result.terminalState !== "succeeded" ||
    result.outputEventSequence === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "Only the exact successful finalization input can close the graph",
    );
  if (scope.phase === "closed") return;
  if (scope.compilerVersion === "controller-regions-v1") requireRegionDecision(tx, getDecision(tx, disposition.decisionId), now);
  else requireControllerOutcomeDecision(
    tx,
    getDecision(tx, disposition.decisionId),
    now,
  );
  const closed = tx
    .update(agentTeamGraphScopes)
    .set({ phase: "closed", closedAt: now, updatedAt: now })
    .where(
      and(
        eq(agentTeamGraphScopes.id, scope.id),
        eq(agentTeamGraphScopes.phase, "finalizing"),
        eq(agentTeamGraphScopes.currentControlInputId, inputId),
        eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
        eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch),
      ),
    )
    .run().changes;
  if (closed !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "Final graph scope closure lost exact current input ownership",
    );
}

type BranchReviewStopReceipt = NonNullable<NonNullable<Decision["admissionLease"]>["stop"]>;

export function findAgentTeamControllerBranchReviewStopOperation(
  db: DbQueryConnection, args: { stopOperationId: string },
): { kind: "not-found" } | { kind: "known-invalid"; stopOperationId: string; reason: "ambiguous" | "malformed" }
  | { kind: "known"; reviewDecisionId: string; threadId: string; receipt: BranchReviewStopReceipt } {
  const rows = db.select().from(agentTeamGraphDecisions).where(
    sql`json_extract(${agentTeamGraphDecisions.admissionLease}, '$.stop.stopOperationId') = ${args.stopOperationId}`,
  ).limit(2).all();
  const anchors = db.select({ id: agentTeamGraphDecisions.id }).from(agentTeamGraphDecisions).where(
    sql`json_extract(${agentTeamGraphDecisions.branchState}, '$.stop.reviewStopOperationId') = ${args.stopOperationId}`,
  ).limit(2).all();
  if (rows.length === 0 && anchors.length === 0) return { kind: "not-found" };
  if (rows.length > 1 || anchors.length > 1)
    return { kind: "known-invalid", stopOperationId: args.stopOperationId, reason: "ambiguous" };
  const row = rows[0];
  if (row === undefined) return { kind: "known-invalid", stopOperationId: args.stopOperationId, reason: "malformed" };
  try {
    const lease = parseAgentTeamFanoutAdmissionLease(row.admissionLease);
    const receipt = lease.stop;
    if (receipt === null || receipt.reviewDecisionId !== row.id || receipt.scopeId !== row.scopeId ||
      receipt.inputId !== row.targetInputId || receipt.queuedMessageId !== row.targetQueuedMessageId ||
      receipt.branchRootDecisionId !== row.branchRootDecisionId ||
      anchors.length !== 1 || anchors[0]!.id !== receipt.branchRootDecisionId)
      return { kind: "known-invalid", stopOperationId: args.stopOperationId, reason: "malformed" };
    return { kind: "known", reviewDecisionId: row.id, threadId: row.targetThreadId, receipt };
  } catch (error) {
    if (!(error instanceof AgentTeamStateError)) throw error;
    return { kind: "known-invalid", stopOperationId: args.stopOperationId, reason: "malformed" };
  }
}

export function findAgentTeamControllerBranchReviewNativeFailure(
  db: DbQueryConnection,
  args: { stopOperationId: string },
): { kind: "unavailable" } | {
  kind: "native-failed";
  inputId: string;
  reviewDecisionId: string;
  scopeId: string;
  source: { originalRequestId: string; requestId: string; turnId: string; providerId: string; providerSessionId: string | null };
  proofHash: string;
  disposition: "held" | "released";
  obligations: { stopAcknowledgement: "owed" | "recorded"; capacity: "held" | "released" };
} {
  const operation = findAgentTeamControllerBranchReviewStopOperation(db, args);
  if (operation.kind !== "known" || operation.receipt.turnId === null) return { kind: "unavailable" };
  const decision = getDecision(db, operation.reviewDecisionId);
  const receipt = operation.receipt;
  if (receipt.turnId === null) return { kind: "unavailable" };
  const liveScope = db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, receipt.scopeId)).get();
  const liveRequest = liveScope === undefined ? undefined : db.select().from(agentTeamRequests)
    .where(eq(agentTeamRequests.id, liveScope.requestId)).get();
  const liveTask = liveScope === undefined ? undefined : db.select().from(agentTeamTasks)
    .where(eq(agentTeamTasks.id, liveScope.ownerTaskId)).get();
  if (liveScope === undefined || liveRequest === undefined || liveTask === undefined ||
    liveScope.phase === "closed" || liveScope.phase === "cancel_pending" || liveScope.closedAt !== null ||
    liveScope.requestGeneration !== liveRequest.generation || liveScope.ownerGeneration !== liveTask.generation ||
    liveScope.cancelEpoch !== decision.cancelEpoch || liveScope.waitEpoch !== receipt.chiefEpoch ||
    liveScope.requestGeneration !== decision.requestGeneration || liveScope.ownerGeneration !== decision.ownerGeneration ||
    ["completed", "failed", "cancelled"].includes(liveRequest.status) ||
    ["completed", "failed", "cancelled"].includes(liveTask.status))
    return { kind: "unavailable" };
  let authority: ReturnType<typeof branchReviewStopAuthority>;
  try {
    authority = branchReviewStopAuthority(db, decision, receipt);
  } catch (error) {
    if (error instanceof AgentTeamStateError) return { kind: "unavailable" };
    throw error;
  }
  const { scope } = authority.context;
  const run = db.select().from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, receipt.queuedMessageId)).get();
  const marker = readThreadRunState(db, operation.threadId).stop;
  const core = readThreadRunState(db, operation.threadId);
  const thread = getThread(db, operation.threadId);
  const nativeSource = run === undefined || run.providerId === null ? null : {
    providerId: run.providerId,
    providerSessionId: run.providerSessionId,
  };
  const completions = run?.turnId === null || run === undefined || nativeSource === null ? [] : db.select({ id: events.id, data: events.data })
    .from(events).where(and(eq(events.threadId, operation.threadId), eq(events.turnId, run.turnId),
      eq(events.type, "turn/completed"), isNull(events.itemId), eq(events.providerId, nativeSource.providerId),
      nativeSource.providerSessionId === null ? isNull(events.providerSessionId) : eq(events.providerSessionId, nativeSource.providerSessionId)))
    .limit(2).all();
  let nativeStatus: string | null = null;
  if (completions.length === 1) {
    try {
      const payload: unknown = JSON.parse(completions[0]!.data);
      const parsed = z.object({ status: threadEventTurnStatusSchema }).safeParse(payload);
      if (parsed.success) nativeStatus = parsed.data.status;
    } catch { nativeStatus = null; }
  }
  const nativeStarted = run?.turnId === null || run === undefined ? null : db.select({ id: events.id })
    .from(events).where(and(eq(events.threadId, operation.threadId), eq(events.turnId, run.turnId),
      eq(events.type, "turn/started"), isNull(events.parentToolCallId),
      eq(events.providerId, receipt.providerId), receipt.providerSessionId === null
        ? isNull(events.providerSessionId) : eq(events.providerSessionId, receipt.providerSessionId))).limit(2).all();
  const nativeAckProofHash = hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-branch-review-stop-ack", version: 1, operationId: receipt.stopOperationId,
    source: { providerId: receipt.providerId, providerSessionId: receipt.providerSessionId },
    aimedAt: receipt.aimedAt, outcome: "runtime-ack",
  });
  const runtimeAckRecorded = receipt.settlement?.commandExecutionId === receipt.stopOperationId &&
    receipt.settlement.sourceProofHash === nativeAckProofHash;
  const heldFailure = thread?.status === "stopping" && core.heldCompletion?.status === "failed" &&
    core.heldCompletion.turnId === receipt.turnId;
  const quiescentFailure = thread !== null && ["idle", "error"].includes(thread.status) && core.heldCompletion === null &&
    runtimeAckRecorded && core.stop?.ackedAt === receipt.settlement?.settledAt;
  if (scope.phase === "closed" || scope.phase === "cancel_pending" || scope.closedAt !== null ||
    scope.requestGeneration !== authority.context.request.generation ||
    scope.ownerGeneration !== authority.context.task.generation ||
    scope.currentControlInputId !== receipt.inputId || scope.waitEpoch !== receipt.chiefEpoch || authority.execution.stopRequestedAt !== null ||
    (decision.capacityState !== "held" && decision.capacityState !== "released") || run === undefined || run.state !== "failed" ||
    run.turnId !== receipt.turnId || run.originalRequestId !== receipt.originalRequestId ||
    run.requestId !== receipt.currentRequestId || run.providerId !== receipt.providerId ||
    run.providerSessionId !== receipt.providerSessionId || run.threadId !== operation.threadId ||
    thread?.providerId !== receipt.providerId || thread.providerSessionId !== receipt.providerSessionId ||
    thread === null || !heldFailure && !quiescentFailure || completions.length !== 1 || nativeStatus !== "failed" ||
    nativeStarted?.length !== 1 ||
    getActiveStoredTurnId(db, operation.threadId) !== null ||
    authority.hash !== receipt.coreStopMarker.purposeOwnerHash ||
    authority.branch.state === null || authority.branch.state.stop === null ||
    authority.branch.state.stop.reviewStopOperationId !== receipt.stopOperationId ||
    authority.branch.state.stop.sourceProofHash !== authority.hash ||
    (decision.capacityState === "released" && (authority.branch.state.stop.state !== "settled" ||
      authority.branch.state.phase !== "settled" || receipt.settlement === null)) ||
    authority.branch.state.stop.retiredBranchEpoch !== receipt.retiredBranchEpoch ||
    authority.branch.state.stop.newBranchEpoch !== receipt.newBranchEpoch ||
    authority.branch.state.branchCancelEpoch !== receipt.newBranchEpoch ||
    hashAgentTeamGraphPayload(authority.branch.state.stop.targetVisitDecisionIds) !==
      hashAgentTeamGraphPayload([authority.branch.state.currentVisitDecisionId]) ||
    marker?.owner?.purpose !== "graph-branch-review" || marker.owner.operationId !== receipt.stopOperationId ||
    marker.owner.branchOwnerHash !== receipt.coreStopMarker.purposeOwnerHash ||
    marker.requestedAt !== receipt.requestedAt || marker.reason !== receipt.coreStopMarker.reason ||
    thread === null || thread.archivedAt !== null || thread.deletedAt !== null ||
    db.select({ id: queuedThreadMessages.id }).from(queuedThreadMessages)
      .where(and(eq(queuedThreadMessages.threadId, operation.threadId),
        sql`${queuedThreadMessages.id} <> ${receipt.queuedMessageId}`)).get() !== undefined ||
    db.select({ id: threadTurnRequests.requestId }).from(threadTurnRequests)
      .where(eq(threadTurnRequests.threadId, operation.threadId)).get() !== undefined ||
    db.select({ id: threadRunDispatches.requestId }).from(threadRunDispatches)
      .where(and(eq(threadRunDispatches.threadId, operation.threadId),
        eq(threadRunDispatches.state, "uncertain"))).get() !== undefined ||
    db.select({ id: queuedTaskRuns.queuedMessageId }).from(queuedTaskRuns)
      .where(and(eq(queuedTaskRuns.threadId, operation.threadId),
        sql`${queuedTaskRuns.queuedMessageId} <> ${receipt.queuedMessageId}`,
        notInArray(queuedTaskRuns.state, ["succeeded", "failed", "cancelled"]))).get() !== undefined)
    return { kind: "unavailable" };
  const source = {
    originalRequestId: run.originalRequestId,
    requestId: run.requestId,
    turnId: receipt.turnId,
    providerId: run.providerId,
    providerSessionId: run.providerSessionId,
  };
  return {
    kind: "native-failed",
    inputId: receipt.inputId,
    reviewDecisionId: decision.id,
    scopeId: scope.id,
    source,
    proofHash: hashAgentTeamGraphPayload({
      domain: "agent-team-fanout-branch-review-native-failure",
      version: 1,
      source,
      run: { queuedMessageId: receipt.queuedMessageId, state: run.state, failureReason: run.failureReason },
      stopReceipt: { ...receipt, state: "requested", settlement: null },
      ownerHash: authority.hash,
      nativeFailureObligations: {
        stopMarkerPreserved: true,
        noOtherQueuedOrUncertainWork: true,
      },
    }),
    disposition: decision.capacityState,
    obligations: {
      stopAcknowledgement: runtimeAckRecorded ? "recorded" : "owed",
      capacity: decision.capacityState,
    },
  };
}

export function getAgentTeamControllerBranchReviewNativeFailureSettlementTarget(
  db: DbQueryConnection,
  args: { stopOperationId: string },
) {
  const failure = findAgentTeamControllerBranchReviewNativeFailure(db, args);
  if (failure.kind !== "native-failed") return { kind: "unavailable" as const };
  const operation = findAgentTeamControllerBranchReviewStopOperation(db, args);
  if (operation.kind !== "known") return { kind: "unavailable" as const };
  const target = branchReviewStopTarget(operation.threadId, operation.receipt, operation.receipt.stopOperationId);
  if (failure.disposition === "released")
    return { kind: "already-released" as const, proofHash: failure.proofHash };
  if (failure.obligations.stopAcknowledgement === "recorded")
    return { kind: "already-settled" as const, proofHash: failure.proofHash, target };
  return { kind: "settlement-only" as const, proofHash: failure.proofHash, target };
}

export function recordAgentTeamControllerBranchReviewNativeFailureIntentInTransaction(
  tx: DbTransaction,
  args: { stopOperationId: string; expectedFailureProofHash: string; now: number },
): { kind: "stale" | "unavailable" } | {
  kind: "recorded" | "duplicate";
  scopeId: string;
  proofHash: string;
  cause: NonNullable<AgentTeamFanoutState["aggregateFailure"]>;
} {
  requireNow(args.now);
  const failure = findAgentTeamControllerBranchReviewNativeFailure(tx, args);
  if (failure.kind !== "native-failed" || failure.disposition !== "held" ||
    failure.proofHash !== args.expectedFailureProofHash) return { kind: "stale" };
  const operation = findAgentTeamControllerBranchReviewStopOperation(tx, args);
  if (operation.kind !== "known") return { kind: "unavailable" };
  const context = requireAgentTeamControllerScopeContext(tx, operation.receipt.scopeId);
  const { scope, request, task } = context;
  if (scope.phase === "closed" || scope.phase === "cancel_pending" || scope.closedAt !== null ||
    scope.requestGeneration !== request.generation || scope.ownerGeneration !== task.generation ||
    scope.currentControlInputId !== operation.receipt.inputId) return { kind: "stale" };
  const state = parseAgentTeamFanoutScopeState(scope.fanoutState, "controller-fanout-v1");
  if (state.closeWorkIntent !== null) return { kind: "stale" };
  const existing = state.aggregateFailure;
  const cause = {
    version: 1 as const,
    reason: "chief-native-failed" as const,
    sourceDecisionId: failure.reviewDecisionId,
    sourceInputId: failure.inputId,
    sourceProofHash: failure.proofHash,
    branchRootDecisionId: operation.receipt.branchRootDecisionId,
    scopeCancelEpoch: scope.cancelEpoch,
    branchEpoch: operation.receipt.newBranchEpoch,
    decidedAt: existing?.reason === "chief-native-failed" ? existing.decidedAt : args.now,
  };
  if (existing?.reason === "chief-native-failed") {
    return hashAgentTeamGraphPayload(existing) === hashAgentTeamGraphPayload(cause)
      ? { kind: "duplicate", scopeId: scope.id, proofHash: failure.proofHash, cause: existing }
      : { kind: "stale" };
  }
  if (existing !== null && existing.reason !== "branch-cancelled") return { kind: "stale" };
  const next = parseAgentTeamFanoutScopeState({
    ...state,
    revision: state.revision + 1,
    aggregateFailure: cause,
  }, "controller-fanout-v1");
  const changed = tx.update(agentTeamGraphScopes).set({ fanoutState: next, updatedAt: args.now }).where(and(
    eq(agentTeamGraphScopes.id, scope.id),
    eq(agentTeamGraphScopes.phase, scope.phase),
    eq(agentTeamGraphScopes.requestGeneration, scope.requestGeneration),
    eq(agentTeamGraphScopes.ownerGeneration, scope.ownerGeneration),
    eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
    eq(agentTeamGraphScopes.currentControlInputId, operation.receipt.inputId),
    sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(scope.fanoutState)}`,
  )).run().changes;
  if (changed !== 1) return { kind: "stale" };
  return { kind: "recorded", scopeId: scope.id, proofHash: failure.proofHash, cause };
}

export function recordAgentTeamControllerBranchReviewNativeFailureStopAckInTransaction(
  tx: DbTransaction,
  args: {
    stopOperationId: string;
    expectedFailureProofHash: string;
    commandExecutionId: string;
    commandSource: ProviderSessionSource;
    aimedAt: BranchReviewStopReceipt["aimedAt"];
    outcome: "runtime-ack";
    providerCheckpointId: string | null;
    now: number;
  },
) {
  requireNow(args.now);
  const failure = findAgentTeamControllerBranchReviewNativeFailure(tx, args);
  if (failure.kind !== "native-failed" || failure.disposition !== "held" ||
    failure.proofHash !== args.expectedFailureProofHash) return { kind: "stale" as const };
  const operation = findAgentTeamControllerBranchReviewStopOperation(tx, args);
  if (operation.kind !== "known") return { kind: "stale" as const };
  const { receipt } = operation;
  if (args.commandExecutionId !== receipt.stopOperationId ||
    args.commandSource.providerId !== receipt.providerId ||
    args.commandSource.providerSessionId !== receipt.providerSessionId ||
    hashAgentTeamGraphPayload(args.aimedAt) !== hashAgentTeamGraphPayload(receipt.aimedAt) ||
    args.now < receipt.requestedAt) return { kind: "stale" as const };
  const sourceProofHash = hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-branch-review-stop-ack", version: 1, operationId: args.stopOperationId,
    source: args.commandSource, aimedAt: args.aimedAt, outcome: args.outcome,
  });
  if (receipt.settlement !== null) {
    if (receipt.settlement.commandExecutionId === args.commandExecutionId &&
      receipt.settlement.sourceProofHash === sourceProofHash &&
      receipt.settlement.providerCheckpointId === args.providerCheckpointId)
      return { kind: "duplicate" as const, receipt };
    const goneProofHash = hashAgentTeamGraphPayload({
      domain: "agent-team-fanout-branch-review-stop-ack", version: 1, operationId: args.stopOperationId,
      source: args.commandSource, aimedAt: args.aimedAt, outcome: "runtime-gone",
    });
    if (receipt.settlement.commandExecutionId !== args.commandExecutionId ||
      receipt.settlement.sourceProofHash !== goneProofHash)
      return { kind: "stale" as const };
  }
  const decision = getDecision(tx, operation.reviewDecisionId);
  if (decision.capacityState !== "held") return { kind: "stale" as const };
  const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
  const nextLease = parseAgentTeamFanoutAdmissionLease({
    ...lease,
    stop: {
      ...receipt,
      state: "settled",
      settlement: {
        commandExecutionId: args.commandExecutionId,
        sourceProofHash,
        providerCheckpointId: args.providerCheckpointId,
        settledAt: args.now,
      },
    },
  });
  const changed = tx.update(agentTeamGraphDecisions).set({ admissionLease: nextLease, updatedAt: args.now }).where(and(
    eq(agentTeamGraphDecisions.id, decision.id),
    eq(agentTeamGraphDecisions.capacityState, "held"),
    sql`${agentTeamGraphDecisions.admissionLease} = ${JSON.stringify(decision.admissionLease)}`,
  )).run().changes;
  if (changed !== 1) throw new AgentTeamStateError("conflict", "Native-failure Stop ACK lost exact frozen receipt CAS");
  return { kind: "recorded" as const, receipt: nextLease.stop! };
}

function branchReviewStopAuthority(
  db: DbQueryConnection, decision: Decision, receipt: BranchReviewStopReceipt, branchStopOperationId?: string,
) {
  const context = requireAgentTeamControllerScopeContext(db, decision.scopeId);
  const scope = context.scope;
  const root = getDecision(db, receipt.branchRootDecisionId);
  const branch = parseAgentTeamFanoutBranchMetadata(root);
  const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
  const input = getAgentTeamManagedInput(db, receipt.inputId);
  const execution = input === null ? undefined : db.select().from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, input.executionId)).get();
  const state = parseAgentTeamFanoutScopeState(scope.fanoutState, "controller-fanout-v1");
  const token = state.tokens.find((entry) => lease.intent.kind === "review" && entry.spec.tokenKey === lease.intent.tokenKey);
  const ownerId = token?.spec.owner.kind === "fork" ? token.spec.owner.forkReviewDecisionId
    : token?.spec.owner.ownerReviewDecisionId;
  const owner = ownerId === undefined ? undefined : getDecision(db, ownerId);
  const hashes = owner === undefined ? undefined : getAgentTeamFanoutReviewHashes(owner.reviewFanoutDisposition);
  const specs = hashes?.receipt.kind === "fork-reserved" ? hashes.receipt.tokenSpecs
    : hashes?.receipt.kind === "rework-reserved" ? [hashes.receipt.tokenSpec] : [];
  const fork = receipt.forkReviewDecisionId === null ? null : getDecision(db, receipt.forkReviewDecisionId);
  const forkHashes = fork === null ? null : getAgentTeamFanoutReviewHashes(fork.reviewFanoutDisposition);
  if (context.compiled.version !== "controller-fanout-v1" || input === null || execution === undefined ||
    lease.intent.kind !== "review" || lease.admission === null || token?.state !== "consumed" ||
    token.spec.kind !== "review" || hashes === undefined || owner?.scopeId !== scope.id ||
    !specs.some((spec) => hashAgentTeamGraphPayload(spec) === hashAgentTeamGraphPayload(token.spec)) ||
    token.spec.sourceReceiptHash !== hashes.authorityHash ||
    hashAgentTeamGraphPayload(token.admission) !== hashAgentTeamGraphPayload(lease.admission) ||
    token.spec.branchRootDecisionId !== root.id || token.spec.branchEpoch !== receipt.retiredBranchEpoch ||
    token.spec.scopeCancelEpoch !== scope.cancelEpoch ||
    execution.id !== receipt.chiefExecutionId || execution.threadId !== scope.controlThreadId ||
    execution.taskId !== scope.ownerTaskId || execution.taskGeneration !== scope.ownerGeneration ||
    execution.requestGeneration !== scope.requestGeneration || input.taskGeneration !== scope.ownerGeneration ||
    input.requestGeneration !== scope.requestGeneration || input.kind !== "child-results" ||
    input.queuedMessageId !== receipt.queuedMessageId ||
    input.queuedContentHash !== receipt.queuedContentHash ||
    decision.kind !== "review" || decision.targetKind !== "control" || decision.state !== "bound" ||
    decision.targetTaskId !== scope.ownerTaskId || decision.targetThreadId !== scope.controlThreadId ||
    decision.targetInputId !== input.id || decision.waitEpoch !== receipt.chiefEpoch ||
    decision.targetQueuedMessageId !== receipt.queuedMessageId || decision.targetTaskGeneration !== scope.ownerGeneration ||
    decision.requestGeneration !== scope.requestGeneration || decision.ownerGeneration !== scope.ownerGeneration ||
    decision.cancelEpoch !== scope.cancelEpoch || decision.graphHash !== scope.graphHash ||
    decision.payloadHash !== hashAgentTeamGraphPayload(decision.input) ||
    root.scopeId !== scope.id || branch.state === null ||
    root.requestGeneration !== scope.requestGeneration || root.ownerGeneration !== scope.ownerGeneration ||
    root.cancelEpoch !== scope.cancelEpoch || root.graphHash !== scope.graphHash ||
    hashAgentTeamGraphPayload(root.branchProvenance) !== hashAgentTeamGraphPayload(decision.branchProvenance) ||
    (branch.provenance.kind === "fork-member" ? receipt.forkReviewDecisionId !== branch.provenance.forkReviewDecisionId ||
      forkHashes?.receipt.kind !== "fork-reserved" || fork?.scopeId !== scope.id ||
      forkHashes.receipt.membershipHash !== branch.provenance.membershipHash ||
      !forkHashes.receipt.members.some((member) => member.branchRootDecisionId === root.id &&
        member.ordinal === (branch.provenance.kind === "fork-member" ? branch.provenance.ordinal : -1)) : receipt.forkReviewDecisionId !== null))
    throw new AgentTeamStateError("conflict", "Branch review Stop lost exact immutable review, token or fork authority");
  const source = decision.sourceResultId === null ? undefined : db.select().from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, decision.sourceResultId)).get();
  const stage = getDecision(db, token.spec.stageDecisionId);
  if (source === undefined || stage.branchRootDecisionId !== root.id ||
    source.inputId !== decision.sourceInputId || source.taskId !== stage.targetTaskId ||
    input.resultIds.length !== 1 || input.resultIds[0] !== source.id ||
    stage.requestGeneration !== scope.requestGeneration || stage.cancelEpoch !== scope.cancelEpoch)
    throw new AgentTeamStateError("conflict", "Branch review Stop lost its exact raw source visit");
  const { settlement, state: receiptState, coreStopMarker, ...frozen } = receipt;
  return { context, root, branch, lease, input, execution, state,
    hash: hashAgentTeamGraphPayload({
      domain: "agent-team-fanout-branch-review-stop-owner", version: 1, receipt: frozen,
      branchStopOperationId: branchStopOperationId ?? branch.state.stop?.operationId ?? null,
      currentVisitDecisionId: branch.state.currentVisitDecisionId,
      rawSource: { id: source.id, inputId: source.inputId, taskId: source.taskId,
        taskGeneration: source.taskGeneration, requestGeneration: source.requestGeneration,
        actualRequestId: source.actualRequestId, turnId: source.turnId, providerId: source.providerId,
        providerSessionId: source.providerSessionId, terminalState: source.terminalState,
        output: source.output, outputEventSequence: source.outputEventSequence, outputTruncated: source.outputTruncated },
      marker: { requestedAt: coreStopMarker.requestedAt, reason: coreStopMarker.reason },
      scope: { id: scope.id, graphHash: scope.graphHash, compiledPlanHash: scope.compiledPlanHash,
        compilerVersion: scope.compilerVersion, requestId: scope.requestId, requestGeneration: scope.requestGeneration,
        ownerTaskId: scope.ownerTaskId, ownerGeneration: scope.ownerGeneration, cancelEpoch: scope.cancelEpoch },
      branchProvenance: root.branchProvenance, token, ownerReceipt: hashes.receipt, forkReceipt: forkHashes?.receipt ?? null,
      lease: { intent: lease.intent, intentHash: lease.intentHash, binding: lease.binding, admission: lease.admission },
      review: { id: decision.id, sourceHash: decision.sourceHash, sourceInputId: decision.sourceInputId,
        sourceResultId: decision.sourceResultId, payloadHash: decision.payloadHash, readyOrdinal: decision.readyOrdinal },
      stage: { id: stage.id, payloadHash: stage.payloadHash, sourceHash: stage.sourceHash,
        branchProvenance: stage.branchProvenance, taskGeneration: stage.targetTaskGeneration },
    }),
  };
}

function branchReviewStopTarget(threadId: string, receipt: BranchReviewStopReceipt, branchStopOperationId: string) {
  return { stopOperationId: receipt.stopOperationId, branchStopOperationId, threadId,
    source: { providerId: receipt.providerId, providerSessionId: receipt.providerSessionId },
    aimedAt: receipt.aimedAt, receipt,
    expectedCoreOwner: { version: 1 as const, purpose: "graph-branch-review" as const,
      operationId: receipt.stopOperationId, branchOwnerHash: receipt.coreStopMarker.purposeOwnerHash } };
}

export function prepareAgentTeamControllerBranchReviewStopInTransaction(
  tx: DbTransaction,
  args: { branchRootDecisionId: string; branchStopOperationId: string; stopOperationId: string;
    reason: SystemThreadInterruptedReason; now: number },
) {
  requireNow(args.now);
  const operation = findAgentTeamControllerBranchReviewStopOperation(tx, args);
  if (operation.kind !== "not-found") {
    if (operation.kind !== "known" || operation.receipt.branchRootDecisionId !== args.branchRootDecisionId ||
      operation.receipt.coreStopMarker.reason !== args.reason)
      throw new AgentTeamStateError("conflict", "Branch Stop operation cannot be recaptured or reused");
    const root = getDecision(tx, args.branchRootDecisionId);
    if (root.branchState?.stop?.operationId !== args.branchStopOperationId)
      throw new AgentTeamStateError("conflict", "Branch Stop business identity differs from frozen operation");
    return { kind: "existing" as const, target: branchReviewStopTarget(operation.threadId, operation.receipt, args.branchStopOperationId) };
  }
  const root = getDecision(tx, args.branchRootDecisionId);
  const context = requireScopeWork(tx, root.scopeId, args.now);
  const { scope } = context;
  if (context.compiled.version !== "controller-fanout-v1" || scope.currentControlInputId === null ||
    !["active", "blocked"].includes(scope.phase))
    return { kind: "not-current-review" as const };
  const candidates = tx.select().from(agentTeamGraphDecisions).where(and(
    eq(agentTeamGraphDecisions.scopeId, scope.id),
    eq(agentTeamGraphDecisions.targetInputId, scope.currentControlInputId),
    eq(agentTeamGraphDecisions.kind, "review"),
  )).limit(2).all();
  const decision = candidates[0];
  if (candidates.length !== 1 || decision === undefined || decision.branchRootDecisionId !== root.id ||
    decision.capacityState !== "held")
    return { kind: "not-current-review" as const };
  const branch = parseAgentTeamFanoutBranchMetadata(root);
  if (branch.provenance.kind !== "fork-member" || branch.state === null || branch.state.stop !== null || branch.state.failure !== null ||
    !["open", "arrived"].includes(branch.state.phase))
    return { kind: "not-current-review" as const };
  const source = requireFanoutIssuedReviewSource(tx, decision, args.now);
  if (source.stageDecision.id !== branch.state.currentVisitDecisionId)
    throw new AgentTeamStateError("conflict", "Branch Stop is outside the current raw visit");
  requireFanoutStageBranch(tx, source, source.stageDecision, source.result.id);
  const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
  const input = getAgentTeamManagedInput(tx, scope.currentControlInputId);
  const run = input === null ? undefined : tx.select().from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId)).get();
  if (input === null || run === undefined || lease.stop !== null || lease.intent.kind !== "review" ||
    lease.admission === null || run.originalRequestId === null || run.requestId === null || run.providerId === null ||
    run.threadId !== scope.controlThreadId || !["running", "succeeded"].includes(run.state) ||
    decision.waitEpoch !== scope.waitEpoch || readThreadRunState(tx, scope.controlThreadId).stop !== null)
    throw new AgentTeamStateError("conflict", "Branch Stop has no exact issued native review or core marker is occupied");
  requireGraphInputLeaf(tx, input.id, input.executionId);
  const receipt = parseAgentTeamFanoutBranchReviewStopReceipt({
    version: 1, purpose: "graph-branch-review", stopOperationId: args.stopOperationId, scopeId: scope.id,
    forkReviewDecisionId: branch.provenance.kind === "fork-member" ? branch.provenance.forkReviewDecisionId : null,
    branchRootDecisionId: root.id, retiredBranchEpoch: branch.state.branchCancelEpoch,
    newBranchEpoch: branch.state.branchCancelEpoch + 1, reviewDecisionId: decision.id,
    inputId: input.id, queuedMessageId: input.queuedMessageId, queuedContentHash: input.queuedContentHash,
    chiefExecutionId: input.executionId, chiefEpoch: scope.waitEpoch,
    originalRequestId: run.originalRequestId, currentRequestId: run.requestId, turnId: run.turnId,
    providerId: run.providerId, providerSessionId: run.providerSessionId,
    aimedAt: { turnId: run.turnId, requestIds: [run.requestId] }, requestedAt: args.now,
    coreStopMarker: { requestedAt: args.now, reason: args.reason, purposeOwnerHash: "0".repeat(64) },
    state: "requested", settlement: null,
  });
  const authority = branchReviewStopAuthority(tx, decision, receipt, args.branchStopOperationId);
  if (authority.execution.stopRequestedAt !== null || authority.execution.requestGeneration !== context.request.generation ||
    authority.execution.taskGeneration !== context.task.generation)
    throw new AgentTeamStateError("stopped", "Branch Stop cannot supersede root or chief cancellation");
  requireAgentTeamRoleAccountBinding(tx, { request: context.request, roleId: decision.targetRoleId, threadId: scope.controlThreadId });
  requireAgentTeamRoleAccountBinding(tx, { request: context.request, roleId: source.stageDecision.targetRoleId,
    threadId: source.stageDecision.targetThreadId });
  receipt.coreStopMarker.purposeOwnerHash = authority.hash;
  const nextLease = parseAgentTeamFanoutAdmissionLease({ ...lease, stop: receipt });
  const branchStop = {
    version: 1 as const, purpose: "graph-branch" as const, operationId: args.branchStopOperationId,
    branchRootDecisionId: root.id, retiredBranchEpoch: receipt.retiredBranchEpoch, newBranchEpoch: receipt.newBranchEpoch,
    sourceProofHash: authority.hash, targetVisitDecisionIds: [source.stageDecision.id],
    reviewStopOperationId: receipt.stopOperationId, requestedAt: args.now, state: "requested" as const,
  };
  const failure = { version: 1 as const, reason: "branch-cancelled" as const,
    sourceDecisionId: decision.id, sourceInputId: input.id, sourceProofHash: authority.hash,
    branchRootDecisionId: root.id, scopeCancelEpoch: scope.cancelEpoch, branchEpoch: receipt.newBranchEpoch, decidedAt: args.now };
  const nextBranch = { ...branch.state, revision: branch.state.revision + 1, branchCancelEpoch: receipt.newBranchEpoch,
    phase: "cancel-pending" as const, stop: branchStop, failure };
  parseAgentTeamFanoutBranchMetadata({ ...root, branchState: nextBranch });
  const nextState = parseAgentTeamFanoutScopeState({ ...authority.state, revision: authority.state.revision + 1,
    aggregateFailure: authority.state.aggregateFailure ?? failure }, "controller-fanout-v1");
  const captured = tx.update(agentTeamGraphDecisions).set({ admissionLease: nextLease, updatedAt: args.now }).where(and(
    eq(agentTeamGraphDecisions.id, decision.id), eq(agentTeamGraphDecisions.capacityState, "held"),
    sql`${agentTeamGraphDecisions.admissionLease} = ${JSON.stringify(decision.admissionLease)}`,
  )).run().changes;
  const retired = tx.update(agentTeamGraphDecisions).set({ branchState: nextBranch, updatedAt: args.now }).where(and(
    eq(agentTeamGraphDecisions.id, root.id), sql`${agentTeamGraphDecisions.branchState} = ${JSON.stringify(root.branchState)}`,
  )).run().changes;
  const fenced = tx.update(agentTeamGraphScopes).set({ fanoutState: nextState, updatedAt: args.now }).where(and(
    eq(agentTeamGraphScopes.id, scope.id), eq(agentTeamGraphScopes.currentControlInputId, input.id),
    eq(agentTeamGraphScopes.waitEpoch, scope.waitEpoch), eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
    sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(scope.fanoutState)}`,
  )).run().changes;
  if (captured !== 1 || retired !== 1 || fenced !== 1)
    throw new AgentTeamStateError("conflict", "Branch Stop lost exact lease, branch or scope CAS");
  return { kind: "prepared" as const, target: branchReviewStopTarget(scope.controlThreadId, receipt, args.branchStopOperationId) };
}

export function getAgentTeamControllerBranchReviewStopCommandTarget(
  db: DbQueryConnection, args: { stopOperationId: string },
) {
  const operation = findAgentTeamControllerBranchReviewStopOperation(db, args);
  if (operation.kind !== "known") return { kind: "unavailable" as const };
  try {
    const decision = getDecision(db, operation.reviewDecisionId);
    requireScopeWork(db, decision.scopeId, Date.now());
    const receipt = operation.receipt;
    const authority = branchReviewStopAuthority(db, decision, receipt);
    const { scope, request, task } = authority.context;
    const stop = readThreadRunState(db, operation.threadId).stop;
    const run = db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, receipt.queuedMessageId)).get();
    const thread = getThread(db, operation.threadId);
    const branchStop = authority.branch.state?.stop;
    if (scope.closedAt !== null || ["closed", "cancel_pending", "finalizing"].includes(scope.phase) ||
      scope.requestGeneration !== request.generation || scope.ownerGeneration !== task.generation ||
      ["completed", "failed", "cancelled"].includes(request.status) || ["completed", "failed", "cancelled"].includes(task.status) ||
      scope.currentControlInputId !== receipt.inputId || scope.waitEpoch !== receipt.chiefEpoch ||
      authority.execution.stopRequestedAt !== null || decision.capacityState !== "held" ||
      branchStop?.reviewStopOperationId !== receipt.stopOperationId || branchStop.sourceProofHash !== authority.hash ||
      branchStop.retiredBranchEpoch !== receipt.retiredBranchEpoch || branchStop.newBranchEpoch !== receipt.newBranchEpoch ||
      branchStop.requestedAt !== receipt.requestedAt ||
      hashAgentTeamGraphPayload(branchStop.targetVisitDecisionIds) !== hashAgentTeamGraphPayload([authority.branch.state?.currentVisitDecisionId]) ||
      authority.branch.state?.branchCancelEpoch !== receipt.newBranchEpoch || authority.hash !== receipt.coreStopMarker.purposeOwnerHash ||
      stop?.owner?.purpose !== "graph-branch-review" || stop.owner.operationId !== receipt.stopOperationId ||
      stop.owner.branchOwnerHash !== authority.hash || stop.requestedAt !== receipt.requestedAt ||
      stop.reason !== receipt.coreStopMarker.reason ||
      run?.originalRequestId !== receipt.originalRequestId || run.requestId !== receipt.currentRequestId ||
      run.state === "failed" && run.turnId !== null ||
      !branchReviewStopTurnMatches(db, receipt, operation.threadId, run.turnId) || run.providerId !== receipt.providerId || run.providerSessionId !== receipt.providerSessionId ||
      thread === null || thread.archivedAt !== null || thread.deletedAt !== null ||
      thread.providerId !== receipt.providerId || thread.providerSessionId !== receipt.providerSessionId)
      return { kind: "stale" as const };
    assertAgentTeamRequestAcceptsWork(db, request.id);
    requireGraphInputLeaf(db, receipt.inputId, receipt.chiefExecutionId);
    requireAgentTeamRoleAccountBinding(db, { request, roleId: decision.targetRoleId, threadId: operation.threadId });
    return { kind: "current" as const, target: branchReviewStopTarget(operation.threadId, receipt, branchStop.operationId) };
  } catch (error) {
    if (!(error instanceof AgentTeamStateError)) throw error;
    return { kind: "stale" as const };
  }
}

export function recordAgentTeamControllerBranchReviewStopAckInTransaction(
  tx: DbTransaction,
  args: { stopOperationId: string; commandExecutionId: string; commandSource: ProviderSessionSource;
    aimedAt: BranchReviewStopReceipt["aimedAt"]; outcome: "runtime-ack" | "runtime-gone";
    providerCheckpointId: string | null; now: number },
) {
  requireNow(args.now);
  const current = getAgentTeamControllerBranchReviewStopCommandTarget(tx, args);
  if (current.kind !== "current") return current;
  const { receipt } = current.target;
  if (!["runtime-ack", "runtime-gone"].includes(args.outcome) || args.commandExecutionId !== receipt.stopOperationId ||
    args.commandSource.providerId !== receipt.providerId || args.commandSource.providerSessionId !== receipt.providerSessionId ||
    hashAgentTeamGraphPayload(args.aimedAt) !== hashAgentTeamGraphPayload(receipt.aimedAt) || args.now < receipt.requestedAt)
    return { kind: "stale" as const };
  if (receipt.settlement !== null) return { kind: "duplicate" as const, receipt };
  const decision = getDecision(tx, receipt.reviewDecisionId);
  const lease = parseAgentTeamFanoutAdmissionLease(decision.admissionLease);
  const nextLease = parseAgentTeamFanoutAdmissionLease({ ...lease, stop: { ...receipt, state: "settled",
    settlement: { commandExecutionId: args.commandExecutionId, sourceProofHash: hashAgentTeamGraphPayload({
      domain: "agent-team-fanout-branch-review-stop-ack", version: 1, operationId: args.stopOperationId,
      source: args.commandSource, aimedAt: args.aimedAt, outcome: args.outcome,
    }), providerCheckpointId: args.providerCheckpointId, settledAt: args.now } } });
  const changed = tx.update(agentTeamGraphDecisions).set({ admissionLease: nextLease, updatedAt: args.now }).where(and(
    eq(agentTeamGraphDecisions.id, decision.id),
    sql`${agentTeamGraphDecisions.admissionLease} = ${JSON.stringify(decision.admissionLease)}`,
  )).run().changes;
  if (changed !== 1) throw new AgentTeamStateError("conflict", "Branch review Stop ACK lost exact frozen receipt CAS");
  return { kind: "recorded" as const, receipt: nextLease.stop! };
}

function settledBranchReviewStopAnchor(db: DbQueryConnection, decision: Decision) {
  if (decision.admissionLease?.stop === null || decision.admissionLease === null) return null;
  const receipt = parseAgentTeamFanoutAdmissionLease(decision.admissionLease).stop;
  if (receipt === null || receipt.settlement === null || decision.capacityState !== "released") return null;
  const authority = branchReviewStopAuthority(db, decision, receipt);
  const stop = authority.branch.state?.stop;
  const run = db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, receipt.queuedMessageId)).get();
  if (stop?.state !== "settled" || authority.branch.state?.phase !== "settled" ||
    stop.reviewStopOperationId !== receipt.stopOperationId || stop.sourceProofHash !== authority.hash ||
    authority.hash !== receipt.coreStopMarker.purposeOwnerHash || receipt.forkReviewDecisionId === null ||
    authority.execution.stopRequestedAt !== null || run?.originalRequestId !== receipt.originalRequestId ||
    run.requestId !== receipt.currentRequestId || !branchReviewStopTurnMatches(db, receipt, decision.targetThreadId, run.turnId) ||
    run.providerId !== receipt.providerId || run.providerSessionId !== receipt.providerSessionId ||
    !branchReviewStopNativeEnded(db, receipt, decision.targetThreadId, run))
    throw new AgentTeamStateError("conflict", "Settled branch Stop anchor lost its exact transport and owner proof");
  const fork = getDecision(db, receipt.forkReviewDecisionId);
  return { ...authority, receipt, fork };
}

function hasExactBranchStopPendingAnchor(db: DbQueryConnection, original: FanoutReviewOwnership,
  current: Decision): boolean {
  const anchor = settledBranchReviewStopAnchor(db, current);
  if (anchor === null) return false;
  const scope = original.scope;
  if (anchor.fork.id !== original.reviewDecision.id || current.waitEpoch + 1 !== scope.waitEpoch ||
    scope.phase !== "blocked" || scope.currentControlInputId !== anchor.receipt.inputId ||
    !threadQuiescent(db, scope.controlThreadId, undefined, anchor.receipt.inputId))
    return false;
  const selected = anchor.state.tokens.filter((token) => token.state === "reserved" && token.binding?.kind === "decision");
  if (selected.length !== 1) return false;
  const token = selected[0]!;
  if (token.state !== "reserved" || token.binding?.kind !== "decision" || token.spec.kind !== "review" ||
    token.spec.branchRootDecisionId === anchor.root.id) return false;
  const next = getDecision(db, token.binding.controlDecisionId);
  if (next.state !== "reserved" || next.targetInputId !== null || next.scopeId !== scope.id ||
    next.waitEpoch !== scope.waitEpoch || next.sourceResultId === null || next.admissionLease !== null)
    return false;
  const raw = loadControllerRawStageResult(db, next.sourceResultId, Date.now());
  const metadata = parseAgentTeamFanoutBranchMetadata(raw.stageDecision);
  const root = getDecision(db, metadata.rootDecisionId);
  const rootMetadata = parseAgentTeamFanoutBranchMetadata(root);
  if (rootMetadata.state === null || rootMetadata.state.stop !== null || rootMetadata.state.failure !== null ||
    metadata.provenance.kind !== "fork-member" || metadata.provenance.forkReviewDecisionId !== anchor.fork.id)
    return false;
  requireSelectedFanoutReviewToken(raw, next, { metadata, root, rootMetadata });
  return true;
}

function branchReviewStopTurnMatches(db: DbQueryConnection, receipt: BranchReviewStopReceipt,
  threadId: string, actualTurnId: string | null): boolean {
  if (receipt.turnId !== null || actualTurnId === null) return actualTurnId === receipt.turnId;
  const started = db.select({ data: events.data }).from(events).where(and(
    eq(events.threadId, threadId), eq(events.turnId, actualTurnId), eq(events.type, "turn/started"),
    eq(events.providerId, receipt.providerId),
    receipt.providerSessionId === null ? isNull(events.providerSessionId) : eq(events.providerSessionId, receipt.providerSessionId),
  )).limit(2).all();
  if (started.length !== 1) return false;
  let value: unknown;
  try { value = JSON.parse(started[0]!.data); } catch { return false; }
  const rootStart = z.object({ parentToolCallId: z.string().optional() }).safeParse(value);
  if (!rootStart.success || rootStart.data.parentToolCallId !== undefined) return false;
  const accepted = db.select({ data: events.data }).from(events).where(and(
    eq(events.threadId, threadId), eq(events.turnId, actualTurnId), eq(events.type, "turn/input/accepted"),
    eq(events.providerId, receipt.providerId),
    receipt.providerSessionId === null ? isNull(events.providerSessionId) : eq(events.providerSessionId, receipt.providerSessionId),
    sql`json_extract(${events.data}, '$.clientRequestId') = ${receipt.currentRequestId}`,
  )).limit(2).all();
  if (accepted.length !== 1) return false;
  let acceptedValue: unknown;
  try { acceptedValue = JSON.parse(accepted[0]!.data); } catch { return false; }
  const parsed = z.object({ clientRequestId: z.string() }).safeParse(acceptedValue);
  return parsed.success && parsed.data.clientRequestId === receipt.currentRequestId;
}

export function reconcileAgentTeamControllerBranchReviewStopInTransaction(
  tx: DbTransaction, args: { stopOperationId: string; now: number },
): { kind: "pending" | "stale" | "unavailable" } | {
  kind: "settled" | "already-settled"; reviewDecisionId: string; inputId: string;
  target: ReturnType<typeof branchReviewStopTarget>; decisionIds: string[]; wakeThreadIds: string[];
} {
  requireNow(args.now);
  const historical = findAgentTeamControllerBranchReviewStopOperation(tx, args);
  if (historical.kind !== "known") return { kind: "unavailable" };
  const existing = getDecision(tx, historical.reviewDecisionId);
  const anchor = settledBranchReviewStopAnchor(tx, existing);
  if (anchor !== null) {
    const scope = anchor.context.scope;
    if (scope.currentControlInputId === anchor.receipt.inputId) {
      requireScopeWork(tx, scope.id, args.now);
      const marker = readThreadRunState(tx, historical.threadId).stop;
      if (marker !== null && (marker.owner?.purpose !== "graph-branch-review" ||
        marker.owner.operationId !== anchor.receipt.stopOperationId || marker.owner.branchOwnerHash !== anchor.hash))
        return { kind: "stale" };
      if (!threadQuiescent(tx, historical.threadId, undefined, anchor.receipt.inputId)) return { kind: "pending" };
      const next = activatePendingControllerReviewInTransaction(tx, { scopeId: scope.id, now: args.now });
      const fork = getAgentTeamFanoutReviewHashes(anchor.fork.reviewFanoutDisposition).receipt;
      const members = fork.kind === "fork-reserved" ? fork.members.filter((member) => member.branchRootDecisionId !== anchor.root.id)
        .map((member) => getDecision(tx, member.targetDecisionId)) : [];
      return { kind: "already-settled", reviewDecisionId: existing.id, inputId: anchor.receipt.inputId,
        target: branchReviewStopTarget(historical.threadId, anchor.receipt, anchor.branch.state!.stop!.operationId),
        decisionIds: next.decision !== null ? [next.decision.id] : members.filter((member) => member.state === "reserved").map((member) => member.id),
        wakeThreadIds: next.decision !== null ? [] : members.filter((member) => member.state === "bound" && member.capacityState === "dormant")
          .map((member) => member.targetThreadId) };
    }
    return { kind: "already-settled", reviewDecisionId: existing.id, inputId: anchor.receipt.inputId,
      target: branchReviewStopTarget(historical.threadId, anchor.receipt, anchor.branch.state!.stop!.operationId),
      decisionIds: [], wakeThreadIds: [] };
  }
  const current = getAgentTeamControllerBranchReviewStopCommandTarget(tx, args);
  if (current.kind !== "current") return { kind: current.kind };
  const { receipt } = current.target;
  const authority = branchReviewStopAuthority(tx, existing, receipt);
  const run = tx.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, receipt.queuedMessageId)).get();
  const marker = readThreadRunState(tx, historical.threadId).stop;
  if (receipt.settlement === null || marker?.ackedAt === null || marker === null || run === undefined ||
    !branchReviewStopNativeEnded(tx, receipt, historical.threadId, run) ||
    !threadQuiescent(tx, historical.threadId, undefined, receipt.inputId))
    return { kind: "pending" };
  const branch = authority.branch.state!;
  const settled = tx.update(agentTeamGraphDecisions).set({ branchState: {
    ...branch, revision: branch.revision + 1, phase: "settled", stop: { ...branch.stop!, state: "settled" },
  }, updatedAt: args.now }).where(and(eq(agentTeamGraphDecisions.id, authority.root.id),
    sql`${agentTeamGraphDecisions.branchState} = ${JSON.stringify(authority.root.branchState)}`,
  )).run().changes;
  const released = tx.update(agentTeamGraphDecisions).set({ capacityState: "released", updatedAt: args.now }).where(and(
    eq(agentTeamGraphDecisions.id, existing.id), eq(agentTeamGraphDecisions.capacityState, "held"),
    sql`${agentTeamGraphDecisions.admissionLease} = ${JSON.stringify(existing.admissionLease)}`,
  )).run().changes;
  const blocked = tx.update(agentTeamGraphScopes).set({ phase: "blocked", updatedAt: args.now }).where(and(
    eq(agentTeamGraphScopes.id, existing.scopeId), eq(agentTeamGraphScopes.currentControlInputId, receipt.inputId),
    eq(agentTeamGraphScopes.waitEpoch, receipt.chiefEpoch), eq(agentTeamGraphScopes.cancelEpoch, existing.cancelEpoch),
  )).run().changes;
  if (settled !== 1 || released !== 1 || blocked !== 1)
    throw new AgentTeamStateError("conflict", "Branch Stop settlement lost exact captured input and branch CAS");
  const next = activatePendingControllerReviewInTransaction(tx, { scopeId: existing.scopeId, now: args.now });
  const fork = getAgentTeamFanoutReviewHashes(getDecision(tx, receipt.forkReviewDecisionId!).reviewFanoutDisposition).receipt;
  const members = fork.kind === "fork-reserved" ? fork.members.filter((member) => member.branchRootDecisionId !== receipt.branchRootDecisionId)
    .map((member) => getDecision(tx, member.targetDecisionId)) : [];
  return { kind: "settled", reviewDecisionId: existing.id, inputId: receipt.inputId, target: current.target,
    decisionIds: next.decision !== null ? [next.decision.id] : members.filter((member) => member.state === "reserved").map((member) => member.id),
    wakeThreadIds: next.decision !== null ? [] : members.filter((member) => member.state === "bound" && member.capacityState === "dormant")
      .map((member) => member.targetThreadId) };
}

export function closeAgentTeamControllerBranchFailedScopeInTransaction(
  tx: DbTransaction, args: { scopeId: string; operationId: string; now: number },
): { kind: "pending" | "unavailable" } | { kind: "closed" | "already-closed"; launchId: string | null; originThreadId: string } {
  requireNow(args.now);
  const context = requireAgentTeamControllerScopeContext(tx, args.scopeId);
  const { scope, request, task } = context;
  if (context.compiled.version !== "controller-fanout-v1" || scope.fanoutState === null) return { kind: "unavailable" };
  const state = parseAgentTeamFanoutScopeState(scope.fanoutState, "controller-fanout-v1");
  const launch = tx.select().from(agentTeamChatLaunches).where(eq(agentTeamChatLaunches.requestId, request.id)).get();
  if (scope.phase === "closed") {
    if (state.closeWorkIntent?.kind !== "branch-failed" || state.closeWorkIntent.operationId !== args.operationId)
      return { kind: "unavailable" };
    return { kind: "already-closed", launchId: launch?.id ?? null, originThreadId: request.originThreadId };
  }
  requireScopeWork(tx, scope.id, args.now);
  if (state.aggregateFailure?.reason !== "branch-cancelled" || state.closeWorkIntent !== null ||
    state.forkReviewDecisionId === null || scope.currentControlInputId === null)
    return { kind: "unavailable" };
  const fork = getAgentTeamFanoutReviewHashes(getDecision(tx, state.forkReviewDecisionId).reviewFanoutDisposition).receipt;
  if (fork.kind !== "fork-reserved") throw new AgentTeamStateError("conflict", "Branch failure closure lost original fork receipt");
  const branches = fork.members.map((member) => getDecision(tx, member.branchRootDecisionId));
  for (const root of branches) {
    const branch = parseAgentTeamFanoutBranchMetadata(root);
    if (branch.state?.phase !== "settled") return { kind: "pending" };
    if (branch.state.stop !== null) {
      const review = tx.select().from(agentTeamGraphDecisions).where(
        sql`json_extract(${agentTeamGraphDecisions.admissionLease}, '$.stop.stopOperationId') = ${branch.state.stop.reviewStopOperationId}`,
      ).limit(2).all();
      if (review.length !== 1 || settledBranchReviewStopAnchor(tx, review[0]!) === null) return { kind: "pending" };
    } else if (branch.state.arrival?.successfulReviewSettlementProofHash === null || branch.state.arrival === null) {
      return { kind: "pending" };
    } else {
      const history = requireFanoutHistoricalReviewRows(tx, branch.state.arrival.fact.reviewNativeSource.reviewDecisionId);
      if (history.committed.receipt.kind !== "branch-arrived" || history.context.root.id !== root.id ||
        branch.state.arrival.successfulReviewSettlementProofHash !==
          fanoutMemberSuccessfulSettlementProof(history.context, history.committed.receipt))
        throw new AgentTeamStateError("conflict", "Branch failure closure lost exact sibling arrival settlement");
    }
  }
  const decisions = tx.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, scope.id)).all();
  if (decisions.some((decision) => decision.capacityState === "held" ||
    decision.state === "reserved" && decision.targetKind === "stage" ||
    decision.kind === "finalize")) return { kind: "pending" };
  const tasks = tx.select().from(agentTeamTasks).where(eq(agentTeamTasks.requestId, request.id)).all();
  const stoppedTaskIds = branches.flatMap((branch) => branch.branchState?.stop?.state === "settled"
    ? branch.branchState.stop.targetVisitDecisionIds.map((id) => getDecision(tx, id).targetTaskId) : []);
  if (tasks.some((candidate) => candidate.id !== task.id && !stoppedTaskIds.includes(candidate.id) &&
    !["completed", "failed", "cancelled"].includes(candidate.status)))
    return { kind: "pending" };
  const executions = tx.select({ execution: agentTeamTaskExecutions }).from(agentTeamTaskExecutions)
    .innerJoin(agentTeamTasks, eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId))
    .where(eq(agentTeamTasks.requestId, request.id)).all();
  const cancellations = listReadyCancellationsForTasks(tx, tasks.map((candidate) => candidate.id), scope.requestGeneration);
  if (tasks.some((candidate) => !executions.some(({ execution }) => execution.taskId === candidate.id) &&
    !cancellations.some((receipt) => receipt.taskId === candidate.id && receipt.delivery.kind === "not-admitted")))
    return { kind: "pending" };
  const nativeProofs = [];
  for (const { execution } of executions) {
    const core = readThreadRunState(tx, execution.threadId);
    if (core.stop !== null || !threadQuiescent(tx, execution.threadId)) return { kind: "pending" };
    if (execution.stopRequestedAt !== null && (execution.stopSettledAt === null ||
      execution.stopSettledAt < execution.stopRequestedAt || execution.stopOutcome === null))
      return { kind: "pending" };
    const inputs = tx.select({ input: agentTeamManagedInputs, run: queuedTaskRuns }).from(agentTeamManagedInputs)
      .leftJoin(queuedTaskRuns, eq(queuedTaskRuns.queuedMessageId, agentTeamManagedInputs.queuedMessageId))
      .where(eq(agentTeamManagedInputs.executionId, execution.id)).all();
    if (inputs.length === 0 || inputs.some(({ input, run }) => run === null || run.threadId !== execution.threadId ||
      input.requestGeneration !== scope.requestGeneration || input.taskGeneration !== execution.taskGeneration ||
      !["succeeded", "failed", "cancelled"].includes(run.state))) return { kind: "pending" };
    nativeProofs.push({ executionId: execution.id, inputs });
  }
  const rootReports = tx.select({ id: agentTeamTaskResults.id }).from(agentTeamTaskResults).where(and(
    eq(agentTeamTaskResults.taskId, scope.ownerTaskId), eq(agentTeamTaskResults.requestGeneration, scope.requestGeneration),
  )).limit(1).all();
  if (rootReports.length !== 0) throw new AgentTeamStateError("conflict", "Branch failure cannot close through a successful root report");
  const proofHash = hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-all-branches-settled-failure", version: 1, scopeId: scope.id,
    cause: state.aggregateFailure, branches: branches.map((branch) => branch.branchState), nativeProofs,
  });
  const closeWorkIntent = {
    version: 1 as const, kind: "branch-failed" as const, operationId: args.operationId,
    cause: state.aggregateFailure, chiefLeaseProofHash: proofHash, requestedAt: args.now,
    scopeFence: { oldRequestGeneration: request.generation, newRequestGeneration: request.generation + 1,
      oldOwnerGeneration: task.generation, newOwnerGeneration: task.generation + 1,
      oldScopeCancelEpoch: scope.cancelEpoch, newScopeCancelEpoch: scope.cancelEpoch + 1 },
  };
  const tokens = state.tokens.map((token) => token.state !== "reserved" ? token : {
    spec: token.spec, state: "released" as const, release: {
      kind: "all-branches-settled-failure" as const, operationId: args.operationId, sourceProofHash: proofHash,
      scopeCancelEpoch: scope.cancelEpoch, branchEpoch: token.spec.branchEpoch,
      ownedDecisionId: state.aggregateFailure!.sourceDecisionId, ownedInputId: scope.currentControlInputId,
      settledAt: args.now,
    },
  });
  const next = parseAgentTeamFanoutScopeState({ ...state, revision: state.revision + 1, closeWorkIntent, tokens }, "controller-fanout-v1");
  const fenced = tx.update(agentTeamGraphScopes).set({ phase: "closed", closedAt: args.now,
    cancelEpoch: scope.cancelEpoch + 1, fanoutState: next, updatedAt: args.now }).where(and(
    eq(agentTeamGraphScopes.id, scope.id), eq(agentTeamGraphScopes.cancelEpoch, scope.cancelEpoch),
    sql`${agentTeamGraphScopes.fanoutState} = ${JSON.stringify(scope.fanoutState)}`,
  )).run().changes;
  const failedRequest = tx.update(agentTeamRequests).set({ status: "failed", generation: request.generation + 1, updatedAt: args.now })
    .where(and(eq(agentTeamRequests.id, request.id), eq(agentTeamRequests.generation, scope.requestGeneration))).run().changes;
  const failedOwner = tx.update(agentTeamTasks).set({ status: "failed", generation: task.generation + 1, updatedAt: args.now })
    .where(and(eq(agentTeamTasks.id, task.id), eq(agentTeamTasks.generation, scope.ownerGeneration))).run().changes;
  if (fenced !== 1 || failedRequest !== 1 || failedOwner !== 1)
    throw new AgentTeamStateError("conflict", "Branch failure closure lost exact scope/request/owner fences");
  if (stoppedTaskIds.length > 0) tx.update(agentTeamTasks).set({ status: "cancelled", updatedAt: args.now }).where(and(
    inArray(agentTeamTasks.id, stoppedTaskIds), eq(agentTeamTasks.requestId, request.id),
    notInArray(agentTeamTasks.status, ["completed", "failed", "cancelled"]),
  )).run();
  if (launch !== undefined) {
    if (launch.rootTaskId !== scope.ownerTaskId || launch.rootTaskGeneration !== scope.ownerGeneration ||
      launch.admissionRequestGeneration !== scope.requestGeneration || launch.workClosedAt !== null || launch.settledAt !== null)
      throw new AgentTeamStateError("conflict", "Branch failure closure lost its actual physical root launch");
    const physicalRuns = tx.select().from(queuedTaskRuns).where(and(
      eq(queuedTaskRuns.targetKind, "team"), eq(queuedTaskRuns.teamLaunchId, launch.id),
    )).limit(2).all();
    if (physicalRuns.length !== 1 || physicalRuns[0]!.state !== "running" || physicalRuns[0]!.teamResultId !== null)
      throw new AgentTeamStateError("conflict", "Branch failure closure has no unique running physical root queue");
    tx.update(queuedTaskRuns).set({ state: "failed", teamResultId: null,
      failureReason: "Team branch cancelled", updatedAt: args.now })
      .where(eq(queuedTaskRuns.queuedMessageId, physicalRuns[0]!.queuedMessageId)).run();
    tx.update(agentTeamChatLaunches).set({ phase: "settled", workClosedAt: args.now, closeReason: "launch-failed",
      settledAt: args.now, settlementKind: "failed" }).where(eq(agentTeamChatLaunches.id, launch.id)).run();
    refreshQueuedTaskDependencyWaitsInTransaction(tx, launch.originThreadId);
  }
  return { kind: "closed", launchId: launch?.id ?? null, originThreadId: request.originThreadId };
}

function branchReviewStopNativeEnded(db: DbQueryConnection, receipt: BranchReviewStopReceipt,
  threadId: string, run: typeof queuedTaskRuns.$inferSelect): boolean {
  if (run.turnId !== null) return run.state === "succeeded" || run.state === "cancelled";
  if (run.state !== "failed" && run.state !== "cancelled") return false;
  const dispatch = db.select().from(threadRunDispatches).where(eq(threadRunDispatches.requestId, receipt.currentRequestId)).get();
  return dispatch?.state === "not-started" && dispatch.threadId === threadId;
}

function hasUnsettledCurrentBranchReviewStop(db: DbQueryConnection, scope: Scope): boolean {
  if (scope.currentControlInputId === null) return false;
  const current = db.select().from(agentTeamGraphDecisions).where(and(
    eq(agentTeamGraphDecisions.scopeId, scope.id), eq(agentTeamGraphDecisions.targetInputId, scope.currentControlInputId),
  )).limit(2).all();
  if (current.length !== 1 || current[0]!.admissionLease?.stop == null) return false;
  return settledBranchReviewStopAnchor(db, current[0]!) === null;
}
