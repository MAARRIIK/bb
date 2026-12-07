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
import { bootstrapAgentTeamControllerGraph } from "../../src/services/teams/agent-team-graph-launch.js";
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
) {
  const data = seedProviderTransitionInput(harness);
  const warnings = vi.spyOn(harness.deps.logger, "warn");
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
        ],
        fanout: "all-matching-edges",
        joins: [],
        limits: {
          maxConcurrentStages: 1,
          maxTransitions: failureRoute ? 3 : 2,
          maxVisitsPerNode: 1,
          maxTraversalsPerEdge: 1,
          maxReworksPerBranch: 0,
          maxControlTurns: failureRoute ? 4 : 3,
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
  const accepted = harness.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, {
      projectId: data.thread.projectId,
      originThreadId: data.thread.id,
      originRequestId: "controller-source",
      idempotencyKey: "controller-source-key",
      input: sourceInput,
      executionInput: input,
      permissionCeiling: "accept-edits",
    }),
  );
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
    args,
    warnings,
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
  expect(response.status).toBe(200);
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
  ] as const) {
    const verifyOutcome = mode !== "admission";
    const failureRoute =
      mode === "failure-success" || mode === "failure-failed";
    it(
      mode === "admission"
        ? "admits exact D review in the original chief execution after actual S"
        : mode === "verify"
          ? "atomically verifies exact D in the original chief review"
          : mode === "stop-review" || mode === "stop-final"
            ? `public Stop fences active chief ${mode === "stop-review" ? "review" : "final"} until actual native ACK and suppresses late reports`
            : `completes ${mode} through an explicit final input in the same chief execution and one origin receipt`,
      async () => {
        await withTestHarness(async (harness) => {
          const data = fixture(harness, identity, 1, failureRoute);
          const rpc = rpcFor(harness, data);
          const seen = enforceConnectedCapacityOne(harness);
          try {
            const chief = bootstrapAgentTeamControllerGraph(
              harness.deps,
              data.args,
            );
            await admit(harness, data, rpc, chief.threadId, "chief-plan");
            const dispatched = await dispatch(harness, data, chief.threadId);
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
              "Raw D after verifying actual S",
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
              output: "Raw D after verifying actual S",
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
            if (verifyOutcome) {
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
              let reviewTurnId = "chief-review-D";
              let nextChiefRequestCount = 3;
              let expectedExecutionCount = 3;
              if (failureRoute) {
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
