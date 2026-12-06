import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  acceptAgentTeamRequestInTransaction,
  reserveAgentTeamChildTaskInTransaction,
  enqueueAgentTeamTaskInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  cancelAgentTeamTaskTree,
  getAgentTeamExecutionStop,
  getAgentTeamTask,
  createConnection,
  getThread,
  getQueuedThreadMessage,
  readThreadRunState,
  getSweepItemFailure,
  recordQueuedTaskRunsAdmittedInTransaction,
  queuedThreadMessages,
  agentTeamTasks,
  threads,
  type DbConnection,
} from "@bb/db";
import {
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
} from "@bb/domain";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { seedThread, seedTurnStarted } from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  waitForQueuedCommand,
  reportQueuedCommandSuccess,
} from "../helpers/commands.js";
import { HostOnlineRpcTimeoutError } from "../../src/ws/hub.js";
import { reconcileDaemonReportedThreads } from "../../src/services/threads/thread-lifecycle.js";
import {
  stopAgentTeamTaskTree,
  agentTeamStopRecoverySweep,
} from "../../src/services/teams/agent-team-stop.js";

function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  const role = (
    id: string,
    kind: "orchestrator" | "worker",
    allowedRoleIds: string[],
  ) => ({
    id,
    name: id,
    kind,
    providerId: "codex",
    model: "gpt-5",
    reasoningLevel: "medium",
    permissionMode: "accept-edits",
    accountBindingId: null,
    instructions: { systemPrompt: id, rules: "", revision: 0 },
    delegation: {
      enabled: allowedRoleIds.length > 0,
      allowedRoleIds,
      maxChildren: allowedRoleIds.length ? 6 : 0,
      maxConcurrentChildren: allowedRoleIds.length ? 4 : 0,
    },
  });
  const definition = agentTeamDefinitionSchema.parse({
    id: "stop-team",
    name: "Team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Rules", revision: 0 },
    limits: { maxConcurrentExecutions: 4, maxTasks: 20, maxDepth: 3 },
    roles: [
      role("lead", "orchestrator", ["worker"]),
      role("worker", "worker", ["reviewer"]),
      role("reviewer", "worker", []),
    ],
    edges: [],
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
      originRequestId: "request",
      idempotencyKey: "request",
      input: textInput("Task"),
      permissionCeiling: "accept-edits",
    }),
  );
  let sequence = 20;
  const bind = (taskId: string, parentThreadId: string, active = true) => {
    const thread = seedThread(harness.deps, {
      projectId: data.thread.projectId,
      environmentId: data.environment.id,
      parentThreadId,
      status: "pending",
      parentNotifications: "off",
    });
    const execution = harness.db.transaction((tx) =>
      enqueueAgentTeamTaskInTransaction(tx, {
        taskId,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId: thread.id,
      }),
    );
    if (active) {
      const queue = getQueuedThreadMessage(
        harness.db,
        execution.queuedMessageId,
      )!;
      harness.db.transaction((tx) => {
        recordQueuedTaskRunsAdmittedInTransaction(tx, {
          queuedMessages: [queue],
          threadId: thread.id,
          requestId: encodeClientTurnRequestIdNumber({ value: sequence++ }),
          source: { providerId: "codex", providerSessionId: null },
        });
        tx.delete(queuedThreadMessages)
          .where(eq(queuedThreadMessages.id, queue.id))
          .run();
        tx.update(threads)
          .set({ status: "active" })
          .where(eq(threads.id, thread.id))
          .run();
      });
      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        environmentId: data.environment.id,
        turnId: "turn-" + taskId,
      });
    }
    return {
      taskId,
      threadId: thread.id,
      executionId: execution.id,
      queueId: execution.queuedMessageId,
    };
  };
  const child = (parentTaskId: string, roleId: string, key: string) =>
    harness.db.transaction((tx) =>
      reserveAgentTeamChildTaskInTransaction(tx, {
        parentTaskId,
        parentGeneration: 0,
        requestGeneration: 0,
        roleId,
        delegationKey: key,
        prompt: key,
      }),
    );
  const respond = () =>
    registerHostRpcResponder(harness, {
      hostId: data.host.id,
      sessionId: data.session.id,
      handle: async () => ({
        ok: true,
        result: { providerCheckpointId: null },
      }),
    });
  return { ...data, ...accepted, bind, child, respond };
}

describe("durable scoped team Stop", () => {
  it("backs off an idle target with no environment instead of treating an unconfirmed attempt as successful", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id);
      harness.db
        .update(threads)
        .set({ status: "idle", environmentId: null })
        .where(eq(threads.id, root.threadId))
        .run();
      const result = await stopAgentTeamTaskTree(harness.deps, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      expect(result.executions[0]?.status).toBe("pending");
      await agentTeamStopRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(
        getSweepItemFailure(harness.db, {
          sweep: "agent-team-stop-recovery",
          itemKey: root.executionId,
        })?.attempts,
      ).toBe(1);
      expect(
        getAgentTeamExecutionStop(harness.db, root.executionId)?.stopSettledAt,
      ).toBeNull();
    });
  });
  it("keeps a retained response pending until a subsequent Stop is acknowledged", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id);
      const stopping = stopAgentTeamTaskTree(harness.deps, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      const first = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === root.threadId,
      );
      await reportQueuedCommandSuccess(harness, first, {
        providerCheckpointId: null,
        activeTurnRetained: true,
      });
      expect(
        getAgentTeamExecutionStop(harness.db, root.executionId)?.stopSettledAt,
      ).toBeNull();
      const retry = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === root.threadId,
      );
      await reportQueuedCommandSuccess(harness, retry, {
        providerCheckpointId: null,
      });
      expect((await stopping).executions[0]?.outcome).toBe("runtime-ack");
    });
  });

  it("records a confirmed missing runtime instead of reporting an unreachable host as stopped", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id);
      registerHostRpcResponder(harness, {
        hostId: data.host.id,
        sessionId: data.session.id,
        handle: async () => ({
          ok: false,
          errorCode: "unknown_environment",
          errorMessage: "Runtime is gone",
        }),
      });
      const result = await stopAgentTeamTaskTree(harness.deps, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      expect(result.executions[0]).toMatchObject({
        status: "settled",
        outcome: "runtime-gone",
      });
      expect(
        getAgentTeamExecutionStop(harness.db, root.executionId)?.stopSettledAt,
      ).not.toBeNull();
    });
  });

  it("reconciles an unconfirmed Stop from an authoritative empty daemon report", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id);
      const rpc = vi
        .spyOn(harness.hub, "requestHostOnlineRpc")
        .mockRejectedValue(new HostOnlineRpcTimeoutError());
      await stopAgentTeamTaskTree(harness.deps, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      rpc.mockRestore();
      await reconcileDaemonReportedThreads(harness.deps, {
        hostId: data.host.id,
        sameDaemonInstance: false,
        activeThreadIds: [],
        turnCommandThreadIds: [],
        undeliveredEventThreadIds: [],
      });
      expect(
        getAgentTeamExecutionStop(harness.db, root.executionId)?.stopOutcome,
      ).toBe("runtime-gone");
    });
  });

  it("commits cancellation and runtime intent before the RPC and persists confirmation with the answer", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id);
      const stopping = stopAgentTeamTaskTree(harness.deps, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      const command = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === root.threadId,
      );
      expect(getAgentTeamTask(harness.db, root.taskId)?.status).toBe(
        "cancelled",
      );
      expect(
        readThreadRunState(harness.db, root.threadId).stop?.ackedAt,
      ).toBeNull();
      expect(
        getAgentTeamExecutionStop(harness.db, root.executionId)?.stopSettledAt,
      ).toBeNull();
      await reportQueuedCommandSuccess(harness, command, {
        providerCheckpointId: null,
      });
      const result = await stopping;
      expect(result.executions[0]).toMatchObject({
        status: "settled",
        outcome: "runtime-ack",
      });
      const reopened = createConnection(harness.db.$client.serialize());
      try {
        expect(
          getAgentTeamExecutionStop(reopened, root.executionId)?.stopOutcome,
        ).toBe("runtime-ack");
      } finally {
        reopened.$client.close();
      }
    });
  });

  it("stops a specialist and grandchild while leaving the orchestrator and sibling active", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id);
      const workerTask = data.child(data.task.id, "worker", "worker");
      const siblingTask = data.child(data.task.id, "worker", "sibling");
      const worker = data.bind(workerTask.id, root.threadId);
      const sibling = data.bind(siblingTask.id, root.threadId);
      const nestedTask = data.child(workerTask.id, "reviewer", "nested");
      const nested = data.bind(nestedTask.id, worker.threadId);
      const responder = data.respond();
      const result = await stopAgentTeamTaskTree(harness.deps, {
        taskId: workerTask.id,
        expectedGeneration: 0,
      });
      const stopped = responder.requests.flatMap(({ command }) =>
        command.type === "thread.stop" ? [command.threadId] : [],
      );
      expect(new Set(stopped)).toEqual(
        new Set([worker.threadId, nested.threadId]),
      );
      expect(
        result.executions.every((execution) => execution.status === "settled"),
      ).toBe(true);
      expect(getThread(harness.db, root.threadId)?.status).toBe("active");
      expect(getThread(harness.db, sibling.threadId)?.status).toBe("active");
      expect(getAgentTeamTask(harness.db, siblingTask.id)?.status).toBe(
        "queued",
      );
    });
  });

  it("settles an undispatched target without contacting a provider", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id, false);
      const rpc = vi.spyOn(harness.hub, "requestHostOnlineRpc");
      const result = await stopAgentTeamTaskTree(harness.deps, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      expect(result.executions[0]).toMatchObject({
        status: "settled",
        outcome: "never-started",
      });
      expect(getQueuedThreadMessage(harness.db, root.queueId)).toBeNull();
      expect(rpc).not.toHaveBeenCalled();
    });
  });

  it("keeps timeout unconfirmed even after the local thread becomes idle, then recovers", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id);
      const rpc = vi
        .spyOn(harness.hub, "requestHostOnlineRpc")
        .mockRejectedValue(new HostOnlineRpcTimeoutError());
      const result = await stopAgentTeamTaskTree(harness.deps, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      expect(getThread(harness.db, root.threadId)?.status).toBe("idle");
      expect(result.executions[0]).toMatchObject({
        status: "pending",
        outcome: null,
        settledAt: null,
      });
      rpc.mockRestore();
      const responder = data.respond();
      await agentTeamStopRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(
        getAgentTeamExecutionStop(harness.db, root.executionId)?.stopOutcome,
      ).toBe("runtime-ack");
      expect(
        responder.requests.some(
          ({ command }) =>
            command.type === "thread.stop" && command.intent === "release",
        ),
      ).toBe(true);
    });
  });

  it("recovers persisted cancellation with a fresh database connection and never replays settled targets", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id);
      cancelAgentTeamTaskTree(harness.db, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      const reopened: DbConnection = createConnection(
        harness.db.$client.serialize(),
      );
      try {
        const deps = { ...harness.deps, db: reopened };
        const responder = data.respond();
        await agentTeamStopRecoverySweep(deps).run(deps, Date.now());
        expect(
          getAgentTeamExecutionStop(reopened, root.executionId)?.stopOutcome,
        ).toBe("runtime-ack");
        const count = responder.requests.length;
        await agentTeamStopRecoverySweep(deps).run(deps, Date.now());
        expect(responder.requests).toHaveLength(count);
      } finally {
        reopened.$client.close();
      }
    });
  });

  it("includes a completed task's live runtime without discarding the accepted result", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id);
      harness.db
        .update(agentTeamTasks)
        .set({ status: "completed", result: "Verified output" })
        .where(eq(agentTeamTasks.id, data.task.id))
        .run();
      data.respond();
      const result = await stopAgentTeamTaskTree(harness.deps, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      expect(result.executions[0]?.status).toBe("settled");
      expect(getThread(harness.db, root.threadId)?.status).toBe("idle");
      expect(getAgentTeamTask(harness.db, data.task.id)).toMatchObject({
        status: "completed",
        result: "Verified output",
      });
    });
  });

  it("does not stop a replacement provider session or silently replace its captured target", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.task.id, data.thread.id);
      cancelAgentTeamTaskTree(harness.db, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      harness.db
        .update(threads)
        .set({ providerSessionId: "replacement" })
        .where(eq(threads.id, root.threadId))
        .run();
      const responder = data.respond();
      const result = await stopAgentTeamTaskTree(harness.deps, {
        taskId: data.task.id,
        expectedGeneration: 0,
      });
      expect(result.executions[0]?.status).toBe("unavailable");
      expect(responder.requests).toHaveLength(0);
      expect(
        getAgentTeamExecutionStop(harness.db, root.executionId)
          ?.stopProviderSessionId,
      ).toBeNull();
      expect(getThread(harness.db, root.threadId)?.status).toBe("active");
    });
  });
});
