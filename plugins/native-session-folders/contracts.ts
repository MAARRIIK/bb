import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const folderNameSchema = z.string().trim().min(1).max(80);
export const groupResultSchema = z.object({
  status: z.enum(["grouped", "preserved", "unsupported"]),
  projectId: z.string().nullable(),
  reason: z.string().nullable(),
});
export type GroupResult = z.infer<typeof groupResultSchema>;

export const hostContract = defineRpcContract({
  groupCodex: {
    input: z
      .object({
        sessionId: z.uuid(),
        folderName: folderNameSchema,
      })
      .strict(),
    output: groupResultSchema,
  },
});

export const syncResultSchema = z.object({
  threadId: z.string(),
  status: z.enum(["grouped", "preserved", "unsupported", "skipped", "failed"]),
  projectId: z.string().nullable(),
  reason: z.string().nullable(),
});
export type SyncResult = z.infer<typeof syncResultSchema>;

export const rpcContract = defineRpcContract({
  syncThread: {
    experimental_description:
      "Assign one IDE Codex conversation to the native project; preserve existing assignments.",
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: syncResultSchema,
  },
  syncAll: {
    experimental_description:
      "Synchronize the latest native sessions of active and archived IDE Codex threads.",
    input: z.object({}).strict(),
    output: z.array(syncResultSchema),
  },
});
