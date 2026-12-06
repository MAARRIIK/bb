import { afterEach, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
  type PermissionMode,
} from "@bb/domain";
import {
  AgentTeamStateError,
  type DbConnection,
  type DbTransaction,
  acceptAgentTeamRequestInTransaction,
  agentTeamCapacityWaitInTransaction,
  agentTeamGraphDecisions,
  agentTeamManagedInputs,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  agentTeamTasks,
  assertAgentTeamDispatchInTransaction,
  bindAgentTeamGraphDecisionInTransaction,
  bindQueuedTaskRunsToTurnInTransaction,
  cancelAgentTeamTaskTreeInTransaction,
  captureProviderAccountBindingInTransaction,
  closeCancelledAgentTeamGraphScopeInTransaction,
  createThread,
  createConnection,
  enqueueAgentTeamContinuationInTransaction,
  enqueueAgentTeamTaskInTransaction,
  environments,
  events,
  getAgentTeamExecutionStop,
  getAgentTeamGraphRuntimeInstructions,
  getQueuedThreadMessage,
  hosts,
  listAgentTeamChatCapacityReservations,
  listAgentTeamInputsNeedingReconciliation,
  noopNotifier,
  projectAgentTeamBindings,
  queuedTaskRuns,
  providerAccountBindings,
  queuedThreadMessages,
  reconcileAgentTeamControllerInputInTransaction,
  recordAgentTeamControllerDispatchInTransaction,
  recordAgentTeamResultInTransaction,
  recordManagedYieldInTransaction,
  recordQueuedTaskRunsAdmittedInTransaction,
  registerAgentTeamControllerGraphScopeInTransaction,
  reserveAgentTeamChildTaskInTransaction,
  reserveAgentTeamControllerBootstrapInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  settleAgentTeamControllerStageTransportInTransaction,
  settleAgentTeamExecutionStopInTransaction,
  settleQueuedTaskRunsForTurnInTransaction,
  threadRunDispatches,
  threads,
  verifyAgentTeamResultInTransaction,
} from "../src/index.js";
import * as dbData from "../src/index.js";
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
    workerCeiling?: PermissionMode;
    specialistCeiling?: PermissionMode;
    separateSpecialist?: boolean;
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
  const specialistBinding = options.separateSpecialist
    ? db.transaction((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          hostId: "controller-host" + key,
          providerId: "codex",
          identity: {
            evidenceVersion: 1,
            routeMode: "nativeDirect",
            assurance: "ephemeral-auth-owner-v1",
            profile: { kind: "current", fingerprint: "b".repeat(64) },
            account: { id: "specialist-account", userId: "specialist-user" },
          },
        }),
      ).binding
    : binding;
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
      {
        ...role("developer", "worker", options.workerCeiling ?? "full"),
        delegation: {
          enabled: true,
          allowedRoleIds: ["specialist"],
          maxChildren: 2,
          maxConcurrentChildren: 1,
        },
      },
      {
        ...role(
          "specialist",
          "worker",
          options.specialistCeiling ?? "accept-edits",
        ),
        accountBindingId: specialistBinding.id,
      },
    ],
    instructions: { rules: "team rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 5, maxDepth: 2 },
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
    specialistBinding,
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

function startWorker(key = "", db?: DbConnection) {
  const f = fixture({ key, ...(db === undefined ? {} : { db }) });
  const dispatched = dispatchReady(
    f,
    6101 + Number(key.replace(/[^0-9]/g, "") || 0) * 10,
  );
  const developer = bindDeveloper(f, dispatched.reserved.decision.id);
  const run = admit(
    f.db,
    developer.queuedMessageId,
    6102 + Number(key.replace(/[^0-9]/g, "") || 0) * 10,
  );
  const task = f.db.transaction((tx) =>
    reserveAgentTeamChildTaskInTransaction(tx, {
      parentTaskId: dispatched.reserved.task.id,
      parentGeneration: 0,
      requestGeneration: 0,
      delegationKey: "actual-S",
      roleId: "specialist",
      prompt: "Inspect the actual implementation",
    }),
  );
  let specialistExecution:
    | ReturnType<typeof enqueueAgentTeamTaskInTransaction>
    | undefined;
  const specialist = createThread(f.db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: f.accepted.request.originEnvironmentId,
    providerId: "codex",
    parentThreadId: developer.thread.id,
    status: "pending",
    beforeCommit: ({ tx, threadId }) => {
      specialistExecution = enqueueAgentTeamTaskInTransaction(tx, {
        taskId: task.id,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId,
      });
    },
  });
  if (specialistExecution === undefined)
    throw new Error("Actual specialist execution missing");
  const yielded = f.db.transaction((tx) =>
    recordManagedYieldInTransaction(tx, {
      inputId: developer.inputId,
      requestId: run.requestId,
      turnId: run.turnId,
      source: run.source,
      awaitedTaskIds: [task.id],
    }),
  );
  return {
    f,
    ...dispatched,
    developer,
    run,
    task,
    specialist,
    specialistExecution,
    yielded,
  };
}
function readyWorker() {
  const work = startWorker();
  finish(work.f.db, work.run);
  work.f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: work.developer.inputId,
      now: Date.now(),
    }),
  );
  const specialistRun = admit(
    work.f.db,
    work.specialistExecution.queuedMessageId,
    6103,
  );
  finish(work.f.db, specialistRun);
  finalMessage(work.f.db, specialistRun, 6103);
  const report = work.f.db.transaction((tx) =>
    recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: specialistRun.queue.id,
      requestId: specialistRun.requestId,
      turnId: specialistRun.turnId,
      source: specialistRun.source,
      terminalState: "succeeded",
      output: "Immutable native raw report",
      outputEventSequence: 6103,
      outputTruncated: false,
    }),
  ).result;
  if (report === null) throw new Error("Actual S report missing");
  const continuation = work.f.db.transaction((tx) =>
    enqueueAgentTeamContinuationInTransaction(tx, {
      yieldInputId: work.developer.inputId,
    }),
  );
  if (continuation === null)
    throw new Error("Actual same-stage continuation missing");
  return { ...work, specialistRun, report, continuation };
}
it("runs real managed S from D, releases only quiescent yielded D and resumes the same D execution before its raw report", () => {
  const work = startWorker();
  const { f, developer } = work;
  const initialExecution = f.db
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.threadId, developer.thread.id))
    .get()!;
  const initialDecision = f.db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.id, work.reserved.decision.id))
    .get()!;
  expect(work.task).toMatchObject({
    parentTaskId: work.reserved.task.id,
    depth: 2,
    permissionCeiling: "accept-edits",
  });
  expect(
    getAgentTeamGraphRuntimeInstructions(f.db, {
      executionId: work.specialistExecution.id,
    }),
  ).toMatchObject({
    systemPrompt: "specialist prompt",
    rules: "team rules\n\nchief rules\n\ndeveloper rules\n\nspecialist rules",
  });
  expect(
    f.db.transaction((tx) =>
      settleAgentTeamControllerStageTransportInTransaction(tx, {
        inputId: developer.inputId,
        now: Date.now(),
      }),
    ),
  ).toBe(false);
  expect(
    f.db.transaction((tx) =>
      agentTeamCapacityWaitInTransaction(tx, {
        threadId: work.specialist.id,
        queuedMessageIds: [work.specialistExecution.queuedMessageId],
      }),
    ),
  ).toBe("team");
  finish(f.db, work.run);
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
  ).toMatchObject({ handled: true, wakeThreadIds: [] });
  expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
  expect(f.db.select().from(agentTeamTaskResults).all()).toEqual([]);
  const specialistRun = admit(
    f.db,
    work.specialistExecution.queuedMessageId,
    6203,
  );
  finish(f.db, specialistRun);
  finalMessage(f.db, specialistRun, 6203);
  const raw = f.db.transaction((tx) =>
    recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: specialistRun.queue.id,
      requestId: specialistRun.requestId,
      turnId: specialistRun.turnId,
      source: specialistRun.source,
      terminalState: "succeeded",
      output: "Immutable native raw report",
      outputEventSequence: 6203,
      outputTruncated: false,
    }),
  ).result!;
  expect(raw.verdict).toBe("unverified");
  expect(
    f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: developer.inputId,
        now: Date.now(),
      }),
    ),
  ).toMatchObject({ handled: true, wakeThreadIds: [developer.thread.id] });
  const continuation = f.db
    .select()
    .from(agentTeamManagedInputs)
    .where(
      eq(agentTeamManagedInputs.idempotencyKey, "yield:" + developer.inputId),
    )
    .get()!;
  expect(continuation).toMatchObject({
    executionId: initialExecution.id,
    resultIds: [raw.id],
    kind: "child-results",
  });
  expect(f.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(3);
  const resumed = admit(f.db, continuation.queuedMessageId, 6204);
  expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([
    { id: developer.thread.id, hostId: "controller-host" },
  ]);
  f.db.transaction((tx) =>
    verifyAgentTeamResultInTransaction(tx, {
      resultId: raw.id,
      verdict: "accepted",
      evidence: {
        summary: "Inspected the specialist report",
        references: ["source:6203"],
      },
      verifier: { kind: "managed-input", inputId: continuation.id },
    }),
  );
  finish(f.db, resumed);
  finalMessage(f.db, resumed, 6204);
  const finalRaw = f.db.transaction((tx) =>
    recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: resumed.queue.id,
      requestId: resumed.requestId,
      turnId: resumed.turnId,
      source: resumed.source,
      terminalState: "succeeded",
      output: "Immutable native raw report",
      outputEventSequence: 6204,
      outputTruncated: false,
    }),
  ).result!;
  expect(finalRaw).toMatchObject({
    inputId: continuation.id,
    taskId: work.reserved.task.id,
    verdict: "unverified",
  });
  expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
  expect(
    f.db
      .select()
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.id, initialExecution.id))
      .get(),
  ).toEqual(initialExecution);
  expect(
    f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, initialDecision.id))
      .get(),
  ).toMatchObject({
    targetInputId: initialDecision.targetInputId,
    targetQueuedMessageId: initialDecision.targetQueuedMessageId,
    targetThreadId: developer.thread.id,
    capacityState: "released",
  });
  expect(
    f.db
      .select()
      .from(agentTeamTasks)
      .all()
      .filter((task) => task.roleId === "chief"),
  ).toHaveLength(1);
});
it.each([
  "membership",
  "foreign-yield",
  "self-cycle",
  "native-member",
  "parent-native",
])(
  "rejects a forged canonical stage continuation before reclaiming inference: %s",
  (kind) => {
    const work = readyWorker();
    const { f, continuation } = work;
    if (kind === "membership")
      f.db
        .update(agentTeamManagedInputs)
        .set({ resultIds: [] })
        .where(eq(agentTeamManagedInputs.id, continuation.input.id))
        .run();
    if (kind === "foreign-yield")
      f.db
        .update(agentTeamManagedInputs)
        .set({ idempotencyKey: "yield:" + work.chief.bound.input.id })
        .where(eq(agentTeamManagedInputs.id, continuation.input.id))
        .run();
    if (kind === "self-cycle")
      f.db
        .update(agentTeamManagedInputs)
        .set({
          idempotencyKey: "yield:" + continuation.input.id,
          yieldRequestedAt: Date.now(),
          awaitedTaskIds: [work.task.id],
        })
        .where(eq(agentTeamManagedInputs.id, continuation.input.id))
        .run();
    if (kind === "native-member")
      f.db
        .update(queuedTaskRuns)
        .set({ providerSessionId: "forged-source" })
        .where(eq(queuedTaskRuns.queuedMessageId, work.specialistRun.queue.id))
        .run();
    if (kind === "parent-native")
      f.db
        .update(queuedTaskRuns)
        .set({ threadId: work.specialist.id })
        .where(eq(queuedTaskRuns.queuedMessageId, work.run.queue.id))
        .run();
    expect(() =>
      f.db.transaction((tx) =>
        assertAgentTeamDispatchInTransaction(tx, {
          threadId: work.developer.thread.id,
          queuedMessageIds: [continuation.input.queuedMessageId],
        }),
      ),
    ).toThrow(AgentTeamStateError);
    expect(listAgentTeamChatCapacityReservations(f.db)).toEqual([]);
    expect(
      f.db
        .select()
        .from(queuedTaskRuns)
        .where(
          eq(
            queuedTaskRuns.queuedMessageId,
            continuation.input.queuedMessageId,
          ),
        )
        .get(),
    ).toMatchObject({ state: "queued", requestId: null });
  },
);
it("rejects an old stage input after its unique continuation exists and retains hold through uncertain parent transport", () => {
  const work = readyWorker();
  expect(() =>
    work.f.db.transaction((tx) =>
      assertAgentTeamDispatchInTransaction(tx, {
        threadId: work.developer.thread.id,
        queuedMessageIds: [work.developer.queuedMessageId],
      }),
    ),
  ).toThrow("canonical continuation");
  work.f.db
    .insert(threadRunDispatches)
    .values({
      requestId: "uncertain-D",
      threadId: work.developer.thread.id,
      executionId: "native-D",
      hostId: "controller-host",
      state: "uncertain",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  expect(() =>
    work.f.db.transaction((tx) =>
      assertAgentTeamDispatchInTransaction(tx, {
        threadId: work.developer.thread.id,
        queuedMessageIds: [work.continuation.input.queuedMessageId],
      }),
    ),
  ).toThrow("parent transport");
  expect(listAgentTeamChatCapacityReservations(work.f.db)).toEqual([]);
});
it.each([false, true])(
  "preserves frozen continuation history and requires exact current native Stop ACK after S verified=%s",
  (verified) => {
    const work = readyWorker();
    const resumed = admit(
      work.f.db,
      work.continuation.input.queuedMessageId,
      6304,
    );
    if (verified)
      work.f.db.transaction((tx) =>
        verifyAgentTeamResultInTransaction(tx, {
          resultId: work.report.id,
          verdict: "accepted",
          evidence: {
            summary: "Verified before Stop",
            references: ["source:6103"],
          },
          verifier: {
            kind: "managed-input",
            inputId: work.continuation.input.id,
          },
        }),
      );
    const frozen = work.f.db
      .select()
      .from(agentTeamManagedInputs)
      .where(eq(agentTeamManagedInputs.id, work.continuation.input.id))
      .get();

    work.f.db.transaction((tx) =>
      cancelAgentTeamTaskTreeInTransaction(tx, {
        taskId: work.f.accepted.task.id,
        expectedGeneration: 0,
      }),
    );
    const stop = getAgentTeamExecutionStop(
      work.f.db,
      work.continuation.execution.id,
    )!;
    const ack = {
      executionId: work.continuation.execution.id,
      stopRequestedAt: stop.stopRequestedAt,
      providerId: stop.stopProviderId,
      providerSessionId: stop.stopProviderSessionId,
      outcome: "runtime-ack" as const,
      settledAt: stop.stopRequestedAt + 1,
    };
    finish(work.f.db, resumed, "cancelled");
    expect(
      dbData.requireAgentTeamControllerManagedInputChain(
        work.f.db,
        work.continuation.input.id,
      ).initial.id,
    ).toBe(work.developer.inputId);
    expect(
      work.f.db.transaction((tx) =>
        settleAgentTeamControllerStageTransportInTransaction(tx, {
          inputId: work.continuation.input.id,
          now: Date.now(),
        }),
      ),
    ).toBe(false);

    expect(
      work.f.db.transaction((tx) =>
        settleAgentTeamExecutionStopInTransaction(tx, {
          ...ack,
          providerSessionId: "wrong",
        }),
      ),
    ).toBe(false);
    expect(
      listAgentTeamChatCapacityReservations(work.f.db).map((row) => row.id),
    ).toContain(work.developer.thread.id);
    expect(
      work.f.db.transaction((tx) =>
        closeCancelledAgentTeamGraphScopeInTransaction(tx, {
          scopeId: work.chief.scopeId,
          now: Date.now(),
        }),
      ).kind,
    ).toBe("waiting");
    expect(
      work.f.db.transaction((tx) =>
        settleAgentTeamExecutionStopInTransaction(tx, ack),
      ),
    ).toBe(true);
    expect(
      work.f.db
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, work.reserved.decision.id))
        .get(),
    ).toMatchObject({ capacityState: "held", state: "cancel_pending" });
    expect(
      work.f.db.transaction((tx) =>
        settleAgentTeamControllerStageTransportInTransaction(tx, {
          inputId: work.continuation.input.id,
          now: Date.now(),
        }),
      ),
    ).toBe(true);
    expect(
      work.f.db
        .select()
        .from(agentTeamManagedInputs)
        .where(eq(agentTeamManagedInputs.id, work.continuation.input.id))
        .get(),
    ).toEqual(frozen);

    for (const execution of work.f.db
      .select()
      .from(agentTeamTaskExecutions)
      .all()) {
      if (execution.id === work.continuation.execution.id) continue;
      const captured = getAgentTeamExecutionStop(work.f.db, execution.id)!;
      expect(
        work.f.db.transaction((tx) =>
          settleAgentTeamExecutionStopInTransaction(tx, {
            executionId: execution.id,
            stopRequestedAt: captured.stopRequestedAt,
            providerId: captured.stopProviderId,
            providerSessionId: captured.stopProviderSessionId,
            outcome: "runtime-ack",
            settledAt: captured.stopRequestedAt + 1,
          }),
        ),
      ).toBe(true);
    }
    expect(
      work.f.db.transaction((tx) =>
        closeCancelledAgentTeamGraphScopeInTransaction(tx, {
          scopeId: work.chief.scopeId,
          now: Date.now(),
        }),
      ).kind,
    ).toBe("closed");
    expect(listAgentTeamChatCapacityReservations(work.f.db)).toEqual([]);
  },
);
it("advances bounded read-only recovery past 129 blocked D waits with ready raw S outcomes and repeats that progress after reopen", () => {
  const first = startWorker("fair1");
  let healthy: ReturnType<typeof startWorker> | undefined;
  for (let index = 1; index <= 130; index++) {
    const work = index === 1 ? first : startWorker("fair" + index, first.f.db);
    finish(work.f.db, work.run);
    work.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: work.developer.inputId,
        now: Date.now(),
      }),
    );
    const specialistRun = admit(
      work.f.db,
      work.specialistExecution.queuedMessageId,
      100000 + index,
    );
    finish(work.f.db, specialistRun);
    finalMessage(work.f.db, specialistRun, 100000 + index);
    work.f.db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: specialistRun.queue.id,
        requestId: specialistRun.requestId,
        turnId: specialistRun.turnId,
        source: specialistRun.source,
        terminalState: "succeeded",
        output: "Immutable native raw report",
        outputEventSequence: 100000 + index,
        outputTruncated: false,
      }),
    );
    if (index <= 129) {
      if (index % 2 === 0)
        work.f.db
          .update(providerAccountBindings)
          .set({ revokedAt: Date.now() })
          .where(eq(providerAccountBindings.id, work.f.binding.id))
          .run();
      else
        work.f.db
          .insert(threadRunDispatches)
          .values({
            requestId: "uncertain-S-" + index,
            threadId: work.specialist.id,
            executionId: "native-S-" + index,
            hostId: "controller-hostfair" + index,
            state: "uncertain",
            createdAt: 1,
            updatedAt: 1,
          })
          .run();
    } else healthy = work;
  }
  if (healthy === undefined)
    throw new Error("Actual later ready stage missing");
  const expected = healthy;
  const reopened = createConnection(first.f.db.$client.serialize());
  open.push(reopened);
  for (const db of [first.f.db, reopened]) {
    const changes = () =>
      db.$client.prepare("SELECT total_changes() AS count").get();
    const before = changes();
    const blocked = db.transaction((tx) =>
      listAgentTeamInputsNeedingReconciliation(tx, { limit: 128 }),
    );
    expect(blocked).toHaveLength(128);
    expect(
      blocked.some((entry) => entry.input.id === expected.developer.inputId),
    ).toBe(false);
    const later = listAgentTeamInputsNeedingReconciliation(db, { limit: 128 });
    expect(later).toHaveLength(2);
    expect(later.map((entry) => entry.input.id)).toContain(
      expected.developer.inputId,
    );
    expect(changes()).toEqual(before);
    for (const entry of [...blocked, ...later]) {
      const reconciled = db.transaction((tx) =>
        reconcileAgentTeamControllerInputInTransaction(tx, {
          inputId: entry.input.id,
          now: Date.now(),
        }),
      );
      expect(reconciled.wakeThreadIds).toEqual(
        entry.input.id === expected.developer.inputId
          ? [expected.developer.thread.id]
          : [],
      );
    }
    expect(
      db
        .select()
        .from(agentTeamManagedInputs)
        .all()
        .filter((input) => input.kind === "child-results"),
    ).toHaveLength(1);
    expect(db.select().from(agentTeamTaskResults).all()).toHaveLength(130);
    expect(listAgentTeamChatCapacityReservations(db)).toEqual([]);
  }
}, 60000);

it("preserves the accepted request ceiling separately from C while rejecting specialist permission widening beyond D", () => {
  const f = fixture({
    workerCeiling: "accept-edits",
    specialistCeiling: "full",
  });
  const dispatched = dispatchReady(f, 6601);
  const developer = bindDeveloper(f, dispatched.reserved.decision.id);
  admit(f.db, developer.queuedMessageId, 6602);
  expect(() =>
    f.db.transaction((tx) =>
      reserveAgentTeamChildTaskInTransaction(tx, {
        parentTaskId: dispatched.reserved.task.id,
        parentGeneration: 0,
        requestGeneration: 0,
        delegationKey: "widen-S",
        roleId: "specialist",
        prompt: "Cannot widen D",
      }),
    ),
  ).toThrow("permissions");
  expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
  expect(f.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(2);
});
it.each(["account", "placement"])(
  "revalidates graph worker authority after mutable %s changes before another S reservation",
  (kind) => {
    const work = startWorker();
    if (kind === "account")
      work.f.db
        .update(providerAccountBindings)
        .set({ revokedAt: Date.now() })
        .where(eq(providerAccountBindings.id, work.f.binding.id))
        .run();
    else
      work.f.db
        .update(threads)
        .set({ environmentId: null })
        .where(eq(threads.id, work.developer.thread.id))
        .run();
    expect(() =>
      work.f.db.transaction((tx) =>
        reserveAgentTeamChildTaskInTransaction(tx, {
          parentTaskId: work.reserved.task.id,
          parentGeneration: 0,
          requestGeneration: 0,
          delegationKey: "another-S",
          roleId: "specialist",
          prompt: "No mutable fallback",
        }),
      ),
    ).toThrow(AgentTeamStateError);
    expect(work.f.db.select().from(agentTeamTasks).all()).toHaveLength(3);
  },
);

it("rejects a second persisted fork for the same source yield in real SQLite", () => {
  const work = readyWorker();
  expect(() =>
    work.f.db
      .insert(agentTeamManagedInputs)
      .values({
        ...work.continuation.input,
        id: "forged-fork",
        queuedMessageId: "forged-fork-queue",
      })
      .run(),
  ).toThrow("UNIQUE");
  expect(
    work.f.db
      .select()
      .from(agentTeamManagedInputs)
      .all()
      .filter((input) => input.executionId === work.continuation.execution.id),
  ).toHaveLength(2);
});

it("rejects a revoked specialist binding independently of the still accepted D account", () => {
  const f = fixture({ separateSpecialist: true });
  const dispatched = dispatchReady(f, 6701);
  const developer = bindDeveloper(f, dispatched.reserved.decision.id);
  admit(f.db, developer.queuedMessageId, 6702);
  f.db
    .update(providerAccountBindings)
    .set({ revokedAt: Date.now() })
    .where(eq(providerAccountBindings.id, f.specialistBinding.id))
    .run();
  expect(() =>
    f.db.transaction((tx) =>
      reserveAgentTeamChildTaskInTransaction(tx, {
        parentTaskId: dispatched.reserved.task.id,
        parentGeneration: 0,
        requestGeneration: 0,
        delegationKey: "revoked-S",
        roleId: "specialist",
        prompt: "No account fallback",
      }),
    ),
  ).toThrow("account binding");
  expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
});
