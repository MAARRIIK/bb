import { z } from "zod";
import { promptInputSchema, type PromptInput } from "./shared-types.js";

export const AGENT_TEAM_CHAT_MAX_INPUT_PARTS = 128;
export const AGENT_TEAM_CHAT_MAX_INPUT_BYTES = 64 * 1024 * 1024;
export const AGENT_TEAM_CHAT_MAX_TEXT_LENGTH = 1_000_000;

export const agentTeamChatIdentifierSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) =>
      value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/u.test(value),
    "Identifiers cannot contain control characters or surrounding whitespace",
  );

export const agentTeamChatVisiblePromptInputSchema = z.discriminatedUnion(
  "type",
  [
    promptInputSchema.options[0].omit({ visibility: true }).strict(),
    promptInputSchema.options[1].omit({ visibility: true }).strict(),
    promptInputSchema.options[2].omit({ visibility: true }).strict(),
    promptInputSchema.options[3].omit({ visibility: true }).strict(),
  ],
);
export type AgentTeamChatVisiblePromptInput = z.infer<
  typeof agentTeamChatVisiblePromptInputSchema
>;

export function agentTeamChatInputBudgetError(
  input: readonly PromptInput[],
):
  | "empty_input"
  | "too_many_parts"
  | "text_too_long"
  | "serialized_input_too_large"
  | null {
  if (input.length === 0) return "empty_input";
  if (input.length > AGENT_TEAM_CHAT_MAX_INPUT_PARTS) return "too_many_parts";
  if (
    input.reduce(
      (length, part) => length + (part.type === "text" ? part.text.length : 0),
      0,
    ) > AGENT_TEAM_CHAT_MAX_TEXT_LENGTH
  )
    return "text_too_long";
  if (
    new TextEncoder().encode(JSON.stringify(input)).byteLength >
    AGENT_TEAM_CHAT_MAX_INPUT_BYTES
  )
    return "serialized_input_too_large";
  return null;
}

export const agentTeamChatInputSchema = z
  .array(agentTeamChatVisiblePromptInputSchema)
  .min(1)
  .max(AGENT_TEAM_CHAT_MAX_INPUT_PARTS)
  .superRefine((input, ctx) => {
    const error = agentTeamChatInputBudgetError(input);
    if (error !== null) ctx.addIssue({ code: "custom", message: error });
  });

const positiveRevisionSchema = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);
export const agentTeamChatRequestedEventDataSchema = z.strictObject({
  intentId: agentTeamChatIdentifierSchema,
  clientMessageId: agentTeamChatIdentifierSchema,
  teamId: agentTeamChatIdentifierSchema,
  teamRevision: positiveRevisionSchema,
  input: agentTeamChatInputSchema,
});
export type AgentTeamChatRequestedEventData = z.infer<
  typeof agentTeamChatRequestedEventDataSchema
>;

export const agentTeamChatPhaseSchema = z.enum([
  "preparing_environment",
  "queued",
  "starting",
  "running",
  "stopping",
  "report_received",
  "failed",
  "cancelled",
]);
export type AgentTeamChatPhase = z.infer<typeof agentTeamChatPhaseSchema>;
export const agentTeamChatRawStatusSchema = z.enum([
  "succeeded",
  "failed",
  "interrupted",
]);
export type AgentTeamChatRawStatus = z.infer<
  typeof agentTeamChatRawStatusSchema
>;
export const agentTeamChatVerdictSchema = z.enum([
  "pending",
  "accepted",
  "rejected",
]);

export type AgentTeamChatVerdict = z.infer<typeof agentTeamChatVerdictSchema>;

export const agentTeamChatStatusEventDataSchema = z
  .strictObject({
    intentId: agentTeamChatIdentifierSchema,
    clientMessageId: agentTeamChatIdentifierSchema,
    requestId: agentTeamChatIdentifierSchema.nullable(),
    generation: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    revision: positiveRevisionSchema,
    phase: agentTeamChatPhaseSchema,
    rootTaskId: agentTeamChatIdentifierSchema.nullable(),
    executionId: agentTeamChatIdentifierSchema.nullable(),
    resultId: agentTeamChatIdentifierSchema.nullable(),
    rawStatus: agentTeamChatRawStatusSchema.nullable(),
    verdict: agentTeamChatVerdictSchema.nullable(),
  })
  .superRefine((status, ctx) => {
    const issue = (path: keyof typeof status, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (status.rootTaskId !== null && status.requestId === null)
      issue("rootTaskId", "A root task requires a materialized request");
    if (status.executionId !== null && status.rootTaskId === null)
      issue("executionId", "An execution requires a root task");
    if (
      status.phase === "preparing_environment" &&
      (status.requestId !== null ||
        status.rootTaskId !== null ||
        status.executionId !== null)
    )
      issue(
        "phase",
        "Environment preparation precedes request materialization",
      );
    if (
      ["starting", "running", "report_received"].includes(status.phase) &&
      (status.requestId === null || status.rootTaskId === null)
    )
      issue(
        "requestId",
        "This phase requires a materialized request and root task",
      );
    if (
      ["running", "report_received"].includes(status.phase) &&
      status.executionId === null
    )
      issue("executionId", "This phase requires an execution");
    if (status.phase === "report_received") {
      if (
        status.resultId === null ||
        status.rawStatus === null ||
        status.verdict === null
      )
        issue(
          "resultId",
          "A received report requires a result, raw status and verdict",
        );
    } else if (
      status.resultId !== null ||
      status.rawStatus !== null ||
      status.verdict !== null
    )
      issue("resultId", "Result evidence belongs to a received report");
  });
export type AgentTeamChatStatusEventData = z.infer<
  typeof agentTeamChatStatusEventDataSchema
>;
