import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  cancelAgentTeamTaskTree,
  createConnection,
  getAgentTeamTurnFinalMessage,
  getAgentTeamOriginDelivery,
  getAgentTeamTask,
  queuedThreadMessages,
  recordAgentTeamResultInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  settleQueuedTaskRunsForTurnInTransaction,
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
import { startAgentTeamRequest } from "../../src/services/teams/agent-team-launch.js";
import { agentTeamOriginDeliveryRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { sendNextQueuedMessageIfPresent } from "../../src/services/threads/queued-messages.js";
import {
  internalAuthHeaders,
  reportQueuedCommandSuccess,
  listQueuedThreadCommands,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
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

function deliveries(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId }).filter(
    (event) =>
      event.type === "system/operation" &&
      JSON.parse(event.data).operation === "agent_team_result",
  );
}

async function launch(
  harness: TestAppHarness,
  data: ReturnType<typeof fixture>,
  key: string,
) {
  const started = await startAgentTeamRequest(harness.deps, {
    ...data.args,
    originRequestId: key,
    idempotencyKey: key,
  });
  await sendNextQueuedMessageIfPresent(harness.deps, {
    threadId: started.threadId,
  });
  const turnId = `turn-${key}`;
  const turn = await start(
    harness,
    data.session.id,
    started.threadId,
    turnId,
    true,
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  await harness.deps.lifecycleDedupers.queuedMessageDispatch.run(
    started.threadId,
    async () => {},
  );
  return { ...started, turnId, actualRequestId: turn.requestId };
}

async function recordBeforeHandoff(
  harness: TestAppHarness,
  data: ReturnType<typeof fixture>,
  launched: Awaited<ReturnType<typeof launch>>,
) {
  await post(harness, data.session.id, launched.threadId, [
    {
      type: "item/completed",
      threadId: launched.threadId,
      providerThreadId: `native-${launched.threadId}`,
      scope: turnScope(launched.turnId),
      item: {
        type: "agentMessage",
        id: `message-${launched.turnId}`,
        text: `Raw ${launched.turnId}`,
      },
    },
  ]);
  const message = getAgentTeamTurnFinalMessage(harness.db, {
    threadId: launched.threadId,
    turnId: launched.turnId,
    source,
  });
  expect(message).not.toBeNull();
  return harness.db.transaction((tx) => {
    settleQueuedTaskRunsForTurnInTransaction(tx, {
      threadId: launched.threadId,
      turnId: launched.turnId,
      source,
      state: "succeeded",
      failureReason: null,
    });
    return recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: launched.queuedMessageId,
      requestId: launched.actualRequestId,
      turnId: launched.turnId,
      source,
      terminalState: "succeeded",
      output: `Raw ${launched.turnId}`,
      outputEventSequence: message!.sequence,
      outputTruncated: false,
    }).result!;
  });
}

describe("agent team origin delivery", () => {
  it("delivers raw root output once after commit without queueing or inference in the origin", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = await launch(harness, data, "live");
      const originRequests = requests(harness, data.thread.id).length;
      const notify = vi.spyOn(harness.hub, "notifyThread");
      const transactionStates: boolean[] = [];
      notify.mockImplementation((threadId) => {
        if (
          threadId === data.thread.id &&
          deliveries(harness, threadId).length === 1
        )
          transactionStates.push(harness.db.$client.inTransaction);
      });
      try {
        await finish(harness, data.session.id, root.threadId, root.turnId);
        const events = deliveries(harness, data.thread.id);
        expect(events).toHaveLength(1);
        const payload = JSON.parse(events[0]!.data);
        expect(payload).toMatchObject({
          operation: "agent_team_result",
          status: "received",
          metadata: {
            requestId: root.requestId,
            taskId: root.taskId,
            actualRequestId: root.actualRequestId,
            turnId: root.turnId,
            verdict: "unverified",
            outputTruncated: false,
          },
        });
        expect(JSON.stringify(payload)).toContain(`Report from ${root.turnId}`);
        expect(transactionStates).toEqual([false]);
        const receipt = getAgentTeamOriginDelivery(
          harness.db,
          payload.metadata.resultId,
        );
        expect(receipt).toMatchObject({
          status: "delivered",
          eventSequence: events[0]!.sequence,
        });
        expect(notify).toHaveBeenCalledWith(
          data.thread.id,
          ["events-appended"],
          {
            eventTypes: ["system/operation"],
            timelineSequence: receipt!.eventSequence,
          },
        );
        expect(requests(harness, data.thread.id)).toHaveLength(originRequests);
        expect(
          harness.db
            .select()
            .from(queuedThreadMessages)
            .where(eq(queuedThreadMessages.threadId, data.thread.id))
            .all(),
        ).toHaveLength(0);
        const sweep = agentTeamOriginDeliveryRecoverySweep(harness.deps);
        await sweep.run(harness.deps, Date.now());
        expect(deliveries(harness, data.thread.id)).toHaveLength(1);
      } finally {
        notify.mockRestore();
      }
    });
  });
  it("recovers a terminal result and preserves delivery after Stop and restart", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = await launch(harness, data, "restart");
      const result = await recordBeforeHandoff(harness, data, root);
      expect(deliveries(harness, data.thread.id)).toHaveLength(0);
      const dbPath = join(harness.config.dataDir, "origin-delivery-restart.db");
      await harness.db.$client.backup(dbPath);
      harness.hub.unregisterDaemon(data.session.id);
      const reopened = createConnection(dbPath);
      const restored = await createTestAppHarness({ database: reopened });
      try {
        expect(restored.hub).not.toBe(harness.hub);
        expect(restored.deps.lifecycleDedupers).not.toBe(
          harness.deps.lifecycleDedupers,
        );
        const sweep = agentTeamOriginDeliveryRecoverySweep(restored.deps);
        await sweep.run(restored.deps, Date.now());
        const origin = deliveries(restored, data.thread.id);
        expect(origin).toHaveLength(1);
        expect(JSON.parse(origin[0]!.data)).toMatchObject({
          status: "received",
          metadata: { resultId: result.id, verdict: "unverified" },
        });
        expect(getAgentTeamOriginDelivery(reopened, result.id)).toMatchObject({
          status: "delivered",
          eventSequence: origin[0]!.sequence,
        });
        const deliveredDbPath = join(
          harness.config.dataDir,
          "origin-delivery-committed.db",
        );
        await reopened.$client.backup(deliveredDbPath);
        const committedDb = createConnection(deliveredDbPath);
        cancelAgentTeamTaskTree(committedDb, {
          taskId: root.taskId,
          expectedGeneration: 0,
        });
        expect(getAgentTeamTask(committedDb, root.taskId)).toMatchObject({
          status: "cancelled",
          generation: 1,
        });
        const restarted = await createTestAppHarness({ database: committedDb });
        try {
          expect(restarted.hub).not.toBe(restored.hub);
          expect(restarted.deps.lifecycleDedupers).not.toBe(
            restored.deps.lifecycleDedupers,
          );
          const afterRestart = agentTeamOriginDeliveryRecoverySweep(
            restarted.deps,
          );
          await afterRestart.run(restarted.deps, Date.now());
          await afterRestart.run(restarted.deps, Date.now());
          expect(deliveries(restarted, data.thread.id)).toEqual(origin);
          expect(getAgentTeamTask(committedDb, root.taskId)).toMatchObject({
            status: "cancelled",
            generation: 1,
          });
          expect(
            getAgentTeamOriginDelivery(committedDb, result.id),
          ).toMatchObject({
            status: "delivered",
            eventSequence: origin[0]!.sequence,
          });
          expect(
            listQueuedThreadCommands(restarted, "thread.start", data.thread.id),
          ).toEqual([]);
          expect(
            listQueuedThreadCommands(restarted, "turn.submit", data.thread.id),
          ).toEqual([]);
          expect(requests(restarted, data.thread.id)).toHaveLength(0);
          expect(
            committedDb
              .select()
              .from(queuedThreadMessages)
              .where(eq(queuedThreadMessages.threadId, data.thread.id))
              .all(),
          ).toHaveLength(0);
        } finally {
          await restarted.cleanup();
          committedDb.$client.close();
        }
      } finally {
        await restored.cleanup();
        reopened.$client.close();
      }
    });
  });
  it("does not notify the origin when stopped before recovery", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = await launch(harness, data, "stopped");
      await recordBeforeHandoff(harness, data, root);
      cancelAgentTeamTaskTree(harness.db, {
        taskId: root.taskId,
        expectedGeneration: 0,
      });
      const notify = vi.spyOn(harness.hub, "notifyThread");
      try {
        const sweep = agentTeamOriginDeliveryRecoverySweep(harness.deps);
        await sweep.run(harness.deps, Date.now());
        expect(deliveries(harness, data.thread.id)).toHaveLength(0);
        expect(
          notify.mock.calls.filter(([threadId]) => threadId === data.thread.id),
        ).toHaveLength(0);
      } finally {
        notify.mockRestore();
      }
    });
  });
  it("delivers two independent root results to their shared origin", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const first = await launch(harness, data, "first");
      await finish(harness, data.session.id, first.threadId, first.turnId);
      const second = await launch(harness, data, "second");
      await finish(harness, data.session.id, second.threadId, second.turnId);
      const events = deliveries(harness, data.thread.id);
      expect(events).toHaveLength(2);
      expect(
        new Set(
          events.map((event) => JSON.parse(event.data).metadata.requestId),
        ),
      ).toEqual(new Set([first.requestId, second.requestId]));
      expect(requests(harness, data.thread.id)).toHaveLength(0);
    });
  });
});
