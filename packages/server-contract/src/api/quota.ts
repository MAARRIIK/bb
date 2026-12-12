import { z } from "zod";
import {
  quotaSnapshotSchema,
  quotaTargetSchema,
  quotaResetRecordSchema,
} from "@bb/domain";
export const quotaInventorySchema = z
  .object({
    snapshots: z.array(quotaSnapshotSchema),
    profileLinks: z
      .array(
        z.strictObject({
          snapshotId: quotaSnapshotSchema.shape.snapshotId,
          accountRef: z.string().min(1),
          revision: z.number().int().positive(),
          label: z.string().nullable(),
        }),
      )
      .optional(),
    availability: z.enum(["ready", "unavailable"]),
  })
  .strict();
export const quotaReadSchema = z
  .object({ target: quotaTargetSchema, refresh: z.boolean() })
  .strict();
export const quotaLedgerInputSchema = z
  .object({
    accountRef: z.string().min(1).max(2048),
    limit: z.number().int().min(1).max(100),
  })
  .strict();
export const quotaLedgerSchema = z
  .object({ operations: z.array(quotaResetRecordSchema) })
  .strict();
export type QuotaInventory = z.infer<typeof quotaInventorySchema>;
export type QuotaRead = z.infer<typeof quotaReadSchema>;
export type QuotaLedger = z.infer<typeof quotaLedgerSchema>;

import {
  quotaResetTargetSchema,
  quotaResetObservationSchema,
  quotaAutoPolicySchema,
} from "@bb/domain";
export const quotaResetTargetInputSchema = z
  .object({ target: quotaResetTargetSchema })
  .strict();
export const quotaResetManualSchema = quotaResetTargetInputSchema.extend({
  clientRequestId: z.uuid(),
  confirmed: z.literal(true),
});
export const quotaResetReconcileSchema = quotaResetTargetInputSchema.extend({
  idempotencyKey: z.uuid(),
});
export const quotaResetPolicyInputSchema = quotaResetTargetInputSchema.extend({
  enabled: z.boolean(),
  expectedRevision: z.number().int().nonnegative(),
});
export const quotaResetTargetsSchema = z.object({
  targets: z.array(
    quotaResetTargetSchema.extend({
      title: z.string(),
      accountLabel: z.string(),
    }),
  ),
});
export const quotaResetStateSchema = z.object({
  target: quotaResetTargetSchema,
  supported: z.boolean(),
  reason: z.string().nullable(),
  availableCount: z.number().int().nonnegative().nullable(),
  observation: quotaResetObservationSchema.nullable(),
  canReset: z.boolean(),
  policy: quotaAutoPolicySchema.nullable(),
  operation: quotaResetRecordSchema.nullable(),
});
export type QuotaResetState = z.infer<typeof quotaResetStateSchema>;
export type QuotaResetManual = z.infer<typeof quotaResetManualSchema>;
export type QuotaResetPolicyInput = z.infer<typeof quotaResetPolicyInputSchema>;
export type QuotaResetTargets = z.infer<typeof quotaResetTargetsSchema>;
