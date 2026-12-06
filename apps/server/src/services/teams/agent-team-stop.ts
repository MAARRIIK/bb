import {
  cancelAgentTeamTaskTreeInTransaction,
  getAgentTeamExecutionStop,
  getAgentTeamChatLaunchByRootTask,
  getAgentTeamChatLaunchByRequest,
  getAgentTeamTask,
  closeAgentTeamChatLaunchInTransaction,
  settleAgentTeamChatLaunchInTransaction,
  getEnvironment,
  getThread,
  listPendingAgentTeamExecutionStops,
  type DbTransaction,
} from "@bb/db";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { NotificationBuffer } from "../lib/notification-buffer.js";
import { defineItemSweep } from "../system/item-sweep.js";
import {
  finalizeStoppedThreadInTransaction,
  finishThreadStopRequest,
  requestThreadStopInTransaction,
  stopThreadForCurrentState,
} from "../threads/thread-lifecycle.js";
import { isCurrentProviderSession } from "../../internal/provider-session.js";
import {
  dispatchAgentTeamContinuations,
  reconcileAgentTeamTaskCancellationsInTransaction,
} from "./agent-team-continuations.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";

import { getAgentTeamThreadOwner } from "./agent-team-thread-ownership.js";
import { projectAgentTeamChatLaunchStatus } from "./agent-team-chat-status.js";

type StopDeps = LoggedPendingInteractionWorkSessionDeps;
type StopReceipt = ReturnType<
  typeof cancelAgentTeamTaskTreeInTransaction
>["executions"][number];
type PreparedStop = ReturnType<typeof requestThreadStopInTransaction>;

function prepareStop(
  deps: StopDeps,
  tx: DbTransaction,
  notifications: NotificationBuffer,
  receipt: StopReceipt,
): PreparedStop | null {
  if (
    receipt.stopSettledAt !== null ||
    receipt.stopRequestedAt === null ||
    receipt.stopProviderId === null
  )
    return null;
  const thread = getThread(tx, receipt.threadId);
  if (
    thread === null ||
    !isCurrentProviderSession(thread, {
      providerId: receipt.stopProviderId,
      providerSessionId: receipt.stopProviderSessionId,
    })
  )
    return null;
  const scoped = { ...deps, db: tx, hub: notifications };
  if (thread.status === "pending" && thread.providerSessionId === null) {
    return {
      abandonedProvider: false,
      cancelHostId: null,
      environmentId: thread.environmentId,
      finalized: true,
      outcomes: [
        finalizeStoppedThreadInTransaction(scoped, {
          threadId: thread.id,
          fence: true,
          providerCheckpointId: null,
        }),
      ],
    };
  }
  return requestThreadStopInTransaction(scoped, thread.id);
}

async function attemptRuntimeStop(
  deps: StopDeps,
  executionId: string,
): Promise<void> {
  const receipt = getAgentTeamExecutionStop(deps.db, executionId);
  if (
    receipt === null ||
    receipt.stopRequestedAt === null ||
    receipt.stopSettledAt !== null
  )
    return;
  if (receipt.stopProviderId === null)
    throw new ApiError(
      409,
      "agent_team_stop_unavailable",
      "Stop target has no captured provider",
    );
  const thread = getThread(deps.db, receipt.threadId);
  const expectedSource = {
    providerId: receipt.stopProviderId,
    providerSessionId: receipt.stopProviderSessionId,
  };
  if (thread === null || !isCurrentProviderSession(thread, expectedSource)) {
    throw new ApiError(
      409,
      "agent_team_stop_unavailable",
      "Stop target provider session is unavailable",
    );
  }
  const notifications = new NotificationBuffer();
  const prepared = deps.db.transaction(
    (tx) => prepareStop(deps, tx, notifications, receipt),
    { behavior: "immediate" },
  );
  notifications.flushInto(deps.hub);
  if (prepared === null) {
    if (
      getAgentTeamExecutionStop(deps.db, executionId)?.stopSettledAt == null
    ) {
      throw new ApiError(
        409,
        "agent_team_stop_unconfirmed",
        "Runtime Stop remains unconfirmed",
      );
    }
    return;
  }
  await finishThreadStopRequest(deps, {
    threadId: receipt.threadId,
    result: prepared,
    skipSendStop: true,
  });
  const afterPreparation = getAgentTeamExecutionStop(deps.db, executionId);
  if (afterPreparation === null)
    throw new ApiError(
      409,
      "agent_team_stop_unavailable",
      "Stop target is unavailable",
    );
  if (afterPreparation.stopSettledAt !== null) return;
  const current = getThread(deps.db, receipt.threadId);
  if (current === null)
    throw new ApiError(
      409,
      "agent_team_stop_unavailable",
      "Stop target is unavailable",
    );
  await stopThreadForCurrentState(
    deps,
    current,
    current.environmentId === null
      ? null
      : getEnvironment(deps.db, current.environmentId),
    { requireStopped: true, expectedSource },
  );
  if (getAgentTeamExecutionStop(deps.db, executionId)?.stopSettledAt == null) {
    throw new ApiError(
      409,
      "agent_team_stop_unconfirmed",
      "Runtime Stop remains unconfirmed",
    );
  }
}

function resumeAfterCancellation(
  deps: StopDeps,
  taskIds: readonly string[],
): void {
  try {
    const reconciled = deps.db.transaction(
      (tx) => {
        const wake = reconcileAgentTeamTaskCancellationsInTransaction(
          tx,
          taskIds,
        );
        const origins = new Set<string>();
        const requests = new Set(
          taskIds.flatMap((taskId) => {
            const task = getAgentTeamTask(tx, taskId);
            return task === null ? [] : [task.requestId];
          }),
        );
        for (const requestId of requests) {
          const launch = getAgentTeamChatLaunchByRequest(tx, requestId);
          if (launch === null) continue;
          const settled = settleAgentTeamChatLaunchInTransaction(tx, {
            launchId: launch.id,
            now: Date.now(),
          });
          projectAgentTeamChatLaunchStatus(tx, deps.hub, launch.id);
          if (settled?.kind === "settled" && settled.created)
            origins.add(settled.originThreadId);
        }
        return { wake, origins: [...origins] };
      },
      { behavior: "immediate" },
    );
    dispatchAgentTeamContinuations(deps, reconciled.wake);
    for (const threadId of reconciled.origins) {
      deps.hub.notifyThread(threadId, ["queue-changed"]);
      requestQueuedMessageDispatch(deps, { kind: "thread-ready", threadId });
    }
  } catch {
    deps.logger.warn(
      { taskIds },
      "Team cancellation continuation needs persisted recovery",
    );
  }
}

export async function resumeAgentTeamExecutionStop(
  deps: StopDeps,
  executionId: string,
): Promise<void> {
  await attemptRuntimeStop(deps, executionId);
  const receipt = getAgentTeamExecutionStop(deps.db, executionId);
  if (receipt?.stopSettledAt != null)
    resumeAfterCancellation(deps, [receipt.taskId]);
}

function describeStop(deps: Pick<StopDeps, "db">, executionId: string) {
  const receipt = getAgentTeamExecutionStop(deps.db, executionId);
  if (receipt === null)
    throw new ApiError(
      404,
      "agent_team_execution_not_found",
      "Team execution not found",
    );
  const thread = getThread(deps.db, receipt.threadId);
  const available =
    thread !== null &&
    receipt.stopProviderId !== null &&
    isCurrentProviderSession(thread, {
      providerId: receipt.stopProviderId,
      providerSessionId: receipt.stopProviderSessionId,
    });
  return {
    executionId: receipt.id,
    threadId: receipt.threadId,
    requestedAt: receipt.stopRequestedAt,
    settledAt: receipt.stopSettledAt,
    outcome: receipt.stopOutcome,
    status:
      receipt.stopSettledAt !== null
        ? ("settled" as const)
        : available
          ? ("pending" as const)
          : ("unavailable" as const),
  };
}

async function stopResolvedAgentTeamTaskTree(
  deps: StopDeps,
  resolveTarget: (tx: DbTransaction) => {
    taskId: string;
    expectedGeneration: number;
  },
) {
  const notifications = new NotificationBuffer();
  const prepared: { threadId: string; result: PreparedStop }[] = [];
  const cancelled = deps.db.transaction(
    (tx) => {
      const args = resolveTarget(tx);
      return cancelAgentTeamTaskTreeInTransaction(tx, {
        ...args,
        beforeCommit: ({ tx, executions }) => {
          const launch = getAgentTeamChatLaunchByRootTask(tx, args.taskId);
          if (launch !== null) {
            closeAgentTeamChatLaunchInTransaction(tx, {
              launchId: launch.id,
              reason: "stop",
              now: Date.now(),
            });
            projectAgentTeamChatLaunchStatus(tx, deps.hub, launch.id);
          }
          for (const execution of executions) {
            const result = prepareStop(deps, tx, notifications, execution);
            if (result !== null)
              prepared.push({ threadId: execution.threadId, result });
          }
        },
      });
    },
    { behavior: "immediate" },
  );
  notifications.flushInto(deps.hub);
  for (const execution of cancelled.executions)
    deps.hub.notifyThread(execution.threadId, ["queue-changed"]);
  resumeAfterCancellation(deps, cancelled.taskIds);
  for (const entry of prepared)
    await finishThreadStopRequest(deps, { ...entry, skipSendStop: true });
  const pending = cancelled.executions.values();
  await Promise.all(
    Array.from(
      { length: Math.min(4, cancelled.executions.length) },
      async () => {
        for (const execution of pending) {
          try {
            await resumeAgentTeamExecutionStop(deps, execution.id);
          } catch {
            deps.logger.warn(
              { executionId: execution.id },
              "Team execution stop remains unconfirmed",
            );
          }
        }
      },
    ),
  );
  return {
    taskIds: cancelled.taskIds,
    executions: cancelled.executions.map((execution) =>
      describeStop(deps, execution.id),
    ),
  };
}

export function stopAgentTeamTaskTree(
  deps: StopDeps,
  args: { taskId: string; expectedGeneration: number },
) {
  return stopResolvedAgentTeamTaskTree(deps, () => args);
}

export function stopAgentTeamControllerThread(
  deps: StopDeps,
  args: { threadId: string },
) {
  return stopResolvedAgentTeamTaskTree(deps, (tx) => {
    const owner = getAgentTeamThreadOwner(tx, args.threadId);
    if (
      owner?.kind !== "graph-control" ||
      owner.scope.graphVersion !== 2 ||
      owner.scope.controlThreadId !== args.threadId ||
      owner.scope.ownerTaskId !== owner.task.id ||
      owner.scope.requestId !== owner.request.id ||
      owner.task.parentTaskId !== null
    )
      throw new ApiError(
        409,
        "agent_team_controller_stop_target_changed",
        "Stop requires the persisted compiler controller owner",
      );
    const sameGeneration =
      owner.task.generation === owner.scope.ownerGeneration &&
      owner.request.generation === owner.scope.requestGeneration;
    const cancelledGeneration =
      owner.task.status === "cancelled" &&
      owner.request.status === "cancelled" &&
      owner.task.generation === owner.scope.ownerGeneration + 1 &&
      owner.request.generation === owner.scope.requestGeneration + 1;
    if (!sameGeneration && !cancelledGeneration)
      throw new ApiError(
        409,
        "agent_team_controller_stop_target_changed",
        "The controller Stop target no longer owns its accepted generations",
      );
    return {
      taskId: owner.scope.ownerTaskId,
      expectedGeneration: owner.scope.ownerGeneration,
    };
  });
}

export function agentTeamStopRecoverySweep(deps: StopDeps) {
  return defineItemSweep({
    name: "agent-team-stop-recovery",
    concurrency: 4,
    list: ({ excludedKeys }) =>
      listPendingAgentTeamExecutionStops(deps.db, {
        limit: 128,
        excludeExecutionIds: [...excludedKeys],
      }),
    key: (receipt) => receipt.id,
    process: (receipt) => resumeAgentTeamExecutionStop(deps, receipt.id),
  });
}
