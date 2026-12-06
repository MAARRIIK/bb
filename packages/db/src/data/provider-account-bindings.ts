import { createHash } from "node:crypto";
import { and, desc, eq, isNull, isNotNull, or } from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  providerAccountBindingSnapshotSchema,
  providerCurrentAccountIdentitySchema,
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
  threadProviderAccountBindings,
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
    profile: { kind: i.profile.kind, fingerprint: i.profile.fingerprint },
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
export function getProviderAccountBinding(db: DbQueryConnection, id: string) {
  return (
    db
      .select()
      .from(providerAccountBindings)
      .where(eq(providerAccountBindings.id, id))
      .get() ?? null
  );
}

export function listActiveProviderAccountBindings(
  db: DbQueryConnection,
  args: { hostId: string; providerId: string },
) {
  return db
    .select()
    .from(providerAccountBindings)
    .where(
      and(
        eq(providerAccountBindings.hostId, args.hostId),
        eq(providerAccountBindings.providerId, args.providerId),
        isNull(providerAccountBindings.revokedAt),
      ),
    )
    .orderBy(
      desc(providerAccountBindings.createdAt),
      desc(providerAccountBindings.id),
    )
    .limit(200)
    .all();
}
export function captureProviderAccountBindingInTransaction(
  tx: DbTransaction,
  args: {
    hostId: string;
    providerId: string;
    identity: ProviderCurrentAccountIdentity;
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
  const identityHash = hash(identity);
  const id = `provider_binding_${nanoid()}`;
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
      .get();
  if (!binding || !same(identityValue(binding.identity), identity))
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Account identity collision",
    );
  return { binding, created: inserted !== undefined };
}
export function getProviderAccountBindingSnapshot(
  db: DbQueryConnection,
  id: string,
  args: { hostId: string; providerId: string },
): ProviderAccountBindingSnapshot {
  const row = getProviderAccountBinding(db, id);
  if (!row)
    throw new ProviderAccountBindingStateError(
      "not_found",
      "Account binding not found",
    );
  if (
    row.revokedAt !== null ||
    row.hostId !== args.hostId ||
    row.providerId !== args.providerId
  )
    throw new ProviderAccountBindingStateError(
      "conflict",
      "Account binding is not active for this host and provider",
    );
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
    snapshot,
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
