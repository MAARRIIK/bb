import { createHash } from "node:crypto";
import { nanoid } from "nanoid";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  agentTeamChatIdentifierSchema,
  clientTurnRequestIdSchema,
  jsonObjectSchema,
  turnRequestEventDataSchema,
  type JsonObject,
} from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import { createThreadId } from "../ids.js";
import {
  events,
  projects,
  queuedThreadMessages,
  threadMessageMutations,
  threads,
  threadTurnRequests,
} from "../schema.js";
import { AgentTeamStateError } from "./agent-teams.js";
import {
  getThreadMessageMutationReplay,
  type ThreadMessageMutationRow,
  type AgentTeamChatIntentRow,
} from "./agent-team-chat-intents.js";
import {
  getQueuedThreadMessage,
  type QueuedThreadMessageRow,
} from "./queued-thread-messages.js";

export type PublicThreadMessageMutationIdentity = {
  operation: "create" | "send" | "queue-create";
  projectId: string;
  originThreadId?: string;
  clientMutationId: string;
  clientMessageId: string;
  requestIdentity: JsonObject;
};

export type ProviderThreadMessageMutationClaim = {
  scopeKey: string;
  clientMutationId: string;
  claimToken: string;
};

function requireIdentifier(value: string | undefined): asserts value is string {
  if (!agentTeamChatIdentifierSchema.safeParse(value).success)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid public thread message identity",
    );
}
function requireTime(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid provider mutation timestamp",
    );
}

export function getPublicThreadMessageMutationIdentity(
  args: PublicThreadMessageMutationIdentity,
) {
  requireIdentifier(args.projectId);
  requireIdentifier(args.clientMutationId);
  requireIdentifier(args.clientMessageId);
  if (!["create", "send", "queue-create"].includes(args.operation))
    throw new AgentTeamStateError(
      "invalid",
      "Invalid public thread message operation",
    );
  if (args.operation !== "create") requireIdentifier(args.originThreadId);
  const request = jsonObjectSchema.safeParse(args.requestIdentity);
  if (!request.success)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid team chat request identity",
    );
  const scopeKey =
    args.operation === "create"
      ? "project:" + args.projectId
      : "thread:" + args.originThreadId;
  const mutationHash = createHash("sha256")
    .update(
      JSON.stringify(
        {
          version: 1,
          operation: args.operation,
          projectId: args.projectId,
          scopeKey,
          clientMessageId: args.clientMessageId,
          requestIdentity: request.data,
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
  return {
    scopeKey,
    mutationHash,
    clientMutationId: args.clientMutationId,
    operation: args.operation,
  };
}

function providerReservationDisposition(
  mutation: ThreadMessageMutationRow,
  now: number,
): "replayed" | "in-flight" | "uncertain" {
  if (
    mutation.reservationState === null ||
    mutation.reservationState === "committed"
  )
    return "replayed";
  if (
    mutation.reservationState === "uncertain" ||
    mutation.reservationLeaseUntil === null ||
    mutation.reservationLeaseUntil <= now
  )
    return "uncertain";
  return "in-flight";
}

export function getPublicThreadMessageMutationReplay(
  db: DbQueryConnection,
  args: PublicThreadMessageMutationIdentity & { now: number },
): {
  kind: "replayed" | "in-flight" | "uncertain";
  mutation: ThreadMessageMutationRow;
  intent: AgentTeamChatIntentRow | null;
  queuedMessage: QueuedThreadMessageRow | null;
  reason?: "failed" | "expired";
} | null {
  requireTime(args.now);
  const identity = getPublicThreadMessageMutationIdentity(args);
  const found = getThreadMessageMutationReplay(db, identity);
  if (found === null) return null;
  const { mutation, intent } = found;
  const queued =
    mutation.queuedMessageId === null
      ? null
      : getQueuedThreadMessage(db, mutation.queuedMessageId);
  const queuedMessage =
    queued?.threadId === mutation.threadId &&
    queued.targetKind === mutation.targetKind &&
    (intent === null || queued.teamIntentId === intent.id)
      ? queued
      : null;
  const kind =
    mutation.targetKind === "provider"
      ? providerReservationDisposition(mutation, args.now)
      : "replayed";
  return {
    kind,
    mutation,
    intent,
    queuedMessage,
    ...(kind === "uncertain"
      ? { reason: mutation.reservationUncertainty ?? "expired" }
      : {}),
  };
}

export function reserveProviderThreadMessageMutationInTransaction(
  tx: DbTransaction,
  args: PublicThreadMessageMutationIdentity & {
    now: number;
    leaseUntil: number;
  },
) {
  requireTime(args.now);
  requireTime(args.leaseUntil);
  if (args.leaseUntil <= args.now || args.leaseUntil - args.now > 300_000)
    throw new AgentTeamStateError("invalid", "Invalid provider mutation lease");
  const replay = getPublicThreadMessageMutationReplay(tx, args);
  if (replay !== null) {
    if (
      replay.kind === "uncertain" &&
      replay.mutation.targetKind === "provider" &&
      replay.mutation.reservationState !== "uncertain"
    )
      tx.update(threadMessageMutations)
        .set({
          reservationState: "uncertain",
          reservationUncertainty: "expired",
        })
        .where(
          and(
            eq(threadMessageMutations.scopeKey, replay.mutation.scopeKey),
            eq(
              threadMessageMutations.clientMutationId,
              replay.mutation.clientMutationId,
            ),
          ),
        )
        .run();
    return replay;
  }
  if (
    tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, args.projectId), isNull(projects.deletedAt)))
      .get() === undefined
  )
    throw new AgentTeamStateError(
      "not_found",
      "Thread message project is unavailable",
    );
  if (args.operation !== "create") {
    const origin = tx
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.id, args.originThreadId!),
          eq(threads.projectId, args.projectId),
          isNull(threads.deletedAt),
          isNull(threads.archivedAt),
        ),
      )
      .get();
    if (origin === undefined || origin.executionKind !== "provider")
      throw new AgentTeamStateError(
        "conflict",
        "Provider mutation origin is unavailable",
      );
  }
  const identity = getPublicThreadMessageMutationIdentity(args);
  const claimToken = "mutation_claim_" + nanoid();
  const mutation = tx
    .insert(threadMessageMutations)
    .values({
      ...identity,
      threadId:
        args.operation === "create" ? createThreadId() : args.originThreadId!,
      targetKind: "provider",
      clientMessageId: args.clientMessageId,
      reservationState: args.operation === "create" ? "reserved" : "bound",
      reservationClaimToken: claimToken,
      reservationLeaseUntil: args.leaseUntil,
      createdAt: args.now,
    })
    .returning()
    .get();
  return {
    kind: "reserved",
    mutation,
    claim: {
      scopeKey: identity.scopeKey,
      clientMutationId: identity.clientMutationId,
      claimToken,
    },
  } as const;
}

export function assertProviderThreadMessageMutationClaimInTransaction(
  tx: DbTransaction,
  args: { claim: ProviderThreadMessageMutationClaim; now: number },
) {
  requireTime(args.now);
  requireIdentifier(args.claim.clientMutationId);
  requireIdentifier(args.claim.claimToken);
  const mutation = tx
    .select()
    .from(threadMessageMutations)
    .where(
      and(
        eq(threadMessageMutations.scopeKey, args.claim.scopeKey),
        eq(
          threadMessageMutations.clientMutationId,
          args.claim.clientMutationId,
        ),
      ),
    )
    .get();
  if (mutation === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Provider mutation reservation is unavailable",
    );
  if (
    mutation.targetKind !== "provider" ||
    mutation.reservationClaimToken !== args.claim.claimToken ||
    !["reserved", "bound"].includes(mutation.reservationState ?? "") ||
    mutation.reservationLeaseUntil === null ||
    mutation.reservationLeaseUntil <= args.now
  )
    throw new AgentTeamStateError(
      "stopped",
      "Provider mutation reservation is uncertain or no longer owned",
    );
  return mutation;
}

export function bindProviderThreadMessageMutationThreadInTransaction(
  tx: DbTransaction,
  args: {
    claim: ProviderThreadMessageMutationClaim;
    threadId: string;
    now: number;
  },
) {
  const mutation = assertProviderThreadMessageMutationClaimInTransaction(
    tx,
    args,
  );
  requireIdentifier(args.threadId);
  if (
    mutation.operation !== "create" ||
    !mutation.scopeKey.startsWith("project:")
  )
    throw new AgentTeamStateError(
      "invalid",
      "Only a create reservation can bind a new origin",
    );
  const thread = tx
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.id, args.threadId),
        eq(threads.projectId, mutation.scopeKey.slice(8)),
        eq(threads.executionKind, "provider"),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
      ),
    )
    .get();
  if (
    thread === undefined ||
    (mutation.reservationState === "bound" &&
      mutation.threadId !== args.threadId)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Provider mutation origin does not match the reservation",
    );
  return tx
    .update(threadMessageMutations)
    .set({ threadId: args.threadId, reservationState: "bound" })
    .where(
      and(
        eq(threadMessageMutations.scopeKey, mutation.scopeKey),
        eq(threadMessageMutations.clientMutationId, mutation.clientMutationId),
      ),
    )
    .returning()
    .get();
}

export function releaseFailedCatalogReservation(
  tx: DbTransaction,
  claim: ProviderThreadMessageMutationClaim,
) {
  const m = threadMessageMutations;
  return (
    tx
      .delete(m)
      .where(
        and(
          eq(m.scopeKey, claim.scopeKey),
          eq(m.clientMutationId, claim.clientMutationId),
          eq(m.reservationClaimToken, claim.claimToken),
          eq(m.reservationState, "reserved"),
          eq(m.targetKind, "provider"),
          eq(m.operation, "create"),
          isNull(m.nativeRequestId),
          isNull(m.queuedMessageId),
          isNull(m.teamIntentId),
          sql`NOT EXISTS (SELECT 1 FROM threads WHERE threads.id = ${m.threadId})`,
        ),
      )
      .run().changes === 1
  );
}
export function markProviderThreadMessageMutationUncertainInTransaction(
  tx: DbTransaction,
  args: {
    claim: ProviderThreadMessageMutationClaim;
    reason: "failed" | "expired";
    now: number;
  },
) {
  requireTime(args.now);
  const mutation = tx
    .select()
    .from(threadMessageMutations)
    .where(
      and(
        eq(threadMessageMutations.scopeKey, args.claim.scopeKey),
        eq(
          threadMessageMutations.clientMutationId,
          args.claim.clientMutationId,
        ),
        eq(threadMessageMutations.reservationClaimToken, args.claim.claimToken),
      ),
    )
    .get();
  if (
    mutation === undefined ||
    !["reserved", "bound"].includes(mutation.reservationState ?? "")
  )
    return false;
  tx.update(threadMessageMutations)
    .set({ reservationState: "uncertain", reservationUncertainty: args.reason })
    .where(
      and(
        eq(threadMessageMutations.scopeKey, mutation.scopeKey),
        eq(threadMessageMutations.clientMutationId, mutation.clientMutationId),
      ),
    )
    .run();
  return true;
}

export function commitProviderThreadMessageMutationInTransaction(
  tx: DbTransaction,
  args: {
    claim: ProviderThreadMessageMutationClaim;
    nativeRequestId: string | null;
    queuedMessageId: string | null;
    providerId: string;
    now: number;
  },
) {
  const mutation = assertProviderThreadMessageMutationClaimInTransaction(
    tx,
    args,
  );
  requireIdentifier(args.providerId);
  if (
    mutation.reservationState !== "bound" ||
    (args.nativeRequestId === null) === (args.queuedMessageId === null)
  )
    throw new AgentTeamStateError(
      "invalid",
      "Provider mutation needs exactly one actual admission receipt",
    );
  const thread = tx
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.id, mutation.threadId),
        eq(threads.executionKind, "provider"),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
      ),
    )
    .get();
  if (thread === undefined)
    throw new AgentTeamStateError(
      "stopped",
      "Provider mutation origin is unavailable",
    );
  if (args.queuedMessageId !== null) {
    const queue = tx
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(
        and(
          eq(queuedThreadMessages.id, args.queuedMessageId),
          eq(queuedThreadMessages.threadId, mutation.threadId),
          eq(queuedThreadMessages.targetKind, "provider"),
          eq(queuedThreadMessages.providerId, args.providerId),
        ),
      )
      .get();
    if (queue === undefined)
      throw new AgentTeamStateError(
        "conflict",
        "The provider queue admission is unavailable",
      );
  } else {
    if (thread.providerId !== args.providerId)
      throw new AgentTeamStateError(
        "conflict",
        "The native admission provider does not match the origin",
      );
    const requestId = clientTurnRequestIdSchema.parse(args.nativeRequestId);
    const event = tx
      .select({ data: events.data, providerId: events.providerId })
      .from(events)
      .where(
        and(
          eq(events.threadId, mutation.threadId),
          eq(events.type, "client/turn/requested"),
          sql`json_extract(${events.data}, '$.requestId') = ${requestId}`,
        ),
      )
      .limit(1)
      .get();
    const parsed =
      event === undefined
        ? null
        : turnRequestEventDataSchema.safeParse(JSON.parse(event.data));
    const canonical =
      parsed?.success === true &&
      parsed.data.requestId === requestId &&
      event?.providerId === args.providerId;
    if (!canonical)
      throw new AgentTeamStateError(
        "conflict",
        "The native request admission is unavailable",
      );
  }
  return tx
    .update(threadMessageMutations)
    .set({
      reservationState: "committed",
      nativeRequestId: args.nativeRequestId,
      queuedMessageId: args.queuedMessageId,
    })
    .where(
      and(
        eq(threadMessageMutations.scopeKey, mutation.scopeKey),
        eq(threadMessageMutations.clientMutationId, mutation.clientMutationId),
      ),
    )
    .returning()
    .get();
}

export function commitProviderThreadCreatedMutationInTransaction(
  tx: DbTransaction,
  args: {
    claim: ProviderThreadMessageMutationClaim;
    identity: PublicThreadMessageMutationIdentity;
    now: number;
  },
) {
  const mutation = assertProviderThreadMessageMutationClaimInTransaction(
    tx,
    args,
  );
  const identity = getPublicThreadMessageMutationIdentity(args.identity);
  if (
    mutation.operation !== "create" ||
    mutation.reservationState !== "bound" ||
    identity.scopeKey !== mutation.scopeKey ||
    identity.clientMutationId !== mutation.clientMutationId ||
    identity.mutationHash !== mutation.mutationHash ||
    !Array.isArray(args.identity.requestIdentity.input) ||
    args.identity.requestIdentity.input.length !== 0 ||
    args.identity.requestIdentity.sourceThreadId != null ||
    args.identity.requestIdentity.sourceSeqEnd != null ||
    args.identity.requestIdentity.fork != null
  )
    throw new AgentTeamStateError(
      "invalid",
      "Only a genuinely empty create can commit without inference admission",
    );
  const thread = tx
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.id, mutation.threadId),
        eq(threads.executionKind, "provider"),
        isNull(threads.sourceThreadId),
        isNull(threads.providerSessionId),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
      ),
    )
    .get();
  const native = tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.threadId, mutation.threadId),
        sql`${events.type} IN ('client/turn/requested', 'turn/started')`,
      ),
    )
    .limit(1)
    .get();
  const pending = tx
    .select({ id: threadTurnRequests.requestId })
    .from(threadTurnRequests)
    .where(eq(threadTurnRequests.threadId, mutation.threadId))
    .limit(1)
    .get();
  const queued = tx
    .select({ id: queuedThreadMessages.id })
    .from(queuedThreadMessages)
    .where(eq(queuedThreadMessages.threadId, mutation.threadId))
    .limit(1)
    .get();
  if (
    thread === undefined ||
    native !== undefined ||
    pending !== undefined ||
    queued !== undefined
  )
    throw new AgentTeamStateError(
      "conflict",
      "An empty create already owns inference work",
    );
  return tx
    .update(threadMessageMutations)
    .set({ reservationState: "committed" })
    .where(
      and(
        eq(threadMessageMutations.scopeKey, mutation.scopeKey),
        eq(threadMessageMutations.clientMutationId, mutation.clientMutationId),
      ),
    )
    .returning()
    .get();
}
