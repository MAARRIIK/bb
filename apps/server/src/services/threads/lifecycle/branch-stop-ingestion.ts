import {
  getActiveStoredTurnId,
  getAgentTeamControllerBranchReviewStopCommandTarget,
  getAgentTeamGraphScope,
  getEnvironment,
  getThread,
  readThreadRunState,
  writeThreadLifecycleStateInTransaction,
  type DbTransaction,
  type ThreadStopOwner,
  type ThreadTurnRequestState,
} from "@bb/db";
import { threadScope } from "@bb/domain";
import { COMPETING_TURN_ERROR_CODE } from "@bb/host-daemon-contract";
import { sameThreadStopOwner } from "../thread-stop-owner.js";
import { appendThreadEventInTransaction } from "../thread-events.js";
import type { ThreadLifecycleInput, ThreadLifecycleState } from "./machine.js";

type BranchOwner = Extract<ThreadStopOwner, { purpose: "graph-branch-review" }>;

type CurrentCommandTarget = Extract<
  ReturnType<typeof getAgentTeamControllerBranchReviewStopCommandTarget>,
  { kind: "current" }
>["target"];

export interface BranchStopIngestionTarget {
  readonly stopOperationId: string;
  readonly threadId: string;
  readonly expectedCoreOwner: {
    readonly operationId: string;
    readonly branchOwnerHash: string;
  };
  readonly placement: {
    readonly environmentId: string;
    readonly hostId: string;
  };
  readonly receipt: {
    readonly currentRequestId: string;
    readonly originalRequestId: string;
    readonly providerId: string;
    readonly providerSessionId: string | null;
  };
}

export type BranchStopIngestionHold =
  | "stale-redelivery-owner-path"
  | "thread-start-owner-path"
  | "refusal-escalation-owner-path";

export type BranchStopIngestionOutcome =
  | {
      kind: "ignored";
      reason:
        | "unsupported-input"
        | "target-not-current"
        | "owner-mismatch"
        | "thread-mismatch"
        | "foreign-request"
        | "no-pending-request"
        | "placement-mismatch";
    }
  | {
      kind: "unchanged";
      requestId: string;
      hold: BranchStopIngestionHold | null;
    }
  | {
      kind: "recorded";
      requestId: string;
      change: "accepted" | "unconfirmed" | "removed";
      rejectedEventSequence: number | null;
      hold: BranchStopIngestionHold | null;
    };

interface RequestPlan {
  next: ThreadTurnRequestState | null;
  rejected: { reason: string; message: string } | null;
  hold: BranchStopIngestionHold | null;
  changed: boolean;
}

function planRequestTransport(
  request: ThreadTurnRequestState,
  input: Extract<ThreadLifecycleInput, { type: "request.accepted" | "request.answered" }>,
  activeTurnId: string | null,
): RequestPlan {
  const keep: RequestPlan = { next: request, rejected: null, hold: null, changed: false };
  if (request.kind === "thread-start") {
    return { ...keep, hold: "thread-start-owner-path" };
  }
  if (input.type === "request.accepted") {
    if (request.phase === "unconfirmed") {
      return { ...keep, next: null, changed: true };
    }
    if (request.phase === "accepted") return keep;
    return { ...keep, next: { ...request, phase: "accepted" }, changed: true };
  }
  const { answer } = input;
  if (request.phase === "accepted" && answer.kind !== "accepted") {
    return { ...keep, next: null, changed: true };
  }
  switch (answer.kind) {
    case "accepted":
      return { ...keep, next: null, changed: true };
    case "unconfirmed":
    case "lost": {
      const joins =
        answer.kind === "lost" &&
        request.kind === "new-turn" &&
        answer.joinsRunningTurn &&
        activeTurnId !== null;
      const kind = joins ? "steer" : request.kind;
      if (request.phase === "unconfirmed" && kind === request.kind) return keep;
      return { ...keep, next: { ...request, kind, phase: "unconfirmed" }, changed: true };
    }
    case "stale":
      return { ...keep, hold: "stale-redelivery-owner-path" };
    case "refused": {
      const competingKeepsRunning =
        answer.code === COMPETING_TURN_ERROR_CODE && activeTurnId !== null;
      const escalates = !answer.expectedTurnCompleted && !competingKeepsRunning;
      return {
        next: null,
        rejected: { reason: answer.code, message: answer.message },
        hold: escalates ? "refusal-escalation-owner-path" : null,
        changed: true,
      };
    }
  }
}

export function ingestBranchStopTransportInTransaction(
  db: DbTransaction,
  args: {
    threadId: string;
    owner: BranchOwner;
    input: ThreadLifecycleInput;
    target: BranchStopIngestionTarget;
  },
): BranchStopIngestionOutcome {
  const { input, owner, target, threadId } = args;
  if (input.type !== "request.accepted" && input.type !== "request.answered") {
    return { kind: "ignored", reason: "unsupported-input" };
  }
  if (target.threadId !== threadId) return { kind: "ignored", reason: "thread-mismatch" };
  if (
    owner.operationId !== target.stopOperationId ||
    target.expectedCoreOwner.operationId !== owner.operationId ||
    target.expectedCoreOwner.branchOwnerHash !== owner.branchOwnerHash
  ) {
    return { kind: "ignored", reason: "owner-mismatch" };
  }
  if (input.requestId !== target.receipt.currentRequestId) {
    return { kind: "ignored", reason: "foreign-request" };
  }
  const thread = getThread(db, threadId);
  if (
    thread === null ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.providerId !== target.receipt.providerId ||
    thread.providerSessionId !== target.receipt.providerSessionId
  ) {
    return { kind: "ignored", reason: "thread-mismatch" };
  }
  const stored = readThreadRunState(db, threadId);
  if (stored.stop === null || !sameThreadStopOwner(stored.stop.owner, owner)) {
    return { kind: "ignored", reason: "owner-mismatch" };
  }
  const request = stored.requests.find((entry) => entry.requestId === input.requestId);
  if (request === undefined) return { kind: "ignored", reason: "no-pending-request" };
  const environment = thread.environmentId === null ? null : getEnvironment(db, thread.environmentId);
  if (
    environment === null ||
    environment.id !== target.placement.environmentId ||
    environment.hostId !== target.placement.hostId ||
    environment.hostId !== request.hostId
  ) {
    return { kind: "ignored", reason: "placement-mismatch" };
  }
  const plan = planRequestTransport(request, input, getActiveStoredTurnId(db, threadId));
  if (!plan.changed) return { kind: "unchanged", requestId: request.requestId, hold: plan.hold };
  const requests = stored.requests.flatMap((entry) =>
    entry.requestId !== request.requestId ? [entry] : plan.next === null ? [] : [plan.next],
  );
  const written = writeThreadLifecycleStateInTransaction(db, {
    expectedStatus: thread.status,
    next: { ...stored, requests, status: thread.status },
    previous: stored,
    threadId,
  });
  if (written.kind === "conflict") {
    throw new Error(`Branch Stop transport ingestion lost its durable request state for ${threadId}`);
  }
  const rejectedEventSequence =
    plan.rejected === null
      ? null
      : appendThreadEventInTransaction(db, {
          threadId,
          environmentId: thread.environmentId,
          type: "client/turn/rejected",
          scope: threadScope(),
          data: {
            requestId: request.requestId,
            reason: plan.rejected.reason,
            message: plan.rejected.message,
          },
        });
  const change =
    plan.next === null ? "removed" : plan.next.phase === "accepted" ? "accepted" : "unconfirmed";
  return { kind: "recorded", requestId: request.requestId, change, rejectedEventSequence, hold: plan.hold };
}

export function recordBranchReviewStopInputInTransaction(args: {
  db: DbTransaction;
  threadId: string;
  owner: BranchOwner;
  input: ThreadLifecycleInput;
  state: ThreadLifecycleState;
}): void {
  if (args.input.type !== "request.accepted" && args.input.type !== "request.answered") return;
  const current = getAgentTeamControllerBranchReviewStopCommandTarget(args.db, {
    stopOperationId: args.owner.operationId,
  });
  if (current.kind !== "current") return;
  const commandTarget: CurrentCommandTarget = current.target;
  const scope = getAgentTeamGraphScope(args.db, commandTarget.receipt.scopeId);
  if (scope === null) return;
  ingestBranchStopTransportInTransaction(args.db, {
    threadId: args.threadId,
    owner: args.owner,
    input: args.input,
    target: {
      stopOperationId: commandTarget.stopOperationId,
      threadId: commandTarget.threadId,
      expectedCoreOwner: commandTarget.expectedCoreOwner,
      placement: { environmentId: scope.originEnvironmentId, hostId: scope.originHostId },
      receipt: commandTarget.receipt,
    },
  });
}
