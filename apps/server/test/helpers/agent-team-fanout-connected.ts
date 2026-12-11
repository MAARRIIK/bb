import {z} from "zod";
import type {BbPluginApi, PluginHookName} from "@get-bb/plugin-sdk";
import {createFakePluginHost} from "@get-bb/plugin-sdk/testing";
import {threadRunningResponseSchema} from "@bb/server-contract";
import {hostSchema} from "@bb/domain";
import {invokePluginInline, setPluginHookProvider, type PluginHookRegistration} from "../../src/services/plugins/plugin-hook-registry.js";
import {isPluginDispatchRequeuedRecently} from "../../src/services/threads/dispatch-hooks.js";
import {runQueuedMessageDispatch} from "../../src/services/threads/queued-message-dispatch.js";

import {asc, eq, gt} from "drizzle-orm";
import {expect, vi} from "vitest";
import {agentTeamManagedInputs, queuedTaskRuns, threadRunDispatches, captureAgentTeamControllerGraphChatIntentInTransaction, admitPreparedAgentTeamControllerGraphChatGroupInTransaction, claimPendingAgentTeamChatPreparationInTransaction, claimQueuedThreadMessageGroup, completeAgentTeamChatPreparationInTransaction, finishAgentTeamChatQueuePreparationInTransaction, resolveAgentTeamRoleAccountBindings, agentTeamGraphDecisions, agentTeamTaskExecutions, agentTeamTaskResults, captureProviderAccountBindingInTransaction, getThread, queuedThreadMessages, saveAgentTeamDefinition, setProjectAgentTeam} from "@bb/db";
import {listEvents} from "@bb/db/testing";
import {queuedMessageWaitingOnSchema, AGENT_TEAM_RESULT_OPERATION, agentTeamDefinitionSchema, threadScope, turnRequestEventDataSchema, turnScope, type ProviderCurrentAccountIdentity, type ThreadEvent} from "@bb/domain";
import {groupHostDaemonEvents} from "@bb/host-daemon-contract";
import {bootstrapAgentTeamControllerGraphChatLaunch} from "../../src/services/teams/agent-team-graph-launch.js";


import {agentTeamGraphMaterializationRecoverySweep} from "../../src/services/teams/agent-team-graph-materialize.js";
import {agentTeamResultRecoverySweep} from "../../src/services/teams/agent-team-results.js";



import {EMPTY_WORKSPACE_AGENT_CONTEXT, registerHostRpcResponder} from "./host-rpc.js";
import {internalAuthHeaders} from "./commands.js";
import {modelList, requireRegistration} from "./provider-model-catalogs.js";
import {seedThread} from "./seed.js";
import {seedProviderTransitionInput} from "./provider-transitions.js";
import {textInput} from "./prompt-input.js";
import type {TestAppHarness} from "./test-app.js";

const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "e".repeat(64) },
  account: { id: "controller-fixture", userId: "controller-owner" },
};
const toolEnvelopeSchema = z.object({
  success: z.boolean(),
  contentItems: z.array(
    z.object({ type: z.string(), text: z.string().optional() }),
  ),
});
const dispatchResultSchema = z.object({
  decisionId: z.string(),
  taskId: z.string(),
  replayed: z.boolean(),
  disposition: z.literal("yield-requested"),
});
export function cleanupConnectedFixture() {
  setPluginHookProvider(undefined);
  vi.restoreAllMocks();
}

type FanoutOptions = { regionDefinition?: (bindingId: string, projectId: string) => import("@bb/domain").AgentTeamDefinition; reworks?: number; controlTurns?: number; teamLimit?: number; teamId?: string };

export function fixture(
  harness: TestAppHarness,
  maxConcurrentExecutions = 2,
  shared?: Pick<ReturnType<typeof seedProviderTransitionInput>, "host" | "session" | "environment" | "thread">,
  options: FanoutOptions = {},
) {
  const data = shared === undefined ? seedProviderTransitionInput(harness) : { ...shared, thread: seedThread(harness.deps, {
    projectId: shared.thread.projectId, environmentId: shared.environment.id, providerId: "codex", status: "idle",
  }) };
  const warnings = vi.spyOn(harness.deps.logger, "warn");
  const errors = vi.spyOn(harness.deps.logger, "error");
  requireRegistration(
    harness,
    "codex",
  ).info.maintenance.experimental_currentAccount = true;
  const binding = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: data.host.id,
      providerId: "codex",
      identity,
    }),
  ).binding;
  const stageBinding = binding;
  const role = (
    id: string,
    kind: "orchestrator" | "worker",
    children: string[],
  ) => ({
    id,
    name: id,
    kind,
    providerId: "codex",
    model: "gpt-5",
    reasoningLevel: "medium",
    permissionMode: "accept-edits",
    accountBindingId: id === "chief" ? binding.id : stageBinding.id,
    instructions: {
      systemPrompt: "PROMPT_" + id,
      rules: "RULE_" + id,
      revision: 0,
    },
    delegation: {
      enabled: children.length > 0,
      allowedRoleIds: children,
      maxChildren: children.length,
      maxConcurrentChildren: children.length,
    },
  });
  const definition = options.regionDefinition?.(binding.id, data.thread.projectId) ?? agentTeamDefinitionSchema.parse({
    id: options.teamId ?? "controller-fanout-connected", projectId: data.thread.projectId,
    name: "Connected fanout", revision: 1, entryRoleId: "chief",
    instructions: { rules: "TEAM_RULE", revision: 0 },
    limits: { maxConcurrentExecutions: options.teamLimit ?? Math.max(2, maxConcurrentExecutions), maxTasks: 12, maxDepth: 3 },
    roles: [role("chief", "orchestrator", []), role("developer", "worker", ["tester"]),
      role("tester", "worker", []), role("auditor", "worker", []), role("builder", "worker", [])],
    edges: [], execution: { mode: "graph-v1", graph: {
      version: 2, entryNodeId: "C",
      nodes: [{ id: "C", roleId: "chief", kind: "controller" },
        { id: "D", roleId: "developer", kind: "stage" },
        { id: "A", roleId: "auditor", kind: "stage" },
        { id: "B", roleId: "builder", kind: "stage" }],
      edges: [{ id: "dispatch-D", producer: "controller-dispatch",
        from: { kind: "controller", nodeId: "C" }, to: { kind: "stage", nodeId: "D" } },
        ...["A", "B"].map((nodeId) => ({ id: "fork-" + nodeId, producer: "stage-outcome",
          trigger: "success", from: { kind: "stage", nodeId: "D" }, to: { kind: "stage", nodeId } })),
        { id: "D-failure", producer: "stage-outcome", trigger: "failure",
          from: { kind: "stage", nodeId: "D" }, to: { kind: "controller", nodeId: "C" } },
        ...(options.reworks === undefined ? [] : ["A", "B"].map((nodeId) => ({
          id: nodeId + "-rework", producer: "stage-outcome", trigger: "rework",
          from: { kind: "stage", nodeId }, to: { kind: "stage", nodeId },
        }))),
        ...["A", "B"].flatMap((nodeId) => ["success", "failure"].map((trigger) => ({
          id: nodeId + "-" + trigger, producer: "stage-outcome", trigger,
          from: { kind: "stage", nodeId }, to: { kind: "controller", nodeId: "C" } })))],
      fanout: "all-matching-edges", joins: [],
      limits: { maxConcurrentStages: maxConcurrentExecutions, maxTransitions: 32,
        maxVisitsPerNode: 8, maxTraversalsPerEdge: 8, maxReworksPerBranch: options.reworks ?? 0,
        maxControlTurns: options.controlTurns ?? 16, deadlineMs: 60000 },
      controllerPolicy: { dispatch: "explicit-command", arrival: "reuse-current-review",
        delegationAuthority: "accepted-request-ceiling", finalization: "same-review-or-explicit-final-input" }
    } }
  });
  if (shared === undefined) {
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  }
  const sourceInput = textInput(
    "The original user objective before accepted preparation",
  );
  const input = textInput(
    "CANONICAL-SPEC:" + "x".repeat(9000),
  );
  let launchId: string | null = null;
  let teamQueueId: string | null = null;
  const accepted = (() => {
          const captured = harness.db.transaction((tx) =>
            captureAgentTeamControllerGraphChatIntentInTransaction(tx, {
              projectId: data.thread.projectId,
              originThreadId: data.thread.id,
              identity: {
                operation: "send",
                clientMutationId: "g1-source-mutation",
              },
              clientMessageId: "g1-source",
              source: {
                input: sourceInput,
                deliveryMode: "queue",
                sendAt: null,
                dependsOnQueuedMessageIds: [],
                clientLanguage: "ru",
                permissionCeiling: "accept-edits",
                serviceTier: "default",
                requestedEnvironmentIntent: null,
              },
              route: {
                snapshot: definition,
                roleAccountBindings: resolveAgentTeamRoleAccountBindings(
                  harness.db,
                  { definition, hostId: data.host.id },
                ),
                originHostId: data.host.id,
                originEnvironmentIntent: {
                  type: "reuse",
                  environmentId: data.environment.id,
                },
              },
              compilerVersion: options.regionDefinition === undefined ? "controller-fanout-v1" : "controller-regions-v1",
              now: Date.now(),
            }),
          );
          if (captured.kind !== "created")
            throw new Error("Expected real internal graph chat capture");
          const claim = harness.db.transaction((tx) =>
            claimPendingAgentTeamChatPreparationInTransaction(tx, {
              intentId: captured.intent.id,
              expectedGeneration: 0,
              claimToken: "g1-prepare",
              now: Date.now(),
              leaseUntil: Date.now() + 60_000,
            }),
          );
          if (claim.kind !== "claimed")
            throw new Error("Expected real graph preparation claim");
          const prepared = harness.db.transaction((tx) =>
            completeAgentTeamChatPreparationInTransaction(tx, {
              intentId: captured.intent.id,
              generation: claim.claim.generation,
              claimToken: "g1-prepare",
              outcome: { kind: "prepared", executionInput: input },
              now: Date.now(),
            }),
          );
          if (prepared.kind !== "prepared")
            throw new Error("Expected real graph preparation completion");
          harness.db.transaction((tx) =>
            finishAgentTeamChatQueuePreparationInTransaction(
              tx,
              prepared.intent,
            ),
          );
          const claimed = claimQueuedThreadMessageGroup(
            harness.db,
            harness.hub,
            captured.queuedMessage.id,
            { kind: "explicit-send" },
          );
          if (claimed === null)
            throw new Error("Expected real graph team queue claim");
          const admitted = harness.db.transaction((tx) =>
            admitPreparedAgentTeamControllerGraphChatGroupInTransaction(tx, {
              originThreadId: data.thread.id,
              claimed,
              policy: "explicit-send",
              daemonSessionId: data.session.id,
              compilerVersion: options.regionDefinition === undefined ? "controller-fanout-v1" : "controller-regions-v1",
              now: Date.now(),
            }),
          );
          if (admitted.kind !== "admitted")
            throw new Error(
              "Expected real graph launch admission " +
                JSON.stringify(admitted),
            );
          launchId = admitted.launch.id;
          teamQueueId = captured.queuedMessage.id;
          return { request: admitted.request, task: admitted.task };
        })();
  const args = {
    taskId: accepted.task.id,
    taskGeneration: accepted.task.generation,
    requestGeneration: accepted.request.generation,
  };
  return {
    ...data,
    binding,
    stageBinding,
    definition,
    input,
    sourceInput,
    accepted,
    launchId,
    teamQueueId,
    args,
    warnings,
    errors,
  };
}
export type Fixture = ReturnType<typeof fixture>;
export function rpcFor(
  harness: TestAppHarness,
  data: Fixture,
  beforeStop?: (threadId: string) => void | Promise<void>,
  retainStop = false,
  unknownStop: boolean | "rpc-error" = false,
) {
  return registerHostRpcResponder(harness, {
    hostId: data.host.id,
    sessionId: data.session.id,
    onMachineEnvironment: () => {},
    handle: async ({ command }) => {
      if (command.type === "provider.list_models")
        return {
          ok: true,
          result: {
            accountIdentity: identity,
            models: modelList("gpt-5"),
            selectedOnlyModels: [],
          },
        };
      if (command.type === "host.read_workspace_agent_context")
        return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
      if (command.type === "thread.start")
        return {
          ok: true,
          result: {
            accountIdentity: identity,
            providerThreadId: "native-" + command.threadId,
          },
        };
      if (command.type === "turn.submit")
        return { ok: true, result: { trace: { spans: [] } } };
      if (command.type === "thread.stop") {
        await beforeStop?.(command.threadId);
        return unknownStop ? { ok: false, errorCode: unknownStop === "rpc-error" ? "rpc-error" : "unknown_environment", errorMessage: "Synthetic missing environment" } :
          { ok: true, result: { providerCheckpointId: null, ...(retainStop ? { activeTurnRetained: true } : {}) } };
      }
      throw new Error("Unexpected fake controller RPC " + command.type);
    },
  });
}
export function requests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}
export async function post(
  harness: TestAppHarness,
  data: Fixture,
  threadId: string,
  events: ThreadEvent[],
) {
  const response = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness, { hostId: data.host.id }),
    body: JSON.stringify({
      sessionId: data.session.id,
      eventGroups: groupHostDaemonEvents(
        events.map((event) => ({
          threadId,
          source: { providerId: "codex", providerSessionId: null },
          event,
        })),
      ),
    }),
  });
  expect(response.status, (await response.clone().text()) + JSON.stringify(data.errors.mock.calls,
    (_key, value) => value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value)).toBe(200);
}
export async function admit(
  harness: TestAppHarness,
  data: Fixture,
  rpc: ReturnType<typeof rpcFor>,
  threadId: string,
  turnId: string,
) {
  try {
    await expect
      .poll(
        () =>
          rpc.requests.filter(
            ({ command }) =>
              command.type === "thread.start" && command.threadId === threadId,
          ).length,
      )
      .toBe(1);
  } catch (error) {
    throw new Error(
      JSON.stringify(
        {
          thread: getThread(harness.db, threadId),
          warnings: data.warnings.mock.calls,
          queue: harness.db.select().from(queuedThreadMessages).all(),
          executions: harness.db.select().from(agentTeamTaskExecutions).all(),
          graph: harness.db.select().from(agentTeamGraphDecisions).all(),
          events: listEvents(harness.db, { threadId }),
          rpc: rpc.requests,
        },
        (_key, value) =>
          value instanceof Error
            ? { name: value.name, message: value.message, stack: value.stack }
            : value,
      ),
      { cause: error },
    );
  }
  const request = requests(harness, threadId).at(-1);
  if (request === undefined)
    throw new Error("Expected actual admitted request");
  const providerThreadId = "native-" + threadId;
  await post(harness, data, threadId, [
    {
      type: "thread/identity",
      threadId,
      providerThreadId,
      scope: threadScope(),
    },
    {
      type: "turn/started",
      threadId,
      providerThreadId,
      scope: turnScope(turnId),
    },
    {
      type: "turn/input/accepted",
      threadId,
      providerThreadId,
      scope: turnScope(turnId),
      clientRequestId: request.requestId,
    },
  ]);
}
export async function finish(
  harness: TestAppHarness,
  data: Fixture,
  threadId: string,
  turnId: string,
  text = "Chief planning output; this is not a final root report",
  status: "completed" | "failed" = "completed",
) {
  const providerThreadId = "native-" + threadId;
  await post(harness, data, threadId, [
    {
      type: "item/completed",
      threadId,
      providerThreadId,
      scope: turnScope(turnId),
      item: {
        type: "agentMessage",
        id: turnId + "-output",
        text,
      },
    },
    {
      type: "turn/completed",
      threadId,
      providerThreadId,
      scope: turnScope(turnId),
      status,
      ...(status === "failed" ? { error: { message: text } } : {}),
    },
  ]);
}
export async function tool(
  harness: TestAppHarness,
  data: Fixture,
  threadId: string,
  name: string,
  input: unknown,
  callId: string,
  turnId = "chief-plan",
) {
  const response = await harness.app.request("/internal/session/tool-call", {
    method: "POST",
    headers: internalAuthHeaders(harness, { hostId: data.host.id }),
    body: JSON.stringify({
      sessionId: data.session.id,
      threadId,
      providerThreadId: "native-" + threadId,
      turnId,
      callId,
      tool: name,
      arguments: input,
      source: { providerId: "codex", providerSessionId: null },
    }),
  });
  expect(
    response.status,
    (await response.clone().text()) +
      JSON.stringify(data.errors.mock.calls, (_key, value) =>
        value instanceof Error
          ? { name: value.name, message: value.message, stack: value.stack }
          : value,
      ),
  ).toBe(200);
  return toolEnvelopeSchema.parse(await response.json());
}
export function parsedDispatch(envelope: z.infer<typeof toolEnvelopeSchema>) {
  expect(envelope.success).toBe(true);
  const text = envelope.contentItems[0]?.text;
  if (text === undefined) throw new Error("Expected graph dispatch result");
  return dispatchResultSchema.parse(JSON.parse(text));
}
export function noRootResult(harness: TestAppHarness, data: Fixture) {
  expect(
    harness.db
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.taskId, data.accepted.task.id))
      .all(),
  ).toEqual([]);
  expect(
    listEvents(harness.db, { threadId: data.thread.id }).filter(
      (event) =>
        event.type === "system/operation" &&
        JSON.parse(event.data).operation === AGENT_TEAM_RESULT_OPERATION,
    ),
  ).toEqual([]);
}

export function connectedToolResult<T extends z.ZodType>(
  envelope: z.infer<typeof toolEnvelopeSchema>,
  schema: T,
): z.infer<T> {
  expect(envelope.success, JSON.stringify(envelope)).toBe(true);
  return schema.parse(JSON.parse(envelope.contentItems[0]?.text ?? "null"));
}

export function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

export async function installCapacity(harness: TestAppHarness, data: Fixture, global: number, host: number) {
  const snapshots: Array<{ candidate: string; running: string[] }> = [];
  let candidate = "";
  let nextBarrier: { entered: ReturnType<typeof deferred>; released: ReturnType<typeof deferred> } | null = null;
  const fake = createFakePluginHost({
    pluginId: "concurrency-limit",
    settings: { defaultHostLimit: host },
    sdk: {
      subscribe: () => () => {},
      hosts: { list: async () => {
        const response = await harness.app.request("/api/v1/hosts");
        expect(response.status).toBe(200);
        return z.array(hostSchema).parse(await response.json());
      } },
      threads: { listRunning: async () => {
        const response = await harness.app.request("/api/v1/threads/running");
        expect(response.status).toBe(200);
        const running = threadRunningResponseSchema.parse(await response.json());
        snapshots.push({ candidate, running: running.map((row) => row.id) });
        const barrier = nextBarrier;
        if (barrier !== null) {
          nextBarrier = null;
          barrier.entered.release();
          await barrier.released.promise;
        }
        return running;
      } },
    },
    experimental_callHostRpc: () => ({ availableParallelism: 2 }),
  });
  await fake.bb.storage.kv.set("configuration", {
    globalLimit: global, hostOverrides: [{ hostId: data.host.id, limit: host }],
  });
  const module = z.object({
    default: z.custom<(bb: BbPluginApi) => Promise<void>>((value) => typeof value === "function"),
  }).parse(await import(new URL("../../../../plugins/concurrency-limit/server.ts", import.meta.url).href));
  await module.default(fake.bb);
  const registered = fake.harness.registrations.hooks["message.dispatch"];
  if (registered === null) throw new Error("Production limiter did not register");
  const hooks: { [K in PluginHookName]: PluginHookRegistration<K>[] } = {
    "message.dispatch": [{ pluginId: "concurrency-limit", handler: async (context) => {
      candidate = context.thread.id;
      return registered(context);
    } }],
  };
  setPluginHookProvider({ listHooks: (name) => hooks[name],
    invokeHook: (_registration, _label, run) => invokePluginInline(run), decisionTimeoutMs: 10000 });
  return {
    snapshots,
    async configure(globalLimit: number, hostLimit: number) {
      await fake.harness.behavior.callRpc("setConfiguration", {
        globalLimit, hostOverrides: [{ hostId: data.host.id, limit: hostLimit }],
      });
    },
    pauseNextRead() {
      const entered = deferred(), released = deferred();
      nextBarrier = { entered, released };
      return { entered: entered.promise, release: released.release };
    },
  };
}

export async function recover(harness: TestAppHarness) {
  await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
  await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
  await runQueuedMessageDispatch(harness.deps, { kind: "time-reached", now: Date.now() });
  await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
}

export async function wakeNextPersistedQueueDue(harness: TestAppHarness) {
  const row = harness.db.select({ threadId: queuedThreadMessages.threadId, recheckAt: queuedThreadMessages.recheckAt })
    .from(queuedThreadMessages).where(gt(queuedThreadMessages.recheckAt, Date.now()))
    .orderBy(asc(queuedThreadMessages.recheckAt)).get();
  const recheckAt = row?.recheckAt;
  if (row === undefined || recheckAt === undefined || recheckAt === null) return;
  await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, recheckAt - Date.now())));
  await runQueuedMessageDispatch(harness.deps, { kind: "thread-ready", threadId: row.threadId });
}

export async function until(harness: TestAppHarness, predicate: () => boolean) {
  for (let attempt = 0; attempt < 128; attempt++) {
    if (predicate()) return;
    await recover(harness);
    if (!predicate()) await wakeNextPersistedQueueDue(harness);
    if (!predicate()) {
      const pluginRows = harness.db.select().from(queuedThreadMessages).all().flatMap((row) => {
        const waitingOn = row.waitingOn === null ? null : queuedMessageWaitingOnSchema.parse(JSON.parse(row.waitingOn));
        return waitingOn?.kind === "plugin" ? [{ threadId: row.threadId, pluginId: waitingOn.pluginId }] : [];
      });
      for (const row of pluginRows) await waitPluginPacing(row.threadId, row.pluginId);
      if (pluginRows.length > 0) await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  expect(predicate(), "Bounded persisted recovery did not reach expected state").toBe(true);
}

export function assertExactAdmission(harness: TestAppHarness, decisionId: string) {
  const decision = harness.db.select().from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.id, decisionId)).get();
  if (!decision?.targetInputId) throw new Error("Expected exact decision input");
  const input = harness.db.select().from(agentTeamManagedInputs)
    .where(eq(agentTeamManagedInputs.id, decision.targetInputId)).get();
  if (!input) throw new Error("Expected exact managed input");
  const execution = harness.db.select().from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, input.executionId)).get();
  const run = harness.db.select().from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId)).get();
  if (!run?.requestId || !run.turnId) throw new Error("Expected native-bound queue run");
  expect(decision).toMatchObject({ capacityState: "held", targetThreadId: run.threadId,
    targetTaskId: execution?.taskId, targetQueuedMessageId: input.queuedMessageId });
  expect(run).toMatchObject({ state: "running", providerId: "codex", providerSessionId: null,
    originalRequestId: run.requestId, threadId: execution?.threadId });
  expect(decision.admissionLease?.binding).toMatchObject({ inputId: input.id, executionId: input.executionId,
    queuedMessageId: input.queuedMessageId });
  expect(decision.admissionLease?.admission).toMatchObject({ inputId: input.id, executionId: input.executionId,
    queuedMessageId: input.queuedMessageId, requestId: run.requestId, originalRequestId: run.originalRequestId });
  expect(requests(harness, decision.targetThreadId).filter((request) => request.requestId === run.requestId)).toHaveLength(1);
  expect(harness.db.select().from(threadRunDispatches)
    .where(eq(threadRunDispatches.requestId, run.requestId)).get()).toMatchObject({ state: "accepted" });
}

export async function holdThreadDrain(harness: TestAppHarness, threadId: string) {
  const entered = deferred(), released = deferred();
  const settled = harness.deps.lifecycleDedupers.queuedMessageDispatch.run(threadId, async () => {
    entered.release();
    await released.promise;
  });
  await entered.promise;
  return { release: released.release, settled };
}

export async function waitPluginPacing(threadId: string, pluginId: string) {
  while (isPluginDispatchRequeuedRecently(threadId, pluginId)) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

export async function targetAutomaticQueue(harness: TestAppHarness, threadId: string) {
  const row = harness.db.select().from(queuedThreadMessages)
    .where(eq(queuedThreadMessages.threadId, threadId)).get();
  if (!row) return;
  const waitingOn = row.waitingOn === null ? null : queuedMessageWaitingOnSchema.parse(JSON.parse(row.waitingOn));
  if (waitingOn?.kind === "plugin") {
    await waitPluginPacing(threadId, waitingOn.pluginId);
    await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
    return;
  }
  const recheckAt = row.recheckAt;
  if (recheckAt !== null && recheckAt > Date.now()) {
    await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, recheckAt - Date.now())));
  }
  await runQueuedMessageDispatch(harness.deps, { kind: "thread-ready", threadId });
}

export async function untilTarget(harness: TestAppHarness, threadId: string, predicate: () => boolean) {
  for (let attempt = 0; attempt < 128; attempt++) {
    if (predicate()) return;
    await targetAutomaticQueue(harness, threadId);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  expect(predicate(), "Targeted automatic queue did not reach expected state").toBe(true);
}

export const reportPage = z.object({
  results: z.array(z.object({ id: z.string(), output: z.string(), verdict: z.string() })),
  stageSourceContext: z.object({
    canonicalSpecification: z.object({ prompt: z.string() }),
    ancestry: z.array(z.object({ resultId: z.string() })),
  }).optional(),
});
export const activation = "EXACT-D-SPEC:" + "s".repeat(9000);
export const rawDOutput = "EXACT-D-RAW:" + "r".repeat(17000);

export async function startSpecialist(harness: TestAppHarness, global: number, host: number, cap: number,
  existing?: { data: Fixture; rpc: ReturnType<typeof rpcFor>; gate: Awaited<ReturnType<typeof installCapacity>> },
  options: FanoutOptions = {},
) {
  const data = existing?.data ?? fixture(harness, cap, undefined, options);
  const rpc = existing?.rpc ?? rpcFor(harness, data);
  const gate = existing?.gate ?? await installCapacity(harness, data, global, host);
  const chief = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, {
    launchId: data.launchId!, compilerVersion: "controller-fanout-v1",
  });
  await until(harness, () => requests(harness, chief.threadId).length === 1);
  await admit(harness, data, rpc, chief.threadId, "chief-plan");
  const dispatched = parsedDispatch(await tool(harness, data, chief.threadId, "graph_dispatch",
    { edgeId: "dispatch-D", prompt: activation }, "C-to-D"));
  await finish(harness, data, chief.threadId, "chief-plan");
  await until(harness, () => harness.db.select().from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.id, dispatched.decisionId)).get()?.state === "bound");
  const d = harness.db.select().from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.id, dispatched.decisionId)).get();
  if (!d) throw new Error("Expected D decision");
  await until(harness, () => requests(harness, d.targetThreadId).length === 1);
  await admit(harness, data, rpc, d.targetThreadId, "D-delegate");
  const child = connectedToolResult(await tool(harness, data, d.targetThreadId, "managed_delegate",
    { roleId: "tester", prompt: "Actual managed S evidence" }, "D-to-S", "D-delegate"),
    z.object({ taskId: z.string(), executionId: z.string(), threadId: z.string() }));
  connectedToolResult(await tool(harness, data, d.targetThreadId, "managed_yield",
    { awaitedTaskIds: [child.taskId] }, "D-yield", "D-delegate"), z.object({}).passthrough());
  await finish(harness, data, d.targetThreadId, "D-delegate");
  await until(harness, () => requests(harness, child.threadId).length === 1);
  await admit(harness, data, rpc, child.threadId, "S-work");
  return { data, rpc, gate, chief, d, child };
}

export async function begin(harness: TestAppHarness, global: number, host: number, cap: number, options: FanoutOptions = {}) {
  const { data, rpc, gate, chief, d, child } = await startSpecialist(harness, global, host, cap, undefined, options);
  await finish(harness, data, child.threadId, "S-work", "Actual S raw");
  await until(harness, () => requests(harness, d.targetThreadId).length === 2);
  await admit(harness, data, rpc, d.targetThreadId, "D-resume");
  const s = connectedToolResult(await tool(harness, data, d.targetThreadId,
    "managed_results", {}, "D-S-results", "D-resume"), reportPage).results[0];
  if (!s) throw new Error("Expected actual S result");
  expect(s.output).toBe("Actual S raw");
  connectedToolResult(await tool(harness, data, d.targetThreadId, "managed_verify", {
    resultId: s.id, verdict: "accepted", evidence: { summary: "D reviewed S", references: ["S-work"] },
  }, "D-S-verify", "D-resume"), z.object({ verdict: z.literal("accepted") }));
  expect(rpc.requests.filter(({ command }) => command.type === "thread.start" && command.threadId === d.targetThreadId)).toHaveLength(1);
  expect(rpc.requests.some(({ command }) => command.type === "turn.submit" && command.threadId === d.targetThreadId)).toBe(true);
  await finish(harness, data, d.targetThreadId, "D-resume", rawDOutput);
  await until(harness, () => requests(harness, chief.threadId).length === 2);
  await admit(harness, data, rpc, chief.threadId, "C-produce");
  const raw = connectedToolResult(await tool(harness, data, chief.threadId,
    "managed_results", {}, "C-D-results", "C-produce"), reportPage).results[0];
  if (!raw) throw new Error("Expected actual D result");
  expect(raw.output).toBe(rawDOutput);
  const missingOutcome = await tool(harness, data, chief.threadId, "managed_verify", {
    resultId: raw.id, verdict: "accepted", evidence: { summary: "Missing outcome", references: ["D-resume"] },
  }, "C-missing-outcome", "C-produce");
  expect(missingOutcome.success).toBe(false);
  const verified = connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", {
    resultId: raw.id, verdict: "accepted", outcome: "success",
    evidence: { summary: "Business success independently checked", references: ["D-resume"] },
  }, "C-fork", "C-produce"), z.object({
    verdict: z.literal("accepted"), businessOutcome: z.literal("success"),
    fanoutDisposition: z.object({ kind: z.literal("fork-reserved"), members: z.array(z.object({ targetDecisionId: z.string() })) }),
  }));
  const members = verified.fanoutDisposition.members.map(({ targetDecisionId }) => {
    const row = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, targetDecisionId)).get();
    if (!row) throw new Error("Expected persisted fork member");
    return row;
  });
  expect(members).toHaveLength(2);
  expect(members.every((row) => row.capacityState === "dormant")).toBe(true);
  for (const member of members) expect(requests(harness, member.targetThreadId)).toHaveLength(0);
  noRootResult(harness, data);
  return { data, rpc, gate, chief, d, raw, members };
}
