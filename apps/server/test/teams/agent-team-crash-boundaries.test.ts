import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  acceptAgentTeamRequestInTransaction,
  agentTeamManagedInputs,
  agentTeamTaskExecutions,
  createConnection,
  getAgentTeamExecutionByTask,
  getAgentTeamManagedInputByQueue,
  getAgentTeamRequest,
  getAgentTeamResultByInput,
  getAgentTeamTask,
  getAppSettings,
  getQueuedThreadMessage,
  getThreadRunDispatch,
  listQueuedTaskRunsByIds,
  saveAgentTeamDefinition,
  setAppSettings,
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
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  groupHostDaemonEvents,
} from "@bb/host-daemon-contract";
import { startAgentTeamRequest } from "../../src/services/teams/agent-team-launch.js";
import { agentTeamResultRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { stopAgentTeamTaskTree } from "../../src/services/teams/agent-team-stop.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { sendNextQueuedMessageIfPresent } from "../../src/services/threads/queued-messages.js";
import { recoverThreadLifecyclesAfterRestart } from "../../src/services/threads/thread-lifecycle.js";
import {
  forgetQueuedCommand,
  internalAuthHeaders,
  listQueuedThreadCommands,
  registerTestHostRpcCapture,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const source = { providerId: "codex", providerSessionId: null } as const;

function fixture(harness: TestAppHarness) {
  const data = seedThreadFixture(harness, {
    environment: { status: "ready" },
    thread: { status: "idle" },
  });
  const definition = agentTeamDefinitionSchema.parse({
    id: "crash-team",
    name: "Crash team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Accepted crash rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 3, maxDepth: 1 },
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
        instructions: { systemPrompt: "Accepted lead", rules: "", revision: 0 },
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
  setAppSettings(harness.db, {
    ...getAppSettings(harness.db),
    resumeThreadsAfterRestart: true,
  });
  const args = {
    projectId: data.thread.projectId,
    originThreadId: data.thread.id,
    originRequestId: "crash-origin-request",
    idempotencyKey: "crash-origin-key",
    input: textInput("Perform the accepted operation once"),
    permissionCeiling: "accept-edits" as const,
  };
  return { ...data, args };
}

type Fixture = ReturnType<typeof fixture>;

function requests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}

function inferenceCommands(harness: TestAppHarness, threadId: string) {
  return [
    ...listQueuedThreadCommands(harness, "thread.start", threadId),
    ...listQueuedThreadCommands(harness, "turn.submit", threadId),
  ];
}

async function joinDispatchers(harness: TestAppHarness) {
  await new Promise<void>((resolve) => setImmediate(resolve));
  for (const { id } of harness.db
    .select({ id: threads.id })
    .from(threads)
    .all()) {
    await harness.deps.lifecycleDedupers.queuedMessageDispatch.run(
      id,
      async () => {},
    );
    await harness.deps.lifecycleDedupers.threadProvisionAdvance.run(
      id,
      async () => {},
    );
  }
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function closeHarness(harness: TestAppHarness, hostId: string) {
  const sessionId = harness.hub.getDaemonSessionIdForHost(hostId);
  if (sessionId !== null) harness.hub.unregisterDaemon(sessionId);
  await joinDispatchers(harness);
  await harness.cleanup();
  await joinDispatchers(harness);
  harness.db.$client.close();
}

async function reconnect(
  harness: TestAppHarness,
  hostId: string,
  instanceId: string,
  activeThreads: string[],
) {
  const response = await harness.app.request("/internal/session/open", {
    method: "POST",
    headers: internalAuthHeaders(harness, { hostId }),
    body: JSON.stringify({
      hostId,
      instanceId,
      hostName: "Crash fixture",
      hasMachineCredential: false,
      platform: "darwin",
      dataDir: `/tmp/bb-host-data/${hostId}`,
      localApiPort: null,
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      activeThreads: activeThreads.map((threadId) => ({ threadId })),
      openThreadWork: [],
    }),
  });
  expect(response.status, await response.clone().text()).toBe(201);
  const body: unknown = await response.json();
  if (
    typeof body !== "object" ||
    body === null ||
    !("sessionId" in body) ||
    typeof body.sessionId !== "string"
  )
    throw new Error("Missing restored daemon session");
  registerTestHostRpcCapture(harness.deps, {
    hostId,
    sessionId: body.sessionId,
  });
  await runQueuedMessageDispatch(harness.deps, {
    kind: "host-connected",
    hostId,
  });
  await runQueuedMessageDispatch(harness.deps, {
    kind: "time-reached",
    now: Date.now() + 60_000,
  });
  await joinDispatchers(harness);
  return body.sessionId;
}

async function withRestarts(
  run: (
    rig: {
      harness(): TestAppHarness;
      restore(activeThreads?: string[]): Promise<string>;
    },
    data: Fixture,
  ) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), "bb-team-crash-"));
  let harness = await createTestAppHarness();
  const data = fixture(harness);
  let snapshot = 0;
  try {
    await run(
      {
        harness: () => harness,
        async restore(activeThreads = []) {
          const path = join(directory, `restart-${++snapshot}.sqlite`);
          await harness.db.$client.backup(path);
          const previous = harness;
          await closeHarness(previous, data.host.id);
          harness = await createTestAppHarness({
            database: createConnection(path),
          });
          expect(harness.hub).not.toBe(previous.hub);
          expect(harness.deps.lifecycleDedupers).not.toBe(
            previous.deps.lifecycleDedupers,
          );
          expect(harness.deps.pendingInteractions).not.toBe(
            previous.deps.pendingInteractions,
          );
          expect(harness.deps.providerRegistry).not.toBe(
            previous.deps.providerRegistry,
          );
          await recoverThreadLifecyclesAfterRestart(harness.deps);
          return reconnect(
            harness,
            data.host.id,
            data.session.instanceId,
            activeThreads,
          );
        },
      },
      data,
    );
  } finally {
    await closeHarness(harness, data.host.id);
    await rm(directory, { recursive: true, force: true });
  }
}

async function dispatchRoot(harness: TestAppHarness, data: Fixture) {
  const root = await startAgentTeamRequest(harness.deps, data.args);
  await sendNextQueuedMessageIfPresent(harness.deps, {
    threadId: root.threadId,
  });
  const queued = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "thread.start" && command.threadId === root.threadId,
  );
  if (queued.command.type !== "thread.start")
    throw new Error("Expected thread.start");
  const run = listQueuedTaskRunsByIds(harness.db, {
    threadId: root.threadId,
    queuedMessageIds: [root.queuedMessageId],
  })[0]!;
  expect(run).toMatchObject({
    state: "running",
    turnId: null,
    requestId: queued.command.requestId,
  });
  expect(getQueuedThreadMessage(harness.db, root.queuedMessageId)).toBeNull();
  expect(getThreadRunDispatch(harness.db, queued.command)?.state).toBe(
    "uncertain",
  );
  const input = getAgentTeamManagedInputByQueue(
    harness.db,
    root.queuedMessageId,
  )!;
  const dispatch = getThreadRunDispatch(harness.db, queued.command)!;
  return { root, queued, command: queued.command, run, input, dispatch };
}

function assertRestoredOwnership(
  harness: TestAppHarness,
  original: Awaited<ReturnType<typeof dispatchRoot>>,
) {
  expect(
    getAgentTeamExecutionByTask(harness.db, original.root.taskId)?.id,
  ).toBe(original.root.executionId);
  expect(
    getAgentTeamManagedInputByQueue(harness.db, original.root.queuedMessageId),
  ).toEqual(original.input);
  expect(getThreadRunDispatch(harness.db, original.command)?.executionId).toBe(
    original.dispatch.executionId,
  );
  const run = listQueuedTaskRunsByIds(harness.db, {
    threadId: original.root.threadId,
    queuedMessageIds: [original.root.queuedMessageId],
  })[0]!;
  expect(run).toMatchObject({
    queuedMessageId: original.run.queuedMessageId,
    threadId: original.run.threadId,
    originalRequestId: original.run.originalRequestId,
    requestId: original.command.requestId,
    providerId: original.run.providerId,
    providerSessionId: original.run.providerSessionId,
    createdAt: original.run.createdAt,
  });
  expect(
    getQueuedThreadMessage(harness.db, original.root.queuedMessageId),
  ).toBeNull();
  return run;
}

async function stopRoot(
  harness: TestAppHarness,
  data: Fixture,
  taskId: string,
  sessionId: string,
) {
  const responder = registerHostRpcResponder(harness, {
    hostId: data.host.id,
    sessionId,
    handle: ({ command }) => {
      if (command.type !== "thread.stop")
        throw new Error(`Unexpected ${command.type}`);
      return { ok: true, result: { providerCheckpointId: null } };
    },
  });
  try {
    await stopAgentTeamTaskTree(harness.deps, {
      taskId,
      expectedGeneration: 0,
    });
  } finally {
    responder.unregister();
    registerTestHostRpcCapture(harness.deps, {
      hostId: data.host.id,
      sessionId,
    });
  }
}

async function postLateInput(
  harness: TestAppHarness,
  sessionId: string,
  threadId: string,
  requestId: ReturnType<typeof requests>[number]["requestId"],
  terminal: boolean,
) {
  const turnId = "restored-exact-turn";
  const providerThreadId = `native-${threadId}`;
  const events: ThreadEvent[] = [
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
  ];
  if (terminal) {
    events.push(
      {
        type: "item/completed",
        threadId,
        providerThreadId,
        scope: turnScope(turnId),
        item: {
          type: "agentMessage",
          id: "late-stopped-output",
          text: "Late stopped output",
        },
      },
      {
        type: "turn/completed",
        threadId,
        providerThreadId,
        scope: turnScope(turnId),
        status: "completed",
      },
    );
  }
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
  await agentTeamResultRecoverySweep(harness.deps).run(
    harness.deps,
    Date.now(),
  );
  await joinDispatchers(harness);
}

describe("managed team server crashes with a surviving daemon", () => {
  it.each([false, true])(
    "restores acceptance before provisioning, stopped=%s",
    async (stopped) => {
      await withRestarts(async (rig, data) => {
        const accepted = rig
          .harness()
          .db.transaction((tx) =>
            acceptAgentTeamRequestInTransaction(tx, data.args),
          );
        expect(
          rig.harness().db.select().from(agentTeamTaskExecutions).all(),
        ).toEqual([]);
        const sessionId = await rig.restore();
        const harness = rig.harness();
        expect(getAgentTeamRequest(harness.db, accepted.request.id)).toEqual(
          accepted.request,
        );
        if (stopped) {
          await stopRoot(harness, data, accepted.task.id, sessionId);
          await expect(
            startAgentTeamRequest(harness.deps, data.args),
          ).rejects.toThrow();
          expect(getAgentTeamTask(harness.db, accepted.task.id)?.status).toBe(
            "cancelled",
          );
          expect(
            harness.db.select().from(agentTeamTaskExecutions).all(),
          ).toEqual([]);
          expect(requests(harness, data.thread.id)).toEqual([]);
          expect(
            listQueuedThreadCommands(harness, "thread.start", data.thread.id),
          ).toEqual([]);
          return;
        }
        const first = await dispatchRoot(harness, data);
        const replay = await startAgentTeamRequest(harness.deps, data.args);
        expect(replay).toEqual({ ...first.root, replayed: true });
        expect(first.root.requestId).toBe(accepted.request.id);
        expect(first.root.taskId).toBe(accepted.task.id);
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        expect(
          harness.db.select().from(agentTeamManagedInputs).all(),
        ).toHaveLength(1);
        expect(requests(harness, first.root.threadId)).toHaveLength(1);
        expect(inferenceCommands(harness, first.root.threadId)).toHaveLength(1);
        await reportQueuedCommandSuccess(harness, first.queued, {
          providerThreadId: `native-${first.root.threadId}`,
        });
      });
    },
  );

  it.each([false, true])(
    "does not repeat an unacknowledged claimed root after two restores, stopped=%s",
    async (stopped) => {
      await withRestarts(async (rig, data) => {
        const first = await dispatchRoot(rig.harness(), data);
        forgetQueuedCommand(first.queued);
        await rig.restore([first.root.threadId]);
        const sessionId = await rig.restore([first.root.threadId]);
        const harness = rig.harness();
        expect(getThreadRunDispatch(harness.db, first.command)).toMatchObject({
          state: "uncertain",
        });
        assertRestoredOwnership(harness, first);
        expect(requests(harness, first.root.threadId)).toHaveLength(1);
        expect(inferenceCommands(harness, first.root.threadId)).toEqual([]);
        expect(
          getAgentTeamResultByInput(harness.db, first.input.id),
        ).toBeNull();
        if (stopped)
          await stopRoot(harness, data, first.root.taskId, sessionId);
        await postLateInput(
          harness,
          sessionId,
          first.root.threadId,
          first.command.requestId,
          stopped,
        );
        expect(getThreadRunDispatch(harness.db, first.command)?.state).toBe(
          "uncertain",
        );
        expect(requests(harness, first.root.threadId)).toHaveLength(1);
        expect(inferenceCommands(harness, first.root.threadId)).toEqual([]);
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        if (stopped) {
          expect(getAgentTeamTask(harness.db, first.root.taskId)?.status).toBe(
            "cancelled",
          );
          expect(
            getAgentTeamResultByInput(harness.db, first.input.id),
          ).toBeNull();
        }
      });
    },
  );

  it.each([false, true])(
    "restores an accepted RPC before native turn binding without a second inference, stopped=%s",
    async (stopped) => {
      await withRestarts(async (rig, data) => {
        const first = await dispatchRoot(rig.harness(), data);
        await reportQueuedCommandSuccess(rig.harness(), first.queued, {
          providerThreadId: `native-${first.root.threadId}`,
        });
        expect(
          getThreadRunDispatch(rig.harness().db, first.command)?.state,
        ).toBe("accepted");
        expect(
          listQueuedTaskRunsByIds(rig.harness().db, {
            threadId: first.root.threadId,
            queuedMessageIds: [first.root.queuedMessageId],
          })[0]?.turnId,
        ).toBeNull();
        const sessionId = await rig.restore([first.root.threadId]);
        const harness = rig.harness();
        expect(
          getAgentTeamResultByInput(harness.db, first.input.id),
        ).toBeNull();
        if (stopped)
          await stopRoot(harness, data, first.root.taskId, sessionId);
        await postLateInput(
          harness,
          sessionId,
          first.root.threadId,
          first.command.requestId,
          stopped,
        );
        await postLateInput(
          harness,
          sessionId,
          first.root.threadId,
          first.command.requestId,
          stopped,
        );
        expect(getThreadRunDispatch(harness.db, first.command)?.state).toBe(
          "accepted",
        );
        const restoredRun = assertRestoredOwnership(harness, first);
        if (stopped) {
          expect(getAgentTeamTask(harness.db, first.root.taskId)?.status).toBe(
            "cancelled",
          );
          expect(
            getAgentTeamResultByInput(harness.db, first.input.id),
          ).toBeNull();
        } else
          expect(restoredRun).toMatchObject({
            state: "running",
            turnId: "restored-exact-turn",
          });
        expect(requests(harness, first.root.threadId)).toHaveLength(1);
        expect(inferenceCommands(harness, first.root.threadId)).toEqual([]);
        expect(
          harness.db.select().from(agentTeamManagedInputs).all(),
        ).toHaveLength(1);
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
      });
    },
  );
});
