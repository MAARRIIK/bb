import { z } from "zod";
export const PORTABLE_UI_KEYS = [
  "threadContextCard.pinned",
  "sidebar.updates.providerCli",
] as const;
export const portableValuesSchema = z
  .object({
    "threadContextCard.pinned": z.boolean(),
    "sidebar.updates.providerCli": z.boolean(),
  })
  .strict();
export const portableRevisionsSchema = z
  .object({
    "threadContextCard.pinned": z.number().int().nonnegative(),
    "sidebar.updates.providerCli": z.number().int().nonnegative(),
  })
  .strict();
export const portablePreferencesSchema = z
  .object({ schemaVersion: z.literal(1), values: portableValuesSchema })
  .strict();
export const portableSnapshotSchema = z
  .object({
    document: portablePreferencesSchema,
    revisions: portableRevisionsSchema,
  })
  .strict();
export const portableApplySchema = z
  .object({
    document: portablePreferencesSchema,
    expectedRevisions: portableRevisionsSchema,
  })
  .strict();
export const portableResetSchema = z
  .object({ expectedRevisions: portableRevisionsSchema })
  .strict();
export type PortablePreferences = z.infer<typeof portablePreferencesSchema>;
export type PortableSnapshot = z.infer<typeof portableSnapshotSchema>;
export type PortableApply = z.infer<typeof portableApplySchema>;
export type PortableReset = z.infer<typeof portableResetSchema>;
