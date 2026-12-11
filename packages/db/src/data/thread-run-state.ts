import { z } from "zod";
import { and, asc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type {
  HeldTurnCompletionStatus,
  SystemThreadInterruptedReason,
  ThreadStatus,
  ThreadTurnRequestKind,
  ThreadTurnRequestPhase,
} from "@bb/domain";
import type { ThreadStopOwner } from "../schema.js";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import {
  environments,
  threadRunStates,
  threadTurnRequests,
  threads,
} from "../schema.js";

export interface ThreadTurnRequestState {
  hostId: string;
  kind: ThreadTurnRequestKind;
  phase: ThreadTurnRequestPhase;
  requestId: string;
  sentAt: number;
  syncTitle: boolean;
}

export interface HeldTurnCompletion {
  status: HeldTurnCompletionStatus;
  turnId: string;
}

const stopOperationIdSchema = z.string().min(1).refine((value) => Buffer.byteLength(value, "utf8") <= 256);

const threadStopOwnerSchema = z.discriminatedUnion("purpose", [
  z.strictObject({ version: z.literal(1), operationId: stopOperationIdSchema, purpose: z.literal("ordinary") }),
  z.strictObject({ version: z.literal(1), operationId: stopOperationIdSchema, purpose: z.literal("graph-branch-review"),
    branchOwnerHash: z.string().regex(/^[0-9a-f]{64}$/) }),
]).nullable();

export function parseThreadStopOwner(value: unknown): ThreadStopOwner | null {
  const parsed = threadStopOwnerSchema.safeParse(value);
  if (!parsed.success) throw new Error("Malformed thread Stop owner");
  return parsed.data;
}

function sameStopOwner(a: ThreadStopOwner | null, b: ThreadStopOwner | null): boolean {
  if (a === null || b === null) return a === b;
  return a.version === b.version && a.operationId === b.operationId && a.purpose === b.purpose &&
    (a.purpose !== "graph-branch-review" || b.purpose === "graph-branch-review" && a.branchOwnerHash === b.branchOwnerHash);
}

export interface ThreadStopState {
  owner: ThreadStopOwner | null;
  ackedAt: number | null;
  reason: SystemThreadInterruptedReason;
  requestedAt: number;
  sentAt: number | null;
}

export interface StoredThreadRunState {
  heldCompletion: HeldTurnCompletion | null;
  requests: ThreadTurnRequestState[];
  stop: ThreadStopState | null;
}

type ThreadRow = typeof threads.$inferSelect;

export function readThreadRunState(
  db: DbQueryConnection,
  threadId: string,
): StoredThreadRunState {
  const requests = db
    .select({
      hostId: threadTurnRequests.hostId,
      kind: threadTurnRequests.kind,
      phase: threadTurnRequests.phase,
      requestId: threadTurnRequests.requestId,
      sentAt: threadTurnRequests.sentAt,
      syncTitle: threadTurnRequests.syncTitle,
    })
    .from(threadTurnRequests)
    .where(eq(threadTurnRequests.threadId, threadId))
    .orderBy(asc(threadTurnRequests.sentAt), asc(threadTurnRequests.requestId))
    .all();
  const run =
    db
      .select()
      .from(threadRunStates)
      .where(eq(threadRunStates.threadId, threadId))
      .get() ?? null;
  const owner = parseThreadStopOwner(run?.stopOwner ?? null);
  if (owner !== null && (run?.stopReason == null || run.stopRequestedAt == null))
    throw new Error("Thread Stop owner has no paired marker");
  return {
    heldCompletion:
      run?.heldTurnId != null && run.heldTurnStatus != null
        ? { status: run.heldTurnStatus, turnId: run.heldTurnId }
        : null,
    requests,
    stop:
      run?.stopReason != null && run.stopRequestedAt != null
        ? {
            owner,
            ackedAt: run.stopAckedAt,
            reason: run.stopReason,
            requestedAt: run.stopRequestedAt,
            sentAt: run.stopSentAt,
          }
        : null,
  };
}

interface WriteThreadLifecycleStateArgs {
  expectedStatus: ThreadStatus;
  next: StoredThreadRunState & { status: ThreadStatus };
  previous: StoredThreadRunState;
  threadId: string;
}

export type WriteThreadLifecycleStateResult =
  | { kind: "conflict" }
  | { kind: "written"; statusChanged: boolean; thread: ThreadRow };

function statusChangeNeedsAttention(args: {
  from: ThreadStatus;
  parentThreadId: string | null;
  to: ThreadStatus;
}): boolean {
  if (args.from === "active" && args.to === "idle") {
    return args.parentThreadId === null;
  }
  if (args.to !== "error") {
    return false;
  }
  return args.from === "active" || args.from === "starting";
}

function sameRequests(
  a: readonly ThreadTurnRequestState[],
  b: readonly ThreadTurnRequestState[],
): boolean {
  return (
    a.length === b.length &&
    a.every((request, index) => {
      const other = b[index]!;
      return (
        request.requestId === other.requestId &&
        request.phase === other.phase &&
        request.kind === other.kind &&
        request.syncTitle === other.syncTitle &&
        request.hostId === other.hostId &&
        request.sentAt === other.sentAt
      );
    })
  );
}

function sameRunRow(a: StoredThreadRunState, b: StoredThreadRunState): boolean {
  return (
    a.heldCompletion?.turnId === b.heldCompletion?.turnId &&
    a.heldCompletion?.status === b.heldCompletion?.status &&
    a.stop?.reason === b.stop?.reason &&
    a.stop?.requestedAt === b.stop?.requestedAt &&
    a.stop?.sentAt === b.stop?.sentAt &&
    a.stop?.ackedAt === b.stop?.ackedAt &&
    sameStopOwner(a.stop?.owner ?? null, b.stop?.owner ?? null)
  );
}

export function writeThreadLifecycleStateInTransaction(
  tx: DbTransaction,
  args: WriteThreadLifecycleStateArgs,
): WriteThreadLifecycleStateResult {
  if (args.previous.stop !== null) parseThreadStopOwner(args.previous.stop.owner);
  if (args.next.stop !== null) parseThreadStopOwner(args.next.stop.owner);
  const now = Date.now();
  const current = tx
    .select()
    .from(threads)
    .where(eq(threads.id, args.threadId))
    .get();
  if (!current || current.status !== args.expectedStatus) {
    return { kind: "conflict" };
  }
  const durable = readThreadRunState(tx, args.threadId);
  if (!sameRunRow(durable, args.previous) || !sameRequests(durable.requests, args.previous.requests))
    return { kind: "conflict" };
  let thread: ThreadRow = current;
  const statusChanged = args.next.status !== current.status;
  if (statusChanged) {
    const set: Partial<typeof threads.$inferInsert> = {
      status: args.next.status,
      statusChangedAt: now,
      updatedAt: now,
    };
    if (args.next.status === "idle" && current.environmentId !== null) {
      set.startupContext = null;
    }
    if (
      statusChangeNeedsAttention({
        from: current.status,
        parentThreadId: current.parentThreadId,
        to: args.next.status,
      })
    ) {
      set.latestAttentionAt = now;
    }
    const updated = tx
      .update(threads)
      .set(set)
      .where(
        and(eq(threads.id, args.threadId), eq(threads.status, current.status)),
      )
      .returning()
      .get();
    if (!updated) {
      return { kind: "conflict" };
    }
    thread = updated;
  }
  if (!sameRequests(args.previous.requests, args.next.requests)) {
    tx.delete(threadTurnRequests)
      .where(eq(threadTurnRequests.threadId, args.threadId))
      .run();
    if (args.next.requests.length > 0) {
      tx.insert(threadTurnRequests)
        .values(
          args.next.requests.map((request) => ({
            ...request,
            threadId: args.threadId,
          })),
        )
        .run();
    }
  }
  if (!sameRunRow(args.previous, args.next)) {
    if (args.next.heldCompletion === null && args.next.stop === null) {
      tx.delete(threadRunStates)
        .where(eq(threadRunStates.threadId, args.threadId))
        .run();
    } else {
      const values = {
        heldTurnId: args.next.heldCompletion?.turnId ?? null,
        heldTurnStatus: args.next.heldCompletion?.status ?? null,
        stopReason: args.next.stop?.reason ?? null,
        stopRequestedAt: args.next.stop?.requestedAt ?? null,
        stopSentAt: args.next.stop?.sentAt ?? null,
        stopAckedAt: args.next.stop?.ackedAt ?? null,
        stopOwner: args.next.stop?.owner ?? null,
        updatedAt: now,
      };
      tx.insert(threadRunStates)
        .values({ threadId: args.threadId, ...values })
        .onConflictDoUpdate({ target: threadRunStates.threadId, set: values })
        .run();
    }
  }
  return { kind: "written", statusChanged, thread };
}

export function hasThreadStartTurnRequest(
  db: DbQueryConnection,
  threadId: string,
): boolean {
  return (
    db
      .select({ requestId: threadTurnRequests.requestId })
      .from(threadTurnRequests)
      .where(
        and(
          eq(threadTurnRequests.threadId, threadId),
          eq(threadTurnRequests.kind, "thread-start"),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function listThreadIdsAwaitingTurnRequestAnswers(
  db: DbQueryConnection,
): string[] {
  const awaiting = db
    .selectDistinct({ threadId: threadTurnRequests.threadId })
    .from(threadTurnRequests)
    .where(inArray(threadTurnRequests.phase, ["sent", "accepted"]))
    .all()
    .map((row) => row.threadId);
  const held = db
    .select({ threadId: threadRunStates.threadId })
    .from(threadRunStates)
    .where(
      or(
        isNotNull(threadRunStates.heldTurnId),
        isNotNull(threadRunStates.stopSentAt),
      ),
    )
    .all()
    .map((row) => row.threadId);
  return [...new Set([...awaiting, ...held])];
}

export function listThreadIdsWithOwedStopForHost(
  db: DbQueryConnection,
  args: { hostId: string },
): string[] {
  return db
    .select({ threadId: threadRunStates.threadId })
    .from(threadRunStates)
    .innerJoin(threads, eq(threads.id, threadRunStates.threadId))
    .innerJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        isNotNull(threadRunStates.stopRequestedAt),
        isNull(threadRunStates.stopAckedAt),
        eq(environments.hostId, args.hostId),
      ),
    )
    .all()
    .map((row) => row.threadId);
}

export function listThreadIdsWithTurnRequestsForHost(
  db: DbQueryConnection,
  args: { hostId: string },
): string[] {
  return db
    .selectDistinct({ threadId: threadTurnRequests.threadId })
    .from(threadTurnRequests)
    .where(eq(threadTurnRequests.hostId, args.hostId))
    .all()
    .map((row) => row.threadId);
}
