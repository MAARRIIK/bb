import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  admitPreparedAgentTeamChatGroupInTransaction,
  captureAgentTeamChatIntentInTransaction,
  claimPendingAgentTeamChatPreparationInTransaction,
  claimQueuedThreadMessageGroup,
  closeAgentTeamChatLaunchInTransaction,
  completeAgentTeamChatPreparationInTransaction,
  createConnection,
  enqueueAgentTeamTaskInTransaction,
  finishAgentTeamChatQueuePreparationInTransaction,
  getAgentTeamChatLaunch,
  getAgentTeamExecutionByTask,
  getAgentTeamManagedInputByQueue,
  getAgentTeamOriginDelivery,
  getAgentTeamResultByInput,
  getQueuedThreadMessage,
  noopNotifier,
  recordAgentTeamResultInTransaction,
  recordQueuedTaskRunsAdmittedInTransaction,
  bindQueuedTaskRunsToTurnInTransaction,
  settleQueuedTaskRunsForTurnInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  queuedThreadMessages,
  threads,
  type DbConnection,
  type DbNotifier,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
} from "@bb/domain";
import {
  agentTeamOriginDeliveryRecoverySweep,
  agentTeamResultRecoverySweep,
  reconcileAgentTeamThreadInTransaction,
} from "../../src/services/teams/agent-team-results.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { seedThread } from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const source = { providerId: "codex", providerSessionId: null } as const;
function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  const definition = agentTeamDefinitionSchema.parse({
    id: "result-order-team",
    name: "Result order",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "", revision: 0 },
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
        accountBindingId: null,
        instructions: { systemPrompt: "", rules: "", revision: 0 },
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
  const captured = harness.db.transaction((tx) =>
    captureAgentTeamChatIntentInTransaction(tx, {
      projectId: data.thread.projectId,
      originThreadId: data.thread.id,
      identity: {
        operation: "send",
        clientMutationId: "result-order-mutation",
      },
      clientMessageId: "result-order-message",
      source: {
        input: textInput("Visible objective"),
        deliveryMode: "queue",
        sendAt: null,
        dependsOnQueuedMessageIds: [],
        clientLanguage: "ru",
        permissionCeiling: "accept-edits",
        serviceTier: "default",
        requestedEnvironmentIntent: null,
      },
      route: {
        snapshot: definition,
        roleAccountBindings: {},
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
  harness.db.transaction((tx) => {
    const claimed = claimPendingAgentTeamChatPreparationInTransaction(tx, {
      intentId: captured.intent.id,
      expectedGeneration: 0,
      claimToken: "result-order-prepare",
      now: Date.now(),
      leaseUntil: Date.now() + 60_000,
    });
    if (claimed.kind !== "claimed")
      throw new Error("Expected preparation claim");
    const prepared = completeAgentTeamChatPreparationInTransaction(tx, {
      intentId: captured.intent.id,
      generation: claimed.claim.generation,
      claimToken: claimed.claim.claimToken,
      outcome: {
        kind: "prepared",
        executionInput: captured.intent.sourceInput,
      },
      now: Date.now(),
    });
    if (prepared.kind !== "prepared") throw new Error("Expected preparation");
    finishAgentTeamChatQueuePreparationInTransaction(tx, prepared.intent);
  });
  const claims = claimQueuedThreadMessageGroup(
    harness.db,
    harness.hub,
    captured.queuedMessage.id,
    { kind: "explicit-send" },
  );
  if (claims === null) throw new Error("Expected group claim");
  const admitted = harness.db.transaction((tx) =>
    admitPreparedAgentTeamChatGroupInTransaction(tx, {
      originThreadId: data.thread.id,
      claimed: claims,
      policy: "explicit-send",
      daemonSessionId: data.session.id,
      now: Date.now(),
    }),
  );
  if (admitted.kind !== "admitted")
    throw new Error("Expected actual chat admission");
  const root = seedThread(harness.deps, {
    projectId: data.thread.projectId,
    environmentId: data.environment.id,
    parentThreadId: data.thread.id,
    parentNotifications: "off",
    status: "pending",
  });
  const execution = harness.db.transaction((tx) =>
    enqueueAgentTeamTaskInTransaction(tx, {
      taskId: admitted.task.id,
      taskGeneration: 0,
      requestGeneration: 0,
      threadId: root.id,
    }),
  );
  const queue = getQueuedThreadMessage(harness.db, execution.queuedMessageId)!;
  const requestId = encodeClientTurnRequestIdNumber({ value: 43001 });
  const turnId = "terminal-result-order";
  harness.db.transaction((tx) => {
    recordQueuedTaskRunsAdmittedInTransaction(tx, {
      queuedMessages: [queue],
      requestId,
      threadId: root.id,
      source,
    });
    bindQueuedTaskRunsToTurnInTransaction(tx, {
      threadId: root.id,
      requestId,
      turnId,
      source,
    });
    settleQueuedTaskRunsForTurnInTransaction(tx, {
      threadId: root.id,
      turnId,
      source,
      state: "failed",
      failureReason: "Bounded terminal report",
    });
    tx.delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, queue.id))
      .run();
    tx.update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, root.id))
      .run();
  });
  const input = getAgentTeamManagedInputByQueue(harness.db, queue.id)!;
  return {
    ...data,
    admitted,
    root,
    execution,
    queue,
    requestId,
    turnId,
    input,
  };
}
type Fixture = ReturnType<typeof fixture>;
function record(db: DbConnection, data: Fixture) {
  return db.transaction((tx) =>
    recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: data.queue.id,
      requestId: data.requestId,
      turnId: data.turnId,
      source,
      terminalState: "failed",
      output: "Bounded terminal report",
      outputEventSequence: null,
      outputTruncated: false,
    }),
  ).result!;
}
function deliveries(db: DbConnection, data: Fixture) {
  return listEvents(db, { threadId: data.thread.id }).filter(
    (event) =>
      event.type === "system/operation" &&
      JSON.parse(event.data).operation === "agent_team_result",
  );
}
function observations(db: DbConnection, data: Fixture) {
  const values: {
    sequence: number | undefined;
    inTransaction: boolean;
    visible: number;
  }[] = [];
  const notifier: DbNotifier = {
    ...noopNotifier,
    notifyThread(threadId, changes, metadata) {
      if (
        threadId === data.thread.id &&
        changes.includes("events-appended") &&
        metadata?.eventTypes?.includes("system/operation")
      )
        values.push({
          sequence: metadata.timelineSequence,
          inTransaction: db.$client.inTransaction,
          visible: deliveries(db, data).length,
        });
    },
  };
  return { values, notifier };
}

describe("root result delivery precedes launch quiescence", () => {
  it.each([false, true])(
    "delivers an existing=%s report in the null-notifier pass and announces its canonical receipt after commit",
    async (existing) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        if (existing) record(harness.db, data);
        const observed = observations(harness.db, data);
        harness.db.transaction(
          (tx) => {
            reconcileAgentTeamThreadInTransaction(tx, data.root.id, null);
            const result = getAgentTeamResultByInput(tx, data.input.id)!;
            expect(getAgentTeamOriginDelivery(tx, result.id)).toMatchObject({
              status: "delivered",
            });
            expect(
              getAgentTeamChatLaunch(tx, data.admitted.launch.id)?.closeReason,
            ).toBe("root-report");
            expect(
              getAgentTeamExecutionByTask(tx, data.admitted.task.id)
                ?.stopRequestedAt,
            ).not.toBeNull();
            expect(observed.values).toEqual([]);
            reconcileAgentTeamThreadInTransaction(
              tx,
              data.root.id,
              observed.notifier,
            );
            expect(observed.values).toEqual([]);
          },
          { behavior: "immediate" },
        );
        const result = getAgentTeamResultByInput(harness.db, data.input.id)!;
        const receipt = getAgentTeamOriginDelivery(harness.db, result.id)!;
        expect(deliveries(harness.db, data)).toHaveLength(1);
        expect(observed.values).toEqual([
          { sequence: receipt.eventSequence, inTransaction: false, visible: 1 },
        ]);
        harness.db.transaction((tx) =>
          reconcileAgentTeamThreadInTransaction(
            tx,
            data.root.id,
            observed.notifier,
          ),
        );
        expect(deliveries(harness.db, data)).toHaveLength(1);
        expect(observed.values).toEqual(
          Array(2).fill({
            sequence: receipt.eventSequence,
            inTransaction: false,
            visible: 1,
          }),
        );
      });
    },
  );

  it("rolls back result, outbox event and closure together before recovery from reopened SQLite", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const observed = observations(harness.db, data);
      expect(() =>
        harness.db.transaction(
          (tx) => {
            reconcileAgentTeamThreadInTransaction(tx, data.root.id, null);
            reconcileAgentTeamThreadInTransaction(
              tx,
              data.root.id,
              observed.notifier,
            );
            expect(deliveries(harness.db, data)).toHaveLength(1);
            throw new Error("Rollback result delivery");
          },
          { behavior: "immediate" },
        ),
      ).toThrow("Rollback result delivery");
      expect(getAgentTeamResultByInput(harness.db, data.input.id)).toBeNull();
      expect(deliveries(harness.db, data)).toEqual([]);
      expect(
        getAgentTeamChatLaunch(harness.db, data.admitted.launch.id)
          ?.workClosedAt,
      ).toBeNull();
      expect(
        getAgentTeamExecutionByTask(harness.db, data.admitted.task.id)
          ?.stopRequestedAt,
      ).toBeNull();
      expect(observed.values).toEqual([]);
      const reopened = createConnection(harness.db.$client.serialize());
      try {
        const deps = { ...harness.deps, db: reopened };
        await agentTeamResultRecoverySweep(deps).run(deps, Date.now());
        const result = getAgentTeamResultByInput(reopened, data.input.id)!;
        expect(result).not.toBeNull();
        expect(getAgentTeamOriginDelivery(reopened, result.id)).toMatchObject({
          status: "delivered",
          eventSequence: deliveries(reopened, data)[0]!.sequence,
        });
        expect(
          getAgentTeamChatLaunch(reopened, data.admitted.launch.id)
            ?.closeReason,
        ).toBe("root-report");
        await agentTeamOriginDeliveryRecoverySweep(deps).run(deps, Date.now());
        expect(deliveries(reopened, data)).toHaveLength(1);
        await new Promise<void>((resolve) => setImmediate(resolve));
      } finally {
        reopened.$client.close();
      }
    });
  });

  it("keeps a genuine pre-existing Stop suppressed without publishing a result", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const result = record(harness.db, data);
      harness.db.transaction((tx) =>
        closeAgentTeamChatLaunchInTransaction(tx, {
          launchId: data.admitted.launch.id,
          reason: "stop",
          now: Date.now(),
        }),
      );
      expect(
        getAgentTeamExecutionByTask(harness.db, data.admitted.task.id)
          ?.stopRequestedAt,
      ).not.toBeNull();
      await agentTeamOriginDeliveryRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(getAgentTeamOriginDelivery(harness.db, result.id)).toMatchObject({
        status: "suppressed",
      });
      expect(deliveries(harness.db, data)).toEqual([]);
    });
  });
});
