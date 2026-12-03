import { z } from "zod";

export const instructionsReviewStateSchema = z
  .object({
    instructions: z.string(),
    remindOnUpdate: z.boolean(),
    reviewedVersion: z.string().nullable(),
  })
  .strict();
export const instructionsReviewInputSchema = z
  .object({
    version: z.string().trim().min(1).max(128),
    remindOnUpdate: z.boolean(),
  })
  .strict();
