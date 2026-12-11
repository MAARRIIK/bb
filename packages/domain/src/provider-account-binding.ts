import { z } from "zod";

const opaqueIdentity = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value),
    "Invalid account identity",
  );

export const providerAccountProfileIdSchema = z
  .string()
  .regex(
    /^profile_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u,
  );

export type ProviderAccountProfileId = z.infer<
  typeof providerAccountProfileIdSchema
>;

export const providerAccountProfileSelectorSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("current") }),
    z.strictObject({
      kind: z.literal("registered"),
      profileId: providerAccountProfileIdSchema,
    }),
  ],
);

export type ProviderAccountProfileSelector = z.infer<
  typeof providerAccountProfileSelectorSchema
>;

export const providerCurrentAccountIdentitySchema = z
  .object({
    evidenceVersion: z.literal(1),
    routeMode: z.literal("nativeDirect"),
    assurance: z.literal("ephemeral-auth-owner-v1"),
    profile: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("current"),
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
      }),
      z.strictObject({
        kind: z.literal("registered"),
        profileId: providerAccountProfileIdSchema,
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
      }),
    ]),
    account: z.object({ id: opaqueIdentity, userId: opaqueIdentity }).strict(),
  })
  .strict();

export type ProviderCurrentAccountIdentity = z.infer<
  typeof providerCurrentAccountIdentitySchema
>;

export const providerAccountBindingSnapshotSchema = z
  .object({
    bindingId: opaqueIdentity,
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    hostId: opaqueIdentity,
    providerId: opaqueIdentity,
    identity: providerCurrentAccountIdentitySchema,
  })
  .strict();

export type ProviderAccountBindingSnapshot = z.infer<
  typeof providerAccountBindingSnapshotSchema
>;
export const providerAccountRefSchema = z.string().min(1).max(256);
export type ProviderAccountRef = z.infer<typeof providerAccountRefSchema>;
export const providerAccountDisplayNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value));
