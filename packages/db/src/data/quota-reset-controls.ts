import { eq, and, inArray, gt, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import {
  quotaAutoPolicySchema,
  type QuotaAutoPolicy,
  type QuotaResetTarget,
} from "@bb/domain";
import type { DbConnection } from "../connection.js";
import {
  quotaAutoPolicies,
  quotaResetDispatches,
  quotaResetOperations,
  quotaResetClientRequests,
} from "../schema.js";
export function getQuotaAutoPolicy(
  db: DbConnection,
  bindingId: string,
): QuotaAutoPolicy | null {
  const row = db
    .select()
    .from(quotaAutoPolicies)
    .where(eq(quotaAutoPolicies.bindingId, bindingId))
    .get();
  return row ? quotaAutoPolicySchema.parse(row.record) : null;
}
export function listEnabledQuotaAutoPolicies(db: DbConnection) {
  return db
    .select()
    .from(quotaAutoPolicies)
    .where(eq(quotaAutoPolicies.enabled, true))
    .limit(100)
    .all()
    .map((row) => quotaAutoPolicySchema.parse(row.record));
}
export function saveQuotaAutoPolicy(
  db: DbConnection,
  policy: QuotaAutoPolicy,
  expectedRevision: number,
) {
  return db.transaction(
    (tx) => {
      const current = tx
        .select()
        .from(quotaAutoPolicies)
        .where(eq(quotaAutoPolicies.owner, policy.owner))
        .get();
      if ((current?.record.revision ?? 0) !== expectedRevision)
        throw new Error("Quota policy revision conflict");
      const value = quotaAutoPolicySchema.parse(policy);
      tx.insert(quotaAutoPolicies)
        .values({
          owner: value.owner,
          bindingId: value.target.accountRef,
          enabled: value.enabled,
          record: value,
        })
        .onConflictDoUpdate({
          target: quotaAutoPolicies.owner,
          set: {
            bindingId: value.target.accountRef,
            enabled: value.enabled,
            record: value,
          },
        })
        .run();
      return value;
    },
    { behavior: "immediate" },
  );
}
export function getQuotaResetDispatch(db: DbConnection, key: string) {
  return (
    db
      .select()
      .from(quotaResetDispatches)
      .where(eq(quotaResetDispatches.key, key))
      .get() ?? null
  );
}
export function getQuotaResetClientRequest(db: DbConnection, id: string) {
  return (
    db
      .select()
      .from(quotaResetClientRequests)
      .where(eq(quotaResetClientRequests.id, id))
      .get() ?? null
  );
}
export function bindQuotaResetDispatch(
  db: DbConnection,
  key: string,
  target: QuotaResetTarget,
  clientRequestId: string | null,
) {
  return db.transaction(
    (tx) => {
      if (clientRequestId) {
        const request = tx
          .select()
          .from(quotaResetClientRequests)
          .where(eq(quotaResetClientRequests.id, clientRequestId))
          .get();
        if (
          request &&
          (request.key !== key || !isDeepStrictEqual(request.target, target))
        )
          throw new Error("Reset client request conflict");
        if (!request)
          tx.insert(quotaResetClientRequests)
            .values({ id: clientRequestId, key, target })
            .run();
      }
      const prior = tx
        .select()
        .from(quotaResetDispatches)
        .where(eq(quotaResetDispatches.key, key))
        .get();
      if (prior) {
        if (!isDeepStrictEqual(prior.target, target))
          throw new Error("Reset dispatch target conflict");
        return prior;
      }
      tx.insert(quotaResetDispatches)
        .values({ key, target, clientRequestId })
        .run();
      return { key, target, clientRequestId };
    },
    { behavior: "immediate" },
  );
}

export function listReconcilableQuotaResetDispatches(
  db: DbConnection,
  now: number,
) {
  return db
    .select({
      dispatch: quotaResetDispatches,
      operation: quotaResetOperations.record,
    })
    .from(quotaResetOperations)
    .innerJoin(
      quotaResetDispatches,
      eq(quotaResetDispatches.key, quotaResetOperations.idempotencyKey),
    )
    .where(
      and(
        inArray(quotaResetOperations.state, [
          "admitted",
          "uncertain",
          "reconciling",
        ]),
        gt(
          sql<number>`json_extract(${quotaResetOperations.record}, '$.proof.reconcileDeadlineAt')`,
          now,
        ),
      ),
    )
    .limit(100)
    .all();
}

export function getQuotaAutoPolicyByOwner(
  db: DbConnection,
  owner: string,
): QuotaAutoPolicy | null {
  const row = db
    .select()
    .from(quotaAutoPolicies)
    .where(eq(quotaAutoPolicies.owner, owner))
    .get();
  return row ? quotaAutoPolicySchema.parse(row.record) : null;
}
