import { join } from "node:path";
import { startAgentTeamRequest } from "../../src/services/teams/agent-team-launch.js";
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  getQueuedThreadMessage,
  acceptAgentTeamRequestInTransaction,
  agentTeamRequests,
  cancelAgentTeamTaskTree,
  agentTeamTasks,
  createConnection,
  getAgentTeamRequest,
  getAgentTeamExecutionByTask,
  listQueuedTaskRunsByIds,
  agentTeamTaskExecutions,
  environments,
  queuedThreadMessages,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  agentTeamDefinitionSchema,
  turnRequestEventDataSchema,
  turnScope,
  threadScope,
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
import {
  seedEnvironment,
  seedHostSession,
  seedThread,
} from "../helpers/seed.js";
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
    instructions: {
      systemPrompt: `PROMPT_${id}`,
      rules: `RULE_${id}`,
      revision: 0,
    },
    delegation: {
      enabled: allowedRoleIds.length > 0,
      allowedRoleIds,
      maxChildren: allowedRoleIds.length,
      maxConcurrentChildren: allowedRoleIds.length,
    },
  });
  const definition = agentTeamDefinitionSchema.parse({
    id: "launch-team",
    name: "Team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "TEAM_RULE", revision: 0 },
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
  const args = {
    projectId: data.thread.projectId,
    originThreadId: data.thread.id,
    originRequestId: "root-request",
    idempotencyKey: "root-key",
    input: textInput("Root objective"),
    permissionCeiling: "accept-edits" as const,
  };
  return { ...data, definition, args };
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
  cold: boolean,
) {
  const queued = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      ((cold && command.type === "thread.start") ||
        (!cold && command.type === "turn.submit")) &&
      command.threadId === threadId,
  );
  if (cold) {
    if (queued.command.type !== "thread.start")
      throw new Error("Expected thread.start");
    await reportQueuedCommandSuccess(harness, queued, {
      providerThreadId: `native-${threadId}`,
    });
  } else {
    if (queued.command.type !== "turn.submit")
      throw new Error("Expected turn.submit");
    await reportQueuedCommandSuccess(harness, queued, { trace: { spans: [] } });
  }
  const requestId = requests(harness, threadId).at(-1)!.requestId;
  await post(harness, sessionId, threadId, [
    ...(cold
      ? [
          {
            type: "thread/identity" as const,
            threadId,
            providerThreadId: `native-${threadId}`,
            scope: threadScope(),
          },
        ]
      : []),
    {
      type: "turn/started",
      threadId,
      providerThreadId: `native-${threadId}`,
      scope: turnScope(turnId),
    },
    {
      type: "turn/input/accepted",
      threadId,
      providerThreadId: `native-${threadId}`,
      scope: turnScope(turnId),
      clientRequestId: requestId,
    },
  ]);
  return { requestId, command: queued.command };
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

type ToolEnvelope = {
  success: boolean;
  contentItems: { type: string; text?: string }[];
};
async function tool(
  harness: TestAppHarness,
  args: {
    sessionId: string;
    threadId: string;
    turnId: string;
    name: string;
    input: unknown;
    callId: string;
    providerThreadId?: string;
    source?: { providerId: string; providerSessionId: string | null } | null;
  },
) {
  const response = await harness.app.request("/internal/session/tool-call", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId: args.sessionId,
      threadId: args.threadId,
      providerThreadId: args.providerThreadId ?? `native-${args.threadId}`,
      turnId: args.turnId,
      callId: args.callId,
      tool: args.name,
      arguments: args.input,
      source: args.source === undefined ? source : args.source,
    }),
  });
  const body: ToolEnvelope = await response.json();
  return { status: response.status, body };
}
function result<T>(response: { status: number; body: ToolEnvelope }): T {
  expect(response.status).toBe(200);
  expect(response.body.success).toBe(true);
  return JSON.parse(response.body.contentItems[0]!.text!) as T;
}

type Child = {
  taskId: string;
  executionId: string;
  threadId: string;
  queuedMessageId: string;
  replayed: boolean;
};
async function waitCapacity(
  harness: TestAppHarness,
  queueId: string,
  threadId: string,
) {
  const waiting = getQueuedThreadMessage(harness.db, queueId)!;
  expect(waiting).toBeTruthy();
  await runQueuedMessageDispatch(harness.deps, {
    kind: "time-reached",
    now: waiting.recheckAt! + 1,
  });
  await expect.poll(() => requests(harness, threadId).length).toBe(1);
}
function assertInstructions(
  command: Awaited<ReturnType<typeof start>>["command"],
  role: string,
  ancestors: string[],
) {
  if (command.type !== "thread.start") throw new Error("Expected cold start");
  expect(command.instructions).toContain(`PROMPT_${role}`);
  expect(command.instructions).toContain(`RULE_${role}`);
  expect(command.instructions).toContain("TEAM_RULE");
  for (const ancestor of ancestors) {
    expect(command.instructions).toContain(`RULE_${ancestor}`);
    expect(command.instructions).not.toContain(`PROMPT_${ancestor}`);
  }
  expect(command.instructions).not.toContain("EDITED_");
}

describe("agent team root launch", () => {
  it("launches once and runs the one-slot hierarchy on its accepted snapshot", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const [a, b] = await Promise.all([
        startAgentTeamRequest(harness.deps, data.args),
        startAgentTeamRequest(harness.deps, data.args),
      ]);
      expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
      expect(b).toMatchObject({
        requestId: a.requestId,
        taskId: a.taskId,
        executionId: a.executionId,
        threadId: a.threadId,
        queuedMessageId: a.queuedMessageId,
      });
      expect(
        harness.db.select().from(agentTeamTaskExecutions).all(),
      ).toHaveLength(1);
      expect(
        harness.db
          .select()
          .from(threads)
          .where(eq(threads.parentThreadId, data.thread.id))
          .all(),
      ).toHaveLength(1);
      expect(harness.db.select().from(queuedThreadMessages).all()).toHaveLength(
        1,
      );
      await expect(
        startAgentTeamRequest(harness.deps, {
          ...data.args,
          input: textInput("Changed"),
        }),
      ).rejects.toThrow();
      saveAgentTeamDefinition(harness.db, {
        definition: agentTeamDefinitionSchema.parse({
          ...data.definition,
          revision: 2,
          instructions: { rules: "EDITED_TEAM", revision: 1 },
          roles: data.definition.roles.map((role) => ({
            ...role,
            instructions: {
              systemPrompt: "EDITED_ROLE",
              rules: "EDITED_RULE",
              revision: 1,
            },
          })),
        }),
        expectedRevision: 1,
      });
      expect(
        getAgentTeamRequest(harness.db, a.requestId)?.snapshot.instructions
          .rules,
      ).toBe("TEAM_RULE");
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: a.threadId,
      });
      const rootTurn = await start(
        harness,
        data.session.id,
        a.threadId,
        "root-turn",
        true,
      );
      assertInstructions(rootTurn.command, "lead", []);
      expect(requests(harness, a.threadId)[0]!.input).toEqual(data.args.input);
      const invoke = (
        threadId: string,
        turnId: string,
        name: string,
        input: unknown,
        callId: string,
      ) =>
        tool(harness, {
          sessionId: data.session.id,
          threadId,
          turnId,
          name,
          input,
          callId,
        });
      const worker = result<Child>(
        await invoke(
          a.threadId,
          "root-turn",
          "managed_delegate",
          { roleId: "worker", prompt: "Worker objective" },
          "worker-call",
        ),
      );
      expect(worker.threadId).not.toBe(a.threadId);
      result(
        await invoke(
          a.threadId,
          "root-turn",
          "managed_yield",
          { awaitedTaskIds: [worker.taskId] },
          "root-yield",
        ),
      );
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: worker.threadId,
      });
      expect(requests(harness, worker.threadId)).toHaveLength(0);
      await finish(harness, data.session.id, a.threadId, "root-turn");
      await waitCapacity(harness, worker.queuedMessageId, worker.threadId);
      const workerTurn = await start(
        harness,
        data.session.id,
        worker.threadId,
        "worker-turn",
        true,
      );
      assertInstructions(workerTurn.command, "worker", ["lead"]);
      expect(requests(harness, worker.threadId)[0]!.input).toEqual(
        textInput("Worker objective"),
      );
      const reviewer = result<Child>(
        await invoke(
          worker.threadId,
          "worker-turn",
          "managed_delegate",
          { roleId: "reviewer", prompt: "Review objective" },
          "reviewer-call",
        ),
      );
      result(
        await invoke(
          worker.threadId,
          "worker-turn",
          "managed_yield",
          { awaitedTaskIds: [reviewer.taskId] },
          "worker-yield",
        ),
      );
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: reviewer.threadId,
      });
      expect(requests(harness, reviewer.threadId)).toHaveLength(0);
      await finish(harness, data.session.id, worker.threadId, "worker-turn");
      await waitCapacity(harness, reviewer.queuedMessageId, reviewer.threadId);
      const reviewerTurn = await start(
        harness,
        data.session.id,
        reviewer.threadId,
        "reviewer-turn",
        true,
      );
      assertInstructions(reviewerTurn.command, "reviewer", ["lead", "worker"]);
      expect(requests(harness, reviewer.threadId)[0]!.input).toEqual(
        textInput("Review objective"),
      );
      await finish(
        harness,
        data.session.id,
        reviewer.threadId,
        "reviewer-turn",
      );
      await dispatch(harness, worker.threadId);
      await expect
        .poll(() => requests(harness, worker.threadId).length)
        .toBe(2);
      await start(
        harness,
        data.session.id,
        worker.threadId,
        "worker-return",
        false,
      );
      const reviewerResults = result<{
        results: { id: string; verdict: string; output: string }[];
      }>(
        await invoke(
          worker.threadId,
          "worker-return",
          "managed_results",
          {},
          "reviewer-results",
        ),
      );
      expect(reviewerResults.results).toHaveLength(1);
      expect(reviewerResults.results[0]).toMatchObject({
        verdict: "unverified",
        output: "Report from reviewer-turn",
      });
      result(
        await invoke(
          worker.threadId,
          "worker-return",
          "managed_verify",
          {
            resultId: reviewerResults.results[0]!.id,
            verdict: "accepted",
            evidence: { summary: "Reviewed", references: ["reviewer-turn"] },
          },
          "reviewer-verdict",
        ),
      );
      await finish(harness, data.session.id, worker.threadId, "worker-return");
      await dispatch(harness, a.threadId);
      await expect.poll(() => requests(harness, a.threadId).length).toBe(2);
      await start(harness, data.session.id, a.threadId, "root-return", false);
      const workerResults = result<{
        results: { id: string; verdict: string; output: string }[];
      }>(
        await invoke(
          a.threadId,
          "root-return",
          "managed_results",
          {},
          "worker-results",
        ),
      );
      expect(workerResults.results).toHaveLength(1);
      expect(workerResults.results[0]).toMatchObject({
        verdict: "unverified",
        output: "Report from worker-return",
      });
      result(
        await invoke(
          a.threadId,
          "root-return",
          "managed_verify",
          {
            resultId: workerResults.results[0]!.id,
            verdict: "accepted",
            evidence: { summary: "Reviewed", references: ["worker-return"] },
          },
          "worker-verdict",
        ),
      );
      await finish(harness, data.session.id, a.threadId, "root-return");
      expect(getAgentTeamExecutionByTask(harness.db, a.taskId)).toMatchObject({
        id: a.executionId,
        threadId: a.threadId,
        queuedMessageId: a.queuedMessageId,
      });
      expect(
        getAgentTeamExecutionByTask(harness.db, worker.taskId),
      ).toMatchObject({
        id: worker.executionId,
        threadId: worker.threadId,
        queuedMessageId: worker.queuedMessageId,
      });
      expect(
        getAgentTeamExecutionByTask(harness.db, reviewer.taskId),
      ).toMatchObject({
        id: reviewer.executionId,
        threadId: reviewer.threadId,
        queuedMessageId: reviewer.queuedMessageId,
      });
      for (const [execution, requestId, turnId] of [
        [a, rootTurn.requestId, "root-turn"],
        [worker, workerTurn.requestId, "worker-turn"],
        [reviewer, reviewerTurn.requestId, "reviewer-turn"],
      ] as const) {
        expect(
          listQueuedTaskRunsByIds(harness.db, {
            threadId: execution.threadId,
            queuedMessageIds: [execution.queuedMessageId],
          })[0],
        ).toMatchObject({
          requestId,
          turnId,
          providerId: "codex",
          providerSessionId: null,
          state: "succeeded",
        });
      }
      expect(requests(harness, a.threadId)).toHaveLength(2);
      expect(requests(harness, worker.threadId)).toHaveLength(2);
      expect(requests(harness, reviewer.threadId)).toHaveLength(1);
    });
  });
  it("replays the accepted launch on a reopened database without another execution", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const first = await startAgentTeamRequest(harness.deps, data.args);
      const dbPath = join(harness.config.dataDir, "team-launch-restart.db");
      await harness.db.$client.backup(dbPath);
      const reopened = createConnection(dbPath);
      try {
        const replay = await startAgentTeamRequest(
          { ...harness.deps, db: reopened },
          data.args,
        );
        expect(replay).toEqual({ ...first, replayed: true });
        expect(
          reopened.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        expect(
          reopened
            .select()
            .from(threads)
            .where(eq(threads.parentThreadId, data.thread.id))
            .all(),
        ).toHaveLength(1);
        expect(
          listQueuedTaskRunsByIds(reopened, {
            threadId: first.threadId,
            queuedMessageIds: [first.queuedMessageId],
          }),
        ).toHaveLength(1);
        await new Promise<void>((resolve) => setImmediate(resolve));
        await harness.deps.lifecycleDedupers.queuedMessageDispatch.run(
          first.threadId,
          async () => {},
        );
      } finally {
        reopened.$client.close();
      }
    });
  });

  it("rejects an unbound legacy request before creating an execution", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const accepted = harness.db.transaction((tx) =>
        acceptAgentTeamRequestInTransaction(tx, data.args),
      );
      harness.db
        .update(agentTeamRequests)
        .set({ originEnvironmentId: null, originHostId: null })
        .where(eq(agentTeamRequests.id, accepted.request.id))
        .run();
      await expect(
        startAgentTeamRequest(harness.deps, data.args),
      ).rejects.toThrow("no durable origin environment binding");
      expect(
        harness.db.select().from(agentTeamTaskExecutions).all(),
      ).toHaveLength(0);
      expect(
        harness.db
          .select()
          .from(threads)
          .where(eq(threads.parentThreadId, data.thread.id))
          .all(),
      ).toHaveLength(0);
      expect(harness.db.select().from(queuedThreadMessages).all()).toHaveLength(
        0,
      );
    });
  });

  it("replays a bound legacy receipt without waking its execution", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const first = await startAgentTeamRequest(harness.deps, data.args);
      await new Promise<void>((resolve) => setImmediate(resolve));
      await harness.deps.lifecycleDedupers.queuedMessageDispatch.run(
        first.threadId,
        async () => {},
      );
      harness.db
        .update(agentTeamRequests)
        .set({ originEnvironmentId: null, originHostId: null })
        .where(eq(agentTeamRequests.id, first.requestId))
        .run();
      const notify = vi.spyOn(harness.hub, "notifyThread");
      const dispatch = vi.spyOn(
        harness.deps.lifecycleDedupers.queuedMessageDispatch,
        "run",
      );
      try {
        expect(await startAgentTeamRequest(harness.deps, data.args)).toEqual({
          ...first,
          replayed: true,
        });
        expect(notify).not.toHaveBeenCalled();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(dispatch).not.toHaveBeenCalled();
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        expect(
          harness.db
            .select()
            .from(threads)
            .where(eq(threads.parentThreadId, data.thread.id))
            .all(),
        ).toHaveLength(1);
      } finally {
        notify.mockRestore();
        dispatch.mockRestore();
        await harness.deps.lifecycleDedupers.queuedMessageDispatch.run(
          first.threadId,
          async () => {},
        );
      }
    });
  });

  it.each(["archive", "environment", "stop"] as const)(
    "rejects %s during the launch await without an execution",
    async (change) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        const claimOwner = seedThread(harness.deps, {
          projectId: data.thread.projectId,
          status: "starting",
        });
        const onChangedMessage = harness.hub.onChangedMessage.bind(harness.hub);
        let claimInstalled = false;
        const subscribe = vi
          .spyOn(harness.hub, "onChangedMessage")
          .mockImplementation((listener) => {
            const unsubscribe = onChangedMessage(listener);
            if (!claimInstalled) {
              claimInstalled = true;
              harness.db
                .update(environments)
                .set({
                  ownerThreadId: claimOwner.id,
                  claimPath: data.environment.path,
                })
                .where(eq(environments.id, data.environment.id))
                .run();
            }
            return unsubscribe;
          });
        try {
          const pending = startAgentTeamRequest(harness.deps, data.args).then(
            () => null,
            (error: unknown) => error,
          );
          await expect
            .poll(() => subscribe.mock.calls.length)
            .toBeGreaterThan(0);
          if (change === "archive")
            harness.db
              .update(threads)
              .set({ archivedAt: Date.now() })
              .where(eq(threads.id, data.thread.id))
              .run();
          if (change === "environment") {
            const replacementHost = seedHostSession(harness.deps);
            const replacement = seedEnvironment(harness.deps, {
              hostId: replacementHost.host.id,
              projectId: data.thread.projectId,
              path: "/tmp/replacement-launch",
              status: "ready",
            });
            harness.db
              .update(threads)
              .set({ environmentId: replacement.id })
              .where(eq(threads.id, data.thread.id))
              .run();
          }
          if (change === "stop") {
            const task = harness.db.select().from(agentTeamTasks).all()[0]!;
            cancelAgentTeamTaskTree(harness.db, {
              taskId: task.id,
              expectedGeneration: 0,
            });
          }
          harness.db
            .update(environments)
            .set({ ownerThreadId: null, claimPath: null })
            .where(eq(environments.id, data.environment.id))
            .run();
          harness.hub.notifyEnvironment(data.environment.id, [
            "metadata-changed",
          ]);
          expect(await pending).toBeInstanceOf(Error);
          if (change === "environment") {
            await expect(
              startAgentTeamRequest(harness.deps, data.args),
            ).rejects.toThrow();
          }
          expect(
            harness.db.select().from(agentTeamTaskExecutions).all(),
          ).toHaveLength(0);
          expect(
            harness.db
              .select()
              .from(threads)
              .where(eq(threads.parentThreadId, data.thread.id))
              .all(),
          ).toHaveLength(0);
          expect(
            harness.db.select().from(queuedThreadMessages).all(),
          ).toHaveLength(0);
        } finally {
          subscribe.mockRestore();
        }
      });
    },
  );
});
