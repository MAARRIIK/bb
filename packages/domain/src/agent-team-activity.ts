import { z } from "zod";

const id = z.string().min(1).max(256);
const generation = z.number().int().nonnegative();
export const experimentalTeamContextSchema = z.strictObject({
  requestId: id, taskId: id, roleId: id, executionId: id.nullable(),
  requestGeneration: generation, taskGeneration: generation,
  advisorActivation: z.literal("explicit-thread"),
  memoryScope: z.literal("project"), memoryProjectId: id,
});
export type ExperimentalTeamContext = z.infer<typeof experimentalTeamContextSchema>;

export const agentTeamActivityQuerySchema = z.strictObject({
  requestId: id.optional(), cursor: z.string().max(2048).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AgentTeamActivityQuery = z.infer<typeof agentTeamActivityQuerySchema>;
export const agentTeamActivityCursorSchema = z.tuple([id, generation, id, z.string().max(256), z.string().max(256)]);
export const agentTeamActivitySchema = z.strictObject({
  version: z.literal(1),
  request: z.strictObject({
    id, teamId: id, projectId: id, originThreadId: id, status: z.string(),
    generation, definitionRevision: generation,
  }),
  policy: z.strictObject({
    advisorActivation: z.literal("explicit-thread"),
    memoryScope: z.literal("project"), memoryProjectId: id,
    globalMemory: z.literal("explicit-selection"),
    advisorVerdict: z.literal("advice-only"),
  }),
  graph: z.strictObject({
    id, compilerVersion: z.string().nullable(), graphVersion: z.number().int().positive(), phase: z.string(),
    requestGeneration: generation, cancelEpoch: generation,
    nodes: z.array(z.strictObject({ id, roleId: id })),
    edges: z.array(z.strictObject({ id, fromNodeId: id, toNodeId: id, trigger: z.enum(["dispatch", "success", "failure", "rework"]) })),
  }).nullable(),
  items: z.array(z.strictObject({
    task: z.strictObject({
      id, parentTaskId: id.nullable(), roleId: id, status: z.string(), generation,
      title: z.string().min(1).max(400).nullable().default(null),
    }),
    activityAt: z.number().int().nonnegative().max(8_640_000_000_000_000).nullable().default(null),
    configuredRole: z.strictObject({ id, name: z.string(), providerId: id, model: z.string() }).nullable(),
    execution: z.strictObject({
      id, attempt: z.number().int().positive(), threadId: id,
      taskGeneration: generation, requestGeneration: generation,
      stopRequestedAt: z.number().nullable(), stopSettledAt: z.number().nullable(), stopOutcome: z.string().nullable(), runtimeStatus: z.string().nullable(), stopAckedAt: z.number().nullable(),
    }).nullable(),
    input: z.strictObject({ id, queuedMessageId: id, kind: z.string(), yieldRequested: z.boolean() }).nullable(),
    native: z.strictObject({
      originalRequestId: id.nullable(), requestId: id.nullable(),
      providerId: id.nullable(), providerSessionId: id.nullable(),
      providerRunId: z.string().min(1).nullable(), providerThreadId: z.string().min(1).nullable(),
      dispatchExecutionId: id.nullable(), dispatchState: z.string().nullable(), state: z.string(),
    }).nullable(),
    result: z.strictObject({ id, status: z.string(), verdict: z.string() }).nullable(),
    decision: z.strictObject({ id, nodeId: id.nullable(), kind: z.string(), edgeId: id.nullable(), sourceInputId: id.nullable(), sourceResultId: id.nullable(), sourceExecutionId: id.nullable(), sourceTaskId: id.nullable(), state: z.string(), capacityState: z.string() }).nullable(),
    branch: z.strictObject({ id: generation, epoch: generation, phase: z.string(), visitPhase: z.string(), current: z.boolean() }).nullable(),
    generationCurrent: z.boolean(),
    diagnostic: z.enum(["stale-generation", "stopping-awaiting-terminal", "cancelled", "failed",
      "awaiting-verification", "waiting-children", "native-dispatch-uncertain", "awaiting-native-acceptance",
      "native-running", "settled", "queued", "awaiting-execution"]),
  })),
  nextCursor: z.string().nullable(),
});
export type AgentTeamActivity = z.infer<typeof agentTeamActivitySchema>;
