import { isDeepStrictEqual } from "node:util";
import { and, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import {
  events,
  getStoredProviderSession,
  getThread,
  queuedTaskRuns,
  queuedThreadMessages,
  readThreadRunState,
  threadMessageMutations,
  threadRunDispatches,
  threads,
  type DbNotifier,
  type DbTransaction,
} from "@bb/db";
import type { ThreadProvisionEnvironmentIntent } from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { readPendingThreadStartContext } from "../threads/dispatch-attempt.js";
import { requestThreadEnvironmentOnlyProvision } from "../threads/thread-provisioning.js";

type PendingOriginDeps = Pick<
  LoggedPendingInteractionWorkSessionDeps,
  "logger"
> & {
  db: DbTransaction;
  hub: DbNotifier;
};

export function preparePendingAgentTeamChatOriginInTransaction(
  deps: PendingOriginDeps,
  args: {
    threadId: string;
    expectedEnvironmentIntent: ThreadProvisionEnvironmentIntent;
  },
): boolean {
  const origin = getThread(deps.db, args.threadId);
  if (
    origin === null ||
    origin.status !== "pending" ||
    origin.environmentId !== null
  )
    return false;
  const pending = readPendingThreadStartContext(deps, origin.id);
  if (
    origin.startupContext === null ||
    pending === null ||
    !isDeepStrictEqual(
      pending.environmentIntent,
      args.expectedEnvironmentIntent,
    )
  )
    throw new ApiError(
      409,
      "team_pending_origin_changed",
      "The pending conversation placement changed. Retry the request.",
    );
  if (
    pending.fork !== null ||
    pending.historyCopy !== undefined ||
    pending.providerInput !== undefined ||
    pending.startedOnBehalfOf !== null ||
    origin.sourceThreadId !== null
  )
    throw new ApiError(
      409,
      "team_pending_native_source",
      "This pending conversation contains native fork or source state. Finish the native operation or start a new team conversation.",
    );
  const run = readThreadRunState(deps.db, origin.id);
  const nativeQueue = deps.db
    .select({ id: queuedThreadMessages.id })
    .from(queuedThreadMessages)
    .where(
      and(
        eq(queuedThreadMessages.threadId, origin.id),
        eq(queuedThreadMessages.targetKind, "provider"),
      ),
    )
    .get();
  const nativeRun = deps.db
    .select({ id: queuedTaskRuns.queuedMessageId })
    .from(queuedTaskRuns)
    .where(
      and(
        eq(queuedTaskRuns.threadId, origin.id),
        eq(queuedTaskRuns.targetKind, "provider"),
        or(
          ne(queuedTaskRuns.state, "cancelled"),
          isNotNull(queuedTaskRuns.originalRequestId),
        ),
      ),
    )
    .get();
  const nativeReservation = deps.db
    .select({ id: threadMessageMutations.clientMutationId })
    .from(threadMessageMutations)
    .where(
      and(
        eq(threadMessageMutations.threadId, origin.id),
        eq(threadMessageMutations.targetKind, "provider"),
        inArray(threadMessageMutations.reservationState, [
          "reserved",
          "bound",
          "uncertain",
        ]),
      ),
    )
    .get();
  const nativeEvent = deps.db
    .select({ id: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, origin.id),
        or(
          isNotNull(events.providerThreadId),
          sql`${events.type} LIKE 'client/%'`,
          sql`${events.type} LIKE 'turn/%'`,
        ),
      ),
    )
    .get();
  const nativeDispatch = deps.db
    .select({ id: threadRunDispatches.requestId })
    .from(threadRunDispatches)
    .where(eq(threadRunDispatches.threadId, origin.id))
    .get();
  if (
    origin.archivedAt !== null ||
    origin.deletedAt !== null ||
    getStoredProviderSession(deps.db, origin.id).kind !== "none" ||
    run.requests.length > 0 ||
    run.heldCompletion !== null ||
    run.stop !== null ||
    nativeQueue !== undefined ||
    nativeRun !== undefined ||
    nativeReservation !== undefined ||
    nativeEvent !== undefined ||
    nativeDispatch !== undefined
  )
    throw new ApiError(
      409,
      "team_pending_native_work",
      "This pending conversation still owns native work. Finish it or explicitly delete its queued messages before submitting team work.",
    );
  const updated = deps.db
    .update(threads)
    .set({ executionKind: "team-origin" })
    .where(
      and(
        eq(threads.id, origin.id),
        eq(threads.status, "pending"),
        eq(threads.startupContext, origin.startupContext),
      ),
    )
    .run();
  if (updated.changes !== 1)
    throw new ApiError(
      409,
      "team_pending_origin_changed",
      "The pending conversation changed before team capture.",
    );
  const context = requestThreadEnvironmentOnlyProvision(deps, {
    thread: origin,
    environmentIntent: pending.environmentIntent,
    titleProvided: pending.titleProvided,
  });
  if (context === null)
    throw new ApiError(
      409,
      "team_pending_origin_changed",
      "The pending conversation could not prepare its team environment.",
    );
  return true;
}
