import { ordinaryTablesAtMigration } from "./helpers/rewind.js";
import { providerAccountBindingHistoricalRow } from "./helpers/rewind.js";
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
import { requireAgentTeamControllerScopeContext } from "../src/data/agent-team-controller-graph.js";

import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
  type PermissionMode,
} from "@bb/domain";
import {
  AgentTeamStateError,
  acceptAgentTeamRequestInTransaction,
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  agentTeamManagedInputs,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  agentTeamTasks,
  assertAgentTeamDispatchInTransaction,
  bindAgentTeamGraphDecisionInTransaction,
  bindQueuedTaskRunsToTurnInTransaction,
  captureProviderAccountBindingInTransaction,
  createThread,
  createConnection,
  environments,
  events,
  providerAccountBindings,
  recordAgentTeamResultInTransaction,
  threadRunDispatches,
  getAgentTeamGraphInputDisposition,
  getQueuedThreadMessage,
  projectAgentTeamBindings,
  hosts,
  listAgentTeamChatCapacityReservations,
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
  settleQueuedTaskRunsForTurnInTransaction,
  threads,
  type DbConnection,
  type DbTransaction,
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
    recovery?: boolean;
    rework?: number;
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
      ...(options.recovery ? [role("fixer", "worker", "full")] : []),
    ],
    instructions: { rules: "team rules", revision: 0 },
    limits: {
      maxConcurrentExecutions: 1,
      maxTasks: options.rework !== undefined ? 64 : options.recovery ? 4 : 3,
      maxDepth: 1,
    },
    edges: [],
    execution: {
      mode: "graph-v1",
      graph: {
        version: 2,
        entryNodeId: "controller",
        nodes: [
          { id: "controller", roleId: "chief", kind: "controller" },
          { id: "work", roleId: "developer", kind: "stage" },
          ...(options.recovery
            ? [{ id: "fix", roleId: "fixer", kind: "stage" }]
            : []),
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
            to: options.recovery
              ? { kind: "stage", nodeId: "fix" }
              : { kind: "controller", nodeId: "controller" },
          },
          ...(options.recovery
            ? [
                {
                  id: "fix-success",
                  producer: "stage-outcome",
                  trigger: "success",
                  from: { kind: "stage", nodeId: "fix" },
                  to: { kind: "controller", nodeId: "controller" },
                },
                {
                  id: "fix-failure",
                  producer: "stage-outcome",
                  trigger: "failure",
                  from: { kind: "stage", nodeId: "fix" },
                  to: { kind: "controller", nodeId: "controller" },
                },
              ]
            : []),
          ...(options.rework !== undefined
            ? ["work", ...(options.recovery ? ["fix"] : [])].map((nodeId) => ({
                id: nodeId + "-rework",
                producer: "stage-outcome",
                trigger: "rework",
                from: { kind: "stage", nodeId },
                to: { kind: "stage", nodeId },
              }))
            : []),
        ],
        fanout: "all-matching-edges",
        joins: [],
        limits: {
          maxConcurrentStages: 1,
          maxTransitions:
            options.rework !== undefined ? 64 : options.recovery ? 4 : 2,
          maxVisitsPerNode: options.rework !== undefined ? 32 : 1,
          maxTraversalsPerEdge: options.rework !== undefined ? 32 : 1,
          maxReworksPerBranch: options.rework ?? 0,
          maxControlTurns:
            options.rework !== undefined ? 32 : options.recovery ? 5 : 3,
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
    const registerScope =
      options.rework === undefined
        ? registerAgentTeamControllerGraphScopeInTransaction
        : (dbData.registerAgentTeamControllerReworkGraphScopeInTransaction ??
          registerAgentTeamControllerGraphScopeInTransaction);
    return registerScope(tx, {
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
  const source = {
    providerId: "codex",
    providerSessionId: queue.providerSessionId ?? null,
  };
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
  output = "Immutable native raw report",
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
          text: output,
          status: "completed",
        },
      }),
      createdAt: Date.now(),
    })
    .run();
}
function dispatchReady(
  f: ReturnType<typeof fixture>,
  value: number,
  prompt = "Implement actual queued work",
) {
  const chief = f.bootstrap();
  const running = admit(f.db, chief.bound.input.queuedMessageId, value);
  const reserved = f.db.transaction((tx) =>
    recordAgentTeamControllerDispatchInTransaction(tx, {
      inputId: chief.bound.input.id,
      requestId: running.requestId,
      turnId: running.turnId,
      source: running.source,
      edgeId: "dispatch",
      prompt,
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

function rawDeveloper(
  options: {
    idle?: boolean;
    key?: string;
    db?: DbConnection;
    value?: number;
    recovery?: boolean;
    rework?: number;
    businessPrompt?: string;
    state?: "succeeded" | "failed";
    nativeError?: boolean;
    rawOutput?: string;
    blockBeforeRaw?: "held" | "uncertain";
  } = {},
) {
  const f = fixture({
    key: options.key,
    db: options.db,
    recovery: options.recovery,
    rework: options.rework,
  });
  const value = options.value ?? 7100;
  const work = dispatchReady(f, value + 1, options.businessPrompt);
  const developer = bindDeveloper(f, work.reserved.decision.id);
  const run = admit(f.db, developer.queuedMessageId, value + 2);
  finalMessage(f.db, run, value, options.rawOutput);
  finish(f.db, run, options.state);
  if (options.idle === false)
    f.db
      .update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, developer.thread.id))
      .run();
  if (options.nativeError)
    f.db
      .update(threads)
      .set({ status: "error" })
      .where(eq(threads.id, developer.thread.id))
      .run();
  if (options.blockBeforeRaw === "held")
    f.db
      .insert(dbData.threadRunStates)
      .values({
        threadId: developer.thread.id,
        heldTurnId: run.turnId,
        heldTurnStatus: "failed",
        updatedAt: Date.now(),
      })
      .run();
  if (options.blockBeforeRaw === "uncertain")
    f.db
      .insert(threadRunDispatches)
      .values({
        requestId: "pre-raw-uncertain-" + value,
        threadId: developer.thread.id,
        executionId: "native-error-D-" + value,
        hostId: f.accepted.request.originHostId!,
        state: "uncertain",
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
  const recorded = f.db.transaction((tx) =>
    recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: developer.queuedMessageId,
      requestId: run.requestId,
      turnId: run.turnId,
      source: run.source,
      terminalState: options.state ?? "succeeded",
      output: options.rawOutput ?? "Immutable native raw report",
      outputEventSequence: value,
      outputTruncated: false,
    }),
  );
  if (recorded.result === null) throw new Error("Actual D raw result missing");
  return { f, ...work, developer, run, result: recorded.result };
}
function reconcileRawReview(w: ReturnType<typeof rawDeveloper>) {
  return w.f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: w.developer.inputId,
      now: Date.now(),
    }),
  );
}
function reviewDecisions(w: ReturnType<typeof rawDeveloper>) {
  return w.f.db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.scopeId, w.chief.scopeId))
    .all()
    .filter((d) => d.kind === "review");
}
describe("same-original-chief controller review producers", () => {
  it("recovers an already committed raw D result and binds one exact review on the original chief execution", () => {
    const w = rawDeveloper();
    reconcileRawReview(w);
    expect(reviewDecisions(w)).toHaveLength(1);
    const scan = () =>
      dbData.listAgentTeamControllerResultsNeedingReview?.(w.f.db, {
        limit: 8,
        excludeResultIds: [],
      });
    const args = { resultId: w.result.id, now: Date.now() };
    const reserved = w.f.db.transaction((tx) =>
      dbData.reserveAgentTeamControllerReviewInTransaction?.(tx, args),
    );
    expect(reserved).toMatchObject({
      created: false,
      decision: {
        kind: "review",
        targetKind: "control",
        targetTaskId: w.f.accepted.task.id,
        targetThreadId: w.chief.control.id,
        sourceResultId: w.result.id,
      },
    });
    expect(
      w.f.db.transaction((tx) =>
        dbData.reserveAgentTeamControllerReviewInTransaction?.(tx, args),
      ),
    ).toMatchObject({ created: false, decision: { id: reserved.decision.id } });
    expect(scan()).toEqual([]);
    if (reserved === undefined)
      throw new Error(
        "Review reservation API missing after real producer assertion",
      );
    const bound = w.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction?.(tx, {
        decisionId: reserved.decision.id,
        now: Date.now(),
      }),
    );
    if (bound === undefined)
      throw new Error(
        "Control binding API missing after real producer assertion",
      );
    expect(bound.execution.id).toBe(w.chief.bound.execution.id);
    expect(bound.execution.threadId).toBe(w.chief.control.id);
    expect(bound.execution.queuedMessageId).toBe(
      w.chief.bound.execution.queuedMessageId,
    );
    expect(bound.input).toMatchObject({
      kind: "child-results",
      executionId: w.chief.bound.execution.id,
      resultIds: [w.result.id],
      cancellationIds: [],
    });
    expect(bound.input.queuedMessageId).not.toBe(
      w.chief.bound.input.queuedMessageId,
    );
    expect(
      getAgentTeamGraphInputDisposition(w.f.db, bound.input.id)?.kind,
    ).toBe("controller-review");
    expect(
      w.f.db.transaction((tx) =>
        dbData.bindAgentTeamControllerControlInputInTransaction?.(tx, {
          decisionId: reserved.decision.id,
          now: Date.now(),
        }),
      ),
    ).toMatchObject({
      created: false,
      execution: { id: bound.execution.id },
      input: { id: bound.input.id },
    });
    expect(w.f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
    expect(w.f.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(2);
    expect(w.f.db.select().from(agentTeamTaskResults).all()).toHaveLength(1);
    expect(
      listAgentTeamChatCapacityReservations(w.f.db).map((row) => row.id),
    ).toEqual([w.chief.control.id]);
    const run = admit(w.f.db, bound.input.queuedMessageId, 7103);
    expect(run.queue.threadId).toBe(w.chief.control.id);
    expect(w.f.db.$client.pragma("foreign_key_check")).toEqual([]);
  });
  it("keeps exact raw D unavailable for review while native transport is active, then admits only after authoritative quiescence", () => {
    const w = rawDeveloper({ idle: false });
    expect(
      listAgentTeamChatCapacityReservations(w.f.db).map((row) => row.id),
    ).toEqual([w.developer.thread.id]);
    reconcileRawReview(w);
    expect(reviewDecisions(w)).toEqual([]);
    w.f.db
      .update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, w.developer.thread.id))
      .run();
    w.f.db
      .insert(threadRunDispatches)
      .values({
        requestId: "uncertain-D-review",
        threadId: w.developer.thread.id,
        executionId: "native-D-review",
        hostId: "controller-host",
        state: "uncertain",
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
    reconcileRawReview(w);
    expect(reviewDecisions(w)).toEqual([]);
    w.f.db
      .delete(threadRunDispatches)
      .where(eq(threadRunDispatches.requestId, "uncertain-D-review"))
      .run();
    reconcileRawReview(w);
    expect(reviewDecisions(w)).toHaveLength(1);
    const reserved = reviewDecisions(w)[0]!;
    const bound = w.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction?.(tx, {
        decisionId: reserved.id,
        now: Date.now(),
      }),
    );
    if (bound === undefined)
      throw new Error(
        "Control binding API missing after real producer assertion",
      );
    expect(bound.execution.id).toBe(w.chief.bound.execution.id);
    expect(
      listAgentTeamChatCapacityReservations(w.f.db).map((row) => row.id),
    ).toEqual([w.chief.control.id]);
  });
});

it.each(["generation", "source-run", "scope-epoch"])(
  "does not reserve a controller review from stale %s provenance",
  (kind) => {
    const w = rawDeveloper();
    if (kind === "generation")
      w.f.db
        .update(agentTeamTasks)
        .set({ generation: 1 })
        .where(eq(agentTeamTasks.id, w.result.taskId))
        .run();
    if (kind === "source-run")
      w.f.db
        .update(queuedTaskRuns)
        .set({ turnId: "foreign-turn" })
        .where(eq(queuedTaskRuns.queuedMessageId, w.developer.queuedMessageId))
        .run();
    if (kind === "scope-epoch")
      w.f.db
        .update(agentTeamGraphScopes)
        .set({ cancelEpoch: 1 })
        .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
        .run();
    expect(() =>
      w.f.db.transaction((tx) =>
        dbData.reserveAgentTeamControllerReviewInTransaction(tx, {
          resultId: w.result.id,
          now: Date.now(),
        }),
      ),
    ).toThrow(AgentTeamStateError);
    expect(reviewDecisions(w)).toEqual([]);
  },
);
it("preserves the original chief provider session on review and rejects a revoked accepted account before binding", () => {
  const w = rawDeveloper();
  w.f.db
    .update(threads)
    .set({ providerSessionId: "chief-original-session" })
    .where(eq(threads.id, w.chief.control.id))
    .run();
  reconcileRawReview(w);
  const decision = reviewDecisions(w)[0]!;
  const bound = w.f.db.transaction((tx) =>
    dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
      decisionId: decision.id,
      now: Date.now(),
    }),
  );
  expect(bound.queue?.providerSessionId).toBe("chief-original-session");
  const current = dbData.getAgentTeamGraphRuntimeInputDisposition(w.f.db, {
    executionId: w.chief.bound.execution.id,
  });
  expect(current).toMatchObject({
    kind: "controller-review",
    decisionId: decision.id,
  });
  const other = rawDeveloper({
    key: "revoked-review",
    db: w.f.db,
    value: 7200,
  });
  reconcileRawReview(other);
  const denied = reviewDecisions(other)[0]!;
  other.f.db
    .update(providerAccountBindings)
    .set({ revokedAt: Date.now() })
    .where(eq(providerAccountBindings.id, other.f.binding.id))
    .run();
  expect(() =>
    other.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: denied.id,
        now: Date.now(),
      }),
    ),
  ).toThrow();
  expect(
    other.f.db
      .select()
      .from(agentTeamManagedInputs)
      .all()
      .filter((i) => i.executionId === other.chief.bound.execution.id),
  ).toHaveLength(1);
});
it("finds committed raw stage results after 129 blocked rows and remains read-only after reopen", () => {
  const first = rawDeveloper({
    key: "review-fair-0",
    idle: false,
    value: 8000,
  });
  let healthy: typeof first | undefined;
  for (let index = 0; index < 130; index++) {
    const w =
      index === 0
        ? first
        : rawDeveloper({
            key: "review-fair-" + index,
            db: first.f.db,
            idle: index === 129,
            value: 8000 + index * 10,
          });
    w.f.db
      .update(agentTeamTaskResults)
      .set({ createdAt: index + 1 })
      .where(eq(agentTeamTaskResults.id, w.result.id))
      .run();
    if (index === 129) healthy = w;
  }
  if (healthy === undefined) throw new Error("Actual ready result missing");
  const reopened = createConnection(first.f.db.$client.serialize());
  open.push(reopened);
  for (const db of [first.f.db, reopened]) {
    const before = db.$client.prepare("SELECT total_changes() AS count").get();
    expect(
      dbData.listAgentTeamControllerResultsNeedingReview(db, { limit: 128 }),
    ).toEqual([]);
    expect(
      dbData.listAgentTeamControllerResultsNeedingReview(db, { limit: 128 }),
    ).toEqual([{ resultId: healthy.result.id }]);
    expect(db.$client.prepare("SELECT total_changes() AS count").get()).toEqual(
      before,
    );
  }
}, 60000);
it("finishes a fixed recovery snapshot under continuous later insertions before revisiting earlier ready work", () => {
  const all: ReturnType<typeof rawDeveloper>[] = [];
  for (let index = 0; index < 4; index++) {
    const w = rawDeveloper({
      key: "review-cycle-" + index,
      db: all[0]?.f.db,
      idle: index === 3,
      value: 10000 + index * 10,
    });
    w.f.db
      .update(agentTeamTaskResults)
      .set({ createdAt: index + 1 })
      .where(eq(agentTeamTaskResults.id, w.result.id))
      .run();
    all.push(w);
  }
  const db = all[0]!.f.db;
  expect(
    dbData.listAgentTeamControllerResultsNeedingReview(db, { limit: 2 }),
  ).toEqual([]);
  for (let index = 4; index < 6; index++) {
    const w = rawDeveloper({
      key: "review-cycle-" + index,
      db,
      idle: false,
      value: 10000 + index * 10,
    });
    w.f.db
      .update(agentTeamTaskResults)
      .set({ createdAt: index + 1 })
      .where(eq(agentTeamTaskResults.id, w.result.id))
      .run();
  }
  expect(
    dbData.listAgentTeamControllerResultsNeedingReview(db, { limit: 2 }),
  ).toEqual([{ resultId: all[3]!.result.id }]);
  db.update(threads)
    .set({ status: "idle" })
    .where(eq(threads.id, all[0]!.developer.thread.id))
    .run();
  expect(
    dbData.listAgentTeamControllerResultsNeedingReview(db, { limit: 2 }),
  ).toEqual([{ resultId: all[0]!.result.id }]);
});
it("settles an unverified chief review without inventing a root result or redispatching D", () => {
  const w = rawDeveloper();
  reconcileRawReview(w);
  const decision = reviewDecisions(w)[0]!;
  const bound = w.f.db.transaction((tx) =>
    dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
      decisionId: decision.id,
      now: Date.now(),
    }),
  );
  const run = admit(w.f.db, bound.input.queuedMessageId, 7903);
  finalMessage(w.f.db, run, 7903);
  finish(w.f.db, run);
  const settled = w.f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: bound.input.id,
      now: Date.now(),
    }),
  );
  expect(settled).toEqual({
    handled: true,
    decisionIds: [],
    wakeThreadIds: [],
  });
  expect(
    w.f.db
      .select()
      .from(agentTeamTaskResults)
      .all()
      .map((result) => result.taskId),
  ).toEqual([w.result.taskId]);
  expect(w.f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
  expect(
    w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .filter((d) => d.kind === "finalize" || d.kind === "result-edge"),
  ).toEqual([]);
  expect(listAgentTeamChatCapacityReservations(w.f.db)).toEqual([]);
});

function admittedReview(
  options: {
    recovery?: boolean;
    rework?: number;
    businessPrompt?: string;
    db?: DbConnection;
    state?: "succeeded" | "failed";
    rawOutput?: string;
  } = {},
) {
  const w = rawDeveloper(options);
  reconcileRawReview(w);
  const decision = reviewDecisions(w)[0]!;
  const bound = w.f.db.transaction((tx) =>
    dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
      decisionId: decision.id,
      now: Date.now(),
    }),
  );
  const run = admit(w.f.db, bound.input.queuedMessageId, 12003);
  const verify = {
    resultId: w.result.id,
    verdict: "accepted" as const,
    evidence: {
      summary: "Inspected the native report and recorded checks",
      references: ["artifact:verified-checks"],
    },
    verifier: { kind: "managed-input" as const, inputId: bound.input.id },
  };
  return {
    ...w,
    reviewDecision: decision,
    review: bound,
    reviewRun: run,
    verify,
  };
}
it("atomically accepts exact D success and reserves one explicit final input without a second chief execution", () => {
  const w = admittedReview();
  const result = w.f.db.transaction((tx) =>
    dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
  );
  const effects = () =>
    w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .filter((d) => d.kind === "finalize");
  expect(effects()).toHaveLength(1);
  expect(result).toMatchObject({
    verdict: "accepted",
    verifierInputId: w.review.input.id,
  });
  expect(effects()[0]).toMatchObject({
    sourceResultId: w.result.id,
    verifierInputId: w.review.input.id,
    targetTaskId: w.f.accepted.task.id,
    targetThreadId: w.chief.control.id,
    capacityState: "dormant",
  });
  expect(
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
    ).id,
  ).toBe(result.id);
  expect(effects()).toHaveLength(1);
  expect(() =>
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, {
        ...w.verify,
        evidence: { ...w.verify.evidence, summary: "Changed evidence" },
      }),
    ),
  ).toThrow(AgentTeamStateError);
  expect(w.f.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(2);
  expect(w.f.db.select().from(agentTeamTaskResults).all()).toHaveLength(1);
});
it("rolls verdict and effects back together when the compiled transition budget cannot reserve the success outcome", () => {
  const w = admittedReview();
  w.f.db
    .update(agentTeamGraphScopes)
    .set({ transitionCount: 2 })
    .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
    .run();
  expect(() =>
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
    ),
  ).toThrow(AgentTeamStateError);
  expect(
    w.f.db
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, w.result.id))
      .get(),
  ).toMatchObject({ verdict: "unverified", verifiedAt: null });
  expect(
    w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .filter((d) => d.kind === "finalize" || d.kind === "result-edge"),
  ).toEqual([]);
});
it("rejects unsupported rejected-report rework before committing any verdict or business route", () => {
  const w = admittedReview();
  expect(() =>
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, {
        ...w.verify,
        verdict: "rejected",
      }),
    ),
  ).toThrow(AgentTeamStateError);
  expect(
    w.f.db
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, w.result.id))
      .get(),
  ).toMatchObject({ verdict: "unverified", verifiedAt: null });
  expect(
    w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .filter((d) => d.kind === "finalize" || d.kind === "result-edge"),
  ).toEqual([]);
});
it("accepts a failed D report as the compiled failure outcome and reserves exactly one dormant F under the same chief", () => {
  const w = admittedReview({ recovery: true, state: "failed" });
  w.f.db.transaction((tx) =>
    dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
  );
  const effects = () =>
    w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .filter((d) => d.kind === "result-edge");
  expect(effects()).toHaveLength(1);
  expect(effects()[0]).toMatchObject({
    sourceResultId: w.result.id,
    verifierInputId: w.review.input.id,
    edgeId: "failure",
    targetNodeId: "fix",
    targetRoleId: "fixer",
    capacityState: "dormant",
  });
  expect(
    w.f.db
      .select()
      .from(agentTeamTasks)
      .where(eq(agentTeamTasks.id, effects()[0]!.targetTaskId))
      .get(),
  ).toMatchObject({ parentTaskId: w.f.accepted.task.id, roleId: "fixer" });
  expect(
    listAgentTeamChatCapacityReservations(w.f.db).map((row) => row.id),
  ).toEqual([w.chief.control.id]);
  expect(() =>
    w.f.db.transaction((tx) =>
      dbData.holdAgentTeamGraphDecisionCapacityInTransaction(tx, {
        decisionId: effects()[0]!.id,
        now: Date.now(),
      }),
    ),
  ).toThrow(AgentTeamStateError);
  w.f.db.transaction((tx) =>
    dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
  );
  expect(effects()).toHaveLength(1);
});
it.each([false, true])(
  "rejects direct owner verification of raw D before or during controller review=%s",
  (duringReview) => {
    const w = duringReview ? admittedReview() : rawDeveloper();
    expect(() =>
      w.f.db.transaction((tx) =>
        dbData.verifyAgentTeamResultInTransaction(tx, {
          resultId: w.result.id,
          verdict: "accepted",
          evidence: {
            summary: "Owner is not the graph review producer",
            references: ["artifact:owner-attempt"],
          },
          verifier: { kind: "owner" },
        }),
      ),
    ).toThrow(AgentTeamStateError);
    expect(
      w.f.db
        .select()
        .from(agentTeamTaskResults)
        .where(eq(agentTeamTaskResults.id, w.result.id))
        .get(),
    ).toMatchObject({ verdict: "unverified", verifiedAt: null });
    expect(
      w.f.db
        .select()
        .from(agentTeamGraphDecisions)
        .all()
        .filter((d) => d.kind === "finalize" || d.kind === "result-edge"),
    ).toEqual([]);
  },
);
it("does not replay a verified graph report whose atomic producer receipt was removed", () => {
  const w = admittedReview();
  w.f.db.transaction((tx) =>
    dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
  );
  w.f.db
    .delete(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.kind, "finalize"))
    .run();
  expect(() =>
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
    ),
  ).toThrow(AgentTeamStateError);
});
it("replays the exact native controller verify wrapper and releases its review before admitting one explicit final input", () => {
  const w = admittedReview();
  const command = {
    inputId: w.review.input.id,
    requestId: w.reviewRun.requestId,
    turnId: w.reviewRun.turnId,
    source: w.reviewRun.source,
    resultId: w.result.id,
    verdict: w.verify.verdict,
    evidence: w.verify.evidence,
    now: Date.now(),
  };
  const first = w.f.db.transaction((tx) =>
    dbData.verifyAgentTeamControllerResultInTransaction(tx, command),
  );
  const replay = w.f.db.transaction((tx) =>
    dbData.verifyAgentTeamControllerResultInTransaction(tx, command),
  );
  expect(replay.result.id).toBe(first.result.id);
  expect(replay.decisionIds).toEqual(first.decisionIds);
  expect(() =>
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamControllerResultInTransaction(tx, {
        ...command,
        source: { ...command.source, providerSessionId: "foreign-session" },
      }),
    ),
  ).toThrow(AgentTeamStateError);
  const finalDecision = w.f.db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.kind, "finalize"))
    .get()!;
  expect(() =>
    w.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: finalDecision.id,
        now: Date.now(),
      }),
    ),
  ).toThrow(AgentTeamStateError);
  finish(w.f.db, w.reviewRun);
  const settled = w.f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: w.review.input.id,
      now: Date.now(),
    }),
  );
  expect(settled).toMatchObject({
    handled: true,
    decisionIds: [finalDecision.id],
  });
  expect(listAgentTeamChatCapacityReservations(w.f.db)).toEqual([]);
  const final = w.f.db.transaction((tx) =>
    dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
      decisionId: finalDecision.id,
      now: Date.now(),
    }),
  );
  expect(final.execution.id).toBe(w.chief.bound.execution.id);
  expect(final.input.id).not.toBe(w.review.input.id);
  expect(final.input.resultIds).toEqual([]);
  expect(w.f.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(2);
  const run = admit(w.f.db, final.input.queuedMessageId, 13005);
  finalMessage(w.f.db, run, 13005);
  finish(w.f.db, run);
  expect(
    w.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: final.input.id,
        now: Date.now(),
      }),
    ),
  ).toMatchObject({ handled: false });
  const root = w.f.db.transaction((tx) =>
    dbData.recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: final.input.queuedMessageId,
      requestId: run.requestId,
      turnId: run.turnId,
      source: run.source,
      terminalState: "succeeded",
      output: "Immutable native raw report",
      outputEventSequence: 13005,
      outputTruncated: false,
    }),
  );
  expect(root.result).toMatchObject({
    taskId: w.f.accepted.task.id,
    inputId: final.input.id,
    verdict: "unverified",
    verifierInputId: null,
  });
  if (root.result === null) throw new Error("Actual root final report missing");
  expect(
    w.f.db
      .select()
      .from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
      .get(),
  ).toMatchObject({ phase: "closed", currentControlInputId: final.input.id });
  const delivered = w.f.db.transaction((tx) =>
    dbData.deliverAgentTeamResultToOriginInTransaction(tx, {
      resultId: root.result!.id,
    }),
  );
  expect(delivered.receipt.status).toBe("delivered");
  expect(
    w.f.db.transaction((tx) =>
      dbData.deliverAgentTeamResultToOriginInTransaction(tx, {
        resultId: root.result!.id,
      }),
    ),
  ).toMatchObject({ created: false, receipt: { status: "delivered" } });
  expect(
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, {
        resultId: root.result!.id,
        verdict: "accepted",
        evidence: {
          summary: "Owner reviewed final report",
          references: ["artifact:final-owner-review"],
        },
        verifier: { kind: "owner" },
      }),
    ),
  ).toMatchObject({ verdict: "accepted", verifierKind: "owner" });
});
it.each(["succeeded", "failed"] as const)(
  "settles D failed review before one real F whose %s raw report returns to the original chief",
  (state) => {
    const w = admittedReview({ recovery: true, state: "failed" });
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
    );
    const effect = w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.kind, "result-edge"))
      .get()!;
    finish(w.f.db, w.reviewRun);
    expect(
      w.f.db.transaction((tx) =>
        reconcileAgentTeamControllerInputInTransaction(tx, {
          inputId: w.review.input.id,
          now: Date.now(),
        }),
      ),
    ).toMatchObject({ handled: true, decisionIds: [effect.id] });
    const fixer = bindDeveloper(w.f, effect.id);
    const execution = w.f.db
      .select()
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.threadId, fixer.thread.id))
      .get()!;
    expect(
      dbData.getAgentTeamGraphRuntimeInstructions(w.f.db, {
        executionId: execution.id,
      }),
    ).toMatchObject({ systemPrompt: "fixer prompt" });
    const run = admit(w.f.db, fixer.queuedMessageId, 14004);
    finalMessage(w.f.db, run, 14004);
    finish(w.f.db, run, state);
    const report = w.f.db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: fixer.queuedMessageId,
        requestId: run.requestId,
        turnId: run.turnId,
        source: run.source,
        terminalState: state,
        output: "Immutable native raw report",
        outputEventSequence: 14004,
        outputTruncated: false,
      }),
    );
    if (report.result === null) throw new Error("Actual F raw report missing");
    w.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: fixer.inputId,
        now: Date.now(),
      }),
    );
    const review = w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .find(
        (d) => d.kind === "review" && d.sourceResultId === report.result!.id,
      )!;
    const bound = w.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: review.id,
        now: Date.now(),
      }),
    );
    expect(bound.execution.id).toBe(w.chief.bound.execution.id);
    expect(bound.input.resultIds).toEqual([report.result.id]);
    const resumed = admit(w.f.db, bound.input.queuedMessageId, 14005);
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamControllerResultInTransaction(tx, {
        inputId: bound.input.id,
        requestId: resumed.requestId,
        turnId: resumed.turnId,
        source: resumed.source,
        resultId: report.result!.id,
        verdict: "accepted",
        evidence: {
          summary: "Checked recovery output",
          references: ["artifact:F-checked"],
        },
        now: Date.now(),
      }),
    );
    finish(w.f.db, resumed);
    w.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: bound.input.id,
        now: Date.now(),
      }),
    );
    const final = w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.kind, "finalize"))
      .get()!;
    expect(final).toMatchObject({
      sourceResultId: report.result.id,
      verifierInputId: bound.input.id,
    });
    expect(w.f.db.select().from(agentTeamTasks).all()).toHaveLength(3);
    expect(w.f.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(3);
  },
);
function readyFinalInput() {
  const w = admittedReview();
  w.f.db.transaction((tx) =>
    dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
  );
  finish(w.f.db, w.reviewRun);
  w.f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: w.review.input.id,
      now: Date.now(),
    }),
  );
  const decision = w.f.db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.kind, "finalize"))
    .get()!;
  const final = w.f.db.transaction((tx) =>
    dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
      decisionId: decision.id,
      now: Date.now(),
    }),
  );
  return { ...w, finalDecision: decision, final };
}
it.each(["failed", "cancelled"] as const)(
  "does not fabricate a root report from a %s final native turn",
  (state) => {
    const w = readyFinalInput();
    const run = admit(w.f.db, w.final.input.queuedMessageId, 15005);
    finalMessage(w.f.db, run, 15005);
    finish(w.f.db, run, state);
    expect(
      w.f.db.transaction((tx) =>
        reconcileAgentTeamControllerInputInTransaction(tx, {
          inputId: w.final.input.id,
          now: Date.now(),
        }),
      ),
    ).toMatchObject({ handled: true });
    expect(w.f.db.select().from(agentTeamTaskResults).all()).toHaveLength(1);
    if (state === "failed")
      expect(listAgentTeamChatCapacityReservations(w.f.db)).toEqual([]);
  },
);
it("does not create an empty final report without a native final message and recovers after the message is persisted", () => {
  const w = readyFinalInput();
  const run = admit(w.f.db, w.final.input.queuedMessageId, 16005);
  finish(w.f.db, run);
  w.f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: w.final.input.id,
      now: Date.now(),
    }),
  );
  expect(() =>
    w.f.db.transaction((tx) =>
      recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: w.final.input.queuedMessageId,
        requestId: run.requestId,
        turnId: run.turnId,
        source: run.source,
        terminalState: "succeeded",
        output: "",
        outputEventSequence: null,
        outputTruncated: false,
      }),
    ),
  ).toThrow(AgentTeamStateError);
  expect(w.f.db.select().from(agentTeamTaskResults).all()).toHaveLength(1);
  finalMessage(w.f.db, run, 16005);
  expect(
    dbData
      .listAgentTeamInputsNeedingReconciliation(w.f.db, { limit: 128 })
      .some((entry) => entry.input.id === w.final.input.id),
  ).toBe(true);
  const root = w.f.db.transaction((tx) =>
    recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: w.final.input.queuedMessageId,
      requestId: run.requestId,
      turnId: run.turnId,
      source: run.source,
      terminalState: "succeeded",
      output: "Immutable native raw report",
      outputEventSequence: 16005,
      outputTruncated: false,
    }),
  );
  expect(root.result).toMatchObject({
    inputId: w.final.input.id,
    taskId: w.f.accepted.task.id,
    verdict: "unverified",
  });
});
it("retains the final claim and creates no root result while its exact native delivery remains uncertain", () => {
  const w = readyFinalInput();
  const run = admit(w.f.db, w.final.input.queuedMessageId, 17005);
  finalMessage(w.f.db, run, 17005);
  finish(w.f.db, run);
  w.f.db
    .insert(threadRunDispatches)
    .values({
      requestId: "uncertain-final",
      threadId: w.chief.control.id,
      executionId: "native-final",
      hostId: "controller-host",
      state: "uncertain",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  expect(
    w.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: w.final.input.id,
        now: Date.now(),
      }),
    ),
  ).toMatchObject({ handled: true });
  expect(w.f.db.select().from(agentTeamTaskResults).all()).toHaveLength(1);
  expect(
    listAgentTeamChatCapacityReservations(w.f.db).map((row) => row.id),
  ).toEqual([w.chief.control.id]);
});
it("fences an already reserved finalization when request Stop advances the cancellation epoch before binding", () => {
  const w = admittedReview();
  w.f.db.transaction((tx) =>
    dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
  );
  const decision = w.f.db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.kind, "finalize"))
    .get()!;
  w.f.db.transaction((tx) =>
    dbData.cancelAgentTeamTaskTreeInTransaction(tx, {
      taskId: w.f.accepted.task.id,
      expectedGeneration: 0,
    }),
  );
  expect(() =>
    w.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: decision.id,
        now: Date.now(),
      }),
    ),
  ).toThrow(AgentTeamStateError);
  expect(w.f.db.select().from(agentTeamTaskResults).all()).toHaveLength(1);
  expect(w.f.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(2);
});
it("treats a historical review terminal as read-only after the explicit final input owns the chief", () => {
  const w = readyFinalInput();
  const before = w.f.db
    .select()
    .from(agentTeamGraphScopes)
    .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
    .get();
  const changes = () =>
    w.f.db.$client.prepare("SELECT total_changes() AS count").get();
  const beforeChanges = changes();
  expect(
    w.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: w.review.input.id,
        now: Date.now(),
      }),
    ),
  ).toEqual({ handled: true, decisionIds: [], wakeThreadIds: [] });
  expect(
    w.f.db
      .select()
      .from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
      .get(),
  ).toEqual(before);
  expect(changes()).toEqual(beforeChanges);
  expect(
    listAgentTeamChatCapacityReservations(w.f.db).map((row) => row.id),
  ).toEqual([w.chief.control.id]);
});

it("settles exact failed native D in error status and creates a review only after preexisting uncertainty clears", () => {
  const w = rawDeveloper({
    state: "failed",
    nativeError: true,
    blockBeforeRaw: "uncertain",
  });
  reconcileRawReview(w);
  expect(reviewDecisions(w)).toEqual([]);
  expect(
    listAgentTeamChatCapacityReservations(w.f.db).map((row) => row.id),
  ).toEqual([w.developer.thread.id]);
  w.f.db
    .delete(threadRunDispatches)
    .where(eq(threadRunDispatches.threadId, w.developer.thread.id))
    .run();
  reconcileRawReview(w);
  expect(reviewDecisions(w)).toHaveLength(1);
  const decision = reviewDecisions(w)[0]!;
  const bound = w.f.db.transaction((tx) =>
    dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
      decisionId: decision.id,
      now: Date.now(),
    }),
  );
  expect(bound.execution.id).toBe(w.chief.bound.execution.id);
  expect(
    listAgentTeamChatCapacityReservations(w.f.db).map((row) => row.id),
  ).toEqual([w.chief.control.id]);
});
it("does not treat an error-status failed D with a foreign native turn as settled", () => {
  const w = rawDeveloper({
    state: "failed",
    nativeError: true,
    blockBeforeRaw: "held",
  });
  w.f.db
    .delete(dbData.threadRunStates)
    .where(eq(dbData.threadRunStates.threadId, w.developer.thread.id))
    .run();
  w.f.db
    .update(queuedTaskRuns)
    .set({ turnId: "foreign-failed-turn" })
    .where(eq(queuedTaskRuns.queuedMessageId, w.developer.queuedMessageId))
    .run();
  expect(() => reconcileRawReview(w)).toThrow(AgentTeamStateError);
  expect(reviewDecisions(w)).toEqual([]);
  expect(
    listAgentTeamChatCapacityReservations(w.f.db).map((row) => row.id),
  ).toEqual([w.developer.thread.id]);
});
it("releases a genuinely failed final native turn in error status without creating any root report", () => {
  const w = readyFinalInput();
  const run = admit(w.f.db, w.final.input.queuedMessageId, 18005);
  finish(w.f.db, run, "failed");
  w.f.db
    .update(threads)
    .set({ status: "error" })
    .where(eq(threads.id, w.chief.control.id))
    .run();
  expect(
    w.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: w.final.input.id,
        now: Date.now(),
      }),
    ),
  ).toMatchObject({ handled: true });
  expect(listAgentTeamChatCapacityReservations(w.f.db)).toEqual([]);
  expect(w.f.db.select().from(agentTeamTaskResults).all()).toHaveLength(1);
});
it.each([
  "generation",
  "nonterminal",
  "held",
  "Stop",
  "session",
  "provider",
  "missing-turn",
])(
  "does not release error-status D while %s authority is unresolved",
  (state) => {
    const w = rawDeveloper({
      state: "failed",
      nativeError: true,
      blockBeforeRaw: "held",
    });
    if (state !== "held")
      w.f.db
        .delete(dbData.threadRunStates)
        .where(eq(dbData.threadRunStates.threadId, w.developer.thread.id))
        .run();
    if (state === "generation")
      w.f.db
        .update(agentTeamTasks)
        .set({ generation: 1 })
        .where(eq(agentTeamTasks.id, w.result.taskId))
        .run();
    if (state === "nonterminal")
      w.f.db
        .update(queuedTaskRuns)
        .set({ state: "running" })
        .where(eq(queuedTaskRuns.queuedMessageId, w.developer.queuedMessageId))
        .run();
    if (state === "Stop")
      w.f.db
        .insert(dbData.threadRunStates)
        .values({
          threadId: w.developer.thread.id,
          stopReason: "manual-stop",
          stopRequestedAt: Date.now(),
          updatedAt: Date.now(),
        })
        .run();
    if (state === "session")
      w.f.db
        .update(threads)
        .set({ providerSessionId: "foreign-current-session" })
        .where(eq(threads.id, w.developer.thread.id))
        .run();
    if (state === "provider")
      w.f.db
        .update(threads)
        .set({ providerId: "foreign-current-provider" })
        .where(eq(threads.id, w.developer.thread.id))
        .run();
    if (state === "missing-turn")
      w.f.db
        .update(queuedTaskRuns)
        .set({ turnId: null })
        .where(eq(queuedTaskRuns.queuedMessageId, w.developer.queuedMessageId))
        .run();
    if (
      state === "generation" ||
      state === "nonterminal" ||
      state === "missing-turn"
    )
      expect(() => reconcileRawReview(w)).toThrow(AgentTeamStateError);
    else reconcileRawReview(w);
    expect(reviewDecisions(w)).toEqual([]);
    expect(
      w.f.db
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, w.reserved.decision.id))
        .get(),
    ).toMatchObject({ capacityState: "held" });
  },
);
it.each(["model", "reasoning", "permission", "queued-permission", "account"])(
  "does not admit a bound recovery F after frozen %s authority changes",
  (kind) => {
    const w = admittedReview({ recovery: true, state: "failed" });
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
    );
    const effect = w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.kind, "result-edge"))
      .get()!;
    finish(w.f.db, w.reviewRun);
    w.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: w.review.input.id,
        now: Date.now(),
      }),
    );
    const fixer = bindDeveloper(w.f, effect.id);
    if (kind === "model")
      w.f.db
        .update(threads)
        .set({ modelOverride: "foreign-fixer-model" })
        .where(eq(threads.id, fixer.thread.id))
        .run();
    if (kind === "reasoning")
      w.f.db
        .update(threads)
        .set({ reasoningLevelOverride: "low" })
        .where(eq(threads.id, fixer.thread.id))
        .run();
    if (kind === "permission")
      w.f.db
        .update(agentTeamTasks)
        .set({ permissionCeiling: "accept-edits" })
        .where(eq(agentTeamTasks.id, effect.targetTaskId))
        .run();
    if (kind === "queued-permission")
      w.f.db
        .update(queuedThreadMessages)
        .set({ permissionMode: "accept-edits" })
        .where(eq(queuedThreadMessages.id, fixer.queuedMessageId))
        .run();
    if (kind === "account")
      w.f.db
        .update(providerAccountBindings)
        .set({ revokedAt: Date.now() })
        .where(eq(providerAccountBindings.id, w.f.binding.id))
        .run();
    expect(() =>
      w.f.db.transaction((tx) =>
        assertAgentTeamDispatchInTransaction(tx, {
          threadId: fixer.thread.id,
          queuedMessageIds: [fixer.queuedMessageId],
        }),
      ),
    ).toThrow(AgentTeamStateError);
    expect(
      w.f.db
        .select()
        .from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, fixer.queuedMessageId))
        .get(),
    ).toMatchObject({ state: "queued", requestId: null });
  },
);

it("freezes the full stored failure report and complete verification evidence into F input beyond an inline excerpt", () => {
  const tail = "CRITICAL-FAILURE-DIAGNOSTIC-AFTER-8192";
  const w = admittedReview({
    recovery: true,
    state: "failed",
    rawOutput: "Failure head\n" + "x".repeat(9000) + "\n" + tail,
  });
  const evidence = {
    summary: "Checked full failure report",
    references: [
      "artifact:a",
      "artifact:b",
      "artifact:c",
      "artifact:d",
      "artifact:required-fifth-reference",
    ],
  };
  w.f.db.transaction((tx) =>
    dbData.verifyAgentTeamResultInTransaction(tx, { ...w.verify, evidence }),
  );
  const effect = w.f.db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.kind, "result-edge"))
    .get()!;
  const input = JSON.stringify(effect.input);
  expect(input).toContain(tail);
  expect(input).toContain("artifact:required-fifth-reference");
  expect(input).toContain("stored raw report");
  expect(
    w.f.db
      .select()
      .from(agentTeamTasks)
      .where(eq(agentTeamTasks.id, effect.targetTaskId))
      .get()!.prompt.length,
  ).toBeLessThanOrEqual(100_000);
});
it("rolls oversized complete F context back before verdict, task, wait epoch or route mutation", () => {
  const w = admittedReview({
    recovery: true,
    state: "failed",
    rawOutput: "x".repeat(65_536),
  });
  const evidence = {
    summary: "Every reference remains part of the complete context",
    references: Array.from({ length: 100 }, (_, index) =>
      ("artifact:" + index + ":").padEnd(1000, "x"),
    ),
  };
  const before = w.f.db
    .select()
    .from(agentTeamGraphScopes)
    .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
    .get();
  expect(() =>
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, { ...w.verify, evidence }),
    ),
  ).toThrow(AgentTeamStateError);
  expect(
    w.f.db
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, w.result.id))
      .get(),
  ).toMatchObject({ verdict: "unverified", verifiedAt: null });
  expect(w.f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
  expect(
    w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .filter((d) => d.kind === "result-edge"),
  ).toEqual([]);
  expect(
    w.f.db
      .select()
      .from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
      .get(),
  ).toEqual(before);
});

type RawRow = Record<string, string | number | null>;
const migrationDirectories: string[] = [];
afterEach(() => {
  for (const dir of migrationDirectories.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function upgradeFixture(
  recovery: boolean,
  options: {
    priorVersion?: 192 | 193;
    rework?: 0 | 1;
    mixedRecovery?: boolean;
  } = {},
) {
  let w =
    options.rework === undefined
      ? recovery
        ? admittedReview({ recovery: true, state: "failed" })
        : readyFinalInput()
      : admittedReview({
          rework: options.rework,
          recovery: options.mixedRecovery ?? recovery,
        });
  let rejectedOutcome: ReturnType<typeof rejectedReview> | null = null;
  if (options.rework !== undefined) {
    rejectedOutcome = rejectedReview(w);
    if (options.mixedRecovery) {
      w = stageAfterReview(w, rejectedOutcome.decisionIds[0]!, 31000, "failed");
      w.f.db.transaction((tx) =>
        dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
      );
      rejectedOutcome = null;
    }
  } else if (recovery)
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
    );
  const compiledBefore = JSON.stringify(
    requireAgentTeamControllerScopeContext(w.f.db, w.chief.scopeId).compiled,
  );
  fixture({ db: w.f.db, key: "-manual-upgrade", manual: true });
  const graph1 = agentTeamDefinitionSchema.parse({
    ...w.f.definition,
    id: "graph1-upgrade",
    roles: w.f.definition.roles.map((role) => ({
      ...role,
      permissionMode: "full",
    })),
    execution: {
      mode: "graph-v1",
      graph: {
        version: 1,
        entryNodeId: "graph1-stage",
        nodes: [{ id: "graph1-stage", roleId: "developer" }],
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
  saveAgentTeamDefinition(w.f.db, {
    definition: graph1,
    expectedRevision: null,
  });
  const selected = w.f.db
    .select()
    .from(projectAgentTeamBindings)
    .where(eq(projectAgentTeamBindings.projectId, PERSONAL_PROJECT_ID))
    .get()!;
  setProjectAgentTeam(w.f.db, {
    projectId: PERSONAL_PROJECT_ID,
    teamId: graph1.id,
    expectedRevision: selected.revision,
  });
  const graph1Origin = createThread(w.f.db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "controller-env",
    providerId: "codex",
    status: "idle",
  });
  const graph1Accepted = w.f.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, {
      projectId: PERSONAL_PROJECT_ID,
      originThreadId: graph1Origin.id,
      originRequestId: "graph1-upgrade",
      idempotencyKey: "graph1-upgrade",
      input: [
        { type: "text", text: "Preserved graph1 accepted input", mentions: [] },
      ],
      permissionCeiling: "full",
    }),
  );
  createThread(w.f.db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "controller-env",
    providerId: "codex",
    status: "pending",
    parentThreadId: graph1Origin.id,
    beforeCommit: ({ tx, threadId }) => {
      const registered = dbData.registerAgentTeamGraphScopeInTransaction(tx, {
        requestId: graph1Accepted.request.id,
        requestGeneration: 0,
        ownerTaskId: graph1Accepted.task.id,
        ownerGeneration: 0,
        controlThreadId: threadId,
        now: Date.now(),
      });
      dbData.reserveAgentTeamGraphBootstrapDecisionInTransaction(tx, {
        scopeId: registered.scope.id,
        now: Date.now(),
      });
    },
  });

  const dir = mkdtempSync(join(tmpdir(), "m4-rework-0193-"));
  migrationDirectories.push(dir);
  const current = fileURLToPath(new URL("../drizzle", import.meta.url));
  const historical = join(dir, "migrations");
  mkdirSync(join(historical, "meta"), { recursive: true });
  const journal = JSON.parse(
    readFileSync(join(current, "meta/_journal.json"), "utf8"),
  );
  journal.entries = journal.entries.filter(
    (entry: { idx: number }) => entry.idx <= (options.priorVersion ?? 192),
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
  const tables = ordinaryTablesAtMigration(w.f.db, options.priorVersion ?? 192);
  const introducedDecisionColumns = [
    ...((options.priorVersion ?? 192) < 193
      ? ["review_rework_disposition"]
      : []),
    ...(w.f.db.$client
      .prepare(
        "SELECT name FROM pragma_table_info('agent_team_graph_decisions') WHERE name='review_accepted_outcome_disposition'",
      )
      .get() === undefined
      ? []
      : ["review_accepted_outcome_disposition"]),
  ];
  const introducedColumns: Record<string, string[]> = {
    agent_team_requests: ["workspace_snapshot"],
    agent_team_graph_decisions: introducedDecisionColumns,
  };
  for (const [table, columns] of Object.entries({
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
    introducedColumns[table] = [
      ...(introducedColumns[table] ?? []),
      ...columns.filter(
        (column) =>
          w.f.db.$client
            .prepare(
              `SELECT name FROM pragma_table_info('${table}') WHERE name=?`,
            )
            .get(column) !== undefined,
      ),
    ];
  const rows = Object.fromEntries(
    tables.map((table) => [
      table,
      w.f.db.$client
        .prepare<[], RawRow>(`SELECT * FROM "${table}" `)
        .all()
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).filter(
              ([key]) => !introducedColumns[table]?.includes(key),
            ),
          ),
        ),
    ]),
  );
  const indexes = w.f.db.$client
    .prepare(
      "SELECT name,sql FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const path = join(dir, "database.sqlite");
  const old = createConnection(path);
  old.$client.exec(
    "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL)",
  );
  old.$client.pragma("foreign_keys = OFF");
  drizzleMigrate(old, { migrationsFolder: historical });
  for (const table of tables) old.$client.exec(`DELETE FROM "${table}"`);
  for (const table of tables)
    for (const row of rows[table]!) {
      const historicalRow = providerAccountBindingHistoricalRow(table, row);
      const names = Object.keys(historicalRow)
        .map((name) => '"' + name + '"')
        .join(",");
      old.$client
        .prepare(
          `INSERT INTO "${table}" (${names}) VALUES (${Object.keys(
            historicalRow,
          )
            .map(() => "?")
            .join(",")})`,
        )
        .run(...Object.values(historicalRow));
    }
  old.$client.pragma("foreign_keys = ON");
  expect(old.$client.pragma("foreign_key_check")).toEqual([]);
  expect(
    old.$client
      .prepare(
        "SELECT name FROM pragma_table_info('agent_team_graph_decisions') WHERE name='review_rework_disposition'",
      )
      .get(),
  ).toEqual(
    (options.priorVersion ?? 192) < 193
      ? undefined
      : { name: "review_rework_disposition" },
  );
  expect(
    old.$client
      .prepare(
        "SELECT name FROM pragma_table_info('agent_team_graph_decisions') WHERE name='review_accepted_outcome_disposition'",
      )
      .get(),
  ).toBeUndefined();
  old.$client.close();
  return {
    w,
    path,
    rows,
    tables,
    indexes,
    compiledBefore,
    introducedDecisionColumns,
    introducedColumns,
    rejectedOutcome,
  };
}

it.each([false, true])(
  "M4 rework migration preserves every populated legacy SQL byte on reopen (recovery=%s)",
  (recovery) => {
    const f = upgradeFixture(recovery);
    const upgraded = createConnection(f.path);
    try {
      dbData.migrate(upgraded);
    } finally {
      upgraded.$client.close();
    }
    const reopened = createConnection(f.path);
    open.push(reopened);
    dbData.migrate(reopened);
    expect(
      reopened.$client
        .prepare(
          "SELECT name FROM pragma_table_info('agent_team_graph_decisions') WHERE name='review_rework_disposition'",
        )
        .get(),
    ).toEqual({ name: "review_rework_disposition" });
    for (const table of f.tables)
      expect(
        reopened.$client.prepare(`SELECT * FROM "${table}" `).all(),
      ).toEqual(
        f.rows[table]!.map((row) => ({
          ...row,
          ...Object.fromEntries(
            (f.introducedColumns[table] ?? []).map((column) => [column, null]),
          ),
        })),
      );
    expect(
      reopened.$client
        .prepare(
          "SELECT name,sql FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all(),
    ).toEqual(f.indexes);
    expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
    expect(reopened.$client.pragma("foreign_keys", { simple: true })).toBe(1);
    const context = requireAgentTeamControllerScopeContext(
      reopened,
      f.w.chief.scopeId,
    );
    expect(context.scope.compilerVersion).toBe("controller-sequential-v1");
    expect(JSON.stringify(context.compiled)).toBe(f.compiledBefore);
    expect(() =>
      reopened.transaction((tx) =>
        dbData.verifyAgentTeamResultInTransaction(tx, f.w.verify),
      ),
    ).not.toThrow();
    for (const table of f.tables)
      expect(
        reopened.$client.prepare(`SELECT * FROM "${table}" `).all(),
      ).toEqual(
        f.rows[table]!.map((row) => ({
          ...row,
          ...Object.fromEntries(
            (f.introducedColumns[table] ?? []).map((column) => [column, null]),
          ),
        })),
      );
  },
);

it("M4 rework migration admits only supported compiler literals without weakening target/index contracts", () => {
  const w = admittedReview();
  expect(() =>
    w.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_scopes SET compiler_version='controller-sequential-rework-v1' WHERE id=?",
      )
      .run(w.chief.scopeId),
  ).not.toThrow();
  expect(() =>
    w.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_scopes SET compiler_version='arbitrary' WHERE id=?",
      )
      .run(w.chief.scopeId),
  ).toThrow();
  expect(() =>
    w.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_decisions SET target_task_id=NULL WHERE id=?",
      )
      .run(w.reviewDecision.id),
  ).toThrow();
  expect(() =>
    w.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_decisions SET target_thread_id=NULL WHERE id=?",
      )
      .run(w.reviewDecision.id),
  ).toThrow();
});

it("M4 rework migration stores exhausted disposition on real review with no fake target and rejects malformed receipts", () => {
  const w = admittedReview();
  const statement = w.f.db.$client.prepare(
    "UPDATE agent_team_graph_decisions SET review_rework_disposition=? WHERE id=?",
  );
  const receipt = {
    version: 1,
    kind: "budget-exhausted",
    sourceStageDecisionId: w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.targetTaskId, w.result.taskId))
      .get()!.id,
    branchRootDecisionId: w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.targetTaskId, w.result.taskId))
      .get()!.id,
    edgeId: "D-rework",
    nextReworkOrdinal: 1,
    verificationSourceHash: "a".repeat(64),
    decidedAt: Date.now(),
    exceeded: ["reworks-per-branch"],
  };
  const before = w.f.db.select().from(agentTeamGraphDecisions).all();
  expect(() =>
    statement.run(JSON.stringify(receipt), w.reviewDecision.id),
  ).not.toThrow();
  expect(w.f.db.select().from(agentTeamGraphDecisions).all()).toHaveLength(
    before.length,
  );
  expect(
    w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, w.reviewDecision.id))
      .get(),
  ).toMatchObject({
    targetTaskId: w.reviewDecision.targetTaskId,
    targetThreadId: w.reviewDecision.targetThreadId,
    reviewReworkDisposition: receipt,
  });
  const invalid = [
    "{broken",
    JSON.stringify({}),
    JSON.stringify({ ...receipt, exceeded: [] }),
    JSON.stringify({ ...receipt, stageDecisionId: "fake" }),
    JSON.stringify({ ...receipt, nextReworkOrdinal: 0 }),
    JSON.stringify({ ...receipt, verificationSourceHash: "X".repeat(64) }),
    JSON.stringify({ ...receipt, kind: "reserved" }),
    JSON.stringify({ ...receipt, sourceStageDecisionId: null }),
  ];
  for (const value of invalid)
    expect(() => statement.run(value, w.reviewDecision.id)).toThrow();
  const nonReview = before.find((d) => d.kind !== "review")!;
  expect(() => statement.run(JSON.stringify(receipt), nonReview.id)).toThrow();
  const reserved = {
    ...receipt,
    kind: "reserved",
    stageDecisionId: "reserved-rework",
  };
  Reflect.deleteProperty(reserved, "exceeded");
  expect(() =>
    statement.run(JSON.stringify(reserved), w.reviewDecision.id),
  ).not.toThrow();
});

function rejectedReview(
  w: ReturnType<typeof admittedReview>,
  now = Date.now(),
) {
  return w.f.db.transaction((tx) =>
    dbData.verifyAgentTeamControllerResultInTransaction(tx, {
      inputId: w.review.input.id,
      requestId: w.reviewRun.requestId,
      turnId: w.reviewRun.turnId,
      source: w.reviewRun.source,
      resultId: w.result.id,
      verdict: "rejected",
      evidence: {
        summary: "Concrete rejected evidence",
        references: ["artifact:rejected-check"],
      },
      now,
    }),
  );
}
function stageAfterReview(
  w: ReturnType<typeof admittedReview>,
  decisionId: string,
  value: number,
  state: "succeeded" | "failed" = "succeeded",
  onAdmitted?: (inputId: string) => void,
  onReservedReview?: () => void,
) {
  finish(w.f.db, w.reviewRun);
  expect(
    w.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: w.review.input.id,
        now: Date.now(),
      }),
    ),
  ).toMatchObject({ handled: true, decisionIds: [decisionId] });
  const developer = bindDeveloper(w.f, decisionId);
  const run = admit(w.f.db, developer.queuedMessageId, value);
  onAdmitted?.(developer.inputId);
  finalMessage(w.f.db, run, value + 1, "Next immutable stage report");
  finish(w.f.db, run, state);
  const recorded = w.f.db.transaction((tx) =>
    recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: developer.queuedMessageId,
      requestId: run.requestId,
      turnId: run.turnId,
      source: run.source,
      terminalState: state,
      output: "Next immutable stage report",
      outputEventSequence: value + 1,
      outputTruncated: false,
    }),
  );
  if (recorded.result === null)
    throw new Error("Next actual stage raw result missing");
  const raw = { ...w, developer, run, result: recorded.result };
  reconcileRawReview(raw);
  onReservedReview?.();
  const reviewDecision = reviewDecisions(raw).find(
    (d) => d.sourceResultId === raw.result.id,
  )!;
  const review = w.f.db.transaction((tx) =>
    dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
      decisionId: reviewDecision.id,
      now: Date.now(),
    }),
  );
  const reviewRun = admit(w.f.db, review.input.queuedMessageId, value + 2);
  return {
    ...raw,
    reviewDecision,
    review,
    reviewRun,
    verify: {
      ...w.verify,
      resultId: raw.result.id,
      verifier: { kind: "managed-input" as const, inputId: review.input.id },
    },
  };
}

describe("G1 rejected review producer", () => {
  it.each(["succeeded", "failed"] as const)(
    "atomically rejects %s D and reserves one explicit fresh same-role stage with replay",
    (state) => {
      const w = admittedReview({ rework: 1, recovery: true, state });
      const scopeBefore = w.f.db.select().from(agentTeamGraphScopes).get()!;
      const target = rejectedReview(w);
      expect(target.result).toMatchObject({
        verdict: "rejected",
        evidence: {
          summary: "Concrete rejected evidence",
          references: ["artifact:rejected-check"],
        },
      });
      expect(target.reworkDisposition).toMatchObject({
        kind: "reserved",
        sourceStageDecisionId: w.reserved.decision.id,
        branchRootDecisionId: w.reserved.decision.id,
        edgeId: "work-rework",
        nextReworkOrdinal: 1,
      });
      const effect = w.f.db
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, target.decisionIds[0]!))
        .get()!;
      expect(effect).toMatchObject({
        kind: "result-edge",
        targetKind: "stage",
        targetNodeId: "work",
        targetRoleId: "developer",
        sourceResultId: w.result.id,
        verifierInputId: w.review.input.id,
        edgeId: "work-rework",
        targetTaskGeneration: 0,
      });
      expect(effect.targetTaskId).not.toBe(w.result.taskId);
      expect(
        w.f.db
          .select()
          .from(agentTeamTasks)
          .where(eq(agentTeamTasks.id, effect.targetTaskId))
          .get(),
      ).toMatchObject({
        parentTaskId: w.f.accepted.task.id,
        generation: 0,
        status: "accepted",
      });
      expect(w.f.db.select().from(agentTeamTasks).all()).toHaveLength(3);
      expect(w.f.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(
        2,
      );
      expect(w.f.db.select().from(agentTeamGraphScopes).get()).toMatchObject({
        compilerVersion: "controller-sequential-rework-v1",
        phase: "blocked",
        waitEpoch: scopeBefore.waitEpoch + 1,
        transitionCount: scopeBefore.transitionCount + 1,
        currentControlInputId: w.review.input.id,
      });
      const before = w.f.db.$client.serialize();
      expect(rejectedReview(w)).toEqual(target);
      expect(w.f.db.$client.serialize()).toEqual(before);
      expect(() =>
        w.f.db.transaction((tx) =>
          dbData.verifyAgentTeamResultInTransaction(tx, {
            ...w.verify,
            verdict: "rejected",
            evidence: { summary: "Conflicting evidence", references: [] },
          }),
        ),
      ).toThrow();
    },
  );
  it("commits max0 rejected evidence and explicit exhausted receipt with zero new targets and no root/final", () => {
    const w = admittedReview({ rework: 0 });
    const before = {
      tasks: w.f.db.select().from(agentTeamTasks).all(),
      decisions: w.f.db.select().from(agentTeamGraphDecisions).all(),
      scope: w.f.db.select().from(agentTeamGraphScopes).get()!,
    };
    const result = rejectedReview(w);
    expect(result.reworkDisposition).toMatchObject({
      kind: "budget-exhausted",
      exceeded: ["reworks-per-branch"],
      nextReworkOrdinal: 1,
      branchRootDecisionId: w.reserved.decision.id,
    });
    expect(result.decisionIds).toEqual([]);
    expect(result.wakeThreadIds).toEqual([]);
    expect(w.f.db.select().from(agentTeamTasks).all()).toHaveLength(
      before.tasks.length,
    );
    expect(w.f.db.select().from(agentTeamGraphDecisions).all()).toHaveLength(
      before.decisions.length,
    );
    expect(w.f.db.select().from(agentTeamGraphScopes).get()).toMatchObject({
      phase: "blocked",
      waitEpoch: before.scope.waitEpoch + 1,
      transitionCount: before.scope.transitionCount,
    });
    expect(
      w.f.db
        .select()
        .from(agentTeamManagedInputs)
        .where(eq(agentTeamManagedInputs.id, w.review.input.id))
        .get(),
    ).toMatchObject({ yieldRequestedAt: null, awaitedTaskIds: [] });
    const bytes = w.f.db.$client.serialize();
    expect(rejectedReview(w)).toEqual(result);
    expect(w.f.db.$client.serialize()).toEqual(bytes);
    finish(w.f.db, w.reviewRun);
    expect(
      w.f.db.transaction((tx) =>
        reconcileAgentTeamControllerInputInTransaction(tx, {
          inputId: w.review.input.id,
          now: Date.now(),
        }),
      ),
    ).toEqual({ handled: true, decisionIds: [], wakeThreadIds: [] });
    expect(listAgentTeamChatCapacityReservations(w.f.db)).toEqual([]);
    expect(w.f.db.select().from(agentTeamTaskResults).all()).toHaveLength(1);
    expect(
      w.f.db
        .select()
        .from(agentTeamTasks)
        .where(eq(agentTeamTasks.id, w.f.accepted.task.id))
        .get()?.status,
    ).not.toBe("completed");
  });
  it("spends max1 once, materializes D2 only after review settlement, then exhausts without another visit", () => {
    const w = admittedReview({ rework: 1 });
    const first = rejectedReview(w);
    expect(() => bindDeveloper(w.f, first.decisionIds[0]!)).toThrow(
      "successful native review settlement",
    );
    const second = stageAfterReview(w, first.decisionIds[0]!, 16000);
    const exhausted = rejectedReview(second);
    expect(exhausted.reworkDisposition).toMatchObject({
      kind: "budget-exhausted",
      branchRootDecisionId: w.reserved.decision.id,
      nextReworkOrdinal: 2,
      exceeded: ["reworks-per-branch"],
    });
    expect(exhausted.decisionIds).toEqual([]);
    expect(w.f.db.select().from(agentTeamTasks).all()).toHaveLength(3);
    expect(
      w.f.db
        .select()
        .from(agentTeamTaskResults)
        .where(eq(agentTeamTaskResults.id, w.result.id))
        .get()?.verdict,
    ).toBe("rejected");
  });
  it("retains the initialD branch through a rejected D, accepted failed D2->F, then rejected F exhaustion", () => {
    const w = admittedReview({ rework: 1, recovery: true });
    const first = rejectedReview(w);
    const d2 = stageAfterReview(w, first.decisionIds[0]!, 17000, "failed");
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, d2.verify),
    );
    const failure = w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .find(
        (d) => d.sourceResultId === d2.result.id && d.kind === "result-edge",
      )!;
    expect(failure.targetNodeId).toBe("fix");
    const fixer = stageAfterReview(d2, failure.id, 18000);
    const exhausted = rejectedReview(fixer);
    expect(exhausted.reworkDisposition).toMatchObject({
      kind: "budget-exhausted",
      edgeId: "fix-rework",
      branchRootDecisionId: w.reserved.decision.id,
      nextReworkOrdinal: 2,
      exceeded: ["reworks-per-branch"],
    });
    expect(w.f.db.select().from(agentTeamTasks).all()).toHaveLength(4);
  });
  it("returns accepted D2 to the same chief explicit final while retaining rejected D forever", () => {
    const w = admittedReview({ rework: 1 });
    const first = rejectedReview(w);
    const d2 = stageAfterReview(w, first.decisionIds[0]!, 19000);
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, d2.verify),
    );
    const final = w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.kind, "finalize"))
      .get()!;
    finish(w.f.db, d2.reviewRun);
    w.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: d2.review.input.id,
        now: Date.now(),
      }),
    );
    const bound = w.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: final.id,
        now: Date.now(),
      }),
    );
    expect(bound.input.executionId).toBe(w.review.input.executionId);
    expect(final.targetThreadId).toBe(w.chief.control.id);
    expect(
      w.f.db
        .select()
        .from(agentTeamTaskResults)
        .where(eq(agentTeamTaskResults.id, w.result.id))
        .get()?.verdict,
    ).toBe("rejected");
    expect(
      w.f.db
        .select()
        .from(agentTeamTaskExecutions)
        .all()
        .filter((e) => e.taskId === w.f.accepted.task.id),
    ).toHaveLength(1);
  });
  it.each(["transitionCount", "controlTurnCount"] as const)(
    "persists rejected exhaustion instead of throwing on actual %s cap",
    (field) => {
      const w = admittedReview({ rework: 1 });
      w.f.db
        .update(agentTeamGraphScopes)
        .set({ [field]: field === "transitionCount" ? 64 : 32 })
        .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
        .run();
      const out = rejectedReview(w);
      expect(out.reworkDisposition).toMatchObject({
        kind: "budget-exhausted",
        exceeded: [
          field === "transitionCount" ? "transitions" : "control-turns",
        ],
      });
      expect(out.result.verdict).toBe("rejected");
      expect(out.decisionIds).toEqual([]);
      expect(w.f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
    },
  );
  it("rejects malformed or forged persisted review receipts on replay before trusting the JSON/count", () => {
    const w = admittedReview({ rework: 1 });
    const out = rejectedReview(w);
    const receipt = out.reworkDisposition!;
    const forged = {
      ...receipt,
      kind: "budget-exhausted",
      exceeded: ["unknown-budget"],
    };
    Reflect.deleteProperty(forged, "stageDecisionId");
    w.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_decisions SET review_rework_disposition=? WHERE id=?",
      )
      .run(JSON.stringify(forged), w.reviewDecision.id);
    expect(() => rejectedReview(w)).toThrow();
  });
  it.each(["Stop", "source", "account", "deadline", "epoch"] as const)(
    "keeps %s hard failure before rejected evidence or receipt commits",
    (guard) => {
      const w = admittedReview({ rework: 0 });
      if (guard === "Stop")
        w.f.db.transaction((tx) =>
          dbData.cancelAgentTeamTaskTreeInTransaction(tx, {
            taskId: w.f.accepted.task.id,
            expectedGeneration: 0,
          }),
        );
      if (guard === "source")
        w.f.db
          .update(queuedTaskRuns)
          .set({ turnId: "foreign-turn" })
          .where(
            eq(queuedTaskRuns.queuedMessageId, w.developer.queuedMessageId),
          )
          .run();
      if (guard === "account")
        w.f.db
          .update(providerAccountBindings)
          .set({ revokedAt: Date.now() })
          .where(eq(providerAccountBindings.id, w.f.binding.id))
          .run();
      if (guard === "epoch")
        w.f.db
          .update(agentTeamGraphScopes)
          .set({ waitEpoch: 99 })
          .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
          .run();
      const now =
        guard === "deadline"
          ? w.f.db
              .select()
              .from(agentTeamGraphScopes)
              .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
              .get()!.deadlineAt + 1
          : Date.now();
      expect(() => rejectedReview(w, now)).toThrow();
      expect(
        w.f.db
          .select()
          .from(agentTeamTaskResults)
          .where(eq(agentTeamTaskResults.id, w.result.id))
          .get()?.verdict,
      ).toBe("unverified");
      expect(
        w.f.db
          .select()
          .from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, w.reviewDecision.id))
          .get()?.reviewReworkDisposition,
      ).toBeNull();
    },
  );
  it("rolls rejection, receipt, stage task and scope epoch back together before verdict commit", () => {
    const w = admittedReview({ rework: 1 });
    w.f.db.$client.exec(
      "CREATE TRIGGER inject_rework_verdict_failure BEFORE UPDATE OF verdict ON agent_team_task_results BEGIN SELECT RAISE(ABORT, 'injected verdict commit failure'); END",
    );
    expect(() => rejectedReview(w)).toThrow();
    w.f.db.$client.exec("DROP TRIGGER inject_rework_verdict_failure");
    expect(w.f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
    expect(w.f.db.select().from(agentTeamTaskResults).get()?.verdict).toBe(
      "unverified",
    );
    expect(
      w.f.db
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, w.reviewDecision.id))
        .get()?.reviewReworkDisposition,
    ).toBeNull();
    expect(w.f.db.select().from(agentTeamGraphScopes).get()).toMatchObject({
      phase: "active",
      waitEpoch: w.reviewDecision.waitEpoch,
      transitionCount: 1,
    });
  });
  it.each([0, 1])(
    "reopens exact committed disposition with rework budget%s without new task or counterspend",
    (maximum) => {
      const directory = mkdtempSync(join(tmpdir(), "m4-rework-reopen-"));
      migrationDirectories.push(directory);
      const path = join(directory, "database.sqlite");
      const db = createConnection(path);
      dbData.migrate(db);
      const w = admittedReview({ rework: maximum, db });
      const first = rejectedReview(w);
      const scope = db.select().from(agentTeamGraphScopes).get()!;
      const tasks = db.select().from(agentTeamTasks).all();
      const decisions = db.select().from(agentTeamGraphDecisions).all();
      db.$client.close();
      const reopened = createConnection(path);
      open.push(reopened);
      const replay = rejectedReview({ ...w, f: { ...w.f, db: reopened } });
      expect(replay).toEqual(first);
      expect(reopened.select().from(agentTeamGraphScopes).get()).toEqual(scope);
      expect(reopened.select().from(agentTeamTasks).all()).toEqual(tasks);
      expect(reopened.select().from(agentTeamGraphDecisions).all()).toEqual(
        decisions,
      );
    },
  );
});

it.each(["deadline", "account"] as const)(
  "G1 preserves legacy exact accepted replay after mutable %s guard changes",
  (guard) => {
    const w = admittedReview();
    const args = {
      inputId: w.review.input.id,
      requestId: w.reviewRun.requestId,
      turnId: w.reviewRun.turnId,
      source: w.reviewRun.source,
      resultId: w.result.id,
      verdict: "accepted" as const,
      evidence: w.verify.evidence,
      now: Date.now(),
    };
    const first = w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamControllerResultInTransaction(tx, args),
    );
    if (guard === "account")
      w.f.db
        .update(providerAccountBindings)
        .set({ revokedAt: Date.now() })
        .where(eq(providerAccountBindings.id, w.f.binding.id))
        .run();
    const bytes = w.f.db.$client.serialize();
    const now =
      guard === "deadline"
        ? w.f.db.select().from(agentTeamGraphScopes).get()!.deadlineAt + 1
        : Date.now();
    expect(
      w.f.db.transaction((tx) =>
        dbData.verifyAgentTeamControllerResultInTransaction(tx, {
          ...args,
          now,
        }),
      ),
    ).toEqual(first);
    expect(w.f.db.$client.serialize()).toEqual(bytes);
  },
);

it("G1 rework source getter returns complete stored rejected output/evidence beyond the prompt excerpt only to its admitted D2", () => {
  const output = "large-raw-".repeat(5000) + "exact-full-tail";
  const w = admittedReview({ rework: 1, rawOutput: output });
  const out = rejectedReview(w);
  finish(w.f.db, w.reviewRun);
  w.f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: w.review.input.id,
      now: Date.now(),
    }),
  );
  const next = bindDeveloper(w.f, out.decisionIds[0]!);
  expect(() =>
    dbData.getAgentTeamControllerReworkSourceResult(w.f.db, next.inputId),
  ).toThrow();
  admit(w.f.db, next.queuedMessageId, 22000);
  const source = dbData.getAgentTeamControllerReworkSourceResult(
    w.f.db,
    next.inputId,
  );
  expect(source).toMatchObject({
    result: {
      id: w.result.id,
      verdict: "rejected",
      output,
      evidence: {
        summary: "Concrete rejected evidence",
        references: ["artifact:rejected-check"],
      },
    },
    activation: {
      stageDecisionId: w.reserved.decision.id,
      taskId: w.result.taskId,
      prompt: "Implement actual queued work",
    },
  });
  expect(
    w.f.db
      .select()
      .from(agentTeamTasks)
      .where(eq(agentTeamTasks.id, w.result.taskId))
      .get()?.generation,
  ).toBe(0);
  expect(
    w.f.db
      .select()
      .from(agentTeamManagedInputs)
      .where(eq(agentTeamManagedInputs.id, next.inputId))
      .get()?.resultIds,
  ).toEqual([]);
  expect(
    dbData.getAgentTeamControllerReworkSourceResult(w.f.db, w.review.input.id),
  ).toBeNull();
});

it.each([
  "account",
  "Stop",
  "session",
  "source-output",
  "receipt",
  "cancel-epoch",
] as const)(
  "G1 rework source getter denies %s changes before exposing predecessor",
  (guard) => {
    const w = admittedReview({ rework: 1 });
    const out = rejectedReview(w);
    finish(w.f.db, w.reviewRun);
    w.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: w.review.input.id,
        now: Date.now(),
      }),
    );
    const next = bindDeveloper(w.f, out.decisionIds[0]!);
    admit(w.f.db, next.queuedMessageId, 23000);
    if (guard === "account")
      w.f.db
        .update(providerAccountBindings)
        .set({ revokedAt: Date.now() })
        .where(eq(providerAccountBindings.id, w.f.binding.id))
        .run();
    if (guard === "Stop")
      w.f.db.transaction((tx) =>
        dbData.cancelAgentTeamTaskTreeInTransaction(tx, {
          taskId: w.f.accepted.task.id,
          expectedGeneration: 0,
        }),
      );
    if (guard === "session")
      w.f.db
        .update(threads)
        .set({ providerSessionId: "foreign-current-session" })
        .where(eq(threads.id, next.thread.id))
        .run();
    if (guard === "source-output")
      w.f.db
        .update(agentTeamTaskResults)
        .set({ output: "tampered stored predecessor" })
        .where(eq(agentTeamTaskResults.id, w.result.id))
        .run();
    if (guard === "receipt")
      w.f.db.$client
        .prepare(
          "UPDATE agent_team_graph_decisions SET review_rework_disposition=? WHERE id=?",
        )
        .run(
          JSON.stringify({
            ...out.reworkDisposition,
            stageDecisionId: "foreign-stage",
          }),
          w.reviewDecision.id,
        );
    if (guard === "cancel-epoch")
      w.f.db
        .update(agentTeamGraphScopes)
        .set({ cancelEpoch: 1 })
        .where(eq(agentTeamGraphScopes.id, w.chief.scopeId))
        .run();
    expect(() =>
      dbData.getAgentTeamControllerReworkSourceResult(w.f.db, next.inputId),
    ).toThrow();
  },
);

it("G1 D2 and D3 retrieve the full original business specification separately from bounded result/evidence excerpts", () => {
  const specification =
    "Original distinct business specification. ".repeat(1100) +
    "exact-original-business-tail";
  const w = admittedReview({
    rework: 2,
    businessPrompt: specification,
    rawOutput: "Outcome without the original business specification",
  });
  const first = rejectedReview(w);
  const check = (inputId: string) => {
    const source = dbData.getAgentTeamControllerReworkSourceResult(
      w.f.db,
      inputId,
    );
    expect(source?.activation).toEqual({
      stageDecisionId: w.reserved.decision.id,
      taskId: w.result.taskId,
      prompt: specification,
    });
    expect(source?.result.output).not.toContain(specification);
    const input = w.f.db
      .select()
      .from(agentTeamManagedInputs)
      .where(eq(agentTeamManagedInputs.id, inputId))
      .get()!;
    const execution = w.f.db
      .select()
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.id, input.executionId))
      .get()!;
    const task = w.f.db
      .select()
      .from(agentTeamTasks)
      .where(eq(agentTeamTasks.id, execution.taskId))
      .get()!;
    expect(task.prompt.length).toBeLessThan(specification.length);
    expect(task.prompt).not.toContain("exact-original-business-tail");
  };
  const d2 = stageAfterReview(
    w,
    first.decisionIds[0]!,
    24000,
    "succeeded",
    check,
  );
  const second = rejectedReview(d2);
  stageAfterReview(d2, second.decisionIds[0]!, 25000, "succeeded", check);
});

it.each(["task", "thread", "queue", "payload"] as const)(
  "G1 immutable rejection replay detects altered reserved target %s",
  (field) => {
    const w = admittedReview({ rework: 1 });
    const out = rejectedReview(w);
    const effect = w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, out.decisionIds[0]!))
      .get()!;
    if (field === "task") {
      const original = w.f.db
        .select()
        .from(agentTeamTasks)
        .where(eq(agentTeamTasks.id, effect.targetTaskId))
        .get()!;
      w.f.db
        .insert(agentTeamTasks)
        .values({
          ...original,
          id: "foreign-rework-target",
          delegationKey: "foreign-rework-target-key",
        })
        .run();
      w.f.db
        .update(agentTeamGraphDecisions)
        .set({ targetTaskId: "foreign-rework-target" })
        .where(eq(agentTeamGraphDecisions.id, effect.id))
        .run();
    }
    if (field === "thread")
      w.f.db
        .update(agentTeamGraphDecisions)
        .set({ targetThreadId: "foreign-rework-thread" })
        .where(eq(agentTeamGraphDecisions.id, effect.id))
        .run();
    if (field === "queue")
      w.f.db
        .update(agentTeamGraphDecisions)
        .set({ targetQueuedMessageId: "foreign-rework-queue" })
        .where(eq(agentTeamGraphDecisions.id, effect.id))
        .run();
    if (field === "payload") {
      const input = [
        { type: "text" as const, text: "Changed business input", mentions: [] },
      ];
      w.f.db
        .update(agentTeamGraphDecisions)
        .set({ input, payloadHash: dbData.hashAgentTeamGraphPayload(input) })
        .where(eq(agentTeamGraphDecisions.id, effect.id))
        .run();
    }
    expect(() => rejectedReview(w)).toThrow();
  },
);

it("G1 current exhausted disposition cannot override legitimate Stop or cancelled history", () => {
  const w = admittedReview({ rework: 0 });
  const out = rejectedReview(w);
  expect(
    dbData.getAgentTeamControllerCurrentReworkDisposition(
      w.f.db,
      w.chief.scopeId,
    ),
  ).toEqual(out.reworkDisposition);
  w.f.db.transaction((tx) =>
    dbData.cancelAgentTeamTaskTreeInTransaction(tx, {
      taskId: w.f.accepted.task.id,
      expectedGeneration: 0,
    }),
  );
  expect(
    dbData.getAgentTeamControllerCurrentReworkDisposition(
      w.f.db,
      w.chief.scopeId,
    ),
  ).toBeNull();
});
it("G1 current active exhausted disposition fails closed on corrupt immutable hash", () => {
  const w = admittedReview({ rework: 0 });
  const out = rejectedReview(w);
  w.f.db.$client
    .prepare(
      "UPDATE agent_team_graph_decisions SET review_rework_disposition=? WHERE id=?",
    )
    .run(
      JSON.stringify({
        ...out.reworkDisposition,
        verificationSourceHash: "f".repeat(64),
      }),
      w.reviewDecision.id,
    );
  expect(() =>
    dbData.getAgentTeamControllerCurrentReworkDisposition(
      w.f.db,
      w.chief.scopeId,
    ),
  ).toThrow();
});

it("G1 accepted successor report cannot bypass corrupt preceding immutable rework receipt", () => {
  const w = admittedReview({ rework: 1 });
  const out = rejectedReview(w);
  const next = stageAfterReview(w, out.decisionIds[0]!, 26000);
  w.f.db.$client
    .prepare(
      "UPDATE agent_team_graph_decisions SET review_rework_disposition=? WHERE id=?",
    )
    .run(
      JSON.stringify({
        ...out.reworkDisposition,
        verificationSourceHash: "f".repeat(64),
      }),
      w.reviewDecision.id,
    );
  expect(() =>
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, next.verify),
    ),
  ).toThrow();
  expect(
    w.f.db
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, next.result.id))
      .get()?.verdict,
  ).toBe("unverified");
  expect(
    w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .filter((d) => d.kind === "finalize"),
  ).toEqual([]);
});

it("G1 pending next chief review handoff is readonly between reservation and binding while corruption still fails", () => {
  const w = admittedReview({ rework: 1 });
  const out = rejectedReview(w);
  const next = stageAfterReview(
    w,
    out.decisionIds[0]!,
    27000,
    "succeeded",
    undefined,
    () => {
      expect(
        dbData.getAgentTeamControllerCurrentReworkDisposition(
          w.f.db,
          w.chief.scopeId,
        ),
      ).toBeNull();
      expect(
        w.f.db.transaction((tx) =>
          reconcileAgentTeamControllerInputInTransaction(tx, {
            inputId: w.review.input.id,
            now: Date.now(),
          }),
        ),
      ).toEqual({ handled: true, decisionIds: [], wakeThreadIds: [] });
      const update = w.f.db.$client.prepare(
        "UPDATE agent_team_graph_decisions SET review_rework_disposition=? WHERE id=?",
      );
      update.run(
        JSON.stringify({
          ...out.reworkDisposition,
          verificationSourceHash: "f".repeat(64),
        }),
        w.reviewDecision.id,
      );
      expect(() =>
        dbData.getAgentTeamControllerCurrentReworkDisposition(
          w.f.db,
          w.chief.scopeId,
        ),
      ).toThrow();
      update.run(JSON.stringify(out.reworkDisposition), w.reviewDecision.id);
      expect(
        dbData.getAgentTeamControllerCurrentReworkDisposition(
          w.f.db,
          w.chief.scopeId,
        ),
      ).toBeNull();
    },
  );
  expect(next.review.input.id).not.toBe(w.review.input.id);
  expect(
    dbData.getAgentTeamControllerCurrentReworkDisposition(
      w.f.db,
      w.chief.scopeId,
    ),
  ).toBeNull();
});

it.each([
  { name: "legacy success", recovery: false },
  { name: "legacy failed recovery", recovery: true },
  { name: "G1 reserved rejection", recovery: false, rework: 1 as const },
  { name: "G1 exhausted rejection", recovery: false, rework: 0 as const },
  {
    name: "G1 rejected then accepted failed D2 to F",
    recovery: true,
    rework: 1 as const,
    mixedRecovery: true,
  },
])(
  "G2 schema upgrades actual populated193 $name bytes and replay through reopen",
  (scenario) => {
    const f = upgradeFixture(scenario.recovery, {
      priorVersion: 193,
      ...("rework" in scenario ? { rework: scenario.rework } : {}),
      ...("mixedRecovery" in scenario
        ? { mixedRecovery: scenario.mixedRecovery }
        : {}),
    });
    const upgraded = createConnection(f.path);
    try {
      dbData.migrate(upgraded);
    } finally {
      upgraded.$client.close();
    }
    const reopened = createConnection(f.path);
    open.push(reopened);
    dbData.migrate(reopened);
    expect(
      reopened.$client
        .prepare(
          "SELECT name FROM pragma_table_info('agent_team_graph_decisions') WHERE name='review_accepted_outcome_disposition'",
        )
        .get(),
    ).toEqual({ name: "review_accepted_outcome_disposition" });
    const assertRows = () => {
      for (const table of f.tables)
        expect(
          reopened.$client.prepare(`SELECT * FROM "${table}"`).all(),
        ).toEqual(
          f.rows[table]!.map((row) => ({
            ...row,
            ...Object.fromEntries(
              (f.introducedColumns[table] ?? []).map((column) => [
                column,
                null,
              ]),
            ),
          })),
        );
    };
    assertRows();
    expect(
      reopened.$client
        .prepare(
          "SELECT name,sql FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all(),
    ).toEqual(f.indexes);
    expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
    expect(reopened.$client.pragma("foreign_keys", { simple: true })).toBe(1);
    const context = requireAgentTeamControllerScopeContext(
      reopened,
      f.w.chief.scopeId,
    );
    expect(JSON.stringify(context.compiled)).toBe(f.compiledBefore);
    expect(context.scope.compilerVersion).toBe(
      "rework" in scenario
        ? "controller-sequential-rework-v1"
        : "controller-sequential-v1",
    );
    if (f.rejectedOutcome !== null)
      expect(rejectedReview({ ...f.w, f: { ...f.w.f, db: reopened } })).toEqual(
        f.rejectedOutcome,
      );
    else
      expect(() =>
        reopened.transaction((tx) =>
          dbData.verifyAgentTeamResultInTransaction(tx, f.w.verify),
        ),
      ).not.toThrow();
    if ("rework" in scenario)
      expect(
        reopened
          .select()
          .from(agentTeamGraphDecisions)
          .all()
          .filter((decision) => decision.reviewReworkDisposition !== null)
          .length,
      ).toBeGreaterThan(0);
    assertRows();
  },
);

function acceptedSchemaReceipt(w: ReturnType<typeof admittedReview>) {
  return {
    version: 1,
    sourceStageDecisionId: w.reserved.decision.id,
    sourceResultId: w.result.id,
    sourceInputId: w.result.inputId,
    verifierInputId: w.review.input.id,
    branchRootDecisionId: w.reserved.decision.id,
    edgeId: "success",
    trigger: "success",
    verificationSourceHash: "a".repeat(64),
    decidedAt: Date.now(),
  };
}

it.each(["stage-reserved", "controller-return", "budget-exhausted"] as const)(
  "G2 schema stores only the exact accepted union shape %s without creating a target",
  (kind) => {
    const w = admittedReview();
    const common = acceptedSchemaReceipt(w);
    const receipt =
      kind === "budget-exhausted"
        ? { ...common, kind, exceeded: ["transitions"] }
        : { ...common, kind, targetDecisionId: w.reserved.decision.id };
    const before = w.f.db.select().from(agentTeamGraphDecisions).all();
    w.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_decisions SET review_accepted_outcome_disposition=? WHERE id=?",
      )
      .run(JSON.stringify(receipt), w.reviewDecision.id);
    expect(w.f.db.select().from(agentTeamGraphDecisions).all()).toHaveLength(
      before.length,
    );
    expect(
      w.f.db
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, w.reviewDecision.id))
        .get(),
    ).toMatchObject({
      reviewAcceptedOutcomeDisposition: receipt,
      reviewReworkDisposition: null,
      targetTaskId: w.reviewDecision.targetTaskId,
      targetThreadId: w.reviewDecision.targetThreadId,
    });
  },
);

it("G2 schema rejects malformed accepted receipt shapes and dual G1/accepted authority", () => {
  const w = admittedReview();
  const common = acceptedSchemaReceipt(w);
  const receipt = {
    ...common,
    kind: "budget-exhausted",
    exceeded: ["transitions"],
  };
  const statement = w.f.db.$client.prepare(
    "UPDATE agent_team_graph_decisions SET review_accepted_outcome_disposition=? WHERE id=?",
  );
  const malformed = [
    "{broken",
    JSON.stringify({}),
    JSON.stringify({ ...receipt, exceeded: [] }),
    JSON.stringify({ ...receipt, targetDecisionId: "fake-target" }),
    JSON.stringify({ ...receipt, trigger: "rework" }),
    JSON.stringify({ ...receipt, sourceResultId: null }),
    JSON.stringify({ ...receipt, sourceInputId: "" }),
    JSON.stringify({ ...receipt, verifierInputId: 42 }),
    JSON.stringify({ ...receipt, verificationSourceHash: "A".repeat(64) }),
    JSON.stringify({ ...receipt, decidedAt: -1 }),
    JSON.stringify({ ...receipt, kind: "stage-reserved" }),
    JSON.stringify({ ...receipt, extra: "ignored" }),
  ];
  const reserved = {
    ...common,
    kind: "stage-reserved",
    targetDecisionId: w.reserved.decision.id,
  };
  for (const key of [
    "version",
    "sourceStageDecisionId",
    "sourceResultId",
    "sourceInputId",
    "verifierInputId",
    "branchRootDecisionId",
    "edgeId",
    "trigger",
    "verificationSourceHash",
    "decidedAt",
    "targetDecisionId",
  ]) {
    const missing = { ...reserved };
    Reflect.deleteProperty(missing, key);
    malformed.push(
      JSON.stringify(missing),
      JSON.stringify({ ...reserved, [key]: null }),
    );
  }
  malformed.push(
    JSON.stringify(null),
    "[]",
    "0",
    JSON.stringify("receipt"),
    JSON.stringify({ ...receipt, exceeded: null }),
    JSON.stringify({ ...receipt, exceeded: undefined }),
  );
  for (const payload of malformed)
    expect(() => statement.run(payload, w.reviewDecision.id)).toThrow();
  expect(() =>
    statement.run(JSON.stringify(receipt), w.reserved.decision.id),
  ).toThrow();
  expect(() =>
    w.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_decisions SET target_task_id=NULL WHERE id=?",
      )
      .run(w.reviewDecision.id),
  ).toThrow();
  expect(() =>
    w.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_decisions SET target_thread_id=NULL WHERE id=?",
      )
      .run(w.reviewDecision.id),
  ).toThrow();
  const g1 = admittedReview({ rework: 0 });
  const rejected = rejectedReview(g1);
  expect(() =>
    g1.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_decisions SET review_accepted_outcome_disposition=? WHERE id=?",
      )
      .run(
        JSON.stringify({
          ...acceptedSchemaReceipt(g1),
          kind: "budget-exhausted",
          exceeded: ["transitions"],
        }),
        g1.reviewDecision.id,
      ),
  ).toThrow();
  expect(
    g1.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, g1.reviewDecision.id))
      .get()?.reviewReworkDisposition,
  ).toEqual(rejected.reworkDisposition);
});

it("G2 schema admits only the new literal shape while scope validation still fails closed without explicit capability admission", () => {
  const w = admittedReview();
  expect(() =>
    w.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_scopes SET compiler_version='controller-sequential-cycles-v1' WHERE id=?",
      )
      .run(w.chief.scopeId),
  ).not.toThrow();
  expect(() =>
    requireAgentTeamControllerScopeContext(w.f.db, w.chief.scopeId),
  ).toThrow();
  expect(() =>
    w.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_scopes SET compiler_version='unknown-cycles' WHERE id=?",
      )
      .run(w.chief.scopeId),
  ).toThrow();
});

it("G2 schema keeps explicit business failure independent of a succeeded native source", () => {
  const w = admittedReview();
  expect(w.result.terminalState).toBe("succeeded");
  const receipt = {
    ...acceptedSchemaReceipt(w),
    kind: "stage-reserved",
    targetDecisionId: w.reserved.decision.id,
    trigger: "failure",
  };
  w.f.db.$client
    .prepare(
      "UPDATE agent_team_graph_decisions SET review_accepted_outcome_disposition=? WHERE id=?",
    )
    .run(JSON.stringify(receipt), w.reviewDecision.id);
  expect(
    w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, w.reviewDecision.id))
      .get()?.reviewAcceptedOutcomeDisposition,
  ).toMatchObject({ trigger: "failure" });
  expect(
    w.f.db
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, w.result.id))
      .get()?.terminalState,
  ).toBe("succeeded");
});

it.each([
  { expectedKind: "stage-reserved", invalidKind: "missing" },
  { expectedKind: "stage-reserved", invalidKind: "null" },
  { expectedKind: "controller-return", invalidKind: "missing" },
  { expectedKind: "controller-return", invalidKind: "null" },
])(
  "G2 schema rejects nullable kind $invalidKind with otherwise-valid $expectedKind target",
  ({ expectedKind, invalidKind }) => {
    const w =
      expectedKind === "stage-reserved"
        ? admittedReview({ recovery: true, state: "failed" })
        : admittedReview();
    w.f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, w.verify),
    );
    const target = w.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .find(
        (decision) =>
          decision.sourceResultId === w.result.id &&
          decision.kind ===
            (expectedKind === "stage-reserved" ? "result-edge" : "finalize"),
      )!;
    const common = {
      ...acceptedSchemaReceipt(w),
      edgeId: expectedKind === "stage-reserved" ? "failure" : "success",
      trigger: expectedKind === "stage-reserved" ? "failure" : "success",
      targetDecisionId: target.id,
    };
    const statement = w.f.db.$client.prepare(
      "UPDATE agent_team_graph_decisions SET review_accepted_outcome_disposition=? WHERE id=?",
    );
    expect(() =>
      statement.run(
        JSON.stringify({ ...common, kind: expectedKind }),
        w.reviewDecision.id,
      ),
    ).not.toThrow();
    statement.run(null, w.reviewDecision.id);
    const malformed =
      invalidKind === "null" ? { ...common, kind: null } : common;
    expect(() =>
      statement.run(JSON.stringify(malformed), w.reviewDecision.id),
    ).toThrow();
    expect(
      w.f.db
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, w.reviewDecision.id))
        .get()?.reviewAcceptedOutcomeDisposition,
    ).toBeNull();
  },
);
