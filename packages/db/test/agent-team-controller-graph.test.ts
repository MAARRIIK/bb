import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
  type PermissionMode,
} from "@bb/domain";
import {
  agentTeamCapacityWaitInTransaction,
  AgentTeamStateError,
  acceptAgentTeamRequestInTransaction,
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  agentTeamManagedInputs,
  agentTeamRequests,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  agentTeamTasks,
  assertAgentTeamDispatchInTransaction,
  bindAgentTeamGraphDecisionInTransaction,
  bindQueuedTaskRunsToTurnInTransaction,
  cancelAgentTeamTaskTreeInTransaction,
  captureProviderAccountBindingInTransaction,
  closeCancelledAgentTeamGraphScopeInTransaction,
  createQueuedThreadMessageInTransaction,
  createThread,
  environments,
  events,
  enqueueAgentTeamTaskInTransaction,
  providerAccountBindings,
  recordAgentTeamResultInTransaction,
  settleAgentTeamControllerStageTransportInTransaction,
  listAgentTeamInputsNeedingReconciliation,
  threadRunDispatches,
  getAgentTeamExecutionStop,
  getAgentTeamGraphInputDisposition,
  getAgentTeamGraphRuntimeInstructions,
  getAgentTeamGraphScopeByRequest,
  getManagedAgentTeamThreadOwner,
  getQueuedThreadMessage,
  getThread,
  projectAgentTeamBindings,
  hosts,
  holdAgentTeamGraphDecisionCapacityInTransaction,
  listAgentTeamChatCapacityReservations,
  listAgentTeamGraphDecisionsReady,
  listAgentTeamGraphScopesNeedingSettlement,
  noopNotifier,
  queuedTaskRuns,
  queuedThreadMessages,
  reconcileAgentTeamControllerInputInTransaction,
  recordAgentTeamControllerDispatchInTransaction,
  recordQueuedTaskRunsAdmittedInTransaction,
  registerAgentTeamControllerGraphScopeInTransaction,
  reserveAgentTeamControllerBootstrapInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  settleAgentTeamExecutionStopInTransaction,
  settleQueuedTaskRunsForTurnInTransaction,
  threads,
  updateThread,
  type DbConnection,
  type DbTransaction,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";

const open: DbConnection[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.$client.close();
});
function fixture(
  options: {
    prepared?: boolean;
    ceiling?: PermissionMode;
    db?: DbConnection;
    key?: string;
    manual?: boolean;
  } = {},
) {
  const db = options.db ?? createMigratedConnection();
  if (options.db === undefined) open.push(db);
  const key = options.key ?? "";
  db.insert(hosts)
    .values({
      id: "controller-host" + key,
      name: "host",
      type: "persistent",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  db.insert(environments)
    .values({
      id: "controller-env" + key,
      projectId: PERSONAL_PROJECT_ID,
      hostId: "controller-host" + key,
      status: "ready",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  const binding = db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: "controller-host" + key,
      providerId: "codex",
      identity: {
        evidenceVersion: 1,
        routeMode: "nativeDirect",
        assurance: "ephemeral-auth-owner-v1",
        profile: { kind: "current", fingerprint: "a".repeat(64) },
        account: { id: "controller-account", userId: "user" },
      },
    }),
  ).binding;
  const role = (
    id: string,
    kind: "orchestrator" | "worker",
    permissionMode: PermissionMode,
  ) => ({
    id,
    name: id,
    kind,
    providerId: "codex",
    accountBindingId: binding.id,
    model: id + "-frozen-model",
    reasoningLevel: "high",
    permissionMode,
    instructions: {
      systemPrompt: id + " prompt",
      rules: id + " rules",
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
    id: "controller-team" + key,
    name: "Controller",
    projectId: PERSONAL_PROJECT_ID,
    revision: 1,
    entryRoleId: "chief",
    roles: [
      role("chief", "orchestrator", "accept-edits"),
      role("developer", "worker", "full"),
    ],
    instructions: { rules: "team rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 3, maxDepth: 1 },
    edges: [],
    execution: {
      mode: "graph-v1",
      graph: {
        version: 2,
        entryNodeId: "controller",
        nodes: [
          { id: "controller", roleId: "chief", kind: "controller" },
          { id: "work", roleId: "developer", kind: "stage" },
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
          maxVisitsPerNode: 1,
          maxTraversalsPerEdge: 1,
          maxReworksPerBranch: 0,
          maxControlTurns: 3,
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
  const selectedDefinition = options.manual
    ? agentTeamDefinitionSchema.parse(
        Object.fromEntries(
          Object.entries(definition).filter(([field]) => field !== "execution"),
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
    expectedRevision:
      db
        .select()
        .from(projectAgentTeamBindings)
        .where(eq(projectAgentTeamBindings.projectId, PERSONAL_PROJECT_ID))
        .get()?.revision ?? null,
  });
  const origin = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "controller-env" + key,
    providerId: "codex",
    status: "idle",
  });
  const original = [
    {
      type: "text" as const,
      text: "Original visible user request",
      mentions: [],
    },
  ];
  const execution = [
    {
      type: "text" as const,
      text: "Frozen prepared execution input",
      mentions: [],
    },
  ];
  const accepted = db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, {
      projectId: PERSONAL_PROJECT_ID,
      originThreadId: origin.id,
      originRequestId: "controller-request" + key,
      idempotencyKey: "controller-request" + key,
      input: original,
      ...(options.prepared === false ? {} : { executionInput: execution }),
      permissionCeiling: options.ceiling ?? "full",
    }),
  );
  function register(tx: DbTransaction, controlThreadId: string) {
    return registerAgentTeamControllerGraphScopeInTransaction(tx, {
      requestId: accepted.request.id,
      requestGeneration: 0,
      ownerTaskId: accepted.task.id,
      ownerGeneration: 0,
      controlThreadId,
      now: Date.now(),
    });
  }
  function bootstrap() {
    const records: Array<{
      scopeId: string;
      bound: ReturnType<typeof bindAgentTeamGraphDecisionInTransaction>;
    }> = [];
    const control = createThread(db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "controller-env" + key,
      providerId: "codex",
      parentThreadId: origin.id,
      status: "pending",
      beforeCommit: ({ tx, threadId }) => {
        const registered = register(tx, threadId);
        const scopeId = registered.scope.id;
        const reserved = reserveAgentTeamControllerBootstrapInTransaction(tx, {
          scopeId,
          now: Date.now(),
        });
        records.push({
          scopeId,
          bound: bindAgentTeamGraphDecisionInTransaction(tx, {
            decisionId: reserved.decision.id,
            now: Date.now(),
          }),
        });
      },
    });
    const result = records[0];
    if (result === undefined || result.bound.queue === null)
      throw new Error("Actual controller binding missing");
    return {
      control,
      scopeId: result.scopeId,
      bound: { ...result.bound, queue: result.bound.queue },
    };
  }
  return {
    db,
    definition,
    binding,
    origin,
    original,
    execution,
    accepted,
    register,
    bootstrap,
  };
}
function admit(db: DbConnection, queuedMessageId: string, value: number) {
  const queue = getQueuedThreadMessage(db, queuedMessageId);
  if (queue === null) throw new Error("Actual managed queue missing");
  const requestId = encodeClientTurnRequestIdNumber({ value });
  const turnId = "controller-native-turn-" + value;
  const source = { providerId: "codex", providerSessionId: null };
  db.transaction((tx) => {
    assertAgentTeamDispatchInTransaction(tx, {
      threadId: queue.threadId,
      queuedMessageIds: [queue.id],
    });
    recordQueuedTaskRunsAdmittedInTransaction(tx, {
      threadId: queue.threadId,
      queuedMessages: [queue],
      requestId,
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
function finish(
  db: DbConnection,
  run: ReturnType<typeof admit>,
  state: "succeeded" | "failed" | "cancelled" = "succeeded",
) {
  db.transaction((tx) => {
    settleQueuedTaskRunsForTurnInTransaction(tx, {
      threadId: run.queue.threadId,
      turnId: run.turnId,
      source: run.source,
      state,
      failureReason: null,
    });
    tx.update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, run.queue.threadId))
      .run();
  });
}

function finalMessage(
  db: DbConnection,
  run: ReturnType<typeof admit>,
  sequence: number,
) {
  db.insert(events)
    .values({
      id: "controller-message-" + sequence,
      threadId: run.queue.threadId,
      scopeKind: "turn",
      turnId: run.turnId,
      providerId: run.source.providerId,
      providerSessionId: run.source.providerSessionId,
      sequence,
      type: "item/completed",
      itemKind: "agentMessage",
      itemId: "message-" + sequence,
      parentToolCallId: null,
      data: JSON.stringify({
        item: {
          type: "agentMessage",
          id: "message-" + sequence,
          text: "Immutable native raw report",
          status: "completed",
        },
      }),
      createdAt: Date.now(),
    })
    .run();
}
function dispatchReady(f: ReturnType<typeof fixture>, value: number) {
  const chief = f.bootstrap();
  const running = admit(f.db, chief.bound.input.queuedMessageId, value);
  const reserved = f.db.transaction((tx) =>
    recordAgentTeamControllerDispatchInTransaction(tx, {
      inputId: chief.bound.input.id,
      requestId: running.requestId,
      turnId: running.turnId,
      source: running.source,
      edgeId: "dispatch",
      prompt: "Implement actual queued work",
      now: Date.now(),
    }),
  );
  finish(f.db, running);
  f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: chief.bound.input.id,
      now: Date.now(),
    }),
  );
  return { chief, reserved };
}
function bindDeveloper(f: ReturnType<typeof fixture>, decisionId: string) {
  let inputId = "";
  let queuedMessageId = "";
  const thread = createThread(f.db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: f.accepted.request.originEnvironmentId,
    providerId: "codex",
    status: "pending",
    agentTeamGraphDecisionId: decisionId,
    beforeCommit: ({ tx }) => {
      const bound = bindAgentTeamGraphDecisionInTransaction(tx, {
        decisionId,
        now: Date.now(),
      });
      inputId = bound.input.id;
      queuedMessageId = bound.input.queuedMessageId;
    },
  });
  return { thread, inputId, queuedMessageId };
}
describe("compiled one-chief graph input admission", () => {
  it("persists request authority independently of chief mode and binds original prepared input once to that same chief", () => {
    const f = fixture();
    const { control, scopeId, bound } = f.bootstrap();
    expect(f.accepted.request).toMatchObject({
      permissionCeiling: "full",
      input: f.execution,
      sourceInput: f.original,
    });
    expect(f.accepted.task.permissionCeiling).toBe("accept-edits");
    expect(bound.decision).toMatchObject({
      kind: "bootstrap",
      targetKind: "control",
      targetTaskId: f.accepted.task.id,
      targetThreadId: control.id,
      state: "bound",
    });
    expect(bound.queue).toMatchObject({
      threadId: control.id,
      permissionMode: "accept-edits",
      model: "chief-frozen-model",
    });
    expect(JSON.parse(bound.queue.content)).toEqual(f.execution);
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(1);
    expect(f.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(1);
    expect(f.db.select().from(queuedTaskRuns).get()).toMatchObject({
      state: "queued",
      requestId: null,
      originalRequestId: null,
      turnId: null,
      providerId: null,
      providerSessionId: null,
    });
    expect(
      getAgentTeamGraphScopeByRequest(f.db, {
        requestId: f.accepted.request.id,
        requestGeneration: 0,
      }),
    ).toMatchObject({
      id: scopeId,
      graphVersion: 2,
      currentControlInputId: bound.input.id,
      controlTurnCount: 1,
    });
    expect(getManagedAgentTeamThreadOwner(f.db, control.id)).toMatchObject({
      kind: "graph-control",
      execution: { id: bound.execution.id },
    });
    expect(
      getAgentTeamGraphRuntimeInstructions(f.db, {
        executionId: bound.execution.id,
      }),
    ).toMatchObject({
      systemPrompt: "chief prompt",
      rules: "team rules\n\nchief rules",
    });
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([
      { id: control.id, hostId: "controller-host" },
    ]);
    const replay = f.db.transaction((tx) => {
      const reserved = reserveAgentTeamControllerBootstrapInTransaction(tx, {
        scopeId,
        now: Date.now(),
      });
      expect(reserved.created).toBe(false);
      return bindAgentTeamGraphDecisionInTransaction(tx, {
        decisionId: reserved.decision.id,
        now: Date.now(),
      });
    });
    expect(replay).toMatchObject({
      created: false,
      input: { id: bound.input.id },
      execution: { id: bound.execution.id },
    });
    expect(f.db.select().from(agentTeamManagedInputs).all()).toHaveLength(1);
    expect(f.db.select().from(queuedThreadMessages).all()).toHaveLength(1);
  });
  it.each([{ prepared: false }, { ceiling: "accept-edits" as const }])(
    "refuses bootstrap before callbacks without prepared input or sufficient accepted request authority: %j",
    (options) => {
      const f = fixture(options);
      const before = f.db.select().from(threads).all();
      expect(() => f.bootstrap()).toThrow(AgentTeamStateError);
      expect(f.db.select().from(threads).all()).toEqual(before);
      expect(f.db.select().from(agentTeamGraphScopes).all()).toEqual([]);
      expect(f.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
      expect(f.db.select().from(queuedThreadMessages).all()).toEqual([]);
    },
  );
  it("derives D from the admitted chief and waits for real transport quiescence before claiming the only slot", () => {
    const f = fixture();
    const { control, scopeId, bound } = f.bootstrap();
    const running = admit(f.db, bound.input.queuedMessageId, 201);
    const command = {
      inputId: bound.input.id,
      requestId: running.requestId,
      turnId: running.turnId,
      source: running.source,
      edgeId: "dispatch",
      prompt: "Implement the frozen task",
      now: Date.now(),
    };
    expect(() =>
      f.db.transaction((tx) =>
        recordAgentTeamControllerDispatchInTransaction(tx, {
          ...command,
          source: { providerId: "other", providerSessionId: null },
        }),
      ),
    ).toThrow(AgentTeamStateError);
    const reserved = f.db.transaction((tx) =>
      recordAgentTeamControllerDispatchInTransaction(tx, command),
    );
    expect(reserved.task).toMatchObject({
      parentTaskId: f.accepted.task.id,
      roleId: "developer",
      depth: 1,
      permissionCeiling: "full",
    });
    expect(f.db.select().from(agentTeamManagedInputs).get()).toMatchObject({
      awaitedTaskIds: [reserved.task.id],
    });
    expect(
      f.db.transaction((tx) =>
        recordAgentTeamControllerDispatchInTransaction(tx, command),
      ),
    ).toMatchObject({
      created: false,
      task: { id: reserved.task.id },
      decision: { id: reserved.decision.id },
    });
    expect(() =>
      f.db.transaction((tx) =>
        recordAgentTeamControllerDispatchInTransaction(tx, {
          ...command,
          prompt: "Changed command",
        }),
      ),
    ).toThrow("another payload");
    expect(() =>
      f.db.transaction((tx) =>
        holdAgentTeamGraphDecisionCapacityInTransaction(tx, {
          decisionId: reserved.decision.id,
          now: Date.now(),
        }),
      ),
    ).toThrow("transport still owns");
    expect(listAgentTeamGraphDecisionsReady(f.db, { limit: 8 })).toEqual([]);
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([
      { id: control.id, hostId: "controller-host" },
    ]);
    finish(f.db, running);
    const reconciled = f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: bound.input.id,
        now: Date.now(),
      }),
    );
    expect(reconciled).toEqual({
      handled: true,
      decisionIds: [reserved.decision.id],
      wakeThreadIds: [],
    });
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
    expect(
      listAgentTeamGraphDecisionsReady(f.db, { limit: 8 }).map((row) => row.id),
    ).toEqual([reserved.decision.id]);
    let childBinding: ReturnType<
      typeof bindAgentTeamGraphDecisionInTransaction
    > | null = null;
    const developer = createThread(f.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "controller-env",
      providerId: "codex",
      status: "pending",
      agentTeamGraphDecisionId: reserved.decision.id,
      beforeCommit: ({ tx }) => {
        childBinding = bindAgentTeamGraphDecisionInTransaction(tx, {
          decisionId: reserved.decision.id,
          now: Date.now(),
        });
      },
    });
    if (childBinding === null)
      throw new Error("Actual developer binding missing");
    expect(developer.id).toBe(reserved.decision.targetThreadId);
    expect(getThread(f.db, developer.id)).toMatchObject({
      parentThreadId: control.id,
      lifecycleOwnerThreadId: control.id,
      modelOverride: "developer-frozen-model",
    });
    const actual = f.db
      .select()
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.taskId, reserved.task.id))
      .get()!;
    expect(
      f.db.transaction((tx) =>
        agentTeamCapacityWaitInTransaction(tx, {
          threadId: developer.id,
          queuedMessageIds: [actual.queuedMessageId],
        }),
      ),
    ).toBeNull();
    expect(
      getAgentTeamGraphRuntimeInstructions(f.db, { executionId: actual.id }),
    ).toMatchObject({
      systemPrompt: "developer prompt",
      rules: "team rules\n\nchief rules\n\ndeveloper rules",
    });
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([
      { id: developer.id, hostId: "controller-host" },
    ]);
    expect(f.db.select().from(agentTeamManagedInputs).all()).toHaveLength(2);
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
    expect(
      getAgentTeamGraphScopeByRequest(f.db, {
        requestId: f.accepted.request.id,
        requestGeneration: 0,
      }),
    ).toMatchObject({
      id: scopeId,
      currentControlInputId: bound.input.id,
      controlTurnCount: 1,
      phase: "blocked",
    });
    expect(f.db.$client.pragma("foreign_key_check")).toEqual([]);
  });
  it("blocks a chief terminal without a persisted dispatch/finalization instead of inventing a root report", () => {
    const f = fixture();
    const { bound, scopeId } = f.bootstrap();
    const running = admit(f.db, bound.input.queuedMessageId, 202);
    finish(f.db, running);
    expect(
      f.db.transaction((tx) =>
        reconcileAgentTeamControllerInputInTransaction(tx, {
          inputId: bound.input.id,
          now: Date.now(),
        }),
      ),
    ).toEqual({ handled: true, decisionIds: [], wakeThreadIds: [] });
    expect(
      getAgentTeamGraphInputDisposition(f.db, bound.input.id),
    ).toMatchObject({ kind: "controller-bootstrap", scopeId });
    expect(f.db.select().from(agentTeamTaskResults).all()).toEqual([]);
    expect(f.db.select().from(queuedThreadMessages).all()).toEqual([]);
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
    expect(f.db.select().from(agentTeamGraphScopes).get()).toMatchObject({
      phase: "blocked",
    });
  });
  it("retains bound capacity and ownership through cancellation until exact Stop and native transport proof settle", () => {
    const f = fixture();
    const { control, scopeId, bound } = f.bootstrap();
    const running = admit(f.db, bound.input.queuedMessageId, 203);
    f.db.transaction((tx) =>
      cancelAgentTeamTaskTreeInTransaction(tx, {
        taskId: f.accepted.task.id,
        expectedGeneration: 0,
      }),
    );
    expect(f.db.select().from(agentTeamGraphScopes).get()).toMatchObject({
      phase: "cancel_pending",
      cancelEpoch: 1,
    });
    expect(f.db.select().from(agentTeamGraphDecisions).get()).toMatchObject({
      state: "cancel_pending",
      capacityState: "held",
    });
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([
      { id: control.id, hostId: "controller-host" },
    ]);
    expect(
      listAgentTeamGraphScopesNeedingSettlement(f.db, { limit: 8 }).map(
        (row) => row.id,
      ),
    ).toEqual([scopeId]);
    const stop = getAgentTeamExecutionStop(f.db, bound.execution.id);
    if (stop === null) throw new Error("Actual core Stop receipt missing");
    const ack = {
      executionId: bound.execution.id,
      stopRequestedAt: stop.stopRequestedAt,
      providerId: stop.stopProviderId,
      providerSessionId: stop.stopProviderSessionId,
      outcome: "runtime-ack" as const,
      settledAt: stop.stopRequestedAt + 1,
    };
    expect(
      f.db.transaction((tx) =>
        settleAgentTeamExecutionStopInTransaction(tx, {
          ...ack,
          providerSessionId: "stale-session",
        }),
      ),
    ).toBe(false);
    expect(
      f.db.transaction((tx) =>
        closeCancelledAgentTeamGraphScopeInTransaction(tx, {
          scopeId,
          now: Date.now(),
        }),
      ).kind,
    ).toBe("waiting");
    expect(
      f.db.transaction((tx) =>
        settleAgentTeamExecutionStopInTransaction(tx, ack),
      ),
    ).toBe(true);
    expect(
      f.db.transaction((tx) =>
        closeCancelledAgentTeamGraphScopeInTransaction(tx, {
          scopeId,
          now: Date.now(),
        }),
      ).kind,
    ).toBe("waiting");
    finish(f.db, running, "cancelled");
    expect(
      f.db.transaction((tx) =>
        closeCancelledAgentTeamGraphScopeInTransaction(tx, {
          scopeId,
          now: Date.now(),
        }),
      ),
    ).toMatchObject({ kind: "closed" });
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
    expect(getManagedAgentTeamThreadOwner(f.db, control.id)).toMatchObject({
      kind: "graph-control",
      scope: { phase: "closed" },
      execution: { id: bound.execution.id },
    });
    expect(() =>
      f.db.transaction((tx) =>
        bindAgentTeamGraphDecisionInTransaction(tx, {
          decisionId: bound.decision.id,
          now: Date.now(),
        }),
      ),
    ).toThrow(AgentTeamStateError);
  });
});

it("does not infer an absent persisted request ceiling from the chief or worker modes", () => {
  const f = fixture();
  f.db
    .update(agentTeamRequests)
    .set({ permissionCeiling: null })
    .where(eq(agentTeamRequests.id, f.accepted.request.id))
    .run();
  expect(() => f.bootstrap()).toThrow("explicitly accepted request ceiling");
  expect(f.db.select().from(agentTeamRequests).get()).toMatchObject({
    permissionCeiling: null,
    payloadHash: f.accepted.request.payloadHash,
  });
  expect(f.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
  expect(f.db.select().from(queuedThreadMessages).all()).toEqual([]);
});

it("requires exact persisted compiler input at the private queue boundary and never accepts a caller authority flag", () => {
  const f = fixture();
  let scopeId = "";
  const control = createThread(f.db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "controller-env",
    providerId: "codex",
    status: "pending",
    parentThreadId: f.origin.id,
    beforeCommit: ({ tx, threadId }) => {
      scopeId = f.register(tx, threadId).scope.id;
    },
  });
  const bootstrap = f.db.transaction((tx) => {
    const reserved = reserveAgentTeamControllerBootstrapInTransaction(tx, {
      scopeId,
      now: Date.now(),
    });
    holdAgentTeamGraphDecisionCapacityInTransaction(tx, {
      decisionId: reserved.decision.id,
      now: Date.now(),
    });
    return reserved;
  });
  const input: Parameters<typeof createQueuedThreadMessageInTransaction>[1] = {
    id: bootstrap.decision.targetQueuedMessageId!,
    agentTeamGraphDecisionId: bootstrap.decision.id,
    threadId: control.id,
    providerId: "codex",
    providerSessionId: null,
    providerSwitchPolicy: "manual",
    model: "chief-frozen-model",
    reasoningLevel: "high",
    permissionMode: "full",
    serviceTier: "default",
    content: f.execution,
    dependsOnQueuedMessageIds: [],
    waitingOn: null,
    sendAt: null,
    payload: { kind: "inline" },
    systemNotice: null,
    deliveryMode: "queue",
  };
  expect(() =>
    f.db.transaction((tx) => createQueuedThreadMessageInTransaction(tx, input)),
  ).toThrow("differs from its persisted compiler decision");
  const generic = {
    ...input,
    agentTeamGraphDecisionId: undefined,
    permissionMode: "accept-edits" as const,
  };
  expect(() =>
    f.db.transaction((tx) =>
      createQueuedThreadMessageInTransaction(tx, generic),
    ),
  ).toThrow("persisted graph decision");
  expect(f.db.select().from(queuedThreadMessages).all()).toEqual([]);
  expect(f.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
});

it("releases a natural D only after its exact immutable raw result and quiescent native transport, then reacquires actual cancellation holds", () => {
  const f = fixture();
  const { chief, reserved } = dispatchReady(f, 401);
  const developer = bindDeveloper(f, reserved.decision.id);
  const running = admit(f.db, developer.queuedMessageId, 402);
  f.db
    .update(agentTeamTasks)
    .set({ status: "awaiting_review" })
    .where(eq(agentTeamTasks.id, reserved.task.id))
    .run();
  const settle = () =>
    f.db.transaction((tx) =>
      settleAgentTeamControllerStageTransportInTransaction(tx, {
        inputId: developer.inputId,
        now: Date.now(),
      }),
    );
  expect(settle()).toBe(false);
  finish(f.db, running);
  expect(settle()).toBe(false);
  finalMessage(f.db, running, 402);
  f.db
    .insert(threadRunDispatches)
    .values({
      requestId: "uncertain-after-terminal",
      threadId: developer.thread.id,
      executionId: "native-actual",
      hostId: "controller-host",
      state: "uncertain",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  const resultArgs = {
    queuedMessageId: developer.queuedMessageId,
    requestId: running.requestId,
    turnId: running.turnId,
    source: running.source,
    terminalState: "succeeded" as const,
    output: "Immutable native raw report",
    outputEventSequence: 402,
    outputTruncated: false,
  };
  const raw = f.db.transaction((tx) =>
    recordAgentTeamResultInTransaction(tx, resultArgs),
  ).result;
  expect(raw).toMatchObject({
    verdict: "unverified",
    output: "Immutable native raw report",
  });
  expect(settle()).toBe(false);
  expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([
    { id: developer.thread.id, hostId: "controller-host" },
  ]);
  f.db
    .delete(threadRunDispatches)
    .where(eq(threadRunDispatches.requestId, "uncertain-after-terminal"))
    .run();
  expect(
    listAgentTeamInputsNeedingReconciliation(f.db, { limit: 128 }).map(
      (row) => row.input.id,
    ),
  ).toEqual([developer.inputId]);
  expect(
    f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: developer.inputId,
        now: Date.now(),
      }),
    ),
  ).toEqual({
    handled: true,
    decisionIds: [
      f.db
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.kind, "review"))
        .get()!.id,
    ],
    wakeThreadIds: [],
  });
  expect(
    f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.kind, "review"))
      .get(),
  ).toMatchObject({
    sourceResultId: raw!.id,
    targetTaskId: f.accepted.task.id,
    targetThreadId: chief.control.id,
    state: "reserved",
    capacityState: "dormant",
  });
  expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
  expect(
    listAgentTeamInputsNeedingReconciliation(f.db, { limit: 128 }),
  ).toEqual([]);
  expect(
    f.db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, resultArgs),
    ),
  ).toMatchObject({ created: false, result: raw });
  expect(() =>
    f.db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, {
        ...resultArgs,
        output: "Replacement",
      }),
    ),
  ).toThrow("cannot be replaced");
  expect(getManagedAgentTeamThreadOwner(f.db, chief.control.id)).toMatchObject({
    kind: "graph-control",
    scope: { phase: "blocked" },
  });
  f.db.transaction((tx) =>
    cancelAgentTeamTaskTreeInTransaction(tx, {
      taskId: f.accepted.task.id,
      expectedGeneration: 0,
    }),
  );
  expect(
    listAgentTeamChatCapacityReservations(f.db)
      .map((row) => row.id)
      .sort(),
  ).toEqual([chief.control.id, developer.thread.id].sort());
  expect(settle()).toBe(false);
  const execution = f.db
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.threadId, developer.thread.id))
    .get()!;
  const stop = getAgentTeamExecutionStop(f.db, execution.id)!;
  const ack = {
    executionId: execution.id,
    stopRequestedAt: stop.stopRequestedAt,
    providerId: stop.stopProviderId,
    providerSessionId: stop.stopProviderSessionId,
    outcome: "runtime-ack" as const,
    settledAt: stop.stopRequestedAt + 1,
  };
  expect(
    f.db.transaction((tx) =>
      settleAgentTeamExecutionStopInTransaction(tx, {
        ...ack,
        providerSessionId: "wrong",
      }),
    ),
  ).toBe(false);
  expect(settle()).toBe(false);
  expect(
    f.db.transaction((tx) =>
      settleAgentTeamExecutionStopInTransaction(tx, ack),
    ),
  ).toBe(true);
  expect(settle()).toBe(true);
  expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([
    { id: chief.control.id, hostId: "controller-host" },
  ]);
  expect(f.db.select().from(agentTeamTaskResults).get()).toEqual(raw);
});
it("records a naturally quiescent D result and releases its hold in the same immutable result transaction", () => {
  const f = fixture();
  const { reserved } = dispatchReady(f, 411);
  const developer = bindDeveloper(f, reserved.decision.id);
  const running = admit(f.db, developer.queuedMessageId, 412);
  finish(f.db, running);
  finalMessage(f.db, running, 412);
  f.db.transaction((tx) => {
    const recorded = recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: developer.queuedMessageId,
      requestId: running.requestId,
      turnId: running.turnId,
      source: running.source,
      terminalState: "succeeded",
      output: "Immutable native raw report",
      outputEventSequence: 412,
      outputTruncated: false,
    });
    expect(recorded.result).toMatchObject({ verdict: "unverified" });
    expect(
      tx
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, reserved.decision.id))
        .get(),
    ).toMatchObject({ capacityState: "released" });
  });
  expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
});
it("advances bounded read-only root-connection scan past more than 64 revoked ready decisions", () => {
  const f = fixture();
  const expected: string[] = [];
  for (let index = 0; index < 66; index++) {
    const item = index === 0 ? f : fixture({ db: f.db, key: "fair-" + index });
    const { reserved } = dispatchReady(item, 1000 + index);
    f.db
      .update(agentTeamGraphDecisions)
      .set({ createdAt: Date.now() - 10000 + index })
      .where(eq(agentTeamGraphDecisions.id, reserved.decision.id))
      .run();
    if (index < 65)
      f.db
        .update(providerAccountBindings)
        .set({ revokedAt: Date.now() })
        .where(eq(providerAccountBindings.id, item.binding.id))
        .run();
    else expected.push(reserved.decision.id);
  }
  const changes = () =>
    f.db.$client.prepare("SELECT total_changes() AS count").get();
  const before = changes();
  expect(
    f.db.transaction((tx) =>
      listAgentTeamGraphDecisionsReady(tx, { limit: 64 }),
    ),
  ).toEqual([]);
  expect(
    listAgentTeamGraphDecisionsReady(f.db, { limit: 64 }).map((row) => row.id),
  ).toEqual(expected);
  expect(listAgentTeamGraphDecisionsReady(f.db, { limit: 64 })).toEqual([]);
  expect(
    listAgentTeamGraphDecisionsReady(f.db, { limit: 64 }).map((row) => row.id),
  ).toEqual(expected);
  expect(changes()).toEqual(before);
  expect(f.db.select().from(agentTeamTaskResults).all()).toEqual([]);
});
it("excludes more than 128 proven released chief terminals before generic recovery LIMIT and retains unreconciled manual work", () => {
  const f = fixture();
  for (let index = 0; index < 129; index++) {
    const item =
      index === 0 ? f : fixture({ db: f.db, key: "handled-" + index });
    const chief = item.bootstrap();
    const running = admit(
      f.db,
      chief.bound.input.queuedMessageId,
      2000 + index,
    );
    finish(f.db, running);
    finalMessage(f.db, running, 2000 + index);
    item.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: chief.bound.input.id,
        now: Date.now(),
      }),
    );
  }
  const unhandled = fixture({ db: f.db, key: "unhandled" });
  const chief = unhandled.bootstrap();
  const running = admit(f.db, chief.bound.input.queuedMessageId, 3000);
  finish(f.db, running, "failed");
  const manual = fixture({ db: f.db, key: "manual", manual: true });
  let queuedMessageId = "";
  createThread(f.db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: manual.accepted.request.originEnvironmentId,
    providerId: "codex",
    status: "pending",
    parentThreadId: manual.origin.id,
    beforeCommit: ({ tx, threadId }) => {
      queuedMessageId = enqueueAgentTeamTaskInTransaction(tx, {
        taskId: manual.accepted.task.id,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId,
      }).queuedMessageId;
    },
  });
  const manualRun = admit(f.db, queuedMessageId, 3001);
  finish(f.db, manualRun, "failed");
  const selected = listAgentTeamInputsNeedingReconciliation(f.db, {
    limit: 128,
  });
  expect(selected).toHaveLength(2);
  expect(selected.map((row) => row.input.queuedMessageId).sort()).toEqual(
    [queuedMessageId, chief.bound.input.queuedMessageId].sort(),
  );
  const recorded = f.db.transaction((tx) =>
    recordAgentTeamResultInTransaction(tx, {
      queuedMessageId,
      requestId: manualRun.requestId,
      turnId: manualRun.turnId,
      source: manualRun.source,
      terminalState: "failed",
      output: "",
      outputEventSequence: null,
      outputTruncated: false,
    }),
  );
  expect(recorded.result).toMatchObject({ taskId: manual.accepted.task.id });
  expect(f.db.select().from(agentTeamTaskResults).all()).toHaveLength(1);
  const chiefs = f.db
    .select()
    .from(agentTeamTasks)
    .all()
    .filter((task) => task.id !== manual.accepted.task.id);
  expect(chiefs).toHaveLength(130);
  expect(
    chiefs.every(
      (task) => !["completed", "failed", "cancelled"].includes(task.status),
    ),
  ).toBe(true);
});

it("permits the real native event read watermark on a graph chief while preserving all generic owner guards", () => {
  const f = fixture();
  const { control, bound, scopeId } = f.bootstrap();
  const before = f.db.select().from(agentTeamGraphScopes).get();
  const reservations = listAgentTeamChatCapacityReservations(f.db);
  const readAt = Date.now();
  expect(
    updateThread(f.db, noopNotifier, control.id, { lastReadAt: readAt }),
  ).toMatchObject({ id: control.id, lastReadAt: readAt });
  for (const change of [
    { title: "renamed" },
    { environmentId: null },
    { parentThreadId: f.origin.id },
    { visibility: "hidden" as const },
    { lastReadAt: readAt + 1, title: "renamed" },
  ])
    expect(() => updateThread(f.db, noopNotifier, control.id, change)).toThrow(
      "Graph control input requires its persisted graph decision",
    );
  expect(f.db.select().from(agentTeamGraphScopes).get()).toEqual(before);
  expect(listAgentTeamChatCapacityReservations(f.db)).toEqual(reservations);
  expect(getManagedAgentTeamThreadOwner(f.db, control.id)).toMatchObject({
    kind: "graph-control",
    scope: { id: scopeId },
    execution: { id: bound.execution.id },
  });
  expect(getThread(f.db, control.id)?.lastReadAt).toBe(readAt);
});

it("recovers a terminal chief inference reservation independently from a revoked dormant D after a crash before event reconciliation", () => {
  const f = fixture();
  const chief = f.bootstrap();
  const running = admit(f.db, chief.bound.input.queuedMessageId, 5001);
  const dispatched = f.db.transaction((tx) =>
    recordAgentTeamControllerDispatchInTransaction(tx, {
      inputId: chief.bound.input.id,
      requestId: running.requestId,
      turnId: running.turnId,
      source: running.source,
      edgeId: "dispatch",
      prompt: "Persisted D command before the crash",
      now: Date.now(),
    }),
  );
  expect(
    listAgentTeamInputsNeedingReconciliation(f.db, { limit: 128 }),
  ).toEqual([]);
  finish(f.db, running);
  f.db
    .insert(threadRunDispatches)
    .values({
      requestId: "uncertain-crash-recovery",
      threadId: chief.control.id,
      executionId: "native-actual",
      hostId: "controller-host",
      state: "uncertain",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  expect(
    listAgentTeamInputsNeedingReconciliation(f.db, { limit: 128 }),
  ).toEqual([]);
  f.db
    .delete(threadRunDispatches)
    .where(eq(threadRunDispatches.requestId, "uncertain-crash-recovery"))
    .run();
  f.db
    .update(providerAccountBindings)
    .set({ revokedAt: Date.now() })
    .where(eq(providerAccountBindings.id, f.binding.id))
    .run();
  expect(listAgentTeamGraphDecisionsReady(f.db, { limit: 64 })).toEqual([]);
  expect(
    listAgentTeamInputsNeedingReconciliation(f.db, { limit: 128 }).map(
      (row) => row.input.id,
    ),
  ).toEqual([chief.bound.input.id]);
  expect(
    f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: chief.bound.input.id,
        now: Date.now(),
      }),
    ),
  ).toEqual({
    handled: true,
    decisionIds: [dispatched.decision.id],
    wakeThreadIds: [],
  });
  expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
  expect(
    listAgentTeamInputsNeedingReconciliation(f.db, { limit: 128 }),
  ).toEqual([]);
  expect(listAgentTeamGraphDecisionsReady(f.db, { limit: 64 })).toEqual([]);
  expect(
    f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, dispatched.decision.id))
      .get(),
  ).toMatchObject({
    state: "reserved",
    capacityState: "dormant",
    targetInputId: null,
  });
  expect(getThread(f.db, dispatched.decision.targetThreadId)).toBeNull();
  expect(f.db.select().from(agentTeamTaskResults).all()).toEqual([]);
  expect(getManagedAgentTeamThreadOwner(f.db, chief.control.id)).toMatchObject({
    kind: "graph-control",
    scope: { phase: "blocked", currentControlInputId: chief.bound.input.id },
    execution: { id: chief.bound.execution.id },
  });
});
