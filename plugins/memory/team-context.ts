import { z } from "zod";

export const teamMemoryTargetSchema = z.strictObject({
  projectId: z.string().min(1).max(200),
  teamId: z.string().min(1).max(128),
});

export const teamMemorySaveSchema = teamMemoryTargetSchema.extend({
  expectedMemoryId: z.string().min(1).nullable(),
  expectedVersion: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .nullable(),
  details: z.string().max(16_000),
  reason: z.string().trim().min(1).max(500),
});

export const teamMemoryResponseSchema = teamMemoryTargetSchema.extend({
  memory: z
    .strictObject({
      id: z.string().min(1),
      version: z.number().int().positive(),
      details: z.string(),
    })
    .nullable(),
});

export type TeamMemoryTarget = z.infer<typeof teamMemoryTargetSchema>;
export type TeamMemorySave = z.infer<typeof teamMemorySaveSchema>;
export type TeamMemoryResponse = z.infer<typeof teamMemoryResponseSchema>;
