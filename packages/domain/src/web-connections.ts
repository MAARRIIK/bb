import { z } from "zod";
export const webProviderIdSchema = z.enum([
  "claude-web",
  "kimi-web",
  "qwen-web",
  "deepseek-web",
]);
export type WebProviderId = z.infer<typeof webProviderIdSchema>;
export const webProviderCatalog = [
  {
    id: "claude-web",
    label: "Claude Web",
    loginUrl: "https://claude.ai/login",
    route: "experimental",
    reason: "manual-private-profile-required",
    adapter: "provider-deepseek-web",
  },
  {
    id: "kimi-web",
    label: "Kimi Web",
    loginUrl: "https://www.kimi.com/",
    route: "experimental",
    reason: "manual-private-profile-required",
    adapter: "provider-deepseek-web",
  },
  {
    id: "qwen-web",
    label: "Qwen Web",
    loginUrl: "https://chat.qwen.ai/auth",
    route: "experimental",
    reason: "manual-private-profile-required",
    adapter: "provider-deepseek-web",
  },
  {
    id: "deepseek-web",
    label: "DeepSeek Web",
    loginUrl: "https://chat.deepseek.com/sign_in",
    route: "experimental",
    reason: "manual-private-profile-required",
    adapter: "provider-deepseek-web",
  },
] as const;
export const webProfileTargetSchema = z
  .object({
    hostId: z.string().min(1),
    instanceId: z.string().min(1),
    generation: z.string().min(1),
  })
  .strict();
export const webProfileRefSchema = z
  .object({
    profileId: z.uuid(),
    storageGeneration: z.uuid(),
    sessionGeneration: z.number().int().nonnegative(),
    sessionId: z.uuid(),
  })
  .strict();
export type WebProfileRef = z.infer<typeof webProfileRefSchema>;
export const webProfileStateSchema = z.enum([
  "signed-out",
  "manual-login",
  "unverified",
  "cancelled",
  "expired",
  "cleanup-required",
]);
export const webProfileSchema = z
  .object({
    id: z.uuid(),
    hostId: z.string().min(1),
    providerId: webProviderIdSchema,
    label: z.string().trim().min(1).max(100),
    revision: z.number().int().positive(),
    storageGeneration: z.uuid(),
    sessionGeneration: z.number().int().nonnegative(),
    sessionId: z.uuid().nullable(),
    state: webProfileStateSchema,
    target: webProfileTargetSchema.nullable(),
    expiresAt: z.number().int().positive().nullable(),
    pendingStorageGeneration: z.uuid().nullable(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .strict();
export type WebProfile = z.infer<typeof webProfileSchema>;
export const webProfileNativeRequestSchema = z
  .object({
    ...webProfileRefSchema.shape,
    providerId: webProviderIdSchema,
    operation: z.enum(["login", "finish", "cancel", "status", "logout"]),
    expiresAt: z.number().int().positive().nullable(),
    nextStorageGeneration: z.uuid().nullable(),
  })
  .strict();
export type WebProfileNativeRequest = z.infer<
  typeof webProfileNativeRequestSchema
>;
export const webProfileNativeResultSchema = z
  .object({
    ...webProfileRefSchema.shape,
    state: webProfileStateSchema,
    authentication: z.literal("unverified"),
    windowOpen: z.boolean(),
    expiresAt: z.number().int().positive().nullable(),
  })
  .strict();
export type WebProfileNativeResult = z.infer<
  typeof webProfileNativeResultSchema
>;
