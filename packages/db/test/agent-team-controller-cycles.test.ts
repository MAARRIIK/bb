import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
  type PermissionMode,
} from "@bb/domain";
import {
  acceptAgentTeamRequestInTransaction,
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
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
  getQueuedThreadMessage,
  projectAgentTeamBindings,
  hosts,
  noopNotifier,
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
const directories: string[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.$client.close();
  for (const path of directories.splice(0))
    rmSync(path, { recursive: true, force: true });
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
    maxTasks?: number;
    maxTransitions?: number;
    maxVisitsPerNode?: number;
    maxTraversalsPerEdge?: number;
    maxControlTurns?: number;
    compiler?: "legacy" | "rework" | "cycles";
    sameTarget?: boolean;
    children?: boolean;
  } = {},
) {
  options = { recovery: true, rework: 0, ...options };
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
      enabled: options.children === true && id === "developer",
      allowedRoleIds:
        options.children && id === "developer" ? ["specialist"] : [],
      maxChildren: options.children && id === "developer" ? 1 : 0,
      maxConcurrentChildren: options.children && id === "developer" ? 1 : 0,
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
      ...(options.children
        ? [role("specialist", "worker", "accept-edits")]
        : []),
    ],
    instructions: { rules: "team rules", revision: 0 },
    limits: {
      maxConcurrentExecutions: 1,
      maxTasks: options.maxTasks ?? 4,
      maxDepth: options.children ? 2 : 1,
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
            to:
              options.recovery && !options.sameTarget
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
                  to:
                    options.compiler === "legacy" ||
                    options.compiler === "rework"
                      ? { kind: "controller", nodeId: "controller" }
                      : { kind: "stage", nodeId: "work" },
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
          ...(options.rework !== undefined && options.compiler !== "legacy"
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
            options.maxTransitions ??
            (options.rework !== undefined ? 64 : options.recovery ? 4 : 2),
          maxVisitsPerNode:
            options.maxVisitsPerNode ?? (options.rework !== undefined ? 32 : 1),
          maxTraversalsPerEdge:
            options.maxTraversalsPerEdge ??
            (options.rework !== undefined ? 32 : 1),
          maxReworksPerBranch: options.rework ?? 0,
          maxControlTurns:
            options.maxControlTurns ??
            (options.rework !== undefined ? 32 : options.recovery ? 5 : 3),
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
      options.compiler === "legacy"
        ? registerAgentTeamControllerGraphScopeInTransaction
        : options.compiler === "rework"
          ? dbData.registerAgentTeamControllerReworkGraphScopeInTransaction
          : (dbData.registerAgentTeamControllerCyclesGraphScopeInTransaction ??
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

function stageReview(
  f: ReturnType<typeof fixture>,
  scopeId: string,
  decisionId: string,
  sequence: number,
  terminalState: "succeeded" | "failed" = "succeeded",
  output = "Tests failed despite a completed native turn",
) {
  const stage = bindDeveloper(f, decisionId);
  const run = admit(f.db, stage.queuedMessageId, sequence);
  finalMessage(f.db, run, sequence, output);
  finish(f.db, run, terminalState);
  const raw = f.db.transaction((tx) =>
    dbData.recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: stage.queuedMessageId,
      requestId: run.requestId,
      turnId: run.turnId,
      source: run.source,
      terminalState,
      output,
      outputEventSequence: sequence,
      outputTruncated: false,
    }),
  ).result;
  if (raw === null) throw new Error("Actual admitted stage raw missing");
  f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: stage.inputId,
      now: Date.now(),
    }),
  );
  const producer = f.db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.scopeId, scopeId))
    .all()
    .find((d) => d.kind === "review" && d.sourceResultId === raw.id);
  if (producer === undefined)
    throw new Error("Actual same-chief review missing");
  const review = f.db.transaction((tx) =>
    dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
      decisionId: producer.id,
      now: Date.now(),
    }),
  );
  const reviewRun = admit(f.db, review.input.queuedMessageId, sequence + 1);
  return { stage, raw, producer, review, reviewRun };
}
function verifyChoice(
  f: ReturnType<typeof fixture>,
  w: ReturnType<typeof stageReview>,
  outcome: "success" | "failure",
) {
  return f.db.transaction((tx) =>
    dbData.verifyAgentTeamControllerResultInTransaction(
      tx,
      Object.assign(
        {
          inputId: w.review.input.id,
          requestId: w.reviewRun.requestId,
          turnId: w.reviewRun.turnId,
          source: w.reviewRun.source,
          resultId: w.raw.id,
          verdict: "accepted" as const,
          evidence: {
            summary: "Checked actual business evidence",
            references: ["artifact:tests"],
          },
          now: Date.now(),
        },
        { outcome },
      ),
    ),
  );
}
function receipt(
  f: ReturnType<typeof fixture>,
  w: ReturnType<typeof stageReview>,
) {
  const review = f.db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.id, w.producer.id))
    .get();
  return review?.reviewAcceptedOutcomeDisposition;
}
function finishReview(
  f: ReturnType<typeof fixture>,
  w: ReturnType<typeof stageReview>,
) {
  finish(f.db, w.reviewRun);
  f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: w.review.input.id,
      now: Date.now(),
    }),
  );
}

describe("M4 cycles explicit accepted business outcomes", () => {
  it("routes native succeeded business failure to researcher and back to development with one initial branch", () => {
    const f = fixture();
    const first = dispatchReady(
      f,
      21000,
      "Implement the exact business specification",
    );
    const d1 = stageReview(
      f,
      first.chief.scopeId,
      first.reserved.decision.id,
      21002,
    );
    const firstChoice = verifyChoice(f, d1, "failure");
    expect(firstChoice.decisionIds).toHaveLength(1);
    const researcher = f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, firstChoice.decisionIds[0]!))
      .get();
    expect(researcher).toMatchObject({
      kind: "result-edge",
      targetRoleId: "fixer",
      targetNodeId: "fix",
    });
    const r1receipt = receipt(f, d1);
    expect(r1receipt).toMatchObject({
      kind: "stage-reserved",
      trigger: "failure",
      edgeId: "failure",
      branchRootDecisionId: first.reserved.decision.id,
      sourceResultId: d1.raw.id,
    });
    expect(
      f.db
        .select()
        .from(agentTeamTaskResults)
        .where(eq(agentTeamTaskResults.id, d1.raw.id))
        .get(),
    ).toMatchObject({ terminalState: "succeeded", verdict: "accepted" });
    finishReview(f, d1);
    const r1 = stageReview(
      f,
      first.chief.scopeId,
      researcher!.id,
      21004,
      "succeeded",
      "Research complete; implement the corrected approach",
    );
    const secondChoice = verifyChoice(f, r1, "success");
    expect(receipt(f, r1)).toMatchObject({
      kind: "stage-reserved",
      trigger: "success",
      edgeId: "fix-success",
      branchRootDecisionId: first.reserved.decision.id,
    });
    const d2decision = f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, secondChoice.decisionIds[0]!))
      .get();
    expect(d2decision).toMatchObject({
      targetRoleId: "developer",
      targetNodeId: "work",
    });
    finishReview(f, r1);
    const d2 = stageReview(
      f,
      first.chief.scopeId,
      d2decision!.id,
      21006,
      "succeeded",
      "Verified business work completed",
    );
    verifyChoice(f, d2, "success");
    expect(receipt(f, d2)).toMatchObject({
      kind: "controller-return",
      trigger: "success",
      branchRootDecisionId: first.reserved.decision.id,
    });
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(4);
    expect(
      f.db
        .select()
        .from(agentTeamGraphScopes)
        .where(eq(agentTeamGraphScopes.id, first.chief.scopeId))
        .get(),
    ).toMatchObject({ transitionCount: 4 });
  });

  it("allows explicit business success for an authoritative native failed report", () => {
    const f = fixture();
    const first = dispatchReady(f, 21100);
    const w = stageReview(
      f,
      first.chief.scopeId,
      first.reserved.decision.id,
      21102,
      "failed",
      "Business verification passed although the native turn failed later",
    );
    verifyChoice(f, w, "success");
    expect(receipt(f, w)).toMatchObject({
      kind: "controller-return",
      trigger: "success",
      edgeId: "success",
    });
    expect(
      f.db
        .select()
        .from(agentTeamTaskResults)
        .where(eq(agentTeamTaskResults.id, w.raw.id))
        .get(),
    ).toMatchObject({ terminalState: "failed", verdict: "accepted" });
  });
});

function verificationArgs(w: ReturnType<typeof stageReview>) {
  return {
    inputId: w.review.input.id,
    requestId: w.reviewRun.requestId,
    turnId: w.reviewRun.turnId,
    source: w.reviewRun.source,
    resultId: w.raw.id,
    verdict: "accepted" as "accepted" | "rejected",
    evidence: {
      summary: "Checked actual business evidence",
      references: ["artifact:tests"],
    },
    now: Date.now(),
  };
}
function snapshot(f: ReturnType<typeof fixture>) {
  return Object.fromEntries(
    [
      "agent_team_graph_decisions",
      "agent_team_graph_scopes",
      "agent_team_tasks",
      "agent_team_task_results",
      "agent_team_managed_inputs",
      "agent_team_task_executions",
      "queued_thread_messages",
      "queued_task_runs",
      "threads",
    ].map((table) => [
      table,
      f.db.$client
        .prepare(
          `SELECT * FROM ${table} ORDER BY ${table === "queued_task_runs" ? "queued_message_id" : "id"}`,
        )
        .all(),
    ]),
  );
}
function readyReview(
  options: Parameters<typeof fixture>[0] = {},
  sequence = 21200,
) {
  const f = fixture(options);
  const first = dispatchReady(f, sequence);
  const w = stageReview(
    f,
    first.chief.scopeId,
    first.reserved.decision.id,
    sequence + 2,
  );
  return { f, first, w };
}

describe("M4 cycles outcome presence, replay and actual budgets", () => {
  it.each([{}, { outcome: undefined }, { outcome: "unknown" }])(
    "rejects missing or invalid accepted business outcome %j before any effects",
    (extra) => {
      const { f, w } = readyReview();
      const before = snapshot(f);
      expect(() =>
        f.db.transaction((tx) =>
          Reflect.apply(
            dbData.verifyAgentTeamControllerResultInTransaction,
            null,
            [tx, Object.assign(verificationArgs(w), extra)],
          ),
        ),
      ).toThrow();
      expect(snapshot(f)).toEqual(before);
    },
  );
  it.each([{ outcome: "success" as const }, { outcome: undefined }])(
    "rejects provided outcome on rejected self-rework %j atomically",
    (extra) => {
      const { f, w } = readyReview({ rework: 1 });
      const before = snapshot(f);
      expect(() =>
        f.db.transaction((tx) =>
          dbData.verifyAgentTeamControllerResultInTransaction(
            tx,
            Object.assign(
              verificationArgs(w),
              { verdict: "rejected" as const },
              extra,
            ),
          ),
        ),
      ).toThrow();
      expect(snapshot(f)).toEqual(before);
    },
  );
  it.each(["legacy", "rework"] as const)(
    "rejects explicitly undefined outcome on %s and owner verification before replay",
    (compiler) => {
      const { f, w } = readyReview({ compiler });
      const before = snapshot(f);
      expect(() =>
        f.db.transaction((tx) =>
          dbData.verifyAgentTeamControllerResultInTransaction(
            tx,
            Object.assign(verificationArgs(w), { outcome: undefined }),
          ),
        ),
      ).toThrow();
      expect(snapshot(f)).toEqual(before);
      expect(() =>
        f.db.transaction((tx) =>
          dbData.verifyAgentTeamResultInTransaction(
            tx,
            Object.assign(
              {
                resultId: w.raw.id,
                verdict: "accepted" as const,
                evidence: verificationArgs(w).evidence,
                verifier: { kind: "owner" as const },
              },
              { outcome: undefined },
            ),
          ),
        ),
      ).toThrow();
      expect(snapshot(f)).toEqual(before);
    },
  );
  it("replays exact choice once and rejects the opposite outcome even when both edges target the controller", () => {
    const { f, first, w } = readyReview({ sameTarget: true, recovery: false });
    const written = verifyChoice(f, w, "success");
    expect(receipt(f, w)).toMatchObject({
      kind: "controller-return",
      edgeId: "success",
      trigger: "success",
      branchRootDecisionId: first.reserved.decision.id,
    });
    const before = snapshot(f);
    expect(verifyChoice(f, w, "success")).toEqual(written);
    expect(snapshot(f)).toEqual(before);
    expect(() => verifyChoice(f, w, "failure")).toThrow();
    expect(snapshot(f)).toEqual(before);
    expect(() =>
      f.db.transaction((tx) =>
        dbData.verifyAgentTeamControllerResultInTransaction(
          tx,
          verificationArgs(w),
        ),
      ),
    ).toThrow();
    expect(snapshot(f)).toEqual(before);
  });
  it.each([
    [{ maxTransitions: 1 }, ["transitions"]],
    [{ maxTasks: 2 }, ["tasks"]],
    [{ maxControlTurns: 2 }, ["control-turns"]],
    [
      { maxTransitions: 1, maxTasks: 2, maxControlTurns: 2 },
      ["transitions", "tasks", "control-turns"],
    ],
  ] as const)(
    "commits accepted exhaustion without target or budget spend for %j",
    (options, exceeded) => {
      const { f, first, w } = readyReview(options);
      const before = snapshot(f);
      const tasksBefore = f.db.select().from(agentTeamTasks).all();
      const decisionsBefore = f.db.select().from(agentTeamGraphDecisions).all();
      const scopeBefore = f.db
        .select()
        .from(agentTeamGraphScopes)
        .where(eq(agentTeamGraphScopes.id, first.chief.scopeId))
        .get()!;
      const outcome = verifyChoice(f, w, "failure");
      expect(outcome.decisionIds).toEqual([]);
      expect(receipt(f, w)).toMatchObject({
        kind: "budget-exhausted",
        trigger: "failure",
        exceeded,
        branchRootDecisionId: first.reserved.decision.id,
      });
      const after = snapshot(f);
      for (const table of [
        "agent_team_managed_inputs",
        "agent_team_task_executions",
        "queued_thread_messages",
        "queued_task_runs",
        "threads",
      ])
        expect(after[table]).toEqual(before[table]);
      const tasksAfter = f.db.select().from(agentTeamTasks).all();
      expect(tasksAfter).toEqual(
        tasksBefore.map((task) =>
          task.id === w.raw.taskId
            ? {
                ...task,
                status: "completed",
                updatedAt: tasksAfter.find((saved) => saved.id === task.id)!
                  .updatedAt,
              }
            : task,
        ),
      );
      const decisionsAfter = f.db.select().from(agentTeamGraphDecisions).all();
      expect(decisionsAfter).toEqual(
        decisionsBefore.map((decision) =>
          decision.id === w.producer.id
            ? {
                ...decision,
                reviewAcceptedOutcomeDisposition: receipt(f, w)!,
                updatedAt: decisionsAfter.find(
                  (saved) => saved.id === decision.id,
                )!.updatedAt,
              }
            : decision,
        ),
      );
      expect(decisionsAfter).toHaveLength(3);
      const scopeAfter = f.db
        .select()
        .from(agentTeamGraphScopes)
        .where(eq(agentTeamGraphScopes.id, first.chief.scopeId))
        .get()!;
      expect(scopeAfter).toEqual({
        ...scopeBefore,
        phase: "blocked",
        waitEpoch: scopeBefore.waitEpoch + 1,
        updatedAt: scopeAfter.updatedAt,
      });
      expect(
        f.db
          .select()
          .from(agentTeamGraphScopes)
          .where(eq(agentTeamGraphScopes.id, first.chief.scopeId))
          .get(),
      ).toMatchObject({
        phase: "blocked",
        transitionCount: 1,
        controlTurnCount: 2,
      });
      expect(
        f.db
          .select()
          .from(agentTeamTaskResults)
          .where(eq(agentTeamTaskResults.id, w.raw.id))
          .get(),
      ).toMatchObject({
        verdict: "accepted",
        evidence: verificationArgs(w).evidence,
      });
      expect(verifyChoice(f, w, "failure")).toEqual(outcome);
      expect(snapshot(f)).toEqual(after);
      expect(
        dbData.getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
          f.db,
          first.chief.scopeId,
        ),
      ).toEqual(receipt(f, w));
      finishReview(f, w);
      expect(
        dbData.getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
          f.db,
          first.chief.scopeId,
        ),
      ).toEqual(receipt(f, w));
    },
  );
  it("returns to the same controller at the exact task and stage visit limits", () => {
    const { f, w } = readyReview({ maxTasks: 2, maxVisitsPerNode: 1 });
    const written = verifyChoice(f, w, "success");
    expect(written.decisionIds).toHaveLength(1);
    expect(receipt(f, w)).toMatchObject({
      kind: "controller-return",
      trigger: "success",
    });
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(2);
  });
  it("rolls verdict, receipt, task and scope back when actual SQLite aborts target reservation", () => {
    const { f, w } = readyReview();
    const before = snapshot(f);
    f.db.$client.exec(
      "CREATE TRIGGER cycles_abort_target BEFORE INSERT ON agent_team_graph_decisions WHEN NEW.kind = 'result-edge' BEGIN SELECT RAISE(ABORT, 'cycles-target-abort'); END",
    );
    expect(() => verifyChoice(f, w, "failure")).toThrow("cycles-target-abort");
    expect(snapshot(f)).toEqual(before);
    f.db.$client.exec("DROP TRIGGER cycles_abort_target");
    verifyChoice(f, w, "failure");
    expect(receipt(f, w)).toMatchObject({
      kind: "stage-reserved",
      trigger: "failure",
    });
  });
});

describe("M4 cycles scoped canonical and verified source context", () => {
  it("returns full original specification and paginated predecessor output beyond prompt excerpts", () => {
    const f = fixture();
    const businessPrompt =
      "business-spec:" + "x".repeat(20000) + ":canonical-suffix";
    const rawOutput = "raw-tests:" + "y".repeat(20000) + ":raw-suffix";
    const first = dispatchReady(f, 21500, businessPrompt);
    const d1 = stageReview(
      f,
      first.chief.scopeId,
      first.reserved.decision.id,
      21502,
      "succeeded",
      rawOutput,
    );
    const selected = verifyChoice(f, d1, "failure");
    finishReview(f, d1);
    const researcher = bindDeveloper(f, selected.decisionIds[0]!);
    admit(f.db, researcher.queuedMessageId, 21504);
    const context = dbData.getAgentTeamControllerStageSourceContext(
      f.db,
      researcher.inputId,
    );
    expect(context).toMatchObject({
      canonicalSpecification: {
        stageDecisionId: first.reserved.decision.id,
        taskId: d1.raw.taskId,
        prompt: businessPrompt,
      },
      currentStage: { nodeId: "fix", roleId: "fixer" },
      incoming: {
        sourceResultId: d1.raw.id,
        verdict: "accepted",
        businessOutcome: "failure",
      },
    });
    expect(context?.ancestry.map((a) => a.resultId)).toEqual([d1.raw.id]);
    const page = dbData.listAgentTeamControllerStageSourceResults(f.db, {
      inputId: researcher.inputId,
      limit: 1,
    });
    expect(page).toHaveLength(1);
    expect(page[0]).toMatchObject({
      id: d1.raw.id,
      output: rawOutput,
      terminalState: "succeeded",
      verdict: "accepted",
      evidence: verificationArgs(d1).evidence,
    });
    expect(
      dbData.listAgentTeamControllerStageSourceResults(f.db, {
        inputId: researcher.inputId,
        limit: 1,
        afterResultId: d1.raw.id,
      }),
    ).toEqual([]);
    expect(() =>
      dbData.listAgentTeamControllerStageSourceResults(f.db, {
        inputId: researcher.inputId,
        limit: 1,
        afterResultId: "foreign-result",
      }),
    ).toThrow();
  });
});

describe("M4 cycles exact visit/traversal budgets and persisted legacy replay", () => {
  it("exhausts the second Development visit after a verified Researcher success", () => {
    const {
      f,
      first,
      w: d1,
    } = readyReview({ maxVisitsPerNode: 1, maxTasks: 16 });
    const selected = verifyChoice(f, d1, "failure");
    finishReview(f, d1);
    const r1 = stageReview(
      f,
      first.chief.scopeId,
      selected.decisionIds[0]!,
      21600,
    );
    const taskCount = f.db.select().from(agentTeamTasks).all().length;
    const outcome = verifyChoice(f, r1, "success");
    expect(outcome.decisionIds).toEqual([]);
    expect(receipt(f, r1)).toMatchObject({
      kind: "budget-exhausted",
      exceeded: ["visits-per-node"],
      edgeId: "fix-success",
      branchRootDecisionId: first.reserved.decision.id,
    });
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(taskCount);
    expect(
      f.db
        .select()
        .from(agentTeamGraphScopes)
        .where(eq(agentTeamGraphScopes.id, first.chief.scopeId))
        .get(),
    ).toMatchObject({ transitionCount: 2 });
  });
  it("exhausts a repeated selected failure edge while independent task/visit/control budgets remain", () => {
    const {
      f,
      first,
      w: d1,
    } = readyReview({ maxTraversalsPerEdge: 1, maxTasks: 16 });
    const firstChoice = verifyChoice(f, d1, "failure");
    finishReview(f, d1);
    const r1 = stageReview(
      f,
      first.chief.scopeId,
      firstChoice.decisionIds[0]!,
      21700,
    );
    const secondChoice = verifyChoice(f, r1, "success");
    finishReview(f, r1);
    const d2 = stageReview(
      f,
      first.chief.scopeId,
      secondChoice.decisionIds[0]!,
      21702,
    );
    const taskCount = f.db.select().from(agentTeamTasks).all().length;
    const outcome = verifyChoice(f, d2, "failure");
    expect(outcome.decisionIds).toEqual([]);
    expect(receipt(f, d2)).toMatchObject({
      kind: "budget-exhausted",
      exceeded: ["traversals-per-edge"],
      edgeId: "failure",
      branchRootDecisionId: first.reserved.decision.id,
    });
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(taskCount);
    expect(
      f.db
        .select()
        .from(agentTeamGraphScopes)
        .where(eq(agentTeamGraphScopes.id, first.chief.scopeId))
        .get(),
    ).toMatchObject({ transitionCount: 3 });
  });
  it.each(["legacy", "rework"] as const)(
    "rejects provided outcome on immutable %s replay after a genuine successful verification",
    (compiler) => {
      const { f, w } = readyReview({ compiler });
      const args = verificationArgs(w);
      const accepted = f.db.transaction((tx) =>
        dbData.verifyAgentTeamControllerResultInTransaction(tx, args),
      );
      expect(accepted.result.verdict).toBe("accepted");
      const before = snapshot(f);
      expect(
        f.db.transaction((tx) =>
          dbData.verifyAgentTeamControllerResultInTransaction(tx, args),
        ),
      ).toEqual(accepted);
      expect(snapshot(f)).toEqual(before);
      for (const outcome of [undefined, "success"] as const) {
        expect(() =>
          f.db.transaction((tx) =>
            dbData.verifyAgentTeamControllerResultInTransaction(
              tx,
              Object.assign({}, args, { outcome }),
            ),
          ),
        ).toThrow();
        expect(snapshot(f)).toEqual(before);
      }
    },
  );
  it("rejects provided outcome on genuine final-owner immutable replay", () => {
    const { f, w } = readyReview({ compiler: "legacy" });
    const accepted = f.db.transaction((tx) =>
      dbData.verifyAgentTeamControllerResultInTransaction(
        tx,
        verificationArgs(w),
      ),
    );
    finishReview(f, w);
    const final = f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: accepted.decisionIds[0]!,
        now: Date.now(),
      }),
    );
    const run = admit(f.db, final.input.queuedMessageId, 21800);
    const output = "Genuine final report for owner verification";
    finalMessage(f.db, run, 21800, output);
    finish(f.db, run);
    expect(
      f.db.transaction((tx) =>
        reconcileAgentTeamControllerInputInTransaction(tx, {
          inputId: final.input.id,
          now: Date.now(),
        }),
      ),
    ).toMatchObject({ handled: false });
    const root = f.db.transaction((tx) =>
      dbData.recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: final.input.queuedMessageId,
        requestId: run.requestId,
        turnId: run.turnId,
        source: run.source,
        terminalState: "succeeded",
        output,
        outputEventSequence: 21800,
        outputTruncated: false,
      }),
    ).result;
    if (root === null) throw new Error("Actual root final report missing");
    const ownerArgs = {
      resultId: root.id,
      verdict: "accepted" as const,
      evidence: {
        summary: "Owner checked the final native report",
        references: ["artifact:final-owner"],
      },
      verifier: { kind: "owner" as const },
    };
    f.db.transaction((tx) =>
      dbData.verifyAgentTeamResultInTransaction(tx, ownerArgs),
    );
    const before = snapshot(f);
    expect(
      f.db.transaction((tx) =>
        dbData.verifyAgentTeamResultInTransaction(tx, ownerArgs),
      ),
    ).toMatchObject({ verdict: "accepted", verifierKind: "owner" });
    for (const outcome of [undefined, "success"] as const) {
      expect(() =>
        f.db.transaction((tx) =>
          dbData.verifyAgentTeamResultInTransaction(
            tx,
            Object.assign({}, ownerArgs, { outcome }),
          ),
        ),
      ).toThrow();
      expect(snapshot(f)).toEqual(before);
    }
  });
  it("pages two nonempty exact predecessor pages and keeps the initial specification through the cycle", () => {
    const f = fixture({ maxTasks: 16 });
    const businessPrompt =
      "Canonical specification " + "s".repeat(20000) + " END-INITIAL-SPEC";
    const first = dispatchReady(f, 21900, businessPrompt);
    const d1 = stageReview(
      f,
      first.chief.scopeId,
      first.reserved.decision.id,
      21902,
      "succeeded",
      "D1-RAW " + "d".repeat(20000),
    );
    const firstChoice = verifyChoice(f, d1, "failure");
    finishReview(f, d1);
    const r1 = stageReview(
      f,
      first.chief.scopeId,
      firstChoice.decisionIds[0]!,
      21904,
      "succeeded",
      "R1-RAW " + "r".repeat(20000),
    );
    const secondChoice = verifyChoice(f, r1, "success");
    finishReview(f, r1);
    const d2 = bindDeveloper(f, secondChoice.decisionIds[0]!);
    admit(f.db, d2.queuedMessageId, 21906);
    const context = dbData.getAgentTeamControllerStageSourceContext(
      f.db,
      d2.inputId,
    );
    expect(context?.canonicalSpecification.prompt).toBe(businessPrompt);
    expect(context?.ancestry.map((a) => a.resultId)).toEqual([
      r1.raw.id,
      d1.raw.id,
    ]);
    const expected = [d1.raw, r1.raw].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    const page1 = dbData.listAgentTeamControllerStageSourceResults(f.db, {
      inputId: d2.inputId,
      limit: 1,
    });
    expect(page1).toHaveLength(1);
    expect(page1[0]).toEqual(
      f.db
        .select()
        .from(agentTeamTaskResults)
        .where(eq(agentTeamTaskResults.id, expected[0]!.id))
        .get(),
    );
    const page2 = dbData.listAgentTeamControllerStageSourceResults(f.db, {
      inputId: d2.inputId,
      limit: 1,
      afterResultId: page1[0]!.id,
    });
    expect(page2).toHaveLength(1);
    expect(page2[0]).toEqual(
      f.db
        .select()
        .from(agentTeamTaskResults)
        .where(eq(agentTeamTaskResults.id, expected[1]!.id))
        .get(),
    );
    expect(
      dbData.listAgentTeamControllerStageSourceResults(f.db, {
        inputId: d2.inputId,
        limit: 1,
        afterResultId: page2[0]!.id,
      }),
    ).toEqual([]);
  });
});

describe("M4 cycles shared rejected branch, owned continuation cursor and current receipt", () => {
  it("retains one rejected rework budget through accepted failure/research/success routing", () => {
    const { f, first, w: d1 } = readyReview({ rework: 1, maxTasks: 16 });
    const rejected = f.db.transaction((tx) =>
      dbData.verifyAgentTeamControllerResultInTransaction(tx, {
        ...verificationArgs(d1),
        verdict: "rejected",
      }),
    );
    expect(rejected.reworkDisposition).toMatchObject({
      kind: "reserved",
      branchRootDecisionId: first.reserved.decision.id,
      nextReworkOrdinal: 1,
    });
    finishReview(f, d1);
    const d1rework = stageReview(
      f,
      first.chief.scopeId,
      rejected.decisionIds[0]!,
      22000,
    );
    const research = verifyChoice(f, d1rework, "failure");
    finishReview(f, d1rework);
    const r1 = stageReview(
      f,
      first.chief.scopeId,
      research.decisionIds[0]!,
      22002,
    );
    const development = verifyChoice(f, r1, "success");
    finishReview(f, r1);
    const d2 = stageReview(
      f,
      first.chief.scopeId,
      development.decisionIds[0]!,
      22004,
    );
    const beforeTasks = f.db.select().from(agentTeamTasks).all().length;
    const exhausted = f.db.transaction((tx) =>
      dbData.verifyAgentTeamControllerResultInTransaction(tx, {
        ...verificationArgs(d2),
        verdict: "rejected",
      }),
    );
    expect(exhausted.reworkDisposition).toMatchObject({
      kind: "budget-exhausted",
      exceeded: ["reworks-per-branch"],
      branchRootDecisionId: first.reserved.decision.id,
      nextReworkOrdinal: 2,
    });
    expect(exhausted.decisionIds).toEqual([]);
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(beforeTasks);
  });
  it("accepts an actual owned child cursor only as a lexical source position on the current continuation", () => {
    const { f, first, w: d1 } = readyReview({ children: true, maxTasks: 16 });
    const research = verifyChoice(f, d1, "failure");
    finishReview(f, d1);
    const r1 = stageReview(
      f,
      first.chief.scopeId,
      research.decisionIds[0]!,
      22100,
    );
    const development = verifyChoice(f, r1, "success");
    finishReview(f, r1);
    const d2 = bindDeveloper(f, development.decisionIds[0]!);
    const run = admit(f.db, d2.queuedMessageId, 22102);
    const decision = f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, development.decisionIds[0]!))
      .get()!;
    const child = f.db.transaction((tx) =>
      dbData.reserveAgentTeamChildTaskInTransaction(tx, {
        parentTaskId: decision.targetTaskId,
        parentGeneration: 0,
        requestGeneration: 0,
        delegationKey: "actual-cycles-child",
        roleId: "specialist",
        prompt: "Check the revised implementation",
      }),
    );
    let execution:
      | ReturnType<typeof dbData.enqueueAgentTeamTaskInTransaction>
      | undefined;
    createThread(f.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: f.accepted.request.originEnvironmentId,
      providerId: "codex",
      parentThreadId: d2.thread.id,
      status: "pending",
      beforeCommit: ({ tx, threadId }) => {
        execution = dbData.enqueueAgentTeamTaskInTransaction(tx, {
          taskId: child.id,
          taskGeneration: 0,
          requestGeneration: 0,
          threadId,
        });
      },
    });
    if (execution === undefined)
      throw new Error("Actual specialist binding missing");
    f.db.transaction((tx) =>
      dbData.recordManagedYieldInTransaction(tx, {
        inputId: d2.inputId,
        requestId: run.requestId,
        turnId: run.turnId,
        source: run.source,
        awaitedTaskIds: [child.id],
      }),
    );
    finish(f.db, run);
    f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: d2.inputId,
        now: Date.now(),
      }),
    );
    const childRun = admit(f.db, execution.queuedMessageId, 22103);
    expect(
      dbData.getAgentTeamControllerStageSourceContext(
        f.db,
        dbData.getAgentTeamManagedInputByQueue(f.db, execution.queuedMessageId)!
          .id,
      ),
    ).toBeNull();
    finalMessage(f.db, childRun, 22103, "Actual specialist report");
    finish(f.db, childRun);
    const childReport = f.db.transaction((tx) =>
      dbData.recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: childRun.queue.id,
        requestId: childRun.requestId,
        turnId: childRun.turnId,
        source: childRun.source,
        terminalState: "succeeded",
        output: "Actual specialist report",
        outputEventSequence: 22103,
        outputTruncated: false,
      }),
    ).result;
    if (childReport === null)
      throw new Error("Actual specialist raw report missing");
    const continuation = f.db.transaction((tx) =>
      dbData.enqueueAgentTeamContinuationInTransaction(tx, {
        yieldInputId: d2.inputId,
      }),
    );
    if (continuation === null)
      throw new Error("Actual same-stage continuation missing");
    admit(f.db, continuation.input.queuedMessageId, 22104);
    expect(continuation.input.resultIds).toEqual([childReport.id]);
    const page = dbData.listAgentTeamControllerStageSourceResults(f.db, {
      inputId: continuation.input.id,
      afterResultId: childReport.id,
      limit: 10,
    });
    const expected = [d1.raw, r1.raw]
      .filter((row) => row.id > childReport.id)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    expect(page.map((row) => row.id)).toEqual(expected.map((row) => row.id));
    expect(page.some((row) => row.id === childReport.id)).toBe(false);
    expect(
      dbData
        .getAgentTeamControllerStageSourceContext(f.db, continuation.input.id)
        ?.ancestry.map((a) => a.resultId),
    ).toEqual([r1.raw.id, d1.raw.id]);
    expect(() =>
      dbData.getAgentTeamControllerStageSourceContext(f.db, d2.inputId),
    ).toThrow();
    const before = snapshot(f);
    expect(() =>
      f.db.transaction((tx) =>
        dbData.verifyAgentTeamResultInTransaction(
          tx,
          Object.assign(
            {
              resultId: childReport.id,
              verdict: "accepted" as const,
              evidence: {
                summary: "Checked actual specialist report",
                references: ["artifact:specialist"],
              },
              verifier: {
                kind: "managed-input" as const,
                inputId: continuation.input.id,
              },
            },
            { outcome: undefined },
          ),
        ),
      ),
    ).toThrow();
    expect(snapshot(f)).toEqual(before);
  });
  it("keeps exhausted receipt through native settlement then returns null after real root Stop without rewriting it", () => {
    const { f, first, w } = readyReview({ maxTasks: 2 });
    verifyChoice(f, w, "failure");
    const saved = receipt(f, w);
    finishReview(f, w);
    expect(
      dbData.getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
        f.db,
        first.chief.scopeId,
      ),
    ).toEqual(saved);
    f.db.transaction((tx) =>
      dbData.cancelAgentTeamTaskTreeInTransaction(tx, {
        taskId: f.accepted.task.id,
        expectedGeneration: 0,
      }),
    );
    expect(
      dbData.getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
        f.db,
        first.chief.scopeId,
      ),
    ).toBeNull();
    expect(receipt(f, w)).toEqual(saved);
  });
  it("fails closed on active receipt reason corruption rather than treating it as absent history", () => {
    const { f, first, w } = readyReview({ maxTasks: 2 });
    verifyChoice(f, w, "failure");
    const saved = receipt(f, w);
    f.db.$client
      .prepare(
        "UPDATE agent_team_graph_decisions SET review_accepted_outcome_disposition = ? WHERE id = ?",
      )
      .run(
        JSON.stringify({ ...saved, exceeded: ["not-a-budget"] }),
        w.producer.id,
      );
    expect(() =>
      dbData.getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
        f.db,
        first.chief.scopeId,
      ),
    ).toThrow();
  });
});

describe("M4 cycles exact current handoff and immutable accepted provenance", () => {
  it("returns null across the real next-review reservation before and after bind without mutating the old receipt", () => {
    const { f, first, w: d1 } = readyReview();
    const selected = verifyChoice(f, d1, "failure");
    const saved = receipt(f, d1);
    finishReview(f, d1);
    expect(
      dbData.getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
        f.db,
        first.chief.scopeId,
      ),
    ).toEqual(saved);
    const r1 = bindDeveloper(f, selected.decisionIds[0]!);
    const run = admit(f.db, r1.queuedMessageId, 22200);
    const output = "Researcher native output for the next exact review";
    finalMessage(f.db, run, 22200, output);
    finish(f.db, run);
    const raw = f.db.transaction((tx) =>
      dbData.recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: r1.queuedMessageId,
        requestId: run.requestId,
        turnId: run.turnId,
        source: run.source,
        terminalState: "succeeded",
        output,
        outputEventSequence: 22200,
        outputTruncated: false,
      }),
    ).result;
    if (raw === null) throw new Error("Actual Researcher raw missing");
    f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: r1.inputId,
        now: Date.now(),
      }),
    );
    const pending = f.db
      .select()
      .from(agentTeamGraphDecisions)
      .all()
      .find(
        (decision) =>
          decision.kind === "review" && decision.sourceResultId === raw.id,
      )!;
    expect(
      f.db
        .select()
        .from(agentTeamGraphScopes)
        .where(eq(agentTeamGraphScopes.id, first.chief.scopeId))
        .get(),
    ).toMatchObject({
      currentControlInputId: d1.review.input.id,
      waitEpoch: d1.producer.waitEpoch + 2,
    });
    const before = snapshot(f);
    expect(
      dbData.getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
        f.db,
        first.chief.scopeId,
      ),
    ).toBeNull();
    f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: d1.review.input.id,
        now: Date.now(),
      }),
    );
    expect(snapshot(f)).toEqual(before);
    f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: pending.id,
        now: Date.now(),
      }),
    );
    expect(
      dbData.getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
        f.db,
        first.chief.scopeId,
      ),
    ).toBeNull();
    expect(receipt(f, d1)).toEqual(saved);
  });
  it.each(["raw", "verifier", "target", "trigger"] as const)(
    "fails closed on active accepted %s provenance corruption",
    (field) => {
      const { f, first, w } = readyReview();
      const selected = verifyChoice(f, w, "failure");
      expect(
        dbData.getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
          f.db,
          first.chief.scopeId,
        ),
      ).toEqual(receipt(f, w));
      if (field === "raw")
        f.db
          .update(agentTeamTaskResults)
          .set({ output: "Tampered raw body" })
          .where(eq(agentTeamTaskResults.id, w.raw.id))
          .run();
      if (field === "verifier")
        f.db.$client
          .prepare(
            "UPDATE queued_task_runs SET turn_id = ? WHERE queued_message_id = ?",
          )
          .run("tampered-chief-native-turn", w.review.input.queuedMessageId);
      if (field === "target") {
        const target = f.db
          .select()
          .from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, selected.decisionIds[0]!))
          .get()!;
        f.db
          .update(agentTeamTasks)
          .set({ prompt: "Tampered ordinary business activation" })
          .where(eq(agentTeamTasks.id, target.targetTaskId))
          .run();
      }
      if (field === "trigger")
        f.db.$client
          .prepare(
            "UPDATE agent_team_graph_decisions SET review_accepted_outcome_disposition = ? WHERE id = ?",
          )
          .run(
            JSON.stringify({ ...receipt(f, w), trigger: "success" }),
            w.producer.id,
          );
      expect(() =>
        dbData.getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
          f.db,
          first.chief.scopeId,
        ),
      ).toThrow();
    },
  );
  it("enforces the actual absolute deadline before first outcome while retaining exact committed replay", () => {
    const { f, first, w } = readyReview();
    const scope = f.db
      .select()
      .from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.id, first.chief.scopeId))
      .get()!;
    const before = snapshot(f);
    expect(() =>
      f.db.transaction((tx) =>
        dbData.verifyAgentTeamControllerResultInTransaction(tx, {
          ...verificationArgs(w),
          outcome: "failure",
          now: scope.deadlineAt + 1,
        }),
      ),
    ).toThrow();
    expect(snapshot(f)).toEqual(before);
    const committed = verifyChoice(f, w, "failure");
    const after = snapshot(f);
    expect(
      f.db.transaction((tx) =>
        dbData.verifyAgentTeamControllerResultInTransaction(tx, {
          ...verificationArgs(w),
          outcome: "failure",
          now: scope.deadlineAt + 1,
        }),
      ),
    ).toEqual(committed);
    expect(snapshot(f)).toEqual(after);
  });
});

function fileDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "m4-cycles-durable-"));
  directories.push(directory);
  const path = join(directory, "database.sqlite");
  const template = createMigratedConnection();
  try {
    writeFileSync(path, template.$client.serialize());
  } finally {
    template.$client.close();
  }
  const db = createConnection(path);
  open.push(db);
  return { db, path };
}

describe("M4 cycles durable accepted receipt and two SQLite writer connections", () => {
  it.each(["stage-reserved", "controller-return", "budget-exhausted"] as const)(
    "reopens %s and replays its exact chosen outcome and evidence without new budget spend",
    (kind) => {
      const { db, path } = fileDatabase();
      const { f, first, w } = readyReview({
        db,
        ...(kind === "budget-exhausted" ? { maxTasks: 2 } : {}),
      });
      const choice = kind === "controller-return" ? "success" : "failure";
      const committed = verifyChoice(f, w, choice);
      expect(receipt(f, w)).toMatchObject({
        kind,
        trigger: choice,
        branchRootDecisionId: first.reserved.decision.id,
      });
      const savedReceipt = receipt(f, w);
      const before = snapshot(f);
      open.splice(open.indexOf(db), 1);
      db.$client.close();
      const reopened = createConnection(path);
      open.push(reopened);
      const recovered = { ...f, db: reopened };
      expect(verifyChoice(recovered, w, choice)).toEqual(committed);
      expect(snapshot(recovered)).toEqual(before);
      expect(receipt(recovered, w)).toEqual(savedReceipt);
      expect(() =>
        verifyChoice(
          recovered,
          w,
          choice === "success" ? "failure" : "success",
        ),
      ).toThrow();
      expect(snapshot(recovered)).toEqual(before);
      expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
    },
  );
  it("serializes two real SQLite writers and commits one exact fresh stage despite same-choice retry and opposite-choice conflict", () => {
    const { db, path } = fileDatabase();
    const { f, first, w } = readyReview({ db });
    const contender = createConnection(path);
    open.push(contender);
    contender.$client.pragma("busy_timeout = 0");
    const other = { ...f, db: contender };
    expect(receipt(other, w)).toBeNull();
    const tasksBefore = db.select().from(agentTeamTasks).all().length;
    let committed: ReturnType<typeof verifyChoice> | undefined;
    db.transaction(
      (tx) => {
        committed = dbData.verifyAgentTeamControllerResultInTransaction(tx, {
          ...verificationArgs(w),
          outcome: "failure",
        });
        expect(() => verifyChoice(other, w, "failure")).toThrow(
          /locked|SQLITE_BUSY/,
        );
      },
      { behavior: "immediate" },
    );
    if (committed === undefined)
      throw new Error("Actual accepted writer transaction did not commit");
    const beforeRetry = snapshot(f);
    expect(verifyChoice(other, w, "failure")).toEqual(committed);
    expect(snapshot(other)).toEqual(beforeRetry);
    expect(() => verifyChoice(other, w, "success")).toThrow();
    expect(snapshot(f)).toEqual(beforeRetry);
    expect(db.select().from(agentTeamTasks).all()).toHaveLength(
      tasksBefore + 1,
    );
    expect(
      db
        .select()
        .from(agentTeamGraphDecisions)
        .all()
        .filter((decision) => decision.kind === "result-edge"),
    ).toHaveLength(1);
    expect(
      db
        .select()
        .from(agentTeamGraphScopes)
        .where(eq(agentTeamGraphScopes.id, first.chief.scopeId))
        .get(),
    ).toMatchObject({ transitionCount: 2, controlTurnCount: 2 });
    expect(receipt(f, w)).toEqual(receipt(other, w));
  });
});
