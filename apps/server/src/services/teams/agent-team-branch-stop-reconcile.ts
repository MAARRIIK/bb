import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  AgentTeamStateError,
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  closeAgentTeamControllerBranchFailedScopeInTransaction,
  events,
  findAgentTeamControllerBranchReviewNativeFailure,
  findAgentTeamControllerBranchReviewStopOperation,
  getActiveStoredTurnId,
  getStoredTurnCompletionForProviderSession,
  getThread,
  getThreadRunDispatch,
  hasRootStoredTurnStarted,
  queuedTaskRuns,
  queuedThreadMessages,
  readThreadRunState,
  reconcileAgentTeamControllerBranchReviewStopInTransaction,
  recordAgentTeamControllerBranchReviewNativeFailureIntentInTransaction,
  threadRunDispatches,
  writeThreadLifecycleStateInTransaction,
  type DbTransaction,
} from "@bb/db";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { defineItemSweep } from "../system/item-sweep.js";
import { sameThreadStopOwner } from "../threads/thread-stop-owner.js";
import { captureAgentTeamBranchStopCommand } from "./agent-team-branch-stop-command.js";
import { retryAgentTeamBranchStop } from "./agent-team-branch-stop-retry.js";
import { dispatchAgentTeamContinuations } from "./agent-team-continuations.js";
import { requestAgentTeamGraphMaterialization } from "./agent-team-graph-materialize.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { projectAgentTeamChatLaunchStatus } from "./agent-team-chat-status.js";

type KnownStop = Extract<ReturnType<typeof findAgentTeamControllerBranchReviewStopOperation>, { kind: "known" }>;

function releaseCoreCompletion(tx: DbTransaction, operation: KnownStop, now: number): boolean {
  const thread = getThread(tx, operation.threadId);
  const stored = readThreadRunState(tx, operation.threadId);
  const nativeFailure = findAgentTeamControllerBranchReviewNativeFailure(tx, { stopOperationId: operation.receipt.stopOperationId });
  const owner = stored.stop?.owner;
  if (thread === null || owner?.purpose !== "graph-branch-review" || owner.operationId !== operation.receipt.stopOperationId)
    return false;
  const captured = captureAgentTeamBranchStopCommand(tx, { threadId: thread.id, owner, now });
  if (captured === null || operation.receipt.settlement === null || stored.stop?.ackedAt == null ||
    stored.requests.length !== 0 || getActiveStoredTurnId(tx, thread.id) !== null ||
    !["active", "stopping", "idle", "pending"].includes(thread.status) &&
      !(thread.status === "error" && nativeFailure.kind === "native-failed"))
    return false;
  const receipt = operation.receipt;
  const run = tx.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, receipt.queuedMessageId)).get();
  if (run === undefined || run.originalRequestId !== receipt.originalRequestId || run.requestId !== receipt.currentRequestId ||
    run.providerId !== receipt.providerId || run.providerSessionId !== receipt.providerSessionId ||
    run.threadId !== thread.id || stored.heldCompletion !== null && stored.heldCompletion.turnId !== run.turnId)
    return false;
  if (tx.select({ id: queuedThreadMessages.id }).from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.threadId, thread.id)).limit(1).get() !== undefined ||
    tx.select({ id: threadRunDispatches.requestId }).from(threadRunDispatches)
      .where(and(eq(threadRunDispatches.threadId, thread.id), eq(threadRunDispatches.state, "uncertain"))).limit(1).get() !== undefined ||
    tx.select({ id: queuedTaskRuns.queuedMessageId }).from(queuedTaskRuns)
      .where(and(eq(queuedTaskRuns.threadId, thread.id), notInArray(queuedTaskRuns.state, ["succeeded", "failed", "cancelled"])))
      .limit(1).get() !== undefined)
    return false;
  if (run.turnId === null) {
    const dispatch = getThreadRunDispatch(tx, { threadId: thread.id, requestId: receipt.currentRequestId });
    const accepted = tx.select({ id: events.id }).from(events).where(and(
      eq(events.threadId, thread.id), eq(events.type, "turn/input/accepted"),
      eq(events.providerId, receipt.providerId),
      receipt.providerSessionId === null ? isNull(events.providerSessionId) : eq(events.providerSessionId, receipt.providerSessionId),
      sql`json_extract(${events.data}, '$.clientRequestId') = ${receipt.currentRequestId}`,
    )).limit(1).get();
    if (!["failed", "cancelled"].includes(run.state) || dispatch?.state !== "not-started" || accepted !== undefined)
      return false;
  } else {
    const completed = getStoredTurnCompletionForProviderSession(tx, {
      threadId: thread.id, turnId: run.turnId,
      source: { providerId: receipt.providerId, providerSessionId: receipt.providerSessionId },
    });
    if (completed === null || !hasRootStoredTurnStarted(tx, { threadId: thread.id, turnId: run.turnId }))
      return false;
    let value: unknown;
    try { value = JSON.parse(completed.data); } catch { return false; }
    const terminal = z.object({ status: z.enum(["completed", "interrupted", "failed"]) }).safeParse(value);
    if (!terminal.success ||
      !(run.state === "succeeded" && terminal.data.status === "completed" ||
        run.state === "cancelled" && terminal.data.status === "interrupted" ||
        run.state === "failed" && terminal.data.status === "failed" && nativeFailure.kind === "native-failed" &&
          nativeFailure.obligations.stopAcknowledgement === "recorded") ||
      stored.heldCompletion !== null && stored.heldCompletion.status !== terminal.data.status)
      return false;
  }
  const written = writeThreadLifecycleStateInTransaction(tx, {
    threadId: thread.id, expectedStatus: thread.status, previous: stored,
    next: { ...stored, status: run.state === "failed" ? "error" : "idle", heldCompletion: null },
  });
  if (written.kind !== "written")
    throw new AgentTeamStateError("conflict", "Branch Stop completion lost its exact core state");
  return true;
}

export function reconcileAgentTeamBranchStopInTransaction(
  tx: DbTransaction,
  args: { stopOperationId: string; now: number },
) {
  const operation = findAgentTeamControllerBranchReviewStopOperation(tx, args);
  if (operation.kind !== "known") return { kind: "unavailable" as const };
  const nativeFailure = findAgentTeamControllerBranchReviewNativeFailure(tx, args);
  if (nativeFailure.kind === "native-failed") {
    const intent = recordAgentTeamControllerBranchReviewNativeFailureIntentInTransaction(tx, {
      ...args, expectedFailureProofHash: nativeFailure.proofHash,
    });
    if (intent.kind !== "recorded" && intent.kind !== "duplicate") return { kind: "pending" as const };
    const stored = readThreadRunState(tx, operation.threadId);
    const released = stored.heldCompletion !== null && releaseCoreCompletion(tx, operation, args.now);
    return { kind: "native-failed" as const, threadId: operation.threadId,
      changed: intent.kind === "recorded" || released, proofHash: nativeFailure.proofHash };
  }
  const review = tx.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, operation.reviewDecisionId)).get();
  const owner = readThreadRunState(tx, operation.threadId).stop?.owner;
  if (review?.capacityState === "held" && owner?.purpose === "graph-branch-review" &&
    owner.operationId === args.stopOperationId && !releaseCoreCompletion(tx, operation, args.now))
    return { kind: "pending" as const };
  const result = reconcileAgentTeamControllerBranchReviewStopInTransaction(tx, args);
  if (result.kind !== "settled" && result.kind !== "already-settled") return { kind: result.kind };
  const stored = readThreadRunState(tx, result.target.threadId);
  const thread = getThread(tx, result.target.threadId);
  if (thread !== null && stored.stop !== null &&
    sameThreadStopOwner(stored.stop.owner, result.target.expectedCoreOwner)) {
    if (stored.stop.ackedAt === null || stored.heldCompletion !== null || stored.requests.length !== 0)
      throw new AgentTeamStateError("conflict", "Settled branch Stop still owns physical core work");
    const written = writeThreadLifecycleStateInTransaction(tx, {
      threadId: thread.id, expectedStatus: thread.status, previous: stored,
      next: { ...stored, status: thread.status, stop: null },
    });
    if (written.kind !== "written")
      throw new AgentTeamStateError("conflict", "Settled branch Stop lost its owned marker");
  }
  const closed = closeAgentTeamControllerBranchFailedScopeInTransaction(tx, {
    scopeId: operation.receipt.scopeId,
    operationId: `branch-failed:${operation.receipt.scopeId}`,
    now: args.now,
  });
  return { ...result, closed };
}

export function reconcileAgentTeamBranchStop(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: { stopOperationId: string; now: number },
): void {
  const result = deps.db.transaction((tx) => {
    const result = reconcileAgentTeamBranchStopInTransaction(tx, args);
    if ((result.kind === "settled" || result.kind === "already-settled") &&
      (result.closed.kind === "closed" || result.closed.kind === "already-closed") && result.closed.launchId !== null)
      projectAgentTeamChatLaunchStatus(tx, deps.hub, result.closed.launchId);
    return result;
  }, { behavior: "immediate" });
  if (result.kind === "native-failed") {
    if (result.changed) deps.hub.notifyThread(result.threadId, ["status-changed", "queue-changed"]);
    return;
  }
  if (result.kind !== "settled" && result.kind !== "already-settled") return;
  deps.hub.notifyThread(result.target.threadId, ["status-changed", "queue-changed"]);
  if (result.closed.kind === "closed" || result.closed.kind === "already-closed") {
    deps.hub.notifyThread(result.closed.originThreadId, ["status-changed", "queue-changed"]);
    requestQueuedMessageDispatch(deps, { kind: "thread-ready", threadId: result.closed.originThreadId });
    return;
  }
  if (result.decisionIds.length > 0) requestAgentTeamGraphMaterialization(deps);
  dispatchAgentTeamContinuations(deps, result.wakeThreadIds);
}

export function agentTeamBranchStopRecoverySweep(deps: LoggedPendingInteractionWorkSessionDeps) {
  return defineItemSweep({
    name: "agent-team-branch-stop-recovery",
    concurrency: 1,
    list: () => deps.db.select({
      stopOperationId: sql<string>`json_extract(${agentTeamGraphDecisions.admissionLease}, '$.stop.stopOperationId')`,
    }).from(agentTeamGraphDecisions)
      .innerJoin(agentTeamGraphScopes, eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId))
      .where(and(isNull(agentTeamGraphScopes.closedAt),
        sql`json_extract(${agentTeamGraphDecisions.admissionLease}, '$.stop.stopOperationId') IS NOT NULL`)).all(),
    key: (entry) => entry.stopOperationId,
    process: (entry) => {
      try {
const now = Date.now();
        reconcileAgentTeamBranchStop(deps, { ...entry, now });
        retryAgentTeamBranchStop(deps, { ...entry, now });
      } catch (error) {
        if (error instanceof AgentTeamStateError && (error.code === "stopped" || error.code === "not_found"))
          return;
        throw error;
      }
    },
  });
}
