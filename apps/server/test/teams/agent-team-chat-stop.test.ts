import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  admitPreparedAgentTeamChatGroupInTransaction,
  captureAgentTeamChatIntentInTransaction,
  captureProviderAccountBindingInTransaction,
  claimPendingAgentTeamChatPreparationInTransaction,
  claimQueuedThreadMessageGroup,
  completeAgentTeamChatPreparationInTransaction,
  enqueueAgentTeamTaskInTransaction,
  finishAgentTeamChatQueuePreparationInTransaction,
  getActiveAgentTeamChatLaunchForOrigin,
  getAgentTeamChatLaunch,
  getAgentTeamExecutionStop,
  getAgentTeamTask,
  getQueuedThreadMessage,
  getThread,
  listQueuedThreadMessages,
  queuedThreadMessages,
  recordAgentTeamChatLaunchRunningInTransaction,
  recordQueuedTaskRunsAdmittedInTransaction,
  reserveAgentTeamChildTaskInTransaction,
  resolveAgentTeamRoleAccountBindings,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
} from "@bb/db";
import {
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import { agentTeamStopRecoverySweep } from "../../src/services/teams/agent-team-stop.js";
import { reconcileAgentTeamChatLaunch } from "../../src/services/teams/agent-team-chat-lifecycle.js";
import { HostOnlineRpcTimeoutError } from "../../src/ws/hub.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedThread, seedTurnStarted } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "b".repeat(64) },
  account: { id: "origin-stop-owner", userId: "user" },
};

function fixture(
  harness: TestAppHarness,
  executionKind: "provider" | "team-origin",
) {
  const data = seedProviderTransitionInput(harness);
  harness.db
    .update(threads)
    .set({ executionKind })
    .where(eq(threads.id, data.thread.id))
    .run();
  const binding = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: data.host.id,
      providerId: "codex",
      identity,
    }),
  ).binding;
  const definition = agentTeamDefinitionSchema.parse({
    id: "origin-stop-team",
    name: "Origin Stop team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "", revision: 0 },
    limits: { maxConcurrentExecutions: 4, maxTasks: 10, maxDepth: 2 },
    roles: ["lead", "worker"].map((id) => ({
      id,
      name: id,
      kind: id === "lead" ? "orchestrator" : "worker",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      accountBindingId: binding.id,
      instructions: { systemPrompt: id, rules: "", revision: 0 },
      delegation: {
        enabled: id === "lead",
        allowedRoleIds: id === "lead" ? ["worker"] : [],
        maxChildren: id === "lead" ? 3 : 0,
        maxConcurrentChildren: id === "lead" ? 3 : 0,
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
  let sequence = 0;
  const capture = (
    originThreadId = data.thread.id,
    sendAt: number | null = null,
  ) => {
    const key = "origin-stop-" + ++sequence;
    const captured = harness.db.transaction((tx) =>
      captureAgentTeamChatIntentInTransaction(tx, {
        identity: { operation: "send", clientMutationId: key },
        projectId: data.thread.projectId,
        originThreadId,
        clientMessageId: key,
        source: {
          input: textInput(key),
          deliveryMode: "queue",
          sendAt,
          dependsOnQueuedMessageIds: [],
          clientLanguage: "ru",
          permissionCeiling: "accept-edits",
          serviceTier: "default",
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
    if (captured.kind !== "created") throw new Error("Expected capture");
    const claim = harness.db.transaction((tx) =>
      claimPendingAgentTeamChatPreparationInTransaction(tx, {
        intentId: captured.intent.id,
        expectedGeneration: 0,
        claimToken: key,
        now: Date.now(),
        leaseUntil: Date.now() + 60_000,
      }),
    );
    if (claim.kind !== "claimed") throw new Error("Expected preparation claim");
    const prepared = harness.db.transaction((tx) =>
      completeAgentTeamChatPreparationInTransaction(tx, {
        intentId: captured.intent.id,
        generation: claim.claim.generation,
        claimToken: key,
        outcome: {
          kind: "prepared",
          executionInput: captured.intent.sourceInput,
        },
        now: Date.now(),
      }),
    );
    if (prepared.kind !== "prepared")
      throw new Error("Expected prepared input");
    harness.db.transaction((tx) =>
      finishAgentTeamChatQueuePreparationInTransaction(tx, prepared.intent),
    );
    return captured;
  };
  const admit = (captured: ReturnType<typeof capture>) => {
    const claimed = claimQueuedThreadMessageGroup(
      harness.db,
      harness.hub,
      captured.queuedMessage.id,
      { kind: "explicit-send" },
    );
    if (claimed === null) throw new Error("Expected queue claim");
    const admitted = harness.db.transaction((tx) =>
      admitPreparedAgentTeamChatGroupInTransaction(tx, {
        originThreadId: captured.intent.originThreadId,
        claimed,
        policy: "explicit-send",
        daemonSessionId: data.session.id,
        now: Date.now(),
      }),
    );
    if (admitted.kind !== "admitted")
      throw new Error("Expected admission: " + JSON.stringify(admitted));
    return admitted;
  };
  const bind = (taskId: string, parentThreadId: string, admitted = true) => {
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
    if (admitted) {
      const queue = getQueuedThreadMessage(
        harness.db,
        execution.queuedMessageId,
      )!;
      harness.db.transaction((tx) => {
        recordQueuedTaskRunsAdmittedInTransaction(tx, {
          queuedMessages: [queue],
          threadId: thread.id,
          requestId: encodeClientTurnRequestIdNumber({ value: ++sequence }),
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
    return execution;
  };
  const admitted = admit(capture());
  const target = {
    launchId: admitted.launch.id,
    requestId: admitted.request.id,
    requestGeneration: admitted.launch.admissionRequestGeneration,
  };
  const respond = () =>
    registerHostRpcResponder(harness, {
      hostId: data.host.id,
      sessionId: data.session.id,
      handle: async ({ command }) => {
        if (command.type !== "thread.stop")
          throw new Error("Unexpected RPC " + command.type);
        return { ok: true, result: { providerCheckpointId: null } };
      },
    });
  const running = () => {
    const execution = bind(admitted.task.id, data.thread.id);
    harness.db.transaction((tx) =>
      recordAgentTeamChatLaunchRunningInTransaction(tx, {
        launchId: admitted.launch.id,
        executionId: execution.id,
        now: Date.now(),
      }),
    );
    return execution;
  };
  return { ...data, admitted, target, capture, admit, bind, respond, running };
}

function stop(
  harness: TestAppHarness,
  threadId: string,
  team?: { launchId: string; requestId: string; requestGeneration: number },
) {
  return harness.app.request(`/api/v1/threads/${threadId}/stop`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(team === undefined ? {} : { team }),
  });
}

describe.each(["provider", "team-origin"] as const)(
  "scoped origin HTTP Stop (%s)",
  (executionKind) => {
    it("requires an exact target before touching an active team or native origin", async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness, executionKind);
        const root = data.running();
        data.respond();
        const rpc = vi.spyOn(harness.hub, "requestHostOnlineRpc");
        try {
          expect((await stop(harness, data.thread.id)).status).toBe(409);
          expect(
            getAgentTeamTask(harness.db, data.admitted.task.id)?.status,
          ).toBe("queued");
          expect(getAgentTeamExecutionStop(harness.db, root.id)).toBeNull();
          expect(
            getAgentTeamChatLaunch(harness.db, data.target.launchId)
              ?.workClosedAt,
          ).toBeNull();
          expect(rpc).not.toHaveBeenCalled();
        } finally {
          rpc.mockRestore();
        }
      });
    });

    it("stops the exact launch subtree and leaves another origin and unrelated queue intact", async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness, executionKind);
        const root = data.running();
        const child = harness.db.transaction((tx) =>
          reserveAgentTeamChildTaskInTransaction(tx, {
            parentTaskId: data.admitted.task.id,
            parentGeneration: 0,
            requestGeneration: 0,
            roleId: "worker",
            delegationKey: "child",
            prompt: "Child",
          }),
        );
        const childExecution = data.bind(child.id, root.threadId);
        const otherOrigin = seedThread(harness.deps, {
          projectId: data.thread.projectId,
          environmentId: data.environment.id,
          status: "idle",
        });
        const other = data.admit(data.capture(otherOrigin.id));
        const otherExecution = data.bind(other.task.id, otherOrigin.id);
        const pending = data.capture(data.thread.id, Date.now() + 60_000);
        const responder = data.respond();
        const response = await stop(harness, data.thread.id, data.target);
        expect(response.status, await response.clone().text()).toBe(200);
        expect(
          new Set(
            responder.requests.map(({ command }) =>
              command.type === "thread.stop" ? command.threadId : null,
            ),
          ),
        ).toEqual(new Set([root.threadId, childExecution.threadId]));
        expect(
          getAgentTeamChatLaunch(harness.db, data.target.launchId),
        ).toMatchObject({
          phase: "settled",
          closeReason: "stop",
          settlementKind: "cancelled",
        });
        expect(getThread(harness.db, otherExecution.threadId)?.status).toBe(
          "active",
        );
        expect(
          getAgentTeamChatLaunch(harness.db, other.launch.id)?.workClosedAt,
        ).toBeNull();
        expect(
          getQueuedThreadMessage(harness.db, pending.queuedMessage.id)
            ?.teamIntentId,
        ).toBe(pending.intent.id);
        expect(getThread(harness.db, data.thread.id)?.status).toBe("idle");
      });
    });

    it("rejects foreign origin, request and generation correlations without an RPC", async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness, executionKind);
        data.running();
        const otherOrigin = seedThread(harness.deps, {
          projectId: data.thread.projectId,
          environmentId: data.environment.id,
          status: "idle",
        });
        const otherProject = seedProviderTransitionInput(harness);
        data.respond();
        const rpc = vi.spyOn(harness.hub, "requestHostOnlineRpc");
        try {
          for (const [threadId, target] of [
            [otherOrigin.id, data.target],
            [otherProject.thread.id, data.target],
            [data.thread.id, { ...data.target, requestId: "other-request" }],
            [data.thread.id, { ...data.target, requestGeneration: 1 }],
          ] as const) {
            expect((await stop(harness, threadId, target)).status).toBe(409);
          }
          expect(
            getAgentTeamChatLaunch(harness.db, data.target.launchId)
              ?.workClosedAt,
          ).toBeNull();
          expect(rpc).not.toHaveBeenCalled();
        } finally {
          rpc.mockRestore();
        }
      });
    });

    it("settles a launch before root execution without contacting the provider", async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness, executionKind);
        data.respond();
        const rpc = vi.spyOn(harness.hub, "requestHostOnlineRpc");
        try {
          const response = await stop(harness, data.thread.id, data.target);
          expect(response.status, await response.clone().text()).toBe(200);
          expect(
            getAgentTeamChatLaunch(harness.db, data.target.launchId)?.phase,
          ).toBe("settled");
          expect(rpc).not.toHaveBeenCalled();
        } finally {
          rpc.mockRestore();
        }
      });
    });

    it("replays a settled target without stopping the next launch", async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness, executionKind);
        data.running();
        const responder = data.respond();
        expect((await stop(harness, data.thread.id, data.target)).status).toBe(
          200,
        );
        const next = data.admit(data.capture());
        const execution = data.bind(next.task.id, data.thread.id);
        const count = responder.requests.length;
        expect((await stop(harness, data.thread.id, data.target)).status).toBe(
          200,
        );
        expect(responder.requests).toHaveLength(count);
        expect(
          getAgentTeamChatLaunch(harness.db, next.launch.id)?.workClosedAt,
        ).toBeNull();
        expect(getAgentTeamExecutionStop(harness.db, execution.id)).toBeNull();
        expect(getThread(harness.db, execution.threadId)?.status).toBe(
          "active",
        );
        expect(
          getActiveAgentTeamChatLaunchForOrigin(harness.db, data.thread.id)?.id,
        ).toBe(next.launch.id);
      });
    });

    it("keeps the active gate while local idle lacks captured runtime Stop proof, then recovers", async () => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness, executionKind);
        const root = data.running();
        const rpc = vi
          .spyOn(harness.hub, "requestHostOnlineRpc")
          .mockRejectedValue(new HostOnlineRpcTimeoutError());
        try {
          const response = await stop(harness, data.thread.id, data.target);
          expect(response.status, await response.clone().text()).toBe(200);
          expect(await response.json()).toMatchObject({
            ok: true,
            progress: "in-progress",
            status: "idle",
          });
          expect(getThread(harness.db, root.threadId)?.status).toBe("idle");
          expect(
            getAgentTeamChatLaunch(harness.db, data.target.launchId),
          ).toMatchObject({ phase: "settling", settledAt: null });
          expect(
            getAgentTeamExecutionStop(harness.db, root.id)?.stopSettledAt,
          ).toBeNull();
          const pending = data.capture(data.thread.id, Date.now() + 60_000);
          const claimed = claimQueuedThreadMessageGroup(
            harness.db,
            harness.hub,
            pending.queuedMessage.id,
            { kind: "explicit-send" },
          );
          expect(claimed).toBeNull();
          expect(
            getActiveAgentTeamChatLaunchForOrigin(harness.db, data.thread.id)
              ?.id,
          ).toBe(data.target.launchId);
          expect((await stop(harness, data.thread.id)).status).toBe(409);
        } finally {
          rpc.mockRestore();
        }
        data.respond();
        await agentTeamStopRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        await reconcileAgentTeamChatLaunch(harness.deps, data.target.launchId);
        expect(
          getAgentTeamChatLaunch(harness.db, data.target.launchId)?.phase,
        ).toBe("settled");
        expect(
          getAgentTeamExecutionStop(harness.db, root.id)?.stopOutcome,
        ).toBe("runtime-ack");
        expect(
          listQueuedThreadMessages(harness.db, data.thread.id),
        ).toHaveLength(1);
      });
    });
  },
);

it("preserves bodyless native provider Stop", async () => {
  await withTestHarness(async (harness) => {
    const data = seedProviderTransitionInput(harness);
    harness.db
      .update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, data.thread.id))
      .run();
    seedTurnStarted(harness.deps, {
      threadId: data.thread.id,
      environmentId: data.environment.id,
      turnId: "native-stop",
    });
    const responder = registerHostRpcResponder(harness, {
      hostId: data.host.id,
      sessionId: data.session.id,
      handle: async () => ({
        ok: true,
        result: { providerCheckpointId: null },
      }),
    });
    const response = await harness.app.request(
      `/api/v1/threads/${data.thread.id}/stop`,
      { method: "POST" },
    );
    expect(response.status, await response.clone().text()).toBe(200);
    expect(
      responder.requests.some(
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === data.thread.id,
      ),
    ).toBe(true);
    expect(getThread(harness.db, data.thread.id)?.status).toBe("idle");
  });
});
