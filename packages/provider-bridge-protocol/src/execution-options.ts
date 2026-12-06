import {
  promptModeSchema,
  providerAccountBindingSnapshotSchema,
  providerAccountProfileSelectorSchema,
  reasoningLevelSchema,
  runtimePermissionPolicySchema,
  sessionOptionSelectionsSchema,
  serviceTierSchema,
} from "@bb/domain";
import { z } from "zod";

export const bridgeExecutionOptionsSchema = z
  .object({
    accountBinding: providerAccountBindingSnapshotSchema.nullable().optional(),
    accountProfile: providerAccountProfileSelectorSchema.optional(),
    model: z.string().min(1).optional(),
    serviceTier: serviceTierSchema.optional(),
    reasoningLevel: reasoningLevelSchema.optional(),
    promptMode: promptModeSchema.optional(),
    sessionOptions: sessionOptionSelectionsSchema.optional(),
    instructions: z.string().optional(),
    envVars: z.record(z.string(), z.string()).optional(),
    providerOptions: z.record(z.string(), z.unknown()).optional(),
  })
  .and(runtimePermissionPolicySchema);

export type BridgeExecutionOptions = z.infer<
  typeof bridgeExecutionOptionsSchema
>;
