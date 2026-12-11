import { z } from "zod";
export const QUOTA_FRESHNESS_MS = 300_000;
const id = z.string().min(1).max(2048);
const timestamp = z.number().int().safe().nonnegative().nullable();
export const quotaTargetSchema = z
  .object({
    machineId: id,
    pluginId: id,
    resourceId: id,
    providerId: id,
    accountKey: id.nullable(),
  })
  .strict();
export type QuotaTarget = z.infer<typeof quotaTargetSchema>;
export const quotaWindowSchema = z
  .object({
    id,
    model: id.nullable(),
    kind: z.enum(["five-hour", "daily", "weekly", "custom", "unknown"]),
    durationSeconds: z.number().int().positive().safe().nullable(),
    state: z.enum(["known", "unknown", "unsupported"]),
    usedPercent: z.number().finite().nonnegative().nullable(),
    utilizationPrecision: z.enum(["exact-provider", "approximate", "unknown"]),
    observedAt: timestamp,
    utilizationObservedAt: timestamp,
    utilizationSource: z.enum(["header", "usage", "legacy"]).nullable(),
    measurementSource: z.enum(["header", "usage", "legacy"]).nullable(),
    resetsAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .strict();
export type QuotaWindow = z.infer<typeof quotaWindowSchema>;
export const quotaSnapshotSchema = z
  .object({
    schemaVersion: z.literal(1),
    snapshotId: z.string().regex(/^[a-f0-9]{64}$/u),
    target: quotaTargetSchema,
    label: id,
    sourceLabel: id,
    quotaOwnerKey: id.nullable(),
    observedAt: timestamp,
    status: z.enum(["observed", "unknown", "unsupported", "error"]),
    refreshSupported: z.boolean(),
    refreshError: z.string().max(512).nullable(),
    windows: z.array(quotaWindowSchema).max(128),
  })
  .strict();
export type QuotaSnapshot = z.infer<typeof quotaSnapshotSchema>;
export function evaluateQuotaWindow(
  window: Pick<
    QuotaWindow,
    | "state"
    | "usedPercent"
    | "utilizationPrecision"
    | "observedAt"
    | "utilizationObservedAt"
    | "resetsAt"
  >,
  now: number,
  available = true,
) {
  const remainingPercent =
    window.state !== "known" ||
    window.usedPercent === null ||
    !Number.isFinite(window.usedPercent) ||
    window.usedPercent < 0
      ? null
      : Math.max(0, 100 - window.usedPercent);
  const amountAt =
    window.utilizationPrecision === "exact-provider"
      ? window.utilizationObservedAt
      : window.observedAt;
  const resetAt = window.resetsAt === null ? null : Date.parse(window.resetsAt);
  const freshness =
    window.state === "unsupported"
      ? "unsupported"
      : !Number.isFinite(now) || !Number.isFinite(amountAt) || amountAt === null
        ? "unknown"
        : amountAt > now ||
            (window.observedAt !== null && window.observedAt > now)
          ? "clock-skew"
          : !available || now - amountAt >= QUOTA_FRESHNESS_MS
            ? "stale"
            : resetAt !== null && Number.isFinite(resetAt) && resetAt <= now
              ? "reset-due"
              : window.state !== "known" || remainingPercent === null
                ? "unknown"
                : "fresh";
  return {
    remainingPercent,
    freshness,
    authoritative:
      freshness === "fresh" && window.utilizationPrecision === "exact-provider",
    resetInMs:
      resetAt !== null && Number.isFinite(resetAt)
        ? Math.max(0, resetAt - now)
        : null,
  };
}
