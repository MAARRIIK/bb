import { z } from "zod";
export const helperPrepareSchema = z
  .object({
    question: z.string().trim().min(1).max(4000),
    context: z.string().max(8000),
  })
  .strict();
export const helperProposalSchema = z
  .object({
    schemaVersion: z.literal(1),
    context: z.string().max(8000),
    draft: z.string().max(13000),
    automaticModelCalls: z.literal(0),
    action: z.literal("review-in-composer"),
  })
  .strict();
export const ideSearchSchema = z
  .object({
    projectId: z.string().min(1),
    hostId: z.string().min(1),
    environmentId: z.string().min(1).nullable(),
    query: z.string().trim().min(2).max(200),
    cursor: z.string().max(2000).nullable(),
    limit: z.number().int().min(1).max(50),
  })
  .strict();
export const ideSearchResultSchema = z
  .object({
    projectId: z.string(),
    hostId: z.string(),
    query: z.string(),
    results: z.array(
      z
        .object({
          kind: z.enum(["project", "thread", "file"]),
          id: z.string(),
          label: z.string(),
        })
        .strict(),
    ),
    nextCursor: z.string().nullable(),
    fileStatus: z.enum(["not-requested", "ready", "unavailable"]),
  })
  .strict();
export const diagnosticInputSchema = z
  .object({ threadId: z.string().min(1) })
  .strict();
export const diagnosticExportSchema = z
  .object({
    schemaVersion: z.literal(1),
    generatedAt: z.number(),
    source: z.literal("persisted-thread-state"),
    observedAt: z.number(),
    threadId: z.string(),
    projectId: z.string(),
    environmentId: z.string().nullable(),
    status: z.string(),
    host: z
      .object({ id: z.string(), status: z.string(), observedAt: z.number() })
      .strict()
      .nullable(),
    lineage: z.array(
      z
        .object({
          requestId: z.string(),
          executionId: z.string(),
          observedAt: z.number(),
        })
        .strict(),
    ),
    excluded: z.array(z.string()),
  })
  .strict();
export type HelperPrepare = z.infer<typeof helperPrepareSchema>;
export type HelperProposal = z.infer<typeof helperProposalSchema>;
export type IdeSearch = z.infer<typeof ideSearchSchema>;
export type IdeSearchResult = z.infer<typeof ideSearchResultSchema>;
export type DiagnosticExport = z.infer<typeof diagnosticExportSchema>;
