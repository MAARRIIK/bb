import {
  ProviderAccountProfileAuthRunStateError,
  isProviderAccountProfileSignedOut,
  assertProviderAccountProfileAuthCaptureInTransaction,
  acknowledgeProviderAccountProfileAuthRevocationInTransaction,
  completeProviderAccountProfileAuthCaptureInTransaction,
  fenceProviderAccountProfileAuthRevocationInTransaction,
  type ProviderAccountProfileAuthCaptureClaim,
  type ProviderAccountProfileAuthCaptureFence,
} from "./provider-account-profile-auth-runs.js";
import { createHash } from "node:crypto";
import { and, desc, eq, isNull, isNotNull, or } from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  providerAccountBindingSnapshotSchema,
  providerAccountProfileIdSchema,
  providerCurrentAccountIdentitySchema,
  providerAccountDisplayNameSchema,
  type AgentTeamDefinition,
  type ProviderAccountBindingSnapshot,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import {
  environments,
  events,
  threadTurnRequests,
  threadRunDispatches,
  hosts,
  providerAccountBindings,
  providerAccountProfileRevocations,
  threadProviderAccountBindings,
  codexPendingProfileNames,
  threads,
} from "../schema.js";

type Code = "invalid" | "not_found" | "conflict";
export class ProviderAccountBindingStateError extends Error {
  constructor(
    readonly code: Code,
    message: string,
  ) {
    super(message);
    this.name = "ProviderAccountBindingStateError";
  }
}
function identityValue(value: unknown): ProviderCurrentAccountIdentity {
  const parsed = providerCurrentAccountIdentitySchema.safeParse(value);
  if (!parsed.success)
    throw new ProviderAccountBindingStateError(
      "invalid",
      "Invalid account identity",
    );
  const i = parsed.data;
  return {
    evidenceVersion: i.evidenceVersion,
    routeMode: i.routeMode,
    assurance: i.assurance,
    profile:
      i.profile.kind === "current"
        ? { kind: i.profile.kind, fingerprint: i.profile.fingerprint }
        : {
            kind: i.profile.kind,
            profileId: i.profile.profileId,
            fingerprint: i.profile.fingerprint,
          },
    account: { id: i.account.id, userId: i.account.userId },
  };
}
function snapshotValue(value: unknown): ProviderAccountBindingSnapshot {
  const parsed = providerAccountBindingSnapshotSchema.safeParse(value);
  if (!parsed.success)
    throw new ProviderAccountBindingStateError(
      "invalid",
      "Invalid account binding snapshot",
    );
  return { ...parsed.data, identity: identityValue(parsed.data.identity) };
}
function hash(identity: ProviderCurrentAccountIdentity): string {
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
function registeredBindingId(args: {
  hostId: string;
  providerId: string;
  profileId: string;
}): string {
  return (
    "provider_binding_profile_" +
    createHash("sha256")
      .update(JSON.stringify([args.hostId, args.providerId, args.profileId]))
      .digest("hex")
  );
}

type ProfileScope = { hostId: string; providerId: string; profileId: string };

function runAuthStateOperation<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (!(error instanceof ProviderAccountProfileAuthRunStateError))
      throw error;
    throw new ProviderAccountBindingStateError(
      error.code,
      "Account profile authentication blocks this operation",
    );
  }
}

export function getProviderAccountProfileBindingHistory(
  db: DbQueryConnection,
  args: ProfileScope,
) {
  requireProfileScope(args);
  const binding = getProviderAccountBinding(db, registeredBindingId(args));
  if (
    binding !== null &&
    (binding.hostId !== args.hostId ||
      binding.providerId !== args.providerId ||
      binding.identity.profile.kind !== "registered" ||
      binding.identity.profile.profileId !== args.profileId)
  )
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Account profile binding history is inconsistent",
    );
  return binding;
}

function requireProfileScope(args: ProfileScope): void {
  if (
    !providerAccountProfileIdSchema.safeParse(args.profileId).success ||
    args.hostId.trim().length === 0 ||
    args.providerId.trim().length === 0
  )
    throw new ProviderAccountBindingStateError(
      "invalid",
      "Invalid account profile scope",
    );
}

export function getProviderAccountProfileRevocation(
  db: DbQueryConnection,
  args: ProfileScope,
) {
  requireProfileScope(args);
  return (
    db
      .select()
      .from(providerAccountProfileRevocations)
      .where(
        and(
          eq(providerAccountProfileRevocations.hostId, args.hostId),
          eq(providerAccountProfileRevocations.providerId, args.providerId),
          eq(providerAccountProfileRevocations.profileId, args.profileId),
        ),
      )
      .get() ?? null
  );
}

export function listProviderAccountProfileRevocations(
  db: DbQueryConnection,
  args: { hostId: string; providerId: string },
) {
  return db
    .select()
    .from(providerAccountProfileRevocations)
    .where(
      and(
        eq(providerAccountProfileRevocations.hostId, args.hostId),
        eq(providerAccountProfileRevocations.providerId, args.providerId),
      ),
    )
    .orderBy(providerAccountProfileRevocations.profileId)
    .all();
}

function assertProfileNotRevoked(
  db: DbQueryConnection,
  args: {
    hostId: string;
    providerId: string;
    identity: ProviderCurrentAccountIdentity;
  },
): void {
  if (
    args.identity.profile.kind === "registered" &&
    getProviderAccountProfileRevocation(db, {
      hostId: args.hostId,
      providerId: args.providerId,
      profileId: args.identity.profile.profileId,
    }) !== null
  )
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Account profile has a permanent revocation request",
    );
}

export function requestProviderAccountProfileRevocationInTransaction(
  tx: DbTransaction,
  args: ProfileScope & { now: number },
) {
  requireProfileScope(args);
  if (!Number.isSafeInteger(args.now) || args.now < 0)
    throw new ProviderAccountBindingStateError(
      "invalid",
      "Invalid account profile revocation time",
    );
  const inserted = tx
    .insert(providerAccountProfileRevocations)
    .values({
      hostId: args.hostId,
      providerId: args.providerId,
      profileId: args.profileId,
      requestedAt: args.now,
      appliedAt: null,
    })
    .onConflictDoNothing()
    .returning()
    .get();
  const revocation = inserted ?? getProviderAccountProfileRevocation(tx, args);
  if (revocation === null)
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Account profile revocation could not be recorded",
    );
  tx.update(providerAccountBindings)
    .set({ revokedAt: revocation.requestedAt })
    .where(
      and(
        eq(providerAccountBindings.id, registeredBindingId(args)),
        eq(providerAccountBindings.hostId, args.hostId),
        eq(providerAccountBindings.providerId, args.providerId),
        isNull(providerAccountBindings.revokedAt),
      ),
    )
    .run();
  runAuthStateOperation(() =>
    fenceProviderAccountProfileAuthRevocationInTransaction(tx, {
      hostId: args.hostId,
      providerId: args.providerId,
      profileId: args.profileId,
      now: args.now,
    }),
  );
  return { revocation, created: inserted !== undefined };
}

export function acknowledgeProviderAccountProfileRevocationInTransaction(
  tx: DbTransaction,
  args: ProfileScope & { requestedAt: number; now: number },
) {
  requireProfileScope(args);
  const previous = getProviderAccountProfileRevocation(tx, args);
  if (previous === null)
    throw new ProviderAccountBindingStateError(
      "not_found",
      "Account profile revocation request not found",
    );
  if (
    previous.requestedAt !== args.requestedAt ||
    !Number.isSafeInteger(args.now) ||
    args.now < previous.requestedAt
  )
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Account profile revocation request changed",
    );
  if (previous.appliedAt !== null) {
    runAuthStateOperation(() =>
      acknowledgeProviderAccountProfileAuthRevocationInTransaction(tx, args),
    );
    return previous;
  }
  const applied = tx
    .update(providerAccountProfileRevocations)
    .set({ appliedAt: args.now })
    .where(
      and(
        eq(providerAccountProfileRevocations.hostId, args.hostId),
        eq(providerAccountProfileRevocations.providerId, args.providerId),
        eq(providerAccountProfileRevocations.profileId, args.profileId),
        eq(providerAccountProfileRevocations.requestedAt, args.requestedAt),
        isNull(providerAccountProfileRevocations.appliedAt),
      ),
    )
    .returning()
    .get();
  if (applied === undefined)
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Account profile revocation request changed",
    );
  runAuthStateOperation(() =>
    acknowledgeProviderAccountProfileAuthRevocationInTransaction(tx, args),
  );
  return applied;
}

function readStoredAccountBindings<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new ProviderAccountBindingStateError(
        "invalid",
        "Invalid stored account identity JSON",
      );
    throw error;
  }
}

function bindingValue(row: typeof providerAccountBindings.$inferSelect) {
  const identity = identityValue(row.identity);
  if (hash(identity) !== row.identityHash)
    throw new ProviderAccountBindingStateError(
      "invalid",
      "Stored account identity hash mismatch",
    );
  return { ...row, identity };
}

export function getProviderAccountBinding(db: DbQueryConnection, id: string) {
  const row = readStoredAccountBindings(() =>
    db
      .select()
      .from(providerAccountBindings)
      .where(eq(providerAccountBindings.id, id))
      .get(),
  );
  return row === undefined ? null : bindingValue(row);
}

export function listActiveProviderAccountBindings(
  db: DbQueryConnection,
  args: { hostId: string; providerId: string },
) {
  return readStoredAccountBindings(() =>
    db
      .select()
      .from(providerAccountBindings)
      .where(
        and(
          eq(providerAccountBindings.hostId, args.hostId),
          eq(providerAccountBindings.providerId, args.providerId),
          isNull(providerAccountBindings.revokedAt),
          isNull(providerAccountBindings.removedAt),
        ),
      )
      .orderBy(
        desc(providerAccountBindings.createdAt),
        desc(providerAccountBindings.id),
      )
      .limit(200)
      .all(),
  ).map(bindingValue);
}
export function listProviderAccountRegistry(
  db: DbQueryConnection,
  args: { hostId: string; providerId: string },
) {
  return readStoredAccountBindings(() =>
    db.select().from(providerAccountBindings)
      .where(and(
        eq(providerAccountBindings.hostId, args.hostId),
        eq(providerAccountBindings.providerId, args.providerId),
      ))
      .orderBy(desc(providerAccountBindings.createdAt), desc(providerAccountBindings.id))
      .limit(200).all(),
  ).map(bindingValue);
}

export function getDefaultProviderAccountRef(
  db: DbQueryConnection,
  args: { hostId: string; providerId: string },
): string | null {
  return db.select({ id: providerAccountBindings.id }).from(providerAccountBindings)
    .where(and(
      eq(providerAccountBindings.hostId, args.hostId),
      eq(providerAccountBindings.providerId, args.providerId),
      eq(providerAccountBindings.isDefault, true),
    )).get()?.id ?? null;
}

export function updateProviderAccountRegistryInTransaction(
  tx: DbTransaction,
  args: { hostId: string; providerId: string } & (
    | { operation: "rename"; accountRef: string; displayName: string | null }
    | { operation: "remove" | "restore"; accountRef: string; now: number }
    | { operation: "default"; accountRef: string | null }
  ),
): void {
  if (args.accountRef !== null) {
    const row = getProviderAccountBinding(tx, args.accountRef);
    if (row === null || row.hostId !== args.hostId || row.providerId !== args.providerId)
      throw new ProviderAccountBindingStateError("not_found", "Account reference not found in this scope");
    if (args.operation === "restore" || args.operation === "default") {
      if (row.revokedAt !== null || (args.operation === "default" && row.removedAt !== null))
        throw new ProviderAccountBindingStateError("conflict", "Account reference is not selectable");
      assertProfileNotRevoked(tx, row);
    }
  }
  if (args.operation === "default") {
    tx.update(providerAccountBindings).set({ isDefault: false })
      .where(and(
        eq(providerAccountBindings.hostId, args.hostId),
        eq(providerAccountBindings.providerId, args.providerId),
        eq(providerAccountBindings.isDefault, true),
      )).run();
    if (args.accountRef !== null)
      tx.update(providerAccountBindings).set({ isDefault: true })
        .where(eq(providerAccountBindings.id, args.accountRef)).run();
    return;
  }
  if (args.operation === "rename") {
    const displayName = args.displayName === null ? null : providerAccountDisplayNameSchema.parse(args.displayName);
    tx.update(providerAccountBindings).set({ displayName })
      .where(eq(providerAccountBindings.id, args.accountRef)).run();
    return;
  }
  if (!Number.isSafeInteger(args.now) || args.now < 0)
    throw new ProviderAccountBindingStateError("invalid", "Invalid account removal time");
  tx.update(providerAccountBindings).set({ removedAt: args.operation === "remove" ? args.now : null })
    .where(and(
      eq(providerAccountBindings.id, args.accountRef),
      ...(args.operation === "remove" ? [isNull(providerAccountBindings.removedAt)] : []),
    )).run();
}

export function saveCodexProfileName(
  db: DbQueryConnection,
  host: string,
  profile: string,
  name: string,
) {
  db.insert(codexPendingProfileNames)
    .values({
      host,
      profile,
      name: providerAccountDisplayNameSchema.parse(name),
    })
    .run();
}
export function listCodexProfileNames(db: DbQueryConnection, host: string) {
  const t = codexPendingProfileNames;
  return new Map(
    db
      .select()
      .from(t)
      .where(eq(t.host, host))
      .all()
      .map((row) => [row.profile, row.name]),
  );
}
function applyProfileName(
  tx: DbTransaction,
  binding: typeof providerAccountBindings.$inferSelect,
) {
  if (
    binding.providerId !== "codex" ||
    binding.identity.profile.kind !== "registered"
  )
    return binding;
  const t = codexPendingProfileNames;
  const pending = tx
    .delete(t)
    .where(
      and(
        eq(t.host, binding.hostId),
        eq(t.profile, binding.identity.profile.profileId),
      ),
    )
    .returning()
    .get();
  if (!pending || binding.displayName !== null) return binding;
  updateProviderAccountRegistryInTransaction(tx, {
    hostId: binding.hostId,
    providerId: "codex",
    operation: "rename",
    accountRef: binding.id,
    displayName: pending.name,
  });
  return { ...binding, displayName: pending.name };
}
export function captureProviderAccountBindingInTransaction(
  tx: DbTransaction,
  args: {
    hostId: string;
    providerId: string;
    identity: ProviderCurrentAccountIdentity;
    authCaptureClaim?: ProviderAccountProfileAuthCaptureClaim;
    authCaptureFence?: ProviderAccountProfileAuthCaptureFence;
  },
) {
  const identity = identityValue(args.identity);
  snapshotValue({
    bindingId: "validation",
    revision: 1,
    hostId: args.hostId,
    providerId: args.providerId,
    identity,
  });
  if (
    !tx
      .select({ id: hosts.id })
      .from(hosts)
      .where(eq(hosts.id, args.hostId))
      .get()
  )
    throw new ProviderAccountBindingStateError("not_found", "Host not found");
  assertProfileNotRevoked(tx, {
    hostId: args.hostId,
    providerId: args.providerId,
    identity,
  });
  runAuthStateOperation(() =>
    assertProviderAccountProfileAuthCaptureInTransaction(tx, {
      hostId: args.hostId,
      providerId: args.providerId,
      identity,
      ...(args.authCaptureClaim === undefined
        ? {}
        : { claim: args.authCaptureClaim }),
      ...(args.authCaptureFence === undefined
        ? {}
        : { fence: args.authCaptureFence }),
      now: Date.now(),
    }),
  );
  const authCaptureClaim = args.authCaptureClaim;
  const completeAuthCapture = (bindingId: string) => {
    if (authCaptureClaim !== undefined)
      runAuthStateOperation(() =>
        completeProviderAccountProfileAuthCaptureInTransaction(tx, {
          claim: authCaptureClaim,
          bindingId,
          identity,
          now: Date.now(),
        }),
      );
  };
  const identityHash = hash(identity);
  const id =
    identity.profile.kind === "registered"
      ? registeredBindingId({ ...args, profileId: identity.profile.profileId })
      : `provider_binding_${nanoid()}`;
  if (identity.profile.kind === "registered") {
    const previous = getProviderAccountBinding(tx, id);
    if (previous !== null) {
      if (
        previous.hostId !== args.hostId ||
        previous.providerId !== args.providerId ||
        previous.revokedAt !== null ||
        previous.removedAt !== null ||
        !same(previous.identity, identity)
      )
        throw new ProviderAccountBindingStateError(
          "conflict",
          "Registered account profile identity cannot be replaced",
        );
      completeAuthCapture(previous.id);
      return { binding: applyProfileName(tx, previous), created: false };
    }
  }
  const inserted = tx
    .insert(providerAccountBindings)
    .values({
      id,
      hostId: args.hostId,
      providerId: args.providerId,
      revision: 1,
      identity,
      identityHash,
      revokedAt: null,
      createdAt: Date.now(),
    })
    .onConflictDoNothing()
    .returning()
    .get();
  const binding =
    inserted ??
    (identity.profile.kind === "registered"
      ? getProviderAccountBinding(tx, id)
      : readStoredAccountBindings(() =>
          tx
            .select()
            .from(providerAccountBindings)
            .where(
              and(
                eq(providerAccountBindings.hostId, args.hostId),
                eq(providerAccountBindings.providerId, args.providerId),
                eq(providerAccountBindings.identityHash, identityHash),
                isNull(providerAccountBindings.revokedAt),
              ),
            )
            .get(),
        ));
  if (
    !binding ||
    binding.revokedAt !== null ||
    binding.removedAt !== null ||
    binding.hostId !== args.hostId ||
    binding.providerId !== args.providerId ||
    !same(identityValue(binding.identity), identity)
  )
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Account identity collision",
    );
  completeAuthCapture(binding.id);
  return {
    binding: applyProfileName(tx, binding),
    created: inserted !== undefined,
  };
}
export function getProviderAccountBindingSnapshot(
  db: DbQueryConnection,
  id: string,
  args: { hostId: string; providerId: string; allowRemoved?: boolean },
): ProviderAccountBindingSnapshot {
  const row = getProviderAccountBinding(db, id);
  if (!row)
    throw new ProviderAccountBindingStateError(
      "not_found",
      "Account binding not found",
    );
  if (
    row.revokedAt !== null ||
    (row.removedAt !== null && args.allowRemoved !== true) ||
    row.hostId !== args.hostId ||
    row.providerId !== args.providerId
  )
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Account binding is not active for this host and provider",
    );
  assertProfileNotRevoked(db, row);
  if (row.identity.profile.kind === "registered" && isProviderAccountProfileSignedOut(db, {
    hostId: row.hostId, providerId: row.providerId, profileId: row.identity.profile.profileId,
  })) throw new ProviderAccountBindingStateError("conflict", "Account profile requires sign-in");
  return snapshotValue({
    bindingId: row.id,
    revision: row.revision,
    hostId: row.hostId,
    providerId: row.providerId,
    identity: row.identity,
  });
}
export function assertProviderAccountBindingCurrent(
  db: DbQueryConnection,
  value: ProviderAccountBindingSnapshot,
): void {
  const snapshot = snapshotValue(value);
  const current = getProviderAccountBindingSnapshot(
    db,
    snapshot.bindingId,
    { ...snapshot, allowRemoved: true },
  );
  if (!same(current, snapshot))
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Account binding has changed",
    );
}
export function getThreadProviderAccountBinding(
  db: DbQueryConnection,
  threadId: string,
): ProviderAccountBindingSnapshot | null {
  const row = db
    .select()
    .from(threadProviderAccountBindings)
    .where(eq(threadProviderAccountBindings.threadId, threadId))
    .get();
  return row ? snapshotValue(row.snapshot) : null;
}
export function bindThreadProviderAccountInTransaction(
  tx: DbTransaction,
  args: {
    threadId: string;
    snapshot: ProviderAccountBindingSnapshot;
    pendingPlacementHostId?: string;
  },
) {
  const snapshot = snapshotValue(args.snapshot);
  assertProviderAccountBindingCurrent(tx, snapshot);
  const placement = tx
    .select({
      providerId: threads.providerId,
      hostId: environments.hostId,
      environmentId: threads.environmentId,
      status: threads.status,
    })
    .from(threads)
    .leftJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(threads.id, args.threadId),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
      ),
    )
    .get();
  if (
    !placement ||
    (placement.hostId !== snapshot.hostId &&
      !(
        placement.environmentId === null &&
        placement.status === "pending" &&
        args.pendingPlacementHostId === snapshot.hostId
      )) ||
    placement.providerId !== snapshot.providerId
  )
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Thread placement does not match account binding",
    );
  const existing = getThreadProviderAccountBinding(tx, args.threadId);
  if (existing !== null) {
    if (!same(existing, snapshot))
      throw new ProviderAccountBindingStateError(
        "conflict",
        "Thread account binding is immutable",
      );
    return { snapshot: existing, created: false };
  }
  const historicalEvent = tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        or(
          isNotNull(events.providerThreadId),
          eq(events.type, "client/turn/requested"),
        ),
      ),
    )
    .get();
  const historicalRequest = tx
    .select({ id: threadTurnRequests.requestId })
    .from(threadTurnRequests)
    .where(eq(threadTurnRequests.threadId, args.threadId))
    .get();
  const historicalDispatch = tx
    .select({ id: threadRunDispatches.requestId })
    .from(threadRunDispatches)
    .where(eq(threadRunDispatches.threadId, args.threadId))
    .get();
  if (historicalEvent || historicalRequest || historicalDispatch)
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Cannot bind a thread with existing provider history",
    );
  const inserted = tx
    .insert(threadProviderAccountBindings)
    .values({ threadId: args.threadId, snapshot, createdAt: Date.now() })
    .onConflictDoNothing()
    .returning()
    .get();
  const stored = inserted
    ? snapshot
    : getThreadProviderAccountBinding(tx, args.threadId);
  if (!stored || !same(stored, snapshot))
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Thread account binding is immutable",
    );
  return { snapshot: stored, created: inserted !== undefined };
}
export function resolveAgentTeamRoleAccountBindings(
  db: DbQueryConnection,
  args: { definition: AgentTeamDefinition; hostId: string | null },
): Record<string, ProviderAccountBindingSnapshot> {
  const entries: [string, ProviderAccountBindingSnapshot][] = [];
  for (const role of args.definition.roles) {
    if (role.accountBindingId === null) continue;
    if (args.hostId === null)
      throw new ProviderAccountBindingStateError(
        "conflict",
        "Account binding needs an originating host",
      );
    entries.push([
      role.id,
      getProviderAccountBindingSnapshot(db, role.accountBindingId, {
        hostId: args.hostId,
        providerId: role.providerId,
      }),
    ]);
  }
  return Object.fromEntries(entries);
}
