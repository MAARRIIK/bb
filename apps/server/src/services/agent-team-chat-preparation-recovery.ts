import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, lte, notInArray } from "drizzle-orm";
import {
  agentTeamChatIntents,
  projects,
  queuedThreadMessages,
  threads,
} from "@bb/db";
import type { LoggedPendingInteractionWorkSessionDeps } from "../types.js";
import {
  prepareAgentTeamChatIntent,
  recoverInterruptedAgentTeamChatPreparation,
} from "./agent-team-chat-preparation.js";
import { defineItemSweep } from "./system/item-sweep.js";
import { requestQueuedMessageDispatch } from "./threads/queued-message-dispatch.js";

type RecoveryDeps = LoggedPendingInteractionWorkSessionDeps;
const PREPARATION_RECOVERY_PAGE_SIZE = 64;
const PREPARATION_RECOVERY_LEASE_MS = 300_000;

function candidates(deps: RecoveryDeps, excludedKeys: ReadonlySet<string>) {
  const excluded =
    excludedKeys.size === 0
      ? undefined
      : notInArray(agentTeamChatIntents.id, [...excludedKeys]);
  const fields = {
    id: agentTeamChatIntents.id,
    originThreadId: agentTeamChatIntents.originThreadId,
    preparationState: agentTeamChatIntents.preparationState,
    preparationGeneration: agentTeamChatIntents.preparationGeneration,
    preparationClaimToken: agentTeamChatIntents.preparationClaimToken,
  };
  const pending = deps.db
    .select(fields)
    .from(agentTeamChatIntents)
    .innerJoin(threads, eq(threads.id, agentTeamChatIntents.originThreadId))
    .innerJoin(projects, eq(projects.id, agentTeamChatIntents.projectId))
    .innerJoin(
      queuedThreadMessages,
      and(
        eq(queuedThreadMessages.id, agentTeamChatIntents.queuedMessageId),
        eq(queuedThreadMessages.threadId, agentTeamChatIntents.originThreadId),
        eq(queuedThreadMessages.targetKind, "team"),
        eq(queuedThreadMessages.teamIntentId, agentTeamChatIntents.id),
        eq(queuedThreadMessages.routeHash, agentTeamChatIntents.routeHash),
        eq(queuedThreadMessages.content, agentTeamChatIntents.sourceInput),
        isNull(queuedThreadMessages.claimToken),
      ),
    )
    .where(
      and(
        eq(agentTeamChatIntents.state, "accepted"),
        eq(agentTeamChatIntents.preparationState, "pending"),
        eq(agentTeamChatIntents.preparationGeneration, 0),
        isNull(agentTeamChatIntents.preparationLeaseUntil),
        eq(threads.projectId, agentTeamChatIntents.projectId),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
        isNull(projects.deletedAt),
        excluded,
      ),
    )
    .orderBy(asc(agentTeamChatIntents.id))
    .limit(PREPARATION_RECOVERY_PAGE_SIZE)
    .all();
  const expired = deps.db
    .select(fields)
    .from(agentTeamChatIntents)
    .where(
      and(
        eq(agentTeamChatIntents.state, "accepted"),
        eq(agentTeamChatIntents.preparationState, "resolving"),
        lte(agentTeamChatIntents.preparationLeaseUntil, Date.now()),
        excluded,
      ),
    )
    .orderBy(
      asc(agentTeamChatIntents.preparationLeaseUntil),
      asc(agentTeamChatIntents.id),
    )
    .limit(PREPARATION_RECOVERY_PAGE_SIZE)
    .all();
  return [...pending, ...expired];
}

export function agentTeamChatPreparationRecoverySweep(deps: RecoveryDeps) {
  return defineItemSweep({
    name: "agent-team-chat-preparation-recovery",
    concurrency: 2,
    list: ({ excludedKeys }) => candidates(deps, excludedKeys),
    key: (entry) => entry.id,
    process: async (entry) => {
      const now = Date.now();
      if (entry.preparationState === "resolving") {
        if (entry.preparationClaimToken === null) return;
        recoverInterruptedAgentTeamChatPreparation(deps, {
          intentId: entry.id,
          generation: entry.preparationGeneration,
          claimToken: entry.preparationClaimToken,
          now,
          reason: "uncertain",
        });
        return;
      }
      if (
        entry.preparationState !== "pending" ||
        entry.preparationGeneration !== 0
      )
        return;
      const result = await prepareAgentTeamChatIntent(
        { db: deps.db, dataDir: deps.config.dataDir, hub: deps.hub },
        {
          intentId: entry.id,
          expectedGeneration: 0,
          claimToken: "team_prepare_recovery_" + randomUUID(),
          now,
          leaseUntil: now + PREPARATION_RECOVERY_LEASE_MS,
        },
      );
      if (result.kind === "prepared")
        requestQueuedMessageDispatch(deps, {
          kind: "thread-ready",
          threadId: entry.originThreadId,
        });
    },
  });
}
