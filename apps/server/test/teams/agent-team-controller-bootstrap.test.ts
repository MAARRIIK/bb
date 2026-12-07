import * as teamResults from "../../src/services/teams/agent-team-results.js";
import * as threadCreateHelpers from "../../src/services/threads/thread-create-helpers.js";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceptAgentTeamRequestInTransaction,
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  agentTeamTasks,
  captureProviderAccountBindingInTransaction,
  getAgentTeamGraphScopeByRequest,
  getThread,
  providerAccountBindings,
  queuedTaskRuns,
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
import { stopAgentTeamTaskTree } from "../../src/services/teams/agent-team-stop.js";
import { agentTeamResultRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { idleThreadQueueSweep } from "../../src/services/threads/queued-message-dispatch.js";
import { listRunningThreadsWithIntendedHosts } from "../../src/services/threads/dispatch-attempt.js";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import type { PluginHookName } from "@get-bb/plugin-sdk";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  registerHostRpcResponder,
} from "../helpers/host-rpc.js";
import { internalAuthHeaders } from "../helpers/commands.js";
import {
  modelList,
  requireRegistration,
} from "../helpers/provider-model-catalogs.js";
import { seedEnvironment, seedProjectWithSource } from "../helpers/seed.js";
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
    id: "one-chief-fixture",
    projectId: data.thread.projectId,
    name: "One chief",
    revision: 1,
    entryRoleId: "chief",
    instructions: { rules: "TEAM_RULE", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 8, maxDepth: 3 },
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
  currentIdentity: () => ProviderCurrentAccountIdentity = () => identity,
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
            accountIdentity: currentIdentity(),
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
            accountIdentity: currentIdentity(),
            providerThreadId: "native-" + command.threadId,
          },
        };
      if (command.type === "turn.submit")
        return { ok: true, result: { trace: { spans: [] } } };
      if (command.type === "thread.stop")
        return { ok: true, result: { providerCheckpointId: null } };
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
  expectedDispatches = 1,
) {
  try {
    await expect
      .poll(
        () =>
          rpc.requests.filter(
            ({ command }) =>
              (command.type === "thread.start" || command.type === "turn.submit") &&
              command.threadId === threadId,
          ).length,
      )
      .toBe(expectedDispatches);
  } catch (error) {
    throw new Error(
      JSON.stringify(
        {
          thread: getThread(harness.db, threadId),
          warnings: data.warnings.mock.calls,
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

function enforceCapacityOne(harness: TestAppHarness) {
  const seen: { candidate: string; running: string[] }[] = [];
  const hooks: { [K in PluginHookName]: PluginHookRegistration<K>[] } = {
    "message.dispatch": [
      {
        pluginId: "controller-capacity-one",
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

describe("internal one-chief bootstrap and graph dispatch foundation", () => {
  it("runs one real chief planning input, yields to D then resumes the same chief review at global capacity1", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data);
      const seen = enforceCapacityOne(harness);
      try {
        const chief = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        expect(
          bootstrapAgentTeamControllerGraph(harness.deps, data.args),
        ).toMatchObject({ ...chief, replayed: true });
        await admit(harness, data, rpc, chief.threadId, "chief-plan");
        expect(requests(harness, chief.threadId)).toHaveLength(1);
        expect(requests(harness, chief.threadId)[0]?.input).toEqual(data.input);
        expect(requests(harness, chief.threadId)[0]?.input).not.toEqual(
          data.sourceInput,
        );
        const dispatched = parsedDispatch(
          await tool(
            harness,
            data,
            chief.threadId,
            "graph_dispatch",
            {
              edgeId: "dispatch-D",
              prompt: "Implement the accepted objective",
            },
            "dispatch-call",
          ),
        );
        for (const callId of ["dispatch-call", "transport-retry-call"])
          expect(
            parsedDispatch(
              await tool(
                harness,
                data,
                chief.threadId,
                "graph_dispatch",
                {
                  edgeId: "dispatch-D",
                  prompt: "Implement the accepted objective",
                },
                callId,
              ),
            ),
          ).toMatchObject({ ...dispatched, replayed: true });
        expect(
          (
            await tool(
              harness,
              data,
              chief.threadId,
              "graph_dispatch",
              { edgeId: "dispatch-D", prompt: "Changed logical payload" },
              "different-call",
            )
          ).success,
        ).toBe(false);
        expect(
          (
            await tool(
              harness,
              data,
              chief.threadId,
              "managed_delegate",
              { roleId: "developer", prompt: "Duplicate producer" },
              "forbidden-manual",
            )
          ).success,
        ).toBe(false);
        for (const [name, input] of [
          ["managed_yield", { awaitedTaskIds: [dispatched.taskId] }],
          [
            "managed_verify",
            {
              resultId: "not-a-stage-review-arrival",
              verdict: "accepted",
              evidence: {
                summary: "Planning input cannot approve",
                references: ["planning"],
              },
            },
          ],
        ] as const)
          expect(
            (
              await tool(
                harness,
                data,
                chief.threadId,
                name,
                input,
                "forbidden-" + name,
              )
            ).success,
          ).toBe(false);
        const dormant = harness.db
          .select()
          .from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, dispatched.decisionId))
          .get()!;
        expect(dormant).toMatchObject({
          capacityState: "dormant",
          targetTaskId: dispatched.taskId,
        });
        expect(getThread(harness.db, dormant.targetThreadId)).toBeNull();
        await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        expect(getThread(harness.db, dormant.targetThreadId)).toBeNull();
        noRootResult(harness, data);
        await finish(harness, data, chief.threadId, "chief-plan");
        await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        await admit(harness, data, rpc, dormant.targetThreadId, "D-turn");
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(2);
        expect(harness.db.select().from(agentTeamTasks).all()).toHaveLength(2);
        expect(
          harness.db.select().from(agentTeamGraphScopes).all(),
        ).toHaveLength(1);
        expect(requests(harness, chief.threadId)).toHaveLength(1);
        const started = rpc.requests.find(
          ({ command }) =>
            command.type === "thread.start" &&
            command.threadId === dormant.targetThreadId,
        )?.command;
        if (started?.type !== "thread.start")
          throw new Error("Expected actual D start");
        expect(started.accountBinding).toMatchObject({
          bindingId: data.binding.id,
        });
        expect(started.instructions).toContain("PROMPT_developer");
        expect(started.instructions).toContain("RULE_chief");
        expect(started.instructions).not.toContain("PROMPT_chief");
        expect(
          (
            await tool(
              harness,
              data,
              dormant.targetThreadId,
              "graph_dispatch",
              {
                edgeId: "dispatch-D",
                prompt: "Worker cannot command the root graph",
              },
              "forbidden-stage-dispatch",
              "D-turn",
            )
          ).success,
        ).toBe(false);
        expect(seen.length).toBeGreaterThanOrEqual(2);
        expect(
          seen.every(
            (entry) =>
              entry.running.length <= 1 &&
              !entry.running.includes(data.thread.id),
          ),
        ).toBe(true);
        noRootResult(harness, data);
        await finish(
          harness,
          data,
          dormant.targetThreadId,
          "D-turn",
          "Raw D report remains unverified",
        );
        await agentTeamResultRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        const rawResult = harness.db
          .select()
          .from(agentTeamTaskResults)
          .where(eq(agentTeamTaskResults.taskId, dispatched.taskId))
          .get();
        expect(rawResult).toMatchObject({
          output: "Raw D report remains unverified",
          verdict: "unverified",
        });
        if (rawResult === undefined) throw new Error("Expected D raw report");
        const reviewDecisions = harness.db
          .select()
          .from(agentTeamGraphDecisions)
          .all()
          .filter((decision) => decision.kind === "review");
        expect(reviewDecisions).toMatchObject([
          {
            state: "bound",
            capacityState: "held",
            targetKind: "control",
            targetThreadId: chief.threadId,
            sourceResultId: rawResult.id,
          },
        ]);
        expect(reviewDecisions).toHaveLength(1);
        await admit(harness, data, rpc, chief.threadId, "chief-review", 2);
        expect(requests(harness, chief.threadId)).toHaveLength(2);
        expect(
          listRunningThreadsWithIntendedHosts(harness.deps).map((row) => row.id),
        ).toEqual([chief.threadId]);
        noRootResult(harness, data);
        await finish(
          harness,
          data,
          chief.threadId,
          "chief-review",
          "Unverified review output cannot finalize the root report",
        );
        await agentTeamResultRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        expect(
          harness.db
            .select()
            .from(agentTeamGraphDecisions)
            .all()
            .every((decision) => decision.capacityState === "released"),
        ).toBe(true);
        expect(listRunningThreadsWithIntendedHosts(harness.deps)).toEqual([]);
        await agentTeamResultRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        expect(harness.db.select().from(agentTeamTaskResults).all()).toEqual([
          rawResult,
        ]);
        expect(
          harness.db
            .select()
            .from(agentTeamGraphDecisions)
            .all()
            .filter((decision) => decision.kind === "review")
            .map((decision) => decision.id),
        ).toEqual(reviewDecisions.map((decision) => decision.id));
        const ordinaryProject = seedProjectWithSource(harness.deps, {
          hostId: data.host.id,
          path: "/tmp/controller-unrelated-project",
        }).project;
        const ordinaryEnvironment = seedEnvironment(harness.deps, {
          hostId: data.host.id,
          projectId: ordinaryProject.id,
          path: "/tmp/controller-unrelated-environment",
        });
        const unrelated = await createThreadFromRequest(harness.deps, {
          projectId: ordinaryProject.id,
          environment: { type: "reuse", environmentId: ordinaryEnvironment.id },
          providerId: "codex",
          accountBindingId: data.binding.id,
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "accept-edits",
          input: textInput(
            "Unrelated ordinary inference after D transport release",
          ),
          origin: null,
          startedOnBehalfOf: null,
        });
        await admit(harness, data, rpc, unrelated.id, "unrelated-turn");
        expect(
          listRunningThreadsWithIntendedHosts(harness.deps).map(
            (row) => row.id,
          ),
        ).toEqual([unrelated.id]);
        await finish(
          harness,
          data,
          unrelated.id,
          "unrelated-turn",
          "Ordinary result",
        );
        expect(
          getAgentTeamGraphScopeByRequest(harness.db, {
            requestId: data.accepted.request.id,
            requestGeneration: data.accepted.request.generation,
          }),
        ).toMatchObject({ phase: "blocked" });
        expect(requests(harness, chief.threadId)).toHaveLength(2);
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(2);
        noRootResult(harness, data);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("recovers a terminal chief slot after missed event reconciliation while a revoked D stays dormant and unrelated work enters at capacity1", async () => {
    await withTestHarness(async (harness) => {
      const stageIdentity: ProviderCurrentAccountIdentity = {
        ...identity,
        profile: { kind: "current", fingerprint: "d".repeat(64) },
        account: { id: "revoked-stage", userId: "stage-owner" },
      };
      const data = fixture(harness, stageIdentity);
      let currentIdentity = identity;
      const rpc = rpcFor(harness, data, () => currentIdentity);
      const seen = enforceCapacityOne(harness);
      try {
        const chief = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        await admit(harness, data, rpc, chief.threadId, "chief-plan");
        const dispatched = parsedDispatch(
          await tool(
            harness,
            data,
            chief.threadId,
            "graph_dispatch",
            {
              edgeId: "dispatch-D",
              prompt: "Persisted command before a reconciliation crash",
            },
            "crash-dispatch",
          ),
        );
        const dormant = harness.db
          .select()
          .from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, dispatched.decisionId))
          .get()!;
        const missed = vi
          .spyOn(teamResults, "reconcileAgentTeamThreadInTransaction")
          .mockReturnValue([]);
        try {
          await finish(harness, data, chief.threadId, "chief-plan");
          expect(missed).toHaveBeenCalled();
        } finally {
          missed.mockRestore();
        }
        expect(getThread(harness.db, chief.threadId)).toMatchObject({
          status: "idle",
        });
        expect(
          harness.db
            .select()
            .from(queuedTaskRuns)
            .where(eq(queuedTaskRuns.threadId, chief.threadId))
            .get(),
        ).toMatchObject({ state: "succeeded", turnId: "chief-plan" });
        expect(
          listRunningThreadsWithIntendedHosts(harness.deps).map(
            (row) => row.id,
          ),
        ).toEqual([chief.threadId]);
        harness.db
          .update(providerAccountBindings)
          .set({ revokedAt: Date.now() })
          .where(eq(providerAccountBindings.id, data.stageBinding.id))
          .run();
        expect(data.stageBinding.id).not.toBe(data.binding.id);
        await agentTeamResultRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        expect(listRunningThreadsWithIntendedHosts(harness.deps)).toEqual([]);
        expect(getThread(harness.db, dormant.targetThreadId)).toBeNull();
        expect(
          harness.db
            .select()
            .from(agentTeamGraphDecisions)
            .where(eq(agentTeamGraphDecisions.id, dispatched.decisionId))
            .get(),
        ).toMatchObject({ state: "reserved", capacityState: "dormant" });
        expect(harness.db.select().from(agentTeamTaskResults).all()).toEqual(
          [],
        );
        noRootResult(harness, data);
        currentIdentity = {
          ...identity,
          profile: { kind: "current", fingerprint: "f".repeat(64) },
          account: { id: "unrelated-fresh-account", userId: "unrelated-owner" },
        };
        const ordinaryBinding = harness.db.transaction((tx) =>
          captureProviderAccountBindingInTransaction(tx, {
            hostId: data.host.id,
            providerId: "codex",
            identity: currentIdentity,
          }),
        ).binding;
        expect(ordinaryBinding.id).not.toBe(data.stageBinding.id);
        const ordinaryProject = seedProjectWithSource(harness.deps, {
          hostId: data.host.id,
          path: "/tmp/controller-crash-unrelated-project",
        }).project;
        const ordinaryEnvironment = seedEnvironment(harness.deps, {
          hostId: data.host.id,
          projectId: ordinaryProject.id,
          path: "/tmp/controller-crash-unrelated-environment",
        });
        const unrelated = await createThreadFromRequest(harness.deps, {
          projectId: ordinaryProject.id,
          environment: { type: "reuse", environmentId: ordinaryEnvironment.id },
          providerId: "codex",
          accountBindingId: ordinaryBinding.id,
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "accept-edits",
          input: textInput("Unrelated work after recovered chief slot"),
          origin: null,
          startedOnBehalfOf: null,
        });
        await admit(harness, data, rpc, unrelated.id, "unrelated-turn");
        expect(
          listRunningThreadsWithIntendedHosts(harness.deps).map(
            (row) => row.id,
          ),
        ).toEqual([unrelated.id]);
        expect(
          seen.find((entry) => entry.candidate === unrelated.id)?.running,
        ).toEqual([]);
        await finish(
          harness,
          data,
          unrelated.id,
          "unrelated-turn",
          "Unrelated result",
        );
        expect(requests(harness, chief.threadId)).toHaveLength(1);
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        expect(harness.db.select().from(agentTeamTaskResults).all()).toEqual(
          [],
        );
        expect(getThread(harness.db, dormant.targetThreadId)).toBeNull();
        noRootResult(harness, data);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("rolls back a losing controller record when another bootstrap wins after preflight but before final creation", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data);
      const createRecord = threadCreateHelpers.createThreadRecord;
      let winner:
        | ReturnType<typeof bootstrapAgentTeamControllerGraph>
        | undefined;
      const interleaving = vi
        .spyOn(threadCreateHelpers, "createThreadRecord")
        .mockImplementation((deps, args) => {
          interleaving.mockRestore();
          winner = bootstrapAgentTeamControllerGraph(harness.deps, data.args);
          return createRecord(deps, args);
        });
      try {
        const replay = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        expect(
          harness.db
            .select()
            .from(threads)
            .where(eq(threads.parentThreadId, data.thread.id))
            .all(),
        ).toHaveLength(1);
        expect(replay.replayed).toBe(true);
        expect(winner).toMatchObject({ ...replay, replayed: false });
        expect(
          harness.db.select().from(agentTeamGraphScopes).all(),
        ).toHaveLength(1);
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        await admit(harness, data, rpc, replay.threadId, "chief-plan");
        expect(requests(harness, replay.threadId)).toHaveLength(1);
        noRootResult(harness, data);
      } finally {
        interleaving.mockRestore();
        rpc.unregister();
      }
    });
  });

  it("blocks a chief terminal without a graph disposition instead of recording or delivering a root report", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data);
      try {
        const chief = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        await admit(harness, data, rpc, chief.threadId, "chief-plan");
        await finish(harness, data, chief.threadId, "chief-plan");
        await agentTeamResultRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        await agentTeamResultRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        expect(
          getAgentTeamGraphScopeByRequest(harness.db, {
            requestId: data.accepted.request.id,
            requestGeneration: data.accepted.request.generation,
          }),
        ).toMatchObject({ phase: "blocked" });
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        expect(requests(harness, chief.threadId)).toHaveLength(1);
        noRootResult(harness, data);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("cancels the dormant graph child on real request Stop and does not reopen it from a late chief terminal", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data);
      try {
        const chief = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        await admit(harness, data, rpc, chief.threadId, "chief-plan");
        const dispatched = parsedDispatch(
          await tool(
            harness,
            data,
            chief.threadId,
            "graph_dispatch",
            { edgeId: "dispatch-D", prompt: "Pending work" },
            "stop-dispatch",
          ),
        );
        const stopped = await stopAgentTeamTaskTree(harness.deps, {
          taskId: data.accepted.task.id,
          expectedGeneration: data.accepted.task.generation,
        });
        expect(stopped.taskIds).toEqual(
          expect.arrayContaining([data.accepted.task.id, dispatched.taskId]),
        );
        expect(stopped.executions).toEqual([
          expect.objectContaining({
            executionId: chief.executionId,
            threadId: chief.threadId,
            status: "settled",
            outcome: "runtime-ack",
          }),
        ]);
        expect(
          rpc.requests.filter(
            ({ command }) =>
              command.type === "thread.stop" &&
              command.threadId === chief.threadId,
          ),
        ).toHaveLength(1);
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
        expect(decision).toMatchObject({
          state: "cancelled",
          capacityState: "released",
        });
        expect(getThread(harness.db, decision.targetThreadId)).toBeNull();
        expect(
          getAgentTeamGraphScopeByRequest(harness.db, {
            requestId: data.accepted.request.id,
            requestGeneration: data.accepted.request.generation,
          }),
        ).toMatchObject({ phase: "closed" });
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        noRootResult(harness, data);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("recovers a committed bootstrap through the existing queue sweep after a lost notification without another chief execution or source input", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = rpcFor(harness, data);
      const notify = harness.hub.notifyThread.bind(harness.hub);
      const failedNotification = vi
        .spyOn(harness.hub, "notifyThread")
        .mockImplementation((threadId, changes, metadata) => {
          if (changes.includes("queue-changed"))
            throw new Error("Synthetic postcommit notification loss");
          notify(threadId, changes, metadata);
        });
      try {
        expect(() =>
          bootstrapAgentTeamControllerGraph(harness.deps, data.args),
        ).toThrow("Synthetic postcommit notification loss");
        failedNotification.mockRestore();
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        const scope = getAgentTeamGraphScopeByRequest(harness.db, {
          requestId: data.accepted.request.id,
          requestGeneration: data.accepted.request.generation,
        });
        if (scope === null)
          throw new Error("Expected committed controller owner");
        await idleThreadQueueSweep(harness.deps).run(harness.deps, Date.now());
        const replay = bootstrapAgentTeamControllerGraph(
          harness.deps,
          data.args,
        );
        expect(replay).toMatchObject({
          threadId: scope.controlThreadId,
          replayed: true,
        });
        await admit(harness, data, rpc, scope.controlThreadId, "chief-plan");
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        expect(requests(harness, replay.threadId)).toHaveLength(1);
        expect(requests(harness, replay.threadId)[0]?.input).toEqual(
          data.input,
        );
        noRootResult(harness, data);
      } finally {
        failedNotification.mockRestore();
        rpc.unregister();
      }
    });
  });
});
