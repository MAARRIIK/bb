import {
  AgentTeamStateError,
  bindAgentTeamGraphDecisionInTransaction,
  bindAgentTeamControllerControlInputInTransaction,
  closeCancelledAgentTeamGraphScopeInTransaction,
  getThread,
  holdAgentTeamGraphDecisionCapacityInTransaction,
  listAgentTeamGraphDecisionsReady,
  listAgentTeamGraphScopesNeedingSettlement,
  requireAgentTeamGraphDecisionForMaterializationInTransaction,
} from "@bb/db";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { createThreadFromRequest } from "../threads/thread-create.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { defineItemSweep } from "../system/item-sweep.js";

type GraphDeps = LoggedPendingInteractionWorkSessionDeps;

export async function materializeAgentTeamGraphDecision(
  deps: GraphDeps,
  decisionId: string,
) {
  const prepared = deps.db.transaction(
    (tx) => {
      holdAgentTeamGraphDecisionCapacityInTransaction(tx, {
        decisionId,
        now: Date.now(),
      });
      const context =
        requireAgentTeamGraphDecisionForMaterializationInTransaction(tx, {
          decisionId,
          now: Date.now(),
        });
      if (context.accountBinding === null)
        throw new AgentTeamStateError(
          "invalid",
          "Graph stage materialization requires its bound stage account authority",
        );
      return { ...context, accountBinding: context.accountBinding };
    },
    { behavior: "immediate" },
  );
  if (prepared.decision.targetKind === "control") {
    const bound = deps.db.transaction(
      (tx) =>
        bindAgentTeamControllerControlInputInTransaction(tx, {
          decisionId,
          now: Date.now(),
        }),
      { behavior: "immediate" },
    );
    deps.hub.notifyThread(bound.execution.threadId, ["queue-changed"]);
    requestQueuedMessageDispatch(deps, {
      kind: "thread-ready",
      threadId: bound.execution.threadId,
    });
    return {
      decisionId: bound.decision.id,
      taskId: bound.execution.taskId,
      executionId: bound.execution.id,
      threadId: bound.execution.threadId,
      queuedMessageId: bound.input.queuedMessageId,
      replayed: !bound.created,
    };
  }
  let replayed = getThread(deps.db, prepared.decision.targetThreadId) !== null;
  if (!replayed) {
    try {
      await createThreadFromRequest(
        deps,
        {
          projectId: prepared.request.projectId,
          parentThreadId: prepared.scope.controlThreadId,
          parentNotifications: "off",
          environment: { type: "reuse", environmentId: prepared.environmentId },
          providerId: prepared.role.providerId,
          accountBindingId: prepared.accountBinding.bindingId,
          model: prepared.role.model,
          reasoningLevel: prepared.role.reasoningLevel,
          permissionMode: prepared.role.permissionMode,
          serviceTier: prepared.serviceTier,
          clientLanguage: prepared.clientLanguage,
          input: prepared.decision.input,
          origin: null,
          startedOnBehalfOf: null,
        },
        { managedTask: { graphDecisionId: decisionId } },
      );
    } catch (error) {
      if (getThread(deps.db, prepared.decision.targetThreadId) === null)
        throw error;
      replayed = true;
    }
  }
  const bound = deps.db.transaction(
    (tx) =>
      bindAgentTeamGraphDecisionInTransaction(tx, {
        decisionId,
        now: Date.now(),
      }),
    { behavior: "immediate" },
  );
  deps.hub.notifyThread(bound.execution.threadId, ["queue-changed"]);
  requestQueuedMessageDispatch(deps, {
    kind: "thread-ready",
    threadId: bound.execution.threadId,
  });
  return {
    decisionId: bound.decision.id,
    taskId: bound.execution.taskId,
    executionId: bound.execution.id,
    threadId: bound.execution.threadId,
    queuedMessageId: bound.execution.queuedMessageId,
    replayed,
  };
}

export function agentTeamGraphMaterializationRecoverySweep(deps: GraphDeps) {
  return defineItemSweep({
    name: "agent-team-graph-materialization-recovery",
    concurrency: 1,
    list: ({ excludedKeys }) => [
      ...listAgentTeamGraphScopesNeedingSettlement(deps.db, {
        limit: 64,
        excludeScopeIds: [...excludedKeys],
      }).map((scope) => ({ kind: "scope" as const, id: scope.id })),
      ...listAgentTeamGraphDecisionsReady(deps.db, {
        limit: 64,
        excludeDecisionIds: [...excludedKeys],
      }).map((decision) => ({ kind: "decision" as const, id: decision.id })),
    ],
    key: (entry) => entry.id,
    process: async (entry) => {
      if (entry.kind === "scope") {
        deps.db.transaction(
          (tx) =>
            closeCancelledAgentTeamGraphScopeInTransaction(tx, {
              scopeId: entry.id,
              now: Date.now(),
            }),
          { behavior: "immediate" },
        );
        return;
      }
      await materializeAgentTeamGraphDecision(deps, entry.id);
    },
  });
}

export function requestAgentTeamGraphMaterialization(deps: GraphDeps): void {
  void agentTeamGraphMaterializationRecoverySweep(deps)
    .run(deps, Date.now())
    .catch(() => {
      deps.logger.warn(
        {},
        "Team graph materialization needs persisted recovery",
      );
    });
}
