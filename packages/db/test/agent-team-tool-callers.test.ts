import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
  PERSONAL_PROJECT_ID,
} from "@bb/domain";
import {
  createEnvironment,
  createThread,
  getQueuedThreadMessage,
  noopNotifier,
  openSession,
  upsertHost,
  recordQueuedTaskRunsAdmittedInTransaction,
  bindQueuedTaskRunsToTurnInTransaction,
  agentTeamManagedInputs,
  agentTeamRequests,
  agentTeamTasks,
  agentTeamTaskExecutions,
  events,
  hostDaemonSessions,
  environments,
  threads,
  threadRunStates,
  queuedTaskRuns,
  queuedThreadMessages,
  type DbConnection,
} from "../src/index.js";
import {
  acceptAgentTeamRequestInTransaction,
  enqueueAgentTeamTaskInTransaction,
  getAgentTeamManagedInputByQueue,
  reserveAgentTeamChildTaskInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
} from "../src/data/agent-teams.js";
import { requireCurrentAgentTeamToolCallerInTransaction } from "../src/data/agent-team-tool-callers.js";
import { createMigratedConnection } from "../src/testing.js";

const opened: DbConnection[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
});

function fixture(
  options: { child?: boolean; providerSessionId?: string | null } = {},
) {
  const db = createMigratedConnection();
  opened.push(db);
  const host = upsertHost(db, noopNotifier, { name: "authority-host" });
  const otherHost = upsertHost(db, noopNotifier, { name: "other-host" });
  const session = openSession(db, {
    hostId: host.id,
    instanceId: "authority-instance",
    hostName: "authority-host",
    dataDir: "/tmp/authority-host",
    protocolVersion: 1,
    heartbeatIntervalMs: 10000,
    leaseTimeoutMs: 30000,
  });
  const environment = createEnvironment(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    hostId: host.id,
    path: "/tmp/authority-workspace",
    providerOwnsPath: false,
    status: "ready",
  });
  const origin = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: environment.id,
    providerId: "codex",
    status: "idle",
  });
  const role = (
    id: string,
    kind: "orchestrator" | "worker",
    allowedRoleIds: string[],
  ) => ({
    id,
    name: id,
    kind,
    providerId: "codex",
    model: "selected-model",
    reasoningLevel: "high",
    permissionMode: "full",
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
    id: "authority-team",
    name: "Team",
    projectId: PERSONAL_PROJECT_ID,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 10, maxDepth: 1 },
    roles: [
      role("lead", "orchestrator", ["worker"]),
      role("worker", "worker", []),
    ],
    edges: [],
  });
  saveAgentTeamDefinition(db, { definition, expectedRevision: null });
  setProjectAgentTeam(db, {
    projectId: PERSONAL_PROJECT_ID,
    teamId: definition.id,
    expectedRevision: null,
  });
  const accepted = db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, {
      projectId: PERSONAL_PROJECT_ID,
      originThreadId: origin.id,
      originRequestId: "authority-request",
      idempotencyKey: "authority-request",
      input: [{ type: "text", text: "Task", mentions: [] }],
      permissionCeiling: "full",
    }),
  );
  const task = options.child
    ? db.transaction((tx) =>
        reserveAgentTeamChildTaskInTransaction(tx, {
          parentTaskId: accepted.task.id,
          parentGeneration: 0,
          requestGeneration: 0,
          delegationKey: "worker",
          roleId: "worker",
          prompt: "Worker",
        }),
      )
    : accepted.task;
  let parentThreadId = origin.id;
  if (options.child) {
    const parentThread = createThread(db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: environment.id,
      providerId: "codex",
      parentThreadId: origin.id,
      status: "pending",
    });
    db.transaction((tx) =>
      enqueueAgentTeamTaskInTransaction(tx, {
        taskId: accepted.task.id,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId: parentThread.id,
      }),
    );
    parentThreadId = parentThread.id;
  }
  const thread = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: environment.id,
    providerId: "codex",
    parentThreadId,
    status: "pending",
  });
  const execution = db.transaction((tx) =>
    enqueueAgentTeamTaskInTransaction(tx, {
      taskId: task.id,
      taskGeneration: 0,
      requestGeneration: 0,
      threadId: thread.id,
    }),
  );
  const queue = getQueuedThreadMessage(db, execution.queuedMessageId)!;
  const requestId = encodeClientTurnRequestIdNumber({ value: 123 });
  const source = {
    providerId: "codex",
    providerSessionId:
      options.providerSessionId === undefined
        ? "provider-session"
        : options.providerSessionId,
  };
  const args = {
    authenticatedHostId: host.id,
    sessionId: session.id,
    threadId: thread.id,
    providerThreadId: "native-thread",
    turnId: "authority-turn",
    source,
  };
  db.transaction((tx) => {
    tx.update(threads)
      .set({ status: "active", providerSessionId: source.providerSessionId })
      .where(eq(threads.id, thread.id))
      .run();
    tx.update(agentTeamTasks)
      .set({ status: "running" })
      .where(eq(agentTeamTasks.id, task.id))
      .run();
    recordQueuedTaskRunsAdmittedInTransaction(tx, {
      queuedMessages: [queue],
      requestId,
      threadId: thread.id,
      source,
    });
    bindQueuedTaskRunsToTurnInTransaction(tx, {
      threadId: thread.id,
      requestId,
      turnId: args.turnId,
      source,
    });
    tx.delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, queue.id))
      .run();
  });
  const start = (
    sequence: number,
    patch: Partial<typeof events.$inferInsert> = {},
  ) =>
    db
      .insert(events)
      .values({
        id: "authority-event-" + sequence,
        threadId: thread.id,
        scopeKind: "turn",
        turnId: args.turnId,
        providerId: source.providerId,
        providerSessionId: source.providerSessionId,
        providerThreadId: args.providerThreadId,
        sequence,
        type: "turn/started",
        parentToolCallId: null,
        data: JSON.stringify({ providerThreadId: args.providerThreadId }),
        createdAt: Date.now(),
        ...patch,
      })
      .run();
  start(1);
  const input = getAgentTeamManagedInputByQueue(db, queue.id)!;
  const resolve = (
    override: Partial<
      Parameters<typeof requireCurrentAgentTeamToolCallerInTransaction>[1]
    > = {},
  ) =>
    db.transaction((tx) =>
      requireCurrentAgentTeamToolCallerInTransaction(tx, {
        ...args,
        ...override,
      }),
    );
  return {
    db,
    host,
    otherHost,
    session,
    environment,
    origin,
    accepted,
    task,
    thread,
    execution,
    queue,
    requestId,
    source,
    args,
    input,
    start,
    resolve,
  };
}

describe("current managed tool caller", () => {
  it.each([null, "provider-session"])(
    "derives the exact admitted caller with provider session %s",
    (providerSessionId) => {
      const data = fixture({ providerSessionId });
      const caller = data.resolve();
      expect(caller.context.execution.id).toBe(data.execution.id);
      expect(caller.context.task.id).toBe(data.task.id);
      expect(caller.context.request.id).toBe(data.accepted.request.id);
      expect(caller.input.id).toBe(data.input.id);
      expect(caller.actualRequestId).toBe(data.requestId);
      expect(caller.source).toEqual(data.source);
      expect(caller.hostId).toBe(data.host.id);
      expect(caller.sessionId).toBe(data.session.id);
      expect(caller.daemonProtocolVersion).toBe(1);
    },
  );

  it("rejects an active ordinary thread without a managed receipt", () => {
    const data = fixture();
    data.db
      .update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, data.origin.id))
      .run();
    expect(() =>
      data.resolve({
        threadId: data.origin.id,
        source: { providerId: "codex", providerSessionId: null },
      }),
    ).toThrow();
  });

  it.each(["queued", "unacknowledged"])("rejects %s input", (state) => {
    const data = fixture();
    data.db
      .update(queuedTaskRuns)
      .set(
        state === "queued"
          ? {
              state: "queued",
              requestId: null,
              originalRequestId: null,
              providerId: null,
              providerSessionId: null,
              turnId: null,
            }
          : { turnId: null },
      )
      .where(eq(queuedTaskRuns.queuedMessageId, data.queue.id))
      .run();
    expect(data.resolve).toThrow();
  });

  it.each(["succeeded", "failed", "cancelled"] as const)(
    "rejects a terminal %s run",
    (state) => {
      const data = fixture();
      data.db
        .update(queuedTaskRuns)
        .set({ state })
        .where(eq(queuedTaskRuns.queuedMessageId, data.queue.id))
        .run();
      expect(data.resolve).toThrow();
    },
  );

  it.each(["idle", "pending", "starting", "stopping"] as const)(
    "rejects %s thread",
    (status) => {
      const data = fixture();
      data.db
        .update(threads)
        .set({ status })
        .where(eq(threads.id, data.thread.id))
        .run();
      expect(data.resolve).toThrow();
    },
  );

  it.each(["archived", "deleted"])("rejects %s thread", (state) => {
    const data = fixture();
    data.db
      .update(threads)
      .set(
        state === "archived"
          ? { archivedAt: Date.now() }
          : { deletedAt: Date.now() },
      )
      .where(eq(threads.id, data.thread.id))
      .run();
    expect(data.resolve).toThrow();
  });

  it.each([
    "missing session",
    "closed session",
    "wrong authenticated host",
    "wrong session host",
    "wrong thread host",
  ])("rejects %s", (state) => {
    const data = fixture();
    if (state === "closed session")
      data.db
        .update(hostDaemonSessions)
        .set({ status: "closed", closedAt: Date.now() })
        .where(eq(hostDaemonSessions.id, data.session.id))
        .run();
    if (state === "wrong session host")
      data.db
        .update(hostDaemonSessions)
        .set({ hostId: data.otherHost.id })
        .where(eq(hostDaemonSessions.id, data.session.id))
        .run();
    if (state === "wrong thread host")
      data.db
        .update(environments)
        .set({ hostId: data.otherHost.id })
        .where(eq(environments.id, data.environment.id))
        .run();
    expect(() =>
      data.resolve(
        state === "missing session"
          ? { sessionId: "missing" }
          : state === "wrong authenticated host"
            ? { authenticatedHostId: data.otherHost.id }
            : {},
      ),
    ).toThrow();
  });

  it.each([
    null,
    { providerId: "other", providerSessionId: "provider-session" },
    { providerId: "codex", providerSessionId: "old-session" },
  ])("rejects absent or stale explicit source %j", (source) => {
    const data = fixture();
    expect(() => data.resolve({ source })).toThrow();
  });

  it.each([
    "missing",
    "nested",
    "provider",
    "session",
    "provider thread",
    "superseded source",
    "completed",
  ])("rejects %s root turn provenance", (state) => {
    const data = fixture();
    if (state === "missing")
      data.db.delete(events).where(eq(events.threadId, data.thread.id)).run();
    if (state === "nested")
      data.db
        .update(events)
        .set({ parentToolCallId: "native-parent" })
        .where(eq(events.threadId, data.thread.id))
        .run();
    if (state === "provider")
      data.db
        .update(events)
        .set({ providerId: "other" })
        .where(eq(events.threadId, data.thread.id))
        .run();
    if (state === "session")
      data.db
        .update(events)
        .set({ providerSessionId: "old-session" })
        .where(eq(events.threadId, data.thread.id))
        .run();
    if (state === "provider thread")
      data.db
        .update(events)
        .set({ providerThreadId: "other-native" })
        .where(eq(events.threadId, data.thread.id))
        .run();
    if (state === "superseded source")
      data.start(2, { providerSessionId: "old-session" });
    if (state === "completed")
      data.start(2, {
        type: "turn/completed",
        data: JSON.stringify({
          status: "completed",
          providerThreadId: data.args.providerThreadId,
        }),
      });
    expect(data.resolve).toThrow();
  });

  it.each([
    "execution Stop",
    "runtime Stop",
    "task generation",
    "request generation",
    "input task generation",
    "input request generation",
  ])("rejects %s before mutation", (state) => {
    const data = fixture();
    if (state === "execution Stop")
      data.db
        .update(agentTeamTaskExecutions)
        .set({
          stopRequestedAt: Date.now(),
          stopProviderId: "codex",
          stopProviderSessionId: data.source.providerSessionId,
        })
        .where(eq(agentTeamTaskExecutions.id, data.execution.id))
        .run();
    if (state === "runtime Stop")
      data.db
        .insert(threadRunStates)
        .values({
          threadId: data.thread.id,
          stopReason: "manual-stop",
          stopRequestedAt: Date.now(),
          updatedAt: Date.now(),
        })
        .run();
    if (state === "task generation")
      data.db
        .update(agentTeamTasks)
        .set({ generation: 1 })
        .where(eq(agentTeamTasks.id, data.task.id))
        .run();
    if (state === "request generation")
      data.db
        .update(agentTeamRequests)
        .set({ generation: 1 })
        .where(eq(agentTeamRequests.id, data.accepted.request.id))
        .run();
    if (state === "input task generation")
      data.db
        .update(agentTeamManagedInputs)
        .set({ taskGeneration: 1 })
        .where(eq(agentTeamManagedInputs.id, data.input.id))
        .run();
    if (state === "input request generation")
      data.db
        .update(agentTeamManagedInputs)
        .set({ requestGeneration: 1 })
        .where(eq(agentTeamManagedInputs.id, data.input.id))
        .run();
    expect(data.resolve).toThrow();
  });

  it("rejects a dead ancestor even while the worker remains active", () => {
    const data = fixture({ child: true });
    data.db
      .update(agentTeamTasks)
      .set({ status: "cancelled" })
      .where(eq(agentTeamTasks.id, data.accepted.task.id))
      .run();
    expect(data.resolve).toThrow();
  });

  it("rejects two matching admitted inputs instead of choosing one", () => {
    const data = fixture();
    const run = data.db
      .select()
      .from(queuedTaskRuns)
      .where(eq(queuedTaskRuns.queuedMessageId, data.queue.id))
      .get()!;
    data.db
      .insert(agentTeamManagedInputs)
      .values({
        ...data.input,
        id: "second-input",
        queuedMessageId: "second-queue",
        idempotencyKey: "second",
      })
      .run();
    data.db
      .insert(queuedTaskRuns)
      .values({ ...run, queuedMessageId: "second-queue" })
      .run();
    expect(data.resolve).toThrow();
  });

  it("rejects a captured old turn when a new managed input is admitted", () => {
    const data = fixture();
    const previous = data.resolve();
    const run = data.db
      .select()
      .from(queuedTaskRuns)
      .where(eq(queuedTaskRuns.queuedMessageId, data.queue.id))
      .get()!;
    const requestId = encodeClientTurnRequestIdNumber({ value: 124 });
    data.db
      .update(queuedTaskRuns)
      .set({ state: "succeeded" })
      .where(eq(queuedTaskRuns.queuedMessageId, data.queue.id))
      .run();
    data.db
      .insert(agentTeamManagedInputs)
      .values({
        ...data.input,
        id: "next-input",
        kind: "child-results",
        queuedMessageId: "next-queue",
        idempotencyKey: "next",
      })
      .run();
    data.db
      .insert(queuedTaskRuns)
      .values({
        ...run,
        queuedMessageId: "next-queue",
        requestId,
        originalRequestId: requestId,
        turnId: "next-turn",
      })
      .run();
    data.start(2, { turnId: "next-turn" });
    expect(data.resolve).toThrow();
    const next = data.resolve({ turnId: "next-turn" });
    expect(next.input.id).not.toBe(previous.input.id);
    expect(next.actualRequestId).toBe(requestId);
  });
});
