import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import {
  acceptAgentTeamRequestInTransaction,
  agentTeamManagedInputs,
  archiveThread,
  bindQueuedTaskRunsToTurnInTransaction,
  cancelAgentTeamTaskTree,
  createConnection,
  enqueueAgentTeamTaskInTransaction,
  events,
  getAgentTeamManagedInputByQueue,
  getAgentTeamResultByInput,
  getQueuedThreadMessage,
  listAgentTeamInputsNeedingReconciliation,
  listSweepItemFailures,
  queuedTaskRuns,
  queuedThreadMessages,
  recordManagedYieldInTransaction,
  recordAgentTeamResultInTransaction,
  recordQueuedTaskRunsAdmittedInTransaction,
  reserveAgentTeamChildTaskInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  settleQueuedTaskRunsForTurnInTransaction,
  threads,
} from "@bb/db";
import {
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
} from "@bb/domain";
import {
  agentTeamResultRecoverySweep,
  reconcileAgentTeamThreadInTransaction,
} from "../../src/services/teams/agent-team-results.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { listQueuedThreadCommands } from "../helpers/commands.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import {
  seedThread,
  seedThreadIdentity,
  seedTurnStarted,
} from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  createTestAppHarness,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const source = { providerId: "codex", providerSessionId: null } as const;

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
      maxChildren: allowedRoleIds.length,
      maxConcurrentChildren: allowedRoleIds.length,
    },
  });
  const definition = agentTeamDefinitionSchema.parse({
    id: "result-recovery-team",
    name: "Recovery",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 10, maxDepth: 1 },
    roles: [
      role("lead", "orchestrator", ["worker"]),
      role("worker", "worker", []),
    ],
    edges: [],
  });
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  return data;
}

type Fixture = ReturnType<typeof fixture>;

function bindAndAdmit(
  harness: TestAppHarness,
  data: Fixture,
  taskId: string,
  parentThreadId: string,
  value: number,
) {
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
  seedThreadIdentity(harness.deps, {
    threadId: thread.id,
    environmentId: data.environment.id,
    providerThreadId: `native-${thread.id}`,
  });
  seedTurnStarted(harness.deps, {
    threadId: thread.id,
    environmentId: data.environment.id,
    providerThreadId: `native-${thread.id}`,
    turnId: `recovery-turn-${value}`,
  });
  const queue = getQueuedThreadMessage(harness.db, execution.queuedMessageId)!;
  const requestId = encodeClientTurnRequestIdNumber({ value });
  const turnId = `recovery-turn-${value}`;
  harness.db.transaction((tx) => {
    recordQueuedTaskRunsAdmittedInTransaction(tx, {
      queuedMessages: [queue],
      requestId,
      threadId: thread.id,
      source,
    });
    bindQueuedTaskRunsToTurnInTransaction(tx, {
      threadId: thread.id,
      requestId,
      turnId,
      source,
    });
    tx.update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, thread.id))
      .run();
    tx.delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, queue.id))
      .run();
  });
  return {
    thread,
    execution,
    queue,
    requestId,
    turnId,
    input: getAgentTeamManagedInputByQueue(harness.db, queue.id)!,
  };
}

function waitingParent(
  harness: TestAppHarness,
  data: Fixture,
  index: number,
  createdAt: number,
  cancelChild: boolean,
) {
  const accepted = harness.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, {
      projectId: data.thread.projectId,
      originThreadId: data.thread.id,
      originRequestId: `recovery-request-${index}`,
      idempotencyKey: `recovery-request-${index}`,
      input: textInput("Parent"),
      permissionCeiling: "accept-edits",
    }),
  );
  const parent = bindAndAdmit(
    harness,
    data,
    accepted.task.id,
    data.thread.id,
    4000 + index,
  );
  const child = harness.db.transaction((tx) =>
    reserveAgentTeamChildTaskInTransaction(tx, {
      parentTaskId: accepted.task.id,
      parentGeneration: 0,
      requestGeneration: 0,
      delegationKey: "worker",
      roleId: "worker",
      prompt: "Child",
    }),
  );
  harness.db.transaction((tx) => {
    recordManagedYieldInTransaction(tx, {
      inputId: parent.input.id,
      requestId: parent.requestId,
      turnId: parent.turnId,
      source,
      awaitedTaskIds: [child.id],
    });
    settleQueuedTaskRunsForTurnInTransaction(tx, {
      threadId: parent.thread.id,
      turnId: parent.turnId,
      source,
      state: "succeeded",
      failureReason: null,
    });
    tx.update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, parent.thread.id))
      .run();
    tx.update(agentTeamManagedInputs)
      .set({ createdAt })
      .where(eq(agentTeamManagedInputs.id, parent.input.id))
      .run();
  });
  if (cancelChild)
    cancelAgentTeamTaskTree(harness.db, {
      taskId: child.id,
      expectedGeneration: 0,
    });
  return { ...parent, child, accepted };
}

function continuations(harness: TestAppHarness) {
  return harness.db
    .select()
    .from(agentTeamManagedInputs)
    .where(eq(agentTeamManagedInputs.kind, "child-results"))
    .all();
}

describe("agent team result recovery fairness", () => {
  it.each([false, true])(
    "restores a committed child result before handoff with Stop=%s",
    async (stopped) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        const parent = waitingParent(harness, data, 300, Date.now(), false);
        const child = bindAndAdmit(
          harness,
          data,
          parent.child.id,
          parent.thread.id,
          6000,
        );
        const result = harness.db.transaction((tx) => {
          settleQueuedTaskRunsForTurnInTransaction(tx, {
            threadId: child.thread.id,
            turnId: child.turnId,
            source,
            state: "succeeded",
            failureReason: null,
          });
          tx.update(threads)
            .set({ status: "idle" })
            .where(eq(threads.id, child.thread.id))
            .run();
          tx.insert(events)
            .values({
              id: "crash-child-message",
              threadId: child.thread.id,
              environmentId: data.environment.id,
              scopeKind: "turn",
              turnId: child.turnId,
              providerId: source.providerId,
              providerSessionId: source.providerSessionId,
              sequence: 3,
              type: "item/completed",
              itemKind: "agentMessage",
              itemId: "crash-child-message",
              parentToolCallId: null,
              data: JSON.stringify({
                providerThreadId: `native-${child.thread.id}`,
                item: {
                  type: "agentMessage",
                  id: "crash-child-message",
                  text: "Durable child result before handoff",
                },
              }),
              createdAt: Date.now(),
            })
            .run();
          return recordAgentTeamResultInTransaction(tx, {
            queuedMessageId: child.queue.id,
            requestId: child.requestId,
            turnId: child.turnId,
            source,
            terminalState: "succeeded",
            output: "Durable child result before handoff",
            outputEventSequence: 3,
            outputTruncated: false,
          }).result!;
        });
        expect(continuations(harness)).toEqual([]);
        const dbPath = join(harness.config.dataDir, "child-handoff.db");
        await harness.db.$client.backup(dbPath);
        const reopened = createConnection(dbPath);
        const restored = await createTestAppHarness({ database: reopened });
        try {
          expect(restored.hub).not.toBe(harness.hub);
          expect(restored.deps.lifecycleDedupers).not.toBe(
            harness.deps.lifecycleDedupers,
          );
          if (stopped)
            cancelAgentTeamTaskTree(restored.db, {
              taskId: parent.accepted.task.id,
              expectedGeneration: 0,
            });
          const sweep = agentTeamResultRecoverySweep(restored.deps);
          await sweep.run(restored.deps, Date.now());
          await sweep.run(restored.deps, Date.now());
          const resumed = continuations(restored);
          if (stopped) expect(resumed).toEqual([]);
          else {
            expect(resumed).toHaveLength(1);
            expect(resumed[0]).toMatchObject({
              executionId: parent.execution.id,
              resultIds: [result.id],
            });
            expect(
              getAgentTeamManagedInputByQueue(restored.db, parent.queue.id)
                ?.awaitedTaskIds,
            ).toEqual([parent.child.id]);
            expect(
              getQueuedThreadMessage(restored.db, resumed[0]!.queuedMessageId),
            ).toMatchObject({ threadId: parent.thread.id });
          }
          expect(
            getAgentTeamResultByInput(restored.db, child.input.id),
          ).toEqual(result);
          await new Promise<void>((resolve) => setImmediate(resolve));
          await restored.deps.lifecycleDedupers.queuedMessageDispatch.run(
            parent.thread.id,
            async () => {},
          );
        } finally {
          await restored.cleanup();
          reopened.$client.close();
        }
      });
    },
  );

  it("backs off 128 archived yields and reaches the next healthy wait while late events remain harmless", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const createdAt = Date.now() - 1000;
      const blocked = Array.from({ length: 128 }, (_, index) => {
        const parent = waitingParent(
          harness,
          data,
          index,
          createdAt + index,
          true,
        );
        archiveThread(harness.db, harness.hub, parent.thread.id);
        return parent;
      });
      const healthy = waitingParent(harness, data, 128, createdAt + 128, true);
      harness.db
        .update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, healthy.thread.id))
        .run();
      const blockedIds = blocked.map((parent) => parent.input.id);
      expect(
        listAgentTeamInputsNeedingReconciliation(harness.db, {
          limit: 128,
        }).map((entry) => entry.input.id),
      ).toEqual(blockedIds);
      expect(
        harness.db.transaction((tx) =>
          reconcileAgentTeamThreadInTransaction(
            tx,
            blocked[0]!.thread.id,
            null,
          ),
        ),
      ).toEqual([]);
      expect(continuations(harness)).toEqual([]);
      const now = Date.now();
      const sweep = agentTeamResultRecoverySweep(harness.deps);
      await sweep.run(harness.deps, now);
      const failures = listSweepItemFailures(harness.db, sweep.name);
      expect(new Set(failures.map((failure) => failure.itemKey))).toEqual(
        new Set(blockedIds),
      );
      expect(
        failures.every(
          (failure) => failure.attempts === 1 && failure.retryAt > now,
        ),
      ).toBe(true);
      expect(continuations(harness)).toEqual([]);
      expect(
        listAgentTeamInputsNeedingReconciliation(harness.db, {
          limit: 128,
          excludeInputIds: failures.map((failure) => failure.itemKey),
        }).map((entry) => entry.input.id),
      ).toEqual([healthy.input.id]);
      await sweep.run(harness.deps, now);
      const [continuation] = continuations(harness);
      expect(continuations(harness)).toHaveLength(1);
      expect(continuation).toMatchObject({
        executionId: healthy.execution.id,
        idempotencyKey: `yield:${healthy.input.id}`,
      });
      expect(listSweepItemFailures(harness.db, sweep.name)).toEqual(failures);
      await new Promise<void>((resolve) => setImmediate(resolve));
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: healthy.thread.id,
      });
      expect(
        getQueuedThreadMessage(harness.db, continuation!.queuedMessageId),
      ).not.toBeNull();
      expect(
        harness.db
          .select()
          .from(queuedTaskRuns)
          .where(
            eq(queuedTaskRuns.queuedMessageId, continuation!.queuedMessageId),
          )
          .get(),
      ).toMatchObject({ state: "queued", requestId: null });
      expect(
        listQueuedThreadCommands(harness, "thread.start", healthy.thread.id),
      ).toEqual([]);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", healthy.thread.id),
      ).toEqual([]);
    });
  });

  it("commits a fresh child report even when its archived parent cannot resume", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const parent = waitingParent(
        harness,
        data,
        200,
        Date.now() - 1000,
        false,
      );
      const child = bindAndAdmit(
        harness,
        data,
        parent.child.id,
        parent.thread.id,
        5000,
      );
      archiveThread(harness.db, harness.hub, parent.thread.id);
      harness.db.transaction((tx) => {
        settleQueuedTaskRunsForTurnInTransaction(tx, {
          threadId: child.thread.id,
          turnId: child.turnId,
          source,
          state: "succeeded",
          failureReason: null,
        });
        tx.insert(events)
          .values({
            id: "recovery-audit-message",
            threadId: child.thread.id,
            environmentId: data.environment.id,
            scopeKind: "turn",
            turnId: child.turnId,
            providerId: source.providerId,
            providerSessionId: source.providerSessionId,
            sequence: 3,
            type: "item/completed",
            itemKind: "agentMessage",
            itemId: "recovery-audit-message",
            parentToolCallId: null,
            data: JSON.stringify({
              providerThreadId: `native-${child.thread.id}`,
              item: {
                type: "agentMessage",
                id: "recovery-audit-message",
                text: "Durable raw audit",
              },
            }),
            createdAt: Date.now(),
          })
          .run();
      });
      const now = Date.now();
      const sweep = agentTeamResultRecoverySweep(harness.deps);
      await sweep.run(harness.deps, now);
      expect(
        getAgentTeamResultByInput(harness.db, child.input.id),
      ).toMatchObject({
        output: "Durable raw audit",
        verdict: "unverified",
        outputEventSequence: 3,
      });
      expect(continuations(harness)).toEqual([]);
      await sweep.run(harness.deps, now);
      expect(
        listSweepItemFailures(harness.db, sweep.name).map(
          (failure) => failure.itemKey,
        ),
      ).toEqual([parent.input.id]);
      expect(
        getAgentTeamResultByInput(harness.db, child.input.id)?.verdict,
      ).toBe("unverified");
    });
  });
});
