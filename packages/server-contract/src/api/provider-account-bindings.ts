import { z } from "zod";
import {
  providerAccountProfileIdSchema,
  providerAccountProfileSelectorSchema,
} from "@bb/domain";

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
    profileKind: z.enum(["current", "registered"]),
    profileId: providerAccountProfileIdSchema.nullable(),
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

const hostIdSchema = z.string().min(1).max(256);
export const providerAccountBindingCaptureRequestSchema = z
  .strictObject({
    environmentId: z.string().min(1).max(256),
    accountProfile: providerAccountProfileSelectorSchema.default({
      kind: "current",
    }),
    expectedHostId: hostIdSchema.optional(),
  })
  .superRefine((request, context) => {
    if (
      request.accountProfile.kind === "registered" &&
      request.expectedHostId === undefined
    )
      context.addIssue({
        code: "custom",
        path: ["expectedHostId"],
        message: "Registered account capture requires an expected host",
      });
  });
export const providerAccountProfileInfoSchema = z.strictObject({
  profileId: providerAccountProfileIdSchema,
  state: z.enum(["registered", "unavailable", "revoking", "revoked"]),
});
export const providerAccountProfilesListResponseSchema = z.strictObject({
  hostId: hostIdSchema,
  providerId: z.string().min(1).max(256),
  profiles: z.array(providerAccountProfileInfoSchema),
});
export const providerAccountProfileCreateResponseSchema = z.strictObject({
  hostId: hostIdSchema,
  providerId: z.string().min(1).max(256),
  profileId: providerAccountProfileIdSchema,
});
export const providerAccountProfileRevokeRequestSchema =
  providerAccountBindingScopeSchema.extend({
    profileId: providerAccountProfileIdSchema,
    expectedHostId: hostIdSchema,
  });
export const providerAccountProfileRevokeResponseSchema =
  providerAccountProfileCreateResponseSchema.extend({
    ok: z.literal(true),
    state: z.literal("revoked"),
  });
export type ProviderAccountBindingCaptureRequest = z.input<
  typeof providerAccountBindingCaptureRequestSchema
>;
export type ProviderAccountProfileInfo = z.infer<
  typeof providerAccountProfileInfoSchema
>;
export type ProviderAccountProfilesListResponse = z.infer<
  typeof providerAccountProfilesListResponseSchema
>;
export type ProviderAccountProfileCreateResponse = z.infer<
  typeof providerAccountProfileCreateResponseSchema
>;
export type ProviderAccountProfileRevokeRequest = z.infer<
  typeof providerAccountProfileRevokeRequestSchema
>;
export type ProviderAccountProfileRevokeResponse = z.infer<
  typeof providerAccountProfileRevokeResponseSchema
>;
