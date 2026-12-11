import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, asc, desc, eq, isNull, isNotNull, gt, lt, lte, ne, or, sql, max } from "drizzle-orm";
import { z } from "zod";
import { providerAccountProfileIdSchema, type ProviderCurrentAccountIdentity } from "@bb/domain";
import {
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperCurrentAuthoritySchema,
  internalProviderAuthKeeperLeasePinSchema,
  internalProviderAuthKeeperRunBindingSchema,
  internalProviderAuthKeeperBindingAckSchema,
  internalProviderAuthKeeperNativeAdmissionSchema,
  internalProviderAuthKeeperBindingHashInput,
  internalProviderAuthKeeperNoCreateFencePayloadSchema,
  internalProviderAuthKeeperCleanupGrantSchema,
  internalProviderAuthKeeperBindingObservationSchema,
  internalProviderAuthKeeperRetirementEvidenceSchema,
  internalProviderAuthKeeperServerRetirementCasSchema,
  internalProviderAuthKeeperRenewalGrantSchema,
  internalProviderAuthKeeperRenewalAuthoritySchema,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperProofFactHashInput,
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  type InternalProviderAuthKeeperAttemptPin,
  type InternalProviderAuthKeeperLeasePin,
  type InternalProviderAuthKeeperRunBinding,
  type InternalProviderAuthKeeperBindingAck,
  type InternalProviderAuthKeeperCleanupGrant,
  type InternalProviderAuthKeeperBindingObservation,
  type InternalProviderAuthKeeperRetirementEvidence,
  type InternalProviderAuthKeeperServerRetirementCas,
  type InternalProviderAuthKeeperRenewalGrant,
  type InternalProviderAuthKeeperRenewalAuthority,
} from "@bb/domain/internal-provider-auth-keeper";
import type { DbConnection, DbQueryConnection, DbTransaction } from "../connection.js";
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
export type ProviderAccountProfileAuthRun = typeof providerAccountProfileAuthRuns.$inferSelect;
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
  keeperStateHash: fingerprint,
});
export type ProviderAccountProfileAuthRunRef = z.infer<typeof refSchema>;
const keeperCleanupClaimSchema = z.strictObject({
  ownerServerEpoch: z.string().uuid(),
  issuedAt: time,
  grant: internalProviderAuthKeeperCleanupGrantSchema,
});
const keeperRetirementProofSchema = z.strictObject({
  evidence: internalProviderAuthKeeperRetirementEvidenceSchema,
  retirementCas: internalProviderAuthKeeperServerRetirementCasSchema,
});
export type ProviderAccountProfileAuthKeeperCleanupClaim = z.infer<typeof keeperCleanupClaimSchema>;
export type ProviderAccountProfileAuthKeeperRetirementProof = z.infer<
  typeof keeperRetirementProofSchema
>;
export interface ProviderAccountProfileAuthKeeperMetadata {
  attempt: InternalProviderAuthKeeperAttemptPin | null;
  lease: InternalProviderAuthKeeperLeasePin | null;
  bindingIntent: InternalProviderAuthKeeperRunBinding | null;
  bindingAck: InternalProviderAuthKeeperBindingAck | null;
  cleanupClaim: ProviderAccountProfileAuthKeeperCleanupClaim | null;
  retirementProof: ProviderAccountProfileAuthKeeperRetirementProof | null;
  renewalGrant: InternalProviderAuthKeeperRenewalGrant | null;
}
function readKeeperJson<T>(schema: z.ZodType<T>, value: string | null): T | null {
  if (value === null) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    invalid();
  }
  return parse(schema, decoded);
}
export function providerAccountProfileAuthKeeperMetadata(
  run: ProviderAccountProfileAuthRun,
): ProviderAccountProfileAuthKeeperMetadata {
  return {
    attempt: readKeeperJson(internalProviderAuthKeeperAttemptPinSchema, run.keeperAttemptPin),
    lease: readKeeperJson(internalProviderAuthKeeperLeasePinSchema, run.keeperLeasePin),
    bindingIntent: readKeeperJson(
      internalProviderAuthKeeperRunBindingSchema,
      run.keeperBindingIntent,
    ),
    bindingAck: readKeeperJson(internalProviderAuthKeeperBindingAckSchema, run.keeperBindingAck),
    cleanupClaim: readKeeperJson(keeperCleanupClaimSchema, run.keeperCleanupClaim),
    retirementProof: readKeeperJson(keeperRetirementProofSchema, run.keeperRetirementProof),
    renewalGrant: readKeeperJson(
      internalProviderAuthKeeperRenewalGrantSchema,
      run.keeperRenewalGrant,
    ),
  };
}
function keeperHash(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(internalProviderAuthKeeperHashInput(domain, value))
    .digest("hex");
}
function keeperAttemptHash(attempt: InternalProviderAuthKeeperAttemptPin): string {
  return keeperHash(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt, attempt);
}
function keeperLeaseHash(lease: InternalProviderAuthKeeperLeasePin): string {
  return keeperHash(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin, lease);
}
function requireKeeperAttempt(run: ProviderAccountProfileAuthRun) {
  const metadata = providerAccountProfileAuthKeeperMetadata(run);
  const attempt = metadata.attempt;
  if (
    attempt === null ||
    attempt.hostId !== run.hostId ||
    attempt.providerId !== run.providerId ||
    attempt.profileId !== run.profileId ||
    attempt.runId !== run.runId ||
    attempt.generation !== run.generation ||
    attempt.originalHostSessionId !== run.hostSessionId ||
    attempt.deadlineAt !== run.deadlineAt
    || (attempt.operation ?? "sign-in") !== run.operation
  )
    conflict();
  if (metadata.lease !== null && metadata.lease.attemptPinHash !== keeperAttemptHash(attempt))
    conflict();
  return { ...metadata, attempt };
}
function expectedKeeperBinding(
  run: ProviderAccountProfileAuthRun,
  attempt: InternalProviderAuthKeeperAttemptPin,
): InternalProviderAuthKeeperRunBinding {
  requireNativeContext(run);
  return parse(internalProviderAuthKeeperRunBindingSchema, {
    ownerServerEpoch: attempt.originalOwnerServerEpoch,
    runId: run.runId,
    generation: run.generation,
    bridgeEpoch: run.bridgeEpoch,
    deadlineAt: run.deadlineAt,
  });
}
function requireKeeperLease(run: ProviderAccountProfileAuthRun) {
  const metadata = requireKeeperAttempt(run);
  if (metadata.lease === null || run.contextDispatchClaimedAt === null) conflict();
  if (metadata.retirementProof !== null) {
    const proof = metadata.retirementProof;
    const reference =
      proof.evidence.kind === "native-retired"
        ? { kind: "native-retired", id: proof.evidence.terminalProofId }
        : { kind: "no-created", id: proof.evidence.decision.fenceDecisionId };
    if (
      proof.retirementCas.attemptPinHash !== keeperAttemptHash(metadata.attempt) ||
      proof.retirementCas.leasePinHash !== keeperLeaseHash(metadata.lease) ||
      !isDeepStrictEqual(proof.retirementCas.proofRef, reference) ||
      proof.retirementCas.evidenceDigest !==
        createHash("sha256")
          .update(internalProviderAuthKeeperProofFactHashInput(proof.evidence))
          .digest("hex")
    )
      conflict();
  }
  return { ...metadata, lease: metadata.lease };
}
const observationSchema = z.strictObject({
  state: z.enum(providerAccountProfileAuthNativeStateValues),
  quiescent: z.boolean(),
  reason: z.enum(providerAccountProfileAuthReasonValues).optional(),
});
export type ProviderAccountProfileAuthObservation = z.infer<typeof observationSchema>;
const captureFenceSchema = scopeSchema.extend({
  kind: z.literal("provider-profile-auth-capture-fence"),
  generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export type ProviderAccountProfileAuthCaptureFence = z.infer<typeof captureFenceSchema>;

export function getProviderAccountProfileAuthCaptureFence(
  db: DbQueryConnection,
  scope: z.infer<typeof scopeSchema>,
): ProviderAccountProfileAuthCaptureFence {
  const selected = parse(scopeSchema, scope);
  const state = db
    .select({
      generation:
        sql<number>`COALESCE(MAX(${providerAccountProfileAuthRuns.generation}), 0)`.mapWith(Number),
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
    keeperStateHash: createHash("sha256")
      .update(
        JSON.stringify([
          run.contextDispatchClaimedAt,
          run.keeperAttemptPin,
          run.keeperLeasePin,
          run.keeperBindingIntent,
          run.keeperBindingAck,
          run.keeperCleanupClaim,
          run.keeperRetirementProof,
          run.keeperRenewalGrant,
        ]),
      )
      .digest("hex"),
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
export function isProviderAccountProfileSignedOut(db: DbQueryConnection, scope: z.infer<typeof scopeSchema>): boolean {
  const selected = parse(scopeSchema, scope);
  return db.select({ phase: providerAccountProfileAuthRuns.phase }).from(providerAccountProfileAuthRuns)
    .where(and(eq(providerAccountProfileAuthRuns.hostId, selected.hostId), eq(providerAccountProfileAuthRuns.providerId, selected.providerId),
      eq(providerAccountProfileAuthRuns.profileId, selected.profileId),
      or(eq(providerAccountProfileAuthRuns.phase, "logged_out"), eq(providerAccountProfileAuthRuns.phase, "captured"))))
    .orderBy(desc(providerAccountProfileAuthRuns.generation)).limit(1).get()?.phase === "logged_out";
}
export function listProviderAccountSignedOutProfileIds(db: DbQueryConnection, scope: { hostId: string; providerId: string }): string[] {
  const t = providerAccountProfileAuthRuns;
  return db.select({ profileId: t.profileId,
    lastLogout: max(sql<number>`CASE WHEN ${t.phase} = 'logged_out' THEN ${t.generation} ELSE 0 END`).as("last_logout"),
    lastCapture: max(sql<number>`CASE WHEN ${t.phase} = 'captured' THEN ${t.generation} ELSE 0 END`).as("last_capture"),
  }).from(t)
    .where(and(eq(t.hostId, scope.hostId), eq(t.providerId, scope.providerId), or(eq(t.phase, "logged_out"), eq(t.phase, "captured"))))
    .groupBy(t.profileId).all().filter(row => (row.lastLogout ?? 0) > (row.lastCapture ?? 0)).map(row => row.profileId);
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
  const project = db.select().from(projects).where(eq(projects.id, run.projectId)).get();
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
function requireAvailableProfile(db: DbQueryConnection, scope: z.infer<typeof scopeSchema>): void {
  if (
    getProviderAccountProfileRevocation(db, scope) !== null ||
    getProviderAccountProfileBindingHistory(db, scope)?.revokedAt != null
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
        eq(providerAccountProfileAuthRuns.ownerServerEpoch, run.ownerServerEpoch),
        eq(providerAccountProfileAuthRuns.phase, run.phase),
        eq(providerAccountProfileAuthRuns.updatedAt, run.updatedAt),
        run.contextDispatchClaimedAt === null
          ? isNull(providerAccountProfileAuthRuns.contextDispatchClaimedAt)
          : eq(
              providerAccountProfileAuthRuns.contextDispatchClaimedAt,
              run.contextDispatchClaimedAt,
            ),
        run.keeperAttemptPin === null
          ? isNull(providerAccountProfileAuthRuns.keeperAttemptPin)
          : eq(providerAccountProfileAuthRuns.keeperAttemptPin, run.keeperAttemptPin),
        run.keeperLeasePin === null
          ? isNull(providerAccountProfileAuthRuns.keeperLeasePin)
          : eq(providerAccountProfileAuthRuns.keeperLeasePin, run.keeperLeasePin),
        run.keeperBindingIntent === null
          ? isNull(providerAccountProfileAuthRuns.keeperBindingIntent)
          : eq(providerAccountProfileAuthRuns.keeperBindingIntent, run.keeperBindingIntent),
        run.keeperBindingAck === null
          ? isNull(providerAccountProfileAuthRuns.keeperBindingAck)
          : eq(providerAccountProfileAuthRuns.keeperBindingAck, run.keeperBindingAck),
        run.keeperCleanupClaim === null
          ? isNull(providerAccountProfileAuthRuns.keeperCleanupClaim)
          : eq(providerAccountProfileAuthRuns.keeperCleanupClaim, run.keeperCleanupClaim),
        run.keeperRetirementProof === null
          ? isNull(providerAccountProfileAuthRuns.keeperRetirementProof)
          : eq(providerAccountProfileAuthRuns.keeperRetirementProof, run.keeperRetirementProof),
        run.keeperRenewalGrant === null
          ? isNull(providerAccountProfileAuthRuns.keeperRenewalGrant)
          : eq(providerAccountProfileAuthRuns.keeperRenewalGrant, run.keeperRenewalGrant),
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
    launchDigest: string;
    operation?: "logout";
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
      launchDigest: fingerprint,
      operation: z.literal("logout").optional(),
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
        ...(admission.operation === "logout" ? ["logout"] : []),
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
        eq(providerAccountProfileAuthRuns.clientRequestId, admission.clientRequestId),
      ),
    )
    .get();
  if (previous !== undefined) {
    if (previous.requestHash !== requestHash) conflict();
    return { run: previous, created: false };
  }
  if (admission.deadlineAt <= args.now || admission.deadlineAt > args.now + 15 * 60_000) invalid();
  requireAdmissionContext(tx, admission, args.now);
  requireAvailableProfile(tx, admission);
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
  const session = tx
    .select()
    .from(hostDaemonSessions)
    .where(eq(hostDaemonSessions.id, admission.hostSessionId))
    .get();
  if (session === undefined || session.credentialEnrollmentId === null) conflict();
  const runId = "profile_auth_" + randomUUID();
  const keeperAttempt = parse(internalProviderAuthKeeperAttemptPinSchema, {
    version: 1,
    ...(admission.operation === "logout" ? { operation: "logout" } : {}),
    hostId: admission.hostId,
    providerId: admission.providerId,
    profileId: admission.profileId,
    runId,
    generation,
    originalOwnerServerEpoch: admission.ownerServerEpoch,
    originalHostSessionId: admission.hostSessionId,
    originalEnrollmentId: session.credentialEnrollmentId,
    originalDaemonIncarnation: session.instanceId,
    deadlineAt: admission.deadlineAt,
    launchDigest: admission.launchDigest,
  });
  const run = tx
    .insert(providerAccountProfileAuthRuns)
    .values({
      runId,
      keeperAttemptPin: internalProviderAuthKeeperCanonicalJson(keeperAttempt),
      operation: admission.operation ?? "sign-in",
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
    leasePin: InternalProviderAuthKeeperLeasePin;
    now: number;
  },
): ProviderAccountProfileAuthRun {
  const run = requireRun(tx, args.run, args.now);
  requireUnreleased(run);
  if (run.phase !== "preparing" || run.cancelRequestedAt !== null || run.deadlineAt <= args.now)
    conflict();
  requireAdmissionContext(tx, run, args.now);
  requireAvailableProfile(tx, run);
  const metadata = requireKeeperAttempt(run);
  const lease = parse(internalProviderAuthKeeperLeasePinSchema, args.leasePin);
  if (
    run.contextDispatchClaimedAt === null ||
    lease.attemptPinHash !== keeperAttemptHash(metadata.attempt) ||
    (metadata.lease !== null && !isDeepStrictEqual(metadata.lease, lease))
  )
    conflict();
  return update(tx, run, {
    keeperLeasePin: internalProviderAuthKeeperCanonicalJson(lease),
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
  const keeper = requireKeeperLease(run);
  if (run.phase !== "reserved") return { run, claimed: false };
  if (
    run.cancelRequestedAt !== null ||
    run.dispatchClaimedAt !== null ||
    run.keeperCleanupClaim !== null ||
    run.keeperRetirementProof !== null ||
    run.deadlineAt <= args.now
  )
    conflict();
  requireAdmissionContext(tx, run, args.now);
  requireAvailableProfile(tx, run);
  return {
    run: update(tx, run, {
      phase: "dispatching",
      keeperBindingIntent: internalProviderAuthKeeperCanonicalJson(
        expectedKeeperBinding(run, keeper.attempt),
      ),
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
    run.dispatchClaimedAt !== null ||
    run.contextDispatchClaimedAt !== null ||
    run.keeperAttemptPin === null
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
  logged_out: 4,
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
  if ((observed.state === "logged_out" && run.operation !== "logout") ||
      (observed.state === "awaiting_capture" && run.operation === "logout")) conflict();
  if (observed.quiescent && ["starting", "waiting", "closing"].includes(observed.state)) invalid();
  requireNativeContext(run);
  if (run.dispatchClaimedAt === null) conflict();
  if (run.releasedAt !== null || run.phase === "capturing")
    return { run, applied: false, canReturnPrompt: false };
  requireSession(tx, run, args.now, true);
  if (run.keeperRetirementProof !== null) return { run, applied: false, canReturnPrompt: false };
  if (observed.quiescent)
    return {
      run: update(tx, run, {
        phase: "uncertain",
        nativeState: observed.state,
        reason: "quiescence_unknown",
        updatedAt: args.now,
      }),
      applied: true,
      canReturnPrompt: false,
    };
  const revoked = getProviderAccountProfileRevocation(tx, run) !== null;
  const cancelled = run.cancelRequestedAt !== null || revoked;
  if (cancelled && observed.state === "awaiting_capture" && observed.quiescent) {
    const changed = update(tx, run, {
      phase: "closing",
      nativeState: observed.state,
      quiescentAt: run.quiescentAt ?? args.now,
      finishedAt: run.finishedAt ?? args.now,
      updatedAt: args.now,
    });
    return { run: changed, applied: true, canReturnPrompt: false };
  }
  if (cancelled && ["starting", "waiting", "awaiting_capture"].includes(observed.state))
    return { run, applied: false, canReturnPrompt: false };
  if (run.nativeState !== null && nativeRank[observed.state] < nativeRank[run.nativeState])
    return { run, applied: false, canReturnPrompt: false };
  if (run.quiescentAt !== null && !observed.quiescent)
    return { run, applied: false, canReturnPrompt: false };
  const terminal = ["logged_out", "cancelled", "expired", "failed"].includes(observed.state);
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
      if (!(error instanceof ProviderAccountProfileAuthRunStateError)) throw error;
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
    quiescentAt: observed.quiescent ? (run.quiescentAt ?? args.now) : run.quiescentAt,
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
      !cancelled && promptContextCurrent && changed.phase === "waiting" && !observed.quiescent,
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
  if (run.releasedAt !== null) return run;
  if (run.keeperRetirementProof !== null) {
    const keeper = requireKeeperLease(run);
    if (keeper.retirementProof === null || run.quiescentAt === null) conflict();
    return update(tx, run, {
      phase: "cancelled",
      reason: "cancelled",
      cancelRequestedAt: run.cancelRequestedAt ?? args.now,
      captureClaimToken: null,
      captureLeaseUntil: null,
      finishedAt: run.finishedAt ?? args.now,
      releasedAt: args.now,
      updatedAt: args.now,
    });
  }
  if (run.cancelRequestedAt !== null) return run;
  if (
    ["preparing", "reserved"].includes(run.phase) &&
    run.dispatchClaimedAt === null &&
    run.contextDispatchClaimedAt === null &&
    run.keeperAttemptPin !== null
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
    cancelRequestedAt: run.cancelRequestedAt ?? Math.max(args.now, run.createdAt),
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
  if (run === null || run.quiescentAt === null || run.keeperRetirementProof === null) return run;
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
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 128) invalid();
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
export function settleProviderAccountProfileAuthQuiescentOrphanInTransaction(
  tx: DbTransaction,
  args: { run: ProviderAccountProfileAuthRunRef; now: number },
): ProviderAccountProfileAuthRun {
  const run = requireRun(tx, args.run, args.now);
  if (run.releasedAt !== null) return run;
  const keeper = requireKeeperLease(run);
  if (
    keeper.retirementProof === null ||
    run.quiescentAt === null ||
    !["uncertain", "closing"].includes(run.phase) ||
    run.captureClaimToken !== null ||
    run.captureLeaseUntil !== null ||
    getActiveProviderAccountProfileAuthRun(tx, {
      hostId: run.hostId, providerId: run.providerId, profileId: run.profileId,
    })?.runId !== run.runId
  )
    conflict();
  const revoked = getProviderAccountProfileRevocation(tx, run) !== null;
  const phase = revoked || run.cancelRequestedAt !== null
    ? "cancelled" : args.now >= run.deadlineAt ? "expired" : "failed";
  return update(tx, run, {
    phase,
    reason: revoked ? "revoked" : run.reason,
    finishedAt: run.finishedAt ?? args.now,
    releasedAt: args.now,
    updatedAt: args.now,
  });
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
  const keeper = requireKeeperLease(run);
  if (
    keeper.retirementProof?.evidence.kind !== "native-retired" ||
    keeper.retirementProof.evidence.source !== "owner-ipc" ||
    keeper.bindingIntent === null ||
    !isDeepStrictEqual(keeper.retirementProof.evidence.binding, keeper.bindingIntent)
  )
    conflict();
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
  requireAvailableProfile(tx, run);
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
  const keeper = requireKeeperLease(run);
  if (
    keeper.retirementProof?.evidence.kind !== "native-retired" ||
    keeper.retirementProof.evidence.source !== "owner-ipc" ||
    keeper.bindingIntent === null ||
    !isDeepStrictEqual(keeper.retirementProof.evidence.binding, keeper.bindingIntent)
  )
    conflict();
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
      if (!isDeepStrictEqual(currentFence, parse(captureFenceSchema, args.fence))) conflict();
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
  requireAvailableProfile(tx, scope);
  return run;
}
export function completeProviderAccountProfileAuthCaptureInTransaction(
  tx: DbTransaction,
  args: {
    claim: ProviderAccountProfileAuthCaptureClaim;
    bindingId: string;
    identity: ProviderCurrentAccountIdentity;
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
    !isDeepStrictEqual(binding.identity, args.identity)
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

export function claimProviderAccountProfileAuthContextDispatchInTransaction(
  tx: DbTransaction,
  args: { run: ProviderAccountProfileAuthRunRef; now: number },
): { run: ProviderAccountProfileAuthRun; claimed: boolean } {
  const run = requireRun(tx, args.run, args.now);
  requireUnreleased(run);
  requireKeeperAttempt(run);
  if (run.contextDispatchClaimedAt !== null) return { run, claimed: false };
  if (run.phase !== "preparing" || run.cancelRequestedAt !== null || run.deadlineAt <= args.now)
    conflict();
  requireAdmissionContext(tx, run, args.now);
  requireAvailableProfile(tx, run);
  return {
    run: update(tx, run, { contextDispatchClaimedAt: args.now, updatedAt: args.now }),
    claimed: true,
  };
}

export function pinProviderAccountProfileAuthKeeperLeaseInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    leasePin: InternalProviderAuthKeeperLeasePin;
    now: number;
  },
): ProviderAccountProfileAuthRun {
  const run = requireRun(tx, args.run, args.now);
  requireUnreleased(run);
  const metadata = requireKeeperAttempt(run);
  const lease = parse(internalProviderAuthKeeperLeasePinSchema, args.leasePin);
  if (
    run.contextDispatchClaimedAt === null ||
    lease.attemptPinHash !== keeperAttemptHash(metadata.attempt)
  )
    conflict();
  if (metadata.lease !== null) {
    if (!isDeepStrictEqual(metadata.lease, lease)) conflict();
    return run;
  }
  return update(tx, run, {
    keeperLeasePin: internalProviderAuthKeeperCanonicalJson(lease),
    updatedAt: args.now,
  });
}

export function recordProviderAccountProfileAuthKeeperBindingAckInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    bindingAck: InternalProviderAuthKeeperBindingAck;
    now: number;
  },
): ProviderAccountProfileAuthRun {
  const run = requireRun(tx, args.run, args.now);
  requireUnreleased(run);
  const metadata = requireKeeperLease(run);
  const acknowledgement = parse(internalProviderAuthKeeperBindingAckSchema, args.bindingAck);
  if (
    metadata.retirementProof?.evidence.kind === "native-retired" &&
    metadata.retirementProof.evidence.binding === null
  )
    conflict();
  if (
    metadata.bindingIntent === null ||
    !isDeepStrictEqual(metadata.bindingIntent, expectedKeeperBinding(run, metadata.attempt)) ||
    acknowledgement.attemptPinHash !== keeperAttemptHash(metadata.attempt) ||
    acknowledgement.leasePinHash !== keeperLeaseHash(metadata.lease) ||
    acknowledgement.ack.leaseId !== metadata.lease.leaseId ||
    acknowledgement.ack.anchorIncarnation !== metadata.lease.anchorIncarnation ||
    acknowledgement.ack.workerIncarnation !== metadata.lease.workerIncarnation ||
    acknowledgement.ack.deadlineAt !== run.deadlineAt ||
    acknowledgement.ack.digest !==
      createHash("sha256")
        .update(
          internalProviderAuthKeeperBindingHashInput(
            metadata.bindingIntent,
            parse(internalProviderAuthKeeperNativeAdmissionSchema, {
              ...(run.operation === "logout" ? { operation: "logout" } : {}),
              hostId: run.hostId,
              hostSessionId: run.hostSessionId,
              providerId: run.providerId,
              profileId: run.profileId,
              profileFingerprint: run.profileFingerprint,
              runId: run.runId,
              generation: run.generation,
              bridgeEpoch: run.bridgeEpoch,
              deadlineAt: run.deadlineAt,
            }),
          ),
        )
        .digest("hex")
  )
    conflict();
  requireSession(tx, run, args.now, true);
  if (metadata.attempt.originalOwnerServerEpoch !== run.ownerServerEpoch) conflict();
  if (metadata.bindingAck !== null) {
    if (!isDeepStrictEqual(metadata.bindingAck, acknowledgement)) conflict();
    return run;
  }
  return update(tx, run, {
    keeperBindingAck: internalProviderAuthKeeperCanonicalJson(acknowledgement),
    updatedAt: args.now,
  });
}

function requireKeeperCurrentAuthority(
  tx: DbTransaction,
  hostId: string,
  sessionId: string,
  now: number,
) {
  parse(token, sessionId);
  requireSession(tx, { hostId, hostSessionId: sessionId }, now, true);
  const session = tx
    .select()
    .from(hostDaemonSessions)
    .where(eq(hostDaemonSessions.id, sessionId))
    .get();
  if (session === undefined || session.credentialEnrollmentId === null) conflict();
  return {
    currentEnrollmentId: parse(z.string().min(1).max(256), session.credentialEnrollmentId),
    currentHostSessionId: session.id,
    currentDaemonIncarnation: parse(z.string().uuid(), session.instanceId),
  };
}

export function claimProviderAccountProfileAuthKeeperCleanupInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    currentHostSessionId: string;
    bindingObservation: InternalProviderAuthKeeperBindingObservation;
    expiresAt: number;
    now: number;
  },
): { run: ProviderAccountProfileAuthRun; claim: ProviderAccountProfileAuthKeeperCleanupClaim } {
  const run = requireRun(tx, args.run, args.now);
  const metadata = requireKeeperLease(run);
  const current = requireKeeperCurrentAuthority(
    tx,
    run.hostId,
    args.currentHostSessionId,
    args.now,
  );
  const observation = parse(
    internalProviderAuthKeeperBindingObservationSchema,
    args.bindingObservation,
  );
  if (
    observation.kind === "uncertain" &&
    (run.dispatchClaimedAt !== null || metadata.bindingIntent !== null)
  )
    conflict();
  const binding = observation.kind === "observed" ? observation.binding : null;
  if (binding === null && metadata.bindingAck !== null) conflict();
  if (binding !== null && !isDeepStrictEqual(binding, metadata.bindingIntent)) conflict();
  if (run.captureClaimToken !== null || run.captureLeaseUntil !== null) conflict();
  if (metadata.retirementProof !== null || run.releasedAt !== null) conflict();
  if (
    !Number.isSafeInteger(args.expiresAt) ||
    args.expiresAt <= args.now ||
    args.expiresAt > args.now + 30_000
  )
    invalid();
  if (metadata.cleanupClaim !== null && metadata.cleanupClaim.grant.expiresAt > args.now) {
    if (
      metadata.cleanupClaim.ownerServerEpoch !== run.ownerServerEpoch ||
      !isDeepStrictEqual(metadata.cleanupClaim.grant.binding, binding) ||
      metadata.cleanupClaim.grant.currentEnrollmentId !== current.currentEnrollmentId ||
      metadata.cleanupClaim.grant.currentHostSessionId !== current.currentHostSessionId ||
      metadata.cleanupClaim.grant.currentDaemonIncarnation !== current.currentDaemonIncarnation
    )
      conflict();
    return { run, claim: metadata.cleanupClaim };
  }
  const claim = parse(keeperCleanupClaimSchema, {
    ownerServerEpoch: run.ownerServerEpoch,
    issuedAt: args.now,
    grant: {
      grantId: randomUUID(),
      hostId: run.hostId,
      leaseId: metadata.lease.leaseId,
      leasePinHash: keeperLeaseHash(metadata.lease),
      originalEnrollmentId: metadata.attempt.originalEnrollmentId,
      ...current,
      attemptPinHash: keeperAttemptHash(metadata.attempt),
      binding,
      expiresAt: args.expiresAt,
    },
  });
  return {
    run: update(tx, run, {
      keeperCleanupClaim: internalProviderAuthKeeperCanonicalJson(claim),
      updatedAt: args.now,
    }),
    claim,
  };
}

function requireKeeperGrantMembership(
  run: ProviderAccountProfileAuthRun,
  metadata: ReturnType<typeof requireKeeperLease>,
  grant: InternalProviderAuthKeeperCleanupGrant,
): void {
  if (
    grant.hostId !== run.hostId ||
    grant.leaseId !== metadata.lease.leaseId ||
    grant.leasePinHash !== keeperLeaseHash(metadata.lease) ||
    grant.attemptPinHash !== keeperAttemptHash(metadata.attempt) ||
    grant.originalEnrollmentId !== metadata.attempt.originalEnrollmentId ||
    (grant.binding === null && metadata.bindingAck !== null) ||
    (grant.binding !== null && !isDeepStrictEqual(grant.binding, metadata.bindingIntent))
  )
    conflict();
}

export function recordProviderAccountProfileAuthKeeperRetirementInTransaction(
  tx: DbTransaction,
  args: {
    run: ProviderAccountProfileAuthRunRef;
    evidence: InternalProviderAuthKeeperRetirementEvidence;
    cleanupClaim: ProviderAccountProfileAuthKeeperCleanupClaim | null;
    state: "awaiting_capture" | "logged_out" | "cancelled" | "expired" | "failed";
    now: number;
  },
): {
  run: ProviderAccountProfileAuthRun;
  proof: ProviderAccountProfileAuthKeeperRetirementProof;
  applied: boolean;
} {
  const run = requireRun(tx, args.run, args.now);
  const metadata = requireKeeperLease(run);
  const evidence = parse(internalProviderAuthKeeperRetirementEvidenceSchema, args.evidence);
  const claim = parse(keeperCleanupClaimSchema.nullable(), args.cleanupClaim);
  const state = parse(z.enum(["awaiting_capture", "logged_out", "cancelled", "expired", "failed"]), args.state);
  if ((state === "logged_out" && run.operation !== "logout") ||
      (state === "awaiting_capture" && run.operation === "logout")) conflict();
  if (run.captureClaimToken !== null || run.captureLeaseUntil !== null) conflict();
  let proofRef: InternalProviderAuthKeeperServerRetirementCas["proofRef"];
  const fromOwner = evidence.kind === "native-retired" && evidence.source === "owner-ipc";
  if (fromOwner) {
    if (
      claim !== null ||
      evidence.cleanupGrantId !== null ||
      evidence.cleanupAuthorityDigest !== null ||
      metadata.attempt.originalOwnerServerEpoch !== run.ownerServerEpoch ||
      evidence.binding === null ||
      !isDeepStrictEqual(evidence.binding, metadata.bindingIntent)
    )
      conflict();
    requireSession(tx, run, args.now, true);
    const authority = requireKeeperCurrentAuthority(tx, run.hostId, run.hostSessionId, args.now);
    if (
      authority.currentEnrollmentId !== metadata.attempt.originalEnrollmentId ||
      authority.currentDaemonIncarnation !== metadata.attempt.originalDaemonIncarnation
    )
      conflict();
  } else {
    if (
      claim === null ||
      metadata.cleanupClaim === null ||
      !isDeepStrictEqual(claim, metadata.cleanupClaim) ||
      claim.ownerServerEpoch !== run.ownerServerEpoch
    )
      conflict();
    requireKeeperGrantMembership(run, metadata, claim.grant);
    const authority = requireKeeperCurrentAuthority(
      tx,
      run.hostId,
      claim.grant.currentHostSessionId,
      args.now,
    );
    if (
      authority.currentEnrollmentId !== claim.grant.currentEnrollmentId ||
      authority.currentDaemonIncarnation !== claim.grant.currentDaemonIncarnation
    )
      conflict();
    if (state === "awaiting_capture") conflict();
    const authorityDigest = keeperHash(
      INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.cleanupAuthority,
      claim.grant,
    );
    if (evidence.kind === "native-retired") {
      if (
        evidence.cleanupGrantId !== claim.grant.grantId ||
        evidence.cleanupAuthorityDigest !== authorityDigest ||
        !isDeepStrictEqual(evidence.binding, claim.grant.binding)
      )
        conflict();
    } else {
      if (
        evidence.grantId !== claim.grant.grantId ||
        evidence.currentEnrollmentId !== claim.grant.currentEnrollmentId ||
        evidence.currentHostSessionId !== claim.grant.currentHostSessionId ||
        evidence.currentDaemonIncarnation !== claim.grant.currentDaemonIncarnation ||
        evidence.cleanupAuthorityDigest !== authorityDigest ||
        claim.grant.binding !== null ||
        run.bridgeEpoch !== null ||
        run.profileFingerprint !== null ||
        metadata.bindingIntent !== null ||
        evidence.operationAdmittedAt < claim.issuedAt ||
        evidence.operationAdmittedAt >= claim.grant.expiresAt ||
        evidence.attestedAt < evidence.operationAdmittedAt ||
        evidence.attestedAt > args.now ||
        evidence.decision.operationAdmittedAt >= evidence.decision.winnerGrant.expiresAt ||
        evidence.decision.attemptPinHash !== keeperAttemptHash(metadata.attempt) ||
        evidence.decision.leasePinHash !== keeperLeaseHash(metadata.lease)
      )
        conflict();
      const fencePayload = parse(internalProviderAuthKeeperNoCreateFencePayloadSchema, {
        version: 2,
        kind: "no-create",
        attemptPinHash: evidence.decision.attemptPinHash,
        leasePinHash: evidence.decision.leasePinHash,
        fenceDecisionId: evidence.decision.fenceDecisionId,
        winnerGrant: evidence.decision.winnerGrant,
        operationAdmittedAt: evidence.decision.operationAdmittedAt,
      });
      if (
        evidence.decision.winnerCommitDigest !==
        keeperHash(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.noCreateFence, fencePayload)
      )
        conflict();
      requireKeeperGrantMembership(run, metadata, evidence.decision.winnerGrant);
      if (evidence.decision.winnerGrant.binding !== null) conflict();
    }
  }
  if (evidence.kind === "native-retired") {
    if (
      evidence.attemptPinHash !== keeperAttemptHash(metadata.attempt) ||
      evidence.leaseId !== metadata.lease.leaseId ||
      evidence.keeperIncarnation !== metadata.lease.keeperIncarnation ||
      evidence.anchorIncarnation !== metadata.lease.anchorIncarnation ||
      evidence.workerIncarnation !== metadata.lease.workerIncarnation ||
      evidence.retiredAt < run.createdAt ||
      evidence.retiredAt > args.now
    )
      conflict();
    proofRef = { kind: "native-retired", id: evidence.terminalProofId };
  } else {
    proofRef = { kind: "no-created", id: evidence.decision.fenceDecisionId };
  }
  const evidenceDigest = createHash("sha256")
    .update(internalProviderAuthKeeperProofFactHashInput(evidence))
    .digest("hex");
  if (metadata.retirementProof !== null) {
    if (
      getLatestProviderAccountProfileAuthRun(tx, {
        hostId: run.hostId,
        providerId: run.providerId,
        profileId: run.profileId,
      })?.runId !== run.runId
    )
      conflict();
    if (
      !isDeepStrictEqual(metadata.retirementProof.retirementCas.proofRef, proofRef) ||
      metadata.retirementProof.retirementCas.evidenceDigest !== evidenceDigest
    )
      conflict();
    return { run, proof: metadata.retirementProof, applied: false };
  }
  requireUnreleased(run);
  if (
    getActiveProviderAccountProfileAuthRun(tx, {
      hostId: run.hostId,
      providerId: run.providerId,
      profileId: run.profileId,
    })?.runId !== run.runId
  )
    conflict();
  const revoked = getProviderAccountProfileRevocation(tx, run) !== null;
  if ((state === "awaiting_capture" || state === "logged_out") && !fromOwner) conflict();
  const phase =
    state === "awaiting_capture" && (revoked || run.cancelRequestedAt !== null) ? "closing" : state;
  const proof = parse(keeperRetirementProofSchema, {
    evidence,
    retirementCas: {
      retirementCasId: randomUUID(),
      attemptPinHash: keeperAttemptHash(metadata.attempt),
      leasePinHash: keeperLeaseHash(metadata.lease),
      proofRef,
      evidenceDigest,
      cleanupClaimId: claim?.grant.grantId ?? null,
      appliedAt: args.now,
    },
  });
  return {
    run: update(tx, run, {
      keeperRetirementProof: internalProviderAuthKeeperCanonicalJson(proof),
      phase,
      nativeState: evidence.kind === "native-retired" ? state : null,
      reason: evidence.kind === "no-created" ? "not_dispatched" : revoked ? "revoked" : null,
      quiescentAt: args.now,
      finishedAt: args.now,
      releasedAt: phase === "awaiting_capture" || phase === "closing" ? null : args.now,
      updatedAt: args.now,
    }),
    proof,
    applied: true,
  };
}

export function claimProviderAccountProfileAuthKeeperRenewalInTransaction(
  tx: DbTransaction,
  args: {
    previousRun: ProviderAccountProfileAuthRunRef;
    nextRun: ProviderAccountProfileAuthRunRef;
    currentHostSessionId: string;
    expiresAt: number;
    now: number;
  },
): { run: ProviderAccountProfileAuthRun; grant: InternalProviderAuthKeeperRenewalGrant } {
  const previous = requireRun(tx, args.previousRun, args.now);
  const next = requireRun(tx, args.nextRun, args.now);
  const old = requireKeeperLease(previous);
  const successor = requireKeeperAttempt(next);
  const current = requireKeeperCurrentAuthority(
    tx,
    previous.hostId,
    args.currentHostSessionId,
    args.now,
  );
  if (
    old.retirementProof === null ||
    previous.releasedAt === null ||
    previous.captureClaimToken !== null ||
    previous.captureLeaseUntil !== null ||
    previous.hostId !== next.hostId ||
    previous.providerId !== next.providerId ||
    previous.profileId !== next.profileId ||
    next.generation !== previous.generation + 1 ||
    next.releasedAt !== null ||
    next.phase !== "preparing" ||
    next.contextDispatchClaimedAt === null ||
    successor.lease !== null ||
    next.hostSessionId !== current.currentHostSessionId ||
    successor.attempt.originalEnrollmentId !== current.currentEnrollmentId ||
    successor.attempt.originalDaemonIncarnation !== current.currentDaemonIncarnation ||
    !Number.isSafeInteger(args.expiresAt) ||
    args.expiresAt <= args.now ||
    args.expiresAt > args.now + 30_000
  )
    conflict();
  requireAdmissionContext(tx, next, args.now);
  requireAvailableProfile(tx, next);
  if (
    getActiveProviderAccountProfileAuthRun(tx, {
      hostId: next.hostId,
      providerId: next.providerId,
      profileId: next.profileId,
    })?.runId !== next.runId
  )
    conflict();
  if (old.renewalGrant !== null) {
    if (
      old.renewalGrant.nextAttemptPinHash !== keeperAttemptHash(successor.attempt) ||
      old.renewalGrant.currentEnrollmentId !== current.currentEnrollmentId ||
      old.renewalGrant.currentHostSessionId !== current.currentHostSessionId ||
      old.renewalGrant.currentDaemonIncarnation !== current.currentDaemonIncarnation
    )
      conflict();
    return { run: previous, grant: old.renewalGrant };
  }
  const grant = parse(internalProviderAuthKeeperRenewalGrantSchema, {
    version: 1,
    renewalId: randomUUID(),
    hostId: previous.hostId,
    providerId: previous.providerId,
    profileId: previous.profileId,
    previousAttemptPinHash: keeperAttemptHash(old.attempt),
    previousLeaseId: old.lease.leaseId,
    previousProof: {
      ...old.retirementProof.retirementCas.proofRef,
      retirementCasId: old.retirementProof.retirementCas.retirementCasId,
    },
    nextAttemptPinHash: keeperAttemptHash(successor.attempt),
    ...current,
    expiresAt: args.expiresAt,
  });
  return {
    run: update(tx, previous, {
      keeperRenewalGrant: internalProviderAuthKeeperCanonicalJson(grant),
      updatedAt: args.now,
    }),
    grant,
  };
}

export function acknowledgeProviderAccountProfileAuthKeeperResourceInTransaction(
  tx: DbTransaction,
  input: {
    runId: string;
    generation: number;
    attemptPinHash: string;
    leasePinHash: string;
    retirementCas: InternalProviderAuthKeeperServerRetirementCas;
    currentAuthority: z.infer<typeof internalProviderAuthKeeperCurrentAuthoritySchema>;
    now: number;
  },
): ProviderAccountProfileAuthRun {
  const args = parse(z.strictObject({
    runId: token,
    generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    attemptPinHash: fingerprint,
    leasePinHash: fingerprint,
    retirementCas: internalProviderAuthKeeperServerRetirementCasSchema,
    currentAuthority: internalProviderAuthKeeperCurrentAuthoritySchema,
    now: time,
  }), input);
  const run = getProviderAccountProfileAuthRun(tx, args.runId);
  if (
    run === null || run.generation !== args.generation || args.now < run.createdAt ||
    run.keeperAttemptPin === null || run.keeperLeasePin === null || run.keeperRetirementProof === null
  ) conflict();
  const keeper = requireKeeperLease(run);
  if (
    keeper.retirementProof === null ||
    keeperAttemptHash(keeper.attempt) !== args.attemptPinHash ||
    keeperLeaseHash(keeper.lease) !== args.leasePinHash ||
    !isDeepStrictEqual(keeper.retirementProof.retirementCas, args.retirementCas) ||
    !isDeepStrictEqual(
      { hostId: run.hostId, ...requireKeeperCurrentAuthority(tx, run.hostId, args.currentAuthority.currentHostSessionId, args.now) },
      args.currentAuthority,
    )
  ) conflict();
  if (run.keeperResourceAckAt !== null) return run;
  const changed = tx.update(providerAccountProfileAuthRuns).set({ keeperResourceAckAt: args.now }).where(and(
    eq(providerAccountProfileAuthRuns.runId, run.runId),
    eq(providerAccountProfileAuthRuns.generation, run.generation),
    eq(providerAccountProfileAuthRuns.keeperAttemptPin, run.keeperAttemptPin),
    eq(providerAccountProfileAuthRuns.keeperLeasePin, run.keeperLeasePin),
    eq(providerAccountProfileAuthRuns.keeperRetirementProof, run.keeperRetirementProof),
    isNull(providerAccountProfileAuthRuns.keeperResourceAckAt),
  )).returning().get();
  if (changed === undefined) conflict();
  return changed;
}

export function listProviderAccountProfileAuthRecoveryPage(
  db: DbQueryConnection,
  args: { afterRunId: string | null; limit: number },
): ProviderAccountProfileAuthRun[] {
  const cursor = parse(token.nullable(), args.afterRunId);
  const limit = parse(z.number().int().min(1).max(128), args.limit);
  return db
    .select()
    .from(providerAccountProfileAuthRuns)
    .where(
      and(
        cursor === null ? undefined : gt(providerAccountProfileAuthRuns.runId, cursor),
        or(
          and(
            isNotNull(providerAccountProfileAuthRuns.keeperRetirementProof),
            isNotNull(providerAccountProfileAuthRuns.keeperLeasePin),
            or(
              isNull(providerAccountProfileAuthRuns.keeperResourceAckAt),
              and(isNull(providerAccountProfileAuthRuns.releasedAt), or(
                eq(providerAccountProfileAuthRuns.phase, "uncertain"),
                eq(providerAccountProfileAuthRuns.phase, "closing"),
              )),
            ),
          ),
          and(
            isNull(providerAccountProfileAuthRuns.releasedAt),
            isNull(providerAccountProfileAuthRuns.keeperRetirementProof),
            or(
              eq(providerAccountProfileAuthRuns.phase, "uncertain"),
              eq(providerAccountProfileAuthRuns.phase, "closing"),
            ),
    sql`NOT EXISTS (SELECT 1 FROM provider_account_profile_auth_runs AS newer WHERE newer.host_id = ${providerAccountProfileAuthRuns.hostId} AND newer.provider_id = ${providerAccountProfileAuthRuns.providerId} AND newer.profile_id = ${providerAccountProfileAuthRuns.profileId} AND newer.generation > ${providerAccountProfileAuthRuns.generation})`,
          ),
        ),
      ),
    )
    .orderBy(asc(providerAccountProfileAuthRuns.runId))
    .limit(limit)
    .all();
}

function isInitialProviderAccountProfileAuthKeeperHead(
  db: DbQueryConnection,
  run: ProviderAccountProfileAuthRun,
): boolean {
  return db.select({ runId: providerAccountProfileAuthRuns.runId }).from(providerAccountProfileAuthRuns).where(and(
    eq(providerAccountProfileAuthRuns.hostId, run.hostId),
    eq(providerAccountProfileAuthRuns.providerId, run.providerId),
    eq(providerAccountProfileAuthRuns.profileId, run.profileId),
    lt(providerAccountProfileAuthRuns.generation, run.generation),
    or(
      isNull(providerAccountProfileAuthRuns.releasedAt),
      isNotNull(providerAccountProfileAuthRuns.contextDispatchClaimedAt),
      isNotNull(providerAccountProfileAuthRuns.keeperAttemptPin),
      isNotNull(providerAccountProfileAuthRuns.keeperLeasePin),
      isNotNull(providerAccountProfileAuthRuns.keeperBindingIntent),
      isNotNull(providerAccountProfileAuthRuns.keeperBindingAck),
      isNotNull(providerAccountProfileAuthRuns.keeperCleanupClaim),
      isNotNull(providerAccountProfileAuthRuns.keeperRetirementProof),
      isNotNull(providerAccountProfileAuthRuns.keeperRenewalGrant),
    ),
  )).limit(1).get() === undefined;
}

export function publishProviderAccountProfileAuthRun(
  db: DbConnection,
  args: Parameters<typeof prepareProviderAccountProfileAuthRunInTransaction>[1],
): {
  run: ProviderAccountProfileAuthRun;
  created: boolean;
  contextClaimed: boolean;
  renewalAuthority: InternalProviderAuthKeeperRenewalAuthority | null;
} {
  return db.transaction(
    (tx) => {
      const previous = getLatestProviderAccountProfileAuthRun(tx, {
        hostId: args.hostId,
        providerId: args.providerId,
        profileId: args.profileId,
      });
      const prepared = prepareProviderAccountProfileAuthRunInTransaction(tx, args);
      if (!prepared.created)
        return { run: prepared.run, created: false, contextClaimed: false, renewalAuthority: null };
      const claimed = claimProviderAccountProfileAuthContextDispatchInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(prepared.run, args.ownerServerEpoch),
        now: args.now,
      });
      if (!claimed.claimed) conflict();
      let renewalAuthority: InternalProviderAuthKeeperRenewalAuthority | null = null;
      if (previous !== null) {
        const keeper = providerAccountProfileAuthKeeperMetadata(previous);
        if (keeper.retirementProof !== null) {
          const renewal = claimProviderAccountProfileAuthKeeperRenewalInTransaction(tx, {
            previousRun: providerAccountProfileAuthRunRef(previous, previous.ownerServerEpoch),
            nextRun: providerAccountProfileAuthRunRef(claimed.run, args.ownerServerEpoch),
            currentHostSessionId: args.hostSessionId,
            now: args.now,
            expiresAt: args.now + 30_000,
          });
          renewalAuthority = parse(internalProviderAuthKeeperRenewalAuthoritySchema, {
            grant: renewal.grant,
            previousProof: keeper.retirementProof.evidence,
            retirementCas: keeper.retirementProof.retirementCas,
          });
        } else if (!isInitialProviderAccountProfileAuthKeeperHead(tx, claimed.run)) conflict();
      }
      return { run: claimed.run, created: true, contextClaimed: true, renewalAuthority };
    },
    { behavior: "immediate" },
  );
}

export function getProviderAccountProfileAuthCleanupPreparationRenewalAuthority(
  db: DbQueryConnection,
  args: { run: ProviderAccountProfileAuthRunRef; now: number },
): InternalProviderAuthKeeperRenewalAuthority | null {
  const run = requireRun(db, args.run, args.now);
  requireUnreleased(run);
  const target = requireKeeperAttempt(run);
  if (run.contextDispatchClaimedAt === null) conflict();
  if (isInitialProviderAccountProfileAuthKeeperHead(db, run)) return null;
  const previous = db
    .select()
    .from(providerAccountProfileAuthRuns)
    .where(
      and(
        eq(providerAccountProfileAuthRuns.hostId, run.hostId),
        eq(providerAccountProfileAuthRuns.providerId, run.providerId),
        eq(providerAccountProfileAuthRuns.profileId, run.profileId),
        eq(providerAccountProfileAuthRuns.generation, run.generation - 1),
      ),
    )
    .get();
  if (previous === undefined || previous.releasedAt === null) conflict();
  const keeper = requireKeeperLease(previous);
  if (keeper.renewalGrant === null || keeper.retirementProof === null) conflict();
  const grant = keeper.renewalGrant;
  if (
    grant.nextAttemptPinHash !== keeperAttemptHash(target.attempt) ||
    grant.hostId !== run.hostId ||
    grant.providerId !== run.providerId ||
    grant.profileId !== run.profileId ||
    grant.currentEnrollmentId !== target.attempt.originalEnrollmentId ||
    grant.currentHostSessionId !== target.attempt.originalHostSessionId ||
    grant.currentDaemonIncarnation !== target.attempt.originalDaemonIncarnation
  )
    conflict();
  return parse(internalProviderAuthKeeperRenewalAuthoritySchema, {
    grant,
    previousProof: keeper.retirementProof.evidence,
    retirementCas: keeper.retirementProof.retirementCas,
  });
}
