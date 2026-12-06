import {
  AgentTeamStateError,
  enqueueAgentTeamContinuationInTransaction,
  listAgentTeamYieldsWaitingForTask,
  type DbTransaction,
} from "@bb/db";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";

type ReconciliationMode = "event" | "recovery";

export function reconcileAgentTeamYieldsInTransaction(
  tx: DbTransaction,
  yieldInputIds: readonly string[],
  mode: ReconciliationMode,
): string[] {
  const wake = new Set<string>();
  for (const yieldInputId of new Set(yieldInputIds)) {
    try {
      const continuation = enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId,
      });
      if (continuation !== null) wake.add(continuation.execution.threadId);
    } catch (error) {
      if (
        mode === "event" &&
        error instanceof AgentTeamStateError &&
        (error.code === "stopped" || error.code === "not_found")
      )
        continue;
      throw error;
    }
  }
  return [...wake];
}

export function reconcileAgentTeamTaskCancellationsInTransaction(
  tx: DbTransaction,
  taskIds: readonly string[],
): string[] {
  return reconcileAgentTeamYieldsInTransaction(
    tx,
    taskIds.flatMap((taskId) => listAgentTeamYieldsWaitingForTask(tx, taskId)),
    "event",
  );
}

export function dispatchAgentTeamContinuations(
  deps: LoggedPendingInteractionWorkSessionDeps,
  threadIds: readonly string[],
): void {
  for (const threadId of new Set(threadIds)) {
    deps.hub.notifyThread(threadId, ["queue-changed"]);
    requestQueuedMessageDispatch(deps, { kind: "thread-ready", threadId });
  }
}
