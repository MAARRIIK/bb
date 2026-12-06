import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  MessageDispatchHookContext,
  PluginHookName,
} from "@get-bb/plugin-sdk";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import {
  admitPreparedAgentTeamChatGroupInTransaction,
  agentTeamChatLaunches,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  cancelAgentTeamTaskTree,
  captureAgentTeamChatIntentInTransaction,
  captureProviderAccountBindingInTransaction,
  claimPendingAgentTeamChatPreparationInTransaction,
  claimQueuedThreadMessageGroup,
  closeAgentTeamChatLaunchInTransaction,
  createConnection,
  createQueuedThreadMessage,
  createThread,
  getActiveAgentTeamChatLaunchForOrigin,
  getAgentTeamExecutionByTask,
  firstUnmetQueuedTaskDependency,
  getPublicThreadMessageMutationReplay,
  reserveProviderThreadMessageMutationInTransaction,
  listQueuedThreadMessages,
  completeAgentTeamChatPreparationInTransaction,
  enqueueAgentTeamContinuationInTransaction,
  finishAgentTeamChatQueuePreparationInTransaction,
  getAgentTeamManagedInputByQueue,
  getAgentTeamChatLaunch,
  getAgentTeamExecutionStop,
  getAgentTeamRequest,
  getAgentTeamTask,
  getAgentTeamChatIntent,
  getThread,
  getQueuedThreadMessage,
  listQueuedTaskRunsByIds,
  projectAgentTeamBindings,
  requestThreadPurge,
  recordManagedYieldInTransaction,
  reserveAgentTeamChildTaskInTransaction,
  resolveAgentTeamRoleAccountBindings,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  settleAgentTeamExecutionStopInTransaction,
  settleAgentTeamChatLaunchInTransaction,
  threads,
  threadMessageMutations,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  agentTeamDefinitionSchema,
  jsonObjectSchema,
  type PromptInput,
  agentTeamChatStatusEventDataSchema,
  threadScope,
  turnRequestEventDataSchema,
  turnScope,
  type ProviderCurrentAccountIdentity,
  type ThreadEvent,
} from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import {
  agentTeamChatLaunchRecoverySweep,
  startAgentTeamRequest,
} from "../../src/services/teams/agent-team-launch.js";
import { threadPurgeSweep } from "../../src/services/threads/thread-purge.js";
import { stopAgentTeamTaskTree } from "../../src/services/teams/agent-team-stop.js";
import {
  executeAgentTeamOperation,
  verifyAgentTeamResultForOwner,
} from "../../src/services/teams/agent-team-operations.js";
import { reconcileAgentTeamChatLaunch } from "../../src/services/teams/agent-team-chat-lifecycle.js";
import { sendNextQueuedMessageIfPresent } from "../../src/services/threads/queued-messages.js";
import { attemptDispatch } from "../../src/services/threads/dispatch-attempt.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { internalAuthHeaders } from "../helpers/commands.js";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  registerHostRpcResponder,
} from "../helpers/host-rpc.js";
import {
  modelList,
  requireRegistration,
} from "../helpers/provider-model-catalogs.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

type TeamHookRegistry = { [K in PluginHookName]: PluginHookRegistration<K>[] };

function installTeamHooks(
  registrations: PluginHookRegistration<"message.dispatch">[],
) {
  const registry: TeamHookRegistry = { "message.dispatch": registrations };
  setPluginHookProvider({
    listHooks: (hook) => registry[hook],
    invokeHook: (_registration, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: 10_000,
  });
}

afterEach(() => {
  setPluginHookProvider(undefined);
  vi.useRealTimers();
});

const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "b".repeat(64) },
  account: { id: "frozen-owner", userId: "user" },
};

function preparedFixture(harness: TestAppHarness) {
  requireRegistration(
    harness,
    "codex",
  ).info.maintenance.experimental_currentAccount = true;
  const data = seedProviderTransitionInput(harness);
  const binding = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: data.host.id,
      providerId: "codex",
      identity,
    }),
  ).binding;
  const definition = agentTeamDefinitionSchema.parse({
    id: "chat-launch-team",
    name: "Frozen team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Frozen team rule", revision: 0 },
    limits: { maxConcurrentExecutions: 2, maxTasks: 3, maxDepth: 1 },
    roles: ["lead", "worker"].map((id) => ({
      id,
      name: id,
      kind: id === "lead" ? "orchestrator" : "worker",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      accountBindingId: binding.id,
      instructions: {
        systemPrompt: id,
        rules: "Frozen role rule",
        revision: 0,
      },
      delegation: {
        enabled: id === "lead",
        allowedRoleIds: id === "lead" ? ["worker"] : [],
        maxChildren: id === "lead" ? 2 : 0,
        maxConcurrentChildren: id === "lead" ? 1 : 0,
      },
    })),
    edges: [],
  });
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  const captured = harness.db.transaction((tx) =>
    captureAgentTeamChatIntentInTransaction(tx, {
      identity: { operation: "send", clientMutationId: "chat-launch-mutation" },
      projectId: data.thread.projectId,
      originThreadId: data.thread.id,
      clientMessageId: "chat-launch-message",
      source: {
        input: textInput("Visible objective"),
        deliveryMode: "queue",
        sendAt: null,
        dependsOnQueuedMessageIds: [],
        clientLanguage: "ru",
        permissionCeiling: "accept-edits",
        serviceTier: "fast",
        requestedEnvironmentIntent: null,
      },
      route: {
        snapshot: definition,
        roleAccountBindings: resolveAgentTeamRoleAccountBindings(harness.db, {
          definition,
          hostId: data.host.id,
        }),
        originHostId: data.host.id,
        originEnvironmentIntent: {
          type: "reuse",
          environmentId: data.environment.id,
        },
      },
      now: Date.now(),
    }),
  );
  if (captured.kind !== "created")
    throw new Error("Expected a captured request");
  const claim = harness.db.transaction((tx) =>
    claimPendingAgentTeamChatPreparationInTransaction(tx, {
      intentId: captured.intent.id,
      expectedGeneration: 0,
      claimToken: "chat-launch-preparation",
      now: Date.now(),
      leaseUntil: Date.now() + 60_000,
    }),
  );
  if (claim.kind !== "claimed") throw new Error("Expected a preparation claim");
  const prepared = harness.db.transaction((tx) =>
    completeAgentTeamChatPreparationInTransaction(tx, {
      intentId: captured.intent.id,
      generation: claim.claim.generation,
      claimToken: claim.claim.claimToken,
      outcome: {
        kind: "prepared",
        executionInput: [
          ...captured.intent.sourceInput,
          {
            type: "text",
            text: "Frozen private context",
            mentions: [],
            visibility: "agent-only",
          },
        ],
      },
      now: Date.now(),
    }),
  );
  if (prepared.kind !== "prepared") throw new Error("Expected prepared input");
  harness.db.transaction((tx) =>
    finishAgentTeamChatQueuePreparationInTransaction(tx, prepared.intent),
  );
  return { ...data, binding, definition, captured, prepared };
}

function fixture(harness: TestAppHarness) {
  const data = preparedFixture(harness);
  const { captured } = data;
  const claimed = claimQueuedThreadMessageGroup(
    harness.db,
    harness.hub,
    captured.queuedMessage.id,
    { kind: "explicit-send" },
  );
  if (claimed === null) throw new Error("Expected a queue claim");
  const admitted = harness.db.transaction((tx) =>
    admitPreparedAgentTeamChatGroupInTransaction(tx, {
      originThreadId: data.thread.id,
      claimed,
      policy: "explicit-send",
      daemonSessionId: data.session.id,
      now: Date.now(),
    }),
  );
  if (admitted.kind !== "admitted")
    throw new Error(`Expected admission: ${JSON.stringify(admitted)}`);
  return { ...data, admitted };
}

type Fixture = ReturnType<typeof preparedFixture>;

function respond(
  harness: TestAppHarness,
  data: Fixture,
  beforeModels?: () => void | Promise<void>,
  beforeStop?: (threadId: string) => Promise<void>,
) {
  return registerHostRpcResponder(harness, {
    hostId: data.host.id,
    sessionId: data.session.id,
    handle: async ({ command }) => {
      if (command.type === "provider.list_models") {
        await beforeModels?.();
        return {
          ok: true,
          result: {
            accountIdentity: identity,
            models: modelList("gpt-5"),
            selectedOnlyModels: [],
          },
        };
      }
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
      if (command.type === "thread.stop") {
        await beforeStop?.(command.threadId);
        return { ok: true, result: { providerCheckpointId: null } };
      }
      throw new Error(`Unexpected RPC ${command.type}`);
    },
  });
}

function requests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}

function statuses(harness: TestAppHarness, originThreadId: string) {
  return listEvents(harness.db, { threadId: originThreadId })
    .filter((event) => event.type === "system/team/status")
    .map((event) =>
      agentTeamChatStatusEventDataSchema.parse(JSON.parse(event.data)),
    );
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

async function startTurn(
  harness: TestAppHarness,
  data: Fixture,
  threadId: string,
  turnId: string,
) {
  await runQueuedMessageDispatch(harness.deps, {
    kind: "thread-ready",
    threadId,
  });
  await expect.poll(() => requests(harness, threadId).length).toBe(1);
  const providerThreadId = "native-" + threadId;
  const requestId = requests(harness, threadId)[0]!.requestId;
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
      clientRequestId: requestId,
    },
  ]);
}

async function completeRoot(
  harness: TestAppHarness,
  data: Fixture,
  threadId: string,
) {
  const providerThreadId = "native-" + threadId;
  await post(harness, data, threadId, [
    {
      type: "item/completed",
      threadId,
      providerThreadId,
      scope: turnScope("root-report"),
      item: {
        type: "agentMessage",
        id: "root-message",
        text: "Final frozen report",
      },
    },
    {
      type: "turn/completed",
      threadId,
      providerThreadId,
      scope: turnScope("root-report"),
      status: "completed",
    },
  ]);
}

async function finishRoot(
  harness: TestAppHarness,
  data: Fixture,
  threadId: string,
) {
  await startTurn(harness, data, threadId, "root-report");
  await completeRoot(harness, data, threadId);
}

function sdk(harness: TestAppHarness) {
  return createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (input, init) => harness.app.fetch(new Request(input, init)),
    }),
  });
}

function activeExecution(harness: TestAppHarness, originThreadId: string) {
  const launch = getActiveAgentTeamChatLaunchForOrigin(
    harness.db,
    originThreadId,
  );
  if (launch === null) throw new Error("Expected an admitted team launch");
  const execution = getAgentTeamExecutionByTask(harness.db, launch.rootTaskId);
  if (execution === null)
    throw new Error("Expected the managed root execution");
  return { launch, execution };
}

function reserveNativeMutation(
  harness: TestAppHarness,
  thread: NonNullable<ReturnType<typeof getThread>>,
  input: PromptInput[],
  suffix: string,
) {
  const payload = {
    input,
    mode: "auto" as const,
    model: "gpt-5",
    reasoningLevel: "medium" as const,
    serviceTier: "default",
    permissionMode: "accept-edits" as const,
  };
  const identity = {
    operation: "send" as const,
    projectId: thread.projectId,
    originThreadId: thread.id,
    clientMutationId: "native_mutation_" + suffix,
    clientMessageId: "native_message_" + suffix,
    requestIdentity: jsonObjectSchema.parse(payload),
  };
  const reserved = harness.db.transaction((tx) =>
    reserveProviderThreadMessageMutationInTransaction(tx, {
      ...identity,
      now: Date.now(),
      leaseUntil: Date.now() + 60_000,
    }),
  );
  if (reserved.kind !== "reserved")
    throw new Error("Expected a native reservation");
  const dispatch = async () =>
    attemptDispatch(harness.deps, {
      mutationClaim: reserved.claim,
      thread,
      payload,
      source: { kind: "inline" },
      queuePayload: { kind: "inline" },
      pluginSubmission: null,
      systemNotice: null,
      origin: null,
      originPluginId: null,
      startedOnBehalfOf: null,
      trigger: "user",
    });
  return { identity, reserved, payload, dispatch };
}

describe("admitted frozen team launch integration", () => {
  it("returns typed HTTP uncertainty after an awaited native lease expiry and replays it without another RPC after team rebinding", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const data = preparedFixture(harness);
      harness.db
        .delete(projectAgentTeamBindings)
        .where(eq(projectAgentTeamBindings.projectId, data.thread.projectId))
        .run();
      const thread = createThread(harness.db, harness.hub, {
        projectId: data.thread.projectId,
        environmentId: data.environment.id,
        providerId: "codex",
        status: "idle",
      });
      const rpc = respond(harness, data);
      let hookCalls = 0;
      installTeamHooks([
        {
          pluginId: "public-native-lease",
          handler: async () => {
            hookCalls++;
            await Promise.resolve();
            vi.advanceTimersByTime(300_001);
            return { action: "proceed" };
          },
        },
      ]);
      const api = sdk(harness);
      const args = {
        threadId: thread.id,
        clientMutationId: "public_expired_mutation",
        clientMessageId: "public_expired_message",
        input: textInput("Public expired provider request"),
        mode: "auto" as const,
        model: "gpt-5",
        permissionMode: "accept-edits" as const,
        reasoningLevel: "medium" as const,
        serviceTier: "default",
      };
      await expect(api.threads.send(args)).rejects.toMatchObject({
        status: 409,
        body: { code: "message_submission_uncertain" },
      });
      expect(hookCalls).toBe(1);
      const requestsBeforeReplay = rpc.requests.length;
      const receipt = harness.db
        .select()
        .from(threadMessageMutations)
        .where(
          eq(threadMessageMutations.clientMutationId, args.clientMutationId),
        )
        .get()!;
      expect(receipt).toMatchObject({
        targetKind: "provider",
        reservationState: "uncertain",
        nativeRequestId: null,
        queuedMessageId: null,
      });
      setProjectAgentTeam(harness.db, {
        projectId: data.thread.projectId,
        teamId: data.definition.id,
        expectedRevision: null,
      });
      await expect(api.threads.send(args)).rejects.toMatchObject({
        status: 409,
        body: { code: "message_submission_uncertain" },
      });
      expect(hookCalls).toBe(1);
      expect(rpc.requests).toHaveLength(requestsBeforeReplay);
      expect(
        rpc.requests.filter(
          ({ command }) =>
            command.type === "thread.start" || command.type === "turn.submit",
        ),
      ).toEqual([]);
      expect(requests(harness, thread.id)).toEqual([]);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(harness.db.select().from(agentTeamChatLaunches).all()).toEqual([]);
    });
  });

  it("rolls back native canonical append and admission when the identity expires inside the same transaction", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const data = preparedFixture(harness);
      const thread = createThread(harness.db, harness.hub, {
        projectId: data.thread.projectId,
        environmentId: data.environment.id,
        providerId: "codex",
        status: "idle",
      });
      const rpc = respond(harness, data);
      const native = reserveNativeMutation(
        harness,
        thread,
        textInput("Atomic receipt rollback"),
        "rollback",
      );
      await expect(
        attemptDispatch(harness.deps, {
          mutationClaim: native.reserved.claim,
          thread,
          payload: native.payload,
          source: {
            kind: "operation",
            environment: data.environment,
            beforeAppendInTransaction: () => {
              vi.advanceTimersByTime(60_001);
            },
          },
          queuePayload: { kind: "inline" },
          pluginSubmission: null,
          systemNotice: null,
          origin: null,
          originPluginId: null,
          startedOnBehalfOf: null,
          trigger: "user",
        }),
      ).rejects.toThrow("no longer owned");
      expect(requests(harness, thread.id)).toEqual([]);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      expect(
        rpc.requests.filter(
          ({ command }) =>
            command.type === "thread.start" || command.type === "turn.submit",
        ),
      ).toEqual([]);
      expect(
        getPublicThreadMessageMutationReplay(harness.db, {
          ...native.identity,
          now: Date.now(),
        })?.kind,
      ).toBe("uncertain");
    });
  });

  it("replays a public SDK native send after team rebinding without another provider request or team launch", async () => {
    await withTestHarness(async (harness) => {
      const data = preparedFixture(harness);
      harness.db
        .delete(projectAgentTeamBindings)
        .where(eq(projectAgentTeamBindings.projectId, data.thread.projectId))
        .run();
      const thread = createThread(harness.db, harness.hub, {
        projectId: data.thread.projectId,
        environmentId: data.environment.id,
        providerId: "codex",
        status: "idle",
      });
      const rpc = respond(harness, data);
      const api = sdk(harness);
      const args = {
        threadId: thread.id,
        clientMutationId: "public_native_mutation",
        clientMessageId: "public_native_message",
        input: textInput("Public stable provider message"),
        mode: "auto" as const,
        model: "gpt-5",
        reasoningLevel: "medium" as const,
        permissionMode: "accept-edits" as const,
        serviceTier: "default",
      };
      const first = await api.threads.send(args);
      expect(first).toMatchObject({ delivery: "sent" });
      expect(requests(harness, thread.id)).toHaveLength(1);
      const receipt = harness.db
        .select()
        .from(threadMessageMutations)
        .where(
          eq(threadMessageMutations.clientMutationId, args.clientMutationId),
        )
        .get()!;
      expect(receipt).toMatchObject({
        targetKind: "provider",
        reservationState: "committed",
        nativeRequestId: requests(harness, thread.id)[0]!.requestId,
        queuedMessageId: null,
      });
      setProjectAgentTeam(harness.db, {
        projectId: data.thread.projectId,
        teamId: data.definition.id,
        expectedRevision: null,
      });
      expect(await api.threads.send(args)).toEqual(first);
      await expect(
        api.threads.send({
          ...args,
          input: textInput("Changed stable provider message"),
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(requests(harness, thread.id)).toHaveLength(1);
      expect(harness.db.select().from(agentTeamChatLaunches).all()).toEqual([]);
      expect(
        listEvents(harness.db, { threadId: thread.id }).filter(
          (event) => event.type === "client/team/requested",
        ),
      ).toEqual([]);
      expect(JSON.stringify(rpc.requests)).not.toContain(
        receipt.reservationClaimToken!,
      );
    });
  });

  it("commits a stable native receipt with the real canonical request and keeps its private claim out of host commands", async () => {
    await withTestHarness(async (harness) => {
      const data = preparedFixture(harness);
      const thread = createThread(harness.db, harness.hub, {
        projectId: data.thread.projectId,
        environmentId: data.environment.id,
        providerId: "codex",
        status: "idle",
      });
      const rpc = respond(harness, data);
      const native = reserveNativeMutation(
        harness,
        thread,
        textInput("Stable native send"),
        "ready",
      );
      expect((await native.dispatch()).kind).toBe("dispatched");
      const request = requests(harness, thread.id)[0]!;
      expect(request.input).toEqual(textInput("Stable native send"));
      const replay = getPublicThreadMessageMutationReplay(harness.db, {
        ...native.identity,
        now: Date.now(),
      });
      expect(replay).toMatchObject({
        kind: "replayed",
        mutation: {
          reservationState: "committed",
          nativeRequestId: request.requestId,
          queuedMessageId: null,
          targetKind: "provider",
        },
      });
      await expect(native.dispatch()).rejects.toThrow();
      expect(requests(harness, thread.id)).toHaveLength(1);
      expect(JSON.stringify(rpc.requests)).not.toContain(
        native.reserved.claim.claimToken,
      );
      expect(JSON.stringify(rpc.requests)).not.toContain("mutationClaim");
    });
  });

  it("commits a stable provider queue receipt in the same core wait that keeps it behind an active team launch", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      respond(harness, data);
      const native = reserveNativeMutation(
        harness,
        data.thread,
        textInput("Stable provider wait"),
        "queue",
      );
      const outcome = await native.dispatch();
      if (outcome.kind !== "queued")
        throw new Error("Expected the active team gate to queue provider work");
      expect(outcome.entry.waitingOn).toEqual({
        kind: "team-busy",
        launchId: data.admitted.launch.id,
      });
      expect(
        getPublicThreadMessageMutationReplay(harness.db, {
          ...native.identity,
          now: Date.now(),
        }),
      ).toMatchObject({
        kind: "replayed",
        mutation: {
          reservationState: "committed",
          nativeRequestId: null,
          queuedMessageId: outcome.entry.id,
        },
        queuedMessage: { id: outcome.entry.id, targetKind: "provider" },
      });
      await expect(native.dispatch()).rejects.toThrow();
      expect(listQueuedThreadMessages(harness.db, data.thread.id)).toHaveLength(
        1,
      );
      expect(requests(harness, data.thread.id)).toEqual([]);
    });
  });

  it("fences an expired native claim after an awaited hook before it can append or queue work", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const data = preparedFixture(harness);
      const thread = createThread(harness.db, harness.hub, {
        projectId: data.thread.projectId,
        environmentId: data.environment.id,
        providerId: "codex",
        status: "idle",
      });
      respond(harness, data);
      const native = reserveNativeMutation(
        harness,
        thread,
        textInput("Must be fenced"),
        "expired",
      );
      let passedHook = false;
      installTeamHooks([
        {
          pluginId: "native-lease",
          handler: async () => {
            await Promise.resolve();
            passedHook = true;
            vi.advanceTimersByTime(60_001);
            return { action: "proceed" };
          },
        },
      ]);
      await expect(native.dispatch()).rejects.toThrow("no longer owned");
      expect(passedHook).toBe(true);
      expect(requests(harness, thread.id)).toEqual([]);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(
        getPublicThreadMessageMutationReplay(harness.db, {
          ...native.identity,
          now: Date.now(),
        })?.kind,
      ).toBe("uncertain");
    });
  });

  it.each(["/clear", "/compact"])(
    "rejects an explicit stable identity for standalone %s before native side effects",
    async (command) => {
      await withTestHarness(async (harness) => {
        const data = preparedFixture(harness);
        const thread = createThread(harness.db, harness.hub, {
          projectId: data.thread.projectId,
          environmentId: data.environment.id,
          providerId: "codex",
          status: "idle",
        });
        const rpc = respond(harness, data);
        const native = reserveNativeMutation(
          harness,
          thread,
          [
            {
              type: "text",
              text: command,
              mentions: [
                {
                  start: 0,
                  end: command.length,
                  resource: {
                    kind: "command",
                    trigger: "/",
                    name: command.slice(1),
                    source: "command",
                    origin: "builtin",
                    label: command.slice(1),
                    argumentHint: null,
                  },
                },
              ],
            },
          ],
          command.slice(1),
        );
        await expect(native.dispatch()).rejects.toMatchObject({
          status: 400,
          body: { code: "invalid_request" },
        });
        expect(rpc.requests).toEqual([]);
        expect(requests(harness, thread.id)).toEqual([]);
        expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      });
    },
  );

  it("keeps a team capture unadmitted during a real source hook wait and retries with the visible source and frozen entry tuple", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const data = preparedFixture(harness);
      respond(harness, data);
      let blocked = true;
      const seen: Pick<
        MessageDispatchHookContext,
        "input" | "requestedExecution"
      >[] = [];
      installTeamHooks([
        {
          pluginId: "team-policy",
          handler: (context) => {
            if (context.thread.id !== data.thread.id)
              return { action: "proceed" };
            seen.push({
              input: context.input,
              requestedExecution: context.requestedExecution,
            });
            return blocked
              ? { action: "wait", reason: "Capacity held" }
              : { action: "proceed" };
          },
        },
      ]);
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: data.thread.id,
      });
      const held = getQueuedThreadMessage(
        harness.db,
        data.captured.queuedMessage.id,
      )!;
      expect(JSON.parse(held.waitingOn!)).toEqual({
        kind: "plugin",
        pluginId: "team-policy",
        reason: "Capacity held",
      });
      expect(held.claimToken).toBeNull();
      expect(harness.db.select().from(agentTeamChatLaunches).all()).toEqual([]);
      expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
        [],
      );
      expect(
        listEvents(harness.db, { threadId: data.thread.id }).filter(
          (event) => event.type === "client/team/requested",
        ),
      ).toEqual([]);
      expect(seen.length).toBeGreaterThan(0);
      for (const context of seen) {
        expect(context.input.blocks).toEqual(data.captured.intent.sourceInput);
        expect(context.input.text).toBe("Visible objective");
        expect(context.requestedExecution).toMatchObject({
          providerId: "codex",
          model: "gpt-5",
          serviceTier: "fast",
          reasoningLevel: "medium",
          permissionMode: "accept-edits",
        });
      }
      expect(JSON.stringify(seen)).not.toContain("Frozen private context");
      blocked = false;
      vi.advanceTimersByTime(1_001);
      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
      const { execution } = activeExecution(harness, data.thread.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: execution.threadId,
      });
      await expect
        .poll(() => requests(harness, execution.threadId).length)
        .toBe(1);
      expect(requests(harness, execution.threadId)[0]?.input).toEqual(
        data.prepared.intent.executionInput,
      );
      expect(
        harness.db.select().from(agentTeamChatLaunches).all(),
      ).toHaveLength(1);
      expect(requests(harness, data.thread.id)).toEqual([]);
    });
  });

  it("rejects an automatic team dispatch before admission and preserves the exact captured queue input", async () => {
    await withTestHarness(async (harness) => {
      const data = preparedFixture(harness);
      respond(harness, data);
      let laterHandlerRan = false;
      installTeamHooks([
        {
          pluginId: "team-reject",
          handler: () => ({
            action: "reject",
            message: "Team source rejected",
          }),
        },
        {
          pluginId: "later-policy",
          handler: () => {
            laterHandlerRan = true;
            return { action: "proceed" };
          },
        },
      ]);
      await expect(
        sendNextQueuedMessageIfPresent(harness.deps, {
          threadId: data.thread.id,
        }),
      ).rejects.toMatchObject({
        status: 409,
        body: {
          code: "dispatch_rejected",
          message: "Team source rejected",
          details: { pluginId: "team-reject" },
        },
      });
      expect(laterHandlerRan).toBe(false);
      const row = getQueuedThreadMessage(
        harness.db,
        data.captured.queuedMessage.id,
      )!;
      expect(row.claimToken).toBeNull();
      expect(JSON.parse(row.content)).toEqual(data.captured.intent.sourceInput);
      expect(
        getAgentTeamChatIntent(harness.db, data.captured.intent.id),
      ).toMatchObject({
        state: "accepted",
        preparationState: "prepared",
        executionInput: data.prepared.intent.executionInput,
      });
      expect(harness.db.select().from(agentTeamChatLaunches).all()).toEqual([]);
      expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
        [],
      );
      expect(
        listEvents(harness.db, { threadId: data.thread.id }).filter(
          (event) => event.type === "client/team/requested",
        ),
      ).toEqual([]);
      expect(requests(harness, data.thread.id)).toEqual([]);
    });
  });

  it("admits a prepared capture through public SDK send-now exactly once and delivers only frozen execution input to its managed root", async () => {
    await withTestHarness(async (harness) => {
      const data = preparedFixture(harness);
      respond(harness, data);
      const api = sdk(harness);
      expect(harness.db.select().from(agentTeamChatLaunches).all()).toEqual([]);
      expect(
        listEvents(harness.db, { threadId: data.thread.id }).filter(
          (event) => event.type === "client/team/requested",
        ),
      ).toEqual([]);
      expect(
        await api.threads.queuedMessages.send({
          threadId: data.thread.id,
          queuedMessageId: data.captured.queuedMessage.id,
          mode: "auto",
        }),
      ).toMatchObject({ delivery: "sent" });
      const { launch, execution } = activeExecution(harness, data.thread.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: execution.threadId,
      });
      await expect
        .poll(() => requests(harness, execution.threadId).length)
        .toBe(1);
      expect(requests(harness, execution.threadId)[0]).toMatchObject({
        input: data.prepared.intent.executionInput,
        clientLanguage: "ru",
        execution: { serviceTier: "fast", model: "gpt-5" },
      });
      expect(
        harness.db.select().from(agentTeamChatLaunches).all(),
      ).toHaveLength(1);
      expect(
        harness.db.select().from(agentTeamTaskExecutions).all(),
      ).toHaveLength(1);
      const bubbles = listEvents(harness.db, {
        threadId: data.thread.id,
      }).filter((event) => event.type === "client/team/requested");
      expect(bubbles).toHaveLength(1);
      expect(JSON.parse(bubbles[0]!.data)).toMatchObject({
        input: data.captured.intent.sourceInput,
      });
      const retry = await harness.app.request(
        `/api/v1/threads/${data.thread.id}/queued-messages/${data.captured.queuedMessage.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "auto" }),
        },
      );
      expect(retry.status).toBe(404);
      expect(
        getActiveAgentTeamChatLaunchForOrigin(harness.db, data.thread.id)?.id,
      ).toBe(launch.id);
      expect(
        harness.db.select().from(agentTeamTaskExecutions).all(),
      ).toHaveLength(1);
      expect(requests(harness, data.thread.id)).toEqual([]);
    });
  });

  it("automatically drains a prepared team group through the production branch without native origin admission", async () => {
    await withTestHarness(async (harness) => {
      const data = preparedFixture(harness);
      respond(harness, data);
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: data.thread.id,
      });
      const { execution } = activeExecution(harness, data.thread.id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: execution.threadId,
      });
      await expect
        .poll(() => requests(harness, execution.threadId).length)
        .toBe(1);
      expect(requests(harness, execution.threadId)[0]?.input).toEqual(
        data.prepared.intent.executionInput,
      );
      expect(
        listEvents(harness.db, { threadId: data.thread.id }).filter(
          (event) => event.type === "client/team/requested",
        ),
      ).toHaveLength(1);
      expect(requests(harness, data.thread.id)).toEqual([]);
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: data.thread.id,
      });
      expect(
        harness.db.select().from(agentTeamChatLaunches).all(),
      ).toHaveLength(1);
    });
  });

  it("publishes a capacity reservation while the real root creator is in flight and keeps following provider work behind the active team gate", async () => {
    await withTestHarness(async (harness) => {
      const data = preparedFixture(harness);
      let releaseModels: (() => void) | undefined;
      const heldModels = new Promise<void>((resolve) => {
        releaseModels = resolve;
      });
      let modelsObserved = false;
      respond(harness, data, async () => {
        modelsObserved = true;
        await heldModels;
      });
      const api = sdk(harness);
      const sending = api.threads.queuedMessages.send({
        threadId: data.thread.id,
        queuedMessageId: data.captured.queuedMessage.id,
        mode: "auto",
      });
      try {
        await expect.poll(() => modelsObserved).toBe(true);
        expect(await api.threads.listRunning()).toContainEqual({
          id: data.thread.id,
          hostId: data.host.id,
        });
        expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
          [],
        );
        expect(requests(harness, data.thread.id)).toEqual([]);
      } finally {
        releaseModels?.();
      }
      await sending;
      const { launch, execution } = activeExecution(harness, data.thread.id);
      const running = await api.threads.listRunning();
      expect(
        running.filter(
          (entry) =>
            entry.id === data.thread.id || entry.id === execution.threadId,
        ),
      ).toHaveLength(1);
      expect(running).toContainEqual({
        id: execution.threadId,
        hostId: data.host.id,
      });
      const native = await attemptDispatch(harness.deps, {
        thread: getThread(harness.db, data.thread.id)!,
        payload: {
          input: textInput("Following provider request"),
          mode: "auto",
          model: "gpt-5",
          reasoningLevel: "medium",
          serviceTier: "default",
          permissionMode: "accept-edits",
        },
        source: { kind: "inline" },
        queuePayload: { kind: "inline" },
        pluginSubmission: null,
        systemNotice: null,
        origin: null,
        originPluginId: null,
        startedOnBehalfOf: null,
        trigger: "user",
      });
      expect(native.kind).toBe("queued");
      if (native.kind !== "queued")
        throw new Error("Expected the provider request to wait");
      expect(native.entry.waitingOn).toEqual({
        kind: "team-busy",
        launchId: launch.id,
      });
      expect(
        getQueuedThreadMessage(harness.db, native.entry.id)?.targetKind,
      ).toBe("provider");
      expect(requests(harness, data.thread.id)).toEqual([]);
    });
  });

  it("returns team-origin metadata and rejects native context commands before any host RPC", async () => {
    await withTestHarness(async (harness) => {
      const data = preparedFixture(harness);
      const teamOrigin = createThread(harness.db, harness.hub, {
        projectId: data.thread.projectId,
        environmentId: data.environment.id,
        providerId: "codex",
        executionKind: "team-origin",
        status: "idle",
      });
      const rpc = respond(harness, data);
      expect(
        await sdk(harness).threads.get({ threadId: teamOrigin.id }),
      ).toMatchObject({ executionKind: "team-origin" });
      const actions = [
        { path: "compact", body: undefined },
        { path: "context/clear", body: undefined },
        {
          path: "provider-switch/preview",
          body: {
            providerId: "claude-code",
            model: "claude-sonnet-4-5",
            permissionMode: "accept-edits",
            reasoningLevel: "medium",
            serviceTier: "default",
            context: { mode: "recent-messages" },
            contextTokenBudget: 4096,
            contextWindowTokens: null,
          },
        },
      ];
      for (const action of actions) {
        const response = await harness.app.request(
          `/api/v1/threads/${teamOrigin.id}/${action.path}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            ...(action.body === undefined
              ? {}
              : { body: JSON.stringify(action.body) }),
          },
        );
        expect(response.status, await response.clone().text()).toBe(409);
        expect(await response.json()).toMatchObject({
          code: "team_origin_native_action",
        });
      }
      expect(rpc.requests).toEqual([]);
      expect(requests(harness, teamOrigin.id)).toEqual([]);
    });
  });

  it("launches the captured request after project rebinding and reuses the committed root", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      harness.db
        .delete(projectAgentTeamBindings)
        .where(eq(projectAgentTeamBindings.projectId, data.thread.projectId))
        .run();
      respond(harness, data);
      const first = await startAgentTeamRequest(harness.deps, {
        admittedLaunchId: data.admitted.launch.id,
      });
      const beforeReplay = statuses(harness, data.thread.id);
      expect(beforeReplay.at(-1)).toMatchObject({
        phase: "queued",
        executionId: first.executionId,
      });
      harness.db
        .update(agentTeamChatLaunches)
        .set({ phase: "launch_ready", rootExecutionId: null })
        .where(eq(agentTeamChatLaunches.id, data.admitted.launch.id))
        .run();
      await agentTeamChatLaunchRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      const replay = await startAgentTeamRequest(harness.deps, {
        admittedLaunchId: data.admitted.launch.id,
      });
      expect(replay).toEqual({ ...first, replayed: true });
      expect(statuses(harness, data.thread.id)).toEqual(beforeReplay);
      expect(
        harness.db.select().from(agentTeamTaskExecutions).all(),
      ).toHaveLength(1);
      expect(getAgentTeamRequest(harness.db, first.requestId)?.input).toEqual(
        data.prepared.intent.executionInput,
      );
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: first.threadId,
      });
      await expect.poll(() => requests(harness, first.threadId).length).toBe(1);
      expect(requests(harness, first.threadId)[0]).toMatchObject({
        clientLanguage: "ru",
        execution: { serviceTier: "fast", model: "gpt-5" },
        input: data.prepared.intent.executionInput,
      });
      expect(
        getAgentTeamChatLaunch(harness.db, data.admitted.launch.id),
      ).toMatchObject({ phase: "running", rootExecutionId: first.executionId });
      expect(requests(harness, data.thread.id)).toEqual([]);
    });
  });

  it("fences an asynchronous root creator when closure wins before managed commit", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      let closed = false;
      respond(harness, data, () => {
        if (closed) return;
        closed = true;
        harness.db.transaction((tx) =>
          closeAgentTeamChatLaunchInTransaction(tx, {
            launchId: data.admitted.launch.id,
            reason: "stop",
            now: Date.now(),
          }),
        );
      });
      await expect(
        startAgentTeamRequest(harness.deps, {
          admittedLaunchId: data.admitted.launch.id,
        }),
      ).rejects.toThrow();
      expect(closed).toBe(true);
      expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
        [],
      );
      await agentTeamChatLaunchRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
        [],
      );
      expect(requests(harness, data.thread.id)).toEqual([]);
    });
  });

  it("keeps captured tier and language on a root continuation after exact yield transport", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      respond(harness, data);
      const root = await startAgentTeamRequest(harness.deps, {
        admittedLaunchId: data.admitted.launch.id,
      });
      const child = harness.db.transaction((tx) =>
        reserveAgentTeamChildTaskInTransaction(tx, {
          parentTaskId: root.taskId,
          parentGeneration: 0,
          requestGeneration: 0,
          delegationKey: "yield-child",
          roleId: "worker",
          prompt: "Await child",
        }),
      );
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: root.threadId,
      });
      await expect.poll(() => requests(harness, root.threadId).length).toBe(1);
      const providerThreadId = "native-" + root.threadId;
      const requestId = requests(harness, root.threadId)[0]!.requestId;
      await post(harness, data, root.threadId, [
        {
          type: "thread/identity",
          threadId: root.threadId,
          providerThreadId,
          scope: threadScope(),
        },
        {
          type: "turn/started",
          threadId: root.threadId,
          providerThreadId,
          scope: turnScope("root-yield"),
        },
        {
          type: "turn/input/accepted",
          threadId: root.threadId,
          providerThreadId,
          scope: turnScope("root-yield"),
          clientRequestId: requestId,
        },
      ]);
      const input = getAgentTeamManagedInputByQueue(
        harness.db,
        root.queuedMessageId,
      )!;
      harness.db.transaction((tx) =>
        recordManagedYieldInTransaction(tx, {
          inputId: input.id,
          requestId,
          turnId: "root-yield",
          source: { providerId: "codex", providerSessionId: null },
          awaitedTaskIds: [child.id],
        }),
      );
      await post(harness, data, root.threadId, [
        {
          type: "turn/completed",
          threadId: root.threadId,
          providerThreadId,
          scope: turnScope("root-yield"),
          status: "completed",
        },
      ]);
      cancelAgentTeamTaskTree(harness.db, {
        taskId: child.id,
        expectedGeneration: 0,
      });
      const continuation = harness.db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: input.id,
        }),
      );
      expect(continuation?.created).toBe(true);
      expect(
        getQueuedThreadMessage(harness.db, continuation!.input.queuedMessageId),
      ).toMatchObject({ serviceTier: "fast", clientLanguage: "ru" });
      expect(
        getAgentTeamChatLaunch(harness.db, data.admitted.launch.id)
          ?.workClosedAt,
      ).toBeNull();
    });
  });

  it("holds the origin gate until an active descendant receives the exact runtime Stop acknowledgement", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      respond(harness, data);
      const root = await startAgentTeamRequest(harness.deps, {
        admittedLaunchId: data.admitted.launch.id,
      });
      await startTurn(harness, data, root.threadId, "root-report");
      expect(statuses(harness, data.thread.id).at(-1)).toMatchObject({
        phase: "running",
        executionId: root.executionId,
      });
      const child = await executeAgentTeamOperation(harness.deps, {
        callerArgs: {
          authenticatedHostId: data.host.id,
          sessionId: data.session.id,
          threadId: root.threadId,
          providerThreadId: "native-" + root.threadId,
          turnId: "root-report",
          source: { providerId: "codex", providerSessionId: null },
        },
        callId: "live-child",
        operation: "delegate",
        input: { roleId: "worker", prompt: "Run until Stop acknowledgement" },
      });
      if (child.operation !== "delegate")
        throw new Error("Expected a delegated execution");
      await startTurn(harness, data, child.threadId, "child-running");
      let releaseStop: (() => void) | undefined;
      const heldStop = new Promise<void>((resolve) => {
        releaseStop = resolve;
      });
      let childStopObserved = false;
      respond(harness, data, undefined, async (threadId) => {
        if (threadId !== child.threadId) return;
        childStopObserved = true;
        await heldStop;
      });
      try {
        await completeRoot(harness, data, root.threadId);
        await expect.poll(() => childStopObserved).toBe(true);
        const receipt = getAgentTeamExecutionStop(
          harness.db,
          child.executionId,
        )!;
        if (receipt.stopRequestedAt === null)
          throw new Error("Expected a captured Stop intent");
        const stopRequestedAt = receipt.stopRequestedAt;
        for (const mismatch of [
          {
            stopRequestedAt: stopRequestedAt + 1,
            providerId: "codex",
            providerSessionId: null,
          },
          {
            stopRequestedAt,
            providerId: "wrong-provider",
            providerSessionId: null,
          },
          {
            stopRequestedAt,
            providerId: "codex",
            providerSessionId: "wrong-session",
          },
        ]) {
          expect(
            harness.db.transaction((tx) =>
              settleAgentTeamExecutionStopInTransaction(tx, {
                executionId: child.executionId,
                ...mismatch,
                outcome: "runtime-ack",
                settledAt: Math.max(Date.now(), mismatch.stopRequestedAt),
              }),
            ),
          ).toBe(false);
        }
        expect(
          getAgentTeamExecutionStop(harness.db, child.executionId)
            ?.stopSettledAt,
        ).toBeNull();
        expect(
          harness.db.transaction((tx) =>
            settleAgentTeamChatLaunchInTransaction(tx, {
              launchId: data.admitted.launch.id,
              now: Date.now(),
            }),
          )?.kind,
        ).toBe("waiting");
        expect(
          getAgentTeamChatLaunch(harness.db, data.admitted.launch.id)?.phase,
        ).toBe("settling");
        expect(
          listQueuedTaskRunsByIds(harness.db, {
            threadId: data.thread.id,
            queuedMessageIds: [data.captured.queuedMessage.id],
          })[0]?.state,
        ).toBe("running");
        expect(() =>
          harness.db.transaction((tx) =>
            reserveAgentTeamChildTaskInTransaction(tx, {
              parentTaskId: root.taskId,
              parentGeneration: 0,
              requestGeneration: 0,
              delegationKey: "late-after-report",
              roleId: "worker",
              prompt: "Must never start",
            }),
          ),
        ).toThrow();
      } finally {
        releaseStop?.();
      }
      await reconcileAgentTeamChatLaunch(harness.deps, data.admitted.launch.id);
      expect(
        getAgentTeamExecutionStop(harness.db, child.executionId)?.stopOutcome,
      ).toBe("runtime-ack");
      expect(
        getAgentTeamChatLaunch(harness.db, data.admitted.launch.id)?.phase,
      ).toBe("settled");
      expect(getAgentTeamTask(harness.db, root.taskId)?.generation).toBe(0);
      expect(requests(harness, data.thread.id)).toEqual([]);
    });
  });

  it("keeps purge receipts and transcripts while offline Stop is unconfirmed and purges after runtime settlement", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const online = respond(harness, data);
      const root = await startAgentTeamRequest(harness.deps, {
        admittedLaunchId: data.admitted.launch.id,
      });
      await startTurn(harness, data, root.threadId, "root-offline");
      online.unregister();
      const stopped = await stopAgentTeamTaskTree(harness.deps, {
        taskId: root.taskId,
        expectedGeneration: 0,
      });
      expect(stopped.executions[0]?.settledAt).toBeNull();
      const originEvents = listEvents(harness.db, { threadId: data.thread.id });
      const rootEvents = listEvents(harness.db, { threadId: root.threadId });
      expect(originEvents.length).toBeGreaterThan(0);
      expect(rootEvents.length).toBeGreaterThan(0);
      harness.db.transaction((tx) => {
        tx.update(threads)
          .set({ deletedAt: Date.now() })
          .where(eq(threads.id, data.thread.id))
          .run();
        requestThreadPurge(tx, { threadId: data.thread.id, now: Date.now() });
      });
      await threadPurgeSweep(harness.deps).run(harness.deps, Date.now());
      expect(getThread(harness.db, data.thread.id)).not.toBeNull();
      expect(listEvents(harness.db, { threadId: data.thread.id })).toEqual(
        originEvents,
      );
      expect(listEvents(harness.db, { threadId: root.threadId })).toEqual(
        rootEvents,
      );
      expect(
        getAgentTeamExecutionStop(harness.db, root.executionId)?.stopSettledAt,
      ).toBeNull();
      expect(
        getAgentTeamChatLaunch(harness.db, data.admitted.launch.id)?.phase,
      ).toBe("settling");
      respond(harness, data);
      await reconcileAgentTeamChatLaunch(harness.deps, data.admitted.launch.id);
      expect(
        getAgentTeamExecutionStop(harness.db, root.executionId)?.stopOutcome,
      ).toBe("runtime-ack");
      expect(
        getAgentTeamChatLaunch(harness.db, data.admitted.launch.id)?.phase,
      ).toBe("settled");
      await threadPurgeSweep(harness.deps).run(harness.deps, Date.now());
      expect(getThread(harness.db, data.thread.id)).toBeNull();
      expect(
        getAgentTeamChatLaunch(harness.db, data.admitted.launch.id),
      ).toBeNull();
      expect(
        getAgentTeamChatIntent(harness.db, data.captured.intent.id),
      ).toBeNull();
      expect(getAgentTeamRequest(harness.db, root.requestId)).toBeNull();
    });
  });

  it("refreshes a real dependent queue row and preserves a future dependent schedule after team settlement", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      respond(harness, data);
      const root = await startAgentTeamRequest(harness.deps, {
        admittedLaunchId: data.admitted.launch.id,
      });
      const future = Date.now() + 60_000;
      const queueDependent = (text: string, sendAt: number | null) =>
        createQueuedThreadMessage(harness.db, harness.hub, {
          threadId: data.thread.id,
          providerId: "codex",
          providerSessionId: null,
          providerSwitchPolicy: "manual",
          dependsOnQueuedMessageIds: [data.captured.queuedMessage.id],
          content: textInput(text),
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "accept-edits",
          serviceTier: "default",
          waitingOn: {
            kind: "dependency",
            queuedMessageId: data.captured.queuedMessage.id,
            status: "running",
          },
          sendAt,
          payload: { kind: "inline" },
          systemNotice: null,
          deliveryMode: "queue",
        });
      const next = queueDependent("Dependent B", null);
      const scheduled = queueDependent("Future dependent C", future);
      expect(getQueuedThreadMessage(harness.db, next.id)).toMatchObject({
        sendAt: null,
        recheckAt: null,
      });
      expect(
        JSON.parse(getQueuedThreadMessage(harness.db, next.id)!.waitingOn!),
      ).toMatchObject({ kind: "dependency", status: "running" });
      let observedNext: ReturnType<typeof getQueuedThreadMessage> | undefined;
      let observedScheduled:
        | ReturnType<typeof getQueuedThreadMessage>
        | undefined;
      const unlisten = harness.hub.onChangedMessage((message) => {
        if (
          message.entity !== "thread" ||
          message.id !== data.thread.id ||
          observedNext !== undefined ||
          getAgentTeamChatLaunch(harness.db, data.admitted.launch.id)?.phase !==
            "settled"
        )
          return;
        observedNext = getQueuedThreadMessage(harness.db, next.id);
        observedScheduled = getQueuedThreadMessage(harness.db, scheduled.id);
      });
      try {
        await finishRoot(harness, data, root.threadId);
        await reconcileAgentTeamChatLaunch(
          harness.deps,
          data.admitted.launch.id,
        );
        expect(observedNext).toMatchObject({
          waitingOn: null,
          sendAt: null,
          recheckAt: null,
          state: "queued",
        });
        expect(observedScheduled).toMatchObject({
          sendAt: future,
          state: "scheduled",
        });
        expect(JSON.parse(observedScheduled!.waitingOn!)).toEqual({
          kind: "time",
        });
        expect(
          firstUnmetQueuedTaskDependency(harness.db, {
            threadId: data.thread.id,
            dependencyIds: [data.captured.queuedMessage.id],
          }),
        ).toBeNull();
      } finally {
        unlisten();
      }
    });
  });

  it.each(["archived", "deleted"] as const)(
    "recovers a launch with a permanently %s origin without starting a runtime after reopening",
    async (kind) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        harness.db
          .update(threads)
          .set(
            kind === "archived"
              ? { archivedAt: Date.now() }
              : { deletedAt: Date.now() },
          )
          .where(eq(threads.id, data.thread.id))
          .run();
        const reopened = createConnection(harness.db.$client.serialize());
        const deps = { ...harness.deps, db: reopened };
        try {
          await agentTeamChatLaunchRecoverySweep(deps).run(deps, Date.now());
          await reconcileAgentTeamChatLaunch(deps, data.admitted.launch.id);
          expect(
            getAgentTeamChatLaunch(reopened, data.admitted.launch.id),
          ).toMatchObject({
            phase: "settled",
            closeReason: "origin-unavailable",
            settlementKind: "cancelled",
          });
          expect(reopened.select().from(agentTeamTaskExecutions).all()).toEqual(
            [],
          );
          expect(
            listEvents(reopened, { threadId: data.thread.id }).some(
              (event) => event.type === "client/turn/requested",
            ),
          ).toBe(false);
          reopened
            .update(threads)
            .set({ deletedAt: Date.now() })
            .where(eq(threads.id, data.thread.id))
            .run();
          requestThreadPurge(reopened, {
            threadId: data.thread.id,
            now: Date.now(),
          });
          await threadPurgeSweep(deps).run(deps, Date.now());
          expect(getThread(reopened, data.thread.id)).toBeNull();
        } finally {
          reopened.$client.close();
        }
      });
    },
  );

  it("keeps an offline admitted launch ready and closes an origin archived during the asynchronous creator", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const online = respond(harness, data);
      online.unregister();
      await expect(
        startAgentTeamRequest(harness.deps, {
          admittedLaunchId: data.admitted.launch.id,
        }),
      ).rejects.toThrow();
      expect(
        getAgentTeamChatLaunch(harness.db, data.admitted.launch.id),
      ).toMatchObject({
        phase: "launch_ready",
        workClosedAt: null,
        closeReason: null,
      });
      respond(harness, data, () => {
        harness.db
          .update(threads)
          .set({ archivedAt: Date.now() })
          .where(eq(threads.id, data.thread.id))
          .run();
      });
      await expect(
        startAgentTeamRequest(harness.deps, {
          admittedLaunchId: data.admitted.launch.id,
        }),
      ).rejects.toThrow();
      await reconcileAgentTeamChatLaunch(harness.deps, data.admitted.launch.id);
      expect(
        getAgentTeamChatLaunch(harness.db, data.admitted.launch.id),
      ).toMatchObject({
        phase: "settled",
        closeReason: "origin-unavailable",
        settlementKind: "cancelled",
      });
      expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
        [],
      );
      expect(requests(harness, data.thread.id)).toEqual([]);
    });
  });

  it("settles a root report through real transport receipts and preserves later owner verification", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      respond(harness, data);
      const launched = await startAgentTeamRequest(harness.deps, {
        admittedLaunchId: data.admitted.launch.id,
      });
      const child = harness.db.transaction((tx) =>
        reserveAgentTeamChildTaskInTransaction(tx, {
          parentTaskId: launched.taskId,
          parentGeneration: 0,
          requestGeneration: 0,
          delegationKey: "pending-before-report",
          roleId: "worker",
          prompt: "Unstarted child",
        }),
      );
      await finishRoot(harness, data, launched.threadId);
      await reconcileAgentTeamChatLaunch(harness.deps, data.admitted.launch.id);
      expect(
        getAgentTeamChatLaunch(harness.db, data.admitted.launch.id),
      ).toMatchObject({
        phase: "settled",
        closeReason: "root-report",
        settlementKind: "report",
      });
      expect(getAgentTeamTask(harness.db, child.id)?.status).toBe("cancelled");
      expect(getAgentTeamTask(harness.db, launched.taskId)?.generation).toBe(0);
      expect(
        getAgentTeamRequest(harness.db, launched.requestId)?.generation,
      ).toBe(0);
      const report = harness.db.select().from(agentTeamTaskResults).get()!;
      expect(statuses(harness, data.thread.id).at(-1)).toMatchObject({
        phase: "report_received",
        resultId: report.id,
        rawStatus: "succeeded",
        verdict: "pending",
      });
      const verification = {
        resultId: report.id,
        verdict: "rejected" as const,
        evidence: {
          summary: "Owner reviewed the settled report",
          references: ["root-report"],
        },
      };
      verifyAgentTeamResultForOwner(harness.deps, verification);
      const projected = statuses(harness, data.thread.id);
      expect(projected.at(-1)).toMatchObject({
        phase: "report_received",
        resultId: report.id,
        rawStatus: "succeeded",
        verdict: "rejected",
      });
      expect(projected.map((status) => status.revision)).toEqual(
        Array.from({ length: projected.length }, (_, index) => index + 1),
      );
      verifyAgentTeamResultForOwner(harness.deps, verification);
      await reconcileAgentTeamChatLaunch(harness.deps, data.admitted.launch.id);
      expect(statuses(harness, data.thread.id)).toEqual(projected);
      expect(
        listQueuedTaskRunsByIds(harness.db, {
          threadId: data.thread.id,
          queuedMessageIds: [data.captured.queuedMessage.id],
        })[0],
      ).toMatchObject({
        targetKind: "team",
        state: "succeeded",
        requestId: null,
        providerId: null,
        turnId: null,
      });
      expect(requests(harness, data.thread.id)).toEqual([]);
    });
  });
});
