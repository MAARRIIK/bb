import { providerAccountProfileIdSchema } from "@bb/domain";
import { z } from "zod";

export const providerProfileSignInAdmissionSchema = z.strictObject({
  hostId: z.string().min(1).max(256),
  hostSessionId: z.string().min(1).max(256),
  providerId: z.literal("codex"),
  profileId: providerAccountProfileIdSchema,
  profileFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  runId: z.string().min(1).max(256),
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  bridgeEpoch: z.string().uuid(),
  deadlineAt: z.number().int().nonnegative(),
});
export const providerProfileSignInContextParamsSchema = z.strictObject({
  providerId: z.literal("codex"),
  profileId: providerAccountProfileIdSchema,
});
export const providerProfileSignInContextResultSchema = z.strictObject({
  bridgeEpoch: z.string().uuid(),
  profileFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
});
export const providerProfileSignInNativeStateSchema = z.enum([
  "starting",
  "waiting",
  "closing",
  "awaiting_capture",
  "cancelled",
  "expired",
  "failed",
  "interrupted",
]);
export const providerProfileSignInReasonSchema = z.enum([
  "invalid",
  "conflict",
  "interrupted",
  "profile_busy",
  "profile_unavailable",
  "unsupported",
  "expired",
  "cancelled",
  "native_failed",
  "quiescence_unknown",
]);
export const providerProfileSignInDevicePromptSchema = z.strictObject({
  kind: z.literal("device-code"),
  verificationUrl: z
    .string()
    .min(1)
    .max(2048)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          url.origin === "https://auth.openai.com" &&
          url.pathname === "/codex/device" &&
          !url.search &&
          !url.hash &&
          !url.username &&
          !url.password
        );
      } catch {
        return false;
      }
    }),
  userCode: z.string().min(1).max(128),
});
const view = providerProfileSignInAdmissionSchema
  .pick({
    runId: true,
    generation: true,
    bridgeEpoch: true,
    profileId: true,
    deadlineAt: true,
  })
  .extend({
    reason: providerProfileSignInReasonSchema.optional(),
  });
export const providerProfileSignInViewSchema = z.discriminatedUnion("state", [
  view.extend({
    state: z.enum(["starting", "closing"]),
    quiescent: z.literal(false),
  }),
  view.extend({
    state: z.literal("waiting"),
    quiescent: z.literal(false),
    prompt: providerProfileSignInDevicePromptSchema.optional(),
  }),
  view.extend({
    state: z.enum(["awaiting_capture", "cancelled", "expired", "failed"]),
    quiescent: z.literal(true),
  }),
  view.extend({ state: z.literal("interrupted"), quiescent: z.boolean() }),
]);
export type ProviderProfileSignInAdmission = z.infer<
  typeof providerProfileSignInAdmissionSchema
>;
export type ProviderProfileSignInContextParams = z.infer<
  typeof providerProfileSignInContextParamsSchema
>;
export type ProviderProfileSignInContextResult = z.infer<
  typeof providerProfileSignInContextResultSchema
>;
export type ProviderProfileSignInNativeState = z.infer<
  typeof providerProfileSignInNativeStateSchema
>;
export type ProviderProfileSignInReason = z.infer<
  typeof providerProfileSignInReasonSchema
>;
export type ProviderProfileSignInDevicePrompt = z.infer<
  typeof providerProfileSignInDevicePromptSchema
>;
export type ProviderProfileSignInView = z.infer<
  typeof providerProfileSignInViewSchema
>;
