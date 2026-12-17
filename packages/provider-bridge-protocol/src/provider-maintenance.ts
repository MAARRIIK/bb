import { z } from "zod";
import {
  providerCurrentAccountIdentitySchema,
  providerAccountBindingSnapshotSchema,
  providerAccountProfileIdSchema,
  providerAccountProfileSelectorSchema,
  type ProviderAccountBindingSnapshot,
  type ProviderAccountProfileSelector,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";

export const providerMaintenanceParamsSchema = z
  .object({
    providerId: z.string().min(1),
    cwd: z.string().min(1).optional(),
    providerOptions: z.record(z.string(), z.unknown()).optional(),
    envVars: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();

export type ProviderMaintenanceParams = z.infer<
  typeof providerMaintenanceParamsSchema
>;

export const providerAccountCurrentParamsSchema =
  providerMaintenanceParamsSchema.extend({
    cwd: z.string().min(1),
    accountBinding: providerAccountBindingSnapshotSchema
      .nullable()
      .default(null),
    accountProfile: providerAccountProfileSelectorSchema.optional(),
  });
export type ProviderAccountCurrentParams = z.infer<
  typeof providerAccountCurrentParamsSchema
>;

export function resolveProviderAccountProfileSelector(args: {
  accountProfile?: ProviderAccountProfileSelector;
  accountBinding?: ProviderAccountBindingSnapshot | null;
}): ProviderAccountProfileSelector {
  const bound = args.accountBinding?.identity.profile;
  const derived: ProviderAccountProfileSelector | null =
    bound === undefined
      ? null
      : bound.kind === "registered"
        ? { kind: "registered", profileId: bound.profileId }
        : { kind: "current" };
  const selected: ProviderAccountProfileSelector =
    args.accountProfile === undefined
      ? (derived ?? { kind: "current" })
      : providerAccountProfileSelectorSchema.parse(args.accountProfile);
  if (
    derived !== null &&
    (selected.kind !== derived.kind ||
      (selected.kind === "registered" &&
        derived.kind === "registered" &&
        selected.profileId !== derived.profileId))
  )
    throw new Error(
      "Provider account profile does not match the accepted binding",
    );
  return selected;
}

export function assertProviderAccountProfileIdentity(
  selected: ProviderAccountProfileSelector,
  identity: ProviderCurrentAccountIdentity,
): void {
  if (
    selected.kind !== identity.profile.kind ||
    (selected.kind === "registered" &&
      identity.profile.kind === "registered" &&
      selected.profileId !== identity.profile.profileId)
  )
    throw new Error(
      "Provider account identity does not match the selected profile",
    );
}

export const providerAccountProfilesListParamsSchema = z.strictObject({
  providerId: z.string().min(1),
});
export const providerAccountProfilesCreateParamsSchema =
  providerAccountProfilesListParamsSchema;
export const providerAccountProfilesRevokeParamsSchema =
  providerAccountProfilesListParamsSchema.extend({
    profileId: providerAccountProfileIdSchema,
  });
export const providerAccountProfileStateSchema = z.enum([
  "registered",
  "unavailable",
  "revoked",
]);
export const providerAccountProfilesListResultSchema = z.array(
  z.strictObject({
    profileId: providerAccountProfileIdSchema,
    state: providerAccountProfileStateSchema,
  }),
);
export const providerAccountProfilesCreateResultSchema = z.strictObject({
  profileId: providerAccountProfileIdSchema,
});
export const providerAccountProfilesRevokeResultSchema = z.strictObject({
  ok: z.literal(true),
});
export type ProviderAccountProfilesListParams = z.infer<
  typeof providerAccountProfilesListParamsSchema
>;
export type ProviderAccountProfilesCreateParams = z.infer<
  typeof providerAccountProfilesCreateParamsSchema
>;
export type ProviderAccountProfilesRevokeParams = z.infer<
  typeof providerAccountProfilesRevokeParamsSchema
>;
export type ProviderAccountProfilesListResult = z.infer<
  typeof providerAccountProfilesListResultSchema
>;
export type ProviderAccountProfilesCreateResult = z.infer<
  typeof providerAccountProfilesCreateResultSchema
>;
export type ProviderAccountProfilesRevokeResult = z.infer<
  typeof providerAccountProfilesRevokeResultSchema
>;

export const providerInstallationRequirementSchema = z.enum(["thread_rewind"]);
export type ProviderInstallationRequirement = z.infer<
  typeof providerInstallationRequirementSchema
>;

export const providerInstallationStatusParamsSchema =
  providerMaintenanceParamsSchema.extend({
    requirement: providerInstallationRequirementSchema.optional(),
    checkUpdates: z.boolean().default(true),
  });
export type ProviderInstallationStatusParams = z.infer<
  typeof providerInstallationStatusParamsSchema
>;

export const providerHealthSchema = z
  .object({
    status: z.enum([
      "ready",
      "not_installed",
      "unauthenticated",
      "expired",
      "unsupported_version",
      "unknown",
    ]),
    statusMessage: z.string().min(1).nullable(),
    accountEmail: z.string().nullable(),
    planLabel: z.string().min(1).nullable(),
    installedVersion: z.string().min(1).nullable(),
    minimumSupportedVersion: z.string().min(1).nullable(),
    canInstall: z.boolean(),
    canUpdate: z.boolean(),
    loginCommand: z.string().min(1).nullable(),
    localLoginCommand: z.string().min(1).nullable().optional(),
    internal_DO_NOT_USE_setupGuidePlanLabel: z
      .string()
      .min(1)
      .nullable()
      .optional(),
  })
  .passthrough();

export type ProviderHealth = z.infer<typeof providerHealthSchema>;

export const providerUsageWindowSchema = z
  .object({
    label: z.string().min(1),
    durationSeconds: z.number().int().positive().nullable().optional(),
    usedPercent: z.number().min(0).max(100),
    resetsAt: z.string().min(1).nullable(),
    cost: z
      .object({
        usedUsdCents: z.number().int().nonnegative(),
        limitUsdCents: z.number().int().positive(),
      })
      .optional(),
  })
  .passthrough();

export type ProviderUsageWindow = z.infer<typeof providerUsageWindowSchema>;

export const providerUsageSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("ok"),
      accountEmail: z.string().email().nullable(),
      planLabel: z.string().min(1).nullable(),
      observedAt: z.number().int().positive().nullish(),
      windows: z.array(providerUsageWindowSchema),
    })
    .passthrough(),
  z.object({ status: z.literal("not_installed") }).passthrough(),
  z.object({ status: z.literal("unauthenticated") }).passthrough(),
  z.object({ status: z.literal("expired") }).passthrough(),
  z
    .object({
      status: z.literal("error"),
      message: z.string().min(1),
      planLabel: z.string().min(1).nullable().default(null),
      accountEmail: z.string().nullable().default(null),
    })
    .passthrough(),
]);

export type ProviderUsage = z.infer<typeof providerUsageSchema>;

export const providerHealthResultSchema = z.discriminatedUnion("supported", [
  z.object({ supported: z.literal(false) }).passthrough(),
  z
    .object({
      supported: z.literal(true),
      health: providerHealthSchema,
    })
    .passthrough(),
]);

export type ProviderHealthResult = z.infer<typeof providerHealthResultSchema>;

export const providerUsageResultSchema = z.discriminatedUnion("supported", [
  z.object({ supported: z.literal(false) }).passthrough(),
  z
    .object({
      supported: z.literal(true),
      accountIdentity: providerCurrentAccountIdentitySchema.optional(),
      usage: providerUsageSchema,
    })
    .passthrough(),
]);

export type ProviderUsageResult = z.infer<typeof providerUsageResultSchema>;

export const providerInstallationActionKindSchema = z.enum([
  "install",
  "update",
]);
export type ProviderInstallationActionKind = z.infer<
  typeof providerInstallationActionKindSchema
>;

export const providerInstallationActionSchema = z
  .object({
    kind: providerInstallationActionKindSchema,
    label: z.enum(["Install", "Update"]),
    command: z.string().min(1),
  })
  .passthrough();
export type ProviderInstallationAction = z.infer<
  typeof providerInstallationActionSchema
>;

export const providerInstallationSourceSchema = z.enum([
  "notInstalled",
  "npmGlobal",
  "external",
]);
export type ProviderInstallationSource = z.infer<
  typeof providerInstallationSourceSchema
>;

export const providerInstallationStatusSchema = z
  .object({
    executableName: z.string().min(1),
    executablePath: z.string().min(1).nullable(),
    installed: z.boolean(),
    installSource: providerInstallationSourceSchema,
    currentVersion: z.string().min(1).nullable(),
    latestVersion: z.string().min(1).nullable(),
    minimumSupportedVersion: z.string().min(1).nullable(),
    npmPackageName: z.string().min(1).nullable(),
    npmGlobalPackageVersion: z.string().min(1).nullable(),
    installAction: providerInstallationActionSchema.nullable(),
    needsUpdate: z.boolean(),
    versionUnsupported: z.boolean(),
  })
  .passthrough();
export type ProviderInstallationStatus = z.infer<
  typeof providerInstallationStatusSchema
>;

export const providerInstallationRunParamsSchema =
  providerMaintenanceParamsSchema.extend({
    action: providerInstallationActionKindSchema,
  });
export type ProviderInstallationRunParams = z.infer<
  typeof providerInstallationRunParamsSchema
>;

export const providerInstallationCommandSchema = z
  .object({
    command: z.string().min(1),
    args: z.array(z.string()).max(64),
    displayCommand: z.string().min(1),
  })
  .passthrough();
export type ProviderInstallationCommand = z.infer<
  typeof providerInstallationCommandSchema
>;

export const providerInstallationVerificationSchema = z.discriminatedUnion(
  "kind",
  [
    z.object({ kind: z.literal("installed") }).passthrough(),
    z
      .object({
        kind: z.literal("version_changed"),
        previousVersion: z.string().min(1),
      })
      .passthrough(),
    z
      .object({
        kind: z.literal("version_at_least"),
        version: z.string().min(1),
      })
      .passthrough(),
  ],
);
export type ProviderInstallationVerification = z.infer<
  typeof providerInstallationVerificationSchema
>;

export const providerInstallationRunResultSchema = z.discriminatedUnion(
  "available",
  [
    z
      .object({
        available: z.literal(false),
        message: z.string().min(1),
      })
      .passthrough(),
    z
      .object({
        available: z.literal(true),
        command: providerInstallationCommandSchema,
        verification: providerInstallationVerificationSchema,
      })
      .passthrough(),
  ],
);
export type ProviderInstallationRunResult = z.infer<
  typeof providerInstallationRunResultSchema
>;
