import { describe, expect, it, vi } from "vitest";
import {
  acceptAgentTeamRequestInTransaction,
  createThread,
  captureProviderAccountBindingInTransaction,
  getAgentTeamRequest,
  getAgentTeamTask,
  getManagedAgentTeamThreadOwner,
  listQueuedThreadMessages,
  readThreadRunState,
  registerAgentTeamGraphScopeInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
  threadMessageMutations,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { agentTeamDefinitionSchema } from "@bb/domain";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import {
  requestThreadStopInTransaction,
  stopThreadForCurrentState,
} from "../../src/services/threads/thread-lifecycle.js";
import {
  retryFailedTurn,
  retryTurnAfterRestart,
} from "../../src/services/threads/turn-retry.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  const account = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: data.host.id,
      providerId: "codex",
      identity: {
        evidenceVersion: 1,
        routeMode: "nativeDirect",
        assurance: "ephemeral-auth-owner-v1",
        profile: { kind: "current", fingerprint: "b".repeat(64) },
        account: { id: "graph-mutator-owner", userId: "user" },
      },
    }),
  ).binding;
  const definition = agentTeamDefinitionSchema.parse({
    id: "mutator-graph-team",
    projectId: data.thread.projectId,
    name: "Graph control mutation guard",
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 4, maxDepth: 1 },
    roles: ["lead", "worker"].map((id) => ({
      id,
      name: id,
      kind: id === "lead" ? "orchestrator" : "worker",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      accountBindingId: account.id,
      instructions: { systemPrompt: id, rules: "", revision: 0 },
      delegation: {
        enabled: false,
        allowedRoleIds: [],
        maxChildren: 0,
        maxConcurrentChildren: 0,
      },
    })),
    edges: [],
    execution: {
      mode: "graph-v1",
      graph: {
        version: 1,
        entryNodeId: "stage",
        nodes: [{ id: "stage", roleId: "worker" }],
        edges: [],
        fanout: "all-matching-edges",
        joins: [],
        limits: {
          maxConcurrentStages: 1,
          maxTransitions: 2,
          maxVisitsPerNode: 2,
          maxTraversalsPerEdge: 2,
          maxReworksPerBranch: 0,
          maxControlTurns: 4,
          deadlineMs: 60_000,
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
  const accepted = harness.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, {
      projectId: data.thread.projectId,
      originThreadId: data.thread.id,
      originRequestId: "guard-request",
      idempotencyKey: "guard-request",
      input: textInput("Accepted graph request"),
      permissionCeiling: "accept-edits",
    }),
  );
  const control = createThread(harness.db, harness.hub, {
    projectId: data.thread.projectId,
    environmentId: data.environment.id,
    providerId: "codex",
    parentThreadId: data.thread.id,
    status: "pending",
    beforeCommit: ({ tx, threadId }) => {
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
  const rpc = registerHostRpcResponder(harness, {
    hostId: data.host.id,
    sessionId: data.session.id,
    handle: ({ command }) => {
      if (command.type !== "thread.stop") throw new Error("Unexpected native RPC");
      return { ok: true, result: { providerCheckpointId: null } };
    },
  });
  return { ...data, accepted, control, rpc };
}

function snapshot(harness: TestAppHarness, data: ReturnType<typeof fixture>) {
  return {
    threads: harness.db.select().from(threads).all(),
    mutations: harness.db.select().from(threadMessageMutations).all(),
    events: listEvents(harness.db, { threadId: data.control.id }),
    run: readThreadRunState(harness.db, data.control.id),
    queue: listQueuedThreadMessages(harness.db, data.control.id),
    request: getAgentTeamRequest(harness.db, data.accepted.request.id),
    task: getAgentTeamTask(harness.db, data.accepted.task.id),
    owner: getManagedAgentTeamThreadOwner(harness.db, data.control.id),
  };
}

async function request(harness: TestAppHarness, path: string, method: string, body?: object) {
  return harness.app.request(path, {
    method,
    ...(body === undefined ? {} : {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
}

const nativeMutators = [
  ["POST", "edit-message", { operationId: "edit-control", input: textInput("Edit") }],
  ["POST", "retry", {}],
  ["POST", "queued-messages/unknown/send", { mode: "auto" }],
  ["PATCH", "queued-messages/unknown/order", { previousQueuedMessageId: null, nextQueuedMessageId: null }],
  ["PATCH", "queued-messages/group-boundary", { expectedGroupedPrefixQueuedMessageIds: ["unknown"], groupBoundaryQueuedMessageId: "unknown" }],
  ["PATCH", "queued-messages/unknown", { expectedUpdatedAt: 0, input: textInput("Edit queue") }],
  ["POST", "queued-messages/unknown/edit-hold", undefined],
  ["DELETE", "queued-messages/unknown/edit-hold", undefined],
  ["DELETE", "queued-messages/unknown", undefined],
  ["POST", "compact", undefined],
  ["POST", "title/regenerate", undefined],
  ["POST", "context/clear", undefined],
  ["POST", "provider-switch/recover", { operationId: "00000000-0000-4000-8000-000000000001" }],
  ["POST", "plan/cancel", undefined],
  ["POST", "goal/clear", undefined],
  ["POST", "archive-all", undefined],
  ["POST", "unarchive", undefined],
  ["POST", "restore-environment", undefined],
  ["PATCH", "", { title: "Retarget native title" }],
  ["PATCH", "", { model: "new-model" }],
  ["PATCH", "", { reasoningLevel: "high" }],
  ["PATCH", "", { sessionOptions: {} }],
  ["DELETE", "", { childThreadsConfirmed: true }],
] as const;

describe("graph control generic mutation boundary", () => {
  it("rejects queue, configuration, native and lifetime mutations before work", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const before = snapshot(harness, data);
      for (const [method, suffix, body] of nativeMutators) {
        const response = await request(harness,
          `/api/v1/threads/${data.control.id}${suffix === "" ? "" : "/" + suffix}`,
          method, body);
        expect(response.status, `${method} ${suffix}: ${await response.clone().text()}`).toBe(409);
        expect(await response.json()).toMatchObject({ code: "agent_team_control_managed" });
        expect(snapshot(harness, data)).toEqual(before);
      }
      expect(data.rpc.requests).toEqual([]);
    });
  });

  it("denies public and low-level native Stop without changing any persisted facts", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const before = snapshot(harness, data);
      const response = await request(harness, `/api/v1/threads/${data.control.id}/stop`, "POST", {});
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "agent_team_control_input_required" });
      expect(() => harness.db.transaction((tx) => requestThreadStopInTransaction({ ...harness.deps, db: tx }, data.control.id)))
        .toThrowError(expect.objectContaining({ body: expect.objectContaining({ code: "agent_team_control_input_required" }) }));
      await expect(stopThreadForCurrentState(harness.deps, data.control, data.environment))
        .rejects.toMatchObject({ body: { code: "agent_team_control_input_required" } });
      expect(snapshot(harness, data)).toEqual(before);
      expect(data.rpc.requests).toEqual([]);
    });
  });

  it("rejects source cloning and unmanaged parent or lifetime injection before provider lookup", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const registrations = vi.spyOn(harness.deps.providerRegistry, "whenRegistrationsSettled");
      const before = snapshot(harness, data);
      const fork = await request(harness, "/api/v1/threads/fork", "POST", { sourceThreadId: data.control.id });
      expect(fork.status).toBe(409);
      expect(await fork.json()).toMatchObject({ code: "agent_team_control_managed" });
      for (const lineage of [
        { sourceThreadId: data.control.id, originKind: "fork" as const },
        { parentThreadId: data.control.id },
        { lifecycleOwnerThreadId: data.control.id },
      ]) {
        await expect(createThreadFromRequest(harness.deps, {
          projectId: data.thread.projectId,
          input: textInput("Unmanaged child"),
          clientMutationId: "unmanaged-injection",
          clientMessageId: "unmanaged-injection",
          origin: "sdk",
          startedOnBehalfOf: null,
          environment: { type: "reuse", environmentId: data.environment.id },
          ...lineage,
        })).rejects.toMatchObject({ body: { code: "agent_team_control_managed" } });
      }
      const reparent = await request(harness, `/api/v1/threads/${data.thread.id}`, "PATCH", { parentThreadId: data.control.id });
      expect(reparent.status).toBe(409);
      expect(await reparent.json()).toMatchObject({ code: "agent_team_control_managed" });
      expect(registrations).not.toHaveBeenCalled();
      expect(snapshot(harness, data)).toEqual(before);
      expect(data.rpc.requests).toEqual([]);
      registrations.mockRestore();
    });
  });

  it("denies retry service entry before it can create or join a queue request", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const before = snapshot(harness, data);
      const args = { thread: data.control, request: { turnRequestId: null, sendAt: null, reason: "Retry" } };
      await expect(retryFailedTurn(harness.deps, args)).rejects.toMatchObject({ body: { code: "agent_team_control_managed" } });
      await expect(retryTurnAfterRestart(harness.deps, { ...args, continuation: "Continue" }))
        .rejects.toMatchObject({ body: { code: "agent_team_control_managed" } });
      expect(snapshot(harness, data)).toEqual(before);
      expect(data.rpc.requests).toEqual([]);
    });
  });

  it("preserves ordinary metadata and idle native Stop", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const update = await request(harness, `/api/v1/threads/${data.thread.id}`, "PATCH", { visibility: "hidden" });
      expect(update.status, await update.clone().text()).toBe(200);
      const stop = await request(harness, `/api/v1/threads/${data.thread.id}/stop`, "POST", {});
      expect(stop.status, await stop.clone().text()).toBe(200);
      expect(await stop.json()).toMatchObject({ ok: true, status: "idle" });
      expect(data.rpc.requests.map(({ command }) => command)).toEqual([expect.objectContaining({
        type: "thread.stop", threadId: data.thread.id, intent: "release",
      })]);
    });
  });
});
