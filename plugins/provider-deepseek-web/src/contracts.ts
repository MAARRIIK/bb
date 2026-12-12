import { siteId } from "./sites.js";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  actionResultSchema,
  hostActionInputSchema,
  executeInputSchema,
  executeOutputSchema,
  exchangeInputSchema,
  exchangeOutputSchema,
} from "./vocabulary.js";

export const browserTargetSchema = z
  .object({
    hostId: z.string().min(1),
    instanceId: z.string().min(1),
    generation: z.string().min(1),
  })
  .strict();
const legacyBindingFields = {
  sessionId: z.uuid(),
  ...browserTargetSchema.shape,
  tabId: z.string().min(1),
  conversationUrl: z.url().nullable(),
};
export const legacyBindingSchema = z.object(legacyBindingFields).strict();
export const bindingSchema = z
  .object({
    ...legacyBindingFields,
    version: z.literal(3),
    providerId: siteId,
    routeBindingId: z.uuid(),
    profile: z
      .object({
        profileId: z.uuid(),
        storageGeneration: z.uuid(),
        sessionGeneration: z.number().int().nonnegative(),
        sessionId: z.uuid(),
      })
      .strict(),
  })
  .strict();
export const recoverySchema = z
  .object({
    target: browserTargetSchema.nullable(),
    routeBindingId: z.uuid().optional(),
    reason: z.enum([
      "provider_changed",
      "host_changed",
      "profile_changed",
      "legacy_manual_reconnect",
      "unsupported_binding",
    ]),
  })
  .strict();
export const threadInput = z.object({ threadId: z.string().min(1) }).strict();
export const inspectionSchema = z
  .object({
    status: z.enum([
      "ready",
      "login_required",
      "verification_required",
      "layout_changed",
      "generating",
      "service_unavailable",
      "model_unavailable",
    ]),
    hint: z.string(),
    url: z.string(),
  })
  .strict();
export const executionRequestSchema = threadInput.extend({
  requestId: z.uuid(),
});
export const executionStartSchema = executionRequestSchema.extend(
  executeInputSchema.shape,
);
export const executionStatusSchema = z.discriminatedUnion("state", [
  z.object({ requestId: z.uuid(), state: z.literal("running") }).strict(),
  z
    .object({
      requestId: z.uuid(),
      state: z.literal("completed"),
      output: executeOutputSchema,
    })
    .strict(),
  z
    .object({
      requestId: z.uuid(),
      state: z.literal("failed"),
      error: z.string().max(4_000),
    })
    .strict(),
  z.object({ requestId: z.uuid(), state: z.literal("cancelled") }).strict(),
]);
export const rpcContract = defineRpcContract({
  website: { input: threadInput, output: siteId },
  profiles: {
    input: threadInput,
    output: z.array(
      z
        .object({ id: z.uuid(), label: z.string(), ready: z.boolean() })
        .strict(),
    ),
  },
  desktops: {
    input: threadInput,
    output: z.array(
      z.object({ target: browserTargetSchema, label: z.string() }).strict(),
    ),
  },
  connect: {
    input: threadInput
      .extend({ target: browserTargetSchema, profileId: z.uuid() })
      .strict(),
    output: bindingSchema,
  },
  status: {
    input: threadInput,
    output: z.object({
      binding: bindingSchema.nullable(),
      inspection: inspectionSchema.nullable(),
      recovery: recoverySchema.nullable(),
    }),
  },
  disconnect: {
    input: threadInput.extend({
      expectedRouteBindingId: z.uuid().optional(),
      forgetMovedHost: z.literal(true).optional(),
    }),
    output: z.null(),
  },
  exchange: {
    input: threadInput.extend(exchangeInputSchema.shape),
    output: exchangeOutputSchema,
  },
  execute: {
    input: threadInput.extend(executeInputSchema.shape),
    output: executeOutputSchema,
  },
  executionStart: {
    input: executionStartSchema,
    output: executionStatusSchema,
  },
  executionStatus: {
    input: executionRequestSchema,
    output: executionStatusSchema,
  },
  executionCancel: {
    input: executionRequestSchema,
    output: executionStatusSchema,
  },
});
export const hostContract = defineRpcContract({
  execute: { input: hostActionInputSchema, output: actionResultSchema },
});
