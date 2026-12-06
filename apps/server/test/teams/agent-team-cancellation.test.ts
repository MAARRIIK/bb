import { join } from "node:path";
import { stopAgentTeamTaskTree } from "../../src/services/teams/agent-team-stop.js";
import { agentTeamResultRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  acceptAgentTeamRequestInTransaction,
  cancelAgentTeamTaskTree,
  enqueueAgentTeamTaskInTransaction,
  enqueueAgentTeamContinuationInTransaction,
  getAgentTeamManagedInputByQueue,
  getAgentTeamTaskCancellation,
  listAgentTeamCancellationsForInput,
  createConnection,
  getQueuedThreadMessage,
  recordManagedYieldInTransaction,
  reserveAgentTeamChildTaskInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  agentTeamDefinitionSchema,
  turnRequestEventDataSchema,
  turnScope,
  type ThreadEvent,
} from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import { sendNextQueuedMessageIfPresent } from "../../src/services/threads/queued-messages.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  internalAuthHeaders,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { seedThread, seedThreadIdentity } from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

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
      maxChildren: allowedRoleIds.length ? 4 : 0,
      maxConcurrentChildren: allowedRoleIds.length ? 1 : 0,
    },
  });
  const definition = agentTeamDefinitionSchema.parse({
    id: "hierarchy-team",
    name: "Team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 10, maxDepth: 3 },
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
      input: textInput("Root"),
      permissionCeiling: "accept-edits",
    }),
  );
  const child = (parentTaskId: string, roleId: string, key = roleId) =>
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
  const bind = (taskId: string, parentThreadId: string, ready = true) => {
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
    if (ready)
      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, thread.id))
        .run();
    if (ready)
      seedThreadIdentity(harness.deps, {
        threadId: thread.id,
        environmentId: data.environment.id,
        providerThreadId: `native-${thread.id}`,
      });
    return {
      taskId,
      threadId: thread.id,
      execution,
      queueId: execution.queuedMessageId,
    };
  };
  return { ...data, accepted, child, bind };
}

function requests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}

async function post(
  harness: TestAppHarness,
  sessionId: string,
  threadId: string,
  events: ThreadEvent[],
) {
  const response = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId,
      eventGroups: groupHostDaemonEvents(
        events.map((event) => ({ threadId, source, event })),
      ),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

async function start(
  harness: TestAppHarness,
  sessionId: string,
  threadId: string,
  turnId: string,
) {
  const requestId = requests(harness, threadId).at(-1)!.requestId;
  const providerThreadId = `native-${threadId}`;
  await post(harness, sessionId, threadId, [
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
  const command = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "turn.submit" && command.threadId === threadId,
  );
  await reportQueuedCommandSuccess(harness, command, { trace: { spans: [] } });
  return requestId;
}

async function finish(
  harness: TestAppHarness,
  sessionId: string,
  threadId: string,
  turnId: string,
) {
  const providerThreadId = `native-${threadId}`;
  await post(harness, sessionId, threadId, [
    {
      type: "item/completed",
      threadId,
      providerThreadId,
      scope: turnScope(turnId),
      item: {
        type: "agentMessage",
        id: `${turnId}-message`,
        text: `Report from ${turnId}`,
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

async function dispatch(harness: TestAppHarness, threadId: string) {
  await runQueuedMessageDispatch(harness.deps, {
    kind: "thread-ready",
    threadId,
  });
}

describe("managed team cancellation during yield", () => {
  it.each([
    ["reserved", true],
    ["bound", true],
    ["reserved", false],
    ["bound", false],
  ] as const)(
    "returns a %s cancellation (parent active: %s) on the original parent thread",
    async (kind, active) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        const root = data.bind(data.accepted.task.id, data.thread.id);
        await sendNextQueuedMessageIfPresent(harness.deps, {
          threadId: root.threadId,
        });
        const requestId = await start(
          harness,
          data.session.id,
          root.threadId,
          "root-cancel",
        );
        const input = getAgentTeamManagedInputByQueue(
          harness.db,
          root.queueId,
        )!;
        const child = data.child(root.taskId, "worker");
        const bound =
          kind === "bound" ? data.bind(child.id, root.threadId, false) : null;
        harness.db.transaction((tx) =>
          recordManagedYieldInTransaction(tx, {
            inputId: input.id,
            requestId,
            turnId: "root-cancel",
            source,
            awaitedTaskIds: [child.id],
          }),
        );
        if (!active)
          await finish(harness, data.session.id, root.threadId, "root-cancel");
        const stopped = await stopAgentTeamTaskTree(harness.deps, {
          taskId: child.id,
          expectedGeneration: 0,
        });
        expect(stopped.taskIds).toContain(child.id);
        if (bound) {
          expect(getQueuedThreadMessage(harness.db, bound.queueId)).toBeNull();
          expect(requests(harness, bound.threadId)).toHaveLength(0);
          expect(stopped.executions[0]).toMatchObject({
            status: "settled",
            outcome: "never-started",
          });
        } else expect(stopped.executions).toEqual([]);
        if (active) {
          expect(
            harness.db.transaction((tx) =>
              enqueueAgentTeamContinuationInTransaction(tx, {
                yieldInputId: input.id,
              }),
            ),
          ).toBeNull();
          await finish(harness, data.session.id, root.threadId, "root-cancel");
        }
        const continuation = harness.db.transaction((tx) =>
          enqueueAgentTeamContinuationInTransaction(tx, {
            yieldInputId: input.id,
          }),
        )!;
        expect(continuation.created).toBe(false);
        expect(continuation.execution.id).toBe(root.execution.id);
        expect(continuation.execution.threadId).toBe(root.threadId);
        expect(continuation.input.resultIds).toEqual([]);
        expect(continuation.input.cancellationIds).toHaveLength(1);
        const cancellation = getAgentTeamTaskCancellation(
          harness.db,
          continuation.input.cancellationIds[0]!,
        )!;
        expect(cancellation).toMatchObject({
          taskId: child.id,
          taskGeneration: 0,
          cancelledGeneration: 1,
          executionId: bound?.execution.id ?? null,
          admissionProof: "not-admitted",
        });
        expect(cancellation).not.toHaveProperty("providerId");
        expect(cancellation).not.toHaveProperty("requestId");
        expect(cancellation).not.toHaveProperty("turnId");
        expect(
          listAgentTeamCancellationsForInput(harness.db, {
            inputId: continuation.input.id,
            limit: 10,
          }),
        ).toEqual([
          expect.objectContaining({
            id: cancellation.id,
            delivery: { kind: "not-admitted" },
          }),
        ]);
        await stopAgentTeamTaskTree(harness.deps, {
          taskId: child.id,
          expectedGeneration: 0,
        });
        await agentTeamResultRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        expect(
          harness.db.transaction((tx) =>
            enqueueAgentTeamContinuationInTransaction(tx, {
              yieldInputId: input.id,
            }),
          ),
        ).toMatchObject({
          created: false,
          input: { id: continuation.input.id },
        });
        await dispatch(harness, root.threadId);
        await expect
          .poll(() => requests(harness, root.threadId).length)
          .toBe(2);
        expect(requests(harness, root.threadId)[1]!.requestId).not.toBe(
          requestId,
        );
        expect(requests(harness, root.threadId)[1]!.input).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: "text",
              text: expect.stringContaining(child.id),
            }),
          ]),
        );
      });
    },
  );

  it("recovers a committed cancellation exactly once after reopening the database", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.accepted.task.id, data.thread.id);
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: root.threadId,
      });
      const requestId = await start(
        harness,
        data.session.id,
        root.threadId,
        "root-recovery",
      );
      const input = getAgentTeamManagedInputByQueue(harness.db, root.queueId)!;
      const child = data.child(root.taskId, "worker");
      harness.db.transaction((tx) =>
        recordManagedYieldInTransaction(tx, {
          inputId: input.id,
          requestId,
          turnId: "root-recovery",
          source,
          awaitedTaskIds: [child.id],
        }),
      );
      await finish(harness, data.session.id, root.threadId, "root-recovery");
      cancelAgentTeamTaskTree(harness.db, {
        taskId: child.id,
        expectedGeneration: 0,
      });
      const dbPath = join(harness.config.dataDir, "cancellation-restart.db");
      await harness.db.$client.backup(dbPath);
      const reopened = createConnection(dbPath);
      try {
        const deps = { ...harness.deps, db: reopened };
        await agentTeamResultRecoverySweep(deps).run(deps, Date.now());
        const first = reopened.transaction((tx) =>
          enqueueAgentTeamContinuationInTransaction(tx, {
            yieldInputId: input.id,
          }),
        )!;
        expect(first).toMatchObject({
          created: false,
          execution: { id: root.execution.id, threadId: root.threadId },
        });
        expect(first.input.cancellationIds).toHaveLength(1);
        await agentTeamResultRecoverySweep(deps).run(deps, Date.now());
        const second = reopened.transaction((tx) =>
          enqueueAgentTeamContinuationInTransaction(tx, {
            yieldInputId: input.id,
          }),
        )!;
        expect(second.input.id).toBe(first.input.id);
        expect(second.input.cancellationIds).toEqual(
          first.input.cancellationIds,
        );
        await expect
          .poll(
            () =>
              listEvents(reopened, { threadId: root.threadId }).filter(
                (event) => event.type === "client/turn/requested",
              ).length,
          )
          .toBe(2);
      } finally {
        reopened.$client.close();
      }
    });
  });

  it("fences a stopped yielding worker and preserves its sibling", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.accepted.task.id, data.thread.id);
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: root.threadId,
      });
      const rootRequest = await start(
        harness,
        data.session.id,
        root.threadId,
        "root-siblings",
      );
      const rootInput = getAgentTeamManagedInputByQueue(
        harness.db,
        root.queueId,
      )!;
      const workerTask = data.child(root.taskId, "worker", "worker-a");
      const siblingTask = data.child(root.taskId, "worker", "worker-b");
      const worker = data.bind(workerTask.id, root.threadId);
      const sibling = data.bind(siblingTask.id, root.threadId, false);
      harness.db.transaction((tx) =>
        recordManagedYieldInTransaction(tx, {
          inputId: rootInput.id,
          requestId: rootRequest,
          turnId: "root-siblings",
          source,
          awaitedTaskIds: [workerTask.id],
        }),
      );
      await finish(harness, data.session.id, root.threadId, "root-siblings");
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: worker.threadId,
      });
      const workerRequest = await start(
        harness,
        data.session.id,
        worker.threadId,
        "worker-stop",
      );
      const workerInput = getAgentTeamManagedInputByQueue(
        harness.db,
        worker.queueId,
      )!;
      const grandTask = data.child(workerTask.id, "reviewer");
      const grand = data.bind(grandTask.id, worker.threadId, false);
      harness.db.transaction((tx) =>
        recordManagedYieldInTransaction(tx, {
          inputId: workerInput.id,
          requestId: workerRequest,
          turnId: "worker-stop",
          source,
          awaitedTaskIds: [grandTask.id],
        }),
      );
      await finish(harness, data.session.id, worker.threadId, "worker-stop");
      const responder = registerHostRpcResponder(harness, {
        hostId: data.host.id,
        sessionId: data.session.id,
        handle: async ({ command }) => {
          if (command.type !== "thread.stop")
            throw new Error(`Unexpected RPC ${command.type}`);
          return { ok: true, result: { providerCheckpointId: null } };
        },
      });
      try {
        await stopAgentTeamTaskTree(harness.deps, {
          taskId: workerTask.id,
          expectedGeneration: 0,
        });
      } finally {
        responder.unregister();
      }
      expect(getQueuedThreadMessage(harness.db, grand.queueId)).toBeNull();
      expect(
        getQueuedThreadMessage(harness.db, sibling.queueId),
      ).not.toBeNull();
      expect(requests(harness, sibling.threadId)).toHaveLength(0);
      expect(() =>
        harness.db.transaction((tx) =>
          enqueueAgentTeamContinuationInTransaction(tx, {
            yieldInputId: workerInput.id,
          }),
        ),
      ).toThrow();
      await agentTeamResultRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(requests(harness, worker.threadId)).toHaveLength(1);
      expect(
        getQueuedThreadMessage(harness.db, sibling.queueId),
      ).not.toBeNull();
    });
  });
});
