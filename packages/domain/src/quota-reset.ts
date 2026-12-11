import { z } from "zod";
import { providerAccountBindingSnapshotSchema } from "./provider-account-binding.js";
const id = z.string().min(1).max(2048);
const ms = z.number().int().safe().nonnegative();
export const quotaResetIntentSchema = z
  .object({
    idempotencyKey: z.uuid(),
    creditId: id,
    coverage: z.literal("codexRateLimits"),
  })
  .strict();
const transport = z
  .object({
    leaseId: id,
    generation: ms.positive(),
    ownerId: id,
    connectionEpoch: id,
  })
  .strict();
export const quotaResetProofSchema = z
  .object({
    billing: z
      .object({ binding: providerAccountBindingSnapshotSchema, accountRef: id })
      .strict(),
    admittedTransport: transport,
    currentLease: transport.extend({
      protocolVersion: z.literal("0.174.0"),
      verifiedIdentity: providerAccountBindingSnapshotSchema.shape.identity,
      verifiedAt: ms,
    }),
    intent: quotaResetIntentSchema,
    state: z.enum(["admitted", "uncertain"]),
    admittedAt: ms,
    reconcileDeadlineAt: ms,
    eligibility: z
      .object({
        creditId: id,
        coverage: z.literal("codexRateLimits"),
        status: z.literal("available"),
        grantedAt: ms,
        observedAt: ms,
        availableCount: ms.positive(),
        expiresAt: ms.nullable(),
      })
      .strict(),
  })
  .strict();
export type QuotaResetIntent = z.infer<typeof quotaResetIntentSchema>;
export type QuotaResetProof = z.infer<typeof quotaResetProofSchema>;
export const quotaResetRecordSchema = z
  .object({
    operationId: z.uuid(),
    quotaOwnerKey: id,
    epoch: ms.positive(),
    initiator: z.enum(["manual", "auto"]),
    state: z.enum(["admitted", "uncertain", "confirmed"]),
    proof: quotaResetProofSchema,
    updatedAt: ms,
    outcome: z
      .enum(["reset", "nothingToReset", "noCredit", "alreadyRedeemed"])
      .nullable(),
  })
  .strict();
export type QuotaResetRecord = z.infer<typeof quotaResetRecordSchema>;
export const quotaResetAuditSchema = z
  .object({
    sequence: ms.positive(),
    operationId: z.uuid(),
    at: ms,
    event: z.enum(["admitted", "uncertain", "confirmed", "reconcile"]),
  })
  .strict();
export type QuotaResetAudit = z.infer<typeof quotaResetAuditSchema>;
