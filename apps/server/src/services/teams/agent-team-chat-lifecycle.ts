import {
  AgentTeamStateError,
  closeAgentTeamChatLaunchInTransaction,
  getAgentTeamChatLaunch,
  listAgentTeamChatLaunchesNeedingSettlement,
  settleAgentTeamChatLaunchInTransaction,
  type DbConnection,
} from "@bb/db";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { defineItemSweep } from "../system/item-sweep.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { resumeAgentTeamExecutionStop } from "./agent-team-stop.js";

import { projectAgentTeamChatLaunchStatus } from "./agent-team-chat-status.js";

type LifecycleDeps = LoggedPendingInteractionWorkSessionDeps;
type Settlement = ReturnType<typeof settleAgentTeamChatLaunchInTransaction>;
const inFlight = new WeakMap<DbConnection, Map<string, Promise<Settlement>>>();

async function reconcileLaunch(
  deps: LifecycleDeps,
  launchId: string,
): Promise<Settlement> {
  const pending = deps.db.transaction(
    (tx) => {
      const launch = getAgentTeamChatLaunch(tx, launchId);
      if (
        launch === null ||
        launch.workClosedAt === null ||
        launch.phase === "settled"
      )
        return [];
      if (launch.closeReason === null)
        throw new AgentTeamStateError(
          "conflict",
          "A closed team launch has no durable closure reason",
        );
      const closed = closeAgentTeamChatLaunchInTransaction(tx, {
        launchId,
        reason: launch.closeReason,
        now: Date.now(),
      });
      projectAgentTeamChatLaunchStatus(tx, deps.hub, launchId);
      return closed?.pendingExecutionStopIds ?? [];
    },
    { behavior: "immediate" },
  );
  const failures: unknown[] = [];
  const stops = pending.values();
  await Promise.all(
    Array.from({ length: Math.min(4, pending.length) }, async () => {
      for (const executionId of stops) {
        try {
          await resumeAgentTeamExecutionStop(deps, executionId);
        } catch (error) {
          failures.push(error);
        }
      }
    }),
  );
  const settled = deps.db.transaction(
    (tx) => {
      const settled = settleAgentTeamChatLaunchInTransaction(tx, {
        launchId,
        now: Date.now(),
      });
      projectAgentTeamChatLaunchStatus(tx, deps.hub, launchId);
      return settled;
    },
    { behavior: "immediate" },
  );
  if (settled?.kind === "settled" && settled.created) {
    deps.hub.notifyThread(settled.originThreadId, ["queue-changed"]);
    requestQueuedMessageDispatch(deps, {
      kind: "thread-ready",
      threadId: settled.originThreadId,
    });
  }
  if (settled?.kind === "waiting" && failures.length > 0) throw failures[0];
  return settled;
}

export function reconcileAgentTeamChatLaunch(
  deps: LifecycleDeps,
  launchId: string,
): Promise<Settlement> {
  let launches = inFlight.get(deps.db);
  if (launches === undefined) {
    launches = new Map();
    inFlight.set(deps.db, launches);
  }
  const previous = launches.get(launchId);
  if (previous !== undefined) return previous;
  const active = launches;
  const work = reconcileLaunch(deps, launchId).finally(() =>
    active.delete(launchId),
  );
  active.set(launchId, work);
  return work;
}

export function requestAgentTeamChatLaunchReconciliation(
  deps: LifecycleDeps,
  launchId: string,
): void {
  void reconcileAgentTeamChatLaunch(deps, launchId).catch(() => {
    deps.logger.warn(
      { launchId },
      "Team launch runtime settlement needs persisted recovery",
    );
  });
}

export function agentTeamChatSettlementRecoverySweep(deps: LifecycleDeps) {
  return defineItemSweep({
    name: "agent-team-chat-settlement-recovery",
    concurrency: 2,
    list: ({ excludedKeys }) =>
      listAgentTeamChatLaunchesNeedingSettlement(deps.db, {
        limit: 128,
        excludeLaunchIds: [...excludedKeys],
      }),
    key: (launch) => launch.id,
    process: async (launch) => {
      await reconcileAgentTeamChatLaunch(deps, launch.id);
    },
  });
}
