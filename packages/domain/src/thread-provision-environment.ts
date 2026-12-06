import { z } from "zod";
import { environmentMachineSelectionSchema } from "./environment.js";
import { jsonValueSchema } from "./json-value.js";

const reuseIntentSchema = z.object({
  type: z.literal("reuse"),
  environmentId: z.string().min(1),
});

const providerIntentSchema = z.object({
  type: z.literal("provider"),
  environmentProviderId: z.string().min(1),
  machine: environmentMachineSelectionSchema,
  inputs: jsonValueSchema.nullable(),
  selectionResolved: z.boolean().default(true),
});

export const threadProvisionEnvironmentIntentSchema = z.discriminatedUnion(
  "type",
  [reuseIntentSchema, providerIntentSchema],
);

export type ThreadProvisionEnvironmentIntent = z.infer<
  typeof threadProvisionEnvironmentIntentSchema
>;
