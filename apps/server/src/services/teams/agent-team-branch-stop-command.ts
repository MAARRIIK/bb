import {
  AgentTeamStateError,
  findAgentTeamControllerBranchReviewStopOperation,
  getAgentTeamControllerBranchReviewNativeFailureSettlementTarget,
  getAgentTeamControllerBranchReviewStopCommandTarget,
  getAgentTeamGraphScope,
  getAgentTeamRequest,
  getEnvironment,
  getThread,
  readThreadRunState,
  recordAgentTeamControllerBranchReviewStopAckInTransaction,
  recordAgentTeamControllerBranchReviewNativeFailureStopAckInTransaction,
  writeThreadLifecycleStateInTransaction,
  type DbQueryConnection,
  type DbTransaction,
  type ThreadStopOwner,
} from "@bb/db";
import { clientTurnRequestIdSchema } from "@bb/domain";
import type { HostDaemonCommand } from "@bb/host-daemon-contract";
import type {
  CommandResultReportForType,
  HostDaemonCommandExecutionRecord,
} from "../../internal/command-result-side-effects.js";
import { buildThreadStopCommand } from "../threads/thread-commands.js";
import { sameThreadStopOwner } from "../threads/thread-stop-owner.js";

type BranchOwner = Extract<ThreadStopOwner, { purpose: "graph-branch-review" }>;
type StopCommand = Extract<HostDaemonCommand, { type: "thread.stop" }>;

function currentBranchStop(
  db: DbQueryConnection,
  args: { threadId: string; owner: BranchOwner },
) {
  const current = getAgentTeamControllerBranchReviewStopCommandTarget(db, {
    stopOperationId: args.owner.operationId,
  });
  const nativeFailure = current.kind === "current" ? null :
    getAgentTeamControllerBranchReviewNativeFailureSettlementTarget(db, { stopOperationId: args.owner.operationId });
  const target = current.kind === "current" ? current.target :
    nativeFailure?.kind === "settlement-only" || nativeFailure?.kind === "already-settled" ? nativeFailure.target : null;
  if (target === null) return null;
  if (target.threadId !== args.threadId || !sameThreadStopOwner(target.expectedCoreOwner, args.owner))
    return null;
  const scope = getAgentTeamGraphScope(db, target.receipt.scopeId);
  const thread = getThread(db, args.threadId);
  const request = scope === null ? null : getAgentTeamRequest(db, scope.requestId);
  const environment = thread?.environmentId == null ? null : getEnvironment(db, thread.environmentId);
  if (scope === null || request === null || thread === null || environment === null ||
    scope.controlThreadId !== thread.id || thread.environmentId !== scope.originEnvironmentId ||
    environment.id !== scope.originEnvironmentId || environment.hostId !== scope.originHostId ||
    request.originEnvironmentId !== scope.originEnvironmentId || request.originHostId !== scope.originHostId ||
    environment.projectId !== request.projectId || environment.status !== "ready" ||
    environment.retireAt !== null || environment.teardownStatus !== null ||
    thread.archivedAt !== null || thread.deletedAt !== null ||
    thread.providerId !== target.source.providerId || thread.providerSessionId !== target.source.providerSessionId)
    return null;
  return { target, environment, nativeFailureProofHash: nativeFailure?.kind === "settlement-only" || nativeFailure?.kind === "already-settled" ? nativeFailure.proofHash : null };
}

export function captureAgentTeamBranchStopCommand(
  db: DbQueryConnection,
  args: { threadId: string; owner: BranchOwner; now: number },
): {
  command: StopCommand;
  execution: HostDaemonCommandExecutionRecord;
  hostId: string;
} | null {
  const current = currentBranchStop(db, args);
  if (current === null || !Number.isSafeInteger(args.now) || args.now < current.target.receipt.requestedAt)
    return null;
  const { target, environment } = current;
  return {
    command: buildThreadStopCommand({
      threadId: target.threadId,
      source: target.source,
      aimedAt: {
        turnId: target.aimedAt.turnId,
        requestIds: clientTurnRequestIdSchema.array().parse(target.aimedAt.requestIds),
      },
      environmentId: environment.id,
      hostId: environment.hostId,
      intent: "interrupt",
    }),
    execution: {
      id: target.stopOperationId,
      hostId: environment.hostId,
      createdAt: args.now,
      threadStopOwner: { ...target.expectedCoreOwner },
    },
    hostId: environment.hostId,
  };
}

export type BranchStopCommandSettlement =
  | { kind: "not-branch" }
  | { kind: "handled"; stopOperationId: string; scopeId: string | null; acked: boolean };

export function settleAgentTeamBranchStopCommandResult(
  tx: DbTransaction,
  args: {
    command: StopCommand;
    execution: HostDaemonCommandExecutionRecord;
    report: CommandResultReportForType<"thread.stop">;
  },
): BranchStopCommandSettlement {
  const { command, execution, report } = args;
  const owner = execution.threadStopOwner;
  const historical = findAgentTeamControllerBranchReviewStopOperation(tx, { stopOperationId: execution.id });
  if (historical.kind === "not-found" && owner?.purpose !== "graph-branch-review")
    return { kind: "not-branch" };
  const operationId = owner?.purpose === "graph-branch-review" ? owner.operationId : execution.id;
  const handled: BranchStopCommandSettlement = {
    kind: "handled", stopOperationId: operationId,
    scopeId: historical.kind === "known" ? historical.receipt.scopeId : null, acked: false,
  };
  if (owner?.purpose !== "graph-branch-review" || execution.id !== owner.operationId ||
    historical.kind !== "known" || historical.threadId !== command.threadId ||
    report.executionId !== execution.id || command.intent !== "interrupt")
    return handled;
  const current = currentBranchStop(tx, { threadId: command.threadId, owner });
  if (current === null) return handled;
  const { target, environment } = current;
  const aimedAt = command.aimedAt;
  if (execution.hostId !== environment.hostId || command.environmentId !== environment.id ||
    execution.createdAt < target.receipt.requestedAt ||
    command.source?.providerId !== target.source.providerId ||
    command.source.providerSessionId !== target.source.providerSessionId ||
    aimedAt === null || aimedAt.turnId !== target.aimedAt.turnId ||
    aimedAt.requestIds.length !== target.aimedAt.requestIds.length ||
    aimedAt.requestIds.some((id, index) => id !== target.aimedAt.requestIds[index]))
    return handled;
  const outcome = report.ok
    ? report.result.activeTurnRetained === true ? null : "runtime-ack"
    : report.errorCode === "unknown_environment" ? "runtime-gone" : null;
  if (outcome === null) return handled;
  const ackArgs = {
    stopOperationId: operationId,
    commandExecutionId: execution.id,
    commandSource: target.source,
    aimedAt: target.aimedAt,
    providerCheckpointId: report.ok ? report.result.providerCheckpointId : null,
    now: report.completedAt,
  };
  const ack = current.nativeFailureProofHash === null
    ? recordAgentTeamControllerBranchReviewStopAckInTransaction(tx, { ...ackArgs, outcome })
    : outcome === "runtime-ack"
      ? recordAgentTeamControllerBranchReviewNativeFailureStopAckInTransaction(tx, {
          ...ackArgs, outcome, expectedFailureProofHash: current.nativeFailureProofHash,
        })
      : { kind: "stale" as const };
  if (ack.kind !== "recorded" && ack.kind !== "duplicate") return handled;
  const stored = readThreadRunState(tx, target.threadId);
  const thread = getThread(tx, target.threadId);
  const marker = stored.stop;
  if (thread === null || marker === null || !sameThreadStopOwner(marker.owner, target.expectedCoreOwner) ||
    marker.requestedAt !== target.receipt.requestedAt || marker.reason !== target.receipt.coreStopMarker.reason)
    throw new AgentTeamStateError("conflict", "Branch Stop ACK lost its captured core operation");
  if (marker.ackedAt === null || current.nativeFailureProofHash !== null && ack.kind === "recorded") {
    const written = writeThreadLifecycleStateInTransaction(tx, {
      threadId: target.threadId, expectedStatus: thread.status, previous: stored,
      next: { ...stored, status: thread.status, stop: { ...marker, ackedAt: report.completedAt } },
    });
    if (written.kind !== "written")
      throw new AgentTeamStateError("conflict", "Branch Stop ACK lost its core marker CAS");
  }
  return { kind: "handled", stopOperationId: operationId, scopeId: target.receipt.scopeId, acked: true };
}
