import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  agentTeamChatIntents,
  agentTeamChatLaunches,
  captureProviderAccountBindingInTransaction,
  getAgentTeamChatIntent,
  getAgentTeamExecutionByTask,
  getAgentTeamRequest,
  getEnvironment,
  environments,
  getThread,
  listQueuedThreadMessages,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  setStartingThreadProvisioningStartupContext,
  threads,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  agentTeamDefinitionSchema,
  jsonObjectSchema,
  threadSchema,
  turnRequestEventDataSchema,
  type ProviderCurrentAccountIdentity,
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
) {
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

describe("ordinary team origin environment lifecycle integration", () => {
  it("creates a provider environment, pins its transformed startup, then launches only the managed root", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      registerTestHostRpcCapture(harness, {
        hostId: data.host.id,
        sessionId: data.session.id,
      });
      let transforms = 0;
      let validatedOrigin: string | null = null;
      let capturedProvisioningId: string | null = null;
      const rawPath = " /tmp/team-origin-provider-integration ";
      const normalizedPath = rawPath.trim() + "/normalized";
      const provider = installFakeEnvironmentProvider({
        id: "origin-integration-provider",
        pluginId: "origin-environment-integration",
        displayName: "Origin integration environment",
        requires: {
          projectCheckout: true,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        inputs: z.object({
          path: z.string().transform((path) => {
            transforms += 1;
            return path.trim() + "/normalized";
          }),
        }),
        validate: () => {
          const captured = harness.db.select().from(agentTeamChatIntents).all();
          expect(captured).toHaveLength(1);
          const intent = captured[0]!;
          const startup = getThreadProvisionContext(
            harness.db,
            intent.originThreadId,
          );
          expect(startup?.request).toMatchObject({
            execution: null,
            fork: null,
            input: [],
            seedWithoutRun: true,
          });
          expect(intent.originProvisioningId).toBe(
            startup?.state.provisioningId,
          );
          expect(intent.resolvedOriginEnvironmentId).toBeNull();
          expect(originNativeEvents(harness, intent.originThreadId)).toEqual(
            [],
          );
          validatedOrigin = intent.originThreadId;
          capturedProvisioningId = intent.originProvisioningId;
          return { action: "accept" };
        },
        decide: (context) => {
          const inputs = jsonObjectSchema.parse(context.inputs);
          expect(inputs.path).toBe(normalizedPath);
          return {
            action: "ready",
            environment: {
              type: "host",
              hostId: data.host.id,
              path: normalizedPath,
              ownsPath: true,
            },
          };
        },
      });
      const response = await create(harness, {
        ...data.request,
        environment: {
          type: "provider",
          environmentProviderId: "origin-integration-provider",
          machine: { type: "existing", hostId: data.host.id },
          inputs: { path: rawPath },
        },
      });
      expect(
        response.status,
        JSON.stringify(await readJson(response.clone())),
      ).toBe(201);
      const origin = threadSchema.parse(await readJson(response));
      await provider.waitForProvision();
      expect(validatedOrigin).toBe(origin.id);
      expect(transforms).toBe(1);
      const attach = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "environment.attach" &&
          command.initiator?.threadId === origin.id,
      );
      if (attach.command.type !== "environment.attach")
        throw new Error("Expected actual environment attach command");
      const environmentId = attach.command.environmentId;
      expect(capturedProvisioningId).not.toBeNull();
      expect(attach.command.path).toBe(normalizedPath);
      expect(harness.db.select().from(agentTeamChatLaunches).all()).toEqual([]);
      expect(getThread(harness.db, origin.id)?.status).toBe("starting");
      await reportQueuedCommandSuccess(harness, attach, {
        path: normalizedPath,
        isGitRepo: false,
        isWorktree: false,
        branchName: null,
        defaultBranch: null,
        transcript: [],
      });
      await expect
        .poll(() => getEnvironment(harness.db, environmentId)?.status)
        .toBe("ready");
      await expect
        .poll(() => getThread(harness.db, origin.id)?.status)
        .toBe("idle");
      const intent = intentFor(harness, origin.id);
      expect(intent).toMatchObject({
        originProvisioningId: capturedProvisioningId,
        resolvedOriginEnvironmentId: environmentId,
        originEnvironmentIntent: {
          type: "provider",
          selectionResolved: false,
          inputs: { path: rawPath },
        },
      });
      expect(
        getEnvironment(harness.db, environmentId)?.environmentProviderSelection
          ?.inputs,
      ).toEqual({ path: normalizedPath });
      expect(getThreadProvisionContext(harness.db, origin.id)).toBeNull();
      expect(getThread(harness.db, origin.id)?.providerSessionId).toBeNull();
      expect(originNativeEvents(harness, origin.id)).toEqual([]);
      const rpc = nativeResponder(harness, data);
      try {
        const launched = await sendNowAndObserveManagedRoot(harness, origin.id);
        expect(launched.launch.originEnvironmentId).toBe(environmentId);
        expect(launched.execution.threadId).not.toBe(origin.id);
        expect(
          getThread(harness.db, launched.execution.threadId),
        ).toMatchObject({
          executionKind: "provider",
          environmentId: environmentId,
          parentThreadId: origin.id,
        });
        expect(
          getAgentTeamRequest(harness.db, launched.launch.requestId)?.input,
        ).toEqual(intent.executionInput);
        expect(launched.nativeRequest.input).toEqual(intent.executionInput);
        expect(launched.nativeRequest.execution.serviceTier).toBe("fast");
        expect(launched.nativeRequest.clientLanguage).toBe("ru");
        await expect
          .poll(
            () =>
              rpc.requests.filter(
                ({ command }) => command.type === "thread.start",
              ).length,
          )
          .toBe(1);
        expect(
          rpc.requests
            .filter(({ command }) => command.type === "thread.start")
            .every(
              ({ command }) =>
                command.type === "thread.start" &&
                command.threadId === launched.execution.threadId,
            ),
        ).toBe(true);
        expect(getThread(harness.db, origin.id)).toMatchObject({
          executionKind: "team-origin",
          status: "idle",
          providerSessionId: null,
        });
        expect(originNativeEvents(harness, origin.id)).toEqual([]);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("keeps a ready-reuse origin native idle before and after actual team admission", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = nativeResponder(harness, data);
      try {
        const response = await create(harness, {
          ...data.request,
          environment: { type: "reuse", environmentId: data.environment.id },
        });
        expect(
          response.status,
          JSON.stringify(await readJson(response.clone())),
        ).toBe(201);
        const origin = threadSchema.parse(await readJson(response));
        expect(getThread(harness.db, origin.id)).toMatchObject({
          executionKind: "team-origin",
          status: "idle",
          providerSessionId: null,
        });
        expect(getThreadProvisionContext(harness.db, origin.id)).toBeNull();
        expect(originNativeEvents(harness, origin.id)).toEqual([]);
        const launched = await sendNowAndObserveManagedRoot(harness, origin.id);
        expect(launched.execution.threadId).not.toBe(origin.id);
        expect(launched.launch.originEnvironmentId).toBe(data.environment.id);
        expect(getThread(harness.db, origin.id)).toMatchObject({
          executionKind: "team-origin",
          status: "idle",
          providerSessionId: null,
        });
        expect(originNativeEvents(harness, origin.id)).toEqual([]);
      } finally {
        rpc.unregister();
      }
    });
  });
  it("rejects a provider-to-reuse rewrite that substitutes another environment selection", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      registerTestHostRpcCapture(harness, {
        hostId: data.host.id,
        sessionId: data.session.id,
      });
      const originalPath = "/tmp/origin-pin-rewrite-original";
      const provider = installFakeEnvironmentProvider({
        id: "origin-rewrite-provider",
        pluginId: "origin-rewrite-integration",
        displayName: "Origin rewrite environment",
        requires: {
          projectCheckout: true,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        inputs: z.object({ path: z.string() }),
        decide: () => ({
          action: "wait",
          reason: "Fixture holds the real provider operation",
        }),
      });
      const response = await create(harness, {
        ...data.request,
        environment: {
          type: "provider",
          environmentProviderId: "origin-rewrite-provider",
          machine: { type: "existing", hostId: data.host.id },
          inputs: { path: originalPath },
        },
      });
      expect(
        response.status,
        JSON.stringify(await readJson(response.clone())),
      ).toBe(201);
      const origin = threadSchema.parse(await readJson(response));
      await provider.waitForProvision();
      const current = getThread(harness.db, origin.id);
      if (current?.startupContext == null)
        throw new Error("Expected a persisted provider startup");
      const context = getThreadProvisionContext(harness.db, origin.id);
      if (context === null)
        throw new Error("Expected the owned provisioning operation");
      expect(context.request.environmentIntent).toMatchObject({
        type: "provider",
        selectionResolved: true,
        inputs: { path: originalPath },
      });
      const substitutedId = "env_origin_rewrite_substitution";
      harness.db
        .insert(environments)
        .values({
          id: substitutedId,
          hostId: data.host.id,
          projectId: data.thread.projectId,
          path: "/tmp/origin-pin-rewrite-other",
          status: "ready",
          environmentProviderId: "origin-rewrite-provider",
          environmentProviderSelection: {
            machine: { type: "existing", hostId: data.host.id },
            inputs: { path: "/tmp/origin-pin-rewrite-other" },
          },
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
        .run();
      const previous = jsonObjectSchema.parse(
        JSON.parse(current.startupContext),
      );
      const previousRequest = jsonObjectSchema.parse(previous.request);
      const previousState = jsonObjectSchema.parse(previous.state);
      const rewritten = JSON.stringify({
        ...previous,
        request: {
          ...previousRequest,
          environmentIntent: { type: "reuse", environmentId: substitutedId },
        },
        state: { ...previousState, environmentId: substitutedId },
      });
      expect(() =>
        harness.db.transaction(
          (tx) => {
            tx.update(threads)
              .set({ environmentId: substitutedId })
              .where(eq(threads.id, origin.id))
              .run();
            setStartingThreadProvisioningStartupContext(tx, {
              threadId: origin.id,
              provisioningId: context.state.provisioningId,
              replace: false,
              startupContext: rewritten,
            });
          },
          { behavior: "immediate" },
        ),
      ).toThrow("durable provisioning operation");
      expect(getThread(harness.db, origin.id)).toMatchObject({
        environmentId: null,
        startupContext: current.startupContext,
      });
      expect(
        intentFor(harness, origin.id).resolvedOriginEnvironmentId,
      ).toBeNull();
      expect(harness.db.select().from(agentTeamChatLaunches).all()).toEqual([]);
      expect(originNativeEvents(harness, origin.id)).toEqual([]);
    });
  });
});
