import { agentTeamResultRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  acceptAgentTeamRequestInTransaction,
  cancelAgentTeamTaskTree,
  enqueueAgentTeamTaskInTransaction,
  enqueueAgentTeamContinuationInTransaction,
  getAgentTeamManagedInputByQueue,
  getAgentTeamResultByInput,
  getQueuedThreadMessage,
  getThread,
  listQueuedTaskRunsByIds,
  recordManagedYieldInTransaction,
  reserveAgentTeamChildTaskInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
  verifyAgentTeamResultInTransaction,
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
      maxChildren: allowedRoleIds.length,
      maxConcurrentChildren: allowedRoleIds.length,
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
  const child = (parentTaskId: string, roleId: string) =>
    harness.db.transaction((tx) =>
      reserveAgentTeamChildTaskInTransaction(tx, {
        parentTaskId,
        parentGeneration: 0,
        requestGeneration: 0,
        roleId,
        delegationKey: roleId,
        prompt: roleId,
      }),
    );
  const bind = (taskId: string, parentThreadId: string) => {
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
    harness.db
      .update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, thread.id))
      .run();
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

describe("managed team hierarchy", () => {
  it("yields the single slot through a grandchild and resumes each original conversation", async () => {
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
        "root-turn",
      );
      const rootInput = getAgentTeamManagedInputByQueue(
        harness.db,
        root.queueId,
      )!;
      const workerTask = data.child(root.taskId, "worker");
      const worker = data.bind(workerTask.id, root.threadId);
      harness.db.transaction((tx) =>
        recordManagedYieldInTransaction(tx, {
          inputId: rootInput.id,
          requestId: rootRequest,
          turnId: "root-turn",
          source,
          awaitedTaskIds: [worker.taskId],
        }),
      );
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: worker.threadId,
      });
      expect(requests(harness, worker.threadId)).toHaveLength(0);
      expect(getQueuedThreadMessage(harness.db, worker.queueId)).not.toBeNull();
      await finish(harness, data.session.id, root.threadId, "root-turn");
      expect(getThread(harness.db, root.threadId)?.status).toBe("idle");
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: getQueuedThreadMessage(harness.db, worker.queueId)!.recheckAt! + 1,
      });
      const workerRequest = await start(
        harness,
        data.session.id,
        worker.threadId,
        "worker-turn",
      );
      const workerInput = getAgentTeamManagedInputByQueue(
        harness.db,
        worker.queueId,
      )!;
      const grandTask = data.child(worker.taskId, "reviewer");
      const grand = data.bind(grandTask.id, worker.threadId);
      harness.db.transaction((tx) =>
        recordManagedYieldInTransaction(tx, {
          inputId: workerInput.id,
          requestId: workerRequest,
          turnId: "worker-turn",
          source,
          awaitedTaskIds: [grand.taskId],
        }),
      );
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: grand.threadId,
      });
      expect(requests(harness, grand.threadId)).toHaveLength(0);
      await finish(harness, data.session.id, worker.threadId, "worker-turn");
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: getQueuedThreadMessage(harness.db, grand.queueId)!.recheckAt! + 1,
      });
      await start(harness, data.session.id, grand.threadId, "grand-turn");
      await finish(harness, data.session.id, grand.threadId, "grand-turn");
      const grandInput = getAgentTeamManagedInputByQueue(
        harness.db,
        grand.queueId,
      )!;
      const grandResult = getAgentTeamResultByInput(harness.db, grandInput.id)!;
      expect(grandResult).toMatchObject({
        verdict: "unverified",
        output: "Report from grand-turn",
      });
      await post(harness, data.session.id, grand.threadId, [
        {
          type: "turn/completed",
          threadId: grand.threadId,
          providerThreadId: `native-${grand.threadId}`,
          scope: turnScope("grand-turn"),
          status: "completed",
        },
      ]);
      expect(getAgentTeamResultByInput(harness.db, grandInput.id)).toEqual(
        grandResult,
      );
      const continuation = harness.db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: workerInput.id,
        }),
      )!;
      const replay = harness.db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: workerInput.id,
        }),
      )!;
      expect(replay).toMatchObject({
        created: false,
        input: { id: continuation.input.id },
      });
      expect(continuation.execution.id).toBe(worker.execution.id);
      expect(continuation.execution.threadId).toBe(worker.threadId);
      await dispatch(harness, worker.threadId);
      expect(
        JSON.stringify(requests(harness, worker.threadId).at(-1)!.input),
      ).toContain("Report from grand-turn");
      const continuationRequest = await start(
        harness,
        data.session.id,
        worker.threadId,
        "worker-return",
      );
      expect(continuationRequest).not.toBe(workerRequest);
      expect(
        harness.db.transaction((tx) =>
          verifyAgentTeamResultInTransaction(tx, {
            resultId: grandResult.id,
            verdict: "accepted",
            evidence: { summary: "Reviewed", references: ["grand-turn"] },
            verifier: { kind: "managed-input", inputId: continuation.input.id },
          }),
        ),
      ).toBeTruthy();
      await finish(harness, data.session.id, worker.threadId, "worker-return");
      const workerResult = getAgentTeamResultByInput(
        harness.db,
        continuation.input.id,
      )!;
      expect(workerResult).toMatchObject({
        verdict: "unverified",
        output: "Report from worker-return",
      });
      const rootContinuation = harness.db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: rootInput.id,
        }),
      )!;
      expect(rootContinuation.execution.id).toBe(root.execution.id);
      expect(rootContinuation.execution.threadId).toBe(root.threadId);
      await dispatch(harness, root.threadId);
      expect(
        JSON.stringify(requests(harness, root.threadId).at(-1)!.input),
      ).toContain("Report from worker-return");
      await start(harness, data.session.id, root.threadId, "root-return");
      harness.db.transaction((tx) =>
        verifyAgentTeamResultInTransaction(tx, {
          resultId: workerResult.id,
          verdict: "accepted",
          evidence: { summary: "Reviewed", references: ["worker-return"] },
          verifier: {
            kind: "managed-input",
            inputId: rootContinuation.input.id,
          },
        }),
      );
      await finish(harness, data.session.id, root.threadId, "root-return");
      expect(requests(harness, root.threadId)).toHaveLength(2);
      expect(requests(harness, worker.threadId)).toHaveLength(2);
      expect(requests(harness, grand.threadId)).toHaveLength(1);
      expect(
        listQueuedTaskRunsByIds(harness.db, {
          threadId: root.threadId,
          queuedMessageIds: [root.queueId],
        })[0],
      ).toMatchObject({
        requestId: rootRequest,
        turnId: "root-turn",
        state: "succeeded",
      });
    });
  });

  it("fences a continuation when stopped during yield", async () => {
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
        "root-stop",
      );
      const input = getAgentTeamManagedInputByQueue(harness.db, root.queueId)!;
      const workerTask = data.child(root.taskId, "worker");
      const worker = data.bind(workerTask.id, root.threadId);
      harness.db.transaction((tx) =>
        recordManagedYieldInTransaction(tx, {
          inputId: input.id,
          requestId,
          turnId: "root-stop",
          source,
          awaitedTaskIds: [worker.taskId],
        }),
      );
      cancelAgentTeamTaskTree(harness.db, {
        taskId: root.taskId,
        expectedGeneration: 0,
      });
      await finish(harness, data.session.id, root.threadId, "root-stop");
      expect(getQueuedThreadMessage(harness.db, worker.queueId)).toBeNull();
      expect(() =>
        harness.db.transaction((tx) =>
          enqueueAgentTeamContinuationInTransaction(tx, {
            yieldInputId: input.id,
          }),
        ),
      ).toThrow();
      expect(requests(harness, root.threadId)).toHaveLength(1);
    });
  });
  it("reconciles a late final message once without changing its source or result identity", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.accepted.task.id, data.thread.id);
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: root.threadId,
      });
      await start(harness, data.session.id, root.threadId, "root-provenance");
      const input = getAgentTeamManagedInputByQueue(harness.db, root.queueId)!;
      await post(harness, data.session.id, root.threadId, [
        {
          type: "turn/completed",
          threadId: root.threadId,
          providerThreadId: `native-${root.threadId}`,
          scope: turnScope("root-provenance"),
          status: "completed",
        },
      ]);
      expect(getAgentTeamResultByInput(harness.db, input.id)).toBeNull();
      await agentTeamResultRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      await agentTeamResultRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(getAgentTeamResultByInput(harness.db, input.id)).toBeNull();
      await post(harness, data.session.id, root.threadId, [
        {
          type: "item/completed",
          threadId: root.threadId,
          providerThreadId: `native-${root.threadId}`,
          scope: turnScope("root-provenance"),
          item: {
            type: "agentMessage",
            id: "nested-output",
            parentToolCallId: "nested-tool",
            text: "Nested report",
          },
        },
      ]);
      expect(getAgentTeamResultByInput(harness.db, input.id)).toBeNull();
      const foreign = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({
          sessionId: data.session.id,
          eventGroups: groupHostDaemonEvents([
            {
              threadId: root.threadId,
              source: {
                providerId: "codex",
                providerSessionId: "foreign-session",
              },
              event: {
                type: "item/completed",
                threadId: root.threadId,
                providerThreadId: `native-${root.threadId}`,
                scope: turnScope("root-provenance"),
                item: {
                  type: "agentMessage",
                  id: "foreign-output",
                  text: "Foreign report",
                },
              },
            },
          ]),
        }),
      });
      expect([200, 409]).toContain(foreign.status);
      expect(getAgentTeamResultByInput(harness.db, input.id)).toBeNull();

      await post(harness, data.session.id, root.threadId, [
        {
          type: "item/completed",
          threadId: root.threadId,
          providerThreadId: `native-${root.threadId}`,
          scope: turnScope("root-provenance"),
          item: {
            type: "agentMessage",
            id: "late-final",
            text: "Late final report",
          },
        },
      ]);
      await agentTeamResultRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      const result = getAgentTeamResultByInput(harness.db, input.id)!;
      expect(result).toMatchObject({
        verdict: "unverified",
        output: "Late final report",
        turnId: "root-provenance",
      });
      await agentTeamResultRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(getAgentTeamResultByInput(harness.db, input.id)).toEqual(result);
    });
  });
});
