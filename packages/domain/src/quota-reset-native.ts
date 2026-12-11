import { z } from "zod";
import {
  quotaResetProofSchema,
  quotaResetIntentSchema,
} from "./quota-reset.js";
export const quotaResetTargetSchema = z
  .object({
    threadId: z.string().min(1).max(256),
    accountRef: z.string().min(1).max(256),
  })
  .strict();
export type QuotaResetTarget = z.infer<typeof quotaResetTargetSchema>;
const id = z.string().min(1),
  ms = z.number().int().safe().nonnegative();
export const quotaResetObservationSchema = z.object({
  accountRef: id,
  bindingId: id,
  bindingRevision: ms.positive(),
  connectionEpoch: id,
  transportLease: quotaResetProofSchema.shape.admittedTransport,
  observedAt: ms,
  ordinaryUsageAllowed: z.boolean().nullable(),
  availableCount: ms.nullable(),
  credits: z
    .array(
      z.object({
        id,
        coverage: z.literal("codexRateLimits").nullable(),
        status: z.enum(["available", "redeeming", "redeemed"]).nullable(),
        grantedAt: ms.nullable(),
        expiry: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("unknown") }),
          z.object({ kind: z.literal("none") }),
          z.object({ kind: z.literal("at"), unixSeconds: ms }),
        ]),
      }),
    )
    .nullable(),
  windows: z.array(
    z.object({
      usedPercent: z.number().finite().nonnegative().nullable(),
      durationMins: ms.positive().nullable(),
      resetsAt: ms.nullable(),
    }),
  ),
});
export const quotaResetResultSchema = z.object({
  status: z.enum(["confirmed", "unknown", "blocked"]),
  intent: quotaResetIntentSchema,
  accountRef: id,
  connectionEpoch: id,
  transportLease: quotaResetProofSchema.shape.admittedTransport,
  outcome: z
    .enum(["reset", "nothingToReset", "noCredit", "alreadyRedeemed"])
    .nullable(),
  observation: quotaResetObservationSchema.nullable(),
});
export const quotaNativeRequestSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("read"),
      threadId: id,
      binding: quotaResetProofSchema.shape.billing.shape.binding,
    })
    .strict(),
  z
    .object({
      action: z.enum(["consume", "reconcile"]),
      threadId: id,
      proof: quotaResetProofSchema,
    })
    .strict(),
]);
export type QuotaNativeRequest = z.infer<typeof quotaNativeRequestSchema>;
export const quotaNativeAnswerSchema = z.discriminatedUnion("supported", [
  z
    .object({
      supported: z.literal(false),
      reason: z.enum([
        "session_unavailable",
        "unsupported_contract",
        "binding_changed",
        "request_failed",
      ]),
    })
    .strict(),
  z
    .object({
      supported: z.literal(true),
      billing: quotaResetProofSchema.shape.billing,
      lease: quotaResetProofSchema.shape.currentLease,
      observation: quotaResetObservationSchema,
      result: quotaResetResultSchema.nullable(),
    })
    .strict(),
]);
export type QuotaNativeAnswer = z.infer<typeof quotaNativeAnswerSchema>;
export const quotaAutoPolicySchema = z
  .object({
    owner: id,
    target: quotaResetTargetSchema,
    bindingHash: id,
    enabled: z.boolean(),
    revision: ms.positive(),
  })
  .strict();
export type QuotaAutoPolicy = z.infer<typeof quotaAutoPolicySchema>;
