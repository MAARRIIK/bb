import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  claimQuotaReset,
  listQuotaResetOperations,
  observeQuotaResetEpoch,
  readQuotaResetOperation,
  settleQuotaReset,
  acquireQuotaResetReconciliation,
  type DbConnection,
} from "@bb/db";
import type {
  QuotaResetIntent,
  QuotaResetProof,
  QuotaResetRecord,
} from "@bb/domain";
export interface QuotaResetObservation {
  accountRef: string;
  bindingId: string;
  bindingRevision: number;
  connectionEpoch: string;
  transportLease: QuotaResetProof["admittedTransport"];
  observedAt: number;
  ordinaryUsageAllowed: boolean | null;
  availableCount: number | null;
  credits: ReadonlyArray<{
    id: string;
    coverage: "codexRateLimits" | null;
    status: "available" | "redeeming" | "redeemed" | null;
    grantedAt: number | null;
    expiry:
      | { kind: "unknown" }
      | { kind: "none" }
      | { kind: "at"; unixSeconds: number };
  }> | null;
  windows: ReadonlyArray<{
    usedPercent: number | null;
    durationMins: number | null;
    resetsAt: number | null;
  }>;
}
export interface QuotaResetAdapter {
  read(args: { includeDetails: boolean }): Promise<QuotaResetObservation>;
  consume(intent: QuotaResetIntent): Promise<QuotaResetResult>;
  reconcile(intent: QuotaResetIntent): Promise<QuotaResetResult>;
}
export interface QuotaResetResult {
  status: "confirmed" | "unknown" | "blocked";
  intent: QuotaResetIntent;
  accountRef: string;
  connectionEpoch: string;
  transportLease: QuotaResetProof["admittedTransport"];
  outcome: QuotaResetRecord["outcome"];
  observation: QuotaResetObservation | null;
}
export function createQuotaResetService(options: {
  db: DbConnection;
  billing: QuotaResetProof["billing"];
  lease: QuotaResetProof["currentLease"];
  adapter: (
    readOperation: (key: string) => Promise<QuotaResetProof | null>,
  ) => QuotaResetAdapter;
  authorize?: () => void;
  dispatch?: Parameters<typeof claimQuotaReset>[1]["dispatch"];
  now: () => number;
}) {
  const billing = structuredClone(options.billing),
    lease = structuredClone(options.lease);
  const owner = billing.accountRef;
  const adapter = options.adapter(async (key) => {
    const operation = readQuotaResetOperation(options.db, key);
    return operation?.quotaOwnerKey === owner && operation.state !== "confirmed"
      ? operation.proof
      : null;
  });
  const matches = (value: QuotaResetObservation, now: number) =>
    value.accountRef === owner &&
    value.bindingId === billing.binding.bindingId &&
    value.bindingRevision === billing.binding.revision &&
    value.connectionEpoch === lease.connectionEpoch &&
    isDeepStrictEqual(value.transportLease, {
      leaseId: lease.leaseId,
      generation: lease.generation,
      ownerId: lease.ownerId,
      connectionEpoch: lease.connectionEpoch,
    }) &&
    Number.isSafeInteger(value.observedAt) &&
    value.observedAt <= now &&
    now - value.observedAt <= 60_000;
  function exhaustion(
    value: QuotaResetObservation,
    now: number,
  ): boolean | null {
    if (!matches(value, now) || !value.windows.length) return null;
    const validWindows = value.windows.filter(
      (w) =>
        w.usedPercent !== null &&
        Number.isFinite(w.usedPercent) &&
        w.usedPercent >= 0 &&
        w.durationMins !== null &&
        w.durationMins > 0 &&
        (w.resetsAt === null || w.resetsAt * 1000 > now),
    );

    const exhausted = validWindows.some(
      (w) => w.usedPercent !== null && w.usedPercent >= 100,
    );
    if (exhausted && value.ordinaryUsageAllowed === false) return true;
    return validWindows.length === value.windows.length &&
      !exhausted &&
      value.ordinaryUsageAllowed === true
      ? false
      : null;
  }
  async function observe() {
    const observation = await adapter.read({ includeDetails: true });
    const now = options.now(),
      exhausted = exhaustion(observation, now);
    if (exhausted !== null)
      observeQuotaResetEpoch(options.db, {
        owner,
        observedAt: observation.observedAt,
        exhausted,
      });
    return { observation, exhausted };
  }
  async function settle(
    operation: QuotaResetRecord,
    revision: number,
    result: QuotaResetResult,
  ) {
    const now = options.now(),
      readback = result.observation;
    const exact =
      result.accountRef === owner &&
      result.connectionEpoch === lease.connectionEpoch &&
      isDeepStrictEqual(result.intent, operation.proof.intent) &&
      isDeepStrictEqual(result.transportLease, {
        leaseId: lease.leaseId,
        generation: lease.generation,
        ownerId: lease.ownerId,
        connectionEpoch: lease.connectionEpoch,
      });
    const confirmed =
      exact &&
      result.status === "confirmed" &&
      result.outcome !== null &&
      readback !== null &&
      readback.observedAt >= operation.proof.admittedAt &&
      matches(readback, now);
    const record = settleQuotaReset(options.db, {
      key: operation.proof.intent.idempotencyKey,
      revision,
      confirmed,
      outcome: exact ? result.outcome : null,
      now,
    });
    if (confirmed && readback) {
      const exhausted = exhaustion(readback, now);
      if (exhausted !== null)
        observeQuotaResetEpoch(options.db, {
          owner,
          observedAt: readback.observedAt,
          exhausted,
        });
    }
    return record;
  }
  return {
    observe,
    async request(initiator: "manual" | "auto") {
      const pending = listQuotaResetOperations(options.db, owner, 1)[0];
      if (pending && pending.state !== "confirmed") return pending;
      const { observation, exhausted } = await observe(),
        now = options.now();
      if (
        exhausted !== true ||
        !matches(observation, now) ||
        observation.availableCount === null ||
        observation.availableCount < 1
      )
        throw new Error(
          "Reset requires fresh exact-account exhaustion and credits",
        );
      const credit = observation.credits?.find(
        (c) =>
          c.coverage === "codexRateLimits" &&
          c.status === "available" &&
          c.grantedAt !== null &&
          c.grantedAt <= Math.floor(now / 1000) &&
          c.expiry.kind !== "unknown" &&
          (c.expiry.kind === "none" ||
            c.expiry.unixSeconds > Math.floor(now / 1000)),
      );
      if (!credit || credit.grantedAt === null)
        throw new Error("Available reset credit details required");
      const proof: QuotaResetProof = {
        billing,
        admittedTransport: {
          leaseId: lease.leaseId,
          generation: lease.generation,
          ownerId: lease.ownerId,
          connectionEpoch: lease.connectionEpoch,
        },
        currentLease: lease,
        intent: {
          idempotencyKey: randomUUID(),
          creditId: credit.id,
          coverage: "codexRateLimits",
        },
        state: "admitted",
        admittedAt: now,
        reconcileDeadlineAt: now + 60_000,
        eligibility: {
          creditId: credit.id,
          coverage: "codexRateLimits",
          status: "available",
          grantedAt: credit.grantedAt,
          observedAt: observation.observedAt,
          availableCount: observation.availableCount,
          expiresAt:
            credit.expiry.kind === "at" ? credit.expiry.unixSeconds : null,
        },
      };
      const claimed = claimQuotaReset(options.db, {
        owner,
        initiator,
        authorize: options.authorize,
        dispatch: options.dispatch,
        proof,
        now,
      });
      if (!claimed.claimed) return claimed.operation;
      try {
        return await settle(
          claimed.operation,
          1,
          await adapter.consume(claimed.operation.proof.intent),
        );
      } catch {
        return settleQuotaReset(options.db, {
          key: proof.intent.idempotencyKey,
          revision: 1,
          confirmed: false,
          outcome: null,
          now: options.now(),
        });
      }
    },
    async reconcile(key: string) {
      const original = readQuotaResetOperation(options.db, key);
      if (
        !original ||
        original.quotaOwnerKey !== owner ||
        !isDeepStrictEqual(original.proof.billing, billing)
      )
        throw new Error("Reset operation scope mismatch");
      const claimed = acquireQuotaResetReconciliation(options.db, {
        key,
        lease,
        now: options.now(),
      });
      if (!claimed) return readQuotaResetOperation(options.db, key);
      try {
        return await settle(
          claimed.operation,
          claimed.revision,
          await adapter.reconcile(claimed.operation.proof.intent),
        );
      } catch {
        return settleQuotaReset(options.db, {
          key,
          revision: claimed.revision,
          confirmed: false,
          outcome: null,
          now: options.now(),
        });
      }
    },
  };
}
