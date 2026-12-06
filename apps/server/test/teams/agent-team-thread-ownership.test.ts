import {
  createQueuedMessageRequestSchema,
  sendMessageRequestSchema,
} from "@bb/server-contract";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceptAgentTeamRequestInTransaction,
  agentTeamGraphScopes,
  cancelAgentTeamTaskTree,
  captureProviderAccountBindingInTransaction,
  closeCancelledAgentTeamGraphScopeInTransaction,
  createThread,
  enqueueAgentTeamTaskInTransaction,
  environments,
  getAgentTeamExecutionByThread,
  getManagedAgentTeamThreadOwner,
  getThread,
  queuedThreadMessages,
  registerAgentTeamGraphScopeInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threadMessageMutations,
  threadTurnRequests,
} from "@bb/db";
import {
  agentTeamDefinitionSchema,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import {
  assertAgentTeamControlHasExecution,
  assertThreadIsNotAgentTeamGraphControl,
  getAgentTeamThreadOwner,
} from "../../src/services/teams/agent-team-thread-ownership.js";
import {
  acceptProjectTeamChatInput,
  reserveProviderChatInput,
} from "../../src/services/teams/agent-team-chat-entry.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { applyAgentTeamRuntimePolicy } from "../../src/services/teams/agent-team-runtime-policy.js";
import { readAgentTeamDestination } from "../../src/services/teams/agent-team-destination.js";
import { startAgentTeamRequest } from "../../src/services/teams/agent-team-launch.js";
import { assertProviderThreadExecution } from "../../src/services/threads/thread-execution-guard.js";
import { handleUpdateEnvironmentDirectoryToolCall } from "../../src/services/threads/thread-environment-directory.js";
import { resolvePluginMention } from "../../src/services/plugins/plugin-agent-contributions.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { requireRegistration } from "../helpers/provider-model-catalogs.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

vi.mock(
  "../../src/services/plugins/plugin-agent-contributions.js",
  async (original) => ({
    ...(await original<
      typeof import("../../src/services/plugins/plugin-agent-contributions.js")
    >()),
    resolvePluginMention: vi.fn(),
  }),
);
afterEach(() => vi.mocked(resolvePluginMention).mockReset());

const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "a".repeat(64) },
  account: { id: "graph-owner", userId: "control-owner" },
};
function fixture(
  harness: TestAppHarness,
  mode: "graph" | "manual" = "graph",
  bindControl = true,
) {
  const data = seedProviderTransitionInput(harness);
  const binding = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: data.host.id,
      providerId: "codex",
      identity,
    }),
  ).binding;
  const role = (id: string, kind: "orchestrator" | "worker") => ({
    id,
    name: id,
    kind,
    providerId: "codex",
    model: "gpt-5",
    reasoningLevel: "medium",
    permissionMode: "accept-edits",
    accountBindingId: binding.id,
    instructions: { systemPrompt: "Frozen " + id, rules: "", revision: 0 },
    delegation: {
      enabled: false,
      allowedRoleIds: [],
      maxChildren: 0,
      maxConcurrentChildren: 0,
    },
  });
  const definition = agentTeamDefinitionSchema.parse({
    id: "server-ownership-team",
    name: "Server ownership",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "chief",
    instructions: { rules: "Frozen team", revision: 0 },
    limits: { maxConcurrentExecutions: 2, maxTasks: 8, maxDepth: 2 },
    roles: [role("chief", "orchestrator"), role("worker", "worker")],
    edges: [],
    ...(mode === "graph"
      ? {
          execution: {
            mode: "graph-v1",
            graph: {
              version: 1,
              entryNodeId: "entry",
              nodes: [{ id: "entry", roleId: "worker" }],
              edges: [],
              fanout: "all-matching-edges",
              joins: [],
              limits: {
                maxConcurrentStages: 1,
                maxTransitions: 8,
                maxVisitsPerNode: 2,
                maxTraversalsPerEdge: 2,
                maxReworksPerBranch: 0,
                maxControlTurns: 8,
                deadlineMs: 60_000,
              },
            },
          },
        }
      : {}),
  });
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  const acceptedArgs = {
    projectId: data.thread.projectId,
    originThreadId: data.thread.id,
    originRequestId: "server-owner-origin",
    idempotencyKey: "server-owner-key",
    input: textInput("Accepted graph objective"),
    permissionCeiling: "accept-edits" as const,
  };
  const accepted = harness.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, acceptedArgs),
  );
  const target = createThread(harness.db, harness.hub, {
    projectId: data.thread.projectId,
    environmentId: data.environment.id,
    providerId: "codex",
    parentThreadId: data.thread.id,
    status: "pending",
    parentNotifications: "off",
    beforeCommit: ({ tx, threadId }) => {
      if (mode === "graph" && bindControl)
        registerAgentTeamGraphScopeInTransaction(tx, {
          requestId: accepted.request.id,
          requestGeneration: accepted.request.generation,
          ownerTaskId: accepted.task.id,
          ownerGeneration: accepted.task.generation,
          controlThreadId: threadId,
          now: Date.now(),
        });
    },
  });
  return {
    ...data,
    definition,
    binding,
    acceptedArgs,
    accepted,
    target: getThread(harness.db, target.id)!,
  };
}
type Fixture = ReturnType<typeof fixture>;
function registerControl(harness: TestAppHarness, data: Fixture) {
  return harness.db.transaction((tx) =>
    registerAgentTeamGraphScopeInTransaction(tx, {
      requestId: data.accepted.request.id,
      requestGeneration: data.accepted.request.generation,
      ownerTaskId: data.accepted.task.id,
      ownerGeneration: data.accepted.task.generation,
      controlThreadId: data.target.id,
      now: Date.now(),
    }),
  );
}
function noRpc(harness: TestAppHarness, data: Fixture) {
  return registerHostRpcResponder(harness, {
    hostId: data.host.id,
    sessionId: data.session.id,
    onMachineEnvironment: () => {},
    handle: ({ command }) => {
      throw new Error("Unexpected ownership test RPC " + command.type);
    },
  });
}
function publicPayload() {
  return {
    clientMutationId: "control-public-mutation",
    clientMessageId: "control-public-message",
    input: [
      {
        type: "text",
        text: "@Task",
        mentions: [
          {
            start: 0,
            end: 5,
            resource: {
              kind: "plugin",
              pluginId: "ownership-fixture",
              itemId: "task",
              label: "Task",
            },
          },
        ],
      },
    ],
  };
}
function assertNoInput(harness: TestAppHarness, data: Fixture) {
  expect(
    harness.db
      .select()
      .from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.threadId, data.target.id))
      .all(),
  ).toEqual([]);
  expect(
    harness.db
      .select()
      .from(threadTurnRequests)
      .where(eq(threadTurnRequests.threadId, data.target.id))
      .all(),
  ).toEqual([]);
  expect(
    harness.db
      .select()
      .from(threadMessageMutations)
      .where(eq(threadMessageMutations.threadId, data.target.id))
      .all(),
  ).toEqual([]);
  expect(getAgentTeamExecutionByThread(harness.db, data.target.id)).toBeNull();
  expect(resolvePluginMention).not.toHaveBeenCalled();
}

describe("registered graph control server ownership", () => {
  it("recognizes bare control without inventing an execution and refuses provider admission", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      expect(
        getAgentTeamExecutionByThread(harness.db, data.target.id),
      ).toBeNull();
      expect(getAgentTeamThreadOwner(harness.db, data.target.id)).toMatchObject(
        {
          kind: "graph-control",
          task: { id: data.accepted.task.id },
          execution: null,
        },
      );
      for (const guard of [
        assertAgentTeamControlHasExecution,
        assertProviderThreadExecution,
      ])
        expect(() => guard(harness.db, data.target.id)).toThrowError(
          expect.objectContaining({
            body: expect.objectContaining({
              code: "agent_team_control_input_required",
            }),
          }),
        );
      expect(() =>
        assertThreadIsNotAgentTeamGraphControl(harness.db, data.target.id),
      ).toThrowError(
        expect.objectContaining({
          body: expect.objectContaining({ code: "agent_team_control_managed" }),
        }),
      );
      assertNoInput(harness, data);
    });
  });

  it("preserves ordinary and actual manual execution admission classifications", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness, "manual");
      expect(getAgentTeamThreadOwner(harness.db, data.thread.id)).toBeNull();
      expect(() =>
        assertProviderThreadExecution(harness.db, data.thread.id),
      ).not.toThrow();
      const execution = harness.db.transaction((tx) =>
        enqueueAgentTeamTaskInTransaction(tx, {
          taskId: data.accepted.task.id,
          taskGeneration: data.accepted.task.generation,
          requestGeneration: data.accepted.request.generation,
          threadId: data.target.id,
        }),
      );
      expect(getAgentTeamThreadOwner(harness.db, data.target.id)).toMatchObject(
        { kind: "execution", execution: { id: execution.id }, scope: null },
      );
      expect(
        getAgentTeamExecutionByThread(harness.db, data.target.id)?.id,
      ).toBe(execution.id);
      expect(() =>
        assertProviderThreadExecution(harness.db, data.target.id),
      ).not.toThrow();
      expect(() =>
        assertThreadIsNotAgentTeamGraphControl(harness.db, data.target.id),
      ).not.toThrow();
      expect(
        reserveProviderChatInput(harness.deps, {
          operation: "send",
          thread: data.target,
          payload: sendMessageRequestSchema.parse({
            ...publicPayload(),
            mode: "auto",
          }),
        }),
      ).toHaveProperty("claim");
    });
  });

  it("refuses final provider reservation when a control registers during the ordinary send preflight await", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness, "graph", false);
      setProjectAgentTeam(harness.db, {
        projectId: data.thread.projectId,
        teamId: null,
        expectedRevision: 1,
      });
      const rpc = noRpc(harness, data);
      try {
        expect(getAgentTeamThreadOwner(harness.db, data.target.id)).toBeNull();
        const accepting = acceptThreadSendRequest(harness.deps, {
          thread: data.target,
          payload: sendMessageRequestSchema.parse({
            ...publicPayload(),
            mode: "auto",
          }),
        }).then(
          () => null,
          (error: unknown) => error,
        );
        registerControl(harness, data);
        const error = await accepting;
        assertNoInput(harness, data);
        expect(error).toMatchObject({
          status: 409,
          body: { code: "agent_team_control_managed" },
        });
        expect(rpc.requests).toEqual([]);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("refuses queue-create reservation after an ordinary preflight loses to actual control registration", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness, "graph", false);
      setProjectAgentTeam(harness.db, {
        projectId: data.thread.projectId,
        teamId: null,
        expectedRevision: 1,
      });
      const args = {
        operation: "queue-create" as const,
        thread: data.target,
        payload: createQueuedMessageRequestSchema.parse(publicPayload()),
      };
      expect(await acceptProjectTeamChatInput(harness.deps, args)).toBeNull();
      registerControl(harness, data);
      expect(() => reserveProviderChatInput(harness.deps, args)).toThrowError(
        expect.objectContaining({
          status: 409,
          body: expect.objectContaining({ code: "agent_team_control_managed" }),
        }),
      );
      assertNoInput(harness, data);
    });
  });

  it("retains closed control ownership after real preexecution cancellation and project detachment", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const owner = getManagedAgentTeamThreadOwner(harness.db, data.target.id);
      if (owner?.kind !== "graph-control")
        throw new Error("Expected scope ownership");
      cancelAgentTeamTaskTree(harness.db, {
        taskId: data.accepted.task.id,
        expectedGeneration: data.accepted.task.generation,
      });
      harness.db.transaction((tx) =>
        closeCancelledAgentTeamGraphScopeInTransaction(tx, {
          scopeId: owner.scope.id,
          now: Date.now(),
        }),
      );
      setProjectAgentTeam(harness.db, {
        projectId: data.thread.projectId,
        teamId: null,
        expectedRevision: 1,
      });
      expect(getAgentTeamThreadOwner(harness.db, data.target.id)).toMatchObject(
        { kind: "graph-control", scope: { phase: "closed" }, execution: null },
      );
      expect(
        readAgentTeamDestination(harness.db, data.target.id),
      ).toMatchObject({ kind: "provider", reason: "managed" });
      expect(() =>
        assertThreadIsNotAgentTeamGraphControl(harness.db, data.target.id),
      ).toThrow();
      expect(() =>
        assertProviderThreadExecution(harness.db, data.target.id),
      ).toThrow();
    });
  });

  it.each(["send", "queued-messages"])(
    "rejects generic %s before callbacks, native reservations or project-team fallback",
    async (operation) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        const rpc = noRpc(harness, data);
        try {
          const response = await harness.app.request(
            `/api/v1/threads/${data.target.id}/${operation}`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                ...publicPayload(),
                ...(operation === "send" ? { mode: "auto" } : {}),
              }),
            },
          );
          expect(response.status).toBe(409);
          expect(await readJson(response)).toMatchObject({
            code: "agent_team_control_input_required",
          });
          assertNoInput(harness, data);
          expect(rpc.requests).toEqual([]);
        } finally {
          rpc.unregister();
        }
      });
    },
  );

  it("fails inconsistent persisted scope ownership as typed409 before resolving input", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const other = harness.db.transaction((tx) =>
        acceptAgentTeamRequestInTransaction(tx, {
          ...data.acceptedArgs,
          originRequestId: "other-origin",
          idempotencyKey: "other-key",
        }),
      );
      const owner = getManagedAgentTeamThreadOwner(harness.db, data.target.id);
      if (owner?.kind !== "graph-control")
        throw new Error("Expected scope ownership");
      harness.db
        .update(agentTeamGraphScopes)
        .set({ ownerTaskId: other.task.id })
        .where(eq(agentTeamGraphScopes.id, owner.scope.id))
        .run();
      const response = await harness.app.request(
        `/api/v1/threads/${data.target.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...publicPayload(), mode: "auto" }),
        },
      );
      expect(response.status).toBe(409);
      expect(await readJson(response)).toMatchObject({
        code: "agent_team_thread_owner_conflict",
      });
      assertNoInput(harness, data);
    });
  });

  it("refuses a bare control directory mutation before provisioning or RPC", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = noRpc(harness, data);
      const before = harness.db.select().from(environments).all();
      try {
        const result = await handleUpdateEnvironmentDirectoryToolCall(
          harness.deps,
          {
            currentEnvironment: data.environment,
            thread: data.target,
            turnId: "control-directory",
            input: { path: "/tmp/m4-control-other-directory" },
          },
        );
        expect(result).toMatchObject({ success: false });
        expect(result.contentItems).toEqual([
          {
            type: "inputText",
            text: expect.stringContaining("original environment"),
          },
        ]);
        expect(harness.db.select().from(environments).all()).toEqual(before);
        expect(getThread(harness.db, data.target.id)?.environmentId).toBe(
          data.environment.id,
        );
        expect(rpc.requests).toEqual([]);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("rechecks new control ownership in the final cwd transaction after asynchronous provisioning", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness, "graph", false);
      const path = "/tmp/m4-control-racing-directory";
      let registered = false;
      const rpc = registerHostRpcResponder(harness, {
        hostId: data.host.id,
        sessionId: data.session.id,
        onMachineEnvironment: () => {},
        handle: ({ command }) => {
          if (command.type !== "environment.attach")
            throw new Error("Unexpected cwd race RPC " + command.type);
          registerControl(harness, data);
          registered = true;
          return {
            ok: true,
            result: {
              path,
              isGitRepo: false,
              isWorktree: false,
              branchName: null,
              defaultBranch: null,
              transcript: [],
            },
          };
        },
      });
      try {
        const result = await handleUpdateEnvironmentDirectoryToolCall(
          harness.deps,
          {
            currentEnvironment: data.environment,
            thread: data.target,
            turnId: "directory-race",
            input: { path },
          },
        );
        expect(registered).toBe(true);
        expect(result.success).toBe(false);
        expect(result.contentItems).toEqual([
          {
            type: "inputText",
            text: expect.stringContaining("original environment"),
          },
        ]);
        expect(getAgentTeamThreadOwner(harness.db, data.target.id)?.kind).toBe(
          "graph-control",
        );
        expect(getThread(harness.db, data.target.id)?.environmentId).toBe(
          data.environment.id,
        );
        assertNoInput(harness, data);
      } finally {
        rpc.unregister();
      }
    });
  });

  it("applies native-subagent isolation before the first control execution", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const registration = requireRegistration(harness, "codex");
      expect(registration.pluginId).toBe("provider-codex");
      expect(registration.bridgeOptions.managedNativeSubagentsPolicy).toBe(
        "disabled-v1",
      );
      expect(
        applyAgentTeamRuntimePolicy(harness.deps, {
          threadId: data.target.id,
          providerId: "codex",
          providerOptions: { keep: "value" },
        }),
      ).toEqual({
        keep: "value",
        providerSubagentsEnabled: false,
        managedNativeSubagentsDisabled: true,
      });
      expect(
        getAgentTeamExecutionByThread(harness.db, data.target.id),
      ).toBeNull();
    });
  });

  it("rejects manual launch of an internal graph request before creator, model or native callbacks", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const rpc = noRpc(harness, data);
      try {
        await expect(
          startAgentTeamRequest(harness.deps, data.acceptedArgs),
        ).rejects.toMatchObject({
          body: { code: "agent_team_graph_unsupported" },
        });
        assertNoInput(harness, data);
        expect(rpc.requests).toEqual([]);
      } finally {
        rpc.unregister();
      }
    });
  });
});
