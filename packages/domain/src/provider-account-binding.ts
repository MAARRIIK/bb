import { z } from "zod";

const opaqueIdentity = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value),
    "Invalid account identity",
  );

export const providerCurrentAccountIdentitySchema = z
  .object({
    evidenceVersion: z.literal(1),
    routeMode: z.literal("nativeDirect"),
    assurance: z.literal("ephemeral-auth-owner-v1"),
    profile: z
      .object({
        kind: z.literal("current"),
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
      })
      .strict(),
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
