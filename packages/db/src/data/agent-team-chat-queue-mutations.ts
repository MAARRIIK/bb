import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import {
  agentTeamChatIdentifierSchema,
  jsonObjectSchema,
  type JsonObject,
} from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import {
  agentTeamChatIntents,
  queuedTaskRuns,
  queuedThreadMessages,
  threadMessageMutations,
} from "../schema.js";
import { AgentTeamStateError } from "./agent-teams.js";
import {
  getAgentTeamChatIntent,
  getThreadMessageMutationReplay,
} from "./agent-team-chat-intents.js";
import {
  insertCapturedAgentTeamChatIntentInTransaction,
  type CaptureRoute,
  type CaptureSource,
} from "./agent-team-chat-capture.js";
import {
  clearPreviousQueuedMessageGroupEdgeInTransaction,
  clearQueuedMessageGroupEdgeInTransaction,
  getQueuedThreadMessage,
  queuedMessageGroupingEnvelopeMatches,
  refreshQueuedTaskDependencyWaitsInTransaction,
} from "./queued-thread-messages.js";
import { cancelQueuedTaskRunsInTransaction } from "./queued-task-runs.js";

export type AgentTeamChatQueueMutationIdentity = {
  operation: "queue-replace" | "queue-delete";
  originThreadId: string;
  queuedMessageId: string;
  expectedIntentId: string;
  expectedUpdatedAt: number;
  clientMutationId: string;
  requestIdentity: JsonObject;
};

function requireIdentifier(value: string): void {
  if (!agentTeamChatIdentifierSchema.safeParse(value).success)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid team queue mutation identity",
    );
}

function mutationIdentity(args: AgentTeamChatQueueMutationIdentity) {
  for (const id of [
    args.originThreadId,
    args.queuedMessageId,
    args.expectedIntentId,
    args.clientMutationId,
  ])
    requireIdentifier(id);
  if (
    !["queue-replace", "queue-delete"].includes(args.operation) ||
    !Number.isSafeInteger(args.expectedUpdatedAt) ||
    args.expectedUpdatedAt < 0
  )
    throw new AgentTeamStateError(
      "invalid",
      "Invalid team queue mutation version",
    );
  const request = jsonObjectSchema.parse(args.requestIdentity);
  const scopeKey = "thread:" + args.originThreadId;
  const mutationHash = createHash("sha256")
    .update(
      JSON.stringify(
        {
          version: 1,
          operation: args.operation,
          scopeKey,
          queuedMessageId: args.queuedMessageId,
          expectedIntentId: args.expectedIntentId,
          expectedUpdatedAt: args.expectedUpdatedAt,
          requestIdentity: request,
        },
        (_key, value: unknown) =>
          value !== null && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(
                Object.entries(value).sort(([a], [b]) =>
                  a < b ? -1 : a > b ? 1 : 0,
                ),
              )
            : value,
      ),
    )
    .digest("hex");
  return { scopeKey, mutationHash };
}

export function getAgentTeamChatQueueMutationReplay(
  db: DbQueryConnection,
  args: AgentTeamChatQueueMutationIdentity,
) {
  const identity = mutationIdentity(args);
  const found = getThreadMessageMutationReplay(db, {
    ...identity,
    operation: args.operation,
    clientMutationId: args.clientMutationId,
  });
  if (found === null) return null;
  const { mutation, intent } = found;
  if (
    mutation.targetKind !== "team" ||
    intent === null ||
    mutation.threadId !== args.originThreadId ||
    mutation.queuedMessageId !== args.queuedMessageId ||
    intent.queuedMessageId !== args.queuedMessageId ||
    (args.operation === "queue-replace"
      ? intent.replacesIntentId !== args.expectedIntentId
      : intent.id !== args.expectedIntentId)
  )
    throw new AgentTeamStateError(
      "conflict",
      "The team queue mutation receipt does not match its target",
    );
  const current = getQueuedThreadMessage(db, args.queuedMessageId);
  const queuedMessage =
    intent.state === "accepted" &&
    current?.threadId === args.originThreadId &&
    current.targetKind === "team" &&
    current.teamIntentId === intent.id
      ? current
      : null;
  return { kind: "replayed" as const, mutation, intent, queuedMessage };
}

function requireCurrentQueue(
  tx: DbTransaction,
  args: AgentTeamChatQueueMutationIdentity,
) {
  const intent = getAgentTeamChatIntent(tx, args.expectedIntentId);
  if (
    intent === null ||
    intent.originThreadId !== args.originThreadId ||
    intent.queuedMessageId !== args.queuedMessageId
  )
    throw new AgentTeamStateError(
      "not_found",
      "The captured team queue target is unavailable",
    );
  if (intent.state !== "accepted")
    throw new AgentTeamStateError(
      "conflict",
      "The captured team queue intent was admitted or cancelled",
    );
  const queued = getQueuedThreadMessage(tx, args.queuedMessageId);
  if (
    queued === null ||
    queued.threadId !== args.originThreadId ||
    queued.targetKind !== "team" ||
    queued.teamIntentId !== intent.id
  )
    throw new AgentTeamStateError(
      "conflict",
      "The captured team queue destination changed",
    );
  if (
    queued.state === "claimed" ||
    queued.claimToken !== null ||
    queued.claimedAt !== null
  )
    throw new AgentTeamStateError(
      "conflict",
      "The team queue message is already claimed",
    );
  if (queued.updatedAt !== args.expectedUpdatedAt)
    throw new AgentTeamStateError(
      "conflict",
      "The team queue message changed since editing began",
    );
  const run = tx
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, queued.id))
    .get();
  if (
    run === undefined ||
    run.threadId !== args.originThreadId ||
    run.targetKind !== "team" ||
    run.teamIntentId !== intent.id ||
    run.state !== "queued" ||
    run.teamLaunchId !== null ||
    run.teamResultId !== null ||
    run.originalRequestId !== null ||
    run.requestId !== null ||
    run.providerId !== null ||
    run.providerSessionId !== null ||
    run.turnId !== null
  )
    throw new AgentTeamStateError(
      "conflict",
      "The team queue task has already been admitted",
    );
  return { intent, queued, run };
}

function requireTime(now: number): void {
  if (!Number.isSafeInteger(now) || now < 0)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid team queue mutation timestamp",
    );
}

function cancelIntent(
  tx: DbTransaction,
  intentId: string,
  reason: "deleted" | "replaced",
  now: number,
): void {
  const changed = tx
    .update(agentTeamChatIntents)
    .set({ state: "cancelled", cancelledReason: reason, updatedAt: now })
    .where(
      and(
        eq(agentTeamChatIntents.id, intentId),
        eq(agentTeamChatIntents.state, "accepted"),
      ),
    )
    .returning({ id: agentTeamChatIntents.id })
    .get();
  if (changed === undefined)
    throw new AgentTeamStateError("conflict", "The team queue intent changed");
}

function recordMutation(
  tx: DbTransaction,
  args: AgentTeamChatQueueMutationIdentity,
  intent: NonNullable<ReturnType<typeof getAgentTeamChatIntent>>,
  now: number,
) {
  return tx
    .insert(threadMessageMutations)
    .values({
      ...mutationIdentity(args),
      clientMutationId: args.clientMutationId,
      operation: args.operation,
      threadId: args.originThreadId,
      targetKind: "team",
      clientMessageId: intent.clientMessageId,
      queuedMessageId: args.queuedMessageId,
      teamIntentId: intent.id,
      nativeRequestId: null,
      preparationGeneration: null,
      createdAt: now,
    })
    .returning()
    .get();
}

export function replaceAgentTeamChatQueuedMessageInTransaction(
  tx: DbTransaction,
  args: Omit<AgentTeamChatQueueMutationIdentity, "operation"> & {
    projectId: string;
    clientMessageId: string;
    source: CaptureSource;
    route: CaptureRoute;
    now: number;
  },
) {
  const identity = { ...args, operation: "queue-replace" as const };
  const replay = getAgentTeamChatQueueMutationReplay(tx, identity);
  if (replay !== null) return replay;
  requireTime(args.now);
  requireIdentifier(args.clientMessageId);
  const current = requireCurrentQueue(tx, identity);
  if (
    current.intent.projectId !== args.projectId ||
    current.intent.clientMessageId === args.clientMessageId
  )
    throw new AgentTeamStateError(
      "conflict",
      "A replacement requires its own message identity in the same project",
    );
  cancelIntent(tx, current.intent.id, "replaced", args.now);
  tx.delete(queuedThreadMessages)
    .where(eq(queuedThreadMessages.id, current.queued.id))
    .run();
  const captured = insertCapturedAgentTeamChatIntentInTransaction(tx, {
    projectId: args.projectId,
    originThreadId: args.originThreadId,
    clientMessageId: args.clientMessageId,
    queuedMessageId: args.queuedMessageId,
    replacesIntentId: current.intent.id,
    source: args.source,
    route: args.route,
    now: args.now,
  });
  const keepGroup = queuedMessageGroupingEnvelopeMatches(
    current.queued,
    captured.queuedMessage,
  );
  if (!keepGroup)
    clearPreviousQueuedMessageGroupEdgeInTransaction(
      tx,
      current.queued,
      args.now,
    );
  const updatedAt = Math.max(args.now, current.queued.updatedAt + 1);
  requireTime(updatedAt);
  const queuedMessage = tx
    .update(queuedThreadMessages)
    .set({
      sortKey: current.queued.sortKey,
      createdAt: current.queued.createdAt,
      updatedAt,
      groupWithNext: keepGroup && current.queued.groupWithNext,
      editHeldUntil: null,
    })
    .where(
      and(
        eq(queuedThreadMessages.id, args.queuedMessageId),
        eq(queuedThreadMessages.teamIntentId, captured.intent.id),
      ),
    )
    .returning()
    .get();
  if (queuedMessage === undefined)
    throw new AgentTeamStateError(
      "conflict",
      "The replacement team queue message is unavailable",
    );
  const run = tx
    .update(queuedTaskRuns)
    .set({ teamIntentId: captured.intent.id, updatedAt })
    .where(
      and(
        eq(queuedTaskRuns.queuedMessageId, args.queuedMessageId),
        eq(queuedTaskRuns.threadId, args.originThreadId),
        eq(queuedTaskRuns.targetKind, "team"),
        eq(queuedTaskRuns.teamIntentId, current.intent.id),
        eq(queuedTaskRuns.state, "queued"),
        isNull(queuedTaskRuns.teamLaunchId),
        isNull(queuedTaskRuns.teamResultId),
      ),
    )
    .returning({ id: queuedTaskRuns.queuedMessageId })
    .get();
  if (run === undefined)
    throw new AgentTeamStateError(
      "conflict",
      "The replacement logical task is no longer queued",
    );
  const mutation = recordMutation(tx, identity, captured.intent, args.now);
  return {
    kind: "created" as const,
    mutation,
    intent: captured.intent,
    queuedMessage,
  };
}

export function deleteAgentTeamChatQueuedMessageInTransaction(
  tx: DbTransaction,
  args: Omit<AgentTeamChatQueueMutationIdentity, "operation"> & { now: number },
) {
  const identity = { ...args, operation: "queue-delete" as const };
  const replay = getAgentTeamChatQueueMutationReplay(tx, identity);
  if (replay !== null) return replay;
  requireTime(args.now);
  const current = requireCurrentQueue(tx, identity);
  cancelIntent(tx, current.intent.id, "deleted", args.now);
  clearPreviousQueuedMessageGroupEdgeInTransaction(
    tx,
    current.queued,
    args.now,
  );
  clearQueuedMessageGroupEdgeInTransaction(tx, current.queued, args.now);
  const cancelled = cancelQueuedTaskRunsInTransaction(tx, {
    threadId: args.originThreadId,
    queuedMessageIds: [args.queuedMessageId],
  });
  if (cancelled.length !== 1)
    throw new AgentTeamStateError(
      "conflict",
      "The deleted logical team task is no longer queued",
    );
  tx.delete(queuedThreadMessages)
    .where(eq(queuedThreadMessages.id, args.queuedMessageId))
    .run();
  refreshQueuedTaskDependencyWaitsInTransaction(tx, args.originThreadId);
  const intent = getAgentTeamChatIntent(tx, current.intent.id)!;
  const mutation = recordMutation(tx, identity, intent, args.now);
  return {
    kind: "created" as const,
    mutation,
    intent,
    queuedMessage: null,
    previousQueuedMessage: current.queued,
  };
}
