import { z } from "zod";
import { hostPlatformSchema } from "@bb/host-daemon-contract/local";
import {
  providerAccountProfileIdSchema,
  providerAccountProfileSelectorSchema,
  providerAccountRefSchema,
  providerAccountDisplayNameSchema,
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
export const providerAccountProfilesScopeSchema =
  providerAccountBindingScopeSchema.extend({
    expectedHostId: hostIdSchema.optional(),
  });
export type ProviderAccountProfilesScope = z.infer<
  typeof providerAccountProfilesScopeSchema
>;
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
export const providerAccountProfileCreateSchema =
  providerAccountProfilesScopeSchema.extend({
    displayName: providerAccountDisplayNameSchema.optional(),
  });
export const providerAccountProfileInfoSchema = z.strictObject({
  displayName: providerAccountDisplayNameSchema.optional(),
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
export const providerAccountProfileLogoutRequestSchema =
  providerAccountProfileRevokeRequestSchema.extend({
    clientRequestId: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u),
  });
export type ProviderAccountProfileLogoutRequest = z.infer<
  typeof providerAccountProfileLogoutRequestSchema
>;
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

export const providerAccountRegistryScopeSchema =
  providerAccountBindingScopeSchema.extend({
    expectedHostId: hostIdSchema,
  });
export const providerAccountRegistryReadScopeSchema =
  providerAccountRegistryScopeSchema.partial({ environmentId: true });
export type ProviderAccountRegistryReadScope = z.infer<
  typeof providerAccountRegistryReadScopeSchema
>;
export const providerAccountRegistryEntrySchema =
  providerAccountBindingInfoSchema.extend({
    requiresSignIn: z.boolean().optional(),
    accountRef: providerAccountRefSchema,
    displayName: providerAccountDisplayNameSchema.nullable(),
    removedAt: z.number().int().nonnegative().nullable(),
    isDefault: z.boolean(),
  });
export const providerAccountRegistryPolicySchema = z
  .strictObject({
    requiredHostDaemonProtocolVersion: z.number().int().positive(),
    host: z.strictObject({
      connected: z.boolean(),
      compatible: z.boolean(),
      platform: hostPlatformSchema.nullable(),
    }),
    signIn: z.strictObject({
      providerSupported: z.boolean(),
      platformSupported: z.boolean().nullable(),
      publicStartEnabled: z.boolean(),
      startBlocker: z
        .enum([
          "provider_unsupported",
          "host_disconnected",
          "host_protocol_incompatible",
          "host_platform_unknown",
          "host_platform_unsupported",
          "public_start_disabled",
        ])
        .nullable(),
    }),
    profileUsage: z.discriminatedUnion("supported", [
      z.strictObject({
        supported: z.literal(false),
        scope: z.literal("machine_provider_only"),
      }),
      z.strictObject({
        supported: z.literal(true),
        scope: z.literal("verified_profile"),
      }),
    ]),
    logout: z.strictObject({ supported: z.boolean() }),
  })
  .superRefine((value, context) => {
    if (
      value.signIn.publicStartEnabled !==
        (value.signIn.startBlocker === null) ||
      (value.signIn.publicStartEnabled &&
        (!value.host.connected ||
          !value.host.compatible ||
          value.signIn.platformSupported !== true ||
          !value.signIn.providerSupported)) ||
      ((value.logout.supported || value.profileUsage.supported) &&
        !value.signIn.publicStartEnabled)
    )
      context.addIssue({
        code: "custom",
        message:
          "Account auth availability must match the verified host policy",
      });
  });
export const providerAccountRegistryResponseSchema = z
  .strictObject({
    hostId: hostIdSchema,
    providerId: z.string().min(1).max(256),
    defaultAccountRef: providerAccountRefSchema.nullable(),
    capabilities: z.strictObject({
      accountBinding: z.boolean(),
      isolatedProfiles: z.boolean(),
      registryMetadata: z.boolean(),
      logout: z.boolean(),
    }),
    policy: providerAccountRegistryPolicySchema,
    entries: z.array(providerAccountRegistryEntrySchema),
  })
  .superRefine((value, context) => {
    if (
      value.capabilities.logout !== value.policy.logout.supported ||
      (value.policy.signIn.publicStartEnabled &&
        !value.capabilities.isolatedProfiles)
    )
      context.addIssue({
        code: "custom",
        message: "Account capabilities must match host auth policy",
      });
  });
export const providerAccountRegistryRenameRequestSchema =
  providerAccountRegistryScopeSchema.extend({
    accountRef: providerAccountRefSchema,
    displayName: providerAccountDisplayNameSchema.nullable(),
  });
export const providerAccountRegistryEntryRequestSchema =
  providerAccountRegistryScopeSchema.extend({
    accountRef: providerAccountRefSchema,
  });
export const providerAccountRegistryDefaultRequestSchema =
  providerAccountRegistryScopeSchema.extend({
    accountRef: providerAccountRefSchema.nullable(),
  });
export type ProviderAccountRegistryResponse = z.infer<
  typeof providerAccountRegistryResponseSchema
>;
export type ProviderAccountRegistryScope = z.infer<
  typeof providerAccountRegistryScopeSchema
>;
export type ProviderAccountRegistryRenameRequest = z.infer<
  typeof providerAccountRegistryRenameRequestSchema
>;
export type ProviderAccountRegistryEntryRequest = z.infer<
  typeof providerAccountRegistryEntryRequestSchema
>;
export type ProviderAccountRegistryDefaultRequest = z.infer<
  typeof providerAccountRegistryDefaultRequestSchema
>;
