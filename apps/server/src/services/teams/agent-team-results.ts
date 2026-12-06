import { z } from "zod";
import {
  AgentTeamStateError,
  enqueueAgentTeamContinuationInTransaction,
  getAgentTeamResultByInput,
  getAgentTeamTurnFinalMessage,
  listAgentTeamInputsNeedingReconciliation,
  listAgentTeamTerminalInputsForThread,
  normalizeAgentTeamResultOutput,
  recordAgentTeamResultInTransaction,
  type DbTransaction,
} from "@bb/db";
import {
  clientTurnRequestIdSchema,
  parseStoredThreadEvent,
  turnScope,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { defineItemSweep } from "../system/item-sweep.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";

type TerminalInput = ReturnType<
  typeof listAgentTeamTerminalInputsForThread
>[number];

function reconcileInput(tx: DbTransaction, entry: TerminalInput): string[] {
  const { input, run } = entry;
  if (getAgentTeamResultByInput(tx, input.id) !== null) return [];
  if (
    run.requestId === null ||
    run.providerId === null ||
    (run.state !== "succeeded" &&
      run.state !== "failed" &&
      run.state !== "cancelled")
  )
    return [];
  const source = {
    providerId: run.providerId,
    providerSessionId: run.providerSessionId,
  };
  const message =
    run.turnId === null
      ? null
      : getAgentTeamTurnFinalMessage(tx, {
          threadId: run.threadId,
          turnId: run.turnId,
          source,
        });
  if (
    run.state === "succeeded" &&
    input.yieldRequestedAt === null &&
    message === null
  )
    return [];
  let output = run.failureReason ?? "";
  if (message !== null && run.turnId !== null) {
    const event = parseStoredThreadEvent({
      threadId: run.threadId,
      type: "item/completed",
      scope: turnScope(run.turnId),
      data: z.record(z.string(), z.unknown()).parse(JSON.parse(message.data)),
    });
    if (event.type === "item/completed" && event.item.type === "agentMessage")
      output = event.item.text;
  }
  const recorded = recordAgentTeamResultInTransaction(tx, {
    queuedMessageId: input.queuedMessageId,
    requestId: clientTurnRequestIdSchema.parse(run.requestId),
    turnId: run.turnId,
    source,
    terminalState: run.state,
    outputEventSequence: message?.sequence ?? null,
    ...normalizeAgentTeamResultOutput(output),
  });
  const wake = new Set<string>();
  for (const yieldInputId of recorded.affectedYieldInputIds) {
    const continuation = enqueueAgentTeamContinuationInTransaction(tx, {
      yieldInputId,
    });
    if (continuation !== null) wake.add(continuation.execution.threadId);
  }
  return [...wake];
}

function reconcileCurrentInput(
  tx: DbTransaction,
  entry: TerminalInput,
): string[] {
  try {
    return reconcileInput(tx, entry);
  } catch (error) {
    if (
      error instanceof AgentTeamStateError &&
      (error.code === "stopped" || error.code === "not_found")
    )
      return [];
    throw error;
  }
}

export function reconcileAgentTeamThreadInTransaction(
  tx: DbTransaction,
  threadId: string,
): string[] {
  return [
    ...new Set(
      listAgentTeamTerminalInputsForThread(tx, { threadId }).flatMap((entry) =>
        reconcileCurrentInput(tx, entry),
      ),
    ),
  ];
}

export function agentTeamResultRecoverySweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
) {
  return defineItemSweep({
    name: "agent-team-result-recovery",
    concurrency: 1,
    list: ({ excludedKeys }) =>
      listAgentTeamInputsNeedingReconciliation(deps.db, {
        limit: 128,
        excludeInputIds: [...excludedKeys],
      }),
    key: (entry) => entry.input.id,
    process: (entry) => {
      const wake = deps.db.transaction(
        (tx) => reconcileCurrentInput(tx, entry),
        { behavior: "immediate" },
      );
      for (const threadId of wake) {
        deps.hub.notifyThread(threadId, ["queue-changed"]);
        requestQueuedMessageDispatch(deps, { kind: "thread-ready", threadId });
      }
    },
  });
}
