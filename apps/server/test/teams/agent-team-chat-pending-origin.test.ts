import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import { attemptDispatch } from "../../src/services/threads/dispatch-attempt.js";
import type { PluginHookName } from "@get-bb/plugin-sdk";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import {
  agentTeamChatIntents,
  agentTeamChatLaunches,
  captureProviderAccountBindingInTransaction,
  getAgentTeamChatIntent,
  getAgentTeamExecutionByTask,
  getThread,
  getQueuedThreadMessage,
  listQueuedTaskRunsByIds,
  reserveProviderThreadMessageMutationInTransaction,
  markProviderThreadMessageMutationUncertainInTransaction,
  threadMessageMutations,
  listQueuedThreadMessages,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  agentTeamDefinitionSchema,
  jsonObjectSchema,
  threadSchema,
  turnRequestEventDataSchema,
  type ProviderCurrentAccountIdentity,
  type ThreadChangeMetadata,
} from "@bb/domain";
import { getThreadProvisionContext } from "../../src/services/threads/thread-startup-store.js";
import { installFakeEnvironmentProvider } from "../helpers/environment-provider.js";
import {
  reportQueuedCommandSuccess,
  registerTestHostRpcCapture,
  waitForQueuedCommand,
} from "../helpers/commands.js";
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
import { readJson } from "../helpers/json.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const account: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "c".repeat(64) },
  account: { id: "environment-fixture", userId: "fixture-owner" },
};

function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  requireRegistration(
    harness,
    "codex",
  ).info.maintenance.experimental_currentAccount = true;
  const binding = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: data.host.id,
      providerId: "codex",
      identity: account,
    }),
  ).binding;
  const definition = agentTeamDefinitionSchema.parse({
    id: "origin-environment-team",
    name: "Origin environment team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Frozen environment integration", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 1, maxDepth: 0 },
    roles: [
      {
        id: "lead",
        name: "Lead",
        kind: "orchestrator",
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        accountBindingId: binding.id,
        instructions: { systemPrompt: "Frozen lead", rules: "", revision: 0 },
        delegation: {
          enabled: false,
          allowedRoleIds: [],
          maxChildren: 0,
          maxConcurrentChildren: 0,
        },
      },
    ],
    edges: [],
  });
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  const request = {
    projectId: data.thread.projectId,
    origin: "sdk" as const,
    clientMutationId: "environment-create",
    clientMessageId: "environment-message",
    title: "Environment integration",
    input: textInput("Run the environment integration objective"),
    clientLanguage: "ru" as const,
    serviceTier: "fast",
    sendAt: Date.now() + 3_600_000,
  };
  return { ...data, binding, definition, request };
}

function create(harness: TestAppHarness, request: object) {
  return harness.app.request("/api/v1/threads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
}
function intentFor(harness: TestAppHarness, originThreadId: string) {
  const row = harness.db
    .select()
    .from(agentTeamChatIntents)
    .where(eq(agentTeamChatIntents.originThreadId, originThreadId))
    .get();
  if (row === undefined)
    throw new Error("Expected a captured environment intent");
  return getAgentTeamChatIntent(harness.db, row.id)!;
}
function originNativeEvents(harness: TestAppHarness, originThreadId: string) {
  return listEvents(harness.db, { threadId: originThreadId }).filter(
    (event) =>
      event.type.startsWith("client/turn/") ||
      event.type === "client/thread/start" ||
      event.type === "turn/started",
  );
}
function nativeResponder(
  harness: TestAppHarness,
  data: ReturnType<typeof fixture>,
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
            accountIdentity: account,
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
            accountIdentity: account,
            providerThreadId: "managed-native-" + command.threadId,
          },
        };
      if (command.type === "thread.stop")
        return { ok: true, result: { providerCheckpointId: null } };
      throw new Error("Unexpected fake daemon RPC " + command.type);
    },
  });
}
async function sendNowAndObserveManagedRoot(
  harness: TestAppHarness,
  originThreadId: string,
  sendNow = true,
) {
  if (sendNow) {
    const queued = listQueuedThreadMessages(harness.db, originThreadId);
    expect(queued).toHaveLength(1);
    const response = await harness.app.request(
      `/api/v1/threads/${originThreadId}/queued-messages/${queued[0]!.id}/send`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "auto" }),
      },
    );
    expect(
      response.status,
      JSON.stringify(await readJson(response.clone())),
    ).toBe(200);
  }
  await expect
    .poll(
      () =>
        harness.db
          .select()
          .from(agentTeamChatLaunches)
          .where(eq(agentTeamChatLaunches.originThreadId, originThreadId))
          .all().length,
    )
    .toBe(1);
  const launch = harness.db
    .select()
    .from(agentTeamChatLaunches)
    .where(eq(agentTeamChatLaunches.originThreadId, originThreadId))
    .get()!;
  await expect
    .poll(
      () =>
        getAgentTeamExecutionByTask(harness.db, launch.rootTaskId)?.threadId ??
        null,
    )
    .not.toBeNull();
  const execution = getAgentTeamExecutionByTask(harness.db, launch.rootTaskId)!;
  await expect
    .poll(
      () =>
        listEvents(harness.db, { threadId: execution.threadId }).filter(
          (event) => event.type === "client/turn/requested",
        ).length,
    )
    .toBe(1);
  const nativeRequest = listEvents(harness.db, {
    threadId: execution.threadId,
  }).find((event) => event.type === "client/turn/requested")!;
  const parsed = turnRequestEventDataSchema.parse(
    JSON.parse(nativeRequest.data),
  );
  return { launch, execution, nativeRequest: parsed };
}

async function pendingNativeFixture(
  harness: TestAppHarness,
  attachTeam = true,
) {
  const data = fixture(harness);
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: null,
    expectedRevision: 1,
  });
  const rpc = nativeResponder(harness, data);
  const rawPath = "/tmp/pristine-pending-team-origin";
  const provider = installFakeEnvironmentProvider({
    id: "pending-origin-provider",
    pluginId: "pending-origin-integration",
    displayName: "Pending origin environment",
    requires: {
      projectCheckout: true,
      gitCheckout: false,
      gitRemote: false,
      projectless: false,
    },
    inputs: z.object({ path: z.string() }),
    validate: () => ({ action: "accept" }),
    decide: () => {
      const intents = harness.db.select().from(agentTeamChatIntents).all();
      expect(intents).toHaveLength(1);
      expect(
        getThread(harness.db, intents[0]!.originThreadId)?.executionKind,
      ).toBe("team-origin");
      expect(intents[0]!.originProvisioningId).toBe(
        getThreadProvisionContext(harness.db, intents[0]!.originThreadId)?.state
          .provisioningId,
      );
      expect(originNativeEvents(harness, intents[0]!.originThreadId)).toEqual(
        [],
      );
      return {
        action: "ready",
        environment: {
          type: "host",
          hostId: data.host.id,
          path: rawPath,
          ownsPath: true,
        },
      };
    },
  });
  const nativeRequest = {
    ...data.request,
    clientMutationId: "pending-native-create",
    clientMessageId: "pending-native-message",
    input: textInput("Native scheduled objective"),
    model: "gpt-5",
    reasoningLevel: "medium",
    environment: {
      type: "provider",
      environmentProviderId: "pending-origin-provider",
      machine: { type: "existing", hostId: data.host.id },
      inputs: { path: rawPath },
    },
  };
  const response = await create(harness, nativeRequest);
  expect(
    response.status,
    JSON.stringify(await readJson(response.clone())),
  ).toBe(201);
  const origin = threadSchema.parse(await readJson(response));
  expect(origin.status).toBe("pending");
  expect(origin.executionKind).toBe("provider");
  const nativeQueue = listQueuedThreadMessages(harness.db, origin.id)[0];
  if (nativeQueue === undefined)
    throw new Error("Expected the actual scheduled native queue");
  expect(nativeQueue).toMatchObject({
    targetKind: "provider",
    sendAt: nativeRequest.sendAt,
  });
  expect(provider.contexts).toEqual([]);
  rpc.unregister();
  if (attachTeam)
    setProjectAgentTeam(harness.db, {
      projectId: data.thread.projectId,
      teamId: data.definition.id,
      expectedRevision: 2,
    });
  return { ...data, origin, nativeQueue, nativeRequest, provider, rawPath };
}
async function deleteNativeQueue(
  harness: TestAppHarness,
  data: Awaited<ReturnType<typeof pendingNativeFixture>>,
) {
  const removed = await harness.app.request(
    `/api/v1/threads/${data.origin.id}/queued-messages/${data.nativeQueue.id}`,
    { method: "DELETE" },
  );
  expect(removed.status, await removed.clone().text()).toBe(200);
  expect(getQueuedThreadMessage(harness.db, data.nativeQueue.id)).toBeNull();
  expect(
    listQueuedTaskRunsByIds(harness.db, {
      threadId: data.origin.id,
      queuedMessageIds: [data.nativeQueue.id],
    })[0]?.state,
  ).toBe("cancelled");
}
function submit(
  harness: TestAppHarness,
  data: Awaited<ReturnType<typeof pendingNativeFixture>>,
  operation: "send" | "queue-create",
  suffix = "fresh",
) {
  const payload = {
    clientMutationId: "team-mutation-" + suffix,
    clientMessageId: "team-message-" + suffix,
    input: textInput("New team objective"),
    clientLanguage: "ru",
    serviceTier: "fast",
    ...(operation === "send"
      ? { mode: "auto", sendAt: data.request.sendAt }
      : {}),
  };
  return harness.app.request(
    `/api/v1/threads/${data.origin.id}/${operation === "send" ? "send" : "queued-messages"}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
}
afterEach(() => setPluginHookProvider(undefined));
describe("pending native origin after attaching a project team", () => {
  it.each(["send", "queue-create"] as const)(
    "captures %s after explicit native queue deletion and prepares only the environment",
    async (operation) => {
      await withTestHarness(async (harness) => {
        const data = await pendingNativeFixture(harness);
        await deleteNativeQueue(harness, data);
        registerTestHostRpcCapture(harness, {
          hostId: data.host.id,
          sessionId: data.session.id,
        });
        const statusObservations: {
          inTransaction: boolean;
          thread: ReturnType<typeof getThread>;
          intentId: string | null;
          metadata: ThreadChangeMetadata | undefined;
        }[] = [];
        const unsubscribe = harness.hub.onChangedMessage((message) => {
          if (
            message.entity !== "thread" ||
            message.id !== data.origin.id ||
            !message.changes.includes("status-changed")
          )
            return;
          statusObservations.push({
            inTransaction: harness.db.$client.inTransaction,
            thread: getThread(harness.db, data.origin.id),
            intentId:
              harness.db
                .select({ id: agentTeamChatIntents.id })
                .from(agentTeamChatIntents)
                .where(eq(agentTeamChatIntents.originThreadId, data.origin.id))
                .get()?.id ?? null,
            metadata: message.metadata,
          });
        });
        onTestFinished(unsubscribe);
        const response = await submit(harness, data, operation);
        expect(
          response.status,
          JSON.stringify(await readJson(response.clone())),
        ).toBe(operation === "send" ? 200 : 201);
        const intent = intentFor(harness, data.origin.id);
        expect(intent.originEnvironmentIntent).toMatchObject({
          type: "provider",
          environmentProviderId: "pending-origin-provider",
          selectionResolved: true,
          inputs: { path: data.rawPath },
        });
        expect(intent.roleAccountBindings.lead?.bindingId).toBe(
          data.binding.id,
        );
        expect(intent.originProvisioningId).not.toBeNull();
        const replay = await submit(harness, data, operation);
        expect(replay.status).toBe(response.status);
        expect(await readJson(replay)).toEqual(
          await readJson(response.clone()),
        );
        expect(
          harness.db.select().from(agentTeamChatIntents).all(),
        ).toHaveLength(1);
        expect(getThread(harness.db, data.origin.id)).toMatchObject({
          executionKind: "team-origin",
          status: "starting",
          providerSessionId: null,
        });
        expect(originNativeEvents(harness, data.origin.id)).toEqual([]);
        expect(statusObservations).toHaveLength(1);
        expect(statusObservations[0]).toMatchObject({
          inTransaction: false,
          thread: {
            executionKind: "team-origin",
            status: "starting",
            environmentId: null,
          },
          intentId: intent.id,
          metadata: {
            projectId: data.origin.projectId,
            statusChange: {
              status: "starting",
              runtime: { displayStatus: "starting" },
            },
          },
        });
        unsubscribe();
        const attach = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "environment.attach" &&
            command.initiator?.threadId === data.origin.id,
        );
        if (attach.command.type !== "environment.attach")
          throw new Error("Expected environment attach");
        const rpc = nativeResponder(harness, data);
        try {
          await reportQueuedCommandSuccess(harness, attach, {
            path: data.rawPath,
            isGitRepo: false,
            isWorktree: false,
            branchName: null,
            defaultBranch: null,
            transcript: [],
          });
          await expect
            .poll(() => getThread(harness.db, data.origin.id)?.status)
            .toBe("idle");
          expect(
            intentFor(harness, data.origin.id).resolvedOriginEnvironmentId,
          ).toBe(attach.command.environmentId);
          if (operation === "send")
            expect(
              harness.db.select().from(agentTeamChatLaunches).all(),
            ).toEqual([]);
          const launched = await sendNowAndObserveManagedRoot(
            harness,
            data.origin.id,
            operation === "send",
          );
          expect(launched.launch.originEnvironmentId).toBe(
            attach.command.environmentId,
          );
          expect(launched.nativeRequest.execution.serviceTier).toBe("fast");
          expect(launched.nativeRequest.clientLanguage).toBe("ru");
          expect(originNativeEvents(harness, data.origin.id)).toEqual([]);
          expect(
            getThread(harness.db, data.origin.id)?.providerSessionId,
          ).toBeNull();
        } finally {
          rpc.unregister();
        }
      });
    },
  );
  it("fences a legacy native attempt that returns from a hook after team conversion", async () => {
    await withTestHarness(async (harness) => {
      const data = await pendingNativeFixture(harness, false);
      await deleteNativeQueue(harness, data);
      let observed = false;
      let releaseHook = () => {};
      const held = new Promise<void>((resolve) => {
        releaseHook = resolve;
      });
      const registrations: PluginHookRegistration<"message.dispatch">[] = [
        {
          pluginId: "late-native",
          handler: async () => {
            observed = true;
            await held;
            return { action: "proceed" };
          },
        },
      ];
      const hooks: { [K in PluginHookName]: PluginHookRegistration<K>[] } = {
        "message.dispatch": registrations,
      };
      setPluginHookProvider({
        listHooks: (hook) => hooks[hook],
        invokeHook: (_registration, _label, run) => invokePluginInline(run),
        decisionTimeoutMs: 10_000,
      });
      const rpc = nativeResponder(harness, data);
      const late = attemptDispatch(harness.deps, {
        thread: data.origin,
        payload: {
          input: textInput("Native attempt accepted before attach"),
          mode: "auto",
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "accept-edits",
          serviceTier: "default",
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
      const outcome = late.then(
        (value) => ({ value, error: null }),
        (error) => ({ value: null, error }),
      );
      try {
        await expect.poll(() => observed).toBe(true);
        setProjectAgentTeam(harness.db, {
          projectId: data.thread.projectId,
          teamId: data.definition.id,
          expectedRevision: 2,
        });
        rpc.unregister();
        registerTestHostRpcCapture(harness, {
          hostId: data.host.id,
          sessionId: data.session.id,
        });
        const captured = await submit(harness, data, "send");
        expect(captured.status, await captured.clone().text()).toBe(200);
        const attach = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "environment.attach" &&
            command.initiator?.threadId === data.origin.id,
        );
        if (attach.command.type !== "environment.attach")
          throw new Error("Expected environment attachment");
        await reportQueuedCommandSuccess(harness, attach, {
          path: data.rawPath,
          isGitRepo: false,
          isWorktree: false,
          branchName: null,
          defaultBranch: null,
          transcript: [],
        });
        await expect
          .poll(() => getThread(harness.db, data.origin.id)?.status)
          .toBe("idle");
        releaseHook();
        expect((await outcome).error).toMatchObject({
          body: { code: "team_origin_native_action" },
        });
        expect(originNativeEvents(harness, data.origin.id)).toEqual([]);
        expect(
          listQueuedThreadMessages(harness.db, data.origin.id).every(
            (row) => row.targetKind === "team",
          ),
        ).toBe(true);
      } finally {
        releaseHook();
        rpc.unregister();
        await outcome;
      }
    });
  });
  it("does not publish a converted status when capture fails and rolls back its environment-only startup", async () => {
    await withTestHarness(async (harness) => {
      const data = await pendingNativeFixture(harness);
      await deleteNativeQueue(harness, data);
      const before = getThread(harness.db, data.origin.id);
      const receipts = harness.db.select().from(threadMessageMutations).all();
      const notifications: string[][] = [];
      const unsubscribe = harness.hub.onChangedMessage((message) => {
        if (message.entity === "thread" && message.id === data.origin.id)
          notifications.push([...message.changes]);
      });
      try {
        const response = await harness.app.request(
          `/api/v1/threads/${data.origin.id}/queued-messages`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              clientMutationId: "capture-rollback-mutation",
              clientMessageId: "capture-rollback-message",
              input: textInput("Must roll back before callback"),
              dependsOnQueuedMessageIds: [
                "qmsg_missing_notification_dependency",
              ],
            }),
          },
        );
        expect(response.status, await response.clone().text()).toBe(400);
        expect(await readJson(response)).toMatchObject({
          code: "invalid_queued_message_dependencies",
        });
        expect(getThread(harness.db, data.origin.id)).toEqual(before);
        expect(harness.db.select().from(threadMessageMutations).all()).toEqual(
          receipts,
        );
        expect(harness.db.select().from(agentTeamChatIntents).all()).toEqual(
          [],
        );
        expect(listQueuedThreadMessages(harness.db, data.origin.id)).toEqual(
          [],
        );
        expect(
          getThreadProvisionContext(harness.db, data.origin.id),
        ).toBeNull();
        expect(data.provider.contexts).toEqual([]);
        expect(notifications).toEqual([]);
      } finally {
        unsubscribe();
      }
    });
  });
  it("rejects new team work without changing a previously accepted native schedule or startup", async () => {
    await withTestHarness(async (harness) => {
      const data = await pendingNativeFixture(harness);
      const before = getThread(harness.db, data.origin.id);
      const queue = getQueuedThreadMessage(harness.db, data.nativeQueue.id);
      const runs = listQueuedTaskRunsByIds(harness.db, {
        threadId: data.origin.id,
        queuedMessageIds: [data.nativeQueue.id],
      });
      const receipts = harness.db.select().from(threadMessageMutations).all();
      for (const operation of ["send", "queue-create"] as const) {
        const response = await submit(harness, data, operation, operation);
        expect(response.status).toBe(409);
        expect(await readJson(response)).toMatchObject({
          code: "team_pending_native_work",
        });
      }
      expect(getThread(harness.db, data.origin.id)).toEqual(before);
      expect(getQueuedThreadMessage(harness.db, data.nativeQueue.id)).toEqual(
        queue,
      );
      expect(
        listQueuedTaskRunsByIds(harness.db, {
          threadId: data.origin.id,
          queuedMessageIds: [data.nativeQueue.id],
        }),
      ).toEqual(runs);
      expect(harness.db.select().from(threadMessageMutations).all()).toEqual(
        receipts,
      );
      expect(harness.db.select().from(agentTeamChatIntents).all()).toEqual([]);
      expect(data.provider.contexts).toEqual([]);
      expect(originNativeEvents(harness, data.origin.id)).toEqual([]);
    });
  });
  it.each(["reserved", "uncertain"] as const)(
    "refuses a %s native reservation even after its queue was explicitly deleted",
    async (state) => {
      await withTestHarness(async (harness) => {
        const data = await pendingNativeFixture(harness, false);
        await deleteNativeQueue(harness, data);
        const now = Date.now();
        harness.db.transaction((tx) => {
          const reserved = reserveProviderThreadMessageMutationInTransaction(
            tx,
            {
              operation: "send",
              projectId: data.origin.projectId,
              originThreadId: data.origin.id,
              clientMessageId: "native-race-message",
              clientMutationId: "native-race-mutation",
              requestIdentity: { input: [] },
              now,
              leaseUntil: now + 60_000,
            },
          );
          if (reserved.kind !== "reserved")
            throw new Error("Expected real native reservation");
          if (state === "uncertain")
            markProviderThreadMessageMutationUncertainInTransaction(tx, {
              claim: reserved.claim,
              reason: "failed",
              now,
            });
        });
        setProjectAgentTeam(harness.db, {
          projectId: data.thread.projectId,
          teamId: data.definition.id,
          expectedRevision: 2,
        });
        const before = getThread(harness.db, data.origin.id);
        const receipts = harness.db.select().from(threadMessageMutations).all();
        const response = await submit(harness, data, "send");
        expect(response.status).toBe(409);
        expect(await readJson(response)).toMatchObject({
          code: "team_pending_native_work",
        });
        expect(getThread(harness.db, data.origin.id)).toEqual(before);
        expect(harness.db.select().from(threadMessageMutations).all()).toEqual(
          receipts,
        );
        expect(harness.db.select().from(agentTeamChatIntents).all()).toEqual(
          [],
        );
      });
    },
  );
  it.each(["fork", "historyCopy", "providerInput"] as const)(
    "preserves pending %s source instead of replacing it with a team seed",
    async (field) => {
      await withTestHarness(async (harness) => {
        const data = await pendingNativeFixture(harness);
        await deleteNativeQueue(harness, data);
        const raw = getThread(harness.db, data.origin.id)?.startupContext;
        if (raw == null) throw new Error("Expected actual pending startup");
        const pending = jsonObjectSchema.parse(JSON.parse(raw));
        const additions =
          field === "fork"
            ? { fork: { sourceProviderThreadId: "native-source" } }
            : field === "historyCopy"
              ? { historyCopy: "copying" }
              : { providerInput: textInput("Frozen native seed") };
        harness.db
          .update(threads)
          .set({ startupContext: JSON.stringify({ ...pending, ...additions }) })
          .where(eq(threads.id, data.origin.id))
          .run();
        const before = getThread(harness.db, data.origin.id);
        const response = await submit(harness, data, "send");
        expect(response.status).toBe(409);
        expect(await readJson(response)).toMatchObject({
          code: "team_pending_native_source",
        });
        expect(getThread(harness.db, data.origin.id)).toEqual(before);
        expect(harness.db.select().from(agentTeamChatIntents).all()).toEqual(
          [],
        );
        expect(data.provider.contexts).toEqual([]);
      });
    },
  );
});
