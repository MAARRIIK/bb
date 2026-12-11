import {
  findAgentTeamControllerBranchReviewStopOperation,
  getAgentTeamControllerBranchReviewNativeFailureSettlementTarget,
  getThread,
  readThreadRunState,
  writeThreadLifecycleStateInTransaction,
} from "@bb/db";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { LIVE_DAEMON_COMMAND_TIMEOUT_MS, startLiveHostCommand } from "../hosts/live-command.js";
import { sameThreadStopOwner } from "../threads/thread-stop-owner.js";
import { captureAgentTeamBranchStopCommand } from "./agent-team-branch-stop-command.js";

const BRANCH_STOP_RETRY_COOLDOWN_MS = 60_000;
const inFlightBranchStops = new Set<string>();

type CapturedBranchStop = NonNullable<ReturnType<typeof captureAgentTeamBranchStopCommand>>;

export type AgentTeamBranchStopDispatchResult =
  | { kind: "started"; executionId: string }
  | { kind: "in-flight" };

export function dispatchAgentTeamBranchStopCommand(
  deps: LoggedPendingInteractionWorkSessionDeps,
  captured: CapturedBranchStop,
): AgentTeamBranchStopDispatchResult {
  const executionId = captured.execution.id;
  if (inFlightBranchStops.has(executionId)) return { kind: "in-flight" };
  inFlightBranchStops.add(executionId);
  try {
    startLiveHostCommand(deps, {
      ...captured,
      execution: captured.execution,
      timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
      onError: ({ error }) => deps.logger.warn(
        { err: error, threadId: captured.command.threadId },
        "Branch Stop recovery needs another retry",
      ),
      onSettled: () => { inFlightBranchStops.delete(executionId); },
    });
  } catch (error) {
    inFlightBranchStops.delete(executionId);
    throw error;
  }
  return { kind: "started", executionId };
}

export type AgentTeamBranchStopRetryResult =
  | { kind: "dispatched"; executionId: string; threadId: string }
  | { kind: "not-current" }
  | { kind: "duplicate" };

export function retryAgentTeamBranchStop(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: { stopOperationId: string; now: number },
): AgentTeamBranchStopRetryResult {
  if (inFlightBranchStops.has(args.stopOperationId)) return { kind: "duplicate" };
  const claimed = deps.db.transaction((tx) => {
    const operation = findAgentTeamControllerBranchReviewStopOperation(tx, args);
    if (operation.kind !== "known") return { kind: "not-current" as const };
    const nativeAckOwed = getAgentTeamControllerBranchReviewNativeFailureSettlementTarget(tx, args).kind === "settlement-only";
    if (operation.receipt.settlement !== null && !nativeAckOwed) return { kind: "not-current" as const };
    const thread = getThread(tx, operation.threadId);
    const previous = readThreadRunState(tx, operation.threadId);
    const marker = previous.stop;
    const owner = marker?.owner;
    if (thread === null || marker === null ||
      owner?.purpose !== "graph-branch-review" || owner.operationId !== args.stopOperationId ||
      marker.reason !== "manual-stop" || marker.ackedAt !== null && !nativeAckOwed ||
      !Number.isSafeInteger(args.now) || args.now < marker.requestedAt)
      return { kind: "not-current" as const };
    if (marker.sentAt !== null && args.now - marker.sentAt < BRANCH_STOP_RETRY_COOLDOWN_MS)
      return { kind: "duplicate" as const };
    const captured = captureAgentTeamBranchStopCommand(tx, {
      threadId: thread.id,
      owner,
      now: args.now,
    });
    if (captured === null || captured.execution.id !== args.stopOperationId ||
      !sameThreadStopOwner(marker.owner, captured.execution.threadStopOwner ?? null))
      return { kind: "not-current" as const };
    const written = writeThreadLifecycleStateInTransaction(tx, {
      threadId: thread.id,
      expectedStatus: thread.status,
      previous,
      next: { ...previous, status: thread.status, stop: { ...marker, sentAt: args.now } },
    });
    if (written.kind !== "written") return { kind: "not-current" as const };
    return { kind: "claimed" as const, captured, threadId: thread.id };
  }, { behavior: "immediate" });

  if (claimed.kind !== "claimed") return claimed;
  const dispatched = dispatchAgentTeamBranchStopCommand(deps, claimed.captured);
  if (dispatched.kind !== "started") return { kind: "duplicate" };
  return { kind: "dispatched", executionId: dispatched.executionId, threadId: claimed.threadId };
}
