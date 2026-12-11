import { dropAgentTeamChatLaunchSchema, providerAccountBindingHistoricalRow } from "./helpers/rewind.js";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate as drizzleMigrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PERSONAL_PROJECT_ID, agentTeamDefinitionSchema } from "@bb/domain";
import {
  reserveProviderThreadMessageMutationInTransaction,
  holdAgentTeamGraphDecisionCapacityInTransaction,
  listAgentTeamChatCapacityReservations,
  listAgentTeamGraphCapacityReservations,
  requireAgentTeamGraphDecisionForMaterializationInTransaction,
  reserveAgentTeamGraphBootstrapDecisionInTransaction,
  agentTeamGraphDecisions,
  assertAgentTeamDispatchInTransaction,
  createQueuedThreadMessageInTransaction,
  deleteThread,
  deleteThreadPurgeBatch,
  enqueueAgentTeamTaskInTransaction,
  holdQueuedThreadMessageForEdit,
  nextThreadPurge,
  releaseQueuedThreadMessageEditHold,
  reorderQueuedThreadMessage,
  requestThreadPurge,
  reserveAgentTeamChildTaskInTransaction,
  setQueuedThreadMessageGroupBoundary,
  setThreadExecutionOverride,
  updateQueuedThreadMessage,
  updateThread,
  createConnection,
  migrate,
  AgentTeamStateError,
  acceptAgentTeamRequestInTransaction,
  agentTeamGraphScopes,
  agentTeamTaskExecutions,
  agentTeamTasks,
  cancelAgentTeamTaskTreeInTransaction,
  captureProviderAccountBindingInTransaction,
  closeCancelledAgentTeamGraphScopeInTransaction,
  createThread,
  environments,
  fenceCancelledAgentTeamGraphScopeInTransaction,
  getAgentTeamExecutionByThread,
  getAgentTeamGraphScope,
  getManagedAgentTeamThreadOwner,
  getThread,
  getThreadProviderAccountBinding,
  hosts,
  noopNotifier,
  queuedThreadMessages,
  registerAgentTeamGraphScopeInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
  type DbConnection,
  type DbTransaction,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";

const directories: string[] = [];
const opened: DbConnection[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function fixture(mode: "manual" | "graph" = "graph") {
  const db = createMigratedConnection();
  opened.push(db);
  db.insert(hosts)
    .values({
      id: "host",
      name: "host",
      type: "persistent",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  db.insert(environments)
    .values({
      id: "env",
      projectId: PERSONAL_PROJECT_ID,
      hostId: "host",
      status: "ready",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  const account = db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: "host",
      providerId: "codex",
      identity: {
        evidenceVersion: 1,
        routeMode: "nativeDirect",
        assurance: "ephemeral-auth-owner-v1",
        profile: { kind: "current", fingerprint: "a".repeat(64) },
        account: { id: "graph-account", userId: "user" },
      },
    }),
  ).binding;
  const role = (id: string, kind: "orchestrator" | "worker") => ({
    id,
    name: id,
    kind,
    providerId: "codex",
    model: "frozen-model",
    reasoningLevel: "high",
    permissionMode: "full",
    accountBindingId: account.id,
    instructions: {
      systemPrompt: id + " instructions",
      rules: "",
      revision: 0,
    },
    delegation: {
      enabled: false,
      allowedRoleIds: [],
      maxChildren: 0,
      maxConcurrentChildren: 0,
    },
  });
  const definition = agentTeamDefinitionSchema.parse({
    id: "graph",
    name: "Graph",
    projectId: PERSONAL_PROJECT_ID,
    revision: 1,
    entryRoleId: "chief",
    instructions: { rules: "team rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 4, maxDepth: 1 },
    roles: [role("chief", "orchestrator"), role("stage", "worker")],
    edges: [],
    execution: {
      mode: "graph-v1",
      graph: {
        version: 1,
        entryNodeId: "entry",
        nodes: [{ id: "entry", roleId: "stage" }],
        edges: [],
        joins: [],
        fanout: "all-matching-edges",
        limits: {
          maxConcurrentStages: 1,
          maxTransitions: 2,
          maxVisitsPerNode: 2,
          maxTraversalsPerEdge: 2,
          maxReworksPerBranch: 0,
          maxControlTurns: 4,
          deadlineMs: 60000,
        },
      },
    },
  });
  const selectedDefinition =
    mode === "manual"
      ? agentTeamDefinitionSchema.parse(
          Object.fromEntries(
            Object.entries(definition).filter(([key]) => key !== "execution"),
          ),
        )
      : definition;
  saveAgentTeamDefinition(db, {
    definition: selectedDefinition,
    expectedRevision: null,
  });
  setProjectAgentTeam(db, {
    projectId: PERSONAL_PROJECT_ID,
    teamId: definition.id,
    expectedRevision: null,
  });
  const origin = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "env",
    providerId: "codex",
    status: "idle",
  });
  function accept(key = "one") {
    return db.transaction((tx) =>
      acceptAgentTeamRequestInTransaction(tx, {
        projectId: PERSONAL_PROJECT_ID,
        originThreadId: origin.id,
        originRequestId: key,
        idempotencyKey: key,
        input: [
          { type: "text", text: "Run actual frozen graph input", mentions: [] },
        ],
        permissionCeiling: "full",
      }),
    );
  }
  const accepted = accept();
  function register(tx: DbTransaction, controlThreadId: string) {
    return registerAgentTeamGraphScopeInTransaction(tx, {
      requestId: accepted.request.id,
      requestGeneration: accepted.request.generation,
      ownerTaskId: accepted.task.id,
      ownerGeneration: accepted.task.generation,
      controlThreadId,
      now: Date.now(),
    });
  }
  function control() {
    let scopeId = "";
    const thread = createThread(db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "env",
      providerId: "codex",
      status: "pending",
      parentThreadId: origin.id,
      beforeCommit: ({ tx, threadId }) => {
        scopeId = register(tx, threadId).scope.id;
      },
    });
    return { thread, scope: getAgentTeamGraphScope(db, scopeId)! };
  }
  return {
    db,
    account,
    definition: selectedDefinition,
    origin,
    accepted,
    accept,
    register,
    control,
  };
}

describe("agent team graph ownership foundations", () => {
  it("atomically registers a parked control with frozen account and no provider execution/input", () => {
    const f = fixture();
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(1);
    expect(f.db.select().from(queuedThreadMessages).all()).toEqual([]);
    const { thread, scope } = f.control();
    expect(scope).toMatchObject({
      phase: "parked",
      requestGeneration: 0,
      ownerGeneration: 0,
      waitEpoch: 0,
      cancelEpoch: 0,
      controlThreadId: thread.id,
      originEnvironmentId: "env",
      originHostId: "host",
    });
    expect(getThread(f.db, thread.id)).toMatchObject({
      status: "pending",
      modelOverride: "frozen-model",
      reasoningLevelOverride: "high",
      lifecycleOwnerThreadId: f.origin.id,
      providerSessionId: null,
    });
    expect(getThreadProviderAccountBinding(f.db, thread.id)).toMatchObject({
      bindingId: f.account.id,
    });
    expect(getAgentTeamExecutionByThread(f.db, thread.id)).toBeNull();
    expect(getManagedAgentTeamThreadOwner(f.db, thread.id)).toMatchObject({
      kind: "graph-control",
      scope: { id: scope.id },
      request: { id: f.accepted.request.id },
      task: { id: f.accepted.task.id },
      execution: null,
    });
    expect(f.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
    expect(f.db.select().from(queuedThreadMessages).all()).toEqual([]);
    expect(f.db.transaction((tx) => f.register(tx, thread.id))).toMatchObject({
      created: false,
      scope: { id: scope.id },
    });
    expect(getManagedAgentTeamThreadOwner(f.db, f.origin.id)).toBeNull();
    expect(f.db.$client.pragma("foreign_key_check")).toEqual([]);
  });
  it("rolls back control creation and account ownership when its beforeCommit fails", () => {
    const f = fixture();
    const before = f.db.select().from(threads).all();
    expect(() =>
      createThread(f.db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        environmentId: "env",
        providerId: "codex",
        status: "pending",
        parentThreadId: f.origin.id,
        beforeCommit: ({ tx, threadId }) => {
          f.register(tx, threadId);
          throw new Error("rollback");
        },
      }),
    ).toThrow("rollback");
    expect(f.db.select().from(threads).all()).toEqual(before);
    expect(f.db.select().from(agentTeamGraphScopes).all()).toEqual([]);
  });
  it("rejects a second control identity for the same accepted owner without exposing a row", () => {
    const f = fixture();
    const first = f.control();
    expect(() => f.control()).toThrow(AgentTeamStateError);
    expect(
      f.db
        .select()
        .from(threads)
        .all()
        .map((row) => row.id)
        .sort(),
    ).toEqual([f.origin.id, first.thread.id].sort());
    expect(f.db.select().from(agentTeamGraphScopes).all()).toHaveLength(1);
  });
  it.each([
    "parentThreadId",
    "sourceThreadId",
    "lifecycleOwnerThreadId",
  ] as const)(
    "rejects registration after an ordinary child already references its %s",
    (key) => {
      const f = fixture();
      const candidate = createThread(f.db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        environmentId: "env",
        providerId: "codex",
        status: "pending",
        parentThreadId: f.origin.id,
      });
      createThread(f.db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
        status: "pending",
        [key]: candidate.id,
      });
      expect(() =>
        f.db.transaction((tx) => f.register(tx, candidate.id)),
      ).toThrow("incoming lineage");
      expect(getManagedAgentTeamThreadOwner(f.db, candidate.id)).toBeNull();
      expect(getThreadProviderAccountBinding(f.db, candidate.id)).toBeNull();
    },
  );
  it("fails closed when a foreign request's real task is substituted for the owner", () => {
    const f = fixture();
    const { thread, scope } = f.control();
    const other = f.accept("other");
    f.db
      .update(agentTeamGraphScopes)
      .set({ ownerTaskId: other.task.id })
      .where(eq(agentTeamGraphScopes.id, scope.id))
      .run();
    expect(() => getManagedAgentTeamThreadOwner(f.db, thread.id)).toThrow(
      "another request",
    );
    expect(getAgentTeamExecutionByThread(f.db, thread.id)).toBeNull();
  });
  it("requires actual task cancellation, closes from not-admitted proof and retains ownership", () => {
    const f = fixture();
    const { thread, scope } = f.control();
    expect(() =>
      f.db.transaction((tx) =>
        fenceCancelledAgentTeamGraphScopeInTransaction(tx, {
          scopeId: scope.id,
          now: Date.now(),
        }),
      ),
    ).toThrow("exact task/request fence");
    f.db.transaction((tx) =>
      cancelAgentTeamTaskTreeInTransaction(tx, {
        taskId: f.accepted.task.id,
        expectedGeneration: 0,
        beforeCommit: () => {
          fenceCancelledAgentTeamGraphScopeInTransaction(tx, {
            scopeId: scope.id,
            now: Date.now(),
          });
        },
      }),
    );
    const closed = f.db.transaction((tx) =>
      closeCancelledAgentTeamGraphScopeInTransaction(tx, {
        scopeId: scope.id,
        now: Date.now(),
      }),
    );
    expect(closed).toMatchObject({
      kind: "closed",
      created: true,
      scope: { phase: "closed", cancelEpoch: 1 },
    });
    expect(getManagedAgentTeamThreadOwner(f.db, thread.id)).toMatchObject({
      kind: "graph-control",
      scope: { id: scope.id, phase: "closed", ownerGeneration: 0 },
      request: { generation: 1, status: "cancelled" },
      task: { generation: 1, status: "cancelled" },
      execution: null,
    });
    expect(
      f.db.transaction((tx) =>
        closeCancelledAgentTeamGraphScopeInTransaction(tx, {
          scopeId: scope.id,
          now: Date.now(),
        }),
      ),
    ).toMatchObject({ kind: "closed", created: false });
    expect(f.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
    expect(f.db.$client.pragma("foreign_key_check")).toEqual([]);
  });
});

it("does not claim a pristine-looking thread with a real pending provider mutation receipt", () => {
  const f = fixture();
  const candidate = createThread(f.db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "env",
    providerId: "codex",
    status: "pending",
    parentThreadId: f.origin.id,
  });
  const now = Date.now();
  expect(
    f.db.transaction((tx) =>
      reserveProviderThreadMessageMutationInTransaction(tx, {
        operation: "send",
        projectId: PERSONAL_PROJECT_ID,
        originThreadId: candidate.id,
        clientMessageId: "native_message",
        clientMutationId: "native_mutation",
        requestIdentity: { input: "accepted before ownership" },
        now,
        leaseUntil: now + 60000,
      }),
    ).kind,
  ).toBe("reserved");
  expect(() => f.db.transaction((tx) => f.register(tx, candidate.id))).toThrow(
    "accepted input",
  );
  expect(getManagedAgentTeamThreadOwner(f.db, candidate.id)).toBeNull();
  expect(getThreadProviderAccountBinding(f.db, candidate.id)).toBeNull();
});

it("refuses graph control registration without explicit role accounts", () => {
  const f = fixture();
  saveAgentTeamDefinition(f.db, {
    definition: {
      ...f.definition,
      revision: 2,
      roles: f.definition.roles.map((role) => ({
        ...role,
        accountBindingId: null,
      })),
    },
    expectedRevision: 1,
  });
  const accepted = f.accept("unbound");
  expect(() =>
    createThread(f.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "env",
      providerId: "codex",
      status: "pending",
      parentThreadId: f.origin.id,
      beforeCommit: ({ tx, threadId }) => {
        registerAgentTeamGraphScopeInTransaction(tx, {
          requestId: accepted.request.id,
          requestGeneration: 0,
          ownerTaskId: accepted.task.id,
          ownerGeneration: 0,
          controlThreadId: threadId,
          now: Date.now(),
        });
      },
    }),
  ).toThrow("explicit frozen role accounts");
  expect(f.db.select().from(agentTeamGraphScopes).all()).toEqual([]);
});

describe("agent team graph generic mutation fences", () => {
  it("rejects manual reserve/enqueue and bare native dispatch without creating any execution", () => {
    const f = fixture();
    const { thread } = f.control();
    expect(() =>
      f.db.transaction((tx) =>
        reserveAgentTeamChildTaskInTransaction(tx, {
          parentTaskId: f.accepted.task.id,
          parentGeneration: 0,
          requestGeneration: 0,
          delegationKey: "generic",
          roleId: "stage",
          prompt: "Generic delegation",
        }),
      ),
    ).toThrow("persisted graph decision");
    expect(() =>
      f.db.transaction((tx) =>
        enqueueAgentTeamTaskInTransaction(tx, {
          taskId: f.accepted.task.id,
          taskGeneration: 0,
          requestGeneration: 0,
          threadId: thread.id,
        }),
      ),
    ).toThrow("persisted graph decision");
    expect(() =>
      f.db.transaction((tx) =>
        assertAgentTeamDispatchInTransaction(tx, {
          threadId: thread.id,
          queuedMessageIds: [],
        }),
      ),
    ).toThrow("persisted graph decision");
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(1);
    expect(f.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
    expect(f.db.select().from(queuedThreadMessages).all()).toEqual([]);
  });
  it("rejects generic queue creation and mutators at the final transaction fence", () => {
    const f = fixture();
    const { thread } = f.control();
    expect(() =>
      f.db.transaction((tx) =>
        createQueuedThreadMessageInTransaction(tx, {
          threadId: thread.id,
          providerId: "codex",
          providerSessionId: null,
          providerSwitchPolicy: "manual",
          dependsOnQueuedMessageIds: [],
          content: [{ type: "text", text: "arbitrary", mentions: [] }],
          model: "frozen-model",
          reasoningLevel: "high",
          permissionMode: "full",
          serviceTier: "standard",
          waitingOn: null,
          sendAt: null,
          payload: { kind: "inline" },
          systemNotice: null,
        }),
      ),
    ).toThrow(AgentTeamStateError);
    const actions = [
      () =>
        updateQueuedThreadMessage(f.db, noopNotifier, {
          id: "unowned",
          threadId: thread.id,
          expectedUpdatedAt: 0,
          dependsOnQueuedMessageIds: null,
          content: null,
          execution: null,
          reschedule: null,
        }),
      () =>
        holdQueuedThreadMessageForEdit(f.db, {
          id: "unowned",
          threadId: thread.id,
          heldUntil: Date.now() + 1000,
        }),
      () =>
        releaseQueuedThreadMessageEditHold(f.db, {
          id: "unowned",
          threadId: thread.id,
        }),
      () =>
        reorderQueuedThreadMessage({
          db: f.db,
          notifier: noopNotifier,
          queuedMessageId: "unowned",
          threadId: thread.id,
          nextQueuedMessageId: null,
          previousQueuedMessageId: null,
        }),
      () =>
        setQueuedThreadMessageGroupBoundary({
          db: f.db,
          notifier: noopNotifier,
          threadId: thread.id,
          groupBoundaryQueuedMessageId: "unowned",
          expectedGroupedPrefixQueuedMessageIds: [],
        }),
    ];
    for (const action of actions) expect(action).toThrow(AgentTeamStateError);
    expect(f.db.select().from(queuedThreadMessages).all()).toEqual([]);
  });
  it.each([
    "parentThreadId",
    "sourceThreadId",
    "lifecycleOwnerThreadId",
  ] as const)("rejects generic child %s after registration", (key) => {
    const f = fixture();
    const { thread } = f.control();
    expect(() =>
      createThread(f.db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
        [key]: thread.id,
      }),
    ).toThrow(AgentTeamStateError);
    expect(f.db.select().from(threads).all()).toHaveLength(2);
  });
  it("rejects generic model, metadata and parent writes after registration", () => {
    const f = fixture();
    const { thread } = f.control();
    expect(() =>
      setThreadExecutionOverride(f.db, {
        threadId: thread.id,
        modelOverride: "substituted",
      }),
    ).toThrow(AgentTeamStateError);
    expect(() =>
      updateThread(f.db, noopNotifier, thread.id, { environmentId: null }),
    ).toThrow(AgentTeamStateError);
    expect(() =>
      updateThread(f.db, noopNotifier, f.origin.id, {
        parentThreadId: thread.id,
      }),
    ).toThrow(AgentTeamStateError);
    expect(getThread(f.db, thread.id)).toMatchObject({
      modelOverride: "frozen-model",
      environmentId: "env",
      parentThreadId: f.origin.id,
    });
    expect(getThread(f.db, f.origin.id)?.parentThreadId).toBeNull();
  });
  it("protects open control proof in candidate selection and atomic purge and permits deletion only after actual closure", () => {
    const f = fixture();
    const { thread, scope } = f.control();
    requestThreadPurge(f.db, { threadId: thread.id, now: Date.now() });
    expect(nextThreadPurge(f.db, { excludedThreadIds: new Set() })).toBeNull();
    expect(
      f.db.transaction((tx) =>
        deleteThreadPurgeBatch(tx, {
          threadId: thread.id,
          maxEventBytes: 1000,
          maxEventRows: 10,
          maxRows: 10,
        }),
      ),
    ).toBe(0);
    expect(deleteThread(f.db, noopNotifier, thread.id)).toBe(false);
    expect(getManagedAgentTeamThreadOwner(f.db, thread.id)?.kind).toBe(
      "graph-control",
    );
    f.db.transaction((tx) =>
      cancelAgentTeamTaskTreeInTransaction(tx, {
        taskId: f.accepted.task.id,
        expectedGeneration: 0,
      }),
    );
    expect(
      f.db.transaction((tx) =>
        closeCancelledAgentTeamGraphScopeInTransaction(tx, {
          scopeId: scope.id,
          now: Date.now(),
        }),
      ).kind,
    ).toBe("closed");
    expect(nextThreadPurge(f.db, { excludedThreadIds: new Set() })).toBe(
      thread.id,
    );
    expect(deleteThread(f.db, noopNotifier, thread.id)).toBe(true);
    expect(getManagedAgentTeamThreadOwner(f.db, thread.id)).toBeNull();
    expect(f.db.$client.pragma("foreign_key_check")).toEqual([]);
  });
});

describe("agent team graph prospective capacity", () => {
  it("reserves one actual stage task idempotently and counts only its exact held prospective thread", () => {
    const f = fixture();
    const { scope, thread } = f.control();
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
    const reserved = f.db.transaction((tx) =>
      reserveAgentTeamGraphBootstrapDecisionInTransaction(tx, {
        scopeId: scope.id,
        now: Date.now(),
      }),
    );
    expect(reserved).toMatchObject({
      created: true,
      decision: {
        kind: "bootstrap",
        targetKind: "stage",
        capacityState: "dormant",
        state: "reserved",
        targetRoleId: "stage",
        targetNodeId: "entry",
      },
      task: {
        parentTaskId: f.accepted.task.id,
        depth: 1,
        roleId: "stage",
        status: "accepted",
        permissionCeiling: "full",
      },
    });
    expect(getThread(f.db, reserved.decision.targetThreadId)).toBeNull();
    expect(reserved.decision.targetThreadId).not.toBe(thread.id);
    expect(reserved.decision.targetThreadId).not.toBe(f.origin.id);
    expect(listAgentTeamGraphCapacityReservations(f.db)).toEqual([]);
    const replay = f.db.transaction((tx) =>
      reserveAgentTeamGraphBootstrapDecisionInTransaction(tx, {
        scopeId: scope.id,
        now: Date.now(),
      }),
    );
    expect(replay).toMatchObject({
      created: false,
      decision: { id: reserved.decision.id },
      task: { id: reserved.task.id },
    });
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
    expect(f.db.select().from(agentTeamGraphDecisions).all()).toHaveLength(1);
    expect(
      f.db.transaction((tx) =>
        holdAgentTeamGraphDecisionCapacityInTransaction(tx, {
          decisionId: reserved.decision.id,
          now: Date.now(),
        }),
      ).created,
    ).toBe(true);
    expect(
      f.db.transaction((tx) =>
        holdAgentTeamGraphDecisionCapacityInTransaction(tx, {
          decisionId: reserved.decision.id,
          now: Date.now(),
        }),
      ).created,
    ).toBe(false);
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([
      { id: reserved.decision.targetThreadId, hostId: "host" },
    ]);
    expect(f.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
    expect(f.db.select().from(queuedThreadMessages).all()).toEqual([]);
    expect(getAgentTeamExecutionByThread(f.db, thread.id)).toBeNull();
    f.db.transaction((tx) =>
      cancelAgentTeamTaskTreeInTransaction(tx, {
        taskId: f.accepted.task.id,
        expectedGeneration: 0,
        beforeCommit: () => {
          fenceCancelledAgentTeamGraphScopeInTransaction(tx, {
            scopeId: scope.id,
            now: Date.now(),
          });
        },
      }),
    );
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
    expect(f.db.select().from(agentTeamGraphDecisions).get()).toMatchObject({
      state: "cancelled",
      capacityState: "released",
    });
    expect(() =>
      f.db.transaction((tx) =>
        holdAgentTeamGraphDecisionCapacityInTransaction(tx, {
          decisionId: reserved.decision.id,
          now: Date.now(),
        }),
      ),
    ).toThrow(AgentTeamStateError);
    expect(
      f.db.transaction((tx) =>
        closeCancelledAgentTeamGraphScopeInTransaction(tx, {
          scopeId: scope.id,
          now: Date.now(),
        }),
      ),
    ).toMatchObject({ kind: "closed" });
  });
  it("revalidates exact source hash before a reservation can consume capacity", () => {
    const f = fixture();
    const { scope } = f.control();
    const reserved = f.db.transaction((tx) =>
      reserveAgentTeamGraphBootstrapDecisionInTransaction(tx, {
        scopeId: scope.id,
        now: Date.now(),
      }),
    );
    f.db
      .update(agentTeamGraphDecisions)
      .set({ sourceHash: "0".repeat(64) })
      .where(eq(agentTeamGraphDecisions.id, reserved.decision.id))
      .run();
    expect(() =>
      f.db.transaction((tx) =>
        holdAgentTeamGraphDecisionCapacityInTransaction(tx, {
          decisionId: reserved.decision.id,
          now: Date.now(),
        }),
      ),
    ).toThrow("frozen source or target");
    expect(() =>
      f.db.transaction((tx) =>
        requireAgentTeamGraphDecisionForMaterializationInTransaction(tx, {
          decisionId: reserved.decision.id,
          now: Date.now(),
        }),
      ),
    ).toThrow(AgentTeamStateError);
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
  });
  it("invalidates an already held prospective reservation on generation change without falling back to its chief or origin", () => {
    const f = fixture();
    const { scope } = f.control();
    const reserved = f.db.transaction((tx) =>
      reserveAgentTeamGraphBootstrapDecisionInTransaction(tx, {
        scopeId: scope.id,
        now: Date.now(),
      }),
    );
    f.db.transaction((tx) =>
      holdAgentTeamGraphDecisionCapacityInTransaction(tx, {
        decisionId: reserved.decision.id,
        now: Date.now(),
      }),
    );
    f.db.transaction((tx) =>
      cancelAgentTeamTaskTreeInTransaction(tx, {
        taskId: f.accepted.task.id,
        expectedGeneration: 0,
      }),
    );
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
    expect(() =>
      f.db.transaction((tx) =>
        requireAgentTeamGraphDecisionForMaterializationInTransaction(tx, {
          decisionId: reserved.decision.id,
          now: Date.now(),
        }),
      ),
    ).toThrow("no longer accepts work");
  });
});

it.each([false, true])(
  "refuses historical rewind of actual populated graph ownership (decision=%s) before changing schema, ledger or owner data",
  (withDecision) => {
    const f = fixture();
    const { scope, thread } = f.control();
    if (withDecision)
      f.db.transaction((tx) =>
        reserveAgentTeamGraphBootstrapDecisionInTransaction(tx, {
          scopeId: scope.id,
          now: Date.now(),
        }),
      );
    const decisions = f.db.select().from(agentTeamGraphDecisions).all();
    const tasks = f.db.select().from(agentTeamTasks).all();
    const schema = () =>
      f.db.$client
        .prepare(
          "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
        )
        .all();
    const ledger = () =>
      f.db.$client
        .prepare("SELECT * FROM __drizzle_migrations ORDER BY id")
        .all();
    const beforeSchema = schema();
    const beforeLedger = ledger();
    const beforeOwner = getManagedAgentTeamThreadOwner(f.db, thread.id);
    const beforeThread = getThread(f.db, thread.id);
    const beforeBinding = getThreadProviderAccountBinding(f.db, thread.id);
    expect(() => dropAgentTeamChatLaunchSchema(f.db)).toThrow(
      "populated graph ownership or decisions",
    );
    expect(schema()).toEqual(beforeSchema);
    expect(ledger()).toEqual(beforeLedger);
    expect(getAgentTeamGraphScope(f.db, scope.id)).toEqual(scope);
    expect(getManagedAgentTeamThreadOwner(f.db, thread.id)).toEqual(
      beforeOwner,
    );
    expect(getThread(f.db, thread.id)).toEqual(beforeThread);
    expect(getThreadProviderAccountBinding(f.db, thread.id)).toEqual(
      beforeBinding,
    );
    expect(f.db.select().from(agentTeamGraphDecisions).all()).toEqual(
      decisions,
    );
    expect(f.db.select().from(agentTeamTasks).all()).toEqual(tasks);
    expect(f.db.$client.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(f.db.$client.pragma("foreign_key_check")).toEqual([]);
  },
);

it.each([189, 190, 191])(
  "upgrades populated historical %s rows to 0193 preserving graph1 and manual snapshot/reservation bytes on reopen",
  (version) => {
    const f = fixture(version >= 190 ? "graph" : "manual");
    if (version >= 190) {
      const { scope } = f.control();
      f.db.transaction((tx) =>
        reserveAgentTeamGraphBootstrapDecisionInTransaction(tx, {
          scopeId: scope.id,
          now: Date.now(),
        }),
      );
      const manual = agentTeamDefinitionSchema.parse(
        Object.fromEntries(
          Object.entries({ ...f.definition, id: "historical-manual" }).filter(
            ([key]) => key !== "execution",
          ),
        ),
      );
      saveAgentTeamDefinition(f.db, {
        definition: manual,
        expectedRevision: null,
      });
      setProjectAgentTeam(f.db, {
        projectId: PERSONAL_PROJECT_ID,
        teamId: manual.id,
        expectedRevision: 1,
      });
      f.accept("manual-preserved");
    }
    const now = Date.now();
    f.db.transaction((tx) =>
      reserveProviderThreadMessageMutationInTransaction(tx, {
        operation: "send",
        projectId: PERSONAL_PROJECT_ID,
        originThreadId: f.origin.id,
        clientMessageId: "historical_native_message",
        clientMutationId: "historical_native_mutation",
        requestIdentity: { input: "actual reserved native input" },
        now,
        leaseUntil: now + 60000,
      }),
    );
    const tables = [
      "hosts",
      "environments",
      "threads",
      "provider_account_bindings",
      "thread_provider_account_bindings",
      "agent_teams",
      "project_agent_team_bindings",
      "agent_team_requests",
      "agent_team_tasks",
      "thread_message_mutations",
      ...(version >= 190
        ? ["agent_team_graph_scopes", "agent_team_graph_decisions"]
        : []),
    ];
    const introduced: Record<string, string[]> =
      version === 191
        ? {}
        : {
            agent_team_requests: ["permission_ceiling"],
            agent_team_graph_scopes: [
              "compiler_version",
              "compiled_plan_hash",
              "current_control_input_id",
            ],
            agent_team_graph_decisions: [
              "source_input_id",
              "target_queued_message_id",
            ],
          };
    if (
      f.db.$client
        .prepare(
          "SELECT name FROM pragma_table_info('agent_team_graph_decisions') WHERE name='review_rework_disposition'",
        )
        .get() !== undefined
    )
      introduced.agent_team_graph_decisions = [
        ...(introduced.agent_team_graph_decisions ?? []),
        "review_rework_disposition",
      ];
    if (
      f.db.$client
        .prepare(
          "SELECT name FROM pragma_table_info('agent_team_graph_decisions') WHERE name='review_accepted_outcome_disposition'",
        )
        .get() !== undefined
    )
      introduced.agent_team_graph_decisions = [
        ...(introduced.agent_team_graph_decisions ?? []),
        "review_accepted_outcome_disposition",
      ];
    for (const [table, columns] of Object.entries({
      agent_team_requests: ["workspace_snapshot"],
      agent_team_graph_scopes: ["fanout_state", "region_state"],
      agent_team_graph_decisions: [
        "review_fanout_disposition",
        "branch_root_decision_id",
        "branch_provenance",
        "branch_state",
        "ready_ordinal",
        "admission_lease",
      ],
    }))
      introduced[table] = [
        ...(introduced[table] ?? []),
        ...columns.filter(
          (column) =>
            f.db.$client
              .prepare(
                `SELECT name FROM pragma_table_info('${table}') WHERE name=?`,
              )
              .get(column) !== undefined,
        ),
      ];
    const before = Object.fromEntries(
      tables.map((table) => [
        table,
        f.db.$client
          .prepare<[], Record<string, string | number | null>>(
            `SELECT * FROM "${table}" ORDER BY rowid`,
          )
          .all()
          .map((row) =>
            Object.fromEntries(
              Object.entries(row).filter(
                ([column]) => !introduced[table]?.includes(column),
              ),
            ),
          ),
      ]),
    );
    const directory = mkdtempSync(join(tmpdir(), "m4-upgrade-0191-"));
    directories.push(directory);
    const historical = join(directory, "migrations");
    mkdirSync(join(historical, "meta"), { recursive: true });
    const current = fileURLToPath(new URL("../drizzle", import.meta.url));
    const journal = JSON.parse(
      readFileSync(join(current, "meta/_journal.json"), "utf8"),
    );
    journal.entries = journal.entries.filter(
      (entry: { idx: number }) => entry.idx <= version,
    );
    for (const entry of journal.entries)
      copyFileSync(
        join(current, entry.tag + ".sql"),
        join(historical, entry.tag + ".sql"),
      );
    writeFileSync(
      join(historical, "meta/_journal.json"),
      JSON.stringify(journal),
    );
    const database = join(directory, "database.sqlite");
    const old = createConnection(database);
    try {
      old.$client.exec(
        "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL)",
      );
      old.$client.pragma("foreign_keys = OFF");
      drizzleMigrate(old, { migrationsFolder: historical });
      old.$client.pragma("foreign_keys = ON");
      for (const table of tables)
        for (const row of before[table]!) {
          const historicalRow = providerAccountBindingHistoricalRow(table, row);
          const columns = Object.keys(historicalRow)
            .map((column) => '"' + column + '"')
            .join(",");
          old.$client
            .prepare(
              `INSERT INTO "${table}" (${columns}) VALUES (${Object.keys(historicalRow)
                .map(() => "?")
                .join(",")})`,
            )
            .run(...Object.values(historicalRow));
        }
      expect(old.$client.pragma("foreign_key_check")).toEqual([]);
      const ceilingColumn = old.$client
        .prepare(
          "SELECT name FROM pragma_table_info('agent_team_requests') WHERE name='permission_ceiling'",
        )
        .get();
      if (version === 191)
        expect(ceilingColumn).toEqual({ name: "permission_ceiling" });
      else expect(ceilingColumn).toBeUndefined();
      expect(
        old.$client
          .prepare(
            "SELECT name FROM sqlite_master WHERE name='provider_account_profile_auth_runs'",
          )
          .get(),
      ).toBeUndefined();
      if (version >= 190) {
        expect(
          old.$client
            .prepare("SELECT COUNT(*) AS count FROM agent_team_graph_scopes")
            .get(),
        ).toEqual({ count: 1 });
        expect(
          old.$client
            .prepare("SELECT COUNT(*) AS count FROM agent_team_graph_decisions")
            .get(),
        ).toEqual({ count: 1 });
        expect(
          old.$client
            .prepare("SELECT COUNT(*) AS count FROM agent_team_requests")
            .get(),
        ).toEqual({ count: 2 });
      } else
        expect(
          old.$client
            .prepare(
              "SELECT name FROM sqlite_master WHERE name='agent_team_graph_scopes'",
            )
            .get(),
        ).toBeUndefined();
    } finally {
      old.$client.close();
    }
    const upgraded = createConnection(database);
    try {
      migrate(upgraded);
      expect(upgraded.$client.pragma("foreign_key_check")).toEqual([]);
    } finally {
      upgraded.$client.close();
    }
    const reopened = createConnection(database);
    opened.push(reopened);
    migrate(reopened);
    for (const table of tables) {
      const expected = before[table]!.map((row) => ({
        ...row,
        ...Object.fromEntries(
          (introduced[table] ?? []).map((column) => [column, null]),
        ),
      }));
      expect(
        reopened.$client
          .prepare(`SELECT * FROM "${table}" ORDER BY rowid`)
          .all(),
      ).toEqual(expected);
    }
    expect(reopened.select().from(agentTeamGraphScopes).all()).toHaveLength(
      version >= 190 ? 1 : 0,
    );
    expect(
      reopened.$client
        .prepare("SELECT COUNT(*) AS count FROM thread_message_mutations")
        .get(),
    ).toEqual({ count: 1 });
    expect(
      reopened.$client
        .prepare(
          "SELECT COUNT(*) AS count FROM provider_account_profile_auth_runs",
        )
        .get(),
    ).toEqual({ count: 0 });
    expect(reopened.$client.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
  },
);

it("defers generic update/delete invalidations until the outer commit and discards them on rollback", () => {
  const f = fixture();
  const removable = createThread(f.db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    providerId: "codex",
    status: "idle",
  });
  const observed: Array<{
    kind: string;
    inTransaction: boolean;
    exists: boolean;
    title: string | null;
  }> = [];
  const notifier = {
    ...noopNotifier,
    notifyThread(id: string) {
      const thread = getThread(f.db, id);
      observed.push({
        kind: "thread",
        inTransaction: f.db.$client.inTransaction,
        exists: thread !== null,
        title: thread?.title ?? null,
      });
    },
    notifyProject() {
      observed.push({
        kind: "project",
        inTransaction: f.db.$client.inTransaction,
        exists: getThread(f.db, removable.id) !== null,
        title: null,
      });
    },
  };
  const original = getThread(f.db, f.origin.id);
  expect(() =>
    f.db.transaction((tx) => {
      updateThread(tx, notifier, f.origin.id, { title: "rollback title" });
      deleteThread(tx, notifier, removable.id);
      expect(observed).toEqual([]);
      throw new Error("outer rollback");
    }),
  ).toThrow("outer rollback");
  expect(observed).toEqual([]);
  expect(getThread(f.db, f.origin.id)).toEqual(original);
  expect(getThread(f.db, removable.id)).not.toBeNull();
  f.db.transaction((tx) => {
    updateThread(tx, notifier, f.origin.id, { title: "committed title" });
    deleteThread(tx, notifier, removable.id);
    expect(observed).toEqual([]);
  });
  expect(observed).toEqual([
    {
      kind: "thread",
      inTransaction: false,
      exists: true,
      title: "committed title",
    },
    { kind: "thread", inTransaction: false, exists: false, title: null },
    { kind: "project", inTransaction: false, exists: false, title: null },
  ]);
});

it("emits no update invalidation for a real deferred foreign-key COMMIT failure", () => {
  const f = fixture();
  const observed: string[] = [];
  const notifier = {
    ...noopNotifier,
    notifyThread(id: string) {
      observed.push(id);
    },
  };
  const original = getThread(f.db, f.origin.id);
  expect(() =>
    f.db.transaction((tx) => {
      f.db.$client.pragma("defer_foreign_keys = ON");
      updateThread(tx, notifier, f.origin.id, {
        sectionId: "nonexistent_section",
      });
      expect(observed).toEqual([]);
    }),
  ).toThrow("FOREIGN KEY constraint failed");
  expect(observed).toEqual([]);
  expect(getThread(f.db, f.origin.id)).toEqual(original);
  expect(f.db.$client.pragma("foreign_key_check")).toEqual([]);
});

it("does not reinterpret an accepted controller-v2 graph through the version1 control constructor", () => {
  const f = fixture();
  const controller = agentTeamDefinitionSchema.parse({
    ...f.definition,
    revision: 2,
    execution: {
      mode: "graph-v1",
      graph: {
        version: 2,
        entryNodeId: "controller",
        nodes: [
          { id: "controller", roleId: "chief", kind: "controller" },
          { id: "work", roleId: "stage", kind: "stage" },
        ],
        edges: [
          {
            id: "dispatch",
            producer: "controller-dispatch",
            from: { kind: "controller", nodeId: "controller" },
            to: { kind: "stage", nodeId: "work" },
          },
          {
            id: "success",
            producer: "stage-outcome",
            trigger: "success",
            from: { kind: "stage", nodeId: "work" },
            to: { kind: "controller", nodeId: "controller" },
          },
          {
            id: "failure",
            producer: "stage-outcome",
            trigger: "failure",
            from: { kind: "stage", nodeId: "work" },
            to: { kind: "controller", nodeId: "controller" },
          },
        ],
        fanout: "all-matching-edges",
        joins: [],
        limits: {
          maxConcurrentStages: 1,
          maxTransitions: 2,
          maxVisitsPerNode: 2,
          maxTraversalsPerEdge: 2,
          maxReworksPerBranch: 0,
          maxControlTurns: 4,
          deadlineMs: 60000,
        },
        controllerPolicy: {
          dispatch: "explicit-command",
          arrival: "reuse-current-review",
          delegationAuthority: "accepted-request-ceiling",
          finalization: "same-review-or-explicit-final-input",
        },
      },
    },
  });
  saveAgentTeamDefinition(f.db, {
    definition: controller,
    expectedRevision: 1,
  });
  const accepted = f.accept("controller-v2");
  expect(accepted.request.snapshot).toMatchObject({
    execution: { graph: { version: 2 } },
  });
  const beforeThreads = f.db.select().from(threads).all();
  expect(() =>
    createThread(f.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "env",
      providerId: "codex",
      status: "pending",
      parentThreadId: f.origin.id,
      beforeCommit: ({ tx, threadId }) => {
        registerAgentTeamGraphScopeInTransaction(tx, {
          requestId: accepted.request.id,
          requestGeneration: 0,
          ownerTaskId: accepted.task.id,
          ownerGeneration: 0,
          controlThreadId: threadId,
          now: Date.now(),
        });
      },
    }),
  ).toThrow("Graph scope requires its accepted root control task");
  expect(f.db.select().from(threads).all()).toEqual(beforeThreads);
  expect(f.db.select().from(agentTeamGraphScopes).all()).toEqual([]);
  expect(f.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
  expect(f.db.select().from(queuedThreadMessages).all()).toEqual([]);
  expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
});
