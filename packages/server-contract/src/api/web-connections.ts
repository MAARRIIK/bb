import { z } from "zod";
import {
  webProfileSchema,
  webProviderIdSchema,
  webProfileTargetSchema,
} from "@bb/domain";
export const webCatalogResponseSchema = z
  .object({
    providers: z.array(
      z
        .object({
          id: webProviderIdSchema,
          label: z.string(),
          loginUrl: z.url(),
          route: z.enum(["unsupported", "experimental", "blocked"]),
          reason: z.string(),
          adapter: z.string().nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export const webProfilesListInputSchema = z
  .object({ hostId: z.string().min(1) })
  .strict();
export const webProfilesResponseSchema = z
  .object({ profiles: z.array(webProfileSchema) })
  .strict();
export const webProfileCreateSchema = z
  .object({
    hostId: z.string().min(1),
    providerId: webProviderIdSchema,
    label: z.string().trim().min(1).max(100),
  })
  .strict();
export const webProfileActionSchema = z
  .object({
    profileId: z.uuid(),
    expectedRevision: z.number().int().positive(),
    operation: z.enum(["login", "finish", "cancel", "status", "logout"]),
    target: webProfileTargetSchema.nullable(),
  })
  .strict();
export type WebProfileCreate = z.infer<typeof webProfileCreateSchema>;
export type WebProfileAction = z.infer<typeof webProfileActionSchema>;
export type WebCatalogResponse = z.infer<typeof webCatalogResponseSchema>;
