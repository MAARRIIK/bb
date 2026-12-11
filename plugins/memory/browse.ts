import { z } from "zod";
export const memoryScopeInputSchema = z
  .object({
    scope: z.enum(["project", "global"]),
    projectId: z.string().min(1).nullable(),
  })
  .strict()
  .refine(
    (x) =>
      x.scope === "project" ? x.projectId !== null : x.projectId === null,
    { message: "Project scope requires projectId; global scope requires null" },
  );
export const memoryBrowseInputSchema = z
  .object({
    scope: z.enum(["project", "global"]),
    projectId: z.string().min(1).nullable(),
    query: z.string().max(200),
    after: z.string().max(200).nullable(),
    limit: z.number().int().min(1).max(100),
  })
  .strict()
  .refine(
    (x) =>
      x.scope === "project" ? x.projectId !== null : x.projectId === null,
    { message: "Choose an exact project or explicit global scope" },
  );
export const memoryHistoryInputSchema = z
  .object({
    scope: z.enum(["project", "global"]),
    projectId: z.string().min(1).nullable(),
    id: z.string().min(1),
    limit: z.number().int().min(1).max(50),
  })
  .strict()
  .refine(
    (x) =>
      x.scope === "project" ? x.projectId !== null : x.projectId === null,
    { message: "Choose an exact project or explicit global scope" },
  );
export const memoryHistoryEntrySchema = z
  .object({
    version: z.number(),
    action: z.string(),
    snapshot_json: z.string(),
    source_thread_id: z.string().nullable(),
    write_reason: z.string(),
    created_at: z.number(),
  })
  .strict();
