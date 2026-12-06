import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, asc, desc, eq, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  providerAccountProfileIdSchema,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import {
  environments,
  hostDaemonSessions,
  hosts,
  projects,
  providerAccountProfileAuthRuns,
  providerAccountProfileAuthNativeStateValues,
  providerAccountProfileAuthReasonValues,
  providerAccountProfileAuthPhaseValues,
} from "../schema.js";
import {
  getProviderAccountBinding,
  getProviderAccountProfileBindingHistory,
  getProviderAccountProfileRevocation,
} from "./provider-account-bindings.js";

export class ProviderAccountProfileAuthRunStateError extends Error {
  constructor(
    readonly code: "invalid" | "not_found" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "ProviderAccountProfileAuthRunStateError";
  }
}
export type ProviderAccountProfileAuthRun =
  typeof providerAccountProfileAuthRuns.$inferSelect;
const token = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u);
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u);
const scopeSchema = z.strictObject({
  hostId: token,
  providerId: token,
  profileId: providerAccountProfileIdSchema,
});
const refSchema = scopeSchema.extend({
  runId: token,
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  projectId: token,
  environmentId: token,
  clientRequestId: token,
  hostSessionId: token,
  ownerServerEpoch: z.string().uuid(),
  deadlineAt: time,
  phase: z.enum(providerAccountProfileAuthPhaseValues),
  updatedAt: time,
  bridgeEpoch: z.string().uuid().nullable(),
  profileFingerprint: fingerprint.nullable(),
});
export type ProviderAccountProfileAuthRunRef = z.infer<typeof refSchema>;
const observationSchema = z.strictObject({
  state: z.enum(providerAccountProfileAuthNativeStateValues),
  quiescent: z.boolean(),
  reason: z.enum(providerAccountProfileAuthReasonValues).optional(),
});
export type ProviderAccountProfileAuthObservation = z.infer<
  typeof observationSchema
>;
const captureFenceSchema = scopeSchema.extend({
  kind: z.literal("provider-profile-auth-capture-fence"),
  generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export type ProviderAccountProfileAuthCaptureFence = z.infer<
  typeof captureFenceSchema
>;

export function getProviderAccountProfileAuthCaptureFence(
  db: DbQueryConnection,
  scope: z.infer<typeof scopeSchema>,
): ProviderAccountProfileAuthCaptureFence {
  const selected = parse(scopeSchema, scope);
  const state = db
    .select({
      generation:
        sql<number>`COALESCE(MAX(${providerAccountProfileAuthRuns.generation}), 0)`.mapWith(
          Number,
        ),
      active:
        sql<number>`COALESCE(MAX(CASE WHEN ${providerAccountProfileAuthRuns.releasedAt} IS NULL THEN 1 ELSE 0 END), 0)`.mapWith(
          Number,
        ),
    })
    .from(providerAccountProfileAuthRuns)
    .where(
      and(
        eq(providerAccountProfileAuthRuns.hostId, selected.hostId),
        eq(providerAccountProfileAuthRuns.providerId, selected.providerId),
        eq(providerAccountProfileAuthRuns.profileId, selected.profileId),
      ),
    )
    .get();
  if (state === undefined || state.active !== 0) conflict();
  return parse(captureFenceSchema, {
    ...selected,
    kind: "provider-profile-auth-capture-fence",
    generation: state.generation,
  });
}

export interface ProviderAccountProfileAuthCaptureClaim {
  kind: "provider-profile-auth-capture";
  run: ProviderAccountProfileAuthRunRef;
  token: string;
  leaseUntil: number;
}
function invalid(): never {
  throw new ProviderAccountProfileAuthRunStateError(
    "invalid",
    "Invalid account profile authentication metadata",
  );
}
function conflict(): never {
  throw new ProviderAccountProfileAuthRunStateError(
    "conflict",
    "Account profile authentication state changed",
  );
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalid();
  return parsed.data;
}
function requireTime(now: number): void {
  parse(time, now);
}
export function providerAccountProfileAuthRunRef(
  run: ProviderAccountProfileAuthRun,
  currentOwnerServerEpoch: string,
): ProviderAccountProfileAuthRunRef {
  const ownerServerEpoch = parse(z.string().uuid(), currentOwnerServerEpoch);
  if (run.ownerServerEpoch !== ownerServerEpoch) conflict();
  return parse(refSchema, {
    runId: run.runId,
    generation: run.generation,
    hostId: run.hostId,
    providerId: run.providerId,
    profileId: run.profileId,
    projectId: run.projectId,
    environmentId: run.environmentId,
    clientRequestId: run.clientRequestId,
    hostSessionId: run.hostSessionId,
    ownerServerEpoch,
    deadlineAt: run.deadlineAt,
    bridgeEpoch: run.bridgeEpoch,
    profileFingerprint: run.profileFingerprint,
    phase: run.phase,
    updatedAt: run.updatedAt,
  });
}
export function getProviderAccountProfileAuthRun(
  db: DbQueryConnection,
  runId: string,
): ProviderAccountProfileAuthRun | null {
  parse(token, runId);
  return (
    db
      .select()
      .from(providerAccountProfileAuthRuns)
      .where(eq(providerAccountProfileAuthRuns.runId, runId))
      .get() ?? null
  );
}
export function getProviderAccountProfileAuthRunByClientKey(
  db: DbQueryConnection,
  args: z.infer<typeof scopeSchema> & { clientRequestId: string },
): ProviderAccountProfileAuthRun | null {
  const scope = parse(scopeSchema, {
    hostId: args.hostId,
    providerId: args.providerId,
    profileId: args.profileId,
  });
  const clientRequestId = parse(token, args.clientRequestId);
  return (
    db
      .select()
      .from(providerAccountProfileAuthRuns)
      .where(
        and(
          eq(providerAccountProfileAuthRuns.hostId, scope.hostId),
          eq(providerAccountProfileAuthRuns.providerId, scope.providerId),
          eq(providerAccountProfileAuthRuns.profileId, scope.profileId),
          eq(providerAccountProfileAuthRuns.clientRequestId, clientRequestId),
        ),
      )
      .get() ?? null
  );
}
export function getLatestProviderAccountProfileAuthRun(
  db: DbQueryConnection,
  scope: z.infer<typeof scopeSchema>,
): ProviderAccountProfileAuthRun | null {
  const selected = parse(scopeSchema, scope);
  return (
    db
      .select()
      .from(providerAccountProfileAuthRuns)
      .where(
        and(
          eq(providerAccountProfileAuthRuns.hostId, selected.hostId),
          eq(providerAccountProfileAuthRuns.providerId, selected.providerId),
          eq(providerAccountProfileAuthRuns.profileId, selected.profileId),
        ),
      )
      .orderBy(desc(providerAccountProfileAuthRuns.generation))
      .limit(1)
      .get() ?? null
  );
}
export function getActiveProviderAccountProfileAuthRun(
  db: DbQueryConnection,
  scope: z.infer<typeof scopeSchema>,
): ProviderAccountProfileAuthRun | null {
  const selected = parse(scopeSchema, scope);
  return (
    db
      .select()
      .from(providerAccountProfileAuthRuns)
      .where(
        and(
          eq(providerAccountProfileAuthRuns.hostId, selected.hostId),
          eq(providerAccountProfileAuthRuns.providerId, selected.providerId),
          eq(providerAccountProfileAuthRuns.profileId, selected.profileId),
          isNull(providerAccountProfileAuthRuns.releasedAt),
        ),
      )
      .get() ?? null
  );
}
function requireRun(
  db: DbQueryConnection,
  ref: ProviderAccountProfileAuthRunRef,
  now: number,
): ProviderAccountProfileAuthRun {
  requireTime(now);
  const expected = parse(refSchema, ref);
  const run = getProviderAccountProfileAuthRun(db, expected.runId);
  if (run === null)
    throw new ProviderAccountProfileAuthRunStateError(
      "not_found",
      "Account profile authentication run not found",
    );
  if (
    !isDeepStrictEqual(
      providerAccountProfileAuthRunRef(run, expected.ownerServerEpoch),
      expected,
    ) ||
    now < run.updatedAt
  )
    conflict();
  return run;
}
function requireUnreleased(run: ProviderAccountProfileAuthRun): void {
  if (run.releasedAt !== null) conflict();
}
function requireNativeContext(run: ProviderAccountProfileAuthRun): void {
  if (run.bridgeEpoch === null || run.profileFingerprint === null) conflict();
}
function requireSession(
  db: DbQueryConnection,
  run: Pick<ProviderAccountProfileAuthRun, "hostId" | "hostSessionId">,
  now: number,
  cleanup: boolean,
): void {
  const host = db.select().from(hosts).where(eq(hosts.id, run.hostId)).get();
  const session = db
    .select()
    .from(hostDaemonSessions)
    .where(eq(hostDaemonSessions.id, run.hostSessionId))
    .get();
  if (
    host === undefined ||
    host.destroyedAt !== null ||
    (!cleanup && host.phase !== "active") ||
    session === undefined ||
    session.hostId !== host.id ||
    session.status !== "active" ||
    session.closedAt !== null ||
    session.leaseExpiresAt <= now
  )
    conflict();
}
function requireAdmissionContext(
  db: DbQueryConnection,
  run: Pick<
    ProviderAccountProfileAuthRun,
    "hostId" | "hostSessionId" | "projectId" | "environmentId"
  >,
  now: number,
): void {
  requireSession(db, run, now, false);
  const project = db
    .select()
    .from(projects)
    .where(eq(projects.id, run.projectId))
    .get();
  const environment = db
    .select()
    .from(environments)
    .where(eq(environments.id, run.environmentId))
    .get();
  if (
    project === undefined ||
    project.deletedAt !== null ||
    environment === undefined ||
    environment.projectId !== project.id ||
    environment.hostId !== run.hostId ||
    environment.status !== "ready" ||
    !environment.path ||
    environment.retireAt !== null ||
    environment.teardownStatus !== null
  )
    conflict();
}
function requireFreshProfile(
  db: DbQueryConnection,
  scope: z.infer<typeof scopeSchema>,
): void {
  if (
    getProviderAccountProfileRevocation(db, scope) !== null ||
    getProviderAccountProfileBindingHistory(db, scope) !== null
  )
    conflict();
}
function update(
  tx: DbTransaction,
  run: ProviderAccountProfileAuthRun,
  values: Partial<typeof providerAccountProfileAuthRuns.$inferInsert>,
): ProviderAccountProfileAuthRun {
  const changed = tx
    .update(providerAccountProfileAuthRuns)
    .set(values)
    .where(
      and(
        eq(providerAccountProfileAuthRuns.runId, run.runId),
        eq(providerAccountProfileAuthRuns.generation, run.generation),
        eq(
          providerAccountProfileAuthRuns.ownerServerEpoch,
          run.ownerServerEpoch,
        ),
        eq(providerAccountProfileAuthRuns.phase, run.phase),
        eq(providerAccountProfileAuthRuns.updatedAt, run.updatedAt),
      ),
    )
    .returning()
    .get();
  if (changed === undefined) conflict();
  return changed;
}
export function prepareProviderAccountProfileAuthRunInTransaction(
  tx: DbTransaction,
  args: {
    hostId: string;
    providerId: string;
    profileId: string;
    projectId: string;
    environmentId: string;
    hostSessionId: string;
    clientRequestId: string;
    ownerServerEpoch: string;
    deadlineAt: number;
    now: number;
  },
): { run: ProviderAccountProfileAuthRun; created: boolean } {
  requireTime(args.now);
  const admission = parse(
    scopeSchema.extend({
      projectId: token,
      environmentId: token,
      hostSessionId: token,
      clientRequestId: token,
      ownerServerEpoch: z.string().uuid(),
      deadlineAt: time,
      now: time,
    }),
    args,
  );
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify([
        admission.hostId,
        admission.providerId,
        admission.profileId,
        admission.projectId,
        admission.environmentId,
      ]),
    )
    .digest("hex");
  const previous = tx
    .select()
    .from(providerAccountProfileAuthRuns)
    .where(
      and(
        eq(providerAccountProfileAuthRuns.hostId, admission.hostId),
        eq(providerAccountProfileAuthRuns.providerId, admission.providerId),
        eq(providerAccountProfileAuthRuns.profileId, admission.profileId),
        eq(
          providerAccountProfileAuthRuns.clientRequestId,
          admission.clientRequestId,
        ),
      ),
    )
    .get();
  if (previous !== undefined) {
    if (previous.requestHash !== requestHash) conflict();
    return { run: previous, created: false };
  }
  if (
    admission.deadlineAt <= args.now ||
    admission.deadlineAt > args.now + 15 * 60_000
  )
    invalid();
  requireAdmissionContext(tx, admission, args.now);
  requireFreshProfile(tx, admission);
  if (
    getActiveProviderAccountProfileAuthRun(tx, {
      hostId: admission.hostId,
      providerId: admission.providerId,
      profileId: admission.profileId,
    }) !== null
  )
    conflict();
  const latest = tx
    .select({ generation: providerAccountProfileAuthRuns.generation })
    .from(providerAccountProfileAuthRuns)
    .where(
      and(
        eq(providerAccountProfileAuthRuns.hostId, admission.hostId),
        eq(providerAccountProfileAuthRuns.providerId, admission.providerId),
        eq(providerAccountProfileAuthRuns.profileId, admission.profileId),
      ),
    )
    .orderBy(desc(providerAccountProfileAuthRuns.generation))
    .limit(1)
    .get();
  const generation = (latest?.generation ?? 0) + 1;
  if (!Number.isSafeInteger(generation)) conflict();
  const run = tx
    .insert(providerAccountProfileAuthRuns)
    .values({
      runId: "profile_auth_" + randomUUID(),
      hostId: admission.hostId,
      providerId: admission.providerId,
      profileId: admission.profileId,
      projectId: admission.projectId,
      environmentId: admission.environmentId,
      clientRequestId: admission.clientRequestId,
      requestHash,
      generation,
      hostSessionId: admission.hostSessionId,
      ownerServerEpoch: admission.ownerServerEpoch,
      deadlineAt: admission.deadlineAt,
      phase: "preparing",
      createdAt: args.now,
      updatedAt: args.now,
    })
    .returning()
    .get();
  return { run, created: true };
}
export function freezeProviderAccountProfileAuthContextInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    bridgeEpoch: string;
    profileFingerprint: string;
    now: number;
  },
): ProviderAccountProfileAuthRun {
  const run = requireRun(tx, args.run, args.now);
  requireUnreleased(run);
  if (
    run.phase !== "preparing" ||
    run.cancelRequestedAt !== null ||
    run.deadlineAt <= args.now
  )
    conflict();
  requireAdmissionContext(tx, run, args.now);
  requireFreshProfile(tx, run);
  return update(tx, run, {
    phase: "reserved",
    bridgeEpoch: parse(z.string().uuid(), args.bridgeEpoch),
    profileFingerprint: parse(fingerprint, args.profileFingerprint),
    updatedAt: args.now,
  });
}
export function claimProviderAccountProfileAuthDispatchInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    now: number;
  },
): { run: ProviderAccountProfileAuthRun; claimed: boolean } {
  const run = requireRun(tx, args.run, args.now);
  requireUnreleased(run);
  requireNativeContext(run);
  if (run.phase !== "reserved") return { run, claimed: false };
  if (
    run.cancelRequestedAt !== null ||
    run.dispatchClaimedAt !== null ||
    run.deadlineAt <= args.now
  )
    conflict();
  requireAdmissionContext(tx, run, args.now);
  requireFreshProfile(tx, run);
  return {
    run: update(tx, run, {
      phase: "dispatching",
      dispatchClaimedAt: args.now,
      updatedAt: args.now,
    }),
    claimed: true,
  };
}
export function failProviderAccountProfileAuthBeforeDispatchInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    now: number;
  },
): ProviderAccountProfileAuthRun {
  const run = requireRun(tx, args.run, args.now);
  requireUnreleased(run);
  if (
    !["preparing", "reserved"].includes(run.phase) ||
    run.dispatchClaimedAt !== null
  )
    conflict();
  return update(tx, run, {
    phase: "failed",
    reason: "not_dispatched",
    quiescentAt: args.now,
    finishedAt: args.now,
    releasedAt: args.now,
    updatedAt: args.now,
  });
}
const nativeRank = {
  starting: 1,
  waiting: 2,
  closing: 3,
  awaiting_capture: 4,
  cancelled: 4,
  expired: 4,
  failed: 4,
  interrupted: 4,
};
export function recordProviderAccountProfileAuthObservationInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    observation: ProviderAccountProfileAuthObservation;
    now: number;
  },
): {
  run: ProviderAccountProfileAuthRun;
  applied: boolean;
  canReturnPrompt: boolean;
} {
  const run = requireRun(tx, args.run, args.now);
  const observed = parse(observationSchema, args.observation);
  if (
    observed.quiescent &&
    ["starting", "waiting", "closing"].includes(observed.state)
  )
    invalid();
  requireNativeContext(run);
  if (run.dispatchClaimedAt === null) conflict();
  if (run.releasedAt !== null || run.phase === "capturing")
    return { run, applied: false, canReturnPrompt: false };
  requireSession(tx, run, args.now, true);
  const revoked = getProviderAccountProfileRevocation(tx, run) !== null;
  const cancelled = run.cancelRequestedAt !== null || revoked;
  if (
    cancelled &&
    observed.state === "awaiting_capture" &&
    observed.quiescent
  ) {
    const changed = update(tx, run, {
      phase: "closing",
      nativeState: observed.state,
      quiescentAt: run.quiescentAt ?? args.now,
      finishedAt: run.finishedAt ?? args.now,
      updatedAt: args.now,
    });
    return { run: changed, applied: true, canReturnPrompt: false };
  }
  if (
    cancelled &&
    ["starting", "waiting", "awaiting_capture"].includes(observed.state)
  )
    return { run, applied: false, canReturnPrompt: false };
  if (
    run.nativeState !== null &&
    nativeRank[observed.state] < nativeRank[run.nativeState]
  )
    return { run, applied: false, canReturnPrompt: false };
  if (run.quiescentAt !== null && !observed.quiescent)
    return { run, applied: false, canReturnPrompt: false };
  const terminal = ["cancelled", "expired", "failed"].includes(observed.state);
  const settled = terminal && observed.quiescent;
  const state =
    observed.state === "interrupted" ||
    (terminal && !observed.quiescent) ||
    (observed.state === "awaiting_capture" && !observed.quiescent)
      ? "uncertain"
      : observed.state;
  let promptContextCurrent = false;
  const promptExpired = state === "waiting" && args.now >= run.deadlineAt;
  if (!cancelled && state === "waiting" && !promptExpired) {
    try {
      requireAdmissionContext(tx, run, args.now);
      promptContextCurrent = true;
    } catch (error) {
      if (!(error instanceof ProviderAccountProfileAuthRunStateError))
        throw error;
    }
  }
  const changed = update(tx, run, {
    phase: state === "waiting" && !promptContextCurrent ? "uncertain" : state,
    nativeState: observed.state,
    reason:
      state === "waiting" && !promptContextCurrent
        ? promptExpired
          ? "deadline_expired"
          : "context_changed"
        : (observed.reason ?? null),
    quiescentAt: observed.quiescent
      ? (run.quiescentAt ?? args.now)
      : run.quiescentAt,
    finishedAt:
      terminal || observed.state === "awaiting_capture"
        ? (run.finishedAt ?? args.now)
        : run.finishedAt,
    releasedAt: settled ? args.now : null,
    updatedAt: args.now,
  });
  return {
    run: changed,
    applied: true,
    canReturnPrompt:
      !cancelled &&
      promptContextCurrent &&
      changed.phase === "waiting" &&
      !observed.quiescent,
  };
}
export function requestProviderAccountProfileAuthCancellationInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    now: number;
  },
): ProviderAccountProfileAuthRun {
  const run = requireRun(tx, args.run, args.now);
  if (run.releasedAt !== null || run.cancelRequestedAt !== null) return run;
  if (
    ["preparing", "reserved"].includes(run.phase) &&
    run.dispatchClaimedAt === null
  )
    return update(tx, run, {
      phase: "cancelled",
      reason: "not_dispatched",
      cancelRequestedAt: args.now,
      quiescentAt: args.now,
      finishedAt: args.now,
      releasedAt: args.now,
      updatedAt: args.now,
    });
  return update(tx, run, {
    phase: "closing",
    cancelRequestedAt: args.now,
    captureClaimToken: null,
    captureLeaseUntil: null,
    updatedAt: args.now,
  });
}
export function fenceProviderAccountProfileAuthRevocationInTransaction(
  tx: DbTransaction,
  args: {
    hostId: string;
    providerId: string;
    profileId: string;
    now: number;
  },
): ProviderAccountProfileAuthRun | null {
  requireTime(args.now);
  const run = getActiveProviderAccountProfileAuthRun(tx, {
    hostId: args.hostId,
    providerId: args.providerId,
    profileId: args.profileId,
  });
  if (run === null) return null;
  return update(tx, run, {
    phase: "closing",
    reason: "revoked",
    cancelRequestedAt:
      run.cancelRequestedAt ?? Math.max(args.now, run.createdAt),
    captureClaimToken: null,
    captureLeaseUntil: null,
    updatedAt: Math.max(args.now, run.updatedAt),
  });
}
export function acknowledgeProviderAccountProfileAuthRevocationInTransaction(
  tx: DbTransaction,
  args: {
    hostId: string;
    providerId: string;
    profileId: string;
    requestedAt: number;
    now: number;
  },
): ProviderAccountProfileAuthRun | null {
  requireTime(args.now);
  const scope = parse(scopeSchema, {
    hostId: args.hostId,
    providerId: args.providerId,
    profileId: args.profileId,
  });
  const revocation = getProviderAccountProfileRevocation(tx, scope);
  if (
    revocation === null ||
    revocation.requestedAt !== args.requestedAt ||
    revocation.appliedAt === null
  )
    conflict();
  const run = getActiveProviderAccountProfileAuthRun(tx, scope);
  if (run === null || run.quiescentAt === null) return run;
  if (
    run.cancelRequestedAt === null ||
    run.captureClaimToken !== null ||
    run.captureLeaseUntil !== null
  )
    conflict();
  return update(tx, run, {
    phase: "cancelled",
    reason: "revoked",
    releasedAt: Math.max(args.now, run.updatedAt),
    finishedAt: run.finishedAt ?? Math.max(args.now, run.updatedAt),
    updatedAt: Math.max(args.now, run.updatedAt),
  });
}

export function quarantineProviderAccountProfileAuthRunsInTransaction(
  tx: DbTransaction,
  args: {
    ownerServerEpoch: string;
    now: number;
    limit: number;
  },
): ProviderAccountProfileAuthRun[] {
  const ownerServerEpoch = parse(z.string().uuid(), args.ownerServerEpoch);
  requireTime(args.now);
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 128)
    invalid();
  const runs = tx
    .select()
    .from(providerAccountProfileAuthRuns)
    .where(
      and(
        isNull(providerAccountProfileAuthRuns.releasedAt),
        or(
          ne(providerAccountProfileAuthRuns.ownerServerEpoch, ownerServerEpoch),
          and(
            lte(providerAccountProfileAuthRuns.deadlineAt, args.now),
            isNull(providerAccountProfileAuthRuns.quiescentAt),
            ne(providerAccountProfileAuthRuns.phase, "uncertain"),
          ),
          lte(providerAccountProfileAuthRuns.captureLeaseUntil, args.now),
        ),
      ),
    )
    .orderBy(
      asc(providerAccountProfileAuthRuns.updatedAt),
      asc(providerAccountProfileAuthRuns.runId),
    )
    .limit(args.limit)
    .all();
  return runs.map((run) =>
    update(tx, run, {
      phase: "uncertain",
      ownerServerEpoch,
      reason:
        run.ownerServerEpoch !== ownerServerEpoch
          ? "server_restart"
          : run.captureLeaseUntil !== null && run.captureLeaseUntil <= args.now
            ? "capture_lease_expired"
            : "deadline_expired",
      captureClaimToken: null,
      captureLeaseUntil: null,
      updatedAt: Math.max(args.now, run.updatedAt),
    }),
  );
}
export function markProviderAccountProfileAuthUncertainInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    now: number;
  },
): ProviderAccountProfileAuthRun {
  const run = requireRun(tx, args.run, args.now);
  requireUnreleased(run);
  return update(tx, run, {
    phase: "uncertain",
    reason: "transport_uncertain",
    captureClaimToken: null,
    captureLeaseUntil: null,
    updatedAt: args.now,
  });
}
export function claimProviderAccountProfileAuthCaptureInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    now: number;
    leaseUntil: number;
  },
): {
  run: ProviderAccountProfileAuthRun;
  claim: ProviderAccountProfileAuthCaptureClaim;
} {
  const run = requireRun(tx, args.run, args.now);
  requireUnreleased(run);
  requireNativeContext(run);
  if (
    run.phase !== "awaiting_capture" ||
    run.quiescentAt === null ||
    run.cancelRequestedAt !== null ||
    !Number.isSafeInteger(args.leaseUntil) ||
    args.leaseUntil <= args.now ||
    args.leaseUntil > args.now + 30_000
  )
    conflict();
  requireAdmissionContext(tx, run, args.now);
  requireFreshProfile(tx, run);
  const captureClaimToken = randomUUID();
  const changed = update(tx, run, {
    phase: "capturing",
    captureClaimToken,
    captureLeaseUntil: args.leaseUntil,
    updatedAt: args.now,
  });
  return {
    run: changed,
    claim: {
      kind: "provider-profile-auth-capture",
      run: providerAccountProfileAuthRunRef(changed, args.run.ownerServerEpoch),
      token: captureClaimToken,
      leaseUntil: args.leaseUntil,
    },
  };
}
function requireCapture(
  tx: DbTransaction,
  claim: ProviderAccountProfileAuthCaptureClaim,
  now: number,
): ProviderAccountProfileAuthRun {
  if (claim.kind !== "provider-profile-auth-capture") invalid();
  const run = requireRun(tx, claim.run, now);
  if (
    run.phase !== "capturing" ||
    run.releasedAt !== null ||
    run.quiescentAt === null ||
    run.cancelRequestedAt !== null ||
    run.captureClaimToken !== claim.token ||
    run.captureLeaseUntil !== claim.leaseUntil ||
    claim.leaseUntil <= now
  )
    conflict();
  requireAdmissionContext(tx, run, now);
  if (getProviderAccountProfileRevocation(tx, run) !== null) conflict();
  return run;
}
export function assertProviderAccountProfileAuthCaptureInTransaction(
  tx: DbTransaction,
  args: {
    hostId: string;
    providerId: string;
    identity: ProviderCurrentAccountIdentity;
    claim?: ProviderAccountProfileAuthCaptureClaim;
    fence?: ProviderAccountProfileAuthCaptureFence;
    now: number;
  },
): ProviderAccountProfileAuthRun | null {
  requireTime(args.now);
  if (args.claim !== undefined && args.fence !== undefined) conflict();
  if (args.identity.profile.kind === "current") {
    if (args.claim !== undefined || args.fence !== undefined) conflict();
    return null;
  }
  const scope = {
    hostId: args.hostId,
    providerId: args.providerId,
    profileId: args.identity.profile.profileId,
  };
  const active = getActiveProviderAccountProfileAuthRun(tx, scope);
  if (args.claim === undefined) {
    if (active !== null) conflict();
    const currentFence = getProviderAccountProfileAuthCaptureFence(tx, scope);
    if (args.fence !== undefined) {
      if (
        !isDeepStrictEqual(currentFence, parse(captureFenceSchema, args.fence))
      )
        conflict();
      return null;
    }
    const existing = getProviderAccountProfileBindingHistory(tx, scope);
    if (
      existing !== null &&
      existing.revokedAt === null &&
      isDeepStrictEqual(existing.identity, args.identity)
    )
      return null;
    if (currentFence.generation !== 0) conflict();
    return null;
  }
  const run = requireCapture(tx, args.claim, args.now);
  if (
    active?.runId !== run.runId ||
    run.hostId !== scope.hostId ||
    run.providerId !== scope.providerId ||
    run.profileId !== scope.profileId ||
    args.identity.profile.fingerprint !== run.profileFingerprint
  )
    conflict();
  requireFreshProfile(tx, scope);
  return run;
}
export function completeProviderAccountProfileAuthCaptureInTransaction(
  tx: DbTransaction,
  args: {
    claim: ProviderAccountProfileAuthCaptureClaim;
    bindingId: string;
    now: number;
  },
): ProviderAccountProfileAuthRun {
  const run = requireCapture(tx, args.claim, args.now);
  const binding = getProviderAccountBinding(tx, args.bindingId);
  if (
    binding === null ||
    binding.revokedAt !== null ||
    binding.hostId !== run.hostId ||
    binding.providerId !== run.providerId ||
    binding.identity.profile.kind !== "registered" ||
    binding.identity.profile.profileId !== run.profileId ||
    binding.identity.profile.fingerprint !== run.profileFingerprint ||
    binding.createdAt < run.updatedAt
  )
    conflict();
  return update(tx, run, {
    phase: "captured",
    capturedBindingId: binding.id,
    releasedAt: args.now,
    finishedAt: run.finishedAt ?? args.now,
    captureClaimToken: null,
    captureLeaseUntil: null,
    updatedAt: args.now,
  });
}
