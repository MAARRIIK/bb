import { internalProviderAuthKeeperNativeAdmissionSchema } from "@bb/domain/internal-provider-auth-keeper";
import { providerAccountProfileIdSchema } from "@bb/domain";
import { z } from "zod";

export const providerProfileSignInAdmissionSchema =
  internalProviderAuthKeeperNativeAdmissionSchema;
export const providerProfileSignInContextParamsSchema = z.strictObject({
  operation: z.literal("logout").optional(),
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
  "logged_out",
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
export function safeCodexBrowserUrl(value: string) {
  try {
    const u = new URL(value),
      p = u.searchParams;
    const req = {
      client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
      response_type: "code",
      code_challenge_method: "S256",
    };
    const keys = [
      ...Object.keys(req),
      "state",
      "code_challenge",
      "redirect_uri",
      "originator",
      "id_token_add_organizations",
      "codex_cli_simplified_flow",
      "scope",
    ];
    return (
      u.origin === "https://auth.openai.com" &&
      u.pathname === "/oauth/authorize" &&
      !u.hash &&
      !u.username &&
      !u.password &&
      [...p.keys()].every(
        (k) => keys.includes(k) && p.getAll(k).length === 1,
      ) &&
      Object.entries(req).every(([k, v]) => p.get(k) === v) &&
      [
        "http://127.0.0.1:1455/auth/callback",
        "http://127.0.0.1:1457/auth/callback",
        "http://localhost:1455/auth/callback",
        "http://localhost:1457/auth/callback",
      ].includes(p.get("redirect_uri") ?? "") &&
      /^[A-Za-z0-9_-]{43}$/.test(p.get("code_challenge") ?? "") &&
      /^[A-Za-z0-9_-]{16,256}$/.test(p.get("state") ?? "")
    );
  } catch {
    return false;
  }
}

export const providerProfileSignInPromptSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("browser"),
    verificationUrl: z.string().min(1).max(2048).refine(safeCodexBrowserUrl),
  }),
  z.strictObject({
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
  }),
]);
const view = providerProfileSignInAdmissionSchema
  .pick({
    runId: true,
    generation: true,
    bridgeEpoch: true,
    profileId: true,
    deadlineAt: true,
    operation: true,
  })
  .extend({
    reason: providerProfileSignInReasonSchema.optional(),
  });
export const providerProfileSignInViewSchema = z
  .discriminatedUnion("state", [
    view.extend({
      state: z.enum(["starting", "closing"]),
      quiescent: z.literal(false),
    }),
    view.extend({
      state: z.literal("waiting"),
      quiescent: z.literal(false),
      prompt: providerProfileSignInPromptSchema.optional(),
    }),
    view.extend({
      state: z.enum([
        "awaiting_capture",
        "logged_out",
        "cancelled",
        "expired",
        "failed",
      ]),
      quiescent: z.literal(true),
    }),
    view.extend({ state: z.literal("interrupted"), quiescent: z.boolean() }),
  ])
  .superRefine((value, context) => {
    if (
      (value.state === "logged_out" && value.operation !== "logout") ||
      (value.operation === "logout" &&
        (value.state === "waiting" || value.state === "awaiting_capture"))
    )
      context.addIssue({
        code: "custom",
        message: "Native auth state does not match the admitted operation",
      });
  });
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
export type ProviderProfileSignInPrompt = z.infer<
  typeof providerProfileSignInPromptSchema
>;
export type ProviderProfileSignInView = z.infer<
  typeof providerProfileSignInViewSchema
>;
