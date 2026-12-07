import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { migrate as drizzleMigrate } from "drizzle-orm/better-sqlite3/migrator";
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

const fanoutColumns = {
  agent_team_graph_scopes: ["fanout_state"],
  agent_team_graph_decisions: [
    "review_fanout_disposition",
    "branch_root_decision_id",
    "branch_provenance",
    "branch_state",
    "ready_ordinal",
    "admission_lease",
  ],
};
type RawRow = Record<string, string | number | null | Uint8Array>;
function ordinaryTables(db: DbConnection) {
  return db.$client
    .prepare<[], { name: string }>(
      "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}
function oldColumns(table: string, row: RawRow): RawRow {
  const added =
    table === "agent_team_graph_scopes"
      ? fanoutColumns.agent_team_graph_scopes
      : table === "agent_team_graph_decisions"
        ? fanoutColumns.agent_team_graph_decisions
        : [];
  return Object.fromEntries(
    Object.entries(row).filter(([name]) => !added.includes(name)),
  );
}
function columnNames(db: DbConnection, table: string) {
  return db.$client
    .prepare<[], { name: string }>(
      `SELECT name FROM pragma_table_info('${table}')`,
    )
    .all()
    .map((row) => row.name);
}
function schemaFixture() {
  return readyReview({ compiler: "cycles", key: "-schema" }, 41000);
}
function prefixProvenance(root: string) {
  return {
    version: 1,
    kind: "prefix",
    originalBusinessRootDecisionId: root,
    parentBranchRootDecisionId: null,
    capturedBranchCancelEpoch: 0,
    inheritedPrefixReworks: 0,
  };
}
function scopeState() {
  return {
    version: 1,
    revision: 0,
    nextReadyOrdinal: 1,
    forkReviewDecisionId: null,
    fairness: { lastAdmitted: null, controlPreferenceUsed: false },
    aggregateFailure: null,
    closeWorkIntent: null,
    tokens: [],
  };
}
function receiptExamples(t: ReturnType<typeof schemaFixture>) {
  const root = t.first.reserved.decision.id;
  const common = {
    version: 1,
    sourceStageDecisionId: root,
    sourceResultId: t.w.raw.id,
    sourceInputId: t.w.stage.inputId,
    verifierInputId: t.w.review.input.id,
    originalBusinessRootDecisionId: root,
    sourceBranchRootDecisionId: root,
    sourceBranchEpoch: 0,
    verificationSourceHash: t.w.producer.sourceHash,
    decidedAt: Date.now(),
    charges: {
      transitions: 0,
      tasks: 0,
      controlHolds: 0,
      edgeTraversals: [],
      nodeVisits: [],
    },
  };
  const tokenSpec = {
    tokenKey: JSON.stringify(["prefix-control-v1", t.w.producer.id, "final"]),
    owner: { kind: "prefix", ownerReviewDecisionId: t.w.producer.id },
    capacity: 1,
    sourceReceiptHash: t.w.producer.sourceHash,
    membershipHash: null,
    scopeCancelEpoch: 0,
    kind: "final",
    branchRootDecisionId: null,
    branchEpoch: null,
  };
  return [
    {
      ...common,
      kind: "fork-reserved",
      verdict: "accepted",
      trigger: "failure",
      selectedEdgeSetHash: t.w.producer.sourceHash,
      membershipHash: t.w.producer.sourceHash,
      inheritedPrefixReworks: 0,
      members: [{}, {}],
      tokenSpecs: [{}, {}, {}],
    },
    {
      ...common,
      kind: "branch-arrived",
      verdict: "accepted",
      trigger: "success",
      edgeId: "return",
      forkReviewDecisionId: t.w.producer.id,
      membershipHash: t.w.producer.sourceHash,
      arrival: {},
    },
    {
      ...common,
      kind: "controller-return",
      verdict: "accepted",
      trigger: "success",
      edgeId: "success",
      tokenSpec,
    },
    {
      ...common,
      kind: "rework-reserved",
      verdict: "rejected",
      edgeId: "rework",
      targetDecisionId: root,
      nextReworkOrdinal: 1,
      tokenSpec,
    },
    {
      ...common,
      kind: "exhausted",
      verdict: "accepted",
      trigger: "failure",
      selectedEdgeSetHash: t.w.producer.sourceHash,
      exhaustion: { kind: "budgets", reasons: ["tasks"] },
    },
    {
      ...common,
      kind: "exhausted",
      verdict: "rejected",
      route: null,
      exhaustion: { kind: "rework_disabled" },
    },
    {
      ...common,
      kind: "exhausted",
      verdict: "rejected",
      edgeId: "rework",
      exhaustion: { kind: "budgets", reasons: ["reworks-per-branch"] },
    },
  ];
}
function writeReceipt(t: ReturnType<typeof schemaFixture>, value: unknown) {
  return t.f.db.$client
    .prepare(
      "UPDATE agent_team_graph_decisions SET branch_root_decision_id=?,branch_provenance=?,review_fanout_disposition=? WHERE id=?",
    )
    .run(
      t.first.reserved.decision.id,
      JSON.stringify(prefixProvenance(t.first.reserved.decision.id)),
      JSON.stringify(value),
      t.w.producer.id,
    );
}

describe("M4 fanout physical schema", () => {
  it("adds exactly seven nullable defaultless fields and a no-action branch self-reference", () => {
    const db = createMigratedConnection();
    open.push(db);
    for (const [table, columns] of Object.entries(fanoutColumns)) {
      const info = db.$client
        .prepare<
          [],
          { name: string; notnull: number; dflt_value: string | null }
        >(`SELECT name,"notnull",dflt_value FROM pragma_table_info('${table}')`)
        .all();
      for (const name of columns)
        expect(info.find((column) => column.name === name)).toEqual({
          name,
          notnull: 0,
          dflt_value: null,
        });
    }
    expect(
      db.$client
        .prepare(
          'SELECT "table","from","to",on_update,on_delete FROM pragma_foreign_key_list(\'agent_team_graph_decisions\') WHERE "from"=\'branch_root_decision_id\'',
        )
        .all(),
    ).toEqual([
      {
        table: "agent_team_graph_decisions",
        from: "branch_root_decision_id",
        to: "id",
        on_update: "NO ACTION",
        on_delete: "NO ACTION",
      },
    ]);
    expect(
      db.$client
        .prepare<[], { notnull: number }>(
          "SELECT \"notnull\" FROM pragma_table_info('agent_team_graph_decisions') WHERE name='target_task_id'",
        )
        .get()?.notnull,
    ).toBe(1);
  });
  it("pairs the fourth compiler literal with explicit scope state and rejects incomplete or malformed state", () => {
    const t = schemaFixture();
    const set = t.f.db.$client.prepare(
      "UPDATE agent_team_graph_scopes SET compiler_version=?,fanout_state=? WHERE id=?",
    );
    expect(() =>
      set.run("controller-fanout-v1", null, t.first.chief.scopeId),
    ).toThrow();
    expect(() =>
      set.run(
        "controller-sequential-cycles-v1",
        JSON.stringify(scopeState()),
        t.first.chief.scopeId,
      ),
    ).toThrow();
    for (const invalid of [
      "{",
      "null",
      "[]",
      JSON.stringify({ ...scopeState(), version: null }),
      JSON.stringify({ ...scopeState(), tokens: null }),
      JSON.stringify({ ...scopeState(), fairness: { lastAdmitted: null } }),
      JSON.stringify({ ...scopeState(), extra: true }),
    ])
      expect(() =>
        set.run("controller-fanout-v1", invalid, t.first.chief.scopeId),
      ).toThrow();
    expect(() =>
      set.run(
        "controller-fanout-v1",
        JSON.stringify(scopeState()),
        t.first.chief.scopeId,
      ),
    ).not.toThrow();
    expect(() =>
      set.run(
        "unknown-fanout",
        JSON.stringify(scopeState()),
        t.first.chief.scopeId,
      ),
    ).toThrow();
    expect(() =>
      dbData.requireAgentTeamControllerScopeContext(
        t.f.db,
        t.first.chief.scopeId,
      ),
    ).toThrow();
  });
  it("checks outer receipt variants without claiming nested-item or cross-row authority", () => {
    const t = schemaFixture();
    for (const value of receiptExamples(t))
      expect(() => writeReceipt(t, value)).not.toThrow();
    for (const base of receiptExamples(t)) {
      const withoutKind = Object.fromEntries(
        Object.entries(base).filter(([key]) => key !== "kind"),
      );
      const withoutVerdict = Object.fromEntries(
        Object.entries(base).filter(([key]) => key !== "verdict"),
      );
      for (const value of [
        withoutKind,
        { ...base, kind: null },
        { ...base, kind: "other" },
        withoutVerdict,
        { ...base, verdict: null },
        { ...base, version: null },
        { ...base, sourceBranchEpoch: -1 },
        { ...base, verificationSourceHash: "z".repeat(64) },
        { ...base, charges: { ...base.charges, transitions: null } },
        { ...base, extra: true },
      ])
        expect(() => writeReceipt(t, value)).toThrow();
      if (base.verdict === "accepted")
        for (const trigger of [null, "cancelled", undefined])
          expect(() => writeReceipt(t, { ...base, trigger })).toThrow();
      if (base.verdict === "rejected")
        expect(() =>
          writeReceipt(t, { ...base, trigger: "failure" }),
        ).toThrow();
      if (base.kind === "exhausted")
        expect(() =>
          writeReceipt(t, { ...base, charges: { ...base.charges, tasks: 1 } }),
        ).toThrow();
    }
    const disabled = receiptExamples(t).find(
      (value) => value.kind === "exhausted" && "route" in value,
    );
    expect(() => writeReceipt(t, { ...disabled, route: "implicit" })).toThrow();
    expect(() =>
      writeReceipt(t, { ...disabled, exhaustion: { kind: null } }),
    ).toThrow();
    t.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_decisions SET review_fanout_disposition=NULL,branch_root_decision_id=NULL,branch_provenance=NULL WHERE id=?",
      )
      .run(t.w.producer.id);
    verifyChoice(t.f, t.w, "failure");
    expect(() => writeReceipt(t, receiptExamples(t)[2])).toThrow();
  });
  it("checks branch root identity, nullable metadata pairs and safe ready ordinals", () => {
    const t = schemaFixture();
    const root = t.first.reserved.decision.id;
    const set = t.f.db.$client.prepare(
      "UPDATE agent_team_graph_decisions SET branch_root_decision_id=?,branch_provenance=? WHERE id=?",
    );
    expect(() => set.run(root, null, root)).toThrow();
    expect(() =>
      set.run(null, JSON.stringify(prefixProvenance(root)), root),
    ).toThrow();
    expect(() =>
      set.run("absent", JSON.stringify(prefixProvenance(root)), root),
    ).toThrow();
    expect(() =>
      set.run(
        root,
        JSON.stringify({ ...prefixProvenance(root), kind: null }),
        root,
      ),
    ).toThrow();
    expect(() =>
      set.run(root, JSON.stringify(prefixProvenance(root)), root),
    ).not.toThrow();
    const state = {
      version: 1,
      revision: 0,
      branchCancelEpoch: 0,
      currentVisitDecisionId: root,
      phase: "open",
      arrival: null,
      failure: null,
      stop: null,
    };
    const write = t.f.db.$client.prepare(
      "UPDATE agent_team_graph_decisions SET branch_state=? WHERE id=?",
    );
    expect(() => write.run(JSON.stringify(state), root)).not.toThrow();
    expect(() =>
      write.run(JSON.stringify({ ...state, phase: null }), root),
    ).toThrow();
    expect(() => write.run(JSON.stringify(state), t.w.producer.id)).toThrow();
    const ready = t.f.db.$client.prepare(
      "UPDATE agent_team_graph_decisions SET ready_ordinal=? WHERE id=?",
    );
    for (const ordinal of [0, -1, 1.5, 9007199254740992])
      expect(() => ready.run(ordinal, root)).toThrow();
    expect(() => ready.run(1, root)).not.toThrow();
    expect(() => ready.run(null, root)).not.toThrow();
  });
  it("validates dormant lease intent and paired bindings before any admission consumer exists", () => {
    const t = schemaFixture();
    const decision = t.w.producer;
    const common = {
      decisionId: decision.id,
      queuedMessageId: t.w.review.input.queuedMessageId,
      payloadHash: decision.sourceHash,
      ownerSourceHash: decision.sourceHash,
      readyOrdinal: 1,
    };
    const binding = {
      inputId: null,
      queuedMessageId: null,
      executionId: t.w.review.input.executionId,
      readyOrdinal: 1,
    };
    const lease = {
      version: 1,
      intent: {
        ...common,
        kind: "review",
        branchRootDecisionId: t.first.reserved.decision.id,
        branchEpoch: 0,
        chiefEpoch: 0,
        tokenKey: null,
      },
      intentHash: decision.sourceHash,
      binding,
      admission: null,
      stop: null,
    };
    const write = t.f.db.$client.prepare(
      "UPDATE agent_team_graph_decisions SET admission_lease=? WHERE id=?",
    );
    expect(() => write.run(JSON.stringify(lease), decision.id)).not.toThrow();
    for (const invalid of [
      { ...lease, intent: { ...lease.intent, kind: null } },
      { ...lease, intent: { ...lease.intent, extra: true } },
      { ...lease, binding: { ...binding, inputId: t.w.review.input.id } },
      { ...lease, intentHash: null },
      { ...lease, admission: [] },
      { ...lease, stop: [] },
      { ...lease, extra: true },
    ])
      expect(() => write.run(JSON.stringify(invalid), decision.id)).toThrow();
    expect(() =>
      write.run(
        JSON.stringify({
          ...lease,
          binding: {
            ...binding,
            inputId: t.w.review.input.id,
            queuedMessageId: t.w.review.input.queuedMessageId,
          },
        }),
        decision.id,
      ),
    ).not.toThrow();
  });
});

function populated195Fixture() {
  const db = createMigratedConnection();
  open.push(db);
  const histories: Array<{
    t: ReturnType<typeof readyReview>;
    args: ReturnType<typeof verificationArgs> & {
      outcome?: "success" | "failure";
    };
    compiled: string;
  }> = [];
  const cases: Array<{
    compiler: "legacy" | "rework" | "cycles";
    rework?: number;
    maxTasks?: number;
    verdict: "accepted" | "rejected";
    outcome?: "success" | "failure";
  }> = [
    { compiler: "legacy", verdict: "accepted" },
    { compiler: "rework", rework: 1, verdict: "rejected" },
    { compiler: "rework", rework: 0, verdict: "rejected" },
    { compiler: "cycles", verdict: "accepted", outcome: "failure" },
    { compiler: "cycles", verdict: "accepted", outcome: "success" },
    {
      compiler: "cycles",
      maxTasks: 2,
      verdict: "accepted",
      outcome: "failure",
    },
  ];
  for (const [index, entry] of cases.entries()) {
    const t = readyReview(
      {
        db,
        key: "-upgrade-" + index,
        compiler: entry.compiler,
        ...(entry.rework === undefined ? {} : { rework: entry.rework }),
        ...(entry.maxTasks === undefined ? {} : { maxTasks: entry.maxTasks }),
      },
      42000 + index * 10,
    );
    const args = {
      ...verificationArgs(t.w),
      verdict: entry.verdict,
      ...(entry.outcome === undefined ? {} : { outcome: entry.outcome }),
    };
    db.transaction((tx) =>
      dbData.verifyAgentTeamControllerResultInTransaction(tx, args),
    );
    histories.push({
      t,
      args,
      compiled: JSON.stringify(
        dbData.requireAgentTeamControllerScopeContext(db, t.first.chief.scopeId)
          .compiled,
      ),
    });
  }
  fixture({ db, key: "-manual", manual: true });
  const tables = ordinaryTables(db);
  const rows = Object.fromEntries(
    tables.map((table) => [
      table,
      db.$client
        .prepare<[], RawRow>(`SELECT * FROM "${table}" ORDER BY rowid`)
        .all()
        .map((row) => oldColumns(table, row)),
    ]),
  );
  const indexes = db.$client
    .prepare(
      "SELECT name,sql FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const directory = mkdtempSync(join(tmpdir(), "m4-fanout-upgrade-"));
  directories.push(directory);
  const historical = join(directory, "historical");
  mkdirSync(join(historical, "meta"), { recursive: true });
  const current = fileURLToPath(new URL("../drizzle", import.meta.url));
  const journal = JSON.parse(
    readFileSync(join(current, "meta/_journal.json"), "utf8"),
  );
  journal.entries = journal.entries.filter(
    (entry: { idx: number }) => entry.idx <= 195,
  );
  expect(journal.entries.at(-1)?.idx).toBe(195);
  for (const entry of journal.entries)
    copyFileSync(
      join(current, entry.tag + ".sql"),
      join(historical, entry.tag + ".sql"),
    );
  writeFileSync(
    join(historical, "meta/_journal.json"),
    JSON.stringify(journal),
  );
  const path = join(directory, "database.sqlite");
  const old = createConnection(path);
  try {
    old.$client.exec(
      "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL)",
    );
    old.$client.pragma("foreign_keys = OFF");
    drizzleMigrate(old, { migrationsFolder: historical });
    for (const table of tables) old.$client.exec(`DELETE FROM "${table}"`);
    for (const table of tables)
      for (const row of rows[table]!) {
        const columns = Object.keys(row);
        old.$client
          .prepare(
            `INSERT INTO "${table}" (${columns.map((name) => '"' + name + '"').join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
          )
          .run(...Object.values(row));
      }
    old.$client.pragma("foreign_keys = ON");
    expect(old.$client.pragma("foreign_key_check")).toEqual([]);
    for (const [table, columns] of Object.entries(fanoutColumns))
      for (const column of columns)
        expect(columnNames(old, table)).not.toContain(column);
  } finally {
    old.$client.close();
  }
  return { path, tables, rows, indexes, histories };
}

it("M4 fanout migration upgrades populated 195 without changing old three compiler receipts, hashes, SQL values or replay effects", () => {
  const t = populated195Fixture();
  const upgraded = createConnection(t.path);
  try {
    dbData.migrate(upgraded);
  } finally {
    upgraded.$client.close();
  }
  const reopened = createConnection(t.path);
  open.push(reopened);
  dbData.migrate(reopened);
  for (const [table, columns] of Object.entries(fanoutColumns))
    for (const column of columns)
      expect(columnNames(reopened, table)).toContain(column);
  for (const table of t.tables) {
    const added =
      table === "agent_team_graph_scopes"
        ? fanoutColumns.agent_team_graph_scopes
        : table === "agent_team_graph_decisions"
          ? fanoutColumns.agent_team_graph_decisions
          : [];
    expect(
      reopened.$client.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all(),
    ).toEqual(
      t.rows[table]!.map((row) => ({
        ...row,
        ...Object.fromEntries(added.map((column) => [column, null])),
      })),
    );
  }
  expect(
    reopened.$client
      .prepare(
        "SELECT name,sql FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all(),
  ).toEqual(t.indexes);
  expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
  const before = Object.fromEntries(
    t.tables.map((table) => [
      table,
      reopened.$client.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all(),
    ]),
  );
  for (const history of t.histories) {
    expect(
      JSON.stringify(
        dbData.requireAgentTeamControllerScopeContext(
          reopened,
          history.t.first.chief.scopeId,
        ).compiled,
      ),
    ).toBe(history.compiled);
    reopened.transaction((tx) =>
      dbData.verifyAgentTeamControllerResultInTransaction(tx, history.args),
    );
  }
  for (const table of t.tables)
    expect(
      reopened.$client.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all(),
    ).toEqual(before[table]);
});
