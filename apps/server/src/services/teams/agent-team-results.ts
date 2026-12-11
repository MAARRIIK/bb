import { eq } from "drizzle-orm";
import { requestAgentTeamGraphMaterialization } from "./agent-team-graph-materialize.js";
import { z } from "zod";
import {
  AgentTeamStateError,
  agentTeamGraphDecisions,
  getAgentTeamGraphScopeByRequest,
  getAgentTeamControllerCurrentReworkDisposition,
  getAgentTeamControllerCurrentAcceptedOutcomeDisposition,
  afterCommit,
  closeAgentTeamChatLaunchInTransaction,
  getAgentTeamChatLaunchByRequest,
  deliverAgentTeamResultToOriginInTransaction,
  getAgentTeamResultByInput,
  getAgentTeamGraphInputDisposition,
  getAgentTeamTurnFinalMessage,
  listAgentTeamInputsNeedingReconciliation,
  listAgentTeamControllerResultsNeedingReview,
  reserveAgentTeamControllerReviewInTransaction,
  listAgentTeamResultsNeedingOriginDelivery,
  listAgentTeamTerminalInputsForThread,
  normalizeAgentTeamResultOutput,
  recordAgentTeamResultInTransaction,
  reconcileAgentTeamControllerInputInTransaction,
  type DbTransaction,
  type DbNotifier,
} from "@bb/db";
import {
  clientTurnRequestIdSchema,
  parseStoredThreadEvent,
  turnScope,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { defineItemSweep } from "../system/item-sweep.js";
import {
  dispatchAgentTeamContinuations,
  reconcileAgentTeamYieldsInTransaction,
} from "./agent-team-continuations.js";
export {
  dispatchAgentTeamContinuations,
  reconcileAgentTeamTaskCancellationsInTransaction,
  reconcileAgentTeamYieldsInTransaction,
} from "./agent-team-continuations.js";
import { requestAgentTeamChatLaunchReconciliation } from "./agent-team-chat-lifecycle.js";

import {
  projectAgentTeamChatLaunchStatus,
  projectAgentTeamChatRequestStatus,
  projectAgentTeamChatThreadStatus,
  projectAgentTeamReworkExhaustedDiagnostic,
  projectAgentTeamAcceptedOutcomeExhaustedDiagnostic,
} from "./agent-team-chat-status.js";

type TerminalInput = ReturnType<
  typeof listAgentTeamTerminalInputsForThread
>[number];
type ReconciliationMode = "event" | "recovery";

function deliverOriginResult(
  tx: DbTransaction,
  resultId: string,
  notifier: DbNotifier | null,
): void {
  const { receipt } = deliverAgentTeamResultToOriginInTransaction(tx, {
    resultId,
  });
  if (
    notifier === null ||
    receipt.status !== "delivered" ||
    receipt.eventSequence === null
  )
    return;
  const sequence = receipt.eventSequence;
  afterCommit(tx, () => {
    notifier.notifyThread(receipt.originThreadId, ["events-appended"], {
      eventTypes: ["system/operation"],
      timelineSequence: sequence,
    });
  });
}

function closeReportedLaunch(
  tx: DbTransaction,
  requestId: string,
  deps: LoggedPendingInteractionWorkSessionDeps | undefined,
): void {
  const launch = getAgentTeamChatLaunchByRequest(tx, requestId);
  if (launch === null) return;
  closeAgentTeamChatLaunchInTransaction(tx, {
    launchId: launch.id,
    reason: "root-report",
    now: Date.now(),
  });
  if (deps !== undefined)
    projectAgentTeamChatLaunchStatus(tx, deps.hub, launch.id);
  if (deps !== undefined)
    afterCommit(tx, () =>
      requestAgentTeamChatLaunchReconciliation(deps, launch.id),
    );
}

function closeExhaustedReworkLaunch(
  tx: DbTransaction,
  entry: TerminalInput,
  notifier: DbNotifier | null,
  deps: LoggedPendingInteractionWorkSessionDeps | undefined,
): void {
  if (entry.task.parentTaskId !== null) return;
  const launch = getAgentTeamChatLaunchByRequest(tx, entry.task.requestId);
  if (
    launch === null ||
    launch.workClosedAt !== null ||
    launch.settledAt !== null
  )
    return;
  const scope = getAgentTeamGraphScopeByRequest(tx, {
    requestId: entry.task.requestId,
    requestGeneration: entry.input.requestGeneration,
  });
  if (
    scope === null ||
    scope.phase !== "blocked" ||
    scope.currentControlInputId !== entry.input.id
  )
    return;
  const decision = tx
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.targetInputId, entry.input.id))
    .get();
  if (
    decision === undefined ||
    decision.scopeId !== scope.id ||
    decision.kind !== "review" ||
    decision.state !== "bound" ||
    decision.capacityState !== "released"
  )
    return;
  if (scope.compilerVersion === "controller-regions-v1" && scope.regionState?.phase === "failed") {
    closeAgentTeamChatLaunchInTransaction(tx, { launchId: launch.id, reason: "launch-failed", now: Date.now() });
    projectAgentTeamChatLaunchStatus(tx, notifier, launch.id);
    if (deps !== undefined) afterCommit(tx, () => requestAgentTeamChatLaunchReconciliation(deps, launch.id));
    return;
  }
  const acceptedDisposition =
    getAgentTeamControllerCurrentAcceptedOutcomeDisposition(tx, scope.id);
  if (acceptedDisposition?.kind === "budget-exhausted") {
    projectAgentTeamAcceptedOutcomeExhaustedDiagnostic(tx, notifier, {
      scopeId: scope.id,
      inputId: entry.input.id,
    });
  } else {
    const disposition = getAgentTeamControllerCurrentReworkDisposition(
      tx,
      scope.id,
    );
    if (disposition?.kind !== "budget-exhausted") return;
    projectAgentTeamReworkExhaustedDiagnostic(tx, notifier, {
      scopeId: scope.id,
      inputId: entry.input.id,
    });
  }
  closeAgentTeamChatLaunchInTransaction(tx, {
    launchId: launch.id,
    reason: "launch-failed",
    now: Date.now(),
  });
  projectAgentTeamChatLaunchStatus(tx, notifier, launch.id);
  if (deps !== undefined)
    afterCommit(tx, () =>
      requestAgentTeamChatLaunchReconciliation(deps, launch.id),
    );
}

function reconcileInput(
  tx: DbTransaction,
  entry: TerminalInput,
  mode: ReconciliationMode,
  originNotifier: DbNotifier | null,
  deps?: LoggedPendingInteractionWorkSessionDeps,
): string[] {
  const { input, run } = entry;
  const controller = reconcileAgentTeamControllerInputInTransaction(tx, {
    inputId: input.id,
    now: Date.now(),
  });
  if (controller.handled) {
    closeExhaustedReworkLaunch(tx, entry, originNotifier, deps);
    if (deps !== undefined && controller.decisionIds.length > 0)
      afterCommit(tx, () => requestAgentTeamGraphMaterialization(deps));
    return controller.wakeThreadIds;
  }
  const existingResult = getAgentTeamResultByInput(tx, input.id);
  if (existingResult !== null) {
    if (entry.task.parentTaskId === null) {
      deliverOriginResult(tx, existingResult.id, originNotifier);
      closeReportedLaunch(tx, entry.task.requestId, deps);
    }
    return [];
  }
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
  if (recorded.result !== null && entry.task.parentTaskId === null) {
    deliverOriginResult(tx, recorded.result.id, originNotifier);
    closeReportedLaunch(tx, entry.task.requestId, deps);
  }
  if (getAgentTeamGraphInputDisposition(tx, input.id)?.kind === "stage") {
    const controller = reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: input.id,
      now: Date.now(),
    });
    if (deps !== undefined && controller.decisionIds.length > 0)
      afterCommit(tx, () => requestAgentTeamGraphMaterialization(deps));
    return controller.wakeThreadIds;
  }
  return reconcileAgentTeamYieldsInTransaction(
    tx,
    recorded.affectedYieldInputIds,
    recorded.result === null ? mode : "event",
  );
}

function reconcileCurrentInput(
  tx: DbTransaction,
  entry: TerminalInput,
  originNotifier: DbNotifier | null,
  deps?: LoggedPendingInteractionWorkSessionDeps,
): string[] {
  try {
    return reconcileInput(tx, entry, "event", originNotifier, deps);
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
  originNotifier: DbNotifier | null,
  deps?: LoggedPendingInteractionWorkSessionDeps,
): string[] {
  const wake = [
    ...new Set(
      listAgentTeamTerminalInputsForThread(tx, { threadId }).flatMap((entry) =>
        reconcileCurrentInput(tx, entry, originNotifier, deps),
      ),
    ),
  ];
  projectAgentTeamChatThreadStatus(tx, originNotifier, threadId);
  return wake;
}

export function agentTeamResultRecoverySweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
) {
  return defineItemSweep({
    name: "agent-team-result-recovery",
    concurrency: 1,
    list: ({ excludedKeys }) => [
      ...listAgentTeamInputsNeedingReconciliation(deps.db, {
        limit: 128,
        excludeInputIds: [...excludedKeys]
          .filter((key) => key.startsWith("input:"))
          .map((key) => key.slice(6)),
      }).map((entry) => ({ kind: "input" as const, entry })),
      ...listAgentTeamControllerResultsNeedingReview(deps.db, {
        limit: 128,
        excludeResultIds: [...excludedKeys]
          .filter((key) => key.startsWith("result:"))
          .map((key) => key.slice(7)),
      }).map((entry) => ({ kind: "review" as const, entry })),
    ],
    key: (item) =>
      item.kind === "input"
        ? "input:" + item.entry.input.id
        : "result:" + item.entry.resultId,
    process: (item) => {
      if (item.kind === "review") {
        deps.db.transaction(
          (tx) => {
            reserveAgentTeamControllerReviewInTransaction(tx, {
              resultId: item.entry.resultId,
              now: Date.now(),
            });
            afterCommit(tx, () => requestAgentTeamGraphMaterialization(deps));
          },
          { behavior: "immediate" },
        );
        return;
      }
      const entry = item.entry;
      const wake = deps.db.transaction(
        (tx) => {
          const wake = reconcileInput(tx, entry, "recovery", deps.hub, deps);
          projectAgentTeamChatRequestStatus(tx, deps.hub, entry.task.requestId);
          return wake;
        },
        { behavior: "immediate" },
      );
      dispatchAgentTeamContinuations(deps, wake);
    },
  });
}

export function agentTeamOriginDeliveryRecoverySweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
) {
  return defineItemSweep({
    name: "agent-team-origin-delivery-recovery",
    concurrency: 1,
    list: ({ excludedKeys }) =>
      listAgentTeamResultsNeedingOriginDelivery(deps.db, {
        limit: 128,
        excludeResultIds: [...excludedKeys],
      }),
    key: (entry) => entry.resultId,
    process: (entry) => {
      deps.db.transaction(
        (tx) => deliverOriginResult(tx, entry.resultId, deps.hub),
        { behavior: "immediate" },
      );
    },
  });
}
