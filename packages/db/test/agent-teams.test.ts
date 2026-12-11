import { dropProviderAccountBindingSchema } from "./helpers/rewind.js";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  encodeClientTurnRequestIdNumber,
  agentTeamDefinitionSchema,
  type PromptInput,
} from "@bb/domain";
import {
  createConnection,
  migrate,
  createThread,
  createEnvironment,
  upsertHost,
  environments,
  hosts,
  createQueuedThreadMessageInTransaction,
  getQueuedThreadMessage,
  recordQueuedTaskRunsAdmittedInTransaction,
  queuedTaskRuns,
  noopNotifier,
  agentTeamRequests,
  agentTeamTasks,
  agentTeamTaskExecutions,
  agentTeamManagedInputs,
  agentTeamTaskResults,
  agentTeamTaskCancellations,
  events,
  bindQueuedTaskRunsToTurnInTransaction,
  settleQueuedTaskRunsForTurnInTransaction,
  queuedThreadMessages,
  projects,
  threads,
  threadRunStates,
  readThreadRunState,
  type DbConnection,
} from "../src/index.js";
import {
  acceptAgentTeamRequestInTransaction,
  AgentTeamStateError,
  enqueueAgentTeamTaskInTransaction,
  assertAgentTeamTaskQueueInTransaction,
  assertAgentTeamDispatchInTransaction,
  agentTeamCapacityWaitInTransaction,
  cancelAgentTeamTaskTree,
  getAgentTeamRequest,
  getAgentTeamExecutionByTask,
  getAgentTeamRuntimeContext,
  requireAgentTeamTaskExecutionContext,
  getAgentTeamTaskCancellation,
  listAgentTeamCancellationsForInput,
  getAgentTeamTask,
  getAgentTeamExecutionStop,
  getAgentTeamExecutionStopByThread,
  listPendingAgentTeamExecutionStops,
  settleAgentTeamExecutionStopInTransaction,
  reserveAgentTeamChildTaskInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  getAgentTeamManagedInputByQueue,
  getAgentTeamResultByInput,
  recordManagedYieldInTransaction,
  recordAgentTeamResultInTransaction,
  normalizeAgentTeamResultOutput,
  enqueueAgentTeamContinuationInTransaction,
  verifyAgentTeamResultInTransaction,
  listAgentTeamTerminalInputsForThread,
  listAgentTeamInputsNeedingReconciliation,
  getAgentTeamTurnFinalMessage,
  listAgentTeamResultsForInput,
} from "../src/data/agent-teams.js";
import { createMigratedConnection } from "../src/testing.js";

const opened: DbConnection[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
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

describe("core-owned team persistence", () => {
  it("requires the complete exact group on managed threads and preserves ordinary dispatch", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    const check = (threadId: string, queuedMessageIds: string[]) =>
      db.transaction((tx) =>
        assertAgentTeamDispatchInTransaction(tx, {
          threadId,
          queuedMessageIds,
        }),
      );
    expect(check(origin.id, [])).toBeNull();
    expect(check(bound.thread.id, [bound.queue.id])?.task.id).toBe(
      root.task.id,
    );
    expect(() => check(bound.thread.id, [])).toThrow("exact queued input");
    expect(() => check(bound.thread.id, [bound.queue.id, "extra"])).toThrow(
      "exact queued input",
    );
    expect(() => check(bound.thread.id, ["extra"])).toThrow(
      "exact queued input",
    );
    expect(() => check(origin.id, [bound.queue.id])).toThrow(
      "another conversation",
    );
  });

  it("rejects runtime option or input substitutions even when the persisted queue is intact", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    const effectiveExecution = {
      providerId: "codex",
      model: "selected-model",
      reasoningLevel: "high",
      permissionMode: "full" as const,
      serviceTier: "default",
      providerSwitchPolicy: "manual",
      content: [
        { type: "text" as const, text: "Implement the change", mentions: [] },
      ],
    };
    const check = (execution: typeof effectiveExecution) =>
      db.transaction((tx) =>
        assertAgentTeamDispatchInTransaction(tx, {
          threadId: bound.thread.id,
          queuedMessageIds: [bound.queue.id],
          effectiveExecution: execution,
        }),
      );
    expect(check(effectiveExecution)?.task.id).toBe(root.task.id);
    expect(() => check({ ...effectiveExecution, model: "fallback" })).toThrow(
      "Effective team execution",
    );
    expect(() => check({ ...effectiveExecution, content: [] })).toThrow(
      "Effective team execution",
    );
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    expect(() => check(effectiveExecution)).toThrow("no longer available");
  });

  it("shares one slot across requests and only frees it after the runtime stops", () => {
    const { db, origin } = setup();
    const first = accept(db, origin.id, "first");
    const second = accept(db, origin.id, "second");
    const one = queueTask(db, first.task.id, origin.id);
    const two = queueTask(db, second.task.id, origin.id);
    const wait = () =>
      db.transaction(
        (tx) =>
          agentTeamCapacityWaitInTransaction(tx, {
            threadId: two.thread.id,
            queuedMessageIds: [two.queue.id],
          }),
        { behavior: "immediate" },
      );
    expect(wait()).toBeNull();
    for (const status of ["starting", "active", "stopping"] as const) {
      db.update(threads)
        .set({ status })
        .where(eq(threads.id, one.thread.id))
        .run();
      expect(wait()).toBe("team");
    }
    cancelAgentTeamTaskTree(db, {
      taskId: first.task.id,
      expectedGeneration: 0,
    });
    expect(wait()).toBe("team");
    db.update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, one.thread.id))
      .run();
    expect(wait()).toBeNull();
  });

  it("counts simultaneous starting admissions atomically and rolls a refused flip back", () => {
    const { db, origin } = setup();
    const one = queueTask(
      db,
      accept(db, origin.id, "first").task.id,
      origin.id,
    );
    const two = queueTask(
      db,
      accept(db, origin.id, "second").task.id,
      origin.id,
    );
    const admit = (bound: typeof one) =>
      db.transaction(
        (tx) => {
          const wait = agentTeamCapacityWaitInTransaction(tx, {
            threadId: bound.thread.id,
            queuedMessageIds: [bound.queue.id],
          });
          if (wait !== null) throw new Error("capacity wait");
          tx.update(threads)
            .set({ status: "starting" })
            .where(eq(threads.id, bound.thread.id))
            .run();
        },
        { behavior: "immediate" },
      );
    admit(one);
    expect(() => admit(two)).toThrow("capacity wait");
    expect(
      db.select().from(threads).where(eq(threads.id, two.thread.id)).get()
        ?.status,
    ).toBe("pending");
    expect(getQueuedThreadMessage(db, two.queue.id)).not.toBeNull();
  });

  it("limits each parent's active children while an idle parent releases its team slot", () => {
    const { db, origin } = setup();
    const config = definition(2);
    saveAgentTeamDefinition(db, {
      definition: agentTeamDefinitionSchema.parse({
        ...config,
        limits: { ...config.limits, maxConcurrentExecutions: 4 },
      }),
      expectedRevision: 1,
    });
    const root = accept(db, origin.id);
    const lead = queueTask(db, root.task.id, origin.id);
    const one = queueTask(
      db,
      child(db, root.task.id, "first").id,
      lead.thread.id,
    );
    const two = queueTask(
      db,
      child(db, root.task.id, "second").id,
      lead.thread.id,
    );
    db.update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, lead.thread.id))
      .run();
    db.update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, one.thread.id))
      .run();
    const wait = () =>
      db.transaction((tx) =>
        agentTeamCapacityWaitInTransaction(tx, {
          threadId: two.thread.id,
          queuedMessageIds: [two.queue.id],
        }),
      );
    expect(wait()).toBe("parent");
    db.update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, one.thread.id))
      .run();
    expect(wait()).toBeNull();
  });

  it("does not widen the capacity promised to an older active snapshot after config changes", () => {
    const { db, origin } = setup();
    const old = queueTask(db, accept(db, origin.id, "old").task.id, origin.id);
    db.update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, old.thread.id))
      .run();
    const config = definition(2);
    saveAgentTeamDefinition(db, {
      definition: agentTeamDefinitionSchema.parse({
        ...config,
        limits: { ...config.limits, maxConcurrentExecutions: 4 },
      }),
      expectedRevision: 1,
    });
    const next = queueTask(db, accept(db, origin.id, "new").task.id, origin.id);
    expect(
      db.transaction((tx) =>
        agentTeamCapacityWaitInTransaction(tx, {
          threadId: next.thread.id,
          queuedMessageIds: [next.queue.id],
        }),
      ),
    ).toBe("team");
  });

  it("rolls request, snapshot and root back together when message acceptance fails", () => {
    const { db, origin } = setup();
    expect(() =>
      db.transaction((tx) => {
        acceptAgentTeamRequestInTransaction(tx, {
          projectId: PERSONAL_PROJECT_ID,
          originThreadId: origin.id,
          originRequestId: "atomic",
          idempotencyKey: "atomic",
          input: [{ type: "text", text: "Work", mentions: [] }],
          permissionCeiling: "full",
        });
        throw new Error("message append failed");
      }),
    ).toThrow("message append failed");
    expect(db.select().from(agentTeamRequests).all()).toEqual([]);
    expect(db.select().from(agentTeamTasks).all()).toEqual([]);
  });

  it("replays one accepted root after edits and restart without replacing its snapshot", () => {
    const { db, origin } = setup();
    const first = accept(db, origin.id);
    saveAgentTeamDefinition(db, {
      definition: definition(2),
      expectedRevision: 1,
    });
    const reopened = createConnection(db.$client.serialize());
    opened.push(reopened);
    const replay = accept(reopened, origin.id);
    expect(replay.created).toBe(false);
    expect(replay.request.id).toBe(first.request.id);
    expect(replay.task.id).toBe(first.task.id);
    expect(replay.request.snapshot.instructions.rules).toBe(
      "Original team rules",
    );
    expect(replay.request.snapshot.revision).toBe(1);
    expect(
      Object.isFrozen(replay.request.snapshot.roles[0]!.instructions),
    ).toBe(true);
    expect(reopened.select().from(agentTeamTasks).all()).toHaveLength(1);
  });

  it("rejects reused input identity and does not create another request", () => {
    const { db, origin } = setup();
    accept(db, origin.id);
    expect(() => accept(db, origin.id, "request", "Different task")).toThrow(
      "already been used",
    );
    expect(db.select().from(agentTeamRequests).all()).toHaveLength(1);
  });

  it("rejects stale configuration and binding revisions", () => {
    const { db } = setup();
    expect(() =>
      saveAgentTeamDefinition(db, {
        definition: definition(2),
        expectedRevision: 0,
      }),
    ).toThrow("revision changed");
    expect(() =>
      setProjectAgentTeam(db, {
        projectId: PERSONAL_PROJECT_ID,
        teamId: "team",
        expectedRevision: null,
      }),
    ).toThrow("binding changed");
  });

  it("does not bind another project's team or accept from a foreign origin", () => {
    const { db, origin } = setup();
    db.insert(projects)
      .values({
        id: "other-project",
        name: "Other",
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
    expect(() =>
      setProjectAgentTeam(db, {
        projectId: "other-project",
        teamId: "team",
        expectedRevision: null,
      }),
    ).toThrow("not available");
    expect(() =>
      db.transaction((tx) =>
        acceptAgentTeamRequestInTransaction(tx, {
          projectId: "other-project",
          originThreadId: origin.id,
          originRequestId: "foreign",
          idempotencyKey: "foreign",
          input: [{ type: "text", text: "Work", mentions: [] }],
          permissionCeiling: "full",
        }),
      ),
    ).toThrow("Origin conversation not found");
  });

  it("keeps origin inputs and role snapshots independent from caller changes", () => {
    const { db, origin } = setup();
    const input: PromptInput[] = [
      { type: "text", text: "Original", mentions: [] },
    ];
    const first = db.transaction((tx) =>
      acceptAgentTeamRequestInTransaction(tx, {
        projectId: PERSONAL_PROJECT_ID,
        originThreadId: origin.id,
        originRequestId: "input",
        idempotencyKey: "input",
        input,
        permissionCeiling: "full",
      }),
    );
    input[0] = { type: "text", text: "Changed", mentions: [] };
    expect(getAgentTeamRequest(db, first.request.id)?.input).toEqual([
      { type: "text", text: "Original", mentions: [] },
    ]);
  });

  it("reserves root → specialist → subagent using the accepted rules and idempotent child identity", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const worker = child(db, root.task.id, "implementation");
    const reviewer = child(db, worker.id, "tests", "reviewer");
    expect(worker.depth).toBe(1);
    expect(reviewer.depth).toBe(2);
    expect(reviewer.requestId).toBe(root.request.id);
    expect(child(db, root.task.id, "implementation").id).toBe(worker.id);
    expect(db.select().from(agentTeamTasks).all()).toHaveLength(3);
    expect(() =>
      db.transaction((tx) =>
        reserveAgentTeamChildTaskInTransaction(tx, {
          parentTaskId: root.task.id,
          parentGeneration: 0,
          requestGeneration: 0,
          delegationKey: "implementation",
          roleId: "worker",
          prompt: "Changed payload",
        }),
      ),
    ).toThrow("identity has already been used");
  });

  it("prevents unknown roles, forbidden delegation and permission widening", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    expect(() => child(db, root.task.id, "unknown", "missing")).toThrow(
      "Unknown team role",
    );
    expect(() => child(db, root.task.id, "skip", "reviewer")).toThrow(
      "does not allow",
    );
    expect(() =>
      db.transaction((tx) =>
        acceptAgentTeamRequestInTransaction(tx, {
          projectId: PERSONAL_PROJECT_ID,
          originThreadId: origin.id,
          originRequestId: "lower",
          idempotencyKey: "lower",
          input: [{ type: "text", text: "Work", mentions: [] }],
          permissionCeiling: "accept-edits",
        }),
      ),
    ).toThrow("permission ceiling");
    expect(db.select().from(agentTeamTasks).all()).toHaveLength(1);
  });

  it("consumes task capacity once and never uses edited limits for an accepted request", () => {
    const { db, origin } = setup();
    const limited = agentTeamDefinitionSchema.parse({
      ...definition(2),
      limits: { maxConcurrentExecutions: 1, maxTasks: 2, maxDepth: 3 },
      roles: definition().roles.map((role) => ({
        ...role,
        delegation: role.delegation.enabled
          ? { ...role.delegation, maxChildren: 1 }
          : role.delegation,
      })),
    });
    saveAgentTeamDefinition(db, { definition: limited, expectedRevision: 1 });
    const root = accept(db, origin.id);
    const worker = child(db, root.task.id, "one");
    saveAgentTeamDefinition(db, {
      definition: definition(3),
      expectedRevision: 2,
    });
    expect(child(db, root.task.id, "one").id).toBe(worker.id);
    expect(() => child(db, root.task.id, "two")).toThrow("capacity");
    expect(() => child(db, worker.id, "grandchild", "reviewer")).toThrow(
      "capacity",
    );
  });

  it("binds the existing durable queue receipt exactly once before dispatch", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const boundRoot = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "one");
    const boundWorker = queueTask(db, worker.id, boundRoot.thread.id);
    const replay = db.transaction((tx) =>
      enqueueAgentTeamTaskInTransaction(tx, {
        taskId: worker.id,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId: boundWorker.thread.id,
      }),
    );
    expect(replay.id).toBe(boundWorker.execution.id);
    expect(getAgentTeamTask(db, worker.id)?.status).toBe("queued");
    expect(db.select().from(agentTeamTaskExecutions).all()).toHaveLength(2);
  });

  it("rolls a mismatched queued execution back instead of orphaning a queue assignment", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const wrong = createThread(db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      providerId: "pi",
      parentThreadId: origin.id,
      status: "pending",
    });
    expect(() =>
      db.transaction((tx) =>
        enqueueAgentTeamTaskInTransaction(tx, {
          taskId: root.task.id,
          taskGeneration: 0,
          requestGeneration: 0,
          threadId: wrong.id,
        }),
      ),
    ).toThrow("unstarted child");
    expect(db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
    expect(getAgentTeamTask(db, root.task.id)?.status).toBe("accepted");
  });

  it("rejects a child attached to a sibling's conversation", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "one");
    expect(() => queueTask(db, worker.id, origin.id)).toThrow(
      "unstarted child",
    );
  });

  it("cancels a specialist subtree and returns its execution IDs while preserving siblings", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const boundRoot = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "one");
    const sibling = child(db, root.task.id, "two");
    const boundWorker = queueTask(db, worker.id, boundRoot.thread.id);
    const grandchild = child(db, worker.id, "nested", "reviewer");
    const boundGrandchild = queueTask(db, grandchild.id, boundWorker.thread.id);
    const cancelled = cancelAgentTeamTaskTree(db, {
      taskId: worker.id,
      expectedGeneration: 0,
    });
    expect(new Set(cancelled.taskIds)).toEqual(
      new Set([worker.id, grandchild.id]),
    );
    expect(new Set(cancelled.threadIds)).toEqual(
      new Set([boundWorker.thread.id, boundGrandchild.thread.id]),
    );
    expect(getAgentTeamTask(db, sibling.id)?.status).toBe("accepted");
    expect(getAgentTeamTask(db, root.task.id)?.status).toBe("queued");
    expect(getAgentTeamRequest(db, root.request.id)?.status).toBe("accepted");
    expect(() => child(db, grandchild.id, "late", "reviewer")).toThrow(
      "no longer available",
    );
    expect(
      cancelAgentTeamTaskTree(db, { taskId: worker.id, expectedGeneration: 0 })
        .threadIds,
    ).toEqual(cancelled.threadIds);
  });

  it("fences an entire request once across repeated Stop and restart", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    child(db, root.task.id, "one");
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    expect(getAgentTeamRequest(db, root.request.id)?.generation).toBe(1);
    const reopened = createConnection(db.$client.serialize());
    opened.push(reopened);
    expect(() => child(reopened, root.task.id, "late")).toThrow(
      "no longer available",
    );
    expect(
      reopened
        .select()
        .from(agentTeamTasks)
        .all()
        .every((task) => task.status === "cancelled"),
    ).toBe(true);
  });

  it("does not accept an origin after it was archived", () => {
    const { db, origin } = setup();
    db.update(threads)
      .set({ archivedAt: Date.now() })
      .where(eq(threads.id, origin.id))
      .run();
    expect(() => accept(db, origin.id)).toThrow(
      "Origin conversation not found",
    );
    expect(db.select().from(agentTeamRequests).all()).toHaveLength(0);
  });

  it("keeps completed results and does not convert cancellation into success", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const worker = child(db, root.task.id, "done");
    db.update(agentTeamTasks)
      .set({ status: "completed", result: "Verified" })
      .where(eq(agentTeamTasks.id, worker.id))
      .run();
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    expect(getAgentTeamTask(db, worker.id)?.result).toBe("Verified");
    expect(getAgentTeamTask(db, worker.id)?.status).toBe("completed");
    expect(getAgentTeamTask(db, root.task.id)?.status).toBe("cancelled");
  });
  it("writes the exact accepted input and refuses another task's queued conversation", () => {
    const { db, origin } = setup();
    const first = accept(db, origin.id, "first", "First input");
    const second = accept(db, origin.id, "second", "Second input");
    const bound = queueTask(db, first.task.id, origin.id);
    expect(JSON.parse(bound.queue.content)).toEqual([
      { type: "text", text: "First input", mentions: [] },
    ]);
    expect(() =>
      db.transaction((tx) =>
        enqueueAgentTeamTaskInTransaction(tx, {
          taskId: second.task.id,
          taskGeneration: 0,
          requestGeneration: 0,
          threadId: bound.thread.id,
        }),
      ),
    ).toThrow("unstarted child");
    expect(getAgentTeamTask(db, second.task.id)?.status).toBe("accepted");
  });

  it("rejects edited queue input both on replay and on pre-admission validation", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    db.update(queuedThreadMessages)
      .set({
        content: JSON.stringify([
          { type: "text", text: "Different input", mentions: [] },
        ]),
      })
      .where(eq(queuedThreadMessages.id, bound.queue.id))
      .run();
    expect(() =>
      db.transaction((tx) =>
        enqueueAgentTeamTaskInTransaction(tx, {
          taskId: root.task.id,
          taskGeneration: 0,
          requestGeneration: 0,
          threadId: bound.thread.id,
        }),
      ),
    ).toThrow("was modified");
    expect(() =>
      db.transaction((tx) =>
        assertAgentTeamTaskQueueInTransaction(tx, bound.queue.id),
      ),
    ).toThrow("was modified");
  });

  it("preserves an immutable execution tombstone when its child conversation is purged", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    db.delete(threads).where(eq(threads.id, bound.thread.id)).run();
    expect(db.select().from(agentTeamTaskExecutions).all()).toHaveLength(1);
    expect(() => queueTask(db, root.task.id, origin.id)).toThrow(
      "already has an execution",
    );
    expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("rejects changing the binding of a soft-deleted project", () => {
    const { db } = setup();
    db.update(projects)
      .set({ deletedAt: Date.now() })
      .where(eq(projects.id, PERSONAL_PROJECT_ID))
      .run();
    expect(() =>
      setProjectAgentTeam(db, {
        projectId: PERSONAL_PROJECT_ID,
        teamId: "team",
        expectedRevision: 1,
      }),
    ).toThrow("Project not found");
  });

  it("does not adopt an unrelated pre-existing queued message", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const thread = createThread(db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      providerId: "codex",
      parentThreadId: origin.id,
      status: "pending",
    });
    db.transaction((tx) =>
      createQueuedThreadMessageInTransaction(tx, {
        threadId: thread.id,
        providerId: "codex",
        providerSessionId: null,
        providerSwitchPolicy: "manual",
        dependsOnQueuedMessageIds: [],
        content: [{ type: "text", text: "Another request", mentions: [] }],
        model: "selected-model",
        reasoningLevel: "high",
        permissionMode: "full",
        serviceTier: "default",
        waitingOn: null,
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: null,
      }),
    );
    expect(() =>
      db.transaction((tx) =>
        enqueueAgentTeamTaskInTransaction(tx, {
          taskId: root.task.id,
          taskGeneration: 0,
          requestGeneration: 0,
          threadId: thread.id,
        }),
      ),
    ).toThrow("unstarted child");
    expect(db.select().from(agentTeamTaskExecutions).all()).toHaveLength(0);
  });

  it("upgrades an existing conversation and queue without inventing a default team", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    dropProviderAccountBindingSchema(db);
    db.$client.exec(
      "DROP TABLE agent_team_origin_deliveries; DROP TABLE agent_team_task_cancellations; DROP TABLE agent_team_task_results; DROP TABLE agent_team_managed_inputs; DROP TABLE agent_team_task_executions; DROP TABLE agent_team_tasks; DROP TABLE agent_team_requests; DROP TABLE project_agent_team_bindings; DROP TABLE agent_teams",
    );
    db.$client
      .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
      .run(1796544709541);
    migrate(db);
    migrate(db);
    expect(getQueuedThreadMessage(db, bound.queue.id)?.content).toBe(
      bound.queue.content,
    );
    expect(db.select().from(agentTeamRequests).all()).toEqual([]);
    expect(db.select().from(agentTeamTasks).all()).toEqual([]);
    expect(() => accept(db, origin.id, "after-upgrade")).toThrow(
      "No team is attached",
    );
    expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("allows normal project purge without leaving cross-project request rows", () => {
    const { db } = setup();
    const id = "purge-project";
    db.insert(projects)
      .values({ id, name: "Purge", createdAt: 1, updatedAt: 1 })
      .run();
    const origin = createThread(db, noopNotifier, {
      projectId: id,
      providerId: "codex",
      status: "idle",
    });
    saveAgentTeamDefinition(db, {
      definition: agentTeamDefinitionSchema.parse({
        ...definition(),
        id: "purge-team",
        projectId: id,
      }),
      expectedRevision: null,
    });
    setProjectAgentTeam(db, {
      projectId: id,
      teamId: "purge-team",
      expectedRevision: null,
    });
    db.transaction((tx) =>
      acceptAgentTeamRequestInTransaction(tx, {
        projectId: id,
        originThreadId: origin.id,
        originRequestId: "purge",
        idempotencyKey: "purge",
        input: [{ type: "text", text: "Purge test", mentions: [] }],
        permissionCeiling: "full",
      }),
    );
    db.delete(projects).where(eq(projects.id, id)).run();
    expect(
      db
        .select()
        .from(agentTeamRequests)
        .where(eq(agentTeamRequests.projectId, id))
        .all(),
    ).toEqual([]);
    expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("replays an admitted execution from its durable receipt after queue consumption", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    db.transaction((tx) => {
      recordQueuedTaskRunsAdmittedInTransaction(tx, {
        queuedMessages: [bound.queue],
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        source: { providerId: "codex", providerSessionId: null },
        threadId: bound.thread.id,
      });
      tx.delete(queuedThreadMessages)
        .where(eq(queuedThreadMessages.id, bound.queue.id))
        .run();
      tx.update(threads)
        .set({ status: "starting" })
        .where(eq(threads.id, bound.thread.id))
        .run();
    });
    const replay = db.transaction((tx) =>
      enqueueAgentTeamTaskInTransaction(tx, {
        taskId: root.task.id,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId: bound.thread.id,
      }),
    );
    expect(replay.id).toBe(bound.execution.id);
    expect(db.select().from(queuedThreadMessages).all()).toHaveLength(0);
    expect(db.select().from(agentTeamTaskExecutions).all()).toHaveLength(1);
    expect(db.select().from(queuedTaskRuns).get()?.state).toBe("running");
  });

  it("does not recreate a consumed queue when its durable receipt is still unaccepted", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    db.delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, bound.queue.id))
      .run();
    expect(() =>
      db.transaction((tx) =>
        enqueueAgentTeamTaskInTransaction(tx, {
          taskId: root.task.id,
          taskGeneration: 0,
          requestGeneration: 0,
          threadId: bound.thread.id,
        }),
      ),
    ).toThrow("needs reconciliation");
    expect(db.select().from(queuedThreadMessages).all()).toHaveLength(0);
    expect(db.select().from(agentTeamTaskExecutions).all()).toHaveLength(1);
  });
});

describe("atomic team stop intents", () => {
  it("rejects unrelated generations on a cancelled task but accepts its original and current generations", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const initial = cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    expect(() =>
      cancelAgentTeamTaskTree(db, {
        taskId: root.task.id,
        expectedGeneration: 999,
      }),
    ).toThrow("generation changed");
    expect(() =>
      cancelAgentTeamTaskTree(db, {
        taskId: root.task.id,
        expectedGeneration: -1,
      }),
    ).toThrow("generation changed");
    expect(
      cancelAgentTeamTaskTree(db, {
        taskId: root.task.id,
        expectedGeneration: 0,
      }),
    ).toEqual(initial);
    expect(
      cancelAgentTeamTaskTree(db, {
        taskId: root.task.id,
        expectedGeneration: 1,
      }),
    ).toEqual(initial);
    expect(getAgentTeamTask(db, root.task.id)?.generation).toBe(1);
    expect(getAgentTeamRequest(db, root.request.id)?.generation).toBe(1);
  });

  it("includes a terminal execution in stop targets while preserving its result and business status", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "completed");
    const bound = queueTask(db, worker.id, parent.thread.id);
    db.update(agentTeamTasks)
      .set({ status: "completed", result: "Verified result" })
      .where(eq(agentTeamTasks.id, worker.id))
      .run();
    db.update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, bound.thread.id))
      .run();
    const stopped = cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    expect(stopped.threadIds).toContain(bound.thread.id);
    expect(stopped.executions).toContainEqual(
      expect.objectContaining({
        id: bound.execution.id,
        taskId: worker.id,
        threadId: bound.thread.id,
        queuedMessageId: bound.queue.id,
      }),
    );
    expect(getAgentTeamTask(db, worker.id)).toMatchObject({
      status: "completed",
      result: "Verified result",
      generation: 0,
    });
    expect(
      db.select().from(threads).where(eq(threads.id, bound.thread.id)).get()
        ?.status,
    ).toBe("active");
  });

  it("cancels only owned queued input and preserves both sibling input and admitted receipt", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const queuedWorker = child(db, root.task.id, "queued");
    const liveWorker = child(db, root.task.id, "live");
    const sibling = child(db, root.task.id, "sibling");
    const queued = queueTask(db, queuedWorker.id, parent.thread.id);
    const live = queueTask(db, liveWorker.id, parent.thread.id);
    const untouched = queueTask(db, sibling.id, parent.thread.id);
    db.transaction((tx) => {
      recordQueuedTaskRunsAdmittedInTransaction(tx, {
        queuedMessages: [live.queue],
        requestId: encodeClientTurnRequestIdNumber({ value: 901 }),
        source: { providerId: "codex", providerSessionId: null },
        threadId: live.thread.id,
      });
      tx.delete(queuedThreadMessages)
        .where(eq(queuedThreadMessages.id, live.queue.id))
        .run();
    });
    cancelAgentTeamTaskTree(db, {
      taskId: queuedWorker.id,
      expectedGeneration: 0,
    });
    expect(getQueuedThreadMessage(db, queued.queue.id)).toBeNull();
    expect(
      db
        .select()
        .from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, queued.queue.id))
        .get()?.state,
    ).toBe("cancelled");
    expect(getQueuedThreadMessage(db, untouched.queue.id)).not.toBeNull();
    expect(
      db
        .select()
        .from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, untouched.queue.id))
        .get()?.state,
    ).toBe("queued");
    cancelAgentTeamTaskTree(db, {
      taskId: liveWorker.id,
      expectedGeneration: 0,
    });
    expect(
      db
        .select()
        .from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, live.queue.id))
        .get()?.state,
    ).toBe("running");
  });

  it("rolls cancellation, queue removal and callback stop state back together", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    expect(() =>
      cancelAgentTeamTaskTree(db, {
        taskId: root.task.id,
        expectedGeneration: 0,
        beforeCommit: ({ tx, executions }) => {
          expect(executions).toEqual([
            expect.objectContaining({
              id: bound.execution.id,
              taskId: root.task.id,
              threadId: bound.thread.id,
              queuedMessageId: bound.queue.id,
            }),
          ]);
          expect(getAgentTeamTask(tx, root.task.id)?.status).toBe("cancelled");
          expect(getQueuedThreadMessage(tx, bound.queue.id)).toBeNull();
          tx.insert(threadRunStates)
            .values({
              threadId: bound.thread.id,
              stopReason: "manual-stop",
              stopRequestedAt: 123,
              stopSentAt: null,
              stopAckedAt: null,
              updatedAt: 123,
            })
            .run();
          throw new Error("Stop intent preparation failed");
        },
      }),
    ).toThrow("Stop intent preparation failed");
    expect(getAgentTeamTask(db, root.task.id)).toMatchObject({
      status: "queued",
      generation: 0,
    });
    expect(getAgentTeamRequest(db, root.request.id)).toMatchObject({
      status: "accepted",
      generation: 0,
    });
    expect(getQueuedThreadMessage(db, bound.queue.id)).not.toBeNull();
    expect(
      db
        .select()
        .from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, bound.queue.id))
        .get()?.state,
    ).toBe("queued");
    expect(readThreadRunState(db, bound.thread.id).stop).toBeNull();
  });

  it("commits cancellation with the callback's existing durable runtime Stop state before returning", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    const result = cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
      beforeCommit: ({ tx, executions }) => {
        expect(Object.isFrozen(executions)).toBe(true);
        expect(Object.isFrozen(executions[0])).toBe(true);
        for (const execution of executions)
          tx.insert(threadRunStates)
            .values({
              threadId: execution.threadId,
              stopReason: "manual-stop",
              stopRequestedAt: 456,
              stopSentAt: null,
              stopAckedAt: null,
              updatedAt: 456,
            })
            .run();
      },
    });
    expect(result.executions).toEqual([
      expect.objectContaining({
        id: bound.execution.id,
        taskId: root.task.id,
        threadId: bound.thread.id,
        queuedMessageId: bound.queue.id,
      }),
    ]);
    const reopened = createConnection(db.$client.serialize());
    opened.push(reopened);
    expect(getAgentTeamTask(reopened, root.task.id)?.status).toBe("cancelled");
    expect(getQueuedThreadMessage(reopened, bound.queue.id)).toBeNull();
    expect(readThreadRunState(reopened, bound.thread.id).stop).toEqual({
      owner: null,
      reason: "manual-stop",
      requestedAt: 456,
      sentAt: null,
      ackedAt: null,
    });
  });
});

describe("team execution runtime Stop receipts", () => {
  it("captures the first accepted provider and current session once, including terminal tasks", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    expect(getAgentTeamExecutionStop(db, bound.execution.id)).toBeNull();
    db.update(threads)
      .set({ providerSessionId: "source-one" })
      .where(eq(threads.id, bound.thread.id))
      .run();
    db.update(agentTeamTasks)
      .set({ status: "completed", result: "Verified" })
      .where(eq(agentTeamTasks.id, root.task.id))
      .run();
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    const first = getAgentTeamExecutionStopByThread(db, bound.thread.id)!;
    expect(first).toMatchObject({
      stopProviderId: "codex",
      stopProviderSessionId: "source-one",
      stopSettledAt: null,
      stopOutcome: null,
    });
    expect(first.stopRequestedAt).toBeGreaterThan(0);
    db.update(threads)
      .set({ providerSessionId: "source-two" })
      .where(eq(threads.id, bound.thread.id))
      .run();
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    expect(getAgentTeamExecutionStop(db, bound.execution.id)).toEqual(first);
    expect(getAgentTeamTask(db, root.task.id)).toMatchObject({
      status: "completed",
      result: "Verified",
    });
    expect(
      listPendingAgentTeamExecutionStops(db, { limit: 10 }).map(
        (row) => row.id,
      ),
    ).toContain(bound.execution.id);
  });

  it("settles only the exact execution, captured source and intent, and preserves acknowledgement on replay", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    const receipt = getAgentTeamExecutionStop(db, bound.execution.id)!;
    const valid = {
      executionId: bound.execution.id,
      stopRequestedAt: receipt.stopRequestedAt,
      providerId: "codex",
      providerSessionId: null,
      outcome: "runtime-ack" as const,
      settledAt: receipt.stopRequestedAt + 1,
    };
    for (const changed of [
      { executionId: "missing" },
      { stopRequestedAt: receipt.stopRequestedAt - 1 },
      { providerId: "other" },
      { providerSessionId: "other" },
    ])
      expect(
        db.transaction((tx) =>
          settleAgentTeamExecutionStopInTransaction(tx, {
            ...valid,
            ...changed,
          }),
        ),
      ).toBe(false);
    expect(
      db.transaction((tx) =>
        settleAgentTeamExecutionStopInTransaction(tx, valid),
      ),
    ).toBe(true);
    const settled = getAgentTeamExecutionStopByThread(db, bound.thread.id)!;
    expect(settled).toMatchObject({
      stopOutcome: "runtime-ack",
      stopSettledAt: valid.settledAt,
    });
    expect(
      db.transaction((tx) =>
        settleAgentTeamExecutionStopInTransaction(tx, {
          ...valid,
          outcome: "runtime-gone",
        }),
      ),
    ).toBe(false);
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    expect(getAgentTeamExecutionStop(db, bound.execution.id)).toEqual(settled);
    expect(listPendingAgentTeamExecutionStops(db, { limit: 10 })).toEqual([]);
  });

  it("enforces paired intent, captured source and settlement columns at the database boundary", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    expect(() =>
      db
        .update(agentTeamTaskExecutions)
        .set({ stopSettledAt: Date.now(), stopOutcome: "runtime-ack" })
        .where(eq(agentTeamTaskExecutions.id, bound.execution.id))
        .run(),
    ).toThrow();
    expect(() =>
      db
        .update(agentTeamTaskExecutions)
        .set({ stopRequestedAt: Date.now() })
        .where(eq(agentTeamTaskExecutions.id, bound.execution.id))
        .run(),
    ).toThrow();
    expect(() =>
      db
        .update(agentTeamTaskExecutions)
        .set({ stopProviderSessionId: "orphan" })
        .where(eq(agentTeamTaskExecutions.id, bound.execution.id))
        .run(),
    ).toThrow();
  });
});

it("excludes backed-off Stop executions before limiting the next recovery page", () => {
  const { db, origin } = setup();
  for (const key of ["offline-one", "offline-two", "ready"]) {
    const root = accept(db, origin.id, key);
    queueTask(db, root.task.id, origin.id);
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
  }
  const all = listPendingAgentTeamExecutionStops(db, { limit: 3 });
  expect(all).toHaveLength(3);
  expect(
    listPendingAgentTeamExecutionStops(db, {
      limit: 1,
      excludeExecutionIds: all.slice(0, 2).map((row) => row.id),
    }).map((row) => row.id),
  ).toEqual([all[2]!.id]);
  expect(
    listPendingAgentTeamExecutionStops(db, {
      limit: 1,
      excludeExecutionIds: [],
    }).map((row) => row.id),
  ).toEqual([all[0]!.id]);
});

it("upgrades a populated 0175 execution to 0176 without changing identity or authorizing a Stop", () => {
  const { db, origin } = setup();
  const root = accept(db, origin.id);
  const bound = queueTask(db, root.task.id, origin.id);
  const original = bound.execution;
  const oldStatements = readFileSync(
    new URL("../drizzle/0175_tan_harry_osborn.sql", import.meta.url),
    "utf8",
  )
    .split("--> statement-breakpoint")
    .filter(
      (statement) =>
        statement.includes("CREATE TABLE `agent_team_task_executions`") ||
        statement.includes("CREATE UNIQUE INDEX `agent_team_task_executions_"),
    );
  expect(oldStatements).toHaveLength(4);
  dropProviderAccountBindingSchema(db);
  db.$client.exec(
    "DROP TABLE agent_team_origin_deliveries; DROP TABLE agent_team_task_cancellations; DROP TABLE agent_team_task_results; DROP TABLE agent_team_managed_inputs; DROP TABLE agent_team_task_executions",
  );
  for (const statement of oldStatements) db.$client.exec(statement);
  db.$client
    .prepare(
      "INSERT INTO agent_team_task_executions (id, task_id, attempt, task_generation, request_generation, thread_id, queued_message_id, queued_content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      original.id,
      original.taskId,
      original.attempt,
      original.taskGeneration,
      original.requestGeneration,
      original.threadId,
      original.queuedMessageId,
      original.queuedContentHash,
      original.createdAt,
    );
  const migration = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
  }).find((entry) =>
    entry.sql.some((statement) =>
      statement.includes("agent_team_task_executions_stop_check"),
    ),
  );
  if (!migration) throw new Error("Stop receipt migration not found");
  db.$client
    .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
    .run(migration.folderMillis);
  migrate(db);
  migrate(db);
  const upgraded = db
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, original.id))
    .get();
  expect(upgraded).toEqual({
    ...original,
    stopRequestedAt: null,
    stopSettledAt: null,
    stopOutcome: null,
    stopProviderId: null,
    stopProviderSessionId: null,
  });
  expect(getQueuedThreadMessage(db, original.queuedMessageId)?.content).toBe(
    bound.queue.content,
  );
  expect(getAgentTeamExecutionStop(db, original.id)).toBeNull();
  expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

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
    outputTruncated: false,
  };
  return {
    run,
    args,
    received: db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, args),
    ),
  };
}

function yieldManaged(
  db: DbConnection,
  queuedMessageId: string,
  awaitedTaskIds: string[],
  value: number,
) {
  const run = admitManaged(db, queuedMessageId, value);
  const input = getAgentTeamManagedInputByQueue(db, queuedMessageId)!;
  db.transaction((tx) =>
    recordManagedYieldInTransaction(tx, {
      inputId: input.id,
      requestId: run.requestId,
      turnId: run.turnId,
      source: run.source,
      awaitedTaskIds,
    }),
  );
  return { run, input };
}

function completeYield(db: DbConnection, run: ReturnType<typeof admitManaged>) {
  db.transaction((tx) => {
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
}

describe("owned managed turns and unverified results", () => {
  it("creates an initial input with the exact accepted hash and generations", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    expect(getAgentTeamManagedInputByQueue(db, bound.queue.id)).toMatchObject({
      executionId: bound.execution.id,
      kind: "initial",
      taskGeneration: 0,
      requestGeneration: 0,
      queuedContentHash: bound.execution.queuedContentHash,
      awaitedTaskIds: [],
      resultIds: [],
    });
  });

  it("returns grandchild results through the same worker and root threads without new executions", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const boundRoot = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "worker");
    const boundWorker = queueTask(db, worker.id, boundRoot.thread.id);
    const rootYield = yieldManaged(db, boundRoot.queue.id, [worker.id], 1001);
    completeYield(db, rootYield.run);
    const nested = child(db, worker.id, "nested", "reviewer");
    const boundNested = queueTask(db, nested.id, boundWorker.thread.id);
    const workerYield = yieldManaged(
      db,
      boundWorker.queue.id,
      [nested.id],
      1002,
    );
    completeYield(db, workerYield.run);
    const nestedResult = finishManaged(db, boundNested.queue.id, 1003).received
      .result!;
    expect(nestedResult.verdict).toBe("unverified");
    expect(getAgentTeamTask(db, nested.id)?.status).toBe("awaiting_review");
    const continuation = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: workerYield.input.id,
      }),
    )!;
    expect(continuation.execution.id).toBe(boundWorker.execution.id);
    expect(
      getQueuedThreadMessage(db, continuation.input.queuedMessageId)?.threadId,
    ).toBe(boundWorker.thread.id);
    expect(
      db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: workerYield.input.id,
        }),
      )?.created,
    ).toBe(false);
    expect(
      db.transaction((tx) =>
        assertAgentTeamDispatchInTransaction(tx, {
          threadId: boundWorker.thread.id,
          queuedMessageIds: [continuation.input.queuedMessageId],
        }),
      )?.input.id,
    ).toBe(continuation.input.id);
    const workerTurn = admitManaged(
      db,
      continuation.input.queuedMessageId,
      1004,
    );
    db.transaction((tx) =>
      verifyAgentTeamResultInTransaction(tx, {
        resultId: nestedResult.id,
        verdict: "accepted",
        evidence: { summary: "Checked", references: ["event:1003"] },
        verifier: { kind: "managed-input", inputId: continuation.input.id },
      }),
    );
    expect(getAgentTeamTask(db, nested.id)?.status).toBe("completed");
    completeYield(db, workerTurn);
    const workerResult = db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: continuation.input.queuedMessageId,
        requestId: workerTurn.requestId,
        turnId: workerTurn.turnId,
        source: workerTurn.source,
        terminalState: "succeeded",
        output: "",
        outputEventSequence: null,
        outputTruncated: false,
      }),
    ).result!;
    const rootContinuation = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: rootYield.input.id,
      }),
    )!;
    expect(rootContinuation.execution.id).toBe(boundRoot.execution.id);
    expect(rootContinuation.input.resultIds).toEqual([workerResult.id]);
    expect(
      getQueuedThreadMessage(db, rootContinuation.input.queuedMessageId)
        ?.threadId,
    ).toBe(boundRoot.thread.id);
    expect(db.select().from(agentTeamTaskExecutions).all()).toHaveLength(3);
    expect(getAgentTeamResultByInput(db, rootYield.input.id)).toBeNull();
    expect(getAgentTeamResultByInput(db, workerYield.input.id)).toBeNull();
  });

  it("purges a verified child result and its parent verifier input atomically", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "worker");
    const bound = queueTask(db, worker.id, parent.thread.id);
    const yielded = yieldManaged(db, parent.queue.id, [worker.id], 1005);
    completeYield(db, yielded.run);
    const result = finishManaged(db, bound.queue.id, 1006).received.result!;
    const continuation = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    admitManaged(db, continuation.input.queuedMessageId, 1007);
    db.transaction((tx) =>
      verifyAgentTeamResultInTransaction(tx, {
        resultId: result.id,
        verdict: "accepted",
        evidence: { summary: "Checked", references: ["event:1006"] },
        verifier: { kind: "managed-input", inputId: continuation.input.id },
      }),
    );
    expect(() =>
      db.delete(projects).where(eq(projects.id, PERSONAL_PROJECT_ID)).run(),
    ).not.toThrow();
    expect(db.select().from(agentTeamTaskResults).all()).toEqual([]);
    expect(db.select().from(agentTeamManagedInputs).all()).toEqual([]);
    expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("bounds continuation inputs independently from a valid full instruction budget", () => {
    const { db, origin } = setup();
    const draft = definition(2);
    saveAgentTeamDefinition(db, {
      definition: agentTeamDefinitionSchema.parse({
        ...draft,
        instructions: { rules: "t".repeat(10_000), revision: 0 },
        roles: draft.roles.map((role) =>
          role.id === "lead"
            ? {
                ...role,
                instructions: {
                  systemPrompt: "s".repeat(20_000),
                  rules: "r".repeat(2_764),
                  revision: 0,
                },
              }
            : role,
        ),
      }),
      expectedRevision: 1,
    });
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "worker");
    const bound = queueTask(db, worker.id, parent.thread.id);
    const yielded = yieldManaged(db, parent.queue.id, [worker.id], 1008);
    completeYield(db, yielded.run);
    finishManaged(db, bound.queue.id, 1009);
    const continuation = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    const queue = getQueuedThreadMessage(
      db,
      continuation.input.queuedMessageId,
    )!;
    expect(queue.content.length).toBeLessThan(17_000);
    expect(continuation.input.resultIds).toHaveLength(1);
    expect(db.select().from(agentTeamManagedInputs).all()).toHaveLength(3);
  });

  it("preserves every result membership while bounding a large child's result set summary", () => {
    const { db, origin } = setup();
    const draft = definition(2, 1000);
    saveAgentTeamDefinition(db, {
      definition: agentTeamDefinitionSchema.parse({
        ...draft,
        roles: draft.roles.map((role) =>
          role.id === "lead"
            ? { ...role, delegation: { ...role.delegation, maxChildren: 999 } }
            : role,
        ),
      }),
      expectedRevision: 1,
    });
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const children = Array.from({ length: 101 }, (_, index) => {
      const task = child(db, root.task.id, "wide-" + index);
      return { task, bound: queueTask(db, task.id, parent.thread.id) };
    });
    const yielded = yieldManaged(
      db,
      parent.queue.id,
      children.map(({ task }) => task.id),
      2000,
    );
    completeYield(db, yielded.run);
    for (const [index, { bound }] of children.entries())
      finishManaged(db, bound.queue.id, 2001 + index, "x".repeat(1000));
    const continuation = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    expect(continuation.input.resultIds).toHaveLength(101);
    const queue = getQueuedThreadMessage(
      db,
      continuation.input.queuedMessageId,
    )!;
    const content = JSON.parse(queue.content) as PromptInput[];
    const text = content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    expect(text.length).toBeLessThanOrEqual(16_384);
    expect(text).toContain("contains 101 raw reports");
    expect(text).toContain("Remaining reports are omitted here");
    const first = listAgentTeamResultsForInput(db, {
      inputId: continuation.input.id,
      limit: 100,
    });
    const last = listAgentTeamResultsForInput(db, {
      inputId: continuation.input.id,
      afterResultId: first.at(-1)!.id,
      limit: 100,
    });
    expect(first).toHaveLength(100);
    expect(last).toHaveLength(1);
    expect(new Set([...first, ...last].map((row) => row.id))).toEqual(
      new Set(continuation.input.resultIds),
    );
  });

  it.each(["failed", "cancelled"] as const)(
    "records a yielded %s transport as an unverified task result for its parent",
    (state) => {
      const { db, origin } = setup();
      const root = accept(db, origin.id);
      const boundRoot = queueTask(db, root.task.id, origin.id);
      const worker = child(db, root.task.id, "worker");
      const boundWorker = queueTask(db, worker.id, boundRoot.thread.id);
      const rootYield = yieldManaged(db, boundRoot.queue.id, [worker.id], 1070);
      completeYield(db, rootYield.run);
      const nested = child(db, worker.id, "nested", "reviewer");
      const boundNested = queueTask(db, nested.id, boundWorker.thread.id);
      const workerYield = yieldManaged(
        db,
        boundWorker.queue.id,
        [nested.id],
        1071,
      );
      db.transaction((tx) => {
        settleQueuedTaskRunsForTurnInTransaction(tx, {
          threadId: workerYield.run.queue.threadId,
          turnId: workerYield.run.turnId,
          source: workerYield.run.source,
          state,
          failureReason: "Yield transport " + state,
        });
        tx.update(threads)
          .set({ status: "idle" })
          .where(eq(threads.id, boundWorker.thread.id))
          .run();
      });
      expect(
        listAgentTeamInputsNeedingReconciliation(db, { limit: 1 }).map(
          (row) => row.input.id,
        ),
      ).toEqual([workerYield.input.id]);
      const args = {
        queuedMessageId: boundWorker.queue.id,
        requestId: workerYield.run.requestId,
        turnId: workerYield.run.turnId,
        source: workerYield.run.source,
        terminalState: state,
        output: "Yield transport " + state,
        outputEventSequence: null,
        outputTruncated: false,
      };
      const received = db.transaction((tx) =>
        recordAgentTeamResultInTransaction(tx, args),
      );
      expect(received.result).toMatchObject({
        taskId: worker.id,
        terminalState: state,
        verdict: "unverified",
      });
      expect(received.affectedYieldInputIds).toContain(rootYield.input.id);
      expect(getAgentTeamTask(db, worker.id)?.status).toBe("awaiting_review");
      expect(
        db.transaction((tx) => recordAgentTeamResultInTransaction(tx, args))
          .created,
      ).toBe(false);
      finishManaged(db, boundNested.queue.id, 1072);
      expect(
        db.transaction((tx) =>
          enqueueAgentTeamContinuationInTransaction(tx, {
            yieldInputId: workerYield.input.id,
          }),
        ),
      ).toBeNull();
      const continuation = db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: rootYield.input.id,
        }),
      )!;
      expect(continuation.input.resultIds).toEqual([received.result!.id]);
      expect(continuation.execution.id).toBe(boundRoot.execution.id);
      expect(
        listAgentTeamInputsNeedingReconciliation(db, { limit: 10 }),
      ).toEqual([]);
    },
  );

  it("does not release a one-slot parent merely because it recorded a yield", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "worker");
    const bound = queueTask(db, worker.id, parent.thread.id);
    const yielded = yieldManaged(db, parent.queue.id, [worker.id], 1010);
    const wait = () =>
      db.transaction((tx) =>
        agentTeamCapacityWaitInTransaction(tx, {
          threadId: bound.thread.id,
          queuedMessageIds: [bound.queue.id],
        }),
      );
    expect(wait()).toBe("team");
    completeYield(db, yielded.run);
    expect(wait()).toBeNull();
    expect(
      db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      ),
    ).toBeNull();
  });

  it("correlates immutable results to exact request, turn and source before verification", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    const run = admitManaged(db, bound.queue.id, 1020);
    const args = {
      queuedMessageId: bound.queue.id,
      requestId: run.requestId,
      turnId: run.turnId,
      source: run.source,
      terminalState: "succeeded" as const,
      output: "",
      outputEventSequence: null,
      outputTruncated: false,
    };
    expect(() =>
      db.transaction((tx) => recordAgentTeamResultInTransaction(tx, args)),
    ).toThrow("terminal transport");
    completeYield(db, run);
    for (const change of [
      { requestId: encodeClientTurnRequestIdNumber({ value: 9999 }) },
      { turnId: "wrong" },
      { source: { providerId: "pi", providerSessionId: null } },
    ])
      expect(() =>
        db.transaction((tx) =>
          recordAgentTeamResultInTransaction(tx, { ...args, ...change }),
        ),
      ).toThrow("admitted request");
    const first = db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, args),
    );
    expect(first.result?.verdict).toBe("unverified");
    expect(getAgentTeamTask(db, root.task.id)?.status).toBe("awaiting_review");
    expect(
      db.transaction((tx) => recordAgentTeamResultInTransaction(tx, args))
        .created,
    ).toBe(false);
    expect(() =>
      db.transaction((tx) =>
        recordAgentTeamResultInTransaction(tx, {
          ...args,
          output: "Replacement",
        }),
      ),
    ).toThrow("cannot be replaced");
    db.transaction((tx) =>
      verifyAgentTeamResultInTransaction(tx, {
        resultId: first.result!.id,
        verdict: "accepted",
        evidence: { summary: "Owner checked", references: ["check:1"] },
        verifier: { kind: "owner" },
      }),
    );
    expect(getAgentTeamTask(db, root.task.id)?.status).toBe("completed");
    expect(getAgentTeamRequest(db, root.request.id)?.status).toBe("completed");
    expect(
      db.transaction((tx) => recordAgentTeamResultInTransaction(tx, args))
        .created,
    ).toBe(false);
  });

  it("records a rejected-before-turn failure without inventing a turn or treating acceptance as success", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    const requestId = encodeClientTurnRequestIdNumber({ value: 1021 });
    db.transaction((tx) => {
      recordQueuedTaskRunsAdmittedInTransaction(tx, {
        queuedMessages: [bound.queue],
        requestId,
        source: { providerId: "codex", providerSessionId: null },
        threadId: bound.thread.id,
      });
      tx.update(queuedTaskRuns)
        .set({ state: "failed", failureReason: "Provider refused" })
        .where(eq(queuedTaskRuns.queuedMessageId, bound.queue.id))
        .run();
      tx.delete(queuedThreadMessages)
        .where(eq(queuedThreadMessages.id, bound.queue.id))
        .run();
    });
    const received = db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: bound.queue.id,
        requestId,
        turnId: null,
        source: { providerId: "codex", providerSessionId: null },
        terminalState: "failed",
        output: "Provider refused",
        outputEventSequence: null,
        outputTruncated: false,
      }),
    );
    expect(received.result).toMatchObject({
      turnId: null,
      verdict: "unverified",
      terminalState: "failed",
    });
    db.transaction((tx) =>
      verifyAgentTeamResultInTransaction(tx, {
        resultId: received.result!.id,
        verdict: "accepted",
        evidence: {
          summary: "Failure acknowledged",
          references: ["request:1021"],
        },
        verifier: { kind: "owner" },
      }),
    );
    expect(getAgentTeamTask(db, root.task.id)?.status).toBe("failed");
  });

  it("records the exact normalized pre-turn failure excerpt and rejects modified prefixes", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    const requestId = encodeClientTurnRequestIdNumber({ value: 1022 });
    const failureReason = "Failure: " + "x".repeat(65_000);
    db.transaction((tx) => {
      recordQueuedTaskRunsAdmittedInTransaction(tx, {
        queuedMessages: [bound.queue],
        requestId,
        threadId: bound.thread.id,
        source: { providerId: "codex", providerSessionId: null },
      });
      tx.update(queuedTaskRuns)
        .set({ state: "failed", failureReason })
        .where(eq(queuedTaskRuns.queuedMessageId, bound.queue.id))
        .run();
      tx.delete(queuedThreadMessages)
        .where(eq(queuedThreadMessages.id, bound.queue.id))
        .run();
    });
    const excerpt = normalizeAgentTeamResultOutput(failureReason);
    expect(excerpt.output).toHaveLength(64_000);
    expect(excerpt.outputTruncated).toBe(true);
    const args = {
      queuedMessageId: bound.queue.id,
      requestId,
      turnId: null,
      source: { providerId: "codex", providerSessionId: null },
      terminalState: "failed" as const,
      outputEventSequence: null,
      ...excerpt,
    };
    for (const change of [
      { output: "Forged " + excerpt.output.slice(7) },
      { outputTruncated: false },
    ])
      expect(() =>
        db.transaction((tx) =>
          recordAgentTeamResultInTransaction(tx, { ...args, ...change }),
        ),
      ).toThrow("exact transport failure excerpt");
    const result = db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, args),
    ).result!;
    expect(result).toMatchObject({
      output: excerpt.output,
      outputTruncated: true,
      outputEventSequence: null,
      verdict: "unverified",
    });
  });

  it("skips missing successful output before the reconciliation limit and unlocks only the exact late source", () => {
    const { db, origin } = setup();
    const first = accept(db, origin.id, "late-message");
    const firstBound = queueTask(db, first.task.id, origin.id);
    const firstRun = admitManaged(db, firstBound.queue.id, 1023);
    completeYield(db, firstRun);
    const second = accept(db, origin.id, "ready-failure");
    const secondBound = queueTask(db, second.task.id, origin.id);
    const secondRun = admitManaged(db, secondBound.queue.id, 1024);
    db.update(queuedTaskRuns)
      .set({ state: "failed", failureReason: "Refused" })
      .where(eq(queuedTaskRuns.queuedMessageId, secondBound.queue.id))
      .run();
    const firstInput = getAgentTeamManagedInputByQueue(
      db,
      firstBound.queue.id,
    )!;
    const secondInput = getAgentTeamManagedInputByQueue(
      db,
      secondBound.queue.id,
    )!;
    const pending = () =>
      listAgentTeamInputsNeedingReconciliation(db, { limit: 1 }).map(
        (row) => row.input.id,
      );
    expect(pending()).toEqual([secondInput.id]);
    const message = {
      threadId: firstRun.queue.threadId,
      scopeKind: "turn" as const,
      turnId: firstRun.turnId,
      providerId: "codex",
      sequence: 1023,
      type: "item/completed" as const,
      itemKind: "agentMessage" as const,
      data: "{}",
      createdAt: Date.now(),
    };
    db.insert(events)
      .values({ ...message, id: "late-foreign", providerSessionId: "foreign" })
      .run();
    expect(pending()).toEqual([secondInput.id]);
    db.insert(events)
      .values({
        ...message,
        id: "late-exact",
        sequence: 1025,
        providerSessionId: null,
      })
      .run();
    expect(
      listAgentTeamInputsNeedingReconciliation(db, { limit: 10 }).map(
        (row) => row.input.id,
      ),
    ).toEqual(expect.arrayContaining([firstInput.id, secondInput.id]));
    expect(
      listAgentTeamInputsNeedingReconciliation(db, {
        limit: 10,
        excludeInputIds: [firstInput.id],
      }).map((row) => row.input.id),
    ).toEqual([secondInput.id]);
    expect(secondRun.requestId).not.toBe(firstRun.requestId);
  });

  it("rejects foreign child waits and verifier continuations before granting authority", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "worker");
    const sibling = child(db, root.task.id, "sibling");
    const bound = queueTask(db, worker.id, parent.thread.id);
    const run = admitManaged(db, bound.queue.id, 1030);
    const input = getAgentTeamManagedInputByQueue(db, bound.queue.id)!;
    expect(() =>
      db.transaction((tx) =>
        recordManagedYieldInTransaction(tx, {
          inputId: input.id,
          requestId: run.requestId,
          turnId: run.turnId,
          source: run.source,
          awaitedTaskIds: [sibling.id],
        }),
      ),
    ).toThrow("direct children");
    completeYield(db, run);
    const received = db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: bound.queue.id,
        requestId: run.requestId,
        turnId: run.turnId,
        source: run.source,
        terminalState: "succeeded",
        output: "",
        outputEventSequence: null,
        outputTruncated: false,
      }),
    );
    expect(() =>
      db.transaction((tx) =>
        verifyAgentTeamResultInTransaction(tx, {
          resultId: received.result!.id,
          verdict: "accepted",
          evidence: { summary: "Claim", references: ["claim:1"] },
          verifier: {
            kind: "managed-input",
            inputId: getAgentTeamManagedInputByQueue(db, parent.queue.id)!.id,
          },
        }),
      ),
    ).toThrow("admitted immediate parent");
  });

  it("retains bounded excerpts with exact root-message provider provenance", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    const report = finishManaged(db, bound.queue.id, 1040, "x".repeat(65_536));
    db.insert(events)
      .values({
        id: "foreign-source",
        threadId: bound.thread.id,
        scopeKind: "turn",
        turnId: report.run.turnId,
        providerId: "codex",
        providerSessionId: "foreign",
        sequence: 1041,
        type: "item/completed",
        itemKind: "agentMessage",
        data: "{}",
        createdAt: Date.now(),
      })
      .run();
    expect(
      getAgentTeamTurnFinalMessage(db, {
        threadId: bound.thread.id,
        turnId: report.run.turnId,
        source: report.run.source,
      })?.sequence,
    ).toBe(1040);
    expect(() =>
      db.transaction((tx) =>
        recordAgentTeamResultInTransaction(tx, {
          ...report.args,
          output: "x".repeat(65_537),
        }),
      ),
    ).toThrow("bounded");
  });

  it("recovers result recording and continuation creation idempotently after a crash", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "worker");
    const bound = queueTask(db, worker.id, parent.thread.id);
    const yielded = yieldManaged(db, parent.queue.id, [worker.id], 1050);
    completeYield(db, yielded.run);
    const run = admitManaged(db, bound.queue.id, 1051);
    completeYield(db, run);
    db.insert(events)
      .values({
        id: "crash-final",
        threadId: run.queue.threadId,
        scopeKind: "turn",
        turnId: run.turnId,
        providerId: run.source.providerId,
        providerSessionId: run.source.providerSessionId,
        sequence: 1051,
        type: "item/completed",
        itemKind: "agentMessage",
        data: "{}",
        createdAt: Date.now(),
      })
      .run();
    expect(
      listAgentTeamInputsNeedingReconciliation(db, { limit: 1 }).map(
        (row) => row.input.id,
      ),
    ).toEqual([getAgentTeamManagedInputByQueue(db, bound.queue.id)!.id]);
    const reopened = createConnection(db.$client.serialize());
    opened.push(reopened);
    const result = reopened.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: bound.queue.id,
        requestId: run.requestId,
        turnId: run.turnId,
        source: run.source,
        terminalState: "succeeded",
        output: "",
        outputEventSequence: null,
        outputTruncated: false,
      }),
    );
    expect(result.affectedYieldInputIds).toContain(yielded.input.id);
    expect(
      listAgentTeamInputsNeedingReconciliation(reopened, { limit: 1 })[0]?.input
        .id,
    ).toBe(yielded.input.id);
    const continuation = reopened.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    expect(
      listAgentTeamResultsForInput(reopened, {
        inputId: continuation.input.id,
        limit: 1,
      }).map((row) => row.id),
    ).toEqual([result.result!.id]);
    expect(
      listAgentTeamResultsForInput(reopened, {
        inputId: continuation.input.id,
        limit: 1,
        afterResultId: result.result!.id,
      }),
    ).toEqual([]);
    expect(
      listAgentTeamInputsNeedingReconciliation(reopened, { limit: 10 }),
    ).toEqual([]);
    expect(
      listAgentTeamTerminalInputsForThread(reopened, {
        threadId: parent.thread.id,
      }),
    ).toHaveLength(1);
    expect(
      reopened.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      )?.created,
    ).toBe(false);
  });

  it("cancels every unadmitted continuation while retaining transport receipts and siblings", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const worker = child(db, root.task.id, "worker");
    const bound = queueTask(db, worker.id, parent.thread.id);
    const yielded = yieldManaged(db, parent.queue.id, [worker.id], 1060);
    completeYield(db, yielded.run);
    finishManaged(db, bound.queue.id, 1061);
    const continuation = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    expect(
      getQueuedThreadMessage(db, continuation.input.queuedMessageId),
    ).toBeNull();
    expect(
      db
        .select()
        .from(queuedTaskRuns)
        .where(
          eq(
            queuedTaskRuns.queuedMessageId,
            continuation.input.queuedMessageId,
          ),
        )
        .get()?.state,
    ).toBe("cancelled");
    expect(
      db
        .select()
        .from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, parent.queue.id))
        .get()?.state,
    ).toBe("succeeded");
    expect(() =>
      db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      ),
    ).toThrow("no longer available");
  });
});

it("backfills populated 0176 executions as immutable initial inputs", () => {
  const { db, origin } = setup();
  const root = accept(db, origin.id);
  const bound = queueTask(db, root.task.id, origin.id);
  db.update(agentTeamTaskExecutions)
    .set({
      taskGeneration: 7,
      requestGeneration: 9,
      queuedContentHash: "legacy-exact-hash",
    })
    .where(eq(agentTeamTaskExecutions.id, bound.execution.id))
    .run();
  const before = db
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, bound.execution.id))
    .get()!;
  dropProviderAccountBindingSchema(db);
  db.$client.exec(
    "DROP TABLE agent_team_origin_deliveries; DROP TABLE agent_team_task_cancellations; DROP TABLE agent_team_task_results; DROP TABLE agent_team_managed_inputs",
  );
  const migration = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
  }).find((entry) =>
    entry.sql.some((statement) =>
      statement.includes("CREATE TABLE `agent_team_managed_inputs`"),
    ),
  );
  if (!migration) throw new Error("Managed input migration not found");
  db.$client
    .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
    .run(migration.folderMillis);
  migrate(db);
  migrate(db);
  expect(
    db
      .select()
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.id, before.id))
      .get(),
  ).toEqual(before);
  expect(
    getAgentTeamManagedInputByQueue(db, before.queuedMessageId),
  ).toMatchObject({
    executionId: before.id,
    queuedMessageId: before.queuedMessageId,
    kind: "initial",
    idempotencyKey: "initial",
    taskGeneration: 7,
    requestGeneration: 9,
    queuedContentHash: "legacy-exact-hash",
    awaitedTaskIds: [],
    resultIds: [],
    yieldRequestedAt: null,
    createdAt: before.createdAt,
  });
  expect(db.select().from(agentTeamManagedInputs).all()).toHaveLength(1);
  expect(db.select().from(agentTeamTaskResults).all()).toEqual([]);
  expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("returns parsed managed runtime context and fails closed on stopped, stale or dead-ancestor receipts", () => {
  const { db, origin } = setup();
  expect(getAgentTeamRuntimeContext(db, origin.id)).toBeNull();
  const root = accept(db, origin.id);
  const parent = queueTask(db, root.task.id, origin.id);
  const worker = child(db, root.task.id, "runtime-worker");
  const bound = queueTask(db, worker.id, parent.thread.id);
  const context = getAgentTeamRuntimeContext(db, bound.thread.id)!;
  expect(context.ancestorRoleIds).toEqual(["lead"]);
  expect(context.request.snapshot).toEqual(root.request.snapshot);
  expect(Object.isFrozen(context.request.snapshot)).toBe(true);
  db.update(agentTeamTaskExecutions)
    .set({ taskGeneration: 1 })
    .where(eq(agentTeamTaskExecutions.id, bound.execution.id))
    .run();
  expect(() => getAgentTeamRuntimeContext(db, bound.thread.id)).toThrow(
    "no longer available",
  );
  db.update(agentTeamTaskExecutions)
    .set({ taskGeneration: 0 })
    .where(eq(agentTeamTaskExecutions.id, bound.execution.id))
    .run();
  db.update(agentTeamTasks)
    .set({ status: "failed" })
    .where(eq(agentTeamTasks.id, root.task.id))
    .run();
  expect(() => getAgentTeamRuntimeContext(db, bound.thread.id)).toThrow(
    "parent task",
  );
  db.update(agentTeamTasks)
    .set({ status: "queued" })
    .where(eq(agentTeamTasks.id, root.task.id))
    .run();
  db.update(agentTeamTaskExecutions)
    .set({ stopRequestedAt: Date.now(), stopProviderId: "codex" })
    .where(eq(agentTeamTaskExecutions.id, bound.execution.id))
    .run();
  expect(() => getAgentTeamRuntimeContext(db, bound.thread.id)).toThrow(
    "Stop intent",
  );
});

function cancellationWait(boundChild: boolean, value: number) {
  const { db, origin } = setup();
  const root = accept(db, origin.id);
  const parent = queueTask(db, root.task.id, origin.id);
  const worker = child(db, root.task.id, "cancel-wait");
  const bound = boundChild ? queueTask(db, worker.id, parent.thread.id) : null;
  const yielded = yieldManaged(db, parent.queue.id, [worker.id], value);
  completeYield(db, yielded.run);
  return { db, origin, root, parent, worker, bound, yielded };
}

function settleCancellationStop(
  db: DbConnection,
  executionId: string,
  outcome: "never-started" | "runtime-ack" | "runtime-gone",
) {
  const stop = getAgentTeamExecutionStop(db, executionId)!;
  return db.transaction((tx) =>
    settleAgentTeamExecutionStopInTransaction(tx, {
      executionId,
      stopRequestedAt: stop.stopRequestedAt,
      providerId: stop.stopProviderId,
      providerSessionId: stop.stopProviderSessionId,
      outcome,
      settledAt: stop.stopRequestedAt + 1,
    }),
  );
}

describe("core cancellation observations for awaited child tasks", () => {
  it("resumes a parent after a reserved child cancellation without inventing a provider receipt", () => {
    const { db, root, parent, worker, yielded } = cancellationWait(false, 3000);
    const sibling = child(db, root.task.id, "untouched");
    const cancelled = cancelAgentTeamTaskTree(db, {
      taskId: worker.id,
      expectedGeneration: 0,
    });
    expect(cancelled.cancellationIds).toHaveLength(1);
    expect(cancelled.affectedYieldInputIds).toContain(yielded.input.id);
    const fact = getAgentTeamTaskCancellation(
      db,
      cancelled.cancellationIds[0]!,
    )!;
    expect(fact).toMatchObject({
      taskId: worker.id,
      taskGeneration: 0,
      cancelledGeneration: 1,
      requestGeneration: 0,
      executionId: null,
      stopRequestedAt: null,
      admissionProof: "not-admitted",
    });
    const continuation = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    expect(continuation.execution.id).toBe(parent.execution.id);
    expect(continuation.input.resultIds).toEqual([]);
    expect(continuation.input.cancellationIds).toEqual(
      cancelled.cancellationIds,
    );
    expect(getAgentTeamTask(db, worker.id)?.status).toBe("cancelled");
    expect(getAgentTeamTask(db, sibling.id)?.status).toBe("accepted");
    const [observation] = listAgentTeamCancellationsForInput(db, {
      inputId: continuation.input.id,
      limit: 1,
    });
    expect(observation?.delivery).toEqual({ kind: "not-admitted" });
    expect(observation).not.toHaveProperty("providerId");
    expect(observation).not.toHaveProperty("actualRequestId");
    expect(db.select().from(agentTeamTaskResults).all()).toEqual([]);
    expect(db.select().from(agentTeamTaskExecutions).all()).toHaveLength(1);
    expect(
      listAgentTeamCancellationsForInput(db, {
        inputId: continuation.input.id,
        afterCancellationId: observation!.id,
        limit: 1,
      }),
    ).toEqual([]);
    expect(
      listAgentTeamCancellationsForInput(db, {
        inputId: yielded.input.id,
        limit: 10,
      }),
    ).toEqual([]);
  });

  it("preserves queued never-admitted source absence and sibling queue rows while runtime Stop remains separate", () => {
    const { db, root, parent, worker, bound, yielded } = cancellationWait(
      true,
      3001,
    );
    const sibling = child(db, root.task.id, "queued-sibling");
    const siblingBound = queueTask(db, sibling.id, parent.thread.id);
    const cancelled = cancelAgentTeamTaskTree(db, {
      taskId: worker.id,
      expectedGeneration: 0,
    });
    const fact = getAgentTeamTaskCancellation(
      db,
      cancelled.cancellationIds[0]!,
    )!;
    expect(fact).toMatchObject({
      executionId: bound!.execution.id,
      admissionProof: "not-admitted",
    });
    expect(
      getAgentTeamExecutionStop(db, bound!.execution.id)?.stopSettledAt,
    ).toBeNull();
    expect(
      db
        .select()
        .from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, bound!.queue.id))
        .get(),
    ).toMatchObject({
      state: "cancelled",
      requestId: null,
      originalRequestId: null,
      providerId: null,
      providerSessionId: null,
      turnId: null,
    });
    expect(getQueuedThreadMessage(db, bound!.queue.id)).toBeNull();
    expect(getQueuedThreadMessage(db, siblingBound.queue.id)).not.toBeNull();
    const continuation = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    expect(
      listAgentTeamCancellationsForInput(db, {
        inputId: continuation.input.id,
        limit: 10,
      })[0]?.delivery.kind,
    ).toBe("not-admitted");
  });

  it("recovers cancellation delivery once after restart and rejects impossible repeated cancellation generations", () => {
    const { db, parent, worker, yielded } = cancellationWait(false, 3002);
    const first = cancelAgentTeamTaskTree(db, {
      taskId: worker.id,
      expectedGeneration: 0,
    });
    for (const expectedGeneration of [0, 1])
      expect(
        cancelAgentTeamTaskTree(db, { taskId: worker.id, expectedGeneration })
          .cancellationIds,
      ).toEqual(first.cancellationIds);
    expect(() =>
      cancelAgentTeamTaskTree(db, {
        taskId: worker.id,
        expectedGeneration: 999,
      }),
    ).toThrow("generation changed");
    const reopened = createConnection(db.$client.serialize());
    opened.push(reopened);
    expect(
      listAgentTeamInputsNeedingReconciliation(reopened, { limit: 1 }).map(
        (row) => row.input.id,
      ),
    ).toEqual([yielded.input.id]);
    const continuation = reopened.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    expect(continuation.execution.id).toBe(parent.execution.id);
    expect(
      reopened.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      )?.created,
    ).toBe(false);
    expect(
      reopened.select().from(agentTeamTaskCancellations).all(),
    ).toHaveLength(1);
    expect(
      listAgentTeamInputsNeedingReconciliation(reopened, { limit: 1 }),
    ).toEqual([]);
  });

  it.each(["active", "missing-history"] as const)(
    "requires captured Stop settlement for %s instead of assuming never admitted",
    (state) => {
      const { db, worker, bound, yielded } = cancellationWait(
        true,
        state === "active" ? 3003 : 3004,
      );
      if (state === "active") admitManaged(db, bound!.queue.id, 3005);
      else
        db.delete(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, bound!.queue.id))
          .run();
      const cancelled = cancelAgentTeamTaskTree(db, {
        taskId: worker.id,
        expectedGeneration: 0,
      });
      const fact = getAgentTeamTaskCancellation(
        db,
        cancelled.cancellationIds[0]!,
      )!;
      expect(fact.admissionProof).toBe("requires-stop");
      const continuation = () =>
        db.transaction((tx) =>
          enqueueAgentTeamContinuationInTransaction(tx, {
            yieldInputId: yielded.input.id,
          }),
        );
      expect(continuation()).toBeNull();
      expect(
        listAgentTeamInputsNeedingReconciliation(db, { limit: 1 }),
      ).toEqual([]);
      if (state === "active")
        expect(
          db
            .select()
            .from(queuedTaskRuns)
            .where(eq(queuedTaskRuns.queuedMessageId, bound!.queue.id))
            .get()?.state,
        ).toBe("running");
      const stop = getAgentTeamExecutionStop(db, bound!.execution.id)!;
      expect(
        db.transaction((tx) =>
          settleAgentTeamExecutionStopInTransaction(tx, {
            executionId: stop.id,
            stopRequestedAt: stop.stopRequestedAt,
            providerId: "wrong",
            providerSessionId: null,
            outcome: "runtime-ack",
            settledAt: stop.stopRequestedAt + 1,
          }),
        ),
      ).toBe(false);
      expect(continuation()).toBeNull();
      expect(
        settleCancellationStop(
          db,
          stop.id,
          state === "active" ? "runtime-ack" : "never-started",
        ),
      ).toBe(true);
      const resumed = continuation()!;
      expect(
        listAgentTeamCancellationsForInput(db, {
          inputId: resumed.input.id,
          limit: 10,
        })[0]?.delivery,
      ).toMatchObject({
        kind: "stop-settled",
        executionId: stop.id,
        stopRequestedAt: stop.stopRequestedAt,
        outcome: state === "active" ? "runtime-ack" : "never-started",
      });
    },
  );

  it("requires matching execution generations for never-admitted proof and captured Stop readiness", () => {
    const { db, root, worker, bound, yielded } = cancellationWait(true, 3011);
    const sibling = child(db, root.task.id, "ledger-mismatch-sibling");
    db.update(agentTeamTaskExecutions)
      .set({ taskGeneration: 1 })
      .where(eq(agentTeamTaskExecutions.id, bound!.execution.id))
      .run();
    const cancelled = cancelAgentTeamTaskTree(db, {
      taskId: worker.id,
      expectedGeneration: 0,
    });
    expect(
      getAgentTeamTaskCancellation(db, cancelled.cancellationIds[0]!)
        ?.admissionProof,
    ).toBe("requires-stop");
    settleCancellationStop(db, bound!.execution.id, "never-started");
    const resume = () =>
      db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      );
    expect(resume()).toBeNull();
    db.update(agentTeamTaskExecutions)
      .set({ taskGeneration: 0, requestGeneration: 1 })
      .where(eq(agentTeamTaskExecutions.id, bound!.execution.id))
      .run();
    expect(resume()).toBeNull();
    db.update(agentTeamTaskExecutions)
      .set({ requestGeneration: 0, taskId: sibling.id })
      .where(eq(agentTeamTaskExecutions.id, bound!.execution.id))
      .run();
    expect(resume()).toBeNull();
    db.update(agentTeamTaskExecutions)
      .set({ taskId: worker.id })
      .where(eq(agentTeamTaskExecutions.id, bound!.execution.id))
      .run();
    const continuation = resume()!;
    expect(continuation.input.cancellationIds).toEqual(
      cancelled.cancellationIds,
    );
    db.update(agentTeamTaskExecutions)
      .set({ requestGeneration: 1 })
      .where(eq(agentTeamTaskExecutions.id, bound!.execution.id))
      .run();
    expect(
      listAgentTeamCancellationsForInput(db, {
        inputId: continuation.input.id,
        limit: 10,
      }),
    ).toEqual([]);
  });

  it("keeps from-generation raw reports historical with cancellation precedence and no automatic verdict", () => {
    const { db, worker, bound, yielded } = cancellationWait(true, 3006);
    const report = finishManaged(db, bound!.queue.id, 3007, "Preserved report")
      .received.result!;
    const cancelled = cancelAgentTeamTaskTree(db, {
      taskId: worker.id,
      expectedGeneration: 0,
    });
    expect(
      db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      ),
    ).toBeNull();
    settleCancellationStop(db, bound!.execution.id, "runtime-gone");
    const resumed = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    expect(resumed.input.resultIds).toEqual([report.id]);
    expect(resumed.input.cancellationIds).toEqual(cancelled.cancellationIds);
    expect(getAgentTeamResultByInput(db, report.inputId)).toEqual(report);
    expect(getAgentTeamTask(db, worker.id)?.status).toBe("cancelled");
    expect(() =>
      db.transaction((tx) =>
        verifyAgentTeamResultInTransaction(tx, {
          resultId: report.id,
          verdict: "accepted",
          evidence: { summary: "Cannot revive", references: ["report"] },
          verifier: { kind: "owner" },
        }),
      ),
    ).toThrow("no longer available");
  });

  it("does not resurrect a stopped parent and preserves the pre-cancel request generation", () => {
    const { db, root, worker, yielded } = cancellationWait(false, 3008);
    const childCancellation = cancelAgentTeamTaskTree(db, {
      taskId: worker.id,
      expectedGeneration: 0,
    });
    const all = cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    expect(getAgentTeamRequest(db, root.request.id)?.generation).toBe(1);
    expect(
      getAgentTeamTaskCancellation(db, childCancellation.cancellationIds[0]!)
        ?.requestGeneration,
    ).toBe(0);
    expect(
      all.cancellationIds.map(
        (id) => getAgentTeamTaskCancellation(db, id)?.requestGeneration,
      ),
    ).toEqual([0, 0]);
    expect(() =>
      db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      ),
    ).toThrow("no longer available");
    expect(listAgentTeamInputsNeedingReconciliation(db, { limit: 10 })).toEqual(
      [],
    );
  });

  it("rolls cancellation observations back with queue cleanup and Stop capture when the callback fails", () => {
    const { db, worker, bound } = cancellationWait(true, 3009);
    expect(() =>
      cancelAgentTeamTaskTree(db, {
        taskId: worker.id,
        expectedGeneration: 0,
        beforeCommit: () => {
          throw new Error("rollback cancellation");
        },
      }),
    ).toThrow("rollback cancellation");
    expect(db.select().from(agentTeamTaskCancellations).all()).toEqual([]);
    expect(getAgentTeamTask(db, worker.id)).toMatchObject({
      generation: 0,
      status: "queued",
    });
    expect(getQueuedThreadMessage(db, bound!.queue.id)).not.toBeNull();
    expect(getAgentTeamExecutionStop(db, bound!.execution.id)).toBeNull();
  });

  it("deduplicates ready waits before limits and purges cancellation proof foreign keys cleanly", () => {
    const { db, origin } = setup();
    const root = accept(db, origin.id);
    const parent = queueTask(db, root.task.id, origin.id);
    const first = child(db, root.task.id, "cancel-first");
    const second = child(db, root.task.id, "cancel-second");
    const yielded = yieldManaged(
      db,
      parent.queue.id,
      [first.id, second.id],
      3010,
    );
    completeYield(db, yielded.run);
    cancelAgentTeamTaskTree(db, { taskId: first.id, expectedGeneration: 0 });
    expect(listAgentTeamInputsNeedingReconciliation(db, { limit: 1 })).toEqual(
      [],
    );
    cancelAgentTeamTaskTree(db, { taskId: second.id, expectedGeneration: 0 });
    expect(
      listAgentTeamInputsNeedingReconciliation(db, { limit: 10 }).map(
        (row) => row.input.id,
      ),
    ).toEqual([yielded.input.id]);
    const continuation = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    expect(
      listAgentTeamCancellationsForInput(db, {
        inputId: continuation.input.id,
        limit: 1,
      }),
    ).toHaveLength(1);
    db.delete(projects).where(eq(projects.id, PERSONAL_PROJECT_ID)).run();
    expect(db.select().from(agentTeamTaskCancellations).all()).toEqual([]);
    expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});

it("upgrades populated 0177 inputs and only provable cancellation observations without rewriting reports", () => {
  const { db, origin } = setup();
  const root = accept(db, origin.id);
  const parent = queueTask(db, root.task.id, origin.id);
  const reserved = child(db, root.task.id, "legacy-reserved");
  const reporter = child(db, root.task.id, "legacy-reporter");
  const reporterBound = queueTask(db, reporter.id, parent.thread.id);
  const ambiguous = child(db, root.task.id, "legacy-ambiguous");
  const ambiguousBound = queueTask(db, ambiguous.id, parent.thread.id);
  const yielded = yieldManaged(
    db,
    parent.queue.id,
    [reserved.id, reporter.id, ambiguous.id],
    3020,
  );
  completeYield(db, yielded.run);
  const report = finishManaged(
    db,
    reporterBound.queue.id,
    3021,
    "Legacy report",
  ).received.result!;
  admitManaged(db, ambiguousBound.queue.id, 3022);
  db.delete(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, ambiguousBound.queue.id))
    .run();
  cancelAgentTeamTaskTree(db, { taskId: reserved.id, expectedGeneration: 0 });
  cancelAgentTeamTaskTree(db, { taskId: ambiguous.id, expectedGeneration: 0 });
  const stoppedRoot = accept(db, origin.id, "legacy-stopped-root");
  const stoppedChild = child(db, stoppedRoot.task.id, "legacy-stopped-child");
  cancelAgentTeamTaskTree(db, {
    taskId: stoppedRoot.task.id,
    expectedGeneration: 0,
  });
  const verifiedRoot = accept(db, origin.id, "legacy-verified-request");
  const verifiedParent = queueTask(db, verifiedRoot.task.id, origin.id);
  const verifiedChild = child(
    db,
    verifiedRoot.task.id,
    "legacy-verified-child",
  );
  const verifiedBound = queueTask(
    db,
    verifiedChild.id,
    verifiedParent.thread.id,
  );
  const verifiedYield = yieldManaged(
    db,
    verifiedParent.queue.id,
    [verifiedChild.id],
    3023,
  );
  completeYield(db, verifiedYield.run);
  const verifiedReport = finishManaged(
    db,
    verifiedBound.queue.id,
    3024,
    "Verified legacy report",
  ).received.result!;
  const verifierInput = db.transaction((tx) =>
    enqueueAgentTeamContinuationInTransaction(tx, {
      yieldInputId: verifiedYield.input.id,
    }),
  )!.input;
  admitManaged(db, verifierInput.queuedMessageId, 3025);
  const verifiedReceipt = db.transaction((tx) =>
    verifyAgentTeamResultInTransaction(tx, {
      resultId: verifiedReport.id,
      verdict: "accepted",
      evidence: {
        summary: "Checked before upgrade",
        references: ["event:3024"],
      },
      verifier: { kind: "managed-input", inputId: verifierInput.id },
    }),
  );
  const inputsBefore = db.select().from(agentTeamManagedInputs).all();
  const executionsBefore = db.select().from(agentTeamTaskExecutions).all();
  const oldInputStatements = readFileSync(
    new URL("../drizzle/0177_fluffy_the_hunter.sql", import.meta.url),
    "utf8",
  )
    .split("--> statement-breakpoint")
    .filter(
      (statement) =>
        statement.includes("CREATE TABLE `agent_team_managed_inputs`") ||
        statement.includes("CREATE UNIQUE INDEX `agent_team_managed_inputs_") ||
        statement.includes("CREATE INDEX `agent_team_managed_inputs_"),
    );
  expect(oldInputStatements).toHaveLength(4);
  db.$client.pragma("foreign_keys = OFF");
  dropProviderAccountBindingSchema(db);
  db.$client.exec(
    "DROP TABLE agent_team_origin_deliveries; DROP TABLE agent_team_task_cancellations; CREATE TEMP TABLE legacy_inputs AS SELECT id, execution_id, queued_message_id, kind, idempotency_key, task_generation, request_generation, queued_content_hash, awaited_task_ids, result_ids, yield_requested_at, created_at FROM agent_team_managed_inputs; DROP TABLE agent_team_managed_inputs",
  );
  for (const statement of oldInputStatements) db.$client.exec(statement);
  db.$client.exec(
    "INSERT INTO agent_team_managed_inputs SELECT * FROM legacy_inputs; DROP TABLE legacy_inputs",
  );
  db.$client.pragma("foreign_keys = ON");
  const migration = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
  }).find((entry) =>
    entry.sql.some((statement) =>
      statement.includes("CREATE TABLE `agent_team_task_cancellations`"),
    ),
  );
  if (!migration)
    throw new Error("Cancellation observation migration not found");
  db.$client
    .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
    .run(migration.folderMillis);
  migrate(db);
  migrate(db);
  expect(db.select().from(agentTeamManagedInputs).all()).toEqual(
    inputsBefore.map((input) => ({ ...input, cancellationIds: [] })),
  );
  expect(db.select().from(agentTeamTaskExecutions).all()).toEqual(
    executionsBefore,
  );
  expect(getAgentTeamResultByInput(db, report.inputId)).toEqual(report);
  expect(getAgentTeamResultByInput(db, verifiedReport.inputId)).toEqual(
    verifiedReceipt,
  );
  expect(
    getAgentTeamManagedInputByQueue(db, verifierInput.queuedMessageId),
  ).toMatchObject({
    id: verifierInput.id,
    resultIds: [verifiedReport.id],
    cancellationIds: [],
  });
  const observations = db.select().from(agentTeamTaskCancellations).all();
  expect(observations).toHaveLength(2);
  expect(observations.find((row) => row.taskId === reserved.id)).toMatchObject({
    taskGeneration: 0,
    cancelledGeneration: 1,
    requestGeneration: 0,
    admissionProof: "not-admitted",
    executionId: null,
    stopRequestedAt: null,
  });
  expect(observations.find((row) => row.taskId === ambiguous.id)).toMatchObject(
    {
      taskGeneration: 0,
      cancelledGeneration: 1,
      requestGeneration: 0,
      admissionProof: "requires-stop",
      executionId: ambiguousBound.execution.id,
    },
  );
  expect(observations.some((row) => row.taskId === stoppedChild.id)).toBe(
    false,
  );
  expect(listAgentTeamInputsNeedingReconciliation(db, { limit: 10 })).toEqual(
    [],
  );
  settleCancellationStop(db, ambiguousBound.execution.id, "runtime-gone");
  const continuation = db.transaction((tx) =>
    enqueueAgentTeamContinuationInTransaction(tx, {
      yieldInputId: yielded.input.id,
    }),
  )!;
  expect(continuation.input.resultIds).toEqual([report.id]);
  expect(continuation.input.cancellationIds).toHaveLength(2);
  expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

function eraseLegacyCancellationObservation(db: DbConnection, taskId: string) {
  cancelAgentTeamTaskTree(db, { taskId, expectedGeneration: 0 });
  db.delete(agentTeamTaskCancellations)
    .where(eq(agentTeamTaskCancellations.taskId, taskId))
    .run();
  const execution = getAgentTeamExecutionByTask(db, taskId);
  if (execution !== null)
    db.update(agentTeamTaskExecutions)
      .set({
        stopRequestedAt: null,
        stopSettledAt: null,
        stopOutcome: null,
        stopProviderId: null,
        stopProviderSessionId: null,
      })
      .where(eq(agentTeamTaskExecutions.id, execution.id))
      .run();
  return getAgentTeamTask(db, taskId)!;
}

describe("explicit Stop replay repairs legacy missing cancellation observations", () => {
  it("repairs facts zero to stable one across replay and restart, then resumes only after captured-source acknowledgement", () => {
    const { db, parent, worker, bound, yielded } = cancellationWait(true, 3100);
    admitManaged(db, bound!.queue.id, 3101);
    const before = eraseLegacyCancellationObservation(db, worker.id);
    expect(before).toMatchObject({ status: "cancelled", generation: 1 });
    expect(db.select().from(agentTeamTaskCancellations).all()).toEqual([]);
    const repaired = cancelAgentTeamTaskTree(db, {
      taskId: worker.id,
      expectedGeneration: 0,
    });
    expect(repaired.cancellationIds).toHaveLength(1);
    expect(repaired.affectedYieldInputIds).toContain(yielded.input.id);
    const fact = getAgentTeamTaskCancellation(
      db,
      repaired.cancellationIds[0]!,
    )!;
    expect(fact).toMatchObject({
      taskId: worker.id,
      taskGeneration: 0,
      cancelledGeneration: 1,
      requestGeneration: 0,
      admissionProof: "requires-stop",
      requestedAt: before.updatedAt,
    });
    expect(getAgentTeamTask(db, worker.id)).toEqual(before);
    const reopened = createConnection(db.$client.serialize());
    opened.push(reopened);
    const stop = getAgentTeamExecutionStop(reopened, bound!.execution.id)!;
    for (const expectedGeneration of [0, 1])
      expect(
        cancelAgentTeamTaskTree(reopened, {
          taskId: worker.id,
          expectedGeneration,
        }).cancellationIds,
      ).toEqual(repaired.cancellationIds);
    expect(getAgentTeamTaskCancellation(reopened, fact.id)).toEqual(fact);
    expect(
      db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      ),
    ).toBeNull();
    expect(
      reopened.transaction((tx) =>
        settleAgentTeamExecutionStopInTransaction(tx, {
          executionId: stop.id,
          stopRequestedAt: stop.stopRequestedAt,
          providerId: "wrong",
          providerSessionId: stop.stopProviderSessionId,
          outcome: "runtime-ack",
          settledAt: stop.stopRequestedAt + 1,
        }),
      ),
    ).toBe(false);
    expect(
      listAgentTeamInputsNeedingReconciliation(reopened, { limit: 10 }),
    ).toEqual([]);
    expect(settleCancellationStop(reopened, stop.id, "runtime-ack")).toBe(true);
    const continuation = reopened.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    expect(continuation.execution.id).toBe(parent.execution.id);
    expect(continuation.input.cancellationIds).toEqual([fact.id]);
    expect(continuation.input.resultIds).toEqual([]);
    expect(
      reopened.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      )?.created,
    ).toBe(false);
    expect(
      reopened.select().from(agentTeamTaskCancellations).all(),
    ).toHaveLength(1);
    expect(getAgentTeamTask(reopened, worker.id)).toEqual(before);
  });

  it("repairs a provably reserved missing observation without inventing an execution or provider result", () => {
    const { db, worker, yielded } = cancellationWait(false, 3102);
    const before = eraseLegacyCancellationObservation(db, worker.id);
    const repaired = cancelAgentTeamTaskTree(db, {
      taskId: worker.id,
      expectedGeneration: 1,
    });
    const fact = getAgentTeamTaskCancellation(
      db,
      repaired.cancellationIds[0]!,
    )!;
    expect(fact).toMatchObject({
      admissionProof: "not-admitted",
      executionId: null,
      stopRequestedAt: null,
      requestedAt: before.updatedAt,
    });
    expect(getAgentTeamExecutionByTask(db, worker.id)).toBeNull();
    expect(
      db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      )?.input.cancellationIds,
    ).toEqual([fact.id]);
  });

  it.each([
    "dead-request",
    "dead-parent",
    "wrong-task-generation",
    "wrong-request-generation",
  ] as const)("does not reconstruct an observation with %s", (state) => {
    const { db, root, worker, bound } = cancellationWait(true, 3103);
    admitManaged(db, bound!.queue.id, 3104);
    eraseLegacyCancellationObservation(db, worker.id);
    if (state === "dead-request")
      cancelAgentTeamTaskTree(db, {
        taskId: root.task.id,
        expectedGeneration: 0,
      });
    if (state === "dead-parent")
      db.update(agentTeamTasks)
        .set({ status: "failed" })
        .where(eq(agentTeamTasks.id, root.task.id))
        .run();
    if (state === "wrong-task-generation")
      db.update(agentTeamTaskExecutions)
        .set({ taskGeneration: 1 })
        .where(eq(agentTeamTaskExecutions.id, bound!.execution.id))
        .run();
    if (state === "wrong-request-generation")
      db.update(agentTeamTaskExecutions)
        .set({ requestGeneration: 1 })
        .where(eq(agentTeamTaskExecutions.id, bound!.execution.id))
        .run();
    cancelAgentTeamTaskTree(db, { taskId: worker.id, expectedGeneration: 0 });
    expect(
      db
        .select()
        .from(agentTeamTaskCancellations)
        .where(eq(agentTeamTaskCancellations.taskId, worker.id))
        .all(),
    ).toEqual([]);
  });

  it("does not synthesize a business cancellation for a generation-zero provider cancellation", () => {
    const { db, worker, bound, yielded } = cancellationWait(true, 3110);
    const run = admitManaged(db, bound!.queue.id, 3111);
    db.transaction((tx) =>
      settleQueuedTaskRunsForTurnInTransaction(tx, {
        threadId: bound!.thread.id,
        turnId: run.turnId,
        source: run.source,
        state: "cancelled",
        failureReason: "Provider cancelled",
      }),
    );
    const report = db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: bound!.queue.id,
        requestId: run.requestId,
        turnId: run.turnId,
        source: run.source,
        terminalState: "cancelled",
        output: "Provider cancelled",
        outputEventSequence: null,
        outputTruncated: false,
      }),
    ).result!;
    db.transaction((tx) =>
      verifyAgentTeamResultInTransaction(tx, {
        resultId: report.id,
        verdict: "accepted",
        evidence: {
          summary: "Provider cancellation acknowledged",
          references: ["run:3111"],
        },
        verifier: { kind: "owner" },
      }),
    );
    expect(getAgentTeamTask(db, worker.id)).toMatchObject({
      status: "cancelled",
      generation: 0,
    });
    expect(
      cancelAgentTeamTaskTree(db, { taskId: worker.id, expectedGeneration: 0 })
        .cancellationIds,
    ).toEqual([]);
    expect(db.select().from(agentTeamTaskCancellations).all()).toEqual([]);
    expect(
      db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: yielded.input.id,
        }),
      )?.input.resultIds,
    ).toEqual([report.id]);
  });

  it("rolls a replay's new Stop capture and reconstructed observation back when the callback fails", () => {
    const { db, worker, bound } = cancellationWait(true, 3105);
    admitManaged(db, bound!.queue.id, 3106);
    const before = eraseLegacyCancellationObservation(db, worker.id);
    expect(() =>
      cancelAgentTeamTaskTree(db, {
        taskId: worker.id,
        expectedGeneration: 0,
        beforeCommit: () => {
          throw new Error("legacy callback rollback");
        },
      }),
    ).toThrow("legacy callback rollback");
    expect(getAgentTeamTask(db, worker.id)).toEqual(before);
    expect(getAgentTeamExecutionStop(db, bound!.execution.id)).toBeNull();
    expect(db.select().from(agentTeamTaskCancellations).all()).toEqual([]);
    expect(
      cancelAgentTeamTaskTree(db, { taskId: worker.id, expectedGeneration: 0 })
        .cancellationIds,
    ).toHaveLength(1);
  });

  it("preserves pre-cancel raw audit and original facts when repeated owner Stop repairs legacy delivery", () => {
    const { db, worker, bound, yielded } = cancellationWait(true, 3107);
    const report = finishManaged(
      db,
      bound!.queue.id,
      3108,
      "Original raw report",
    ).received.result!;
    const before = eraseLegacyCancellationObservation(db, worker.id);
    const repaired = cancelAgentTeamTaskTree(db, {
      taskId: worker.id,
      expectedGeneration: 1,
    });
    const fact = getAgentTeamTaskCancellation(
      db,
      repaired.cancellationIds[0]!,
    )!;
    settleCancellationStop(db, bound!.execution.id, "runtime-gone");
    const continuation = db.transaction((tx) =>
      enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: yielded.input.id,
      }),
    )!;
    expect(continuation.input.resultIds).toEqual([report.id]);
    expect(continuation.input.cancellationIds).toEqual([fact.id]);
    expect(getAgentTeamResultByInput(db, report.inputId)).toEqual(report);
    expect(getAgentTeamTask(db, worker.id)).toEqual(before);
    cancelAgentTeamTaskTree(db, { taskId: worker.id, expectedGeneration: 0 });
    expect(getAgentTeamTaskCancellation(db, fact.id)).toEqual(fact);
  });
});

it("finds only a sole first task execution and rejects ambiguous or unsupported attempt history", () => {
  const { db, origin } = setup();
  const root = accept(db, origin.id);
  expect(getAgentTeamExecutionByTask(db, root.task.id)).toBeNull();
  const bound = queueTask(db, root.task.id, origin.id);
  expect(getAgentTeamExecutionByTask(db, root.task.id)).toEqual(
    bound.execution,
  );
  db.insert(agentTeamTaskExecutions)
    .values({
      ...bound.execution,
      id: "legacy-second-execution",
      attempt: 2,
      threadId: "legacy-second-thread",
      queuedMessageId: "legacy-second-queue",
    })
    .run();
  expect(() => getAgentTeamExecutionByTask(db, root.task.id)).toThrow(
    "ambiguous execution history",
  );
  db.delete(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, bound.execution.id))
    .run();
  expect(() => getAgentTeamExecutionByTask(db, root.task.id)).toThrow(
    "ambiguous execution history",
  );
});

describe("delegation policy errors remain typed at the DAL boundary", () => {
  it.each([
    ["forbidden", "The parent role does not allow this delegation"],
    ["depth", "Delegation exceeds the team's depth limit"],
    ["permission", "Delegation cannot widen inherited permissions"],
    ["instruction-budget", "Application role prompt exceeds its UTF-16 budget"],
  ] as const)(
    "returns an invalid AgentTeamStateError for %s without reserving a child",
    (policy, message) => {
      const { db, origin } = setup();
      const draft = definition(2);
      const config = agentTeamDefinitionSchema.parse({
        ...draft,
        limits:
          policy === "depth" ? { ...draft.limits, maxDepth: 0 } : draft.limits,
        roles: draft.roles.map((role) => {
          if (policy === "permission")
            return {
              ...role,
              permissionMode:
                role.id === "lead"
                  ? "accept-edits"
                  : role.id === "worker"
                    ? "full"
                    : role.permissionMode,
            };
          if (policy === "instruction-budget")
            return {
              ...role,
              instructions: {
                ...role.instructions,
                systemPrompt:
                  role.id === "worker"
                    ? "s".repeat(20_000)
                    : role.instructions.systemPrompt,
                rules:
                  role.id === "lead" || role.id === "worker"
                    ? "r".repeat(10_000)
                    : role.instructions.rules,
              },
            };
          return role;
        }),
      });
      saveAgentTeamDefinition(db, { definition: config, expectedRevision: 1 });
      const root = accept(db, origin.id);
      let rejection: unknown;
      try {
        child(
          db,
          root.task.id,
          "invalid-policy",
          policy === "forbidden" ? "reviewer" : "worker",
        );
      } catch (error) {
        rejection = error;
      }
      expect(rejection).toBeInstanceOf(AgentTeamStateError);
      expect(rejection).toMatchObject({ code: "invalid", message });
      expect(db.select().from(agentTeamTasks).all()).toHaveLength(1);
    },
  );
});

function originPlacement(
  db: DbConnection,
  originThreadId: string,
  hostId = "placement-host",
) {
  const host = upsertHost(db, noopNotifier, { id: hostId, name: hostId });
  const environment = createEnvironment(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    hostId: host.id,
    path: "/placement/" + randomUUID(),
    status: "ready",
    providerOwnsPath: false,
  });
  db.update(threads)
    .set({ environmentId: environment.id })
    .where(eq(threads.id, originThreadId))
    .run();
  return { host, environment };
}

describe("immutable accepted origin placement", () => {
  it("captures environment and host atomically and preserves them with the accepted snapshot after config edits", () => {
    const { db, origin } = setup();
    const placement = originPlacement(db, origin.id);
    const first = accept(db, origin.id);
    expect(first.request).toMatchObject({
      originEnvironmentId: placement.environment.id,
      originHostId: placement.host.id,
    });
    saveAgentTeamDefinition(db, {
      definition: definition(2),
      expectedRevision: 1,
    });
    const replay = accept(db, origin.id);
    expect(replay.created).toBe(false);
    expect(replay.request).toEqual(first.request);
    expect(replay.task.id).toBe(first.task.id);
  });

  it.each(["environment", "host"] as const)(
    "rejects accepting the same identity after the origin %s moves",
    (kind) => {
      const { db, origin } = setup();
      const placement = originPlacement(db, origin.id);
      const first = accept(db, origin.id);
      if (kind === "environment")
        originPlacement(db, origin.id, placement.host.id);
      else {
        const next = upsertHost(db, noopNotifier, {
          id: "placement-other-host",
          name: "Other",
        });
        db.update(environments)
          .set({ hostId: next.id })
          .where(eq(environments.id, placement.environment.id))
          .run();
      }
      expect(() => accept(db, origin.id)).toThrow(
        "origin placement has changed",
      );
      expect(getAgentTeamRequest(db, first.request.id)).toEqual(first.request);
      expect(db.select().from(agentTeamTasks).all()).toHaveLength(1);
    },
  );

  it.each(["environment", "host"] as const)(
    "rejects a known-pin queued execution whose %s changes",
    (kind) => {
      const { db, origin } = setup();
      const placement = originPlacement(db, origin.id);
      const root = accept(db, origin.id);
      const bound = queueTask(db, root.task.id, origin.id);
      expect(
        db.transaction((tx) =>
          assertAgentTeamTaskQueueInTransaction(tx, bound.queue.id),
        )?.request.id,
      ).toBe(root.request.id);
      if (kind === "environment") {
        const next = createEnvironment(db, noopNotifier, {
          projectId: PERSONAL_PROJECT_ID,
          hostId: placement.host.id,
          path: "/elsewhere",
          status: "ready",
          providerOwnsPath: false,
        });
        db.update(threads)
          .set({ environmentId: next.id })
          .where(eq(threads.id, bound.thread.id))
          .run();
      } else {
        const next = upsertHost(db, noopNotifier, {
          id: "placement-queue-other-host",
          name: "Other",
        });
        db.update(environments)
          .set({ hostId: next.id })
          .where(eq(environments.id, placement.environment.id))
          .run();
      }
      expect(() =>
        db.transaction((tx) =>
          assertAgentTeamDispatchInTransaction(tx, {
            threadId: bound.thread.id,
            queuedMessageIds: [bound.queue.id],
          }),
        ),
      ).toThrow("accepted origin placement");
      expect(getAgentTeamExecutionByTask(db, root.task.id)).toEqual(
        bound.execution,
      );
    },
  );

  it.each(["environment", "host", "missing-environment"] as const)(
    "blocks runtime tools and current input when the admitted execution %s moves",
    (kind) => {
      const { db, origin } = setup();
      const placement = originPlacement(db, origin.id);
      const root = accept(db, origin.id);
      const bound = queueTask(db, root.task.id, origin.id);
      admitManaged(db, bound.queue.id, 700);
      expect(
        getAgentTeamRuntimeContext(db, bound.thread.id)?.execution.id,
      ).toBe(bound.execution.id);
      if (kind === "environment") {
        originPlacement(db, bound.thread.id, placement.host.id);
      } else if (kind === "host") {
        const next = upsertHost(db, noopNotifier, {
          id: "runtime-other-host",
          name: "Other runtime host",
        });
        db.update(environments)
          .set({ hostId: next.id })
          .where(eq(environments.id, placement.environment.id))
          .run();
      } else {
        db.delete(environments)
          .where(eq(environments.id, placement.environment.id))
          .run();
      }
      expect(() => getAgentTeamRuntimeContext(db, bound.thread.id)).toThrow(
        "accepted origin placement",
      );
      expect(getAgentTeamRequest(db, root.request.id)).toEqual(root.request);
      expect(getAgentTeamExecutionByTask(db, root.task.id)).toEqual(
        bound.execution,
      );
    },
  );

  it("keeps an existing execution in its accepted place when only the origin moves", () => {
    const { db, origin } = setup();
    const placement = originPlacement(db, origin.id);
    const root = accept(db, origin.id);
    const bound = queueTask(db, root.task.id, origin.id);
    originPlacement(db, origin.id, placement.host.id);
    expect(
      db.transaction((tx) =>
        assertAgentTeamTaskQueueInTransaction(tx, bound.queue.id),
      )?.execution.id,
    ).toBe(bound.execution.id);
    expect(getAgentTeamRequest(db, root.request.id)?.originEnvironmentId).toBe(
      placement.environment.id,
    );
    expect(getAgentTeamExecutionByTask(db, root.task.id)).toEqual(
      bound.execution,
    );
    expect(getAgentTeamRuntimeContext(db, bound.thread.id)?.execution.id).toBe(
      bound.execution.id,
    );
  });

  it("retains opaque pins after environment and host deletion and rejects half-pinned records", () => {
    const { db, origin } = setup();
    const placement = originPlacement(db, origin.id);
    const root = accept(db, origin.id);
    expect(() =>
      db
        .update(agentTeamRequests)
        .set({ originHostId: null })
        .where(eq(agentTeamRequests.id, root.request.id))
        .run(),
    ).toThrow();
    db.delete(environments)
      .where(eq(environments.id, placement.environment.id))
      .run();
    db.delete(hosts).where(eq(hosts.id, placement.host.id)).run();
    expect(getAgentTeamRequest(db, root.request.id)).toEqual(root.request);
    expect(() => accept(db, origin.id)).toThrow("origin placement has changed");
    expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("keeps unknown foundation pins unknown on replay after a place becomes available", () => {
    const { db, origin } = setup();
    const unknown = accept(db, origin.id);
    expect(unknown.request).toMatchObject({
      originEnvironmentId: null,
      originHostId: null,
    });
    const placement = originPlacement(db, origin.id);
    const replay = accept(db, origin.id);
    expect(replay.request).toEqual(unknown.request);
    const next = accept(db, origin.id, "new-explicit-placement");
    expect(next.request).toMatchObject({
      originEnvironmentId: placement.environment.id,
      originHostId: placement.host.id,
    });
    expect(getAgentTeamExecutionByTask(db, unknown.task.id)).toBeNull();
  });

  it("preserves placement on stopped-root replay without creating another root", () => {
    const { db, origin } = setup();
    const placement = originPlacement(db, origin.id);
    const root = accept(db, origin.id);
    cancelAgentTeamTaskTree(db, {
      taskId: root.task.id,
      expectedGeneration: 0,
    });
    const replay = accept(db, origin.id);
    expect(replay.request).toMatchObject({
      originEnvironmentId: placement.environment.id,
      originHostId: placement.host.id,
      status: "cancelled",
      generation: 1,
    });
    expect(replay.task.id).toBe(root.task.id);
    expect(() =>
      requireAgentTeamTaskExecutionContext(db, {
        taskId: root.task.id,
        taskGeneration: 0,
        requestGeneration: 0,
      }),
    ).toThrow("no longer available");
    expect(db.select().from(agentTeamTasks).all()).toHaveLength(1);
  });
});

it("upgrades populated 0178 requests with unknown pins without rewriting hashes, snapshots, executions, results or verifier evidence", () => {
  const { db, origin } = setup();
  const placement = originPlacement(db, origin.id);
  const root = accept(db, origin.id);
  const parent = queueTask(db, root.task.id, origin.id);
  const worker = child(db, root.task.id, "placement-upgrade-worker");
  const bound = queueTask(db, worker.id, parent.thread.id);
  const yielded = yieldManaged(db, parent.queue.id, [worker.id], 710);
  completeYield(db, yielded.run);
  const result = finishManaged(
    db,
    bound.queue.id,
    711,
    "Preserved legacy report",
  ).received.result!;
  const continuation = db.transaction((tx) =>
    enqueueAgentTeamContinuationInTransaction(tx, {
      yieldInputId: yielded.input.id,
    }),
  )!;
  admitManaged(db, continuation.input.queuedMessageId, 712);
  db.transaction((tx) =>
    verifyAgentTeamResultInTransaction(tx, {
      resultId: result.id,
      verdict: "accepted",
      evidence: {
        summary: "Checked before placement upgrade",
        references: ["event:711"],
      },
      verifier: { kind: "managed-input", inputId: continuation.input.id },
    }),
  );
  const requestsBefore = db.select().from(agentTeamRequests).all();
  const tasksBefore = db.select().from(agentTeamTasks).all();
  const executionsBefore = db.select().from(agentTeamTaskExecutions).all();
  const inputsBefore = db.select().from(agentTeamManagedInputs).all();
  const resultsBefore = db.select().from(agentTeamTaskResults).all();
  const runsBefore = db.select().from(queuedTaskRuns).all();
  const queuesBefore = db.select().from(queuedThreadMessages).all();
  dropProviderAccountBindingSchema(db);
  db.$client.exec("DROP TABLE agent_team_origin_deliveries");
  db.$client.exec(
    readFileSync(
      new URL("./fixtures/0178_agent_team_requests.sql", import.meta.url),
      "utf8",
    ),
  );
  expect(
    db.$client
      .prepare("SELECT COUNT(*) AS count FROM agent_team_requests")
      .get(),
  ).toEqual({ count: 1 });
  expect(() =>
    db.$client.prepare("SELECT origin_environment_id FROM agent_team_requests"),
  ).toThrow();
  const migration = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
  }).find((entry) =>
    entry.sql.some((statement) =>
      statement.includes("agent_team_requests_origin_placement_check"),
    ),
  );
  if (!migration) throw new Error("Origin placement migration not found");
  db.$client
    .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
    .run(migration.folderMillis);
  migrate(db);
  migrate(db);
  expect(db.select().from(agentTeamRequests).all()).toEqual(
    requestsBefore.map((request) => ({
      ...request,
      permissionCeiling: null,
      originEnvironmentId: null,
      originHostId: null,
      roleAccountBindings: null,
    })),
  );
  expect(db.select().from(agentTeamTasks).all()).toEqual(tasksBefore);
  expect(db.select().from(agentTeamTaskExecutions).all()).toEqual(
    executionsBefore,
  );
  expect(db.select().from(agentTeamManagedInputs).all()).toEqual(inputsBefore);
  expect(db.select().from(agentTeamTaskResults).all()).toEqual(resultsBefore);
  expect(db.select().from(queuedTaskRuns).all()).toEqual(runsBefore);
  expect(db.select().from(queuedThreadMessages).all()).toEqual(queuesBefore);
  expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(
    getAgentTeamRuntimeContext(db, parent.thread.id)?.request,
  ).toMatchObject({
    originEnvironmentId: null,
    originHostId: null,
  });
  originPlacement(db, origin.id, placement.host.id);
  const replay = accept(db, origin.id);
  expect(replay.created).toBe(false);
  expect(replay.request).toMatchObject({
    originEnvironmentId: null,
    originHostId: null,
    payloadHash: root.request.payloadHash,
    snapshot: root.request.snapshot,
  });
  expect(replay.task.id).toBe(root.task.id);
  expect(db.select().from(agentTeamTaskExecutions).all()).toEqual(
    executionsBefore,
  );
});
