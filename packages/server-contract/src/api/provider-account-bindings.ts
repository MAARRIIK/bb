import { z } from "zod";

export const providerAccountBindingScopeSchema = z
  .object({
    environmentId: z.string().min(1).max(256),
  })
  .strict();

export const providerAccountBindingInfoSchema = z
  .object({
    bindingId: z.string().min(1).max(256),
    hostId: z.string().min(1).max(256),
    providerId: z.string().min(1).max(256),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    profileKind: z.literal("current"),
    createdAt: z.number().int().nonnegative(),
    revokedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();

export const providerAccountBindingCaptureResponseSchema = z
  .object({
    binding: providerAccountBindingInfoSchema,
    created: z.boolean(),
  })
  .strict();

export type ProviderAccountBindingScope = z.infer<
  typeof providerAccountBindingScopeSchema
>;
export type ProviderAccountBindingInfo = z.infer<
  typeof providerAccountBindingInfoSchema
>;
export type ProviderAccountBindingCaptureResponse = z.infer<
  typeof providerAccountBindingCaptureResponseSchema
>;
