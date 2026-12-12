import * as ownership from "../../src/services/teams/agent-team-thread-ownership.js";
import * as threadCreateHelpers from "../../src/services/threads/thread-create-helpers.js";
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
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  agentTeamTasks,
  captureProviderAccountBindingInTransaction,
  getAgentTeamGraphScopeByRequest,
  getThread,
  getAgentTeamTask,
  getAgentTeamRequest,
  getAgentTeamExecutionStop,
  readThreadRunState,
  threadRunDispatches,
  threadRunStates,
  getAgentTeamExecutionStopByThread,
  queuedTaskRuns,
  queuedThreadMessages,
  listSweepItemFailures,
  agentTeamRequests,
  registerAgentTeamControllerGraphScopeInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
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
import { agentTeamStopRecoverySweep } from "../../src/services/teams/agent-team-stop.js";
import { HostOnlineRpcTimeoutError } from "../../src/ws/hub.js";
import { agentTeamResultRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { seedEnvironment, seedProjectWithSource } from "../helpers/seed.js";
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
    id: "controller-stop-route-fixture",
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
            to: { kind: "controller", nodeId: "C" },
          },
        ],
        fanout: "all-matching-edges",
        joins: [],
        limits: {
          maxConcurrentStages: 1,
          maxTransitions: 2,
          maxVisitsPerNode: 1,
          maxTraversalsPerEdge: 1,
          maxReworksPerBranch: 0,
          maxControlTurns: 3,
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
  recheckCapacity = false,
) {
  try {
    await expect
      .poll(
        async () => {
          if (recheckCapacity)
            await runQueuedMessageDispatch(harness.deps, {
              kind: "plugin-recheck",
            });
          return rpc.requests.filter(
            ({ command }) =>
              command.type === "thread.start" && command.threadId === threadId,
          ).length;
        },
        recheckCapacity ? { interval: 100, timeout: 3_000 } : {},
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
      status: "completed",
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

function stop(
  harness: TestAppHarness,
  threadId: string,
  team?: {
    launchId: string;
    requestId: string;
    requestGeneration: number;
  },
) {
  return harness.app.request(`/api/v1/threads/${threadId}/stop`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(team === undefined ? {} : { team }),
  });
}
function scope(harness: TestAppHarness, data: Fixture) {
  return getAgentTeamGraphScopeByRequest(harness.db, {
    requestId: data.accepted.request.id,
    requestGeneration: data.accepted.request.generation,
  });
}
async function recover(harness: TestAppHarness) {
  await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
  await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
    harness.deps,
    Date.now(),
  );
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
function unadmittedController(harness: TestAppHarness, data: Fixture) {
  return threadCreateHelpers.createThreadRecord(harness.deps, {
    environmentId: data.environment.id,
    request: {
      projectId: data.thread.projectId,
      parentThreadId: data.thread.id,
      parentNotifications: "off",
      environment: { type: "reuse", environmentId: data.environment.id },
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      input: data.input,
      origin: null,
      originKind: null,
      pluginMetadata: null,
      startedOnBehalfOf: null,
      titleFallback: "Unadmitted graph controller",
      visibility: "visible",
    },
    beforeCommit: ({ tx, threadId }) => {
      registerAgentTeamControllerGraphScopeInTransaction(tx, {
        requestId: data.accepted.request.id,
        requestGeneration: data.accepted.request.generation,
        ownerTaskId: data.accepted.task.id,
        ownerGeneration: data.accepted.task.generation,
        controlThreadId: threadId,
        now: Date.now(),
      });
    },
  });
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

describe("HTTP graph controller Stop uses the accepted whole-request owner", () => {
  for (const stopWhileSActive of [false, true]) {
    it(`connects C to D to actual S at all capacities1 and ${stopWhileSActive ? "publicly stops the whole request while S is active" : "returns to the same D to verify S before producing raw D"}`, async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        const rpc = rpcFor(harness, data);
        const seen = enforceConnectedCapacityOne(harness);
        try {
          expect(data.definition.limits.maxConcurrentExecutions).toBe(1);
          if (
            !("execution" in data.definition) ||
            data.definition.execution.graph.version !== 2
          )
            throw new Error("Expected compiled controller graph version 2");
          expect(data.definition.execution.mode).toBe("graph-v1");
          expect(
            data.definition.execution.graph.limits.maxConcurrentStages,
          ).toBe(1);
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
          await admit(harness, data, rpc, delegated.threadId, "S-work", true);
          expect(
            listRunningThreadsWithIntendedHosts(harness.deps).map(
              (row) => row.id,
            ),
          ).toEqual([delegated.threadId]);
          expect(
            harness.db.select().from(agentTeamTaskExecutions).all(),
          ).toHaveLength(3);
          noRootResult(harness, data);
          if (stopWhileSActive) {
            const response = await stop(harness, chief.threadId);
            expect(response.status, await response.clone().text()).toBe(200);
            expect(await response.json()).toMatchObject({
              progress: "in-progress",
            });
            await recover(harness);
            for (const id of [
              data.accepted.task.id,
              dispatched.taskId,
              delegated.taskId,
            ])
              expect(getAgentTeamTask(harness.db, id)).toMatchObject({
                status: "cancelled",
                generation: 1,
              });
            expect(
              rpc.requests.some(
                ({ command }) =>
                  command.type === "thread.stop" &&
                  command.threadId === delegated.threadId,
              ),
            ).toBe(true);
            expect(listRunningThreadsWithIntendedHosts(harness.deps)).toEqual(
              [],
            );
            expect(scope(harness, data)).toMatchObject({ phase: "closed" });
            const retry = await stop(harness, chief.threadId);
            expect(await retry.json()).toMatchObject({ progress: "complete" });
            await finish(
              harness,
              data,
              delegated.threadId,
              "S-work",
              "Late S after Stop",
            );
            await agentTeamResultRecoverySweep(harness.deps).run(
              harness.deps,
              Date.now(),
            );
            expect(
              harness.db.select().from(agentTeamTaskResults).all(),
            ).toEqual([]);
          } else {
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
          }
          expect(seen.length).toBeGreaterThanOrEqual(3);
          expect(
            seen.every(
              (entry) =>
                entry.running.length <= 1 &&
                !entry.running.includes(data.thread.id),
            ),
          ).toBe(true);
          noRootResult(harness, data);
        } finally {
          rpc.unregister();
        }
      });
    });
  }

  it("cancels a compiler controller before any managed input or native admission and completes after durable scope cleanup", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data);
      try {
        const control = unadmittedController(harness, data);
        expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
          [],
        );
        const response = await stop(harness, control.id);
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.json()).toMatchObject({
          progress: "in-progress",
        });
        expect(
          getAgentTeamTask(harness.db, data.accepted.task.id),
        ).toMatchObject({ status: "cancelled", generation: 1 });
        expect(
          getAgentTeamRequest(harness.db, data.accepted.request.id),
        ).toMatchObject({ status: "cancelled", generation: 1 });
        await recover(harness);
        expect(scope(harness, data)).toMatchObject({ phase: "closed" });
        const repeated = await stop(harness, control.id);
        expect(repeated.status, await repeated.clone().text()).toBe(200);
        expect(await repeated.json()).toMatchObject({ progress: "complete" });
        expect(rpc.requests).toEqual([]);
        noRootResult(harness, data);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("fences an active chief and its dormant D before the actual Stop ACK and ignores late native completion", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      let dispatchedTaskId = "";
      const rpc = rpcFor(harness, data, () => {
        expect(
          getAgentTeamRequest(harness.db, data.accepted.request.id),
        ).toMatchObject({ status: "cancelled", generation: 1 });
        for (const id of [data.accepted.task.id, dispatchedTaskId])
          expect(getAgentTeamTask(harness.db, id)).toMatchObject({
            status: "cancelled",
            generation: 1,
          });
      });
      try {
        const chief = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        await admit(harness, data, rpc, chief.threadId, "chief-plan");
        const dispatched = await dispatch(harness, data, chief.threadId);
        dispatchedTaskId = dispatched.taskId;
        const decision = harness.db
          .select()
          .from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, dispatched.decisionId))
          .get()!;
        const response = await stop(harness, chief.threadId);
        expect(response.status, await response.clone().text()).toBe(200);
        expect(
          getAgentTeamExecutionStop(harness.db, chief.executionId),
        ).toMatchObject({
          stopOutcome: "runtime-ack",
          stopProviderId: "codex",
          stopProviderSessionId: null,
        });
        expect(
          rpc.requests.filter(({ command }) => command.type === "thread.stop"),
        ).toHaveLength(1);
        await finish(
          harness,
          data,
          chief.threadId,
          "chief-plan",
          "Late chief output after whole-request Stop",
        );
        await recover(harness);
        await agentTeamResultRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        expect(scope(harness, data)).toMatchObject({ phase: "closed" });
        expect(getThread(harness.db, decision.targetThreadId)).toBeNull();
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        expect(requests(harness, chief.threadId)).toHaveLength(1);
        expect(harness.db.select().from(agentTeamTaskResults).all()).toEqual(
          [],
        );
        noRootResult(harness, data);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("stops a parked chief and its active D without touching another accepted graph request", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness, identity, 2);
      const rpc = rpcFor(harness, data);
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
          .get()!;
        await admit(harness, data, rpc, decision.targetThreadId, "D-active");
        const sibling = harness.db.transaction((tx) =>
          acceptAgentTeamRequestInTransaction(tx, {
            projectId: data.thread.projectId,
            originThreadId: data.thread.id,
            originRequestId: "other-request",
            idempotencyKey: "other-request",
            input: data.sourceInput,
            executionInput: data.input,
            permissionCeiling: "accept-edits",
          }),
        );
        const otherChief = bootstrapAgentTeamControllerGraph(harness.deps, {
          taskId: sibling.task.id,
          taskGeneration: sibling.task.generation,
          requestGeneration: sibling.request.generation,
        });
        await admit(harness, data, rpc, otherChief.threadId, "other-chief");
        const response = await stop(harness, chief.threadId);
        expect(response.status, await response.clone().text()).toBe(200);
        await recover(harness);
        expect(scope(harness, data)).toMatchObject({ phase: "closed" });
        expect(
          new Set(
            rpc.requests.flatMap(({ command }) =>
              command.type === "thread.stop" ? [command.threadId] : [],
            ),
          ),
        ).toEqual(new Set([chief.threadId, decision.targetThreadId]));
        expect(getAgentTeamTask(harness.db, dispatched.taskId)?.status).toBe(
          "cancelled",
        );
        expect(
          getAgentTeamRequest(harness.db, sibling.request.id)?.generation,
        ).toBe(0);
        expect(getAgentTeamTask(harness.db, sibling.task.id)?.generation).toBe(
          0,
        );
        expect(getThread(harness.db, otherChief.threadId)?.status).toBe(
          "active",
        );
        noRootResult(harness, data);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("reports in-progress while a native Stop response is missing and closes only after the actual retry ACK", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data);
      try {
        const chief = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        await admit(harness, data, rpc, chief.threadId, "chief-plan");
        await dispatch(harness, data, chief.threadId);
        const missing = vi
          .spyOn(harness.hub, "requestHostOnlineRpc")
          .mockRejectedValue(new HostOnlineRpcTimeoutError());
        let response: Response;
        try {
          response = await stop(harness, chief.threadId);
        } finally {
          missing.mockRestore();
        }
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.json()).toMatchObject({
          progress: "in-progress",
        });
        expect(
          getAgentTeamExecutionStop(harness.db, chief.executionId),
        ).toMatchObject({ stopSettledAt: null, stopOutcome: null });
        expect(scope(harness, data)).toMatchObject({ phase: "cancel_pending" });
        expect(
          listRunningThreadsWithIntendedHosts(harness.deps).some(
            (row) => row.id === chief.threadId,
          ),
        ).toBe(true);
        await recover(harness);
        expect(
          getAgentTeamExecutionStop(harness.db, chief.executionId)?.stopOutcome,
        ).toBe("runtime-ack");
        expect(
          scope(harness, data),
          JSON.stringify({
            thread: getThread(harness.db, chief.threadId),
            run: readThreadRunState(harness.db, chief.threadId),
            receipt: getAgentTeamExecutionStop(harness.db, chief.executionId),
            dispatches: harness.db
              .select()
              .from(threadRunDispatches)
              .where(eq(threadRunDispatches.threadId, chief.threadId))
              .all(),
            runs: harness.db
              .select()
              .from(queuedTaskRuns)
              .where(eq(queuedTaskRuns.threadId, chief.threadId))
              .all(),
            queue: harness.db
              .select()
              .from(queuedThreadMessages)
              .where(eq(queuedThreadMessages.threadId, chief.threadId))
              .all(),
            failures: listSweepItemFailures(
              harness.db,
              "agent-team-graph-materialization-recovery",
            ),
          }),
        ).toMatchObject({ phase: "closed" });
        const repeated = await stop(harness, chief.threadId);
        expect(repeated.status, await repeated.clone().text()).toBe(200);
        expect(await repeated.json()).toMatchObject({ progress: "complete" });
        noRootResult(harness, data);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("retains captured Stop ownership and capacity when an ACK arrives after the native provider session was replaced", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data, (threadId) => {
        harness.db
          .update(threads)
          .set({ providerSessionId: "replacement-session" })
          .where(eq(threads.id, threadId))
          .run();
      });
      try {
        const chief = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        await admit(harness, data, rpc, chief.threadId, "chief-plan");
        const dispatched = await dispatch(harness, data, chief.threadId);
        const response = await stop(harness, chief.threadId);
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.json()).toMatchObject({
          progress: "in-progress",
        });
        expect(
          getAgentTeamExecutionStop(harness.db, chief.executionId),
        ).toMatchObject({
          stopProviderId: "codex",
          stopProviderSessionId: null,
          stopSettledAt: null,
          stopOutcome: null,
        });
        await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        expect(scope(harness, data)).toMatchObject({ phase: "cancel_pending" });
        expect(
          listRunningThreadsWithIntendedHosts(harness.deps).some(
            (row) => row.id === chief.threadId,
          ),
        ).toBe(true);
        expect(
          harness.db
            .select()
            .from(agentTeamGraphDecisions)
            .where(eq(agentTeamGraphDecisions.id, dispatched.decisionId))
            .get(),
        ).toMatchObject({ state: "cancelled", capacityState: "released" });
        noRootResult(harness, data);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("closes a pending managed native Stop when the actual release reply proves its captured environment is gone", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data);
      let goneRpc: ReturnType<typeof registerHostRpcResponder> | undefined;
      try {
        const chief = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        await admit(harness, data, rpc, chief.threadId, "chief-plan");
        await dispatch(harness, data, chief.threadId);
        const timeout = vi
          .spyOn(harness.hub, "requestHostOnlineRpc")
          .mockRejectedValue(new HostOnlineRpcTimeoutError());
        try {
          const response = await stop(harness, chief.threadId);
          expect(response.status, await response.clone().text()).toBe(200);
        } finally {
          timeout.mockRestore();
        }
        expect(
          readThreadRunState(harness.db, chief.threadId).stop?.ackedAt,
        ).toBeNull();
        rpc.unregister();
        goneRpc = registerHostRpcResponder(harness, {
          hostId: data.host.id,
          sessionId: data.session.id,
          onMachineEnvironment: () => {},
          handle: ({ command }) => {
            if (command.type !== "thread.stop")
              throw new Error("Expected the actual managed release cleanup");
            return {
              ok: false,
              errorCode: "unknown_environment",
              errorMessage: "Captured runtime environment is absent",
            };
          },
        });
        await recover(harness);
        expect(
          getAgentTeamExecutionStop(harness.db, chief.executionId)?.stopOutcome,
        ).toBe("runtime-gone");
        expect(readThreadRunState(harness.db, chief.threadId).stop).toBeNull();
        expect(scope(harness, data)).toMatchObject({ phase: "closed" });
        expect(goneRpc.requests).toHaveLength(1);
        noRootResult(harness, data);
      } finally {
        goneRpc?.unregister();
        rpc.unregister();
      }
    });
  });

  for (const replacement of [
    "newer-time",
    "older-time",
    "different-reason",
  ] as const)
    it(`does not acknowledge a ${replacement} native Stop marker from a pending managed release reply`, async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        let replaceMarker = false;
        let replacementMarker: ReturnType<typeof readThreadRunState>["stop"] =
          null;
        const rpc = rpcFor(harness, data, (threadId) => {
          if (!replaceMarker) return;
          const marker = readThreadRunState(harness.db, threadId).stop;
          if (marker === null)
            throw new Error("Expected the actual timed-out native Stop marker");
          const requestedAt =
            marker.requestedAt +
            (replacement === "newer-time"
              ? 1
              : replacement === "older-time"
                ? -1
                : 0);
          const reason =
            replacement === "different-reason" ? "host-removed" : marker.reason;
          expect(
            harness.db
              .update(threadRunStates)
              .set({ stopRequestedAt: requestedAt, stopReason: reason })
              .where(eq(threadRunStates.threadId, threadId))
              .run().changes,
          ).toBe(1);
          replacementMarker = { ...marker, requestedAt, reason };
        });
        try {
          const chief = bootstrapAgentTeamControllerGraph(
            harness.deps,
            data.args,
          );
          await admit(harness, data, rpc, chief.threadId, "chief-plan");
          await dispatch(harness, data, chief.threadId);
          const timeout = vi
            .spyOn(harness.hub, "requestHostOnlineRpc")
            .mockRejectedValue(new HostOnlineRpcTimeoutError());
          try {
            const response = await stop(harness, chief.threadId);
            expect(response.status, await response.clone().text()).toBe(200);
          } finally {
            timeout.mockRestore();
          }
          expect(
            readThreadRunState(harness.db, chief.threadId).stop?.ackedAt,
          ).toBeNull();
          replaceMarker = true;
          await agentTeamStopRecoverySweep(harness.deps).run(
            harness.deps,
            Date.now(),
          );
          expect(
            getAgentTeamExecutionStop(harness.db, chief.executionId)
              ?.stopOutcome,
          ).toBe("runtime-ack");
          expect(replacementMarker).not.toBeNull();
          expect(readThreadRunState(harness.db, chief.threadId).stop).toEqual(
            replacementMarker,
          );
          await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
            harness.deps,
            Date.now(),
          );
          expect(scope(harness, data)).toMatchObject({
            phase: "cancel_pending",
          });
          expect(
            listRunningThreadsWithIntendedHosts(harness.deps).some(
              (row) => row.id === chief.threadId,
            ),
          ).toBe(true);
          noRootResult(harness, data);
        } finally {
          rpc.unregister();
        }
      });
    });

  for (const replaceSource of [false, true])
    it(`preserves a replacement native Stop marker${replaceSource ? " and source" : ""} when a managed recovery release retains an active turn`, async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        const rpc = rpcFor(harness, data);
        let retainedRpc:
          | ReturnType<typeof registerHostRpcResponder>
          | undefined;
        let replacementMarker: ReturnType<typeof readThreadRunState>["stop"] =
          null;
        try {
          const chief = bootstrapAgentTeamControllerGraph(
            harness.deps,
            data.args,
          );
          await admit(harness, data, rpc, chief.threadId, "chief-plan");
          await dispatch(harness, data, chief.threadId);
          const timeout = vi
            .spyOn(harness.hub, "requestHostOnlineRpc")
            .mockRejectedValue(new HostOnlineRpcTimeoutError());
          try {
            const response = await stop(harness, chief.threadId);
            expect(response.status, await response.clone().text()).toBe(200);
          } finally {
            timeout.mockRestore();
          }
          expect(
            readThreadRunState(harness.db, chief.threadId).stop?.ackedAt,
          ).toBeNull();
          rpc.unregister();
          retainedRpc = registerHostRpcResponder(harness, {
            hostId: data.host.id,
            sessionId: data.session.id,
            onMachineEnvironment: () => {},
            handle: ({ command }) => {
              if (command.type !== "thread.stop")
                throw new Error("Expected actual Stop recovery");
              if (command.intent === "interrupt")
                return {
                  ok: false,
                  errorCode: "command_timeout",
                  errorMessage: "Followup interrupt remains uncertain",
                };
              const marker = readThreadRunState(
                harness.db,
                chief.threadId,
              ).stop;
              if (!marker)
                throw new Error("Expected pending native Stop marker");
              replacementMarker = {
                ...marker,
                requestedAt: marker.requestedAt + 1,
                reason: "host-removed",
              };
              harness.db
                .update(threadRunStates)
                .set({
                  stopRequestedAt: replacementMarker.requestedAt,
                  stopReason: replacementMarker.reason,
                })
                .where(eq(threadRunStates.threadId, chief.threadId))
                .run();
              if (replaceSource)
                harness.db
                  .update(threads)
                  .set({
                    providerSessionId:
                      "replacement-session-after-release-dispatch",
                  })
                  .where(eq(threads.id, chief.threadId))
                  .run();
              return {
                ok: true,
                result: {
                  providerCheckpointId: null,
                  activeTurnRetained: true,
                },
              };
            },
          });
          await agentTeamStopRecoverySweep(harness.deps).run(
            harness.deps,
            Date.now(),
          );
          expect(
            replacementMarker,
            JSON.stringify(retainedRpc.requests),
          ).not.toBeNull();
          expect(
            readThreadRunState(harness.db, chief.threadId).stop,
            JSON.stringify(retainedRpc.requests),
          ).toEqual(replacementMarker);
          expect(
            retainedRpc.requests.filter(
              ({ command }) =>
                command.type === "thread.stop" && command.intent === "release",
            ),
          ).toHaveLength(1);
          expect(getThread(harness.db, chief.threadId)).toMatchObject({
            status: "idle",
            providerSessionId: replaceSource
              ? "replacement-session-after-release-dispatch"
              : null,
          });
          expect(
            getAgentTeamExecutionStop(harness.db, chief.executionId),
          ).toMatchObject({ stopSettledAt: null, stopOutcome: null });
          await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
            harness.deps,
            Date.now(),
          );
          expect(scope(harness, data)).toMatchObject({
            phase: "cancel_pending",
          });
          noRootResult(harness, data);
        } finally {
          retainedRpc?.unregister();
          rpc.unregister();
        }
      });
    });

  for (const managed of [true, false])
    it(`completes ${managed ? "matched managed" : "ordinary unmanaged"} retained release through the actual subsequent interrupt ACK`, async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        const rpc = rpcFor(harness, data);
        let retainedRpc:
          | ReturnType<typeof registerHostRpcResponder>
          | undefined;
        try {
          const chief = managed
            ? bootstrapAgentTeamControllerGraph(harness.deps, data.args)
            : null;
          const ordinaryProject = managed
            ? null
            : seedProjectWithSource(harness.deps, {
                hostId: data.host.id,
                path: "/tmp/unmanaged-retained-control-project",
              }).project;
          const ordinaryEnvironment =
            ordinaryProject === null
              ? null
              : seedEnvironment(harness.deps, {
                  hostId: data.host.id,
                  projectId: ordinaryProject.id,
                  path: "/tmp/unmanaged-retained-control-environment",
                });
          const ordinary =
            ordinaryProject === null || ordinaryEnvironment === null
              ? null
              : await createThreadFromRequest(harness.deps, {
                  projectId: ordinaryProject.id,
                  environment: {
                    type: "reuse",
                    environmentId: ordinaryEnvironment.id,
                  },
                  providerId: "codex",
                  accountBindingId: data.binding.id,
                  model: "gpt-5",
                  reasoningLevel: "medium",
                  permissionMode: "accept-edits",
                  input: textInput("Ordinary retained release control"),
                  origin: null,
                  startedOnBehalfOf: null,
                });
          const threadId = chief?.threadId ?? ordinary?.id;
          if (!threadId)
            throw new Error("Expected actual retained control thread");
          await admit(harness, data, rpc, threadId, "chief-plan");
          if (chief) await dispatch(harness, data, chief.threadId);
          const timeout = vi
            .spyOn(harness.hub, "requestHostOnlineRpc")
            .mockRejectedValue(new HostOnlineRpcTimeoutError());
          try {
            const response = await stop(harness, threadId);
            expect(response.status, await response.clone().text()).toBe(200);
          } finally {
            timeout.mockRestore();
          }
          expect(
            readThreadRunState(harness.db, threadId).stop?.ackedAt,
          ).toBeNull();
          rpc.unregister();
          retainedRpc = registerHostRpcResponder(harness, {
            hostId: data.host.id,
            sessionId: data.session.id,
            onMachineEnvironment: () => {},
            handle: ({ command }) => {
              if (command.type !== "thread.stop")
                throw new Error("Expected actual retained control stop");
              return {
                ok: true,
                result: {
                  providerCheckpointId: null,
                  activeTurnRetained: command.intent === "release",
                },
              };
            },
          });
          if (chief) {
            await recover(harness);
            expect(
              getAgentTeamExecutionStop(harness.db, chief.executionId),
            ).toMatchObject({ stopOutcome: "runtime-ack" });
            expect(scope(harness, data)).toMatchObject({ phase: "closed" });
          } else {
            const response = await stop(harness, threadId);
            expect(response.status, await response.clone().text()).toBe(200);
            expect(await response.json()).toMatchObject({
              progress: "complete",
            });
            expect(
              getAgentTeamExecutionStopByThread(harness.db, threadId),
            ).toBeNull();
          }
          expect(
            retainedRpc.requests.map(({ command }) =>
              command.type === "thread.stop" ? command.intent : command.type,
            ),
          ).toEqual(["release", "interrupt"]);
          expect(getThread(harness.db, threadId)?.status).toBe("idle");
          expect(
            readThreadRunState(harness.db, threadId).stop?.ackedAt,
          ).not.toBeNull();
          noRootResult(harness, data);
        } finally {
          retainedRpc?.unregister();
          rpc.unregister();
        }
      });
    });

  it("preserves ordinary native release semantics when no managed Stop receipt owns the pending marker", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data);
      try {
        const project = seedProjectWithSource(harness.deps, {
          hostId: data.host.id,
          path: "/tmp/native-release-project",
        }).project;
        const environment = seedEnvironment(harness.deps, {
          hostId: data.host.id,
          projectId: project.id,
          path: "/tmp/native-release-environment",
        });
        const ordinary = await createThreadFromRequest(harness.deps, {
          projectId: project.id,
          environment: { type: "reuse", environmentId: environment.id },
          providerId: "codex",
          accountBindingId: data.binding.id,
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "accept-edits",
          input: textInput("Ordinary native release semantics"),
          origin: null,
          startedOnBehalfOf: null,
        });
        await admit(harness, data, rpc, ordinary.id, "ordinary-turn");
        const timeout = vi
          .spyOn(harness.hub, "requestHostOnlineRpc")
          .mockRejectedValue(new HostOnlineRpcTimeoutError());
        try {
          const initial = await stop(harness, ordinary.id);
          expect(initial.status, await initial.clone().text()).toBe(200);
        } finally {
          timeout.mockRestore();
        }
        const marker = readThreadRunState(harness.db, ordinary.id).stop;
        expect(marker).toMatchObject({ ackedAt: null, reason: "manual-stop" });
        expect(
          getAgentTeamExecutionStopByThread(harness.db, ordinary.id),
        ).toBeNull();
        const response = await stop(harness, ordinary.id);
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.json()).toMatchObject({ progress: "complete" });
        expect(readThreadRunState(harness.db, ordinary.id).stop).toEqual(
          marker,
        );
        expect(
          rpc.requests.filter(
            ({ command }) =>
              command.type === "thread.stop" &&
              command.threadId === ordinary.id,
          ),
        ).toHaveLength(1);
      } finally {
        rpc.unregister();
      }
    });
  });

  for (const changed of ["task", "request"] as const)
    it(`rejects a stale ${changed} generation written between route ownership hint and the cancellation transaction`, async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        const rpc = rpcFor(harness, data);
        try {
          const chief = bootstrapAgentTeamControllerGraph(
            harness.deps,
            data.args,
          );
          await admit(harness, data, rpc, chief.threadId, "chief-plan");
          const beforeTask = getAgentTeamTask(
            harness.db,
            data.accepted.task.id,
          )!;
          const beforeRequest = getAgentTeamRequest(
            harness.db,
            data.accepted.request.id,
          )!;
          const beforeStop = getAgentTeamExecutionStop(
            harness.db,
            chief.executionId,
          );
          const readOwner = ownership.getAgentTeamThreadOwner;
          let interleaved = false;
          let transactionOwnerRead = false;
          vi.spyOn(ownership, "getAgentTeamThreadOwner").mockImplementation(
            (db, threadId) => {
              const owner = readOwner(db, threadId);
              if (threadId === chief.threadId && !interleaved) {
                interleaved = true;
                if (changed === "task")
                  harness.db
                    .update(agentTeamTasks)
                    .set({ generation: beforeTask.generation + 1 })
                    .where(eq(agentTeamTasks.id, beforeTask.id))
                    .run();
                else
                  harness.db
                    .update(agentTeamRequests)
                    .set({ generation: beforeRequest.generation + 1 })
                    .where(eq(agentTeamRequests.id, beforeRequest.id))
                    .run();
              } else if (threadId === chief.threadId && db !== harness.db)
                transactionOwnerRead = true;
              return owner;
            },
          );
          const response = await stop(harness, chief.threadId);
          expect(response.status, await response.clone().text()).toBe(409);
          expect(interleaved).toBe(true);
          expect(transactionOwnerRead).toBe(true);
          expect(
            getAgentTeamTask(harness.db, data.accepted.task.id)?.status,
          ).toBe(beforeTask.status);
          expect(
            getAgentTeamRequest(harness.db, data.accepted.request.id)?.status,
          ).toBe(beforeRequest.status);
          expect(
            getAgentTeamExecutionStop(harness.db, chief.executionId),
          ).toEqual(beforeStop);
          expect(
            rpc.requests.filter(
              ({ command }) => command.type === "thread.stop",
            ),
          ).toEqual([]);
        } finally {
          rpc.unregister();
        }
      });
    });

  it("does not discard a mismatched explicit origin team Stop target when called on a graph controller", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data);
      try {
        const chief = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        await admit(harness, data, rpc, chief.threadId, "chief-plan");
        const response = await stop(harness, chief.threadId, {
          launchId: "another-origin-launch",
          requestId: data.accepted.request.id,
          requestGeneration: 0,
        });
        expect(response.status).toBe(404);
        expect(
          getAgentTeamTask(harness.db, data.accepted.task.id)?.generation,
        ).toBe(0);
        expect(
          getAgentTeamRequest(harness.db, data.accepted.request.id)?.generation,
        ).toBe(0);
        expect(
          rpc.requests.filter(({ command }) => command.type === "thread.stop"),
        ).toEqual([]);
        expect(getThread(harness.db, chief.threadId)?.status).toBe("active");
      } finally {
        rpc.unregister();
      }
    });
  });
});
