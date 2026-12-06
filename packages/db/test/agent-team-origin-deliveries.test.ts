import { dropAgentTeamChatSchema } from "./helpers/rewind.js";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  encodeClientTurnRequestIdNumber,
  agentTeamDefinitionSchema,
} from "@bb/domain";
import {
  createConnection,
  createThread,
  migrate,
  noopNotifier,
  events,
  threads,
  projects,
  agentTeamRequests,
  agentTeamTasks,
  agentTeamTaskExecutions,
  agentTeamManagedInputs,
  agentTeamTaskResults,
  agentTeamOriginDeliveries,
  threadRunStates,
  queuedTaskRuns,
  queuedThreadMessages,
  threadTurnRequests,
  getQueuedThreadMessage,
  recordQueuedTaskRunsAdmittedInTransaction,
  bindQueuedTaskRunsToTurnInTransaction,
  settleQueuedTaskRunsForTurnInTransaction,
  acceptAgentTeamRequestInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  reserveAgentTeamChildTaskInTransaction,
  enqueueAgentTeamTaskInTransaction,
  recordAgentTeamResultInTransaction,
  verifyAgentTeamResultInTransaction,
  getAgentTeamOriginDelivery,
  listAgentTeamResultsNeedingOriginDelivery,
  deliverAgentTeamResultToOriginInTransaction,
  type DbConnection,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";

const opened: DbConnection[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function definition(revision = 1, maxTasks = 20) {
  const role = (
    id: string,
    kind: "orchestrator" | "worker",
    allowed: string[],
    permissionMode: "full" | "accept-edits",
  ) => ({
    id,
    name: id,
    kind,
    providerId: "codex",
    model: "selected-model",
    reasoningLevel: "high",
    permissionMode,
    accountBindingId: null,
    instructions: {
      systemPrompt: id + " prompt",
      rules: id + " rules",
      revision: 0,
    },
    delegation: {
      enabled: allowed.length > 0,
      allowedRoleIds: allowed,
      maxChildren: allowed.length ? 6 : 0,
      maxConcurrentChildren: allowed.length ? 1 : 0,
    },
  });
  return agentTeamDefinitionSchema.parse({
    id: "team",
    projectId: PERSONAL_PROJECT_ID,
    name: "Team",
    revision,
    entryRoleId: "lead",
    instructions: {
      rules: revision === 1 ? "Original team rules" : "Changed team rules",
      revision,
    },
    limits: { maxConcurrentExecutions: 1, maxTasks, maxDepth: 3 },
    roles: [
      role("lead", "orchestrator", ["worker"], "full"),
      role("worker", "worker", ["reviewer"], "accept-edits"),
      role("reviewer", "worker", [], "accept-edits"),
    ],
    edges: [],
  });
}

function setup() {
  const db = createMigratedConnection();
  opened.push(db);
  const origin = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    providerId: "codex",
    status: "idle",
  });
  saveAgentTeamDefinition(db, {
    definition: definition(),
    expectedRevision: null,
  });
  setProjectAgentTeam(db, {
    projectId: PERSONAL_PROJECT_ID,
    teamId: "team",
    expectedRevision: null,
  });
  return { db, origin };
}

function accept(
  db: DbConnection,
  originThreadId: string,
  key = "request",
  text = "Implement the change",
) {
  return db.transaction(
    (tx) =>
      acceptAgentTeamRequestInTransaction(tx, {
        projectId: PERSONAL_PROJECT_ID,
        originThreadId,
        originRequestId: key,
        idempotencyKey: key,
        input: [{ type: "text", text, mentions: [] }],
        permissionCeiling: "full",
      }),
    { behavior: "immediate" },
  );
}

function child(
  db: DbConnection,
  parentTaskId: string,
  key: string,
  roleId = "worker",
) {
  return db.transaction(
    (tx) =>
      reserveAgentTeamChildTaskInTransaction(tx, {
        parentTaskId,
        parentGeneration: 0,
        requestGeneration: 0,
        delegationKey: key,
        roleId,
        prompt: "Delegated " + key,
      }),
    { behavior: "immediate" },
  );
}

function queueTask(db: DbConnection, taskId: string, parentThreadId: string) {
  const parent = db
    .select()
    .from(threads)
    .where(eq(threads.id, parentThreadId))
    .get();
  const thread = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    providerId: "codex",
    environmentId: parent?.environmentId ?? null,
    parentThreadId,
    status: "pending",
  });
  const execution = db.transaction(
    (tx) =>
      enqueueAgentTeamTaskInTransaction(tx, {
        taskId,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId: thread.id,
      }),
    { behavior: "immediate" },
  );
  return {
    thread,
    execution,
    queue: getQueuedThreadMessage(db, execution.queuedMessageId)!,
  };
}

function admitManaged(
  db: DbConnection,
  queuedMessageId: string,
  value: number,
) {
  const queue = getQueuedThreadMessage(db, queuedMessageId)!;
  const requestId = encodeClientTurnRequestIdNumber({ value });
  const turnId = "managed-turn-" + value;
  const source = { providerId: "codex", providerSessionId: null };
  db.transaction((tx) => {
    recordQueuedTaskRunsAdmittedInTransaction(tx, {
      queuedMessages: [queue],
      requestId,
      threadId: queue.threadId,
      source,
    });
    tx.delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, queue.id))
      .run();
    bindQueuedTaskRunsToTurnInTransaction(tx, {
      threadId: queue.threadId,
      requestId,
      turnId,
      source,
    });
    tx.update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, queue.threadId))
      .run();
  });
  return { queue, requestId, turnId, source };
}

function finishManaged(
  db: DbConnection,
  queuedMessageId: string,
  value: number,
  output = "Raw report",
  outputTruncated = false,
) {
  const run = admitManaged(db, queuedMessageId, value);
  db.transaction((tx) => {
    tx.insert(events)
      .values({
        id: "managed-message-" + value,
        threadId: run.queue.threadId,
        scopeKind: "turn",
        turnId: run.turnId,
        providerId: "codex",
        providerSessionId: null,
        sequence: value,
        type: "item/completed",
        itemKind: "agentMessage",
        itemId: "message-" + value,
        parentToolCallId: null,
        data: JSON.stringify({
          item: {
            type: "agentMessage",
            id: "message-" + value,
            text: output,
            status: "completed",
          },
        }),
        createdAt: Date.now(),
      })
      .run();
    settleQueuedTaskRunsForTurnInTransaction(tx, {
      threadId: run.queue.threadId,
      turnId: run.turnId,
      source: run.source,
      state: "succeeded",
      failureReason: null,
    });
    tx.update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, run.queue.threadId))
      .run();
  });
  const args = {
    queuedMessageId,
    requestId: run.requestId,
    turnId: run.turnId,
    source: run.source,
    terminalState: "succeeded" as const,
    output,
    outputEventSequence: value,
    outputTruncated,
  };
  return {
    run,
    args,
    received: db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, args),
    ),
  };
}

function rootResult(
  db: DbConnection,
  originId: string,
  value: number,
  output = "Raw report",
  truncated = false,
) {
  const root = accept(db, originId, "origin-result-" + value);
  const bound = queueTask(db, root.task.id, originId);
  const completed = finishManaged(db, bound.queue.id, value, output, truncated);
  return { root, bound, result: completed.received.result! };
}

function deliver(db: DbConnection, resultId: string) {
  return db.transaction(
    (tx) => deliverAgentTeamResultToOriginInTransaction(tx, { resultId }),
    { behavior: "immediate" },
  );
}

function originEvents(db: DbConnection, threadId: string) {
  return db
    .select()
    .from(events)
    .where(
      and(eq(events.threadId, threadId), eq(events.type, "system/operation")),
    )
    .all();
}

function databaseFile(db: DbConnection) {
  const directory = mkdtempSync(join(tmpdir(), "bb-team-origin-delivery-"));
  directories.push(directory);
  const path = join(directory, "fixture.sqlite");
  writeFileSync(path, db.$client.serialize());
  return path;
}

function openFile(path: string) {
  const db = createConnection(path);
  opened.push(db);
  return db;
}

describe("durable root result origin delivery", () => {
  it("delivers the full bounded raw output at thread scope without claiming verification or enqueuing a turn", () => {
    const { db, origin } = setup();
    const output = "x".repeat(65_536);
    const seeded = rootResult(db, origin.id, 5000, output, true);
    const requestsBefore = db.select().from(agentTeamRequests).all();
    const tasksBefore = db.select().from(agentTeamTasks).all();
    const resultsBefore = db.select().from(agentTeamTaskResults).all();
    const queuesBefore = db.select().from(queuedThreadMessages).all();
    const runsBefore = db.select().from(queuedTaskRuns).all();
    const turnsBefore = db.select().from(threadTurnRequests).all();
    const delivery = deliver(db, seeded.result.id);
    expect(delivery.created).toBe(true);
    expect(delivery.receipt).toMatchObject({
      resultId: seeded.result.id,
      requestId: seeded.root.request.id,
      originThreadId: origin.id,
      status: "delivered",
      reason: null,
    });
    const event = originEvents(db, origin.id)[0]!;
    expect(event).toMatchObject({
      scopeKind: "thread",
      turnId: null,
      providerThreadId: null,
      sequence: delivery.receipt.eventSequence,
    });
    expect(JSON.parse(event.data)).toEqual({
      operation: "agent_team_result",
      operationId: "agent_team_result:" + seeded.result.id,
      status: "received",
      message: "Team result: unverified raw report (succeeded).\n\n" + output,
      metadata: {
        resultId: seeded.result.id,
        requestId: seeded.root.request.id,
        teamId: seeded.root.request.teamId,
        originThreadId: origin.id,
        originRequestId: seeded.root.request.originRequestId,
        taskId: seeded.root.task.id,
        roleId: seeded.root.task.roleId,
        taskGeneration: 0,
        requestGeneration: 0,
        inputId: seeded.result.inputId,
        executionId: seeded.bound.execution.id,
        executionThreadId: seeded.bound.thread.id,
        actualRequestId: seeded.result.actualRequestId,
        turnId: seeded.result.turnId,
        source: { providerId: "codex", providerSessionId: null },
        terminalState: "succeeded",
        verdict: "unverified",
        outputTruncated: true,
        outputEventSequence: seeded.result.outputEventSequence,
        evidence: null,
        verifierKind: null,
        verifierInputId: null,
        verifiedAt: null,
      },
    });
    expect(getAgentTeamOriginDelivery(db, seeded.result.id)).toEqual(
      delivery.receipt,
    );
    expect(db.select().from(agentTeamRequests).all()).toEqual(requestsBefore);
    expect(db.select().from(agentTeamTasks).all()).toEqual(tasksBefore);
    expect(db.select().from(agentTeamTaskResults).all()).toEqual(resultsBefore);
    expect(db.select().from(queuedThreadMessages).all()).toEqual(queuesBefore);
    expect(db.select().from(queuedTaskRuns).all()).toEqual(runsBefore);
    expect(db.select().from(threadTurnRequests).all()).toEqual(turnsBefore);
    expect(
      listAgentTeamResultsNeedingOriginDelivery(db, {
        limit: 128,
        excludeResultIds: [],
      }),
    ).toEqual([]);
  });

  it("delivers terminal transport failure as a raw failed report", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    const run = admitManaged(db, bound.queue.id, 5001);
    const output = "Provider transport failed";
    const result = db.transaction((tx) => {
      settleQueuedTaskRunsForTurnInTransaction(tx, {
        threadId: bound.thread.id,
        turnId: run.turnId,
        source: run.source,
        state: "failed",
        failureReason: output,
      });
      return recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: bound.queue.id,
        requestId: run.requestId,
        turnId: run.turnId,
        source: run.source,
        terminalState: "failed",
        output,
        outputEventSequence: null,
        outputTruncated: false,
      }).result!;
    });
    expect(deliver(db, result.id).receipt.status).toBe("delivered");
    expect(JSON.parse(originEvents(db, origin.id)[0]!.data)).toMatchObject({
      status: "failed",
      message: "Team result: unverified raw report (failed).\n\n" + output,
      metadata: { terminalState: "failed", verdict: "unverified" },
    });
    expect(db.select().from(agentTeamTaskResults).get()?.verdict).toBe(
      "unverified",
    );
  });

  it.each(["accepted", "rejected"] as const)(
    "keeps explicit %s verification separate and permits terminal task/request state",
    (verdict) => {
      const { db, origin } = setup();
      const seeded = rootResult(db, origin.id, 5002);
      db.transaction((tx) =>
        verifyAgentTeamResultInTransaction(tx, {
          resultId: seeded.result.id,
          verdict,
          evidence: { summary: "Owner checked", references: ["source:5002"] },
          verifier: { kind: "owner" },
        }),
      );
      const resultBefore = db.select().from(agentTeamTaskResults).get()!;
      const taskBefore = db.select().from(agentTeamTasks).get()!;
      const requestBefore = db.select().from(agentTeamRequests).get()!;
      expect(deliver(db, seeded.result.id).receipt.status).toBe("delivered");
      expect(JSON.parse(originEvents(db, origin.id)[0]!.data)).toMatchObject({
        status: verdict === "accepted" ? "completed" : "failed",
        metadata: {
          verdict,
          evidence: resultBefore.evidence,
          verifierKind: "owner",
          verifiedAt: resultBefore.verifiedAt,
        },
      });
      expect(db.select().from(agentTeamTaskResults).get()).toEqual(
        resultBefore,
      );
      expect(db.select().from(agentTeamTasks).get()).toEqual(taskBefore);
      expect(db.select().from(agentTeamRequests).get()).toEqual(requestBefore);
    },
  );

  it("rejects nonroot and missing results without creating receipt or origin event", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "origin-child");
    const bound = queueTask(db, worker.id, parent.thread.id);
    const result = finishManaged(db, bound.queue.id, 5003).received.result!;
    expect(() => deliver(db, result.id)).toThrow("Only a root");
    expect(() => deliver(db, "missing-result")).toThrow("not found");
    expect(originEvents(db, origin.id)).toEqual([]);
    expect(db.select().from(agentTeamOriginDeliveries).all()).toEqual([]);
    expect(
      listAgentTeamResultsNeedingOriginDelivery(db, {
        limit: 128,
        excludeResultIds: [],
      }),
    ).toEqual([]);
  });

  it.each([
    "captured-stop",
    "live-stop",
    "stopping",
    "task-generation",
    "request-generation",
    "execution-generation",
    "input-generation",
    "cancelled-task",
    "cancelled-request",
    "archived-origin",
    "deleted-origin",
    "archived-project",
    "foreign-project",
    "archived-execution",
  ] as const)(
    "durably suppresses %s and does not retry after the fence changes",
    (kind) => {
      const { db, origin } = setup();
      const seeded = rootResult(db, origin.id, 5004);
      if (kind === "captured-stop")
        db.update(agentTeamTaskExecutions)
          .set({ stopRequestedAt: 1, stopProviderId: "codex" })
          .where(eq(agentTeamTaskExecutions.id, seeded.bound.execution.id))
          .run();
      if (kind === "live-stop")
        db.insert(threadRunStates)
          .values({
            threadId: seeded.bound.thread.id,
            stopReason: "manual-stop",
            stopRequestedAt: 1,
            updatedAt: 1,
          })
          .run();
      if (kind === "stopping")
        db.update(threads)
          .set({ status: "stopping" })
          .where(eq(threads.id, seeded.bound.thread.id))
          .run();
      if (kind === "task-generation")
        db.update(agentTeamTasks)
          .set({ generation: 1 })
          .where(eq(agentTeamTasks.id, seeded.root.task.id))
          .run();
      if (kind === "request-generation")
        db.update(agentTeamRequests)
          .set({ generation: 1 })
          .where(eq(agentTeamRequests.id, seeded.root.request.id))
          .run();
      if (kind === "execution-generation")
        db.update(agentTeamTaskExecutions)
          .set({ taskGeneration: 1 })
          .where(eq(agentTeamTaskExecutions.id, seeded.bound.execution.id))
          .run();
      if (kind === "input-generation")
        db.update(agentTeamManagedInputs)
          .set({ requestGeneration: 1 })
          .where(eq(agentTeamManagedInputs.id, seeded.result.inputId))
          .run();
      if (kind === "cancelled-task")
        db.update(agentTeamTasks)
          .set({ status: "cancelled" })
          .where(eq(agentTeamTasks.id, seeded.root.task.id))
          .run();
      if (kind === "cancelled-request")
        db.update(agentTeamRequests)
          .set({ status: "cancelled" })
          .where(eq(agentTeamRequests.id, seeded.root.request.id))
          .run();
      if (kind === "archived-origin")
        db.update(threads)
          .set({ archivedAt: 1 })
          .where(eq(threads.id, origin.id))
          .run();
      if (kind === "deleted-origin")
        db.update(threads)
          .set({ deletedAt: 1 })
          .where(eq(threads.id, origin.id))
          .run();
      if (kind === "archived-project")
        db.update(projects)
          .set({ deletedAt: 1 })
          .where(eq(projects.id, PERSONAL_PROJECT_ID))
          .run();
      if (kind === "foreign-project") {
        db.insert(projects)
          .values({
            id: "foreign",
            name: "Foreign",
            createdAt: 1,
            updatedAt: 1,
          })
          .run();
        db.update(threads)
          .set({ projectId: "foreign" })
          .where(eq(threads.id, origin.id))
          .run();
      }
      if (kind === "archived-execution")
        db.update(threads)
          .set({ archivedAt: 1 })
          .where(eq(threads.id, seeded.bound.thread.id))
          .run();
      const before = db.select().from(agentTeamTaskResults).all();
      const delivery = deliver(db, seeded.result.id);
      expect(delivery).toMatchObject({
        created: true,
        receipt: {
          status: "suppressed",
          eventSequence: null,
          reason: expect.any(String),
        },
      });
      expect(originEvents(db, origin.id)).toEqual([]);
      expect(db.select().from(agentTeamTaskResults).all()).toEqual(before);
      db.update(agentTeamTasks)
        .set({ generation: 0, status: "awaiting_review" })
        .where(eq(agentTeamTasks.id, seeded.root.task.id))
        .run();
      db.update(agentTeamRequests)
        .set({ generation: 0, status: "running" })
        .where(eq(agentTeamRequests.id, seeded.root.request.id))
        .run();
      db.update(agentTeamTaskExecutions)
        .set({ taskGeneration: 0, stopRequestedAt: null, stopProviderId: null })
        .where(eq(agentTeamTaskExecutions.id, seeded.bound.execution.id))
        .run();
      db.update(agentTeamManagedInputs)
        .set({ requestGeneration: 0 })
        .where(eq(agentTeamManagedInputs.id, seeded.result.inputId))
        .run();
      db.delete(threadRunStates)
        .where(eq(threadRunStates.threadId, seeded.bound.thread.id))
        .run();
      db.update(threads)
        .set({ status: "idle", archivedAt: null })
        .where(eq(threads.id, seeded.bound.thread.id))
        .run();
      db.update(threads)
        .set({
          projectId: PERSONAL_PROJECT_ID,
          deletedAt: null,
          archivedAt: null,
        })
        .where(eq(threads.id, origin.id))
        .run();
      db.update(projects)
        .set({ deletedAt: null })
        .where(eq(projects.id, PERSONAL_PROJECT_ID))
        .run();
      expect(deliver(db, seeded.result.id)).toEqual({
        receipt: delivery.receipt,
        created: false,
      });
      expect(
        listAgentTeamResultsNeedingOriginDelivery(db, {
          limit: 128,
          excludeResultIds: [],
        }),
      ).toEqual([]);
    },
  );

  it("rolls event, sequence side effects and receipt back together on caller or receipt failure", () => {
    const { db, origin } = setup();
    const seeded = rootResult(db, origin.id, 5005);
    expect(() =>
      db.transaction((tx) => {
        deliverAgentTeamResultToOriginInTransaction(tx, {
          resultId: seeded.result.id,
        });
        throw new Error("caller rollback");
      }),
    ).toThrow("caller rollback");
    expect(originEvents(db, origin.id)).toEqual([]);
    expect(getAgentTeamOriginDelivery(db, seeded.result.id)).toBeNull();
    db.$client.exec(
      "CREATE TRIGGER reject_origin_receipt BEFORE INSERT ON agent_team_origin_deliveries BEGIN SELECT RAISE(ABORT, 'receipt write rejected'); END;",
    );
    expect(() => deliver(db, seeded.result.id)).toThrow(
      "receipt write rejected",
    );
    expect(originEvents(db, origin.id)).toEqual([]);
    expect(getAgentTeamOriginDelivery(db, seeded.result.id)).toBeNull();
    db.$client.exec("DROP TRIGGER reject_origin_receipt");
    expect(deliver(db, seeded.result.id).receipt.eventSequence).toBe(1);
    expect(originEvents(db, origin.id)).toHaveLength(1);
    expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("keeps deduplication after event pruning and reopening the database", () => {
    const { db, origin } = setup();
    const seeded = rootResult(db, origin.id, 5006);
    const first = deliver(db, seeded.result.id);
    db.delete(events).where(eq(events.threadId, origin.id)).run();
    const reopened = openFile(databaseFile(db));
    expect(deliver(reopened, seeded.result.id)).toEqual({
      receipt: first.receipt,
      created: false,
    });
    expect(originEvents(reopened, origin.id)).toEqual([]);
    expect(reopened.$client.prepare("PRAGMA foreign_key_check").all()).toEqual(
      [],
    );
  });

  it("deduplicates simultaneous immediate transactions from separate SQLite worker connections", async () => {
    const { db, origin } = setup();
    const seeded = rootResult(db, origin.id, 5007);
    const path = databaseFile(db);
    const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    let readyCount = 0;
    const workers: Worker[] = [];
    try {
      const results = await Promise.all(
        [0, 1].map(
          () =>
            new Promise<ReturnType<typeof deliver>>((resolve, reject) => {
              const worker = new Worker(
                new URL(
                  "./fixtures/agent-team-origin-delivery-worker.cjs",
                  import.meta.url,
                ),
                {
                  execArgv: ["--conditions=source"],
                  workerData: {
                    databasePath: path,
                    resultId: seeded.result.id,
                    barrier,
                    connectionModule: fileURLToPath(
                      new URL("../src/connection.ts", import.meta.url),
                    ),
                    deliveryModule: fileURLToPath(
                      new URL(
                        "../src/data/agent-team-origin-deliveries.ts",
                        import.meta.url,
                      ),
                    ),
                  },
                },
              );
              workers.push(worker);
              worker.on("error", reject);
              worker.on(
                "message",
                (message: {
                  ready?: boolean;
                  delivery?: ReturnType<typeof deliver>;
                }) => {
                  if (message.ready) {
                    readyCount += 1;
                    if (readyCount === 2) {
                      Atomics.store(new Int32Array(barrier), 0, 1);
                      Atomics.notify(new Int32Array(barrier), 0);
                    }
                  }
                  if (message.delivery) resolve(message.delivery);
                },
              );
              worker.on("exit", (code) => {
                if (code !== 0)
                  reject(new Error("Delivery worker exited " + code));
              });
            }),
        ),
      );
      expect(results.filter((result) => result.created)).toHaveLength(1);
      expect(results[0]!.receipt).toEqual(results[1]!.receipt);
      const reopened = openFile(path);
      expect(originEvents(reopened, origin.id)).toHaveLength(1);
      expect(deliver(reopened, seeded.result.id).created).toBe(false);
    } finally {
      await Promise.all(workers.map((worker) => worker.terminate()));
    }
  });

  it("processes over 128 suppressed results without starving a later valid result and applies exclusions before limit", () => {
    const { db, origin } = setup();
    const blocked: string[] = [];
    for (let index = 0; index < 130; index += 1) {
      const seeded = rootResult(db, origin.id, 5100 + index);
      db.update(agentTeamTaskResults)
        .set({ createdAt: index })
        .where(eq(agentTeamTaskResults.id, seeded.result.id))
        .run();
      db.update(agentTeamTasks)
        .set({ generation: 1 })
        .where(eq(agentTeamTasks.id, seeded.root.task.id))
        .run();
      blocked.push(seeded.result.id);
    }
    const valid = rootResult(db, origin.id, 5300);
    expect(
      listAgentTeamResultsNeedingOriginDelivery(db, {
        limit: 1,
        excludeResultIds: blocked,
      }),
    ).toEqual([{ resultId: valid.result.id }]);
    const first = listAgentTeamResultsNeedingOriginDelivery(db, {
      limit: 128,
      excludeResultIds: [],
    });
    expect(first).toHaveLength(128);
    for (const candidate of first)
      expect(deliver(db, candidate.resultId).receipt.status).toBe("suppressed");
    const second = listAgentTeamResultsNeedingOriginDelivery(db, {
      limit: 128,
      excludeResultIds: [],
    });
    expect(second).toHaveLength(3);
    for (const candidate of second) deliver(db, candidate.resultId);
    expect(getAgentTeamOriginDelivery(db, valid.result.id)?.status).toBe(
      "delivered",
    );
    expect(originEvents(db, origin.id)).toHaveLength(1);
    expect(db.select().from(agentTeamOriginDeliveries).all()).toHaveLength(131);
    expect(
      listAgentTeamResultsNeedingOriginDelivery(db, {
        limit: 128,
        excludeResultIds: [],
      }),
    ).toEqual([]);
  });

  it("rejects invalid receipt state pairs and bounds recovery pages", () => {
    const { db, origin } = setup();
    const seeded = rootResult(db, origin.id, 5008);
    const base = {
      resultId: seeded.result.id,
      requestId: seeded.root.request.id,
      originThreadId: origin.id,
      createdAt: 1,
    };
    expect(() =>
      db
        .insert(agentTeamOriginDeliveries)
        .values({
          ...base,
          status: "delivered",
          eventSequence: null,
          reason: null,
        })
        .run(),
    ).toThrow("CHECK");
    expect(() =>
      db
        .insert(agentTeamOriginDeliveries)
        .values({
          ...base,
          status: "suppressed",
          eventSequence: null,
          reason: null,
        })
        .run(),
    ).toThrow("CHECK");
    expect(() =>
      db
        .insert(agentTeamOriginDeliveries)
        .values({
          ...base,
          status: "suppressed",
          eventSequence: 1,
          reason: "stopped",
        })
        .run(),
    ).toThrow("CHECK");
    expect(() =>
      listAgentTeamResultsNeedingOriginDelivery(db, {
        limit: 0,
        excludeResultIds: [],
      }),
    ).toThrow("page limit");
    expect(() =>
      listAgentTeamResultsNeedingOriginDelivery(db, {
        limit: 1001,
        excludeResultIds: [],
      }),
    ).toThrow("page limit");
  });

  it("does not resurrect purged origins, requests or results", () => {
    const { db, origin } = setup();
    const seeded = rootResult(db, origin.id, 5009);
    deliver(db, seeded.result.id);
    db.delete(threads).where(eq(threads.id, origin.id)).run();
    expect(getAgentTeamOriginDelivery(db, seeded.result.id)).toBeNull();
    expect(() => deliver(db, seeded.result.id)).toThrow("not found");
    expect(
      listAgentTeamResultsNeedingOriginDelivery(db, {
        limit: 128,
        excludeResultIds: [],
      }),
    ).toEqual([]);
    expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("upgrades populated 0179 results twice without manufacturing delivery or altering verifier evidence", () => {
    const { db, origin } = setup();
    const seeded = rootResult(db, origin.id, 5010);
    db.transaction((tx) =>
      verifyAgentTeamResultInTransaction(tx, {
        resultId: seeded.result.id,
        verdict: "accepted",
        evidence: { summary: "Before upgrade", references: ["source:5010"] },
        verifier: { kind: "owner" },
      }),
    );
    const raw = rootResult(db, origin.id, 5011);
    const before = {
      requests: db.select().from(agentTeamRequests).all(),
      tasks: db.select().from(agentTeamTasks).all(),
      executions: db.select().from(agentTeamTaskExecutions).all(),
      inputs: db.select().from(agentTeamManagedInputs).all(),
      results: db.select().from(agentTeamTaskResults).all(),
      events: db.select().from(events).all(),
    };
    dropAgentTeamChatSchema(db);
    db.$client.exec(
      readFileSync(
        new URL(
          "./fixtures/0179_agent_team_origin_deliveries.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const migration = readMigrationFiles({
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
    }).find((entry) =>
      entry.sql.some((statement) =>
        statement.includes("CREATE TABLE `agent_team_origin_deliveries`"),
      ),
    );
    if (!migration) throw new Error("Origin delivery migration not found");
    db.$client
      .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
      .run(migration.folderMillis);
    migrate(db);
    migrate(db);
    expect(db.select().from(agentTeamOriginDeliveries).all()).toEqual([]);
    expect(db.select().from(agentTeamRequests).all()).toEqual(
      before.requests.map((request) => ({
        ...request,
        roleAccountBindings: null,
        permissionCeiling: null,
      })),
    );
    expect(db.select().from(agentTeamTasks).all()).toEqual(before.tasks);
    expect(db.select().from(agentTeamTaskExecutions).all()).toEqual(
      before.executions,
    );
    expect(db.select().from(agentTeamManagedInputs).all()).toEqual(
      before.inputs,
    );
    expect(db.select().from(agentTeamTaskResults).all()).toEqual(
      before.results,
    );
    expect(db.select().from(events).all()).toEqual(before.events);
    expect(
      listAgentTeamResultsNeedingOriginDelivery(db, {
        limit: 128,
        excludeResultIds: [],
      }),
    ).toHaveLength(2);
    expect(deliver(db, seeded.result.id).receipt.status).toBe("delivered");
    expect(deliver(db, raw.result.id).receipt.status).toBe("delivered");
    expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
