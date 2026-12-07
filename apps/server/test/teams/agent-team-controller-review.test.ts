import { z } from "zod";
import type { PluginHookName } from "@get-bb/plugin-sdk";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceptAgentTeamRequestInTransaction,
  captureAgentTeamControllerGraphChatIntentInTransaction,
  admitPreparedAgentTeamControllerGraphChatGroupInTransaction,
  claimPendingAgentTeamChatPreparationInTransaction,
  claimQueuedThreadMessageGroup,
  completeAgentTeamChatPreparationInTransaction,
  finishAgentTeamChatQueuePreparationInTransaction,
  resolveAgentTeamRoleAccountBindings,
  getAgentTeamChatLaunch,
  createQueuedThreadMessage,
  agentTeamGraphDecisions,
  queuedTaskRuns,
  threadRunStates,
  getAgentTeamGraphScopeByRequest,
  getAgentTeamExecutionStop,
  agentTeamManagedInputs,
  agentTeamOriginDeliveries,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  agentTeamTasks,
  captureProviderAccountBindingInTransaction,
  getThread,
  queuedThreadMessages,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  AGENT_TEAM_RESULT_OPERATION,
  agentTeamDefinitionSchema,
  threadScope,
  turnRequestEventDataSchema,
  turnScope,
  type ProviderCurrentAccountIdentity,
  type ThreadEvent,
} from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import {
  bootstrapAgentTeamControllerGraph,
  bootstrapAgentTeamControllerGraphChatLaunch,
} from "../../src/services/teams/agent-team-graph-launch.js";
import { reconcileAgentTeamChatLaunch } from "../../src/services/teams/agent-team-chat-lifecycle.js";
import { agentTeamGraphMaterializationRecoverySweep } from "../../src/services/teams/agent-team-graph-materialize.js";
import { agentTeamResultRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { agentTeamStopRecoverySweep } from "../../src/services/teams/agent-team-stop.js";
import { HostOnlineRpcTimeoutError } from "../../src/ws/hub.js";
import { listRunningThreadsWithIntendedHosts } from "../../src/services/threads/dispatch-attempt.js";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  registerHostRpcResponder,
} from "../helpers/host-rpc.js";
import { internalAuthHeaders } from "../helpers/commands.js";
import {
  modelList,
  requireRegistration,
} from "../helpers/provider-model-catalogs.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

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
afterEach(() => {
  setPluginHookProvider(undefined);
  vi.restoreAllMocks();
});

function fixture(
  harness: TestAppHarness,
  stageIdentity: ProviderCurrentAccountIdentity = identity,
  maxConcurrentExecutions = 1,
  failureRoute = false,
  reworkBudget: number | null = null,
) {
  const data = seedProviderTransitionInput(harness);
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
  const stageBinding =
    stageIdentity === identity
      ? binding
      : harness.db.transaction((tx) =>
          captureProviderAccountBindingInTransaction(tx, {
            hostId: data.host.id,
            providerId: "codex",
            identity: stageIdentity,
          }),
        ).binding;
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
  const definition = agentTeamDefinitionSchema.parse({
    id: "controller-review-route-fixture",
    projectId: data.thread.projectId,
    name: "One chief",
    revision: 1,
    entryRoleId: "chief",
    instructions: { rules: "TEAM_RULE", revision: 0 },
    limits: { maxConcurrentExecutions, maxTasks: 8, maxDepth: 3 },
    roles: [
      role("chief", "orchestrator", []),
      role("developer", "worker", ["tester"]),
      role("tester", "worker", []),
      ...(failureRoute ? [role("fixer", "worker", [])] : []),
    ],
    edges: [],
    execution: {
      mode: "graph-v1",
      graph: {
        version: 2,
        entryNodeId: "C",
        nodes: [
          { id: "C", roleId: "chief", kind: "controller" },
          { id: "D", roleId: "developer", kind: "stage" },
          ...(failureRoute
            ? [{ id: "F", roleId: "fixer", kind: "stage" }]
            : []),
        ],
        edges: [
          {
            id: "dispatch-D",
            producer: "controller-dispatch",
            from: { kind: "controller", nodeId: "C" },
            to: { kind: "stage", nodeId: "D" },
          },
          {
            id: "D-success",
            producer: "stage-outcome",
            trigger: "success",
            from: { kind: "stage", nodeId: "D" },
            to: { kind: "controller", nodeId: "C" },
          },
          {
            id: "D-failure",
            producer: "stage-outcome",
            trigger: "failure",
            from: { kind: "stage", nodeId: "D" },
            to: failureRoute
              ? { kind: "stage", nodeId: "F" }
              : { kind: "controller", nodeId: "C" },
          },
          ...(failureRoute
            ? [
                {
                  id: "F-success",
                  producer: "stage-outcome",
                  trigger: "success",
                  from: { kind: "stage", nodeId: "F" },
                  to: { kind: "controller", nodeId: "C" },
                },
                {
                  id: "F-failure",
                  producer: "stage-outcome",
                  trigger: "failure",
                  from: { kind: "stage", nodeId: "F" },
                  to: { kind: "controller", nodeId: "C" },
                },
              ]
            : []),
          ...(reworkBudget !== null
            ? [
                {
                  id: "D-rework",
                  producer: "stage-outcome",
                  trigger: "rework",
                  from: { kind: "stage", nodeId: "D" },
                  to: { kind: "stage", nodeId: "D" },
                },
                ...(failureRoute
                  ? [
                      {
                        id: "F-rework",
                        producer: "stage-outcome",
                        trigger: "rework",
                        from: { kind: "stage", nodeId: "F" },
                        to: { kind: "stage", nodeId: "F" },
                      },
                    ]
                  : []),
              ]
            : []),
        ],
        fanout: "all-matching-edges",
        joins: [],
        limits: {
          maxConcurrentStages: 1,
          maxTransitions: reworkBudget !== null ? 5 : failureRoute ? 3 : 2,
          maxVisitsPerNode: reworkBudget !== null ? 2 : 1,
          maxTraversalsPerEdge: 1,
          maxReworksPerBranch: reworkBudget ?? 0,
          maxControlTurns: reworkBudget !== null ? 6 : failureRoute ? 4 : 3,
          deadlineMs: 60_000,
        },
        controllerPolicy: {
          dispatch: "explicit-command",
          arrival: "reuse-current-review",
          delegationAuthority: "accepted-request-ceiling",
          finalization: "same-review-or-explicit-final-input",
        },
      },
    },
  });
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  const sourceInput = textInput(
    "The original user objective before accepted preparation",
  );
  const input = textInput(
    "The accepted frozen execution input appears once in the chief conversation",
  );
  let launchId: string | null = null;
  let teamQueueId: string | null = null;
  const accepted =
    reworkBudget === null
      ? harness.db.transaction((tx) =>
          acceptAgentTeamRequestInTransaction(tx, {
            projectId: data.thread.projectId,
            originThreadId: data.thread.id,
            originRequestId: "controller-source",
            idempotencyKey: "controller-source-key",
            input: sourceInput,
            executionInput: input,
            permissionCeiling: "accept-edits",
          }),
        )
      : (() => {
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
              compilerVersion: "controller-sequential-rework-v1",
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
              compilerVersion: "controller-sequential-rework-v1",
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
type Fixture = ReturnType<typeof fixture>;
function rpcFor(
  harness: TestAppHarness,
  data: Fixture,
  beforeStop?: (threadId: string) => void,
) {
  return registerHostRpcResponder(harness, {
    hostId: data.host.id,
    sessionId: data.session.id,
    onMachineEnvironment: () => {},
    handle: ({ command }) => {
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
        beforeStop?.(command.threadId);
        return { ok: true, result: { providerCheckpointId: null } };
      }
      throw new Error("Unexpected fake controller RPC " + command.type);
    },
  });
}
function requests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}
async function post(
  harness: TestAppHarness,
  data: Fixture,
  threadId: string,
  events: ThreadEvent[],
) {
  const response = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness),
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
  expect(response.status, await response.clone().text()).toBe(200);
}
async function admit(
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
async function finish(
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
async function tool(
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
    headers: internalAuthHeaders(harness),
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
function parsedDispatch(envelope: z.infer<typeof toolEnvelopeSchema>) {
  expect(envelope.success).toBe(true);
  const text = envelope.contentItems[0]?.text;
  if (text === undefined) throw new Error("Expected graph dispatch result");
  return dispatchResultSchema.parse(JSON.parse(text));
}
function noRootResult(harness: TestAppHarness, data: Fixture) {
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

async function dispatch(
  harness: TestAppHarness,
  data: Fixture,
  threadId: string,
) {
  return parsedDispatch(
    await tool(
      harness,
      data,
      threadId,
      "graph_dispatch",
      {
        edgeId: "dispatch-D",
        prompt: "Accepted D work before controller Stop",
      },
      "dispatch-before-stop",
    ),
  );
}
function enforceConnectedCapacityOne(harness: TestAppHarness) {
  const seen: { candidate: string; running: string[] }[] = [];
  const hooks: { [K in PluginHookName]: PluginHookRegistration<K>[] } = {
    "message.dispatch": [
      {
        pluginId: "connected-controller-capacity-one",
        handler: (context) => {
          const running = listRunningThreadsWithIntendedHosts(harness.deps).map(
            (row) => row.id,
          );
          seen.push({ candidate: context.thread.id, running });
          return running.some((id) => id !== context.thread.id)
            ? { action: "wait", reason: "Capacity1" }
            : { action: "proceed" };
        },
      },
    ],
  };
  setPluginHookProvider({
    listHooks: (name) => hooks[name],
    invokeHook: (_registration, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: 10_000,
  });
  return seen;
}
function connectedToolResult<T extends z.ZodType>(
  envelope: z.infer<typeof toolEnvelopeSchema>,
  schema: T,
): z.infer<T> {
  expect(envelope.success, JSON.stringify(envelope)).toBe(true);
  return schema.parse(JSON.parse(envelope.contentItems[0]?.text ?? "null"));
}
async function wakeConnected(harness: TestAppHarness, threadId: string) {
  await runQueuedMessageDispatch(harness.deps, {
    kind: "thread-ready",
    threadId,
  });
  await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
  await runQueuedMessageDispatch(harness.deps, {
    kind: "time-reached",
    now: Date.now() + 60_000,
  });
}

async function stopActiveChiefPhase(
  harness: TestAppHarness,
  data: Fixture,
  rpc: ReturnType<typeof rpcFor>,
  chief: { threadId: string; executionId: string },
  turnId: string,
) {
  const before = getAgentTeamGraphScopeByRequest(harness.db, {
    requestId: data.accepted.request.id,
    requestGeneration: data.accepted.request.generation,
  });
  if (!before?.currentControlInputId)
    throw new Error("Expected exact current chief control input");
  const input = harness.db
    .select()
    .from(agentTeamManagedInputs)
    .where(eq(agentTeamManagedInputs.id, before.currentControlInputId))
    .get();
  if (!input) throw new Error("Expected admitted current chief input");
  expect(input.executionId).toBe(chief.executionId);
  const currentDecision = harness.db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.targetInputId, input.id))
    .get();
  if (!currentDecision)
    throw new Error("Expected current input compiler receipt");
  expect(currentDecision).toMatchObject({
    state: "bound",
    capacityState: "held",
    targetThreadId: chief.threadId,
  });
  const currentRun = harness.db
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
    .get();
  expect(currentRun).toMatchObject({ state: "running", turnId });
  if (!currentRun?.requestId)
    throw new Error("Expected current native admission identity");
  const rootRequestCount = requests(harness, chief.threadId).length;
  const missing = vi
    .spyOn(harness.hub, "requestHostOnlineRpc")
    .mockRejectedValue(new HostOnlineRpcTimeoutError());
  let response: Response;
  try {
    response = await harness.app.request(
      `/api/v1/threads/${chief.threadId}/stop`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    const stopAttempt = missing.mock.calls
      .map(([args]) => args.message.command)
      .find(
        (command) =>
          command.type === "thread.stop" && command.threadId === chief.threadId,
      );
    expect(stopAttempt).toMatchObject({
      type: "thread.stop",
      threadId: chief.threadId,
      aimedAt: { turnId, requestIds: [currentRun.requestId] },
      source: { providerId: "codex", providerSessionId: null },
    });
  } finally {
    missing.mockRestore();
  }
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({ progress: "in-progress" });
  expect(
    getAgentTeamExecutionStop(harness.db, chief.executionId),
  ).toMatchObject({ stopSettledAt: null, stopOutcome: null });
  expect(
    getAgentTeamGraphScopeByRequest(harness.db, {
      requestId: data.accepted.request.id,
      requestGeneration: data.accepted.request.generation,
    }),
  ).toMatchObject({
    phase: "cancel_pending",
    cancelEpoch: before.cancelEpoch + 1,
  });
  const cancelledTask = harness.db
    .select()
    .from(agentTeamTasks)
    .where(eq(agentTeamTasks.id, data.accepted.task.id))
    .get();
  expect(cancelledTask).toMatchObject({
    status: "cancelled",
    generation: input.taskGeneration + 1,
  });
  expect(
    harness.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, currentDecision.id))
      .get(),
  ).toMatchObject({ state: "cancel_pending", capacityState: "held" });
  expect(
    harness.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .filter(
        (entry) =>
          entry.targetThreadId === chief.threadId &&
          entry.id !== currentDecision.id,
      )
      .every((entry) => entry.capacityState === "released"),
  ).toBe(true);
  expect(
    listRunningThreadsWithIntendedHosts(harness.deps).some(
      (entry) => entry.id === chief.threadId,
    ),
  ).toBe(true);
  noRootResult(harness, data);
  await finish(
    harness,
    data,
    chief.threadId,
    turnId,
    "Late cancelled chief output before native Stop ACK",
  );
  await agentTeamResultRecoverySweep(harness.deps).run(
    harness.deps,
    Date.now(),
  );
  await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
    harness.deps,
    Date.now(),
  );
  expect(
    getAgentTeamExecutionStop(harness.db, chief.executionId),
  ).toMatchObject({ stopSettledAt: null, stopOutcome: null });
  expect(
    harness.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, currentDecision.id))
      .get(),
  ).toMatchObject({ state: "cancel_pending", capacityState: "held" });
  noRootResult(harness, data);
  await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
  await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
    harness.deps,
    Date.now(),
  );
  expect(
    rpc.requests.some(
      ({ command }) =>
        command.type === "thread.stop" && command.threadId === chief.threadId,
    ),
  ).toBe(true);
  expect(
    getAgentTeamExecutionStop(harness.db, chief.executionId),
  ).toMatchObject({
    stopOutcome: "runtime-ack",
    stopSettledAt: expect.any(Number),
  });
  expect(
    harness.db
      .select()
      .from(queuedTaskRuns)
      .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
      .get(),
  ).toMatchObject({
    state: "cancelled",
    requestId: currentRun.requestId,
    turnId,
  });
  expect(
    getAgentTeamGraphScopeByRequest(harness.db, {
      requestId: data.accepted.request.id,
      requestGeneration: data.accepted.request.generation,
    }),
  ).toMatchObject({ phase: "closed" });
  expect(
    harness.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, currentDecision.id))
      .get(),
  ).toMatchObject({ state: "cancelled", capacityState: "released" });
  await finish(
    harness,
    data,
    chief.threadId,
    turnId,
    "Late cancelled chief output after native Stop ACK",
  );
  await agentTeamResultRecoverySweep(harness.deps).run(
    harness.deps,
    Date.now(),
  );
  await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
  await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
    harness.deps,
    Date.now(),
  );
  await wakeConnected(harness, chief.threadId);
  expect(requests(harness, chief.threadId)).toHaveLength(rootRequestCount);
  expect(harness.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(
    3,
  );
  expect(
    harness.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .every((entry) => entry.capacityState === "released"),
  ).toBe(true);
  expect(listRunningThreadsWithIntendedHosts(harness.deps)).toEqual([]);
  noRootResult(harness, data);
  expect(
    harness.db
      .select()
      .from(agentTeamOriginDeliveries)
      .where(eq(agentTeamOriginDeliveries.requestId, data.accepted.request.id))
      .all(),
  ).toEqual([]);
  const replay = await harness.app.request(
    `/api/v1/threads/${chief.threadId}/stop`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    },
  );
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ progress: "complete" });
}

describe("same-chief connected review", () => {
  for (const mode of [
    "admission",
    "verify",
    "final",
    "failure-success",
    "failure-failed",
    "stop-review",
    "stop-final",
    "g1-rework-success",
    "g1-rework-failed",
    "g1-exhausted",
    "g1-reader-stop",
    "g1-reader-continuation",
  ] as const) {
    const isG1 =
      mode === "g1-rework-success" ||
      mode === "g1-rework-failed" ||
      mode === "g1-exhausted" ||
      mode === "g1-reader-stop" ||
      mode === "g1-reader-continuation";
    const verifyOutcome = mode !== "admission";
    const rawDText = isG1
      ? "Raw D evidence " + "R".repeat(20_000) + " RAW-TAIL-ACCESS"
      : "Raw D after verifying actual S";
    const activationPrompt =
      "Original D business activation " +
      "P".repeat(9_000) +
      " ACTIVATION-TAIL-ACCESS";
    const failureRoute =
      mode === "failure-success" ||
      mode === "failure-failed" ||
      mode === "g1-rework-failed";
    it(
      mode === "admission"
        ? "admits exact D review in the original chief execution after actual S"
        : mode === "verify"
          ? "atomically verifies exact D in the original chief review"
          : isG1
            ? `G1 ${mode} uses real graph chat queue and original chief`
            : mode === "stop-review" || mode === "stop-final"
              ? `public Stop fences active chief ${mode === "stop-review" ? "review" : "final"} until actual native ACK and suppresses late reports`
              : `completes ${mode} through an explicit final input in the same chief execution and one origin receipt`,
      async () => {
        await withTestHarness(async (harness) => {
          const data = fixture(
            harness,
            identity,
            1,
            failureRoute,
            isG1 ? (mode === "g1-exhausted" ? 0 : 1) : null,
          );
          let g1FinalReview = false;
          let g1ExtraExecution = false;
          const rpc = rpcFor(harness, data);
          const seen = enforceConnectedCapacityOne(harness);
          try {
            const chief = isG1
              ? bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, {
                  launchId: data.launchId!,
                  compilerVersion: "controller-sequential-rework-v1",
                })
              : bootstrapAgentTeamControllerGraph(harness.deps, data.args);
            if (isG1) {
              expect(
                getAgentTeamChatLaunch(harness.db, data.launchId!),
              ).toMatchObject({
                phase: "running",
                rootExecutionId: chief.executionId,
              });
              expect(
                harness.db
                  .select()
                  .from(queuedTaskRuns)
                  .where(eq(queuedTaskRuns.queuedMessageId, data.teamQueueId!))
                  .get(),
              ).toMatchObject({
                targetKind: "team",
                state: "running",
                teamResultId: null,
              });
            }
            await admit(harness, data, rpc, chief.threadId, "chief-plan");
            const dispatched = isG1
              ? parsedDispatch(
                  await tool(
                    harness,
                    data,
                    chief.threadId,
                    "graph_dispatch",
                    { edgeId: "dispatch-D", prompt: activationPrompt },
                    "g1-dispatch",
                  ),
                )
              : await dispatch(harness, data, chief.threadId);
            await finish(harness, data, chief.threadId, "chief-plan");
            await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
              harness.deps,
              Date.now(),
            );
            const decision = harness.db
              .select()
              .from(agentTeamGraphDecisions)
              .where(eq(agentTeamGraphDecisions.id, dispatched.decisionId))
              .get();
            if (!decision) throw new Error("Expected actual D decision");
            await admit(
              harness,
              data,
              rpc,
              decision.targetThreadId,
              "D-delegate",
            );
            const delegated = connectedToolResult(
              await tool(
                harness,
                data,
                decision.targetThreadId,
                "managed_delegate",
                { roleId: "tester", prompt: "Produce actual S evidence" },
                "D-to-S",
                "D-delegate",
              ),
              z.object({
                taskId: z.string(),
                executionId: z.string(),
                threadId: z.string(),
              }),
            );
            expect(delegated.threadId).not.toBe(decision.targetThreadId);
            connectedToolResult(
              await tool(
                harness,
                data,
                decision.targetThreadId,
                "managed_yield",
                { awaitedTaskIds: [delegated.taskId] },
                "D-yield-S",
                "D-delegate",
              ),
              z.object({}).passthrough(),
            );
            expect(
              rpc.requests.filter(
                ({ command }) =>
                  command.type === "thread.start" &&
                  command.threadId === delegated.threadId,
              ),
            ).toHaveLength(0);
            await finish(
              harness,
              data,
              decision.targetThreadId,
              "D-delegate",
              "D yields; this is not its final report",
            );
            await agentTeamResultRecoverySweep(harness.deps).run(
              harness.deps,
              Date.now(),
            );
            await wakeConnected(harness, delegated.threadId);
            await admit(harness, data, rpc, delegated.threadId, "S-work");
            expect(
              listRunningThreadsWithIntendedHosts(harness.deps).map(
                (row) => row.id,
              ),
            ).toEqual([delegated.threadId]);
            expect(
              harness.db.select().from(agentTeamTaskExecutions).all(),
            ).toHaveLength(3);
            noRootResult(harness, data);

            await finish(
              harness,
              data,
              delegated.threadId,
              "S-work",
              "Actual S raw evidence",
            );
            await agentTeamResultRecoverySweep(harness.deps).run(
              harness.deps,
              Date.now(),
            );
            await wakeConnected(harness, decision.targetThreadId);
            await expect
              .poll(() => requests(harness, decision.targetThreadId).length)
              .toBe(2);
            await admit(
              harness,
              data,
              rpc,
              decision.targetThreadId,
              "D-verify-S",
            );
            const listed = connectedToolResult(
              await tool(
                harness,
                data,
                decision.targetThreadId,
                "managed_results",
                {},
                "D-results",
                "D-verify-S",
              ),
              z.object({
                results: z.array(
                  z.object({
                    id: z.string(),
                    output: z.string(),
                    verdict: z.string(),
                  }),
                ),
              }),
            );
            expect(listed.results).toHaveLength(1);
            const rawS = listed.results[0];
            if (!rawS) throw new Error("Expected real S result");
            expect(rawS).toMatchObject({
              output: "Actual S raw evidence",
              verdict: "unverified",
            });
            connectedToolResult(
              await tool(
                harness,
                data,
                decision.targetThreadId,
                "managed_verify",
                {
                  resultId: rawS.id,
                  verdict: "accepted",
                  evidence: {
                    summary: "D reviewed actual S",
                    references: ["S-work"],
                  },
                },
                "D-verify",
                "D-verify-S",
              ),
              z.object({ verdict: z.literal("accepted") }),
            );
            expect(
              rpc.requests.filter(
                ({ command }) =>
                  command.type === "thread.start" &&
                  command.threadId === decision.targetThreadId,
              ),
            ).toHaveLength(1);
            expect(
              rpc.requests.some(
                ({ command }) =>
                  command.type === "turn.submit" &&
                  command.threadId === decision.targetThreadId,
              ),
            ).toBe(true);
            await finish(
              harness,
              data,
              decision.targetThreadId,
              "D-verify-S",
              rawDText,
              failureRoute ? "failed" : "completed",
            );
            await agentTeamResultRecoverySweep(harness.deps).run(
              harness.deps,
              Date.now(),
            );
            expect(
              harness.db
                .select()
                .from(agentTeamTaskResults)
                .where(eq(agentTeamTaskResults.taskId, dispatched.taskId))
                .get(),
            ).toMatchObject({
              output: rawDText,
              verdict: "unverified",
            });
            expect(
              harness.db.select().from(agentTeamTaskExecutions).all(),
            ).toHaveLength(3);

            await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
              harness.deps,
              Date.now(),
            );
            await wakeConnected(harness, chief.threadId);
            try {
              await expect
                .poll(() => requests(harness, chief.threadId).length)
                .toBe(2);
            } catch (error) {
              throw new Error(
                JSON.stringify(
                  {
                    mode,
                    scope: getAgentTeamGraphScopeByRequest(harness.db, {
                      requestId: data.accepted.request.id,
                      requestGeneration: data.accepted.request.generation,
                    }),
                    warnings: data.warnings.mock.calls,
                    decisions: harness.db
                      .select()
                      .from(agentTeamGraphDecisions)
                      .all(),
                    queue: harness.db.select().from(queuedThreadMessages).all(),
                    runs: harness.db.select().from(queuedTaskRuns).all(),
                    threadRuns: harness.db.select().from(threadRunStates).all(),
                    threads: [
                      getThread(harness.db, chief.threadId),
                      getThread(harness.db, decision.targetThreadId),
                    ],
                    rpc: rpc.requests,
                  },
                  (_key, value) =>
                    value instanceof Error
                      ? {
                          name: value.name,
                          message: value.message,
                          stack: value.stack,
                        }
                      : value,
                ),
                { cause: error },
              );
            }
            noRootResult(harness, data);
            await admit(harness, data, rpc, chief.threadId, "chief-review-D");
            const reviewCommand = rpc.requests
              .filter(
                ({ command }) =>
                  command.type === "turn.submit" &&
                  command.threadId === chief.threadId,
              )
              .at(-1)?.command;
            if (reviewCommand?.type !== "turn.submit")
              throw new Error("Expected same-chief native review submit");
            expect(reviewCommand.options).toMatchObject({
              model: "gpt-5",
              reasoningLevel: "medium",
              permissionMode: "accept-edits",
            });
            expect(reviewCommand.accountBinding).toMatchObject({
              bindingId: data.binding.id,
            });
            expect(
              reviewCommand.resumeContext.dynamicTools
                .map((entry) => entry.name)
                .filter(
                  (name) =>
                    name.startsWith("managed_") || name === "graph_dispatch",
                ),
            ).toEqual(["managed_results", "managed_verify"]);
            expect(harness.db.select().from(agentTeamTasks).all()).toHaveLength(
              3,
            );

            const review = harness.db
              .select()
              .from(agentTeamGraphDecisions)
              .all()
              .filter((entry) => entry.kind === "review");
            expect(review).toHaveLength(1);
            expect(review[0]).toMatchObject({
              targetTaskId: data.accepted.task.id,
              targetThreadId: chief.threadId,
            });
            const chiefInputs = harness.db
              .select()
              .from(agentTeamManagedInputs)
              .all()
              .filter((entry) => entry.executionId === chief.executionId);
            expect(chiefInputs).toHaveLength(2);
            const rawD = harness.db
              .select()
              .from(agentTeamTaskResults)
              .where(eq(agentTeamTaskResults.taskId, dispatched.taskId))
              .get();
            if (!rawD) throw new Error("Expected D raw report");
            expect(
              chiefInputs.find((entry) => entry.kind === "child-results")
                ?.resultIds,
            ).toEqual([rawD.id]);
            expect(
              harness.db.select().from(agentTeamTaskExecutions).all(),
            ).toHaveLength(3);
            const reports = connectedToolResult(
              await tool(
                harness,
                data,
                chief.threadId,
                "managed_results",
                {},
                "chief-results",
                "chief-review-D",
              ),
              z.object({ results: z.array(z.object({ id: z.string() })) }),
            );
            expect(reports.results.map((entry) => entry.id)).toEqual([rawD.id]);
            const forbidden = await tool(
              harness,
              data,
              chief.threadId,
              "graph_dispatch",
              { edgeId: "dispatch-D", prompt: "Forged review redispatch" },
              "review-forged-dispatch",
              "chief-review-D",
            );
            expect(forbidden.success).toBe(false);
            if (mode === "stop-review") {
              await stopActiveChiefPhase(
                harness,
                data,
                rpc,
                chief,
                "chief-review-D",
              );
              expect(seen.every((entry) => entry.running.length <= 1)).toBe(
                true,
              );
              return;
            }
            if (isG1) {
              const evidence = {
                summary: "Chief rejected exact D and its evidence",
                references: ["D-verify-S"],
              };
              const rejected = connectedToolResult(
                await tool(
                  harness,
                  data,
                  chief.threadId,
                  "managed_verify",
                  { resultId: rawD.id, verdict: "rejected", evidence },
                  "g1-reject-D",
                  "chief-review-D",
                ),
                z.object({
                  verdict: z.literal("rejected"),
                  reworkDisposition: z.object({
                    version: z.literal(1),
                    sourceStageDecisionId: z.string(),
                    branchRootDecisionId: z.string(),
                    edgeId: z.string(),
                    nextReworkOrdinal: z.number().int().positive(),
                    verificationSourceHash: z.string().regex(/^[0-9a-f]{64}$/),
                    decidedAt: z.number().int().nonnegative(),
                    kind: z.enum(["reserved", "budget-exhausted"]),
                    stageDecisionId: z.string().optional(),
                    exceeded: z.array(z.string()).optional(),
                  }),
                  diagnostic: z.object({
                    code: z.string(),
                    message: z.string(),
                  }),
                }),
              );
              expect(
                harness.db
                  .select()
                  .from(agentTeamTaskResults)
                  .where(eq(agentTeamTaskResults.id, rawD.id))
                  .get(),
              ).toMatchObject({ verdict: "rejected", evidence });
              const replay = connectedToolResult(
                await tool(
                  harness,
                  data,
                  chief.threadId,
                  "managed_verify",
                  { resultId: rawD.id, verdict: "rejected", evidence },
                  "g1-reject-replay",
                  "chief-review-D",
                ),
                z.object({ reworkDisposition: z.unknown() }),
              );
              expect(replay.reworkDisposition).toEqual(
                rejected.reworkDisposition,
              );
              noRootResult(harness, data);
              if (mode === "g1-exhausted") {
                expect(rejected.reworkDisposition).toMatchObject({
                  kind: "budget-exhausted",
                  exceeded: ["reworks-per-branch"],
                });
                expect(rejected.diagnostic.code).toBe(
                  "rework_budget_exhausted",
                );
                expect(
                  harness.db.select().from(agentTeamTasks).all(),
                ).toHaveLength(3);
                expect(
                  getAgentTeamChatLaunch(harness.db, data.launchId!)
                    ?.workClosedAt,
                ).toBeNull();
                const following = createQueuedThreadMessage(
                  harness.db,
                  harness.hub,
                  {
                    threadId: data.thread.id,
                    providerId: "codex",
                    providerSessionId: null,
                    providerSwitchPolicy: "manual",
                    dependsOnQueuedMessageIds: [],
                    content: textInput(
                      "Origin work after failed exhausted team",
                    ),
                    model: "gpt-5",
                    reasoningLevel: "medium",
                    permissionMode: "accept-edits",
                    serviceTier: "default",
                    waitingOn: null,
                    sendAt: null,
                    payload: { kind: "inline" },
                    systemNotice: null,
                    deliveryMode: "queue",
                  },
                );
                const missing = vi
                  .spyOn(harness.hub, "requestHostOnlineRpc")
                  .mockRejectedValue(new HostOnlineRpcTimeoutError());
                try {
                  await finish(
                    harness,
                    data,
                    chief.threadId,
                    "chief-review-D",
                    "Exhausted review ends without root report",
                  );
                  await agentTeamResultRecoverySweep(harness.deps).run(
                    harness.deps,
                    Date.now(),
                  );
                  await expect(
                    reconcileAgentTeamChatLaunch(harness.deps, data.launchId!),
                  ).rejects.toBeDefined();
                  expect(
                    missing.mock.calls.some(
                      ([args]) => args.message.command.type === "thread.stop",
                    ),
                  ).toBe(true);
                  await wakeConnected(harness, data.thread.id);
                  expect(requests(harness, data.thread.id)).toEqual([]);
                  expect(
                    harness.db
                      .select()
                      .from(queuedThreadMessages)
                      .where(eq(queuedThreadMessages.id, following.id))
                      .get()?.id,
                  ).toBe(following.id);
                  expect(
                    harness.db
                      .select()
                      .from(queuedTaskRuns)
                      .where(
                        eq(queuedTaskRuns.queuedMessageId, data.teamQueueId!),
                      )
                      .get(),
                  ).toMatchObject({ state: "running", teamResultId: null });
                  expect(
                    getAgentTeamExecutionStop(harness.db, chief.executionId)
                      ?.stopSettledAt,
                  ).toBeNull();
                } finally {
                  missing.mockRestore();
                }
                expect(
                  getAgentTeamChatLaunch(harness.db, data.launchId!),
                  JSON.stringify(
                    {
                      launch: getAgentTeamChatLaunch(
                        harness.db,
                        data.launchId!,
                      ),
                      scope: getAgentTeamGraphScopeByRequest(harness.db, {
                        requestId: data.accepted.request.id,
                        requestGeneration: 0,
                      }),
                      decisions: harness.db
                        .select()
                        .from(agentTeamGraphDecisions)
                        .all(),
                      runs: harness.db.select().from(queuedTaskRuns).all(),
                      errors: data.errors.mock.calls,
                      warnings: data.warnings.mock.calls,
                    },
                    (_key, value) =>
                      value instanceof Error
                        ? {
                            name: value.name,
                            message: value.message,
                            stack: value.stack,
                          }
                        : value,
                  ),
                ).toMatchObject({
                  phase: "settling",
                  closeReason: "launch-failed",
                  settledAt: null,
                });
                expect(
                  harness.db
                    .select()
                    .from(queuedTaskRuns)
                    .where(
                      eq(queuedTaskRuns.queuedMessageId, data.teamQueueId!),
                    )
                    .get(),
                ).toMatchObject({ state: "running", teamResultId: null });
                expect(
                  getAgentTeamExecutionStop(harness.db, chief.executionId)
                    ?.stopSettledAt,
                ).toBeNull();
                noRootResult(harness, data);
                expect(requests(harness, data.thread.id)).toEqual([]);
                expect(
                  harness.db
                    .select()
                    .from(queuedThreadMessages)
                    .where(eq(queuedThreadMessages.id, following.id))
                    .get()?.id,
                ).toBe(following.id);
                await reconcileAgentTeamChatLaunch(
                  harness.deps,
                  data.launchId!,
                );
                await agentTeamGraphMaterializationRecoverySweep(
                  harness.deps,
                ).run(harness.deps, Date.now());
                expect(
                  getAgentTeamChatLaunch(harness.db, data.launchId!),
                ).toMatchObject({
                  phase: "settled",
                  closeReason: "launch-failed",
                  settlementKind: "failed",
                });
                expect(
                  harness.db
                    .select()
                    .from(queuedTaskRuns)
                    .where(
                      eq(queuedTaskRuns.queuedMessageId, data.teamQueueId!),
                    )
                    .get(),
                ).toMatchObject({ state: "failed", teamResultId: null });
                expect(
                  getAgentTeamExecutionStop(harness.db, chief.executionId),
                ).toMatchObject({
                  stopOutcome: "runtime-ack",
                  stopSettledAt: expect.any(Number),
                });
                const diagnostic = () =>
                  listEvents(harness.db, { threadId: data.thread.id }).filter(
                    (event) =>
                      event.type === "system/operation" &&
                      JSON.parse(event.data).operation ===
                        "agent_team_rework_exhausted",
                  );
                expect(diagnostic()).toHaveLength(1);
                expect(JSON.parse(diagnostic()[0]!.data).message).toContain(
                  "reworks-per-branch",
                );
                expect(
                  listEvents(harness.db, { threadId: data.thread.id }).some(
                    (event) =>
                      event.type === "system/team/status" &&
                      JSON.parse(event.data).phase === "failed",
                  ),
                ).toBe(true);
                await reconcileAgentTeamChatLaunch(
                  harness.deps,
                  data.launchId!,
                );
                await agentTeamResultRecoverySweep(harness.deps).run(
                  harness.deps,
                  Date.now(),
                );
                expect(diagnostic()).toHaveLength(1);
                await wakeConnected(harness, data.thread.id);
                await expect
                  .poll(() => requests(harness, data.thread.id).length)
                  .toBe(1);
                noRootResult(harness, data);
                expect(
                  harness.db
                    .select()
                    .from(agentTeamOriginDeliveries)
                    .where(
                      eq(
                        agentTeamOriginDeliveries.requestId,
                        data.accepted.request.id,
                      ),
                    )
                    .all(),
                ).toEqual([]);
                expect(seen.every((entry) => entry.running.length <= 1)).toBe(
                  true,
                );
                return;
              }
              expect(rejected.reworkDisposition.kind).toBe("reserved");
              const next = harness.db
                .select()
                .from(agentTeamGraphDecisions)
                .where(
                  eq(
                    agentTeamGraphDecisions.id,
                    rejected.reworkDisposition.stageDecisionId!,
                  ),
                )
                .get();
              if (!next) throw new Error("Expected exactly reserved D2");
              expect(next).toMatchObject({
                targetNodeId: "D",
                state: "reserved",
                capacityState: "dormant",
              });
              expect(
                harness.db.select().from(agentTeamTasks).all(),
              ).toHaveLength(4);
              expect(
                rpc.requests.some(
                  ({ command }) =>
                    command.type === "thread.start" &&
                    command.threadId === next.targetThreadId,
                ),
              ).toBe(false);
              const unadmitted = await harness.app.request(
                "/internal/session/tool-call",
                {
                  method: "POST",
                  headers: internalAuthHeaders(harness),
                  body: JSON.stringify({
                    sessionId: data.session.id,
                    threadId: next.targetThreadId,
                    providerThreadId: "native-" + next.targetThreadId,
                    turnId: "D2-work",
                    callId: "g1-unadmitted-source",
                    tool: "managed_results",
                    arguments: {},
                    source: { providerId: "codex", providerSessionId: null },
                  }),
                },
              );
              expect(unadmitted.status).toBe(404);
              expect(await unadmitted.json()).toMatchObject({
                code: "thread_not_found",
              });
              await finish(
                harness,
                data,
                chief.threadId,
                "chief-review-D",
                "Rejected review yields to one new D2",
              );
              await agentTeamResultRecoverySweep(harness.deps).run(
                harness.deps,
                Date.now(),
              );
              await agentTeamGraphMaterializationRecoverySweep(
                harness.deps,
              ).run(harness.deps, Date.now());
              await wakeConnected(harness, next.targetThreadId);
              await admit(harness, data, rpc, next.targetThreadId, "D2-work");
              const source = connectedToolResult(
                await tool(
                  harness,
                  data,
                  next.targetThreadId,
                  "managed_results",
                  {},
                  "g1-read-full",
                  "D2-work",
                ),
                z.object({
                  results: z.array(
                    z.object({
                      id: z.string(),
                      output: z.string(),
                      verdict: z.string(),
                    }),
                  ),
                  reworkContext: z.object({
                    sourceResultId: z.string(),
                    activation: z.object({
                      taskId: z.string(),
                      stageDecisionId: z.string(),
                      prompt: z.string(),
                    }),
                  }),
                }),
              );
              expect(source.results).toHaveLength(1);
              expect(source.results[0]).toMatchObject({
                id: rawD.id,
                verdict: "rejected",
              });
              expect(source.results[0]!.output).toContain("RAW-TAIL-ACCESS");
              expect(source.reworkContext).toMatchObject({
                sourceResultId: rawD.id,
                activation: {
                  stageDecisionId: decision.id,
                  taskId: dispatched.taskId,
                  prompt: activationPrompt,
                },
              });
              const rawS = harness.db
                .select()
                .from(agentTeamTaskResults)
                .where(eq(agentTeamTaskResults.taskId, delegated.taskId))
                .get()!;
              expect(
                (
                  await tool(
                    harness,
                    data,
                    next.targetThreadId,
                    "managed_results",
                    { afterResultId: rawS.id },
                    "g1-foreign-sibling",
                    "D2-work",
                  )
                ).success,
              ).toBe(false);
              expect(
                (
                  await tool(
                    harness,
                    data,
                    next.targetThreadId,
                    "managed_results",
                    { afterCancellationId: rawD.id },
                    "g1-foreign-cancellation",
                    "D2-work",
                  )
                ).success,
              ).toBe(false);
              expect(
                (
                  await tool(
                    harness,
                    data,
                    decision.targetThreadId,
                    "managed_results",
                    {},
                    "g1-stale-D1",
                    "D-verify-S",
                  )
                ).success,
              ).toBe(false);
              if (mode === "g1-reader-stop") {
                const stopped = await harness.app.request(
                  `/api/v1/threads/${chief.threadId}/stop`,
                  {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({}),
                  },
                );
                expect(stopped.status, await stopped.clone().text()).toBe(200);
                await agentTeamStopRecoverySweep(harness.deps).run(
                  harness.deps,
                  Date.now(),
                );
                await reconcileAgentTeamChatLaunch(
                  harness.deps,
                  data.launchId!,
                );
                await agentTeamGraphMaterializationRecoverySweep(
                  harness.deps,
                ).run(harness.deps, Date.now());
                expect(
                  (
                    await tool(
                      harness,
                      data,
                      next.targetThreadId,
                      "managed_results",
                      {},
                      "g1-stopped-source",
                      "D2-work",
                    )
                  ).success,
                ).toBe(false);
                await finish(
                  harness,
                  data,
                  next.targetThreadId,
                  "D2-work",
                  "Late stopped rework report",
                );
                await agentTeamResultRecoverySweep(harness.deps).run(
                  harness.deps,
                  Date.now(),
                );
                expect(
                  getAgentTeamChatLaunch(harness.db, data.launchId!),
                ).toMatchObject({
                  closeReason: "stop",
                  phase: "settled",
                  settlementKind: "cancelled",
                });
                expect(
                  harness.db
                    .select()
                    .from(queuedTaskRuns)
                    .where(
                      eq(queuedTaskRuns.queuedMessageId, data.teamQueueId!),
                    )
                    .get(),
                ).toMatchObject({ state: "cancelled", teamResultId: null });
                expect(
                  harness.db
                    .select()
                    .from(agentTeamGraphDecisions)
                    .all()
                    .every((entry) => entry.capacityState === "released"),
                ).toBe(true);
                expect(
                  harness.db.select().from(agentTeamTaskExecutions).all(),
                ).toHaveLength(4);
                noRootResult(harness, data);
                expect(
                  harness.db
                    .select()
                    .from(agentTeamOriginDeliveries)
                    .where(
                      eq(
                        agentTeamOriginDeliveries.requestId,
                        data.accepted.request.id,
                      ),
                    )
                    .all(),
                ).toEqual([]);
                return;
              }
              let d2FinalTurn = "D2-work";
              if (mode === "g1-reader-continuation") {
                const s2 = connectedToolResult(
                  await tool(
                    harness,
                    data,
                    next.targetThreadId,
                    "managed_delegate",
                    {
                      roleId: "tester",
                      prompt: "Actual S2 owned by rework D2",
                    },
                    "g1-D2-to-S2",
                    "D2-work",
                  ),
                  z.object({ taskId: z.string(), threadId: z.string() }),
                );
                connectedToolResult(
                  await tool(
                    harness,
                    data,
                    next.targetThreadId,
                    "managed_yield",
                    { awaitedTaskIds: [s2.taskId] },
                    "g1-D2-yield-S2",
                    "D2-work",
                  ),
                  z.object({}).passthrough(),
                );
                await finish(
                  harness,
                  data,
                  next.targetThreadId,
                  "D2-work",
                  "D2 yields to actual S2",
                );
                await agentTeamResultRecoverySweep(harness.deps).run(
                  harness.deps,
                  Date.now(),
                );
                await wakeConnected(harness, s2.threadId);
                await admit(harness, data, rpc, s2.threadId, "S2-work");
                await finish(
                  harness,
                  data,
                  s2.threadId,
                  "S2-work",
                  "Actual S2 child report",
                );
                await agentTeamResultRecoverySweep(harness.deps).run(
                  harness.deps,
                  Date.now(),
                );
                await wakeConnected(harness, next.targetThreadId);
                await expect
                  .poll(() => requests(harness, next.targetThreadId).length)
                  .toBe(2);
                await admit(
                  harness,
                  data,
                  rpc,
                  next.targetThreadId,
                  "D2-after-S2",
                );
                expect(
                  (
                    await tool(
                      harness,
                      data,
                      next.targetThreadId,
                      "managed_results",
                      {},
                      "g1-old-D2-leaf",
                      "D2-work",
                    )
                  ).success,
                ).toBe(false);
                const rawS2 = harness.db
                  .select()
                  .from(agentTeamTaskResults)
                  .where(eq(agentTeamTaskResults.taskId, s2.taskId))
                  .get()!;
                const pageSchema = z.object({
                  results: z.array(
                    z.object({ id: z.string(), output: z.string() }),
                  ),
                  nextResultId: z.string().nullable(),
                  totalResults: z.number(),
                  reworkContext: z.object({
                    sourceResultId: z.string(),
                    activation: z.object({ prompt: z.string() }),
                  }),
                });
                const page1 = connectedToolResult(
                  await tool(
                    harness,
                    data,
                    next.targetThreadId,
                    "managed_results",
                    { limit: 1 },
                    "g1-union-page1",
                    "D2-after-S2",
                  ),
                  pageSchema,
                );
                expect(page1.totalResults).toBe(2);
                expect(page1.results).toHaveLength(1);
                expect(page1.nextResultId).toBe(page1.results[0]!.id);
                const page2 = connectedToolResult(
                  await tool(
                    harness,
                    data,
                    next.targetThreadId,
                    "managed_results",
                    { limit: 1, afterResultId: page1.nextResultId! },
                    "g1-union-page2",
                    "D2-after-S2",
                  ),
                  pageSchema,
                );
                expect(page2.results).toHaveLength(1);
                expect(page2.nextResultId).toBeNull();
                expect(
                  [...page1.results, ...page2.results]
                    .map((entry) => entry.id)
                    .sort(),
                ).toEqual([rawD.id, rawS2.id].sort());
                expect(
                  [...page1.results, ...page2.results].find(
                    (entry) => entry.id === rawD.id,
                  )?.output,
                ).toContain("RAW-TAIL-ACCESS");
                for (const page of [page1, page2])
                  expect(page.reworkContext).toMatchObject({
                    sourceResultId: rawD.id,
                    activation: { prompt: activationPrompt },
                  });
                connectedToolResult(
                  await tool(
                    harness,
                    data,
                    next.targetThreadId,
                    "managed_verify",
                    {
                      resultId: rawS2.id,
                      verdict: "accepted",
                      evidence: {
                        summary: "D2 verified real S2",
                        references: ["S2-work"],
                      },
                    },
                    "g1-verify-S2",
                    "D2-after-S2",
                  ),
                  z.object({ verdict: z.literal("accepted") }),
                );
                d2FinalTurn = "D2-after-S2";
                g1ExtraExecution = true;
              }
              await finish(
                harness,
                data,
                next.targetThreadId,
                d2FinalTurn,
                "D2 corrected report",
              );
              await agentTeamResultRecoverySweep(harness.deps).run(
                harness.deps,
                Date.now(),
              );
              await agentTeamGraphMaterializationRecoverySweep(
                harness.deps,
              ).run(harness.deps, Date.now());
              await wakeConnected(harness, chief.threadId);
              await expect
                .poll(() => requests(harness, chief.threadId).length)
                .toBe(3);
              await admit(
                harness,
                data,
                rpc,
                chief.threadId,
                "chief-review-D2",
              );
              const rawD2 = harness.db
                .select()
                .from(agentTeamTaskResults)
                .where(eq(agentTeamTaskResults.taskId, next.targetTaskId))
                .get()!;
              const exact = connectedToolResult(
                await tool(
                  harness,
                  data,
                  chief.threadId,
                  "managed_results",
                  {},
                  "g1-list-D2",
                  "chief-review-D2",
                ),
                z.object({ results: z.array(z.object({ id: z.string() })) }),
              );
              expect(exact.results.map((entry) => entry.id)).toEqual([
                rawD2.id,
              ]);
              connectedToolResult(
                await tool(
                  harness,
                  data,
                  chief.threadId,
                  "managed_verify",
                  {
                    resultId: rawD2.id,
                    verdict: "accepted",
                    evidence: {
                      summary: "Exact corrected D2 accepted",
                      references: ["D2-work"],
                    },
                  },
                  "g1-accept-D2",
                  "chief-review-D2",
                ),
                z.object({ verdict: z.literal("accepted") }),
              );
              g1FinalReview = true;
            } else if (verifyOutcome) {
              connectedToolResult(
                await tool(
                  harness,
                  data,
                  chief.threadId,
                  "managed_verify",
                  {
                    resultId: rawD.id,
                    verdict: "accepted",
                    evidence: {
                      summary: "Chief reviewed exact D after actual S",
                      references: ["D-verify-S"],
                    },
                  },
                  "chief-verify-D",
                  "chief-review-D",
                ),
                z.object({ verdict: z.literal("accepted") }),
              );
            }
            noRootResult(harness, data);

            if (mode !== "admission" && mode !== "verify") {
              let reviewTurnId = g1FinalReview
                ? "chief-review-D2"
                : "chief-review-D";
              let nextChiefRequestCount = g1FinalReview ? 4 : 3;
              let expectedExecutionCount = g1FinalReview
                ? g1ExtraExecution
                  ? 5
                  : 4
                : 3;
              if (failureRoute && !isG1) {
                const failureDecision = harness.db
                  .select()
                  .from(agentTeamGraphDecisions)
                  .all()
                  .find((entry) => entry.targetNodeId === "F");
                if (!failureDecision)
                  throw new Error(
                    "Expected accepted failed D to reserve compiled F",
                  );
                expect(failureDecision.state).toBe("reserved");
                expect(
                  rpc.requests.some(
                    ({ command }) =>
                      command.type === "thread.start" &&
                      command.threadId === failureDecision.targetThreadId,
                  ),
                ).toBe(false);
                noRootResult(harness, data);
                await finish(
                  harness,
                  data,
                  chief.threadId,
                  reviewTurnId,
                  "Reviewed exact failed D; F is authorized",
                );
                await agentTeamResultRecoverySweep(harness.deps).run(
                  harness.deps,
                  Date.now(),
                );
                await agentTeamGraphMaterializationRecoverySweep(
                  harness.deps,
                ).run(harness.deps, Date.now());
                await wakeConnected(harness, failureDecision.targetThreadId);
                await admit(
                  harness,
                  data,
                  rpc,
                  failureDecision.targetThreadId,
                  "F-work",
                );
                const fStart = rpc.requests.find(
                  ({ command }) =>
                    command.type === "thread.start" &&
                    command.threadId === failureDecision.targetThreadId,
                )?.command;
                if (fStart?.type !== "thread.start")
                  throw new Error("Expected actual compiled F start");
                expect(fStart.instructions).toContain("PROMPT_fixer");
                expect(fStart.instructions).not.toContain("PROMPT_developer");
                await finish(
                  harness,
                  data,
                  failureDecision.targetThreadId,
                  "F-work",
                  "Actual F report",
                  mode === "failure-failed" ? "failed" : "completed",
                );
                await agentTeamResultRecoverySweep(harness.deps).run(
                  harness.deps,
                  Date.now(),
                );
                await agentTeamGraphMaterializationRecoverySweep(
                  harness.deps,
                ).run(harness.deps, Date.now());
                await wakeConnected(harness, chief.threadId);
                await expect
                  .poll(() => requests(harness, chief.threadId).length)
                  .toBe(3);
                reviewTurnId = "chief-review-F";
                await admit(harness, data, rpc, chief.threadId, reviewTurnId);
                const rawF = harness.db
                  .select()
                  .from(agentTeamTaskResults)
                  .where(
                    eq(
                      agentTeamTaskResults.taskId,
                      failureDecision.targetTaskId,
                    ),
                  )
                  .get();
                if (!rawF)
                  throw new Error("Expected immutable actual F raw report");
                const fReports = connectedToolResult(
                  await tool(
                    harness,
                    data,
                    chief.threadId,
                    "managed_results",
                    {},
                    "chief-results-F",
                    reviewTurnId,
                  ),
                  z.object({ results: z.array(z.object({ id: z.string() })) }),
                );
                expect(fReports.results.map((entry) => entry.id)).toEqual([
                  rawF.id,
                ]);
                const foreign = await tool(
                  harness,
                  data,
                  chief.threadId,
                  "managed_verify",
                  {
                    resultId: rawD.id,
                    verdict: "accepted",
                    evidence: {
                      summary: "Stale D cannot replace F",
                      references: ["D-verify-S"],
                    },
                  },
                  "forged-old-D",
                  reviewTurnId,
                );
                expect(foreign.success).toBe(false);
                connectedToolResult(
                  await tool(
                    harness,
                    data,
                    chief.threadId,
                    "managed_verify",
                    {
                      resultId: rawF.id,
                      verdict: "accepted",
                      evidence: {
                        summary: "Reviewed exact F",
                        references: ["F-work"],
                      },
                    },
                    "chief-verify-F",
                    reviewTurnId,
                  ),
                  z.object({ verdict: z.literal("accepted") }),
                );
                nextChiefRequestCount = 4;
                expectedExecutionCount = 4;
              }
              noRootResult(harness, data);
              await finish(
                harness,
                data,
                chief.threadId,
                reviewTurnId,
                "Review is complete; this is not the final root report",
              );
              await agentTeamResultRecoverySweep(harness.deps).run(
                harness.deps,
                Date.now(),
              );
              await agentTeamGraphMaterializationRecoverySweep(
                harness.deps,
              ).run(harness.deps, Date.now());
              await wakeConnected(harness, chief.threadId);
              await expect
                .poll(() => requests(harness, chief.threadId).length)
                .toBe(nextChiefRequestCount);
              noRootResult(harness, data);
              await admit(harness, data, rpc, chief.threadId, "chief-final");
              const finalSubmit = rpc.requests
                .filter(
                  ({ command }) =>
                    command.type === "turn.submit" &&
                    command.threadId === chief.threadId,
                )
                .at(-1)?.command;
              if (finalSubmit?.type !== "turn.submit")
                throw new Error(
                  "Expected final native submit on original chief",
                );
              expect(finalSubmit.resumeContext.providerThreadId).toBe(
                "native-" + chief.threadId,
              );
              expect(finalSubmit.options).toMatchObject({
                model: "gpt-5",
                reasoningLevel: "medium",
                permissionMode: "accept-edits",
              });
              expect(finalSubmit.accountBinding).toMatchObject({
                bindingId: data.binding.id,
              });
              expect(
                finalSubmit.resumeContext.dynamicTools
                  .map((entry) => entry.name)
                  .filter(
                    (name) =>
                      name.startsWith("managed_") || name === "graph_dispatch",
                  ),
              ).toEqual([]);
              expect(
                (
                  await tool(
                    harness,
                    data,
                    chief.threadId,
                    "managed_verify",
                    {
                      resultId: rawD.id,
                      verdict: "accepted",
                      evidence: {
                        summary: "Forbidden final verify",
                        references: ["D-verify-S"],
                      },
                    },
                    "forged-final-verify",
                    "chief-final",
                  )
                ).success,
              ).toBe(false);
              const finalDecision = harness.db
                .select()
                .from(agentTeamGraphDecisions)
                .all()
                .filter((entry) => entry.kind === "finalize");
              expect(finalDecision).toHaveLength(1);
              expect(finalDecision[0]).toMatchObject({
                targetTaskId: data.accepted.task.id,
                targetThreadId: chief.threadId,
              });
              if (mode === "stop-final") {
                await stopActiveChiefPhase(
                  harness,
                  data,
                  rpc,
                  chief,
                  "chief-final",
                );
                expect(seen.every((entry) => entry.running.length <= 1)).toBe(
                  true,
                );
                return;
              }
              await finish(
                harness,
                data,
                chief.threadId,
                "chief-final",
                "Final root report after exact accepted evidence",
              );
              await agentTeamResultRecoverySweep(harness.deps).run(
                harness.deps,
                Date.now(),
              );
              const rootReports = harness.db
                .select()
                .from(agentTeamTaskResults)
                .where(eq(agentTeamTaskResults.taskId, data.accepted.task.id))
                .all();
              expect(rootReports).toHaveLength(1);
              const finalManagedInput = harness.db
                .select()
                .from(agentTeamManagedInputs)
                .all()
                .find((entry) => entry.id === finalDecision[0]?.targetInputId);
              expect(finalManagedInput).toMatchObject({
                executionId: chief.executionId,
              });
              expect(rootReports[0]).toMatchObject({
                inputId: finalDecision[0]?.targetInputId,
                output: "Final root report after exact accepted evidence",
                verdict: "unverified",
              });
              expect(
                harness.db.select().from(agentTeamTaskExecutions).all(),
              ).toHaveLength(expectedExecutionCount);
              expect(
                harness.db.select().from(agentTeamTasks).all(),
              ).toHaveLength(expectedExecutionCount);
              const originReports = () =>
                listEvents(harness.db, { threadId: data.thread.id }).filter(
                  (event) =>
                    event.type === "system/operation" &&
                    JSON.parse(event.data).operation ===
                      AGENT_TEAM_RESULT_OPERATION,
                );
              expect(originReports()).toHaveLength(1);
              await agentTeamResultRecoverySweep(harness.deps).run(
                harness.deps,
                Date.now(),
              );
              await agentTeamGraphMaterializationRecoverySweep(
                harness.deps,
              ).run(harness.deps, Date.now());
              expect(originReports()).toHaveLength(1);
              expect(
                getAgentTeamGraphScopeByRequest(harness.db, {
                  requestId: data.accepted.request.id,
                  requestGeneration: data.accepted.request.generation,
                }),
              ).toMatchObject({ phase: "closed" });
            }
            expect(seen.every((entry) => entry.running.length <= 1)).toBe(true);
          } finally {
            rpc.unregister();
          }
        });
      },
    );
  }
});
