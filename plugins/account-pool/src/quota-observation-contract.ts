import { z } from "zod";

const timestampSchema = z.number().int().nonnegative().safe().nullable();
const resourceSchema = z
  .object({
    id: z.string().min(1),
    providerId: z.string().min(1),
    accountKey: z.string().min(1).nullable(),
    label: z.string().min(1),
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("shared") }).strict(),
      z
        .object({
          kind: z.literal("host"),
          hostId: z.string().min(1),
          hostName: z.string().min(1),
        })
        .strict(),
    ]),
  })
  .strict();

export const usageObservationWindowSchema = z
  .object({
    id: z.string().min(1),
    model: z.string().min(1).nullable(),
    kind: z.enum(["five-hour", "daily", "weekly", "custom", "unknown"]),
    durationSeconds: z.number().int().positive().safe().nullable(),
    legacyDisplayMinutes: z.number().int().positive().safe().nullable(),
    state: z.enum(["known", "unknown", "unsupported"]),
    usedPercent: z.number().nonnegative().nullable(),
    utilizationPrecision: z.enum(["exact-provider", "approximate", "unknown"]),
    resetsAt: z.iso.datetime({ offset: true }).nullable(),
    observedAt: timestampSchema,
    measurementSource: z.enum(["header", "usage"]).nullable(),
    utilizationObservedAt: timestampSchema,
    utilizationSource: z.enum(["header", "usage"]).nullable(),
    reportedStatus: z.string().nullable(),
  })
  .strict()
  .superRefine((window, ctx) => {
    if ((window.state === "known") !== (window.usedPercent !== null))
      ctx.addIssue({
        code: "custom",
        message: "Known consumption requires a numeric measurement.",
      });
    if (
      (window.usedPercent === null) !==
      (window.utilizationPrecision === "unknown")
    )
      ctx.addIssue({
        code: "custom",
        message: "Consumption precision must match measurement availability.",
      });
    if (
      window.state === "unsupported" &&
      [
        window.durationSeconds,
        window.legacyDisplayMinutes,
        window.resetsAt,
        window.observedAt,
        window.measurementSource,
        window.reportedStatus,
      ].some((value) => value !== null)
    )
      ctx.addIssue({
        code: "custom",
        message: "Unsupported windows cannot contain measurements.",
      });
    if (
      window.utilizationPrecision !== "exact-provider" &&
      (window.utilizationObservedAt !== null ||
        window.utilizationSource !== null)
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Approximate or unknown amounts cannot claim their own freshness.",
      });
    if (
      window.utilizationPrecision === "exact-provider" &&
      (window.utilizationObservedAt === null ||
        window.utilizationSource === null)
    )
      ctx.addIssue({
        code: "custom",
        message: "Exact provider amounts require their own provenance.",
      });
    const expectedKind =
      window.durationSeconds === null
        ? "unknown"
        : window.durationSeconds === 18_000
          ? "five-hour"
          : window.durationSeconds === 86_400
            ? "daily"
            : window.durationSeconds === 604_800
              ? "weekly"
              : "custom";
    if (window.kind !== expectedKind)
      ctx.addIssue({
        code: "custom",
        message: "Window kind must match its exact reported duration.",
      });
  });

export const usageObservationSchema = z
  .object({
    resource: resourceSchema,
    observedAt: timestampSchema,
    availability: z.enum(["observed", "never-observed", "unsupported"]),
    refreshError: z
      .enum([
        "Usage could not be collected for this account. Try refreshing usage.",
      ])
      .nullable(),
    windows: z.array(usageObservationWindowSchema),
  })
  .strict();

export const usageObservationInputSchema = z
  .object({ resourceId: z.string().min(1) })
  .strict();
export const usageObservationMethod = "provider-usage.v2.readObservation";
export type UsageObservation = z.infer<typeof usageObservationSchema>;
export type UsageObservationWindow = z.infer<
  typeof usageObservationWindowSchema
>;
