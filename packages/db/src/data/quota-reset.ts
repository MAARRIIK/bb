import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, desc, eq } from "drizzle-orm";
import {
  quotaResetProofSchema,
  quotaResetRecordSchema,
  type QuotaResetProof,
  type QuotaResetRecord,
  type QuotaResetTarget,
} from "@bb/domain";
import type { DbConnection } from "../connection.js";
import {
  quotaResetEpochs,
  quotaResetOperations,
  quotaResetAudit,
  quotaResetDispatches,
  quotaResetClientRequests,
} from "../schema.js";

export function readQuotaResetOperation(
  db: DbConnection,
  key: string,
): QuotaResetRecord | null {
  const row = db
    .select()
    .from(quotaResetOperations)
    .where(eq(quotaResetOperations.idempotencyKey, key))
    .get();
  return row ? quotaResetRecordSchema.parse(row.record) : null;
}
export function listQuotaResetOperations(
  db: DbConnection,
  owner: string,
  limit = 50,
): QuotaResetRecord[] {
  return db
    .select()
    .from(quotaResetOperations)
    .where(eq(quotaResetOperations.owner, owner))
    .orderBy(
      desc(quotaResetOperations.updatedAt),
      desc(quotaResetOperations.id),
    )
    .limit(Math.max(1, Math.min(100, limit)))
    .all()
    .map((row) => quotaResetRecordSchema.parse(row.record));
}
export function listQuotaResetAudit(db: DbConnection, operationId: string) {
  return db
    .select()
    .from(quotaResetAudit)
    .where(eq(quotaResetAudit.operationId, operationId))
    .orderBy(desc(quotaResetAudit.sequence))
    .limit(100)
    .all();
}
export type ResetQuotaEvidence = {
  owner: string;
  observedAt: number;
  exhausted: boolean;
};
export function observeQuotaResetEpoch(
  db: DbConnection,
  evidence: ResetQuotaEvidence,
) {
  return db.transaction(
    (tx) => {
      const current = tx
        .select()
        .from(quotaResetEpochs)
        .where(eq(quotaResetEpochs.owner, evidence.owner))
        .get();
      if (current && evidence.observedAt <= current.observedAt) return current;
      const pending = tx
        .select({
          id: quotaResetOperations.id,
          state: quotaResetOperations.state,
        })
        .from(quotaResetOperations)
        .where(
          and(
            eq(quotaResetOperations.owner, evidence.owner),
            eq(quotaResetOperations.epoch, current?.epoch ?? 1),
          ),
        )
        .get();
      if (pending) {
        if (pending.state !== "confirmed") return current ?? null;
      }
      const next = {
        owner: evidence.owner,
        observedAt: evidence.observedAt,
        exhausted: evidence.exhausted,
        epoch: current
          ? current.epoch + (!current.exhausted && evidence.exhausted ? 1 : 0)
          : 1,
      };
      tx.insert(quotaResetEpochs)
        .values(next)
        .onConflictDoUpdate({ target: quotaResetEpochs.owner, set: next })
        .run();
      return next;
    },
    { behavior: "immediate" },
  );
}
export function claimQuotaReset(
  db: DbConnection,
  args: {
    owner: string;
    initiator: "manual" | "auto";
    proof: QuotaResetProof;
    now: number;
    authorize?: () => void;
    dispatch?: { target: QuotaResetTarget; clientRequestId: string | null };
  },
): { claimed: boolean; operation: QuotaResetRecord } {
  const proof = quotaResetProofSchema.parse(args.proof);
  const billing = proof.billing,
    binding = billing.binding,
    eligibility = proof.eligibility;
  if (
    binding.providerId !== "codex" ||
    args.owner !== billing.accountRef ||
    args.owner !== "openai:chatgpt:" + binding.identity.account.id ||
    proof.state !== "admitted" ||
    !isDeepStrictEqual(proof.currentLease.verifiedIdentity, binding.identity) ||
    !isDeepStrictEqual(proof.admittedTransport, {
      leaseId: proof.currentLease.leaseId,
      generation: proof.currentLease.generation,
      ownerId: proof.currentLease.ownerId,
      connectionEpoch: proof.currentLease.connectionEpoch,
    }) ||
    proof.currentLease.verifiedAt > args.now ||
    args.now - proof.currentLease.verifiedAt > 60_000 ||
    proof.admittedAt !== args.now ||
    proof.reconcileDeadlineAt !== args.now + 60_000 ||
    eligibility.creditId !== proof.intent.creditId ||
    eligibility.observedAt > args.now ||
    args.now - eligibility.observedAt > 60_000 ||
    eligibility.grantedAt > Math.floor(args.now / 1000) ||
    (eligibility.expiresAt !== null &&
      eligibility.expiresAt <= Math.floor(args.now / 1000))
  )
    throw new Error("Reset admission lacks fresh exact-account eligibility");
  return db.transaction(
    (tx) => {
      args.authorize?.();
      const epoch = tx
        .select()
        .from(quotaResetEpochs)
        .where(eq(quotaResetEpochs.owner, args.owner))
        .get();
      if (
        !epoch?.exhausted ||
        epoch.observedAt > args.now ||
        args.now - epoch.observedAt > 60_000
      )
        throw new Error("Fresh authoritative exhaustion required");
      const prior = tx
        .select()
        .from(quotaResetOperations)
        .where(
          and(
            eq(quotaResetOperations.owner, args.owner),
            eq(quotaResetOperations.epoch, epoch.epoch),
          ),
        )
        .get();
      if (prior)
        return {
          claimed: false,
          operation: quotaResetRecordSchema.parse(prior.record),
        };
      const record = quotaResetRecordSchema.parse({
        operationId: randomUUID(),
        quotaOwnerKey: args.owner,
        epoch: epoch.epoch,
        initiator: args.initiator,
        state: "admitted",
        proof,
        updatedAt: args.now,
        outcome: null,
      });
      tx.insert(quotaResetOperations)
        .values({
          id: record.operationId,
          owner: args.owner,
          epoch: epoch.epoch,
          idempotencyKey: proof.intent.idempotencyKey,
          state: record.state,
          updatedAt: args.now,
          revision: 1,
          record,
        })
        .run();
      tx.insert(quotaResetAudit)
        .values({
          operationId: record.operationId,
          at: args.now,
          event: "admitted",
        })
        .run();
      if (args.dispatch) {
        const { target, clientRequestId } = args.dispatch;
        tx.insert(quotaResetDispatches)
          .values({ key: proof.intent.idempotencyKey, target, clientRequestId })
          .run();
        if (clientRequestId)
          tx.insert(quotaResetClientRequests)
            .values({
              id: clientRequestId,
              key: proof.intent.idempotencyKey,
              target,
            })
            .run();
      }
      return { claimed: true, operation: record };
    },
    { behavior: "immediate" },
  );
}
export function acquireQuotaResetReconciliation(
  db: DbConnection,
  args: { key: string; lease: QuotaResetProof["currentLease"]; now: number },
): { operation: QuotaResetRecord; revision: number } | null {
  return db.transaction(
    (tx) => {
      const row = tx
        .select()
        .from(quotaResetOperations)
        .where(eq(quotaResetOperations.idempotencyKey, args.key))
        .get();
      if (
        !row ||
        row.state === "confirmed" ||
        args.now > row.record.proof.reconcileDeadlineAt
      )
        return null;
      const old = row.record.proof,
        current = args.lease;
      if (
        !isDeepStrictEqual(
          current.verifiedIdentity,
          old.billing.binding.identity,
        ) ||
        current.protocolVersion !== "0.174.0" ||
        current.verifiedAt > args.now ||
        args.now - current.verifiedAt > 60_000 ||
        current.generation < old.currentLease.generation ||
        current.verifiedAt < old.currentLease.verifiedAt ||
        current.verifiedAt < old.admittedAt ||
        (current.generation === old.currentLease.generation &&
          (current.leaseId !== old.currentLease.leaseId ||
            current.ownerId !== old.currentLease.ownerId ||
            current.connectionEpoch !== old.currentLease.connectionEpoch))
      )
        return null;
      if (
        row.state === "reconciling" &&
        current.generation === old.currentLease.generation
      )
        return null;
      const record = quotaResetRecordSchema.parse({
        ...row.record,
        state: "uncertain",
        updatedAt: args.now,
        proof: { ...old, state: "uncertain", currentLease: current },
      });
      const revision = row.revision + 1;
      tx.update(quotaResetOperations)
        .set({ state: "reconciling", record, revision, updatedAt: args.now })
        .where(eq(quotaResetOperations.id, row.id))
        .run();
      tx.insert(quotaResetAudit)
        .values({ operationId: row.id, at: args.now, event: "reconcile" })
        .run();
      return { operation: record, revision };
    },
    { behavior: "immediate" },
  );
}
export function settleQuotaReset(
  db: DbConnection,
  args: {
    key: string;
    revision: number;
    confirmed: boolean;
    outcome: QuotaResetRecord["outcome"];
    now: number;
  },
): QuotaResetRecord | null {
  return db.transaction(
    (tx) => {
      const row = tx
        .select()
        .from(quotaResetOperations)
        .where(eq(quotaResetOperations.idempotencyKey, args.key))
        .get();
      if (!row || row.revision !== args.revision || row.state === "confirmed")
        return row ? quotaResetRecordSchema.parse(row.record) : null;
      const state = args.confirmed ? "confirmed" : "uncertain";
      const record = quotaResetRecordSchema.parse({
        ...row.record,
        state,
        outcome: args.outcome,
        updatedAt: args.now,
        proof: { ...row.record.proof, state: "uncertain" },
      });
      tx.update(quotaResetOperations)
        .set({ state, record, updatedAt: args.now })
        .where(
          and(
            eq(quotaResetOperations.id, row.id),
            eq(quotaResetOperations.revision, args.revision),
          ),
        )
        .run();
      tx.insert(quotaResetAudit)
        .values({ operationId: row.id, at: args.now, event: state })
        .run();
      return record;
    },
    { behavior: "immediate" },
  );
}
