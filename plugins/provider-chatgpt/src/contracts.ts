import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
const action = z.enum(["status", "login", "cancel", "logout", "models"]);
const input = z.object({ action }).strict();
export const result = z
  .object({
    phase: z.enum([
      "idle",
      "waiting",
      "exchanging",
      "connected",
      "denied",
      "expired",
      "cancelled",
      "no_plan",
      "invalid_identity",
      "failed",
      "revocation_unconfirmed",
    ]),
    url: z
      .string()
      .regex(/^http:\/\/127\.0\.0\.1:\d+\/open\/[a-zA-Z0-9_-]{43}$/)
      .optional(),
    models: z.array(z.string()).optional(),
    connected: z.boolean(),
    email: z.email().optional(),
  })
  .strict();
export type Result = z.infer<typeof result>;
export type Action = z.infer<typeof action>;
export const hostContract = defineRpcContract({
  connection: { input, output: result },
});
export const rpcContract = defineRpcContract({
  connection: {
    input: input.extend({ hostId: z.string().min(1) }),
    output: result,
  },
});
