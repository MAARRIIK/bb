import { z } from "zod";
import { providerProfileSignInDevicePromptSchema } from "@bb/provider-bridge-protocol";
import { providerAccountProfileIdSchema } from "@bb/domain";

const token = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u);
export const providerProfileSignInStartRequestSchema = z.strictObject({
  environmentId: token,
  expectedHostId: token,
  profileId: providerAccountProfileIdSchema,
  clientRequestId: token,
});
export const providerProfileSignInRunRequestSchema = z.strictObject({
  runId: token,
});
export const providerProfileSignInResponseSchema = z
  .strictObject({
    operation: z.literal("logout").optional(),
    runId: token,
    hostId: token,
    providerId: z.literal("codex"),
    profileId: providerAccountProfileIdSchema,
    generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    state: z.enum([
      "preparing",
      "reserved",
      "dispatching",
      "starting",
      "waiting",
      "closing",
      "awaiting_capture",
      "capturing",
      "captured",
      "logged_out",
      "cancelled",
      "expired",
      "failed",
      "uncertain",
    ]),
    deadlineAt: z.number().int().nonnegative(),
    quiescent: z.boolean(),
    reason: z
      .enum([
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
        "server_restart",
        "deadline_expired",
        "capture_lease_expired",
        "transport_uncertain",
        "not_dispatched",
        "context_changed",
        "revoked",
      ])
      .nullable(),
    capturedBindingId: token.nullable(),
    prompt: providerProfileSignInDevicePromptSchema.optional(),
  })
  .superRefine((value, context) => {
    if (
      (value.state === "logged_out" &&
        (value.operation !== "logout" ||
          !value.quiescent ||
          value.capturedBindingId !== null)) ||
      (value.operation === "logout" &&
        (value.prompt !== undefined ||
          ["waiting", "awaiting_capture", "capturing", "captured"].includes(
            value.state,
          )))
    )
      context.addIssue({
        code: "custom",
        message: "Auth state does not match the admitted operation",
      });
    if (
      value.prompt !== undefined &&
      (value.state !== "waiting" || value.quiescent)
    )
      context.addIssue({
        code: "custom",
        message: "A device prompt requires a live waiting run",
      });
  });
export type ProviderProfileSignInStartRequest = z.infer<
  typeof providerProfileSignInStartRequestSchema
>;
export type ProviderProfileSignInRunRequest = z.infer<
  typeof providerProfileSignInRunRequestSchema
>;
export type ProviderProfileSignInResponse = z.infer<
  typeof providerProfileSignInResponseSchema
>;
