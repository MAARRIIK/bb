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
  threadScope,
  promptInputSchema,
  turnRequestEventDataSchema,
  type PermissionMode,
} from "@bb/domain";
import {
  acceptAgentTeamRequestInTransaction,
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  agentTeamManagedInputs,
  agentTeamTasks,
  agentTeamTaskResults,
  assertAgentTeamDispatchInTransaction,
  bindAgentTeamGraphDecisionInTransaction,
  bindQueuedTaskRunsToTurnInTransaction,
  captureProviderAccountBindingInTransaction,
  createThread,
  createConnection,
  environments,
  events,
  getQueuedThreadMessage,
  hashAgentTeamGraphPayload,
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
    publishedFanout?: boolean;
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
    maxConcurrentStages?: 1 | 2;
    compiler?: "legacy" | "rework" | "cycles" | "fanout";
    reworkNodes?: string[];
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
  let definition = agentTeamDefinitionSchema.parse({
    id: "controller-team" + key,
    name: "Controller",
    projectId: PERSONAL_PROJECT_ID,
    revision: 1,
    entryRoleId: "chief",
    roles: [
      role("chief", "orchestrator", "accept-edits"),
      role("developer", "worker", "full"),
      ...(options.recovery ? [role("fixer", "worker", "full")] : []),
      ...(options.compiler === "fanout"
        ? [role("auditor", "worker", "full")]
        : []),
      ...(options.children
        ? [role("specialist", "worker", "accept-edits")]
        : []),
    ],
    instructions: { rules: "team rules", revision: 0 },
    limits: {
      maxConcurrentExecutions: options.maxConcurrentStages ?? 1,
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
          ...(options.compiler === "fanout"
            ? [{ id: "audit", roleId: "auditor", kind: "stage" }]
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
          ...(options.compiler === "fanout"
            ? [
                {
                  id: "fork-z",
                  producer: "stage-outcome",
                  trigger: "failure",
                  from: { kind: "stage", nodeId: "work" },
                  to: { kind: "stage", nodeId: "fix" },
                },
                {
                  id: "fork-a",
                  producer: "stage-outcome",
                  trigger: "failure",
                  from: { kind: "stage", nodeId: "work" },
                  to: { kind: "stage", nodeId: "audit" },
                },
              ]
            : [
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
              ]),
          ...(options.recovery
            ? [
                {
                  id: "fix-success",
                  producer: "stage-outcome",
                  trigger: "success",
                  from: { kind: "stage", nodeId: "fix" },
                  to:
                    options.compiler === "legacy" ||
                    options.compiler === "rework" ||
                    options.compiler === "fanout"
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
          ...(options.compiler === "fanout"
            ? ["success", "failure"].map((trigger) => ({
                id: "audit-" + trigger,
                producer: "stage-outcome",
                trigger,
                from: { kind: "stage", nodeId: "audit" },
                to: { kind: "controller", nodeId: "controller" },
              }))
            : []),
          ...(options.rework !== undefined && options.compiler !== "legacy"
            ? (options.compiler === "fanout"
                ? (options.reworkNodes ?? [])
                : ["work", ...(options.recovery ? ["fix"] : [])]
              ).map((nodeId) => ({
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
          maxConcurrentStages: options.maxConcurrentStages ?? 1,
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
  if (options.publishedFanout) {
    const publishedRole = (
      id: string,
      kind: "orchestrator" | "worker",
      children: string[] = [],
    ) => ({
      ...role(id, kind, "accept-edits"),
      model: "gpt-5",
      reasoningLevel: "medium",
      instructions: { systemPrompt: "PROMPT_" + id, rules: "RULE_" + id, revision: 0 },
      delegation: {
        enabled: children.length > 0, allowedRoleIds: children,
        maxChildren: children.length, maxConcurrentChildren: children.length,
      },
    });
    definition = agentTeamDefinitionSchema.parse({
      ...definition,
      limits: {
        maxConcurrentExecutions: Math.max(2, options.maxConcurrentStages ?? 1),
        maxTasks: 12,
        maxDepth: 3,
      },
      roles: [
        publishedRole("chief", "orchestrator"),
        publishedRole("developer", "worker", ["tester"]),
        publishedRole("tester", "worker"),
        publishedRole("auditor", "worker"),
        publishedRole("builder", "worker"),
      ],
      execution: {
        mode: "graph-v1",
        graph: {
          version: 2,
          entryNodeId: "C",
          nodes: [
            { id: "C", roleId: "chief", kind: "controller" },
            { id: "D", roleId: "developer", kind: "stage" },
            { id: "A", roleId: "auditor", kind: "stage" },
            { id: "B", roleId: "builder", kind: "stage" },
          ],
          edges: [
            { id: "dispatch-D", producer: "controller-dispatch",
              from: { kind: "controller", nodeId: "C" },
              to: { kind: "stage", nodeId: "D" } },
            ...["A", "B"].map((nodeId) => ({
              id: "fork-" + nodeId, producer: "stage-outcome", trigger: "success",
              from: { kind: "stage", nodeId: "D" },
              to: { kind: "stage", nodeId },
            })),
            { id: "D-failure", producer: "stage-outcome", trigger: "failure",
              from: { kind: "stage", nodeId: "D" },
              to: { kind: "controller", nodeId: "C" } },
            ...["A", "B"].flatMap((nodeId) =>
              ["success", "failure"].map((trigger) => ({
                id: nodeId + "-" + trigger, producer: "stage-outcome", trigger,
                from: { kind: "stage", nodeId },
                to: { kind: "controller", nodeId: "C" },
              })),
            ),
          ],
          fanout: "all-matching-edges", joins: [],
          limits: {
            maxConcurrentStages: options.maxConcurrentStages ?? 1,
            maxTransitions: 32, maxVisitsPerNode: 8, maxTraversalsPerEdge: 8,
            maxReworksPerBranch: 0, maxControlTurns: 16, deadlineMs: 60000,
          },
          controllerPolicy: {
            dispatch: "explicit-command", arrival: "reuse-current-review",
            delegationAuthority: "accepted-request-ceiling",
            finalization: "same-review-or-explicit-final-input",
          },
        },
      },
    });
  }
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
      options.compiler === "fanout"
        ? (dbData.registerAgentTeamControllerFanoutGraphScopeInTransaction ??
          dbData.registerAgentTeamControllerCyclesGraphScopeInTransaction)
        : options.compiler === "legacy"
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
      edgeId: "execution" in f.definition &&
        f.definition.execution?.mode === "graph-v1" &&
        f.definition.execution.graph.entryNodeId === "C" ? "dispatch-D" : "dispatch",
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

function prepareStageReview(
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
  return { stage, raw, producer, review };
}

function stageReview(
  f: ReturnType<typeof fixture>,
  scopeId: string,
  decisionId: string,
  sequence: number,
  terminalState: "succeeded" | "failed" = "succeeded",
  output = "Tests failed despite a completed native turn",
  beforeReviewAdmission?: (args: {
    db: DbConnection;
    inputId: string;
    scopeId: string;
  }) => void,
) {
  const prepared = prepareStageReview(
    f,
    scopeId,
    decisionId,
    sequence,
    terminalState,
    output,
  );
  beforeReviewAdmission?.({
    db: f.db,
    inputId: prepared.review.input.id,
    scopeId,
  });
  const reviewRun = admit(
    f.db,
    prepared.review.input.queuedMessageId,
    sequence + 1,
  );
  return { ...prepared, reviewRun };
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
  beforeReviewAdmission?: Parameters<typeof stageReview>[6],
) {
  const f = fixture(options);
  const first = dispatchReady(f, sequence);
  const w = stageReview(
    f,
    first.chief.scopeId,
    first.reserved.decision.id,
    sequence + 2,
    undefined,
    undefined,
    beforeReviewAdmission,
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

function fanoutReview(
  options: Parameters<typeof fixture>[0] = {},
  sequence = 51000,
) {
  return readyReview(
    {
      compiler: "fanout",
      rework: 1,
      maxTasks: 4,
      maxTransitions: 3,
      maxControlTurns: 5,
      ...options,
    },
    sequence,
  );
}
function allocationSnapshot(db: DbConnection) {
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
      db.$client
        .prepare<[], RawRow>(
          `SELECT * FROM ${table} ORDER BY ${table === "queued_task_runs" ? "queued_message_id" : "id"}`,
        )
        .all(),
    ]),
  );
}
function expectOnlyVerifiedSourceTaskChange(
  t: ReturnType<typeof fanoutReview>,
  before: ReturnType<typeof allocationSnapshot>,
  after: ReturnType<typeof allocationSnapshot>,
  status: "completed" | "failed",
) {
  expect(after.agent_team_tasks).toEqual(
    before.agent_team_tasks?.map((row) =>
      row.id === t.w.raw.taskId
        ? { ...row, status, updated_at: expect.any(Number) }
        : row,
    ),
  );
}
function committedFanout(t: ReturnType<typeof fanoutReview>) {
  const row = t.f.db.$client
    .prepare<[string], { review_fanout_disposition: string | null }>(
      "SELECT review_fanout_disposition FROM agent_team_graph_decisions WHERE id=?",
    )
    .get(t.w.producer.id);
  return row?.review_fanout_disposition === null || row === undefined
    ? null
    : JSON.parse(row.review_fanout_disposition);
}
function selectedSuccessors(t: ReturnType<typeof fanoutReview>) {
  return t.f.db
    .select()
    .from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.sourceResultId, t.w.raw.id))
    .all()
    .filter(
      (decision) =>
        decision.kind === "result-edge" && decision.targetKind === "stage",
    );
}
function verifyFanout(
  t: ReturnType<typeof fanoutReview>,
  outcome: "success" | "failure" = "failure",
) {
  return t.f.db.transaction((tx) =>
    dbData.verifyAgentTeamControllerResultInTransaction(tx, {
      ...verificationArgs(t.w),
      outcome,
    }),
  );
}
describe("G3 T1 atomic accepted fork", () => {
  it("native succeeded plus explicit business failure reserves the complete canonical two-member set before receipt assertions", () => {
    const t = fanoutReview();
    const beforeTasks = t.f.db.select().from(agentTeamTasks).all();
    const beforeInputs = t.f.db.$client
      .prepare("SELECT id FROM agent_team_managed_inputs ORDER BY id")
      .all();
    const beforeQueues = t.f.db.$client
      .prepare("SELECT id FROM queued_thread_messages ORDER BY id")
      .all();
    verifyFanout(t);
    const successors = selectedSuccessors(t).sort((a, b) => {
      if (a.edgeId === null || b.edgeId === null)
        throw new Error("Actual selected stage has no edge");
      return a.edgeId.localeCompare(b.edgeId);
    });
    expect(
      successors.map((decision) => [decision.edgeId, decision.targetNodeId]),
    ).toEqual([
      ["fork-a", "audit"],
      ["fork-z", "fix"],
    ]);
    expect(t.f.db.select().from(agentTeamTasks).all()).toHaveLength(
      beforeTasks.length + 2,
    );
    expect(
      t.f.db.$client
        .prepare("SELECT id FROM agent_team_managed_inputs ORDER BY id")
        .all(),
    ).toEqual(beforeInputs);
    expect(
      t.f.db.$client
        .prepare("SELECT id FROM queued_thread_messages ORDER BY id")
        .all(),
    ).toEqual(beforeQueues);
    for (const successor of successors)
      expect(successor).toMatchObject({
        state: "reserved",
        capacityState: "dormant",
        targetInputId: null,
        branchRootDecisionId: successor.id,
      });
    const receipt = committedFanout(t);
    expect(receipt).toMatchObject({
      kind: "fork-reserved",
      verdict: "accepted",
      trigger: "failure",
      sourceStageDecisionId: t.first.reserved.decision.id,
      sourceResultId: t.w.raw.id,
      verifierInputId: t.w.review.input.id,
      inheritedPrefixReworks: 0,
      charges: { transitions: 2, tasks: 2, controlHolds: 3 },
    });
    expect(
      receipt.members.map(
        (member: {
          edgeId: string;
          ordinal: number;
          targetDecisionId: string;
        }) => [member.edgeId, member.ordinal, member.targetDecisionId],
      ),
    ).toEqual(
      successors.map((decision, index) => [
        decision.edgeId,
        index,
        decision.id,
      ]),
    );
    const scope = t.f.db
      .select()
      .from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.id, t.first.chief.scopeId))
      .get()!;
    expect(scope).toMatchObject({ transitionCount: 3, controlTurnCount: 2 });
    expect(scope.fanoutState?.tokens.map((token) => token.state)).toEqual([
      "reserved",
      "reserved",
      "reserved",
    ]);
    expect(
      scope.fanoutState?.tokens.filter((token) => token.spec.kind === "review"),
    ).toHaveLength(2);
    expect(
      scope.fanoutState?.tokens.filter((token) => token.spec.kind === "final"),
    ).toHaveLength(1);
  });
  it("exact chosen outcome replays without new allocations and opposite outcome conflicts atomically", () => {
    const t = fanoutReview();
    verifyFanout(t);
    const before = allocationSnapshot(t.f.db);
    const receipt = committedFanout(t);
    verifyFanout(t);
    expect(allocationSnapshot(t.f.db)).toEqual(before);
    expect(committedFanout(t)).toEqual(receipt);
    expect(() => verifyFanout(t, "success")).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(before);
  });
  it("file-backed reopen preserves chosen fork receipt evidence member IDs and zero-spend replay", () => {
    const directory = mkdtempSync(join(tmpdir(), "g3-fork-reopen-"));
    directories.push(directory);
    const path = join(directory, "database.sqlite");
    const db = createConnection(path);
    dbData.migrate(db);
    open.push(db);
    const t = fanoutReview({ db });
    verifyFanout(t);
    const before = allocationSnapshot(db);
    const receipt = committedFanout(t);
    const args = { ...verificationArgs(t.w), outcome: "failure" as const };
    open.splice(open.indexOf(db), 1);
    db.$client.close();
    const reopened = createConnection(path);
    open.push(reopened);
    dbData.migrate(reopened);
    reopened.transaction((tx) =>
      dbData.verifyAgentTeamControllerResultInTransaction(tx, args),
    );
    expect(allocationSnapshot(reopened)).toEqual(before);
    const current = reopened.$client
      .prepare<[string], { review_fanout_disposition: string }>(
        "SELECT review_fanout_disposition FROM agent_team_graph_decisions WHERE id=?",
      )
      .get(t.w.producer.id)!;
    expect(JSON.parse(current.review_fanout_disposition)).toEqual(receipt);
    expect(() =>
      reopened.transaction((tx) =>
        dbData.verifyAgentTeamControllerResultInTransaction(tx, {
          ...args,
          outcome: "success",
        }),
      ),
    ).toThrow();
    expect(allocationSnapshot(reopened)).toEqual(before);
  });
  it("member B real SQLite insertion fault rolls back verdict evidence membership targetA and holds", () => {
    const t = fanoutReview();
    const before = allocationSnapshot(t.f.db);
    t.f.db.$client.exec(
      "CREATE TEMP TRIGGER abort_fanout_second_member BEFORE INSERT ON agent_team_tasks WHEN NEW.role_id='fixer' BEGIN SELECT RAISE(ABORT,'actual second selected member fault'); END",
    );
    expect(() => verifyFanout(t)).toThrow(
      "actual second selected member fault",
    );
    expect(allocationSnapshot(t.f.db)).toEqual(before);
  });
  it.each([
    { maxTasks: 3, reasons: ["tasks"] },
    { maxTransitions: 2, reasons: ["transitions"] },
    { maxControlTurns: 4, reasons: ["control-turns"] },
  ])(
    "whole-set headroom exhausted $reasons persists accepted evidence but creates no subset",
    (options) => {
      const { reasons, ...limits } = options;
      const t = fanoutReview(limits);
      const before = allocationSnapshot(t.f.db);
      verifyFanout(t);
      expect(selectedSuccessors(t)).toEqual([]);
      const receipt = committedFanout(t);
      expect(receipt).toMatchObject({
        kind: "exhausted",
        verdict: "accepted",
        trigger: "failure",
        exhaustion: { kind: "budgets", reasons },
        charges: {
          tasks: 0,
          transitions: 0,
          controlHolds: 0,
          edgeTraversals: [],
          nodeVisits: [],
        },
      });
      const after = allocationSnapshot(t.f.db);
      for (const table of [
        "agent_team_managed_inputs",
        "agent_team_task_executions",
        "queued_thread_messages",
        "queued_task_runs",
        "threads",
      ])
        expect(after[table]).toEqual(before[table]);
      expectOnlyVerifiedSourceTaskChange(t, before, after, "completed");
      expect(
        t.f.db
          .select()
          .from(agentTeamTasks)
          .where(eq(agentTeamTasks.id, t.w.raw.taskId))
          .get()?.status,
      ).toBe("completed");
      expect(
        t.f.db
          .select()
          .from(agentTeamTaskResults)
          .where(eq(agentTeamTaskResults.id, t.w.raw.id))
          .get(),
      ).toMatchObject({
        verdict: "accepted",
        evidence: {
          summary: "Checked actual business evidence",
          references: ["artifact:tests"],
        },
      });
      const scope = t.f.db
        .select()
        .from(agentTeamGraphScopes)
        .where(eq(agentTeamGraphScopes.id, t.first.chief.scopeId))
        .get()!;
      expect(scope).toMatchObject({ transitionCount: 1, controlTurnCount: 2 });
      expect(scope.fanoutState?.tokens).toEqual([]);
      const committed = allocationSnapshot(t.f.db);
      verifyFanout(t);
      expect(allocationSnapshot(t.f.db)).toEqual(committed);
    },
  );
  it("accepted nonfork return reserves only protected prefix final hold and waits producing chief native settlement", () => {
    const t = fanoutReview({
      maxTasks: 2,
      maxTransitions: 2,
      maxControlTurns: 3,
    });
    const before = allocationSnapshot(t.f.db);
    verifyFanout(t, "success");
    expect(selectedSuccessors(t)).toEqual([]);
    expect(committedFanout(t)).toMatchObject({
      kind: "controller-return",
      verdict: "accepted",
      trigger: "success",
      edgeId: "success",
      charges: { tasks: 0, transitions: 1, controlHolds: 1 },
    });
    const after = allocationSnapshot(t.f.db);
    for (const table of [
      "agent_team_managed_inputs",
      "agent_team_task_executions",
      "queued_thread_messages",
      "queued_task_runs",
      "threads",
    ])
      expect(after[table]).toEqual(before[table]);
    expectOnlyVerifiedSourceTaskChange(t, before, after, "completed");
    expect(
      t.f.db
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.scopeId, t.first.chief.scopeId))
        .all()
        .filter((decision) => decision.kind === "finalize"),
    ).toEqual([]);
    const scope = t.f.db
      .select()
      .from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.id, t.first.chief.scopeId))
      .get()!;
    expect(scope).toMatchObject({ transitionCount: 2, controlTurnCount: 2 });
    expect(
      scope.fanoutState?.tokens.map((token) => [token.spec.kind, token.state]),
    ).toEqual([["final", "reserved"]]);
  });
  it("missing optional self-rework emits signed rework_disabled with no implicit route despite unused global capacity", () => {
    const t = fanoutReview({ rework: 7 });
    const before = allocationSnapshot(t.f.db);
    t.f.db.transaction((tx) =>
      dbData.verifyAgentTeamControllerResultInTransaction(tx, {
        ...verificationArgs(t.w),
        verdict: "rejected",
      }),
    );
    expect(selectedSuccessors(t)).toEqual([]);
    expect(committedFanout(t)).toMatchObject({
      kind: "exhausted",
      verdict: "rejected",
      route: null,
      exhaustion: { kind: "rework_disabled" },
      charges: { tasks: 0, transitions: 0, controlHolds: 0 },
    });
    const after = allocationSnapshot(t.f.db);
    for (const table of [
      "agent_team_managed_inputs",
      "agent_team_task_executions",
      "queued_thread_messages",
      "queued_task_runs",
      "threads",
    ])
      expect(after[table]).toEqual(before[table]);
    expectOnlyVerifiedSourceTaskChange(t, before, after, "failed");
    const scope = t.f.db
      .select()
      .from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.id, t.first.chief.scopeId))
      .get()!;
    expect(scope).toMatchObject({ transitionCount: 1, controlTurnCount: 2 });
    expect(scope.fanoutState?.tokens).toEqual([]);
  });
});

function rewriteForkReceipt(
  t: ReturnType<typeof fanoutReview>,
  mutate: (receipt: ReturnType<typeof committedFanout>) => void,
) {
  const receipt = committedFanout(t);
  expect(receipt).toMatchObject({ kind: "fork-reserved" });
  mutate(receipt);
  t.f.db.$client
    .prepare(
      "UPDATE agent_team_graph_decisions SET review_fanout_disposition=? WHERE id=?",
    )
    .run(JSON.stringify(receipt), t.w.producer.id);
}
function forkAuthorityHash(receipt: ReturnType<typeof committedFanout>) {
  const tokenSpecs = receipt.tokenSpecs.map(
    (token: { sourceReceiptHash: string }) => {
      const { sourceReceiptHash, ...projection } = token;
      expect(sourceReceiptHash).toMatch(/^[a-f0-9]{64}$/);
      return projection;
    },
  );
  return hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-review-authority",
    version: 1,
    receipt: { ...receipt, tokenSpecs },
  });
}
describe("G3 T2 strict fork boundary and completed receipt hashes", () => {
  it("signs only exact token self-reference projections and independently binds full completed receipt in successor rows", () => {
    const t = fanoutReview();
    verifyFanout(t);
    const successors = selectedSuccessors(t);
    expect(successors).toHaveLength(2);
    const receipt = committedFanout(t);
    const authority = forkAuthorityHash(receipt);
    expect(
      receipt.tokenSpecs.map(
        (token: { sourceReceiptHash: string }) => token.sourceReceiptHash,
      ),
    ).toEqual([authority, authority, authority]);
    const complete = hashAgentTeamGraphPayload({
      domain: "agent-team-fanout-review-stored-payload",
      version: 1,
      receipt,
    });
    expect(successors.map((decision) => decision.sourceHash)).toEqual([
      complete,
      complete,
    ]);
    expect(complete).not.toBe(authority);
    expect(forkAuthorityHash(JSON.parse(JSON.stringify(receipt)))).toBe(
      authority,
    );
    const before = allocationSnapshot(t.f.db);
    verifyFanout(t);
    expect(allocationSnapshot(t.f.db)).toEqual(before);
  });
  it.each([
    "self-reference",
    "member-order",
    "token-owner",
    "token-kind-extra",
    "native-source",
    "missing-required-key",
  ])(
    "actual committed receipt %s corruption fails replay before new effects",
    (kind) => {
      const t = fanoutReview();
      verifyFanout(t);
      expect(selectedSuccessors(t)).toHaveLength(2);
      rewriteForkReceipt(t, (receipt) => {
        if (kind === "self-reference")
          receipt.tokenSpecs[0].sourceReceiptHash = "f".repeat(64);
        if (kind === "member-order") receipt.members.reverse();
        if (kind === "token-owner")
          receipt.tokenSpecs[0].owner = {
            kind: "fork",
            forkReviewDecisionId: t.first.reserved.decision.id,
          };
        if (kind === "token-kind-extra")
          receipt.tokenSpecs[0].ignoredSecretCapability = true;
        if (kind === "native-source")
          receipt.sourceInputId = t.w.review.input.id;
        if (kind === "missing-required-key")
          delete receipt.tokenSpecs[0].capacity;
      });
      const corrupted = allocationSnapshot(t.f.db);
      expect(() => verifyFanout(t)).toThrow();
      expect(allocationSnapshot(t.f.db)).toEqual(corrupted);
    },
  );
  it("malformed or cross-member ledger tokens never become free capacity on exact replay", () => {
    const t = fanoutReview();
    verifyFanout(t);
    const successors = selectedSuccessors(t);
    expect(successors).toHaveLength(2);
    const row = t.f.db.$client
      .prepare<[string], { fanout_state: string }>(
        "SELECT fanout_state FROM agent_team_graph_scopes WHERE id=?",
      )
      .get(t.first.chief.scopeId)!;
    const state = JSON.parse(row.fanout_state);
    const review = state.tokens.find(
      (token: { spec: { kind: string } }) => token.spec.kind === "review",
    );
    expect(review).toBeDefined();
    review.spec.branchRootDecisionId = successors.find(
      (decision) => decision.id !== review.spec.branchRootDecisionId,
    )!.id;
    t.f.db.$client
      .prepare("UPDATE agent_team_graph_scopes SET fanout_state=? WHERE id=?")
      .run(JSON.stringify(state), t.first.chief.scopeId);
    const corrupted = allocationSnapshot(t.f.db);
    expect(() => verifyFanout(t)).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(corrupted);
  });
  it("source decision completed-payload hash tampering conflicts despite unchanged projected receipt authority", () => {
    const t = fanoutReview();
    verifyFanout(t);
    const successors = selectedSuccessors(t);
    expect(successors).toHaveLength(2);
    const receipt = committedFanout(t);
    const authority = forkAuthorityHash(receipt);
    t.f.db.$client
      .prepare("UPDATE agent_team_graph_decisions SET source_hash=? WHERE id=?")
      .run(authority, successors[0]!.id);
    const corrupted = allocationSnapshot(t.f.db);
    expect(() => verifyFanout(t)).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(corrupted);
  });
});

function fanoutScope(db: DbConnection, scopeId: string) {
  return db
    .select()
    .from(agentTeamGraphScopes)
    .where(eq(agentTeamGraphScopes.id, scopeId))
    .get()!;
}
describe("G3 T3 initial request-issued control budget", () => {
  it("real bootstrap bind stays dormant and uncharged; actual queuedRun request-issued charges once", () => {
    const f = fixture({ compiler: "fanout", rework: 1 });
    const chief = f.bootstrap();
    expect(fanoutScope(f.db, chief.scopeId).controlTurnCount).toBe(0);
    expect(
      f.db
        .select()
        .from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, chief.bound.decision.id))
        .get()?.capacityState,
    ).toBe("dormant");
    const rebound = f.db.transaction((tx) =>
      bindAgentTeamGraphDecisionInTransaction(tx, {
        decisionId: chief.bound.decision.id,
        now: Date.now(),
      }),
    );
    expect(rebound.input.id).toBe(chief.bound.input.id);
    expect(fanoutScope(f.db, chief.scopeId).controlTurnCount).toBe(0);
    const run = admit(f.db, chief.bound.input.queuedMessageId, 54000);
    const scope = fanoutScope(f.db, chief.scopeId);
    expect(scope.controlTurnCount).toBe(1);
    expect(scope.fanoutState?.tokens).toEqual([]);
    const decision = f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, chief.bound.decision.id))
      .get()!;
    expect(decision.capacityState).toBe("held");
    expect(decision.admissionLease?.admission).toMatchObject({
      kind: "control",
      controlDecisionId: decision.id,
      inputId: chief.bound.input.id,
      queuedMessageId: chief.bound.input.queuedMessageId,
      executionId: chief.bound.input.executionId,
      originalRequestId: run.requestId,
      requestId: run.requestId,
      providerId: run.source.providerId,
      providerSessionId: run.source.providerSessionId,
    });
    const before = allocationSnapshot(f.db);
    expect(() =>
      f.db.transaction((tx) =>
        recordQueuedTaskRunsAdmittedInTransaction(tx, {
          threadId: run.queue.threadId,
          queuedMessages: [run.queue],
          requestId: run.requestId,
          source: run.source,
        }),
      ),
    ).toThrow();
    expect(allocationSnapshot(f.db)).toEqual(before);
  });
  it("initial D review bind preserves one bootstrap charge and exact native admission adds only one review charge", () => {
    let boundInputId = "";
    const t = readyReview(
      {
        compiler: "fanout",
        rework: 1,
        maxTasks: 4,
        maxTransitions: 3,
        maxControlTurns: 5,
      },
      54100,
      ({ db, inputId, scopeId }) => {
        boundInputId = inputId;
        expect(fanoutScope(db, scopeId).controlTurnCount).toBe(1);
        const decision = db
          .select()
          .from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.targetInputId, inputId))
          .get()!;
        expect(decision.capacityState).toBe("dormant");
        expect(decision.admissionLease?.admission).toBeNull();
      },
    );
    expect(boundInputId).toBe(t.w.review.input.id);
    expect(fanoutScope(t.f.db, t.first.chief.scopeId).controlTurnCount).toBe(2);
    verifyFanout(t);
    const receipt = committedFanout(t);
    expect(receipt).toMatchObject({ kind: "fork-reserved" });
    expect(fanoutScope(t.f.db, t.first.chief.scopeId).controlTurnCount).toBe(2);
    expect(
      fanoutScope(t.f.db, t.first.chief.scopeId).fanoutState?.tokens.map(
        (token) => token.state,
      ),
    ).toEqual(["reserved", "reserved", "reserved"]);
  });
  it("queuedRun changed-row cardinality failure rolls back before any control admission or lease consumption", () => {
    const f = fixture({ compiler: "fanout", rework: 1 });
    const chief = f.bootstrap();
    const queue = getQueuedThreadMessage(
      f.db,
      chief.bound.input.queuedMessageId,
    )!;
    const before = allocationSnapshot(f.db);
    const requestId = encodeClientTurnRequestIdNumber({ value: 54200 });
    if (queue.providerId === null)
      throw new Error("Actual bootstrap queue has no provider");
    const source = {
      providerId: queue.providerId,
      providerSessionId: queue.providerSessionId,
    };
    expect(() =>
      f.db.transaction((tx) =>
        recordQueuedTaskRunsAdmittedInTransaction(tx, {
          threadId: queue.threadId,
          queuedMessages: [queue, queue],
          requestId,
          source,
        }),
      ),
    ).toThrow("already admitted or cancelled");
    expect(allocationSnapshot(f.db)).toEqual(before);
    expect(fanoutScope(f.db, chief.scopeId).controlTurnCount).toBe(0);
  });
});

describe("G3 T2 exact stored target proof", () => {
  it("rejects actual target input-body mutation while cached payloadHash and real task prompt stay unchanged", () => {
    const t = fanoutReview();
    verifyFanout(t);
    const targets = selectedSuccessors(t);
    expect(targets).toHaveLength(2);
    const target = targets[0]!;
    const taskBefore = t.f.db
      .select()
      .from(agentTeamTasks)
      .where(eq(agentTeamTasks.id, target.targetTaskId))
      .get()!;
    const input = [
      {
        type: "text" as const,
        text: "Changed stored target body with original cached hash",
        mentions: [],
      },
    ];
    t.f.db
      .update(agentTeamGraphDecisions)
      .set({ input })
      .where(eq(agentTeamGraphDecisions.id, target.id))
      .run();
    const stored = t.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, target.id))
      .get()!;
    expect(stored.payloadHash).toBe(target.payloadHash);
    expect(stored.input).not.toEqual(target.input);
    expect(
      t.f.db
        .select()
        .from(agentTeamTasks)
        .where(eq(agentTeamTasks.id, target.targetTaskId))
        .get(),
    ).toEqual(taskBefore);
    const corrupted = allocationSnapshot(t.f.db);
    expect(() => verifyFanout(t)).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(corrupted);
  });
  it.each([
    "request_generation",
    "owner_generation",
    "cancel_epoch",
    "graph_hash",
    "kind",
  ])(
    "rejects target immutable %s corruption against exact scope/source tuple",
    (column) => {
      const t = fanoutReview();
      verifyFanout(t);
      const targets = selectedSuccessors(t);
      expect(targets).toHaveLength(2);
      const target = targets[0]!;
      const value =
        column === "graph_hash"
          ? "f".repeat(64)
          : column === "kind"
            ? "controller-dispatch"
            : 1;
      const mutation = () =>
        t.f.db.$client
          .prepare(
            `UPDATE agent_team_graph_decisions SET ${column}=? WHERE id=?`,
          )
          .run(value, target.id);
      if (column === "kind") {
        const before = allocationSnapshot(t.f.db);
        expect(mutation).toThrow("agent_team_graph_decisions_kind_check");
        expect(allocationSnapshot(t.f.db)).toEqual(before);
        return;
      }
      mutation();
      const corrupted = allocationSnapshot(t.f.db);
      expect(() => verifyFanout(t)).toThrow();
      expect(allocationSnapshot(t.f.db)).toEqual(corrupted);
    },
  );
  it("keeps the existing target task-generation mismatch guard as a passing control", () => {
    const t = fanoutReview();
    verifyFanout(t);
    const targets = selectedSuccessors(t);
    expect(targets).toHaveLength(2);
    t.f.db.$client
      .prepare(
        "UPDATE agent_team_graph_decisions SET target_task_generation=1 WHERE id=?",
      )
      .run(targets[0]!.id);
    const corrupted = allocationSnapshot(t.f.db);
    expect(() => verifyFanout(t)).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(corrupted);
  });
});

function actualPendingFanoutReview(sequence: number) {
  const f = fixture({
    compiler: "fanout",
    rework: 1,
    maxTasks: 4,
    maxTransitions: 3,
    maxControlTurns: 5,
  });
  const first = dispatchReady(f, sequence);
  const pending = prepareStageReview(
    f,
    first.chief.scopeId,
    first.reserved.decision.id,
    sequence + 2,
  );
  const queue = getQueuedThreadMessage(
    f.db,
    pending.review.input.queuedMessageId,
  );
  if (queue === null || queue.providerId === null)
    throw new Error("Actual queued chief review missing");
  const source = {
    providerId: queue.providerId,
    providerSessionId: queue.providerSessionId,
  };
  const requestId = encodeClientTurnRequestIdNumber({ value: sequence + 4 });
  return { f, first, pending, queue, source, requestId };
}
function issuePendingThroughCommonQueue(
  t: ReturnType<typeof actualPendingFanoutReview>,
) {
  return t.f.db.transaction((tx) => {
    tx.delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, t.queue.id))
      .run();
    return recordQueuedTaskRunsAdmittedInTransaction(tx, {
      threadId: t.queue.threadId,
      queuedMessages: [t.queue],
      requestId: t.requestId,
      source: t.source,
    });
  });
}
describe("G3 mandatory issued-hook association", () => {
  it("common queued-run API issues one exact valid review and counts one actual control without provider SDK proof", () => {
    const t = actualPendingFanoutReview(56000);
    expect(fanoutScope(t.f.db, t.first.chief.scopeId).controlTurnCount).toBe(1);
    expect(issuePendingThroughCommonQueue(t)).toEqual([t.queue.id]);
    expect(fanoutScope(t.f.db, t.first.chief.scopeId).controlTurnCount).toBe(2);
    expect(getQueuedThreadMessage(t.f.db, t.queue.id)).toBeNull();
    const row = t.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, t.pending.producer.id))
      .get()!;
    expect(row.admissionLease?.admission).toMatchObject({
      kind: "control",
      inputId: t.pending.review.input.id,
      originalRequestId: t.requestId,
      requestId: t.requestId,
    });
  });
  it.each(["mismatched-real-input", "missing-decision"])(
    "required newliteral managed input %s cannot silently skip accounting after common queue CAS",
    (mode) => {
      const t = actualPendingFanoutReview(56100);
      if (mode === "mismatched-real-input")
        t.f.db
          .update(agentTeamGraphDecisions)
          .set({ targetInputId: t.first.chief.bound.input.id })
          .where(eq(agentTeamGraphDecisions.id, t.pending.producer.id))
          .run();
      else
        t.f.db
          .delete(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, t.pending.producer.id))
          .run();
      const corrupted = allocationSnapshot(t.f.db);
      expect(() => issuePendingThroughCommonQueue(t)).toThrow();
      expect(allocationSnapshot(t.f.db)).toEqual(corrupted);
      expect(getQueuedThreadMessage(t.f.db, t.queue.id)).not.toBeNull();
    },
  );
  it("retains existing strict missing-lease rejection as a passing rollback control", () => {
    const t = actualPendingFanoutReview(56200);
    t.f.db
      .update(agentTeamGraphDecisions)
      .set({ admissionLease: null })
      .where(eq(agentTeamGraphDecisions.id, t.pending.producer.id))
      .run();
    const corrupted = allocationSnapshot(t.f.db);
    expect(() => issuePendingThroughCommonQueue(t)).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(corrupted);
    expect(getQueuedThreadMessage(t.f.db, t.queue.id)).not.toBeNull();
  });
});

describe("G3 mandatory issued-hook input tuple", () => {
  it.each(["request-generation", "execution-link"])(
    "required current input %s inconsistency must not erase accounting classification",
    (mode) => {
      const t = actualPendingFanoutReview(56400);
      const canonical = allocationSnapshot(t.f.db);
      if (mode === "request-generation")
        t.f.db
          .update(agentTeamManagedInputs)
          .set({ requestGeneration: 1 })
          .where(eq(agentTeamManagedInputs.id, t.pending.review.input.id))
          .run();
      else {
        const actualStageInput = dbData.getAgentTeamManagedInput(
          t.f.db,
          t.pending.stage.inputId,
        );
        if (actualStageInput === null)
          throw new Error("Actual admitted stage input missing");
        expect(actualStageInput.executionId).not.toBe(
          t.pending.review.input.executionId,
        );
        t.f.db
          .update(agentTeamManagedInputs)
          .set({ executionId: actualStageInput.executionId })
          .where(eq(agentTeamManagedInputs.id, t.pending.review.input.id))
          .run();
      }
      const corrupted = allocationSnapshot(t.f.db);
      for (const table of [
        "queued_thread_messages",
        "queued_task_runs",
        "threads",
      ])
        expect(corrupted[table]).toEqual(canonical[table]);
      expect(() => issuePendingThroughCommonQueue(t)).toThrow();
      expect(allocationSnapshot(t.f.db)).toEqual(corrupted);
      expect(getQueuedThreadMessage(t.f.db, t.queue.id)).not.toBeNull();
    },
  );
});

describe("G3 A0 stored compiler and manual descendant admission", () => {
  it("captures only the explicit fanout compiler pin and preserves the public graph fence", () => {
    const f = fixture({ compiler: "fanout", children: true, maxTasks: 5 });
    const args = {
      identity: { operation: "send", clientMutationId: "fanout-capture" },
      projectId: PERSONAL_PROJECT_ID,
      originThreadId: f.origin.id,
      clientMessageId: "fanout-capture-message",
      source: {
        input: f.original,
        deliveryMode: "queue",
        sendAt: null,
        dependsOnQueuedMessageIds: [],
        clientLanguage: "ru",
        permissionCeiling: "full",
        serviceTier: "default",
        requestedEnvironmentIntent: null,
      },
      route: {
        snapshot: f.definition,
        roleAccountBindings: dbData.resolveAgentTeamRoleAccountBindings(f.db, {
          definition: f.definition,
          hostId: "controller-host",
        }),
        originHostId: "controller-host",
        originEnvironmentIntent: {
          type: "reuse",
          environmentId: "controller-env",
        },
      },
      now: Date.now(),
    };
    const before = allocationSnapshot(f.db);
    expect(() =>
      f.db.transaction((tx) =>
        Reflect.apply(
          dbData.captureAgentTeamChatIntentInTransaction,
          undefined,
          [tx, args],
        ),
      ),
    ).toThrow();
    expect(allocationSnapshot(f.db)).toEqual(before);
    const captured = f.db.transaction((tx) =>
      Reflect.apply(
        dbData.captureAgentTeamControllerGraphChatIntentInTransaction,
        undefined,
        [tx, { ...args, compilerVersion: "controller-fanout-v1" }],
      ),
    );
    expect(captured.kind).toBe("created");
    expect(
      dbData.getAgentTeamControllerGraphChatRoutePin(
        captured.intent,
        captured.intent.routeHash,
      ),
    ).toMatchObject({ compilerVersion: "controller-fanout-v1" });
    expect(captured.intent.snapshot).toEqual(f.definition);
    const persisted = allocationSnapshot(f.db);
    expect(() =>
      f.db.transaction((tx) =>
        Reflect.apply(
          dbData.captureAgentTeamControllerGraphChatIntentInTransaction,
          undefined,
          [tx, { ...args, compilerVersion: "controller-sequential-cycles-v1" }],
        ),
      ),
    ).toThrow();
    expect(allocationSnapshot(f.db)).toEqual(persisted);
  });

  it("admits a real offgraph S after yielded D quiescence without graph token or control charges", () => {
    const f = fixture({ compiler: "fanout", children: true, maxTasks: 5 });
    const first = dispatchReady(f, 57000);
    const developer = bindDeveloper(f, first.reserved.decision.id);
    const run = admit(f.db, developer.queuedMessageId, 57001);
    const before = allocationSnapshot(f.db);
    const child = f.db.transaction((tx) =>
      dbData.reserveAgentTeamChildTaskInTransaction(tx, {
        parentTaskId: first.reserved.task.id,
        parentGeneration: 0,
        requestGeneration: 0,
        delegationKey: "fanout-real-S",
        roleId: "specialist",
        prompt: "Inspect the initial D implementation only",
      }),
    );
    expect(child).toMatchObject({
      parentTaskId: first.reserved.task.id,
      roleId: "specialist",
      depth: 2,
      permissionCeiling: "accept-edits",
    });
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(
      before.agent_team_tasks!.length + 1,
    );
    let bound:
      | ReturnType<typeof dbData.enqueueAgentTeamTaskInTransaction>
      | undefined;
    const specialist = createThread(f.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: f.accepted.request.originEnvironmentId,
      providerId: "codex",
      parentThreadId: developer.thread.id,
      status: "pending",
      beforeCommit: ({ tx, threadId }) => {
        bound = dbData.enqueueAgentTeamTaskInTransaction(tx, {
          taskId: child.id,
          taskGeneration: 0,
          requestGeneration: 0,
          threadId,
        });
      },
    });
    if (bound === undefined)
      throw new Error("Actual specialist binding missing");
    expect(
      dbData.getAgentTeamGraphRuntimeInstructions(f.db, {
        executionId: bound.id,
      }),
    ).toMatchObject({
      systemPrompt: "specialist prompt",
      rules: "team rules\n\nchief rules\n\ndeveloper rules\n\nspecialist rules",
    });
    f.db.transaction((tx) =>
      dbData.recordManagedYieldInTransaction(tx, {
        inputId: developer.inputId,
        requestId: run.requestId,
        turnId: run.turnId,
        source: run.source,
        awaitedTaskIds: [child.id],
      }),
    );
    finish(f.db, run);
    f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: developer.inputId,
        now: Date.now(),
      }),
    );
    const beforeAdmission = allocationSnapshot(f.db);
    const specialistRun = admit(f.db, bound.queuedMessageId, 57002);
    expect(specialistRun.queue.threadId).toBe(specialist.id);
    const admitted = allocationSnapshot(f.db);
    expect(admitted.agent_team_graph_scopes).toEqual(
      beforeAdmission.agent_team_graph_scopes,
    );
    expect(admitted.agent_team_graph_decisions).toEqual(
      beforeAdmission.agent_team_graph_decisions,
    );
    expect(f.db.select().from(agentTeamTasks).all()).toHaveLength(
      before.agent_team_tasks!.length + 1,
    );
    finalMessage(
      f.db,
      specialistRun,
      57002,
      "Full specialist source for its actual D parent",
    );
    finish(f.db, specialistRun);
    const raw = f.db.transaction((tx) =>
      dbData.recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: specialistRun.queue.id,
        requestId: specialistRun.requestId,
        turnId: specialistRun.turnId,
        source: specialistRun.source,
        terminalState: "succeeded",
        output: "Full specialist source for its actual D parent",
        outputEventSequence: 57002,
        outputTruncated: false,
      }),
    ).result;
    expect(raw).toMatchObject({
      taskId: child.id,
      output: "Full specialist source for its actual D parent",
      verdict: "unverified",
    });
  });
});

describe("G3 A1 exact producing chief dormant barrier", () => {
  it("keeps both members dormant while the producing chief runs then materializes both only after its successful quiescence", () => {
    const t = fanoutReview({}, 57100);
    verifyFanout(t);
    const members = selectedSuccessors(t).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    expect(members).toHaveLength(2);
    const before = allocationSnapshot(t.f.db);
    for (const member of members)
      expect(() => bindDeveloper(t.f, member.id)).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(before);
    finish(t.f.db, t.w.reviewRun);
    t.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: t.w.review.input.id,
        now: Date.now(),
      }),
    );
    const first = bindDeveloper(t.f, members[0]!.id);
    const second = bindDeveloper(t.f, members[1]!.id);
    expect(first.thread.id).not.toBe(second.thread.id);
    for (const stage of [first, second]) {
      expect(
        getQueuedThreadMessage(t.f.db, stage.queuedMessageId),
      ).not.toBeNull();
      expect(
        t.f.db
          .select()
          .from(agentTeamManagedInputs)
          .where(eq(agentTeamManagedInputs.id, stage.inputId))
          .get(),
      ).toMatchObject({ kind: "initial" });
    }
    expect(t.f.db.select().from(agentTeamTasks).all()).toHaveLength(
      before.agent_team_tasks!.length,
    );
    expect(committedFanout(t)).toMatchObject({ kind: "fork-reserved" });
  });
  it.each(["failed", "cancelled"] as const)(
    "never activates a member after producing chief %s",
    (state) => {
      const t = fanoutReview({}, 57200);
      verifyFanout(t);
      const members = selectedSuccessors(t);
      expect(members).toHaveLength(2);
      finish(t.f.db, t.w.reviewRun, state);
      t.f.db.transaction((tx) =>
        reconcileAgentTeamControllerInputInTransaction(tx, {
          inputId: t.w.review.input.id,
          now: Date.now(),
        }),
      );
      const before = allocationSnapshot(t.f.db);
      for (const member of members)
        expect(() => bindDeveloper(t.f, member.id)).toThrow();
      expect(allocationSnapshot(t.f.db)).toEqual(before);
      expect(
        t.f.db
          .select()
          .from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.scopeId, t.first.chief.scopeId))
          .all()
          .filter((d) => members.some((m) => m.id === d.id))
          .every((d) => d.targetInputId === null),
      ).toBe(true);
    },
  );
});

function settledFork(sequence: number, cap: 1 | 2 = 1) {
  const t = fanoutReview({ maxConcurrentStages: cap }, sequence);
  verifyFanout(t);
  finish(t.f.db, t.w.reviewRun);
  t.f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: t.w.review.input.id,
      now: Date.now(),
    }),
  );
  const members = selectedSuccessors(t).sort((a, b) => {
    if (a.edgeId === null || b.edgeId === null)
      throw new Error("Actual fork member edge missing");
    return a.edgeId.localeCompare(b.edgeId);
  });
  expect(members).toHaveLength(2);
  return { ...t, members };
}
function completedMemberRaw(
  t: ReturnType<typeof settledFork>,
  bound: ReturnType<typeof bindDeveloper>,
  sequence: number,
) {
  const run = admit(t.f.db, bound.queuedMessageId, sequence);
  const output = "Actual branch report " + sequence;
  finalMessage(t.f.db, run, sequence, output);
  finish(t.f.db, run);
  const raw = t.f.db.transaction((tx) =>
    dbData.recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: bound.queuedMessageId,
      requestId: run.requestId,
      turnId: run.turnId,
      source: run.source,
      terminalState: "succeeded",
      output,
      outputEventSequence: sequence,
      outputTruncated: false,
    }),
  ).result;
  if (raw === null) throw new Error("Actual member raw missing");
  return { raw, run, bound };
}
function reserveMemberPending(
  t: ReturnType<typeof settledFork>,
  completed: ReturnType<typeof completedMemberRaw>,
) {
  return t.f.db.transaction((tx) =>
    dbData.reserveAgentTeamControllerReviewInTransaction(tx, {
      resultId: completed.raw.id,
      now: Date.now(),
    }),
  );
}
function activateOnePending(t: ReturnType<typeof settledFork>) {
  return t.f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: t.w.review.input.id,
      now: Date.now(),
    }),
  );
}
describe("G3 A3 exact member token authority", () => {
  it("rejects an intact sibling token after swapping mutable input bindings and chief lease before common queue effects", () => {
    const t = settledFork(59700);
    const a = bindDeveloper(t.f, t.members[0]!.id);
    const completed = completedMemberRaw(t, a, 59710);
    const pending = reserveMemberPending(t, completed);
    expect(activateOnePending(t).decisionIds).toEqual([pending.decision.id]);
    const review = t.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: pending.decision.id,
        now: Date.now(),
      }),
    );
    const scope = fanoutScope(t.f.db, t.first.chief.scopeId);
    const state = scope.fanoutState;
    if (state === null) throw new Error("Actual fork ledger missing");
    const owned = state.tokens.find(
      (token) =>
        token.spec.kind === "review" &&
        token.spec.stageDecisionId === t.members[0]!.id,
    );
    const sibling = state.tokens.find(
      (token) =>
        token.spec.kind === "review" &&
        token.spec.stageDecisionId === t.members[1]!.id,
    );
    if (
      owned?.state !== "reserved" ||
      owned.spec.kind !== "review" ||
      owned.binding?.kind !== "input" ||
      sibling?.state !== "reserved" ||
      sibling.spec.kind !== "review" ||
      sibling.binding !== null
    )
      throw new Error("Actual member bindings missing");
    expect(owned.spec.owner).toEqual(sibling.spec.owner);
    expect(owned.spec.branchEpoch).toBe(sibling.spec.branchEpoch);
    expect(owned.spec.sourceReceiptHash).toBe(sibling.spec.sourceReceiptHash);
    expect(owned.spec.branchRootDecisionId).not.toBe(
      sibling.spec.branchRootDecisionId,
    );
    expect(owned.spec.stageDecisionId).not.toBe(sibling.spec.stageDecisionId);
    const decision = t.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, pending.decision.id))
      .get();
    const lease = decision?.admissionLease;
    if (lease?.intent.kind !== "review")
      throw new Error("Actual bound review lease missing");
    t.f.db
      .update(agentTeamGraphScopes)
      .set({
        fanoutState: {
          ...state,
          tokens: state.tokens.map((token) => {
            if (token.spec.tokenKey === owned.spec.tokenKey)
              return { ...owned, binding: null };
            if (token.spec.tokenKey === sibling.spec.tokenKey)
              return { ...sibling, binding: owned.binding };
            return token;
          }),
        },
      })
      .where(eq(agentTeamGraphScopes.id, scope.id))
      .run();
    const intent = { ...lease.intent, tokenKey: sibling.spec.tokenKey };
    t.f.db
      .update(agentTeamGraphDecisions)
      .set({
        admissionLease: {
          ...lease,
          intent,
          intentHash: hashAgentTeamGraphPayload({
            domain: "agent-team-fanout-activation-intent",
            version: 1,
            intent,
          }),
        },
      })
      .where(eq(agentTeamGraphDecisions.id, pending.decision.id))
      .run();
    const queue = getQueuedThreadMessage(t.f.db, review.input.queuedMessageId);
    if (queue === null) throw new Error("Actual review queue missing");
    const before = allocationSnapshot(t.f.db);
    expect(() =>
      t.f.db.transaction((tx) =>
        recordQueuedTaskRunsAdmittedInTransaction(tx, {
          threadId: queue.threadId,
          queuedMessages: [queue],
          requestId: encodeClientTurnRequestIdNumber({ value: 59711 }),
          source: {
            providerId: "codex",
            providerSessionId: queue.providerSessionId,
          },
        }),
      ),
    ).toThrow(
      "Fanout actual review cannot consume another member or final token",
    );
    expect(allocationSnapshot(t.f.db)).toEqual(before);
    expect(
      fanoutScope(t.f.db, scope.id).fanoutState?.tokens.map((token) => token.spec),
    ).toEqual(state.tokens.map((token) => token.spec));
  });
});

describe("G3 A2 independent pending member review", () => {
  it("selects a completed A through common reservation then admits one owned review while B uses its captured branch", () => {
    const t = settledFork(58100);
    const a = bindDeveloper(t.f, t.members[0]!.id);
    const completed = completedMemberRaw(t, a, 58110);
    const before = fanoutScope(t.f.db, t.first.chief.scopeId);
    const pending = reserveMemberPending(t, completed);
    const waiting = fanoutScope(t.f.db, before.id);
    expect(waiting.waitEpoch).toBe(before.waitEpoch + 1);
    expect(waiting).toMatchObject({
      currentControlInputId: before.currentControlInputId,
      waitEpoch: before.waitEpoch + 1,
      controlTurnCount: before.controlTurnCount,
      transitionCount: before.transitionCount,
    });
    expect(pending.decision).toMatchObject({
      sourceResultId: completed.raw.id,
      sourceInputId: completed.raw.inputId,
      branchRootDecisionId: t.members[0]!.branchRootDecisionId,
      targetInputId: null,
      capacityState: "dormant",
    });
    expect(pending.decision.readyOrdinal).toBeGreaterThan(0);
    const reservedSnapshot = allocationSnapshot(t.f.db);
    expect(reserveMemberPending(t, completed).decision.id).toBe(
      pending.decision.id,
    );
    expect(allocationSnapshot(t.f.db)).toEqual(reservedSnapshot);
    const activated = activateOnePending(t);
    expect(activated.decisionIds).toEqual([pending.decision.id]);
    expect(fanoutScope(t.f.db, before.id)).toMatchObject({
      waitEpoch: before.waitEpoch + 1,
      currentControlInputId: before.currentControlInputId,
      controlTurnCount: before.controlTurnCount,
    });
    const review = t.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: pending.decision.id,
        now: Date.now(),
      }),
    );
    expect(review.execution.id).toBe(t.w.review.execution.id);
    expect(fanoutScope(t.f.db, before.id).controlTurnCount).toBe(
      before.controlTurnCount,
    );
    const chiefRun = admit(t.f.db, review.input.queuedMessageId, 58111);
    const issued = fanoutScope(t.f.db, before.id);
    expect(issued.controlTurnCount).toBe(before.controlTurnCount + 1);
    const tokens = issued.fanoutState?.tokens;
    if (tokens === undefined)
      throw new Error("Actual issued token ledger missing");
    expect(tokens).toHaveLength(3);
    expect(
      tokens.find(
        (token) =>
          token.spec.kind === "review" &&
          token.spec.stageDecisionId === t.members[0]!.id,
      ),
    ).toMatchObject({
      state: "consumed",
      spec: {
        kind: "review",
        stageDecisionId: t.members[0]!.id,
        branchRootDecisionId: t.members[0]!.branchRootDecisionId,
      },
      admission: {
        kind: "control",
        controlDecisionId: pending.decision.id,
        inputId: review.input.id,
        queuedMessageId: review.input.queuedMessageId,
        originalRequestId: chiefRun.requestId,
      },
    });
    expect(
      tokens.find(
        (token) =>
          token.spec.kind === "review" &&
          token.spec.stageDecisionId === t.members[1]!.id,
      ),
    ).toMatchObject({
      state: "reserved",
      binding: null,
      spec: {
        kind: "review",
        stageDecisionId: t.members[1]!.id,
        branchRootDecisionId: t.members[1]!.branchRootDecisionId,
      },
    });
    expect(tokens.find((token) => token.spec.kind === "final")).toMatchObject({
      state: "reserved",
      binding: null,
    });
    const beforeSpecs = before.fanoutState?.tokens
      .map((token) => token.spec)
      .sort((a, b) => a.tokenKey.localeCompare(b.tokenKey));
    expect(
      tokens
        .map((token) => token.spec)
        .sort((a, b) => a.tokenKey.localeCompare(b.tokenKey)),
    ).toEqual(beforeSpecs);
    const afterIssued = allocationSnapshot(t.f.db);
    expect(() =>
      t.f.db.transaction((tx) =>
        recordQueuedTaskRunsAdmittedInTransaction(tx, {
          threadId: chiefRun.queue.threadId,
          queuedMessages: [chiefRun.queue],
          requestId: chiefRun.requestId,
          source: chiefRun.source,
        }),
      ),
    ).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(afterIssued);
    const b = bindDeveloper(t.f, t.members[1]!.id);
    const bCompleted = completedMemberRaw(t, b, 58112);
    const bPending = reserveMemberPending(t, bCompleted);
    expect(bPending.decision.branchRootDecisionId).toBe(
      t.members[1]!.branchRootDecisionId,
    );
    expect(bPending.decision.targetInputId).toBeNull();
    expect(fanoutScope(t.f.db, before.id)).toMatchObject({
      currentControlInputId: review.input.id,
      waitEpoch: before.waitEpoch + 1,
      controlTurnCount: before.controlTurnCount + 1,
      transitionCount: before.transitionCount,
    });
    expect(activateOnePending(t).decisionIds).not.toContain(
      bPending.decision.id,
    );
    expect(t.f.db.select().from(agentTeamTasks).all()).toHaveLength(
      afterIssued.agent_team_tasks!.length,
    );
  });
  it("preserves both reverse-order cap2 raw facts and deterministically activates only the first ready member", () => {
    const t = settledFork(58200, 2);
    const a = bindDeveloper(t.f, t.members[0]!.id);
    const b = bindDeveloper(t.f, t.members[1]!.id);
    const before = fanoutScope(t.f.db, t.first.chief.scopeId);
    const bDone = completedMemberRaw(t, b, 58210);
    const bPending = reserveMemberPending(t, bDone);
    const aDone = completedMemberRaw(t, a, 58211);
    const aPending = reserveMemberPending(t, aDone);
    expect(bPending.decision.readyOrdinal).toBeLessThan(
      aPending.decision.readyOrdinal!,
    );
    expect(fanoutScope(t.f.db, before.id)).toMatchObject({
      waitEpoch: before.waitEpoch + 1,
      currentControlInputId: before.currentControlInputId,
      controlTurnCount: before.controlTurnCount,
    });
    const snapshot = allocationSnapshot(t.f.db);
    expect(reserveMemberPending(t, aDone).decision.id).toBe(
      aPending.decision.id,
    );
    expect(reserveMemberPending(t, bDone).decision.id).toBe(
      bPending.decision.id,
    );
    expect(allocationSnapshot(t.f.db)).toEqual(snapshot);
    expect(activateOnePending(t).decisionIds).toEqual([bPending.decision.id]);
    const review = t.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: bPending.decision.id,
        now: Date.now(),
      }),
    );
    admit(t.f.db, review.input.queuedMessageId, 58212);
    const current = allocationSnapshot(t.f.db);
    expect(() =>
      t.f.db.transaction((tx) =>
        dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
          decisionId: aPending.decision.id,
          now: Date.now(),
        }),
      ),
    ).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(current);
    expect(fanoutScope(t.f.db, before.id).currentControlInputId).toBe(
      review.input.id,
    );
    expect(fanoutScope(t.f.db, before.id).controlTurnCount).toBe(
      before.controlTurnCount + 1,
    );
  });
  it.each(["source-input", "request-generation", "current-visit"] as const)(
    "rejects exact member %s corruption before pending or chief effects",
    (mutation) => {
      const t = settledFork(58300);
      const a = bindDeveloper(t.f, t.members[0]!.id);
      const completed = completedMemberRaw(t, a, 58310);
      if (mutation === "source-input") {
        const b = bindDeveloper(t.f, t.members[1]!.id);
        t.f.db.$client
          .prepare("UPDATE agent_team_task_results SET input_id=? WHERE id=?")
          .run(b.inputId, completed.raw.id);
      } else if (mutation === "request-generation")
        t.f.db.$client
          .prepare(
            "UPDATE agent_team_task_results SET request_generation=request_generation+1 WHERE id=?",
          )
          .run(completed.raw.id);
      else {
        const root = t.f.db
          .select()
          .from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, t.members[0]!.id))
          .get();
        if (root?.branchState === null || root?.branchState === undefined)
          throw new Error("Actual branch state missing");
        t.f.db
          .update(agentTeamGraphDecisions)
          .set({
            branchState: {
              ...root.branchState,
              currentVisitDecisionId: t.members[1]!.id,
            },
          })
          .where(eq(agentTeamGraphDecisions.id, root.id))
          .run();
      }
      const corrupted = allocationSnapshot(t.f.db);
      expect(() => reserveMemberPending(t, completed)).toThrow();
      expect(allocationSnapshot(t.f.db)).toEqual(corrupted);
    },
  );
});

function sourceFork(sequence: number) {
  const specification =
    "Full canonical specification\n" +
    "Спецификация🙂\n".repeat(900) +
    "CANONICAL_END";
  const output =
    "Stored prefix evidence\n" + "Полный отчёт🙂\n".repeat(1500) + "OUTPUT_END";
  const f = fixture({
    compiler: "fanout",
    rework: 1,
    maxTasks: 4,
    maxTransitions: 3,
    maxControlTurns: 5,
    maxConcurrentStages: 2,
  });
  const first = dispatchReady(f, sequence, specification);
  const w = stageReview(
    f,
    first.chief.scopeId,
    first.reserved.decision.id,
    sequence + 2,
    "succeeded",
    output,
  );
  const t = { f, first, w };
  verifyFanout(t);
  finish(f.db, w.reviewRun);
  f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: w.review.input.id,
      now: Date.now(),
    }),
  );
  const members = selectedSuccessors(t).sort((a, b) =>
    a.edgeId!.localeCompare(b.edgeId!),
  );
  expect(members).toHaveLength(2);
  return { ...t, members, specification, output };
}

describe("G3 A5 full scoped stage source", () => {
  it("returns the entire canonical prefix only for its actual admitted leaf", () => {
    const f = fixture({ compiler: "fanout" });
    const specification =
      "Exact root\n" + "Business context🙂\n".repeat(700) + "ROOT_END";
    const first = dispatchReady(f, 59000, specification);
    const stage = bindDeveloper(f, first.reserved.decision.id);
    expect(() =>
      dbData.getAgentTeamControllerStageSourceContext(f.db, stage.inputId),
    ).toThrow();
    const run = admit(f.db, stage.queuedMessageId, 59001);
    const before = allocationSnapshot(f.db);
    expect(
      dbData.getAgentTeamControllerStageSourceContext(f.db, stage.inputId),
    ).toMatchObject({
      canonicalSpecification: {
        stageDecisionId: first.reserved.decision.id,
        taskId: first.reserved.task.id,
        prompt: specification,
      },
      ordinaryActivation: {
        kind: "canonical",
        stageDecisionId: first.reserved.decision.id,
        taskId: first.reserved.task.id,
      },
      currentStage: {
        stageDecisionId: first.reserved.decision.id,
        nodeId: "work",
        roleId: "developer",
        instructionsRevision: 0,
      },
      incoming: null,
      ancestry: [],
    });
    expect(
      dbData.listAgentTeamControllerStageSourceResults(f.db, {
        inputId: stage.inputId,
        limit: 1,
      }),
    ).toEqual([]);
    expect(allocationSnapshot(f.db)).toEqual(before);
    finish(f.db, run);
    expect(() =>
      dbData.getAgentTeamControllerStageSourceContext(f.db, stage.inputId),
    ).toThrow();
    expect(() =>
      dbData.listAgentTeamControllerStageSourceResults(f.db, {
        inputId: stage.inputId,
        limit: 1,
      }),
    ).toThrow();
  });

  it("returns full original specification, full own activation and exact stored incoming evidence for each member", () => {
    const t = sourceFork(59100);
    for (const [ordinal, member] of t.members.entries()) {
      const stage = bindDeveloper(t.f, member.id);
      admit(t.f.db, stage.queuedMessageId, 59110 + ordinal);
      const before = allocationSnapshot(t.f.db);
      const context = dbData.getAgentTeamControllerStageSourceContext(
        t.f.db,
        stage.inputId,
      );
      const task = t.f.db
        .select()
        .from(agentTeamTasks)
        .where(eq(agentTeamTasks.id, member.targetTaskId))
        .get();
      expect(context).toMatchObject({
        canonicalSpecification: {
          stageDecisionId: t.first.reserved.decision.id,
          taskId: t.first.reserved.task.id,
          prompt: t.specification,
        },
        ordinaryActivation: {
          kind: "activation",
          stageDecisionId: member.id,
          taskId: member.targetTaskId,
          prompt: task?.prompt,
        },
        currentStage: {
          stageDecisionId: member.id,
          nodeId: member.targetNodeId,
          roleId: member.targetRoleId,
          roleHash: member.targetRoleHash,
        },
        incoming: {
          reviewDecisionId: t.w.producer.id,
          sourceStageDecisionId: t.first.reserved.decision.id,
          sourceResultId: t.w.raw.id,
          sourceInputId: t.w.raw.inputId,
          verifierInputId: t.w.review.input.id,
          edgeId: member.edgeId,
          verdict: "accepted",
          businessOutcome: "failure",
          verificationSourceHash: committedFanout(t).verificationSourceHash,
        },
        ancestry: [
          {
            stageDecisionId: t.first.reserved.decision.id,
            reviewDecisionId: t.w.producer.id,
            resultId: t.w.raw.id,
            verificationSourceHash: committedFanout(t).verificationSourceHash,
          },
        ],
      });
      expect(context?.canonicalSpecification.prompt).toContain("CANONICAL_END");
      const page = dbData.listAgentTeamControllerStageSourceResults(t.f.db, {
        inputId: stage.inputId,
        limit: 1,
      });
      expect(page).toHaveLength(1);
      expect(page[0]).toMatchObject({
        id: t.w.raw.id,
        output: t.output,
        outputTruncated: false,
        evidence: verificationArgs(t.w).evidence,
      });
      expect(page[0]?.output).toContain("OUTPUT_END");
      expect(
        dbData.listAgentTeamControllerStageSourceResults(t.f.db, {
          inputId: stage.inputId,
          afterResultId: t.w.raw.id,
          limit: 1,
        }),
      ).toEqual([]);
      expect(allocationSnapshot(t.f.db)).toEqual(before);
    }
  });

  it("keeps B source exact after A raw advanced the chief and rejects sibling or foreign cursors", () => {
    const t = settledFork(59200, 2);
    const a = bindDeveloper(t.f, t.members[0]!.id);
    const completed = completedMemberRaw(t, a, 59210);
    const beforeChief = fanoutScope(t.f.db, t.first.chief.scopeId);
    const pending = reserveMemberPending(t, completed);
    expect(activateOnePending(t).decisionIds).toEqual([pending.decision.id]);
    const review = t.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: pending.decision.id,
        now: Date.now(),
      }),
    );
    admit(t.f.db, review.input.queuedMessageId, 59211);
    expect(fanoutScope(t.f.db, beforeChief.id).waitEpoch).toBe(
      beforeChief.waitEpoch + 1,
    );
    const b = bindDeveloper(t.f, t.members[1]!.id);
    admit(t.f.db, b.queuedMessageId, 59212);
    const before = allocationSnapshot(t.f.db);
    expect(
      dbData.getAgentTeamControllerStageSourceContext(t.f.db, b.inputId)
        ?.incoming?.sourceResultId,
    ).toBe(t.w.raw.id);
    expect(
      dbData
        .listAgentTeamControllerStageSourceResults(t.f.db, {
          inputId: b.inputId,
          limit: 100,
        })
        .map((row) => row.id),
    ).toEqual([t.w.raw.id]);
    for (const afterResultId of [completed.raw.id, "foreign-result", ""]) {
      expect(() =>
        dbData.listAgentTeamControllerStageSourceResults(t.f.db, {
          inputId: b.inputId,
          afterResultId,
          limit: 1,
        }),
      ).toThrow();
    }
    for (const limit of [0, 101, 1.5, NaN]) {
      expect(() =>
        dbData.listAgentTeamControllerStageSourceResults(t.f.db, {
          inputId: b.inputId,
          limit,
        }),
      ).toThrow();
    }
    expect(
      dbData.getAgentTeamControllerStageSourceContext(t.f.db, review.input.id),
    ).toBeNull();
    expect(
      dbData.listAgentTeamControllerStageSourceResults(t.f.db, {
        inputId: review.input.id,
        limit: 100,
      }),
    ).toEqual([]);
    expect(() =>
      dbData.getAgentTeamControllerStageSourceContext(t.f.db, a.inputId),
    ).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(before);
  });

  it.each([
    "canonical-body",
    "canonical-task",
    "fork-receipt",
    "branch-visit",
    "branch-epoch",
    "scope-cancel",
    "owner-generation",
    "request-generation",
    "input-generation",
    "native-session",
    "execution-stop",
    "scope-stop",
    "environment-retired",
  ])("fails closed without effects after %s mutation", (mutation) => {
    const t = settledFork(59300, 2);
    const member = t.members[0]!;
    const stage = bindDeveloper(t.f, member.id);
    admit(t.f.db, stage.queuedMessageId, 59310);
    expect(
      dbData.getAgentTeamControllerStageSourceContext(t.f.db, stage.inputId)
        ?.canonicalSpecification.taskId,
    ).toBe(t.first.reserved.task.id);
    const sql = t.f.db.$client;
    if (mutation === "canonical-body")
      sql
        .prepare("UPDATE agent_team_graph_decisions SET input=? WHERE id=?")
        .run(
          JSON.stringify([
            { type: "text", text: "changed canonical", mentions: [] },
          ]),
          t.first.reserved.decision.id,
        );
    if (mutation === "canonical-task")
      sql
        .prepare(
          "UPDATE agent_team_tasks SET prompt='changed canonical' WHERE id=?",
        )
        .run(t.first.reserved.task.id);
    if (mutation === "fork-receipt")
      sql
        .prepare(
          "UPDATE agent_team_task_results SET output='changed verified output' WHERE id=?",
        )
        .run(t.w.raw.id);
    if (mutation === "branch-visit")
      sql
        .prepare(
          "UPDATE agent_team_graph_decisions SET branch_state=json_set(branch_state,'$.currentVisitDecisionId',?) WHERE id=?",
        )
        .run(t.members[1]!.id, member.id);
    if (mutation === "branch-epoch")
      sql
        .prepare(
          "UPDATE agent_team_graph_decisions SET branch_state=json_set(branch_state,'$.branchCancelEpoch',1) WHERE id=?",
        )
        .run(member.id);
    if (mutation === "scope-cancel")
      sql
        .prepare(
          "UPDATE agent_team_graph_scopes SET cancel_epoch=cancel_epoch+1 WHERE id=?",
        )
        .run(t.first.chief.scopeId);
    if (mutation === "owner-generation")
      sql
        .prepare(
          "UPDATE agent_team_tasks SET generation=generation+1 WHERE id=?",
        )
        .run(t.f.accepted.task.id);
    if (mutation === "request-generation")
      sql
        .prepare(
          "UPDATE agent_team_requests SET generation=generation+1 WHERE id=?",
        )
        .run(t.f.accepted.request.id);
    if (mutation === "input-generation")
      sql
        .prepare(
          "UPDATE agent_team_managed_inputs SET request_generation=request_generation+1 WHERE id=?",
        )
        .run(stage.inputId);
    if (mutation === "native-session")
      sql
        .prepare(
          "UPDATE queued_task_runs SET provider_session_id='foreign-session' WHERE queued_message_id=?",
        )
        .run(stage.queuedMessageId);
    if (mutation === "execution-stop")
      sql
        .prepare(
          "UPDATE agent_team_task_executions SET stop_requested_at=1,stop_provider_id='codex' WHERE thread_id=?",
        )
        .run(stage.thread.id);
    if (mutation === "scope-stop")
      sql
        .prepare(
          "UPDATE agent_team_graph_scopes SET phase='cancel_pending' WHERE id=?",
        )
        .run(t.first.chief.scopeId);
    if (mutation === "environment-retired")
      sql
        .prepare("UPDATE environments SET retire_at=1 WHERE id=?")
        .run(t.f.accepted.request.originEnvironmentId);
    const before = allocationSnapshot(t.f.db);
    expect(() =>
      dbData.getAgentTeamControllerStageSourceContext(t.f.db, stage.inputId),
    ).toThrow();
    expect(() =>
      dbData.listAgentTeamControllerStageSourceResults(t.f.db, {
        inputId: stage.inputId,
        limit: 100,
      }),
    ).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(before);
  });
});

function prefixChildReport(sequence: number) {
  const f = fixture({ compiler: "fanout", children: true, maxTasks: 5 });
  const specification =
    "Actual same-D specification\n" +
    "Full context🙂\n".repeat(900) +
    "D_SPEC_END";
  const first = dispatchReady(f, sequence, specification);
  const developer = bindDeveloper(f, first.reserved.decision.id);
  const run = admit(f.db, developer.queuedMessageId, sequence + 1);
  const child = f.db.transaction((tx) =>
    dbData.reserveAgentTeamChildTaskInTransaction(tx, {
      parentTaskId: first.reserved.task.id,
      parentGeneration: 0,
      requestGeneration: 0,
      delegationKey: "actual-A3-S",
      roleId: "specialist",
      prompt: "Check the canonical D input",
    }),
  );
  let execution:
    | ReturnType<typeof dbData.enqueueAgentTeamTaskInTransaction>
    | undefined;
  createThread(f.db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: f.accepted.request.originEnvironmentId,
    providerId: "codex",
    parentThreadId: developer.thread.id,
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
    throw new Error("Actual A3 child execution missing");
  f.db.transaction((tx) =>
    dbData.recordManagedYieldInTransaction(tx, {
      inputId: developer.inputId,
      requestId: run.requestId,
      turnId: run.turnId,
      source: run.source,
      awaitedTaskIds: [child.id],
    }),
  );
  finish(f.db, run);
  f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: developer.inputId,
      now: Date.now(),
    }),
  );
  const childRun = admit(f.db, execution.queuedMessageId, sequence + 2);
  const output =
    "Complete actual specialist report\n" +
    "Source🙂\n".repeat(3000) +
    "S_REPORT_END";
  finalMessage(f.db, childRun, sequence + 2, output);
  finish(f.db, childRun);
  const raw = f.db.transaction((tx) =>
    dbData.recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: childRun.queue.id,
      requestId: childRun.requestId,
      turnId: childRun.turnId,
      source: childRun.source,
      terminalState: "succeeded",
      output,
      outputEventSequence: sequence + 2,
      outputTruncated: false,
    }),
  ).result;
  if (raw === null) throw new Error("Actual A3 child raw missing");
  return {
    f,
    first,
    developer,
    run,
    child,
    childRun,
    raw,
    output,
    specification,
  };
}
function enqueuePrefixContinuation(t: ReturnType<typeof prefixChildReport>) {
  const continuation = t.f.db.transaction((tx) =>
    dbData.enqueueAgentTeamContinuationInTransaction(tx, {
      yieldInputId: t.developer.inputId,
    }),
  );
  if (continuation === null)
    throw new Error("Actual same-D continuation missing");
  return continuation;
}
describe("G3 A3 A5 actual managed continuation", () => {
  it("rearms once and admits real D after S without changing control counts or immutable stage anchors", () => {
    const t = prefixChildReport(59400);
    const before = fanoutScope(t.f.db, t.first.chief.scopeId);
    const continuation = enqueuePrefixContinuation(t);
    const rearmed = t.f.db
      .select()
      .from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, t.first.reserved.decision.id))
      .get();
    expect(rearmed).toMatchObject({
      targetInputId: t.developer.inputId,
      targetQueuedMessageId: t.developer.queuedMessageId,
      capacityState: "dormant",
      admissionLease: {
        binding: {
          inputId: continuation.input.id,
          queuedMessageId: continuation.input.queuedMessageId,
          executionId: continuation.execution.id,
        },
        admission: null,
      },
    });
    expect(continuation.execution.threadId).toBe(t.developer.thread.id);
    expect(continuation.input.resultIds).toEqual([t.raw.id]);
    const snapshot = allocationSnapshot(t.f.db);
    expect(enqueuePrefixContinuation(t)).toMatchObject({
      input: { id: continuation.input.id },
      created: false,
    });
    expect(allocationSnapshot(t.f.db)).toEqual(snapshot);
    expect(() =>
      dbData.getAgentTeamControllerStageSourceContext(
        t.f.db,
        continuation.input.id,
      ),
    ).toThrow();
    const currentRun = admit(t.f.db, continuation.input.queuedMessageId, 59403);
    const current = fanoutScope(t.f.db, before.id);
    expect(current).toMatchObject({
      controlTurnCount: before.controlTurnCount,
      transitionCount: before.transitionCount,
      waitEpoch: before.waitEpoch,
      currentControlInputId: before.currentControlInputId,
    });
    expect(current.fanoutState?.tokens).toEqual(before.fanoutState?.tokens);
    const afterIssued = allocationSnapshot(t.f.db);
    expect(enqueuePrefixContinuation(t)).toMatchObject({
      input: { id: continuation.input.id },
      created: false,
    });
    expect(allocationSnapshot(t.f.db)).toEqual(afterIssued);
    expect(
      dbData.getAgentTeamControllerStageSourceContext(
        t.f.db,
        continuation.input.id,
      ),
    ).toMatchObject({
      canonicalSpecification: {
        prompt: t.specification,
        taskId: t.first.reserved.task.id,
      },
      currentStage: { stageDecisionId: t.first.reserved.decision.id },
      incoming: null,
      ancestry: [],
    });
    expect(
      dbData.listAgentTeamResultsForInput(t.f.db, {
        inputId: continuation.input.id,
        limit: 1,
      }),
    ).toMatchObject([{ id: t.raw.id, output: t.output }]);
    expect(
      dbData.listAgentTeamControllerStageSourceResults(t.f.db, {
        inputId: continuation.input.id,
        afterResultId: t.raw.id,
        limit: 1,
      }),
    ).toEqual([]);
    expect(() =>
      dbData.getAgentTeamControllerStageSourceContext(
        t.f.db,
        t.developer.inputId,
      ),
    ).toThrow();
    expect(() =>
      dbData.listAgentTeamControllerStageSourceResults(t.f.db, {
        inputId: continuation.input.id,
        afterResultId: "foreign-result",
        limit: 1,
      }),
    ).toThrow();
    expect(() =>
      t.f.db.transaction((tx) =>
        recordQueuedTaskRunsAdmittedInTransaction(tx, {
          threadId: currentRun.queue.threadId,
          queuedMessages: [currentRun.queue],
          requestId: currentRun.requestId,
          source: currentRun.source,
        }),
      ),
    ).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(afterIssued);
    finalMessage(
      t.f.db,
      currentRun,
      59403,
      "Actual current D continuation completed",
    );
    finish(t.f.db, currentRun);
    const completed = t.f.db.transaction((tx) =>
      dbData.recordAgentTeamResultInTransaction(tx, {
        queuedMessageId: currentRun.queue.id,
        requestId: currentRun.requestId,
        turnId: currentRun.turnId,
        source: currentRun.source,
        terminalState: "succeeded",
        output: "Actual current D continuation completed",
        outputEventSequence: 59403,
        outputTruncated: false,
      }),
    ).result;
    expect(completed).toMatchObject({
      inputId: continuation.input.id,
      taskId: t.first.reserved.task.id,
    });
    if (completed === null) throw new Error("Actual current D raw missing");
    const reconciled = t.f.db.transaction((tx) =>
      reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: continuation.input.id,
        now: Date.now(),
      }),
    );
    const pending = t.f.db.transaction((tx) =>
      dbData.reserveAgentTeamControllerReviewInTransaction(tx, {
        resultId: completed.id,
        now: Date.now(),
      }),
    );
    expect(reconciled.decisionIds).toContain(pending.decision.id);
    expect(pending.decision).toMatchObject({
      sourceResultId: completed.id,
      sourceInputId: continuation.input.id,
      targetThreadId: t.first.chief.control.id,
    });
    const reservedSnapshot = allocationSnapshot(t.f.db);
    expect(
      t.f.db.transaction((tx) =>
        dbData.reserveAgentTeamControllerReviewInTransaction(tx, {
          resultId: completed.id,
          now: Date.now(),
        }),
      ).decision.id,
    ).toBe(pending.decision.id);
    expect(allocationSnapshot(t.f.db)).toEqual(reservedSnapshot);
    const review = t.f.db.transaction((tx) =>
      dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: pending.decision.id,
        now: Date.now(),
      }),
    );
    expect(review.execution.id).toBe(t.first.chief.bound.execution.id);
    expect(review.input.resultIds).toEqual([completed.id]);
    admit(t.f.db, review.input.queuedMessageId, 59404);
    expect(
      dbData.listAgentTeamResultsForInput(t.f.db, {
        inputId: review.input.id,
        limit: 10,
      }),
    ).toMatchObject([
      {
        id: completed.id,
        inputId: continuation.input.id,
        output: "Actual current D continuation completed",
      },
    ]);
    expect(fanoutScope(t.f.db, before.id)).toMatchObject({
      currentControlInputId: review.input.id,
      waitEpoch: before.waitEpoch + 1,
      controlTurnCount: before.controlTurnCount + 1,
    });
    expect(
      t.f.db
        .select()
        .from(agentTeamTaskResults)
        .all()
        .filter((row) => row.inputId === t.developer.inputId),
    ).toEqual([]);
  });

  it.each([
    "stale-native",
    "scope-stop",
    "execution-stop",
    "request-generation",
    "foreign-yield-membership",
  ])("does not rearm on %s", (mutation) => {
    const t = prefixChildReport(59500);
    const sql = t.f.db.$client;
    if (mutation === "stale-native")
      sql
        .prepare(
          "UPDATE queued_task_runs SET request_id=? WHERE queued_message_id=?",
        )
        .run(
          encodeClientTurnRequestIdNumber({ value: 59999 }),
          t.developer.queuedMessageId,
        );
    if (mutation === "scope-stop")
      sql
        .prepare(
          "UPDATE agent_team_graph_scopes SET phase='cancel_pending' WHERE id=?",
        )
        .run(t.first.chief.scopeId);
    if (mutation === "execution-stop")
      sql
        .prepare(
          "UPDATE agent_team_task_executions SET stop_requested_at=1,stop_provider_id='codex' WHERE thread_id=?",
        )
        .run(t.developer.thread.id);
    if (mutation === "request-generation")
      sql
        .prepare(
          "UPDATE agent_team_requests SET generation=generation+1 WHERE id=?",
        )
        .run(t.f.accepted.request.id);
    if (mutation === "foreign-yield-membership")
      sql
        .prepare(
          "UPDATE agent_team_managed_inputs SET awaited_task_ids=? WHERE id=?",
        )
        .run(JSON.stringify([t.f.accepted.task.id]), t.developer.inputId);
    const before = allocationSnapshot(t.f.db);
    let continuation: ReturnType<
      typeof dbData.enqueueAgentTeamContinuationInTransaction
    > = null;
    try {
      continuation = t.f.db.transaction((tx) =>
        dbData.enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: t.developer.inputId,
        }),
      );
    } catch {}
    expect(continuation).toBeNull();
    expect(allocationSnapshot(t.f.db)).toEqual(before);
  });

  it.each([
    "foreign-result-membership",
    "stale-branch",
    "scope-stop",
    "native-source",
  ])("rolls actual queued admission back on %s", (mutation) => {
    const t = prefixChildReport(59600);
    const continuation = enqueuePrefixContinuation(t);
    const sql = t.f.db.$client;
    if (mutation === "foreign-result-membership")
      sql
        .prepare("UPDATE agent_team_managed_inputs SET result_ids=? WHERE id=?")
        .run(JSON.stringify(["foreign-result"]), continuation.input.id);
    if (mutation === "stale-branch")
      sql
        .prepare(
          "UPDATE agent_team_graph_decisions SET branch_state=json_set(branch_state,'$.currentVisitDecisionId',?) WHERE id=?",
        )
        .run(t.first.chief.bound.decision.id, t.first.reserved.decision.id);
    if (mutation === "scope-stop")
      sql
        .prepare(
          "UPDATE agent_team_graph_scopes SET phase='cancel_pending' WHERE id=?",
        )
        .run(t.first.chief.scopeId);
    if (mutation === "native-source")
      sql
        .prepare(
          "UPDATE queued_task_runs SET provider_session_id='stale-source' WHERE queued_message_id=?",
        )
        .run(t.developer.queuedMessageId);
    const before = allocationSnapshot(t.f.db);
    expect(() =>
      admit(t.f.db, continuation.input.queuedMessageId, 59603),
    ).toThrow();
    expect(allocationSnapshot(t.f.db)).toEqual(before);
  });
});


type ColdMemberMutation = "none" | "missing-request" | "foreign-request" | "foreign-startup" |
  "receipt-input" | "receipt-model" | "source" | "model" | "effort" | "account" | "role" | "branch" | "generation" | "stale-event" | "unconsumed" | "startup-groups" | "startup-initiator" | "startup-language";

function coreColdMemberAttempt(
  t: Pick<ReturnType<typeof settledFork>, "f">,
  bound: ReturnType<typeof bindDeveloper>,
  value: number,
  mutation: ColdMemberMutation = "none",
  onCommonAdmission: () => void = () => {},
) {
  const db = t.f.db;
  const queue = getQueuedThreadMessage(db, bound.queuedMessageId);
  if (!queue || queue.providerId === null) throw new Error("Expected exact cold member queue");
  const requestId = encodeClientTurnRequestIdNumber({ value });
  const foreignRequestId = encodeClientTurnRequestIdNumber({ value: value + 1 });
  const source = { providerId: queue.providerId, providerSessionId: queue.providerSessionId };
  const execution = {
    model: queue.model, reasoningLevel: queue.reasoningLevel, serviceTier: queue.serviceTier,
    permissionMode: queue.permissionMode, source: "client/turn/requested" as const,
  };
  const input = promptInputSchema.array().parse(JSON.parse(queue.content));
  return db.transaction((tx) => {
    const claimed = dbData.claimQueuedThreadMessageGroup(db, noopNotifier, queue.id, {
      kind: "automatic", isGroupEligible: () => true, retryingFailure: false,
    });
    if (!claimed) throw new Error("Expected canonical cold member claim");
    assertAgentTeamDispatchInTransaction(tx, { threadId: queue.threadId, queuedMessageIds: [queue.id] });
    const previous = dbData.readThreadRunState(tx, queue.threadId);
    expect(dbData.writeThreadLifecycleStateInTransaction(tx, {
      threadId: queue.threadId, expectedStatus: "pending", previous,
      next: { ...previous, status: "starting" },
    }).kind).toBe("written");
    if (mutation !== "missing-request") {
      dbData.appendStoredThreadEventInTransaction(tx, {
        threadId: queue.threadId, environmentId: bound.thread.environmentId,
        type: "client/turn/requested", scope: threadScope(),
        data: turnRequestEventDataSchema.parse({
          direction: "outbound", requestId: mutation === "foreign-request" ? foreignRequestId : requestId,
          source: "spawn", initiator: "system", senderThreadId: null,
          input: mutation === "receipt-input" ? [{ type: "text", text: "Foreign cold input", mentions: [] }] : input,
          target: { kind: "thread-start" }, request: { method: "thread/start", params: {} },
          execution: mutation === "receipt-model" ? { ...execution, model: "foreign-model" } : execution,
        }),
      });
      const startup = {
        kind: "provisioning",
        request: { clientRequestId: mutation === "foreign-startup" ? foreignRequestId : requestId,
          environmentIntent: { type: "reuse", environmentId: bound.thread.environmentId },
          execution, fork: null, input, titleProvided: false, seedWithoutRun: false, initiator: mutation === "startup-initiator" ? "user" : "system",
          ...(mutation === "startup-groups" ? { inputGroups: [[{ type: "text", text: "Foreign grouped input", mentions: [] }]] } : {}),
          ...(mutation === "startup-language" ? { clientLanguage: "ru" } : {}),
        },
        state: { environmentId: null, provisioningId: "core-cold-member-" + value,
          provisionEventSequence: null, workspaceReadyEventSequence: null },
      };
      expect(dbData.setStartingThreadProvisioningStartupContext(tx, {
        threadId: queue.threadId, replace: true, provisioningId: startup.state.provisioningId,
        startupContext: JSON.stringify(startup),
      })).toBe(true);
    }
    if (mutation === "model") tx.update(threads).set({ modelOverride: "foreign-model" })
      .where(eq(threads.id, queue.threadId)).run();
    if (mutation === "effort") tx.update(threads).set({ reasoningLevelOverride: "low" })
      .where(eq(threads.id, queue.threadId)).run();
    if (mutation === "account") tx.update(dbData.providerAccountBindings).set({ revokedAt: Date.now() })
      .where(eq(dbData.providerAccountBindings.id, t.f.binding.id)).run();
    if (mutation === "role") tx.update(agentTeamTasks).set({ roleId: "chief" })
      .where(eq(agentTeamTasks.id, tx.select().from(dbData.agentTeamTaskExecutions)
        .where(eq(dbData.agentTeamTaskExecutions.threadId, queue.threadId)).get()!.taskId)).run();
    if (mutation === "stale-event") dbData.appendStoredThreadEventInTransaction(tx, {
      threadId: queue.threadId, environmentId: bound.thread.environmentId,
      type: "client/turn/requested", scope: threadScope(),
      data: turnRequestEventDataSchema.parse({ direction: "outbound", requestId: foreignRequestId,
        source: "spawn", initiator: "system", senderThreadId: null, input,
        target: { kind: "thread-start" }, request: { method: "thread/start", params: {} }, execution }),
    });
    if (mutation === "generation") tx.update(agentTeamTasks).set({ generation: 1 })
      .where(eq(agentTeamTasks.id, tx.select().from(dbData.agentTeamTaskExecutions)
        .where(eq(dbData.agentTeamTaskExecutions.threadId, queue.threadId)).get()!.taskId)).run();
    if (mutation === "branch") {
      const member = tx.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.targetInputId, bound.inputId)).get();
      if (!member?.branchState) throw new Error("Expected member branch authority");
      tx.update(agentTeamGraphDecisions).set({ branchState: {
        ...member.branchState, branchCancelEpoch: member.branchState.branchCancelEpoch + 1,
      } }).where(eq(agentTeamGraphDecisions.id, member.id)).run();
    }
    const stageContext = () => dbData.requireAgentTeamControllerStageTaskContext(tx,
      tx.select().from(dbData.agentTeamTaskExecutions).where(eq(dbData.agentTeamTaskExecutions.threadId, queue.threadId)).get()!.taskId,
      Date.now());
    const decision = tx.select().from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.targetInputId, bound.inputId)).get();
    if (decision?.kind === "controller-dispatch") expect(stageContext).not.toThrow();
    else expect(stageContext).toThrow();
    if (mutation !== "unconsumed") {
      const consumed = dbData.deleteClaimedQueuedThreadMessageBatchInTransaction(tx, { queuedMessages: claimed });
      expect(consumed).toBe(true);
    }
    onCommonAdmission();
    recordQueuedTaskRunsAdmittedInTransaction(tx, {
      queuedMessages: claimed, requestId, threadId: queue.threadId,
      source: mutation === "source" ? { ...source, providerSessionId: "foreign-session" } : source,
    });
    return { requestId, source };
  });
}

function coldAdmissionSnapshot(db: DbConnection) {
  return { ...allocationSnapshot(db), nativeEvents: db.select().from(events).all(),
    nativeRunStates: db.select().from(dbData.threadRunStates).all(),
    nativeRequests: db.select().from(dbData.threadTurnRequests).all(),
    accountBindings: db.select().from(dbData.providerAccountBindings).all() };
}

describe("G3 cold member request-issued CORE transaction", () => {
  it("preserves initial chief-to-stage cold dispatch through common CORE admission", () => {
    const f = fixture({ compiler: "fanout", maxConcurrentStages: 2 });
    const first = dispatchReady(f, 59500);
    const bound = bindDeveloper(f, first.reserved.decision.id);
    const controls = fanoutScope(f.db, first.chief.scopeId).controlTurnCount;
    const issued = coreColdMemberAttempt({ f }, bound, 59600);
    const decision = f.db.select().from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, first.reserved.decision.id)).get();
    expect(dbData.getThread(f.db, bound.thread.id)?.status).toBe("starting");
    expect(getQueuedThreadMessage(f.db, bound.queuedMessageId)).toBeNull();
    expect(decision?.capacityState).toBe("held");
    expect(decision?.admissionLease?.admission).toMatchObject({
      inputId: bound.inputId, requestId: issued.requestId,
    });
    expect(fanoutScope(f.db, first.chief.scopeId).controlTurnCount).toBe(controls);
  });
  it("admits exact pending-to-starting member only through common issued-request boundary", () => {
    const t = settledFork(59100, 2);
    const bound = bindDeveloper(t.f, t.members[0]!.id);
    const controls = fanoutScope(t.f.db, t.first.chief.scopeId).controlTurnCount;
    const issued = coreColdMemberAttempt(t, bound, 59200);
    const decision = t.f.db.select().from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, t.members[0]!.id)).get();
    expect(dbData.getThread(t.f.db, bound.thread.id)?.status).toBe("starting");
    expect(getQueuedThreadMessage(t.f.db, bound.queuedMessageId)).toBeNull();
    expect(decision?.capacityState).toBe("held");
    expect(decision?.admissionLease?.admission).toMatchObject({
      inputId: bound.inputId, queuedMessageId: bound.queuedMessageId,
      requestId: issued.requestId, originalRequestId: issued.requestId,
      providerId: issued.source.providerId, providerSessionId: issued.source.providerSessionId,
    });
    expect(fanoutScope(t.f.db, t.first.chief.scopeId).controlTurnCount).toBe(controls);
    const execution = t.f.db.select().from(dbData.agentTeamTaskExecutions)
      .where(eq(dbData.agentTeamTaskExecutions.threadId, bound.thread.id)).get();
    if (!execution) throw new Error("Expected exact admitted cold execution");
    expect(dbData.getAgentTeamGraphRuntimeInstructions(t.f.db, { executionId: execution.id }))
      .toMatchObject({ systemPrompt: expect.any(String), rules: expect.any(String) });
    expect(() => dbData.requireAgentTeamControllerStageTaskContext(t.f.db, execution.taskId, Date.now()))
      .toThrow("frozen thread lineage");
    expect(() => dbData.requireAgentTeamControllerDecisionForMaterialization(t.f.db, {
      decisionId: t.members[0]!.id, now: Date.now(),
    })).toThrow("frozen thread lineage");
  });
  it.each(["missing-request", "foreign-request", "foreign-startup", "receipt-input", "receipt-model",
    "source", "model", "effort", "account", "role", "branch", "generation", "stale-event", "unconsumed", "startup-groups", "startup-initiator", "startup-language"] as const)(
    "rolls back cold flip, receipt, consumption and admission for %s", (mutation) => {
      const t = settledFork(59300, 2);
      const bound = bindDeveloper(t.f, t.members[0]!.id);
      const before = coldAdmissionSnapshot(t.f.db);
      let reachedCommonAdmission = false;
      expect(() => coreColdMemberAttempt(t, bound, 59400, mutation, () => { reachedCommonAdmission = true; }))
        .toThrow(dbData.AgentTeamStateError);
      expect(reachedCommonAdmission).toBe(true);
      expect(coldAdmissionSnapshot(t.f.db)).toEqual(before);
      expect(dbData.getThread(t.f.db, bound.thread.id)?.status).toBe("pending");
      expect(getQueuedThreadMessage(t.f.db, bound.queuedMessageId)).not.toBeNull();
    },
  );
});

function publishedSettledFork(sequence: number, cap: 1 | 2 = 1) {
  const t = fanoutReview({ publishedFanout: true, maxConcurrentStages: cap }, sequence);
  expect(t.f.definition.limits.maxTasks).toBe(12);
  expect("execution" in t.f.definition ? t.f.definition.execution?.mode : undefined).toBe("graph-v1");
  verifyFanout(t, "success");
  finish(t.f.db, t.w.reviewRun);
  t.f.db.transaction((tx) =>
    reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: t.w.review.input.id,
      now: Date.now(),
    }),
  );
  const members = selectedSuccessors(t).sort((a, b) =>
    (a.targetNodeId ?? "").localeCompare(b.targetNodeId ?? ""),
  );
  expect(members.map((member) => [member.edgeId, member.targetNodeId])).toEqual([
    ["fork-A", "A"], ["fork-B", "B"],
  ]);
  expect(t.f.db.select().from(agentTeamGraphDecisions)
    .where(eq(agentTeamGraphDecisions.id, t.w.producer.id)).get()).toMatchObject({
    state: "bound", capacityState: "released", targetInputId: t.w.review.input.id,
  });
  expect(t.f.db.select().from(dbData.queuedTaskRuns)
    .where(eq(dbData.queuedTaskRuns.queuedMessageId, t.w.review.input.queuedMessageId)).get())
    .toMatchObject({ state: "succeeded", requestId: t.w.reviewRun.requestId });
  return { ...t, members };
}
function publishedReviewToken(t: ReturnType<typeof publishedSettledFork>, memberId: string) {
  const scope = fanoutScope(t.f.db, t.first.chief.scopeId);
  const token = scope.fanoutState?.tokens.find((item) =>
    item.spec.kind === "review" && item.spec.stageDecisionId === memberId,
  );
  if (token === undefined) throw new Error("Actual published member review token missing");
  return token;
}

describe("M4 late review activation through common DB flow", () => {
  it.each(["recovery-reserve", "member-reconcile"] as const)(
    "selects the exact existing token after C settled through %s and issues it once",
    (path) => {
      const t = publishedSettledFork(61000);
      const scopeId = t.first.chief.scopeId;
      const settled = fanoutScope(t.f.db, scopeId);
      const receipt = committedFanout(t);
      expect(receipt).toMatchObject({ kind: "fork-reserved", trigger: "success" });
      const receiptHash = forkAuthorityHash(receipt);
      const beforeTokens = settled.fanoutState?.tokens;
      const a = bindDeveloper(t.f, t.members[0]!.id);
      const completed = completedMemberRaw(t, a, 61010);
      const tasksBefore = t.f.db.select().from(agentTeamTasks).all();
      expect(completed.raw.verdict).toBe("unverified");
      expect(fanoutScope(t.f.db, scopeId).currentControlInputId).toBe(t.w.review.input.id);
      const terminal = t.f.db.transaction((tx) =>
        path === "member-reconcile"
          ? reconcileAgentTeamControllerInputInTransaction(tx, { inputId: a.inputId, now: Date.now() })
          : dbData.reserveAgentTeamControllerReviewInTransaction(tx, { resultId: completed.raw.id, now: Date.now() }),
      );
      const pending = reserveMemberPending(t, completed);
      if ("decisionIds" in terminal) expect(terminal.decisionIds).toEqual([pending.decision.id]);
      else expect(terminal.decision.id).toBe(pending.decision.id);
      const selected = fanoutScope(t.f.db, scopeId);
      expect(selected).toMatchObject({
        waitEpoch: settled.waitEpoch + 1,
        currentControlInputId: t.w.review.input.id,
        controlTurnCount: settled.controlTurnCount,
        transitionCount: settled.transitionCount,
      });
      expect(pending.scope.waitEpoch).toBe(selected.waitEpoch);
      expect(pending.decision).toMatchObject({
        state: "reserved", capacityState: "dormant", sourceResultId: completed.raw.id,
        sourceInputId: a.inputId, targetInputId: null, waitEpoch: selected.waitEpoch,
        branchRootDecisionId: t.members[0]!.id,
      });
      expect(publishedReviewToken(t, t.members[0]!.id)).toMatchObject({
        state: "reserved", binding: { kind: "decision", controlDecisionId: pending.decision.id },
      });
      const protectedTokens = beforeTokens?.filter((item) =>
        item.spec.kind !== "review" || item.spec.stageDecisionId !== t.members[0]!.id,
      );
      expect(selected.fanoutState?.tokens.filter((item) =>
        item.spec.kind !== "review" || item.spec.stageDecisionId !== t.members[0]!.id,
      )).toEqual(protectedTokens);
      expect(selected.fanoutState?.tokens.map((item) => item.spec)).toEqual(beforeTokens?.map((item) => item.spec));
      expect(t.f.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, t.members[1]!.id)).get()).toMatchObject({
        state: "reserved", capacityState: "dormant", targetInputId: null,
      });
      expect(t.f.db.select().from(agentTeamTasks).all()).toEqual(tasksBefore);
      const selectedSnapshot = allocationSnapshot(t.f.db);
      expect(reserveMemberPending(t, completed).decision.id).toBe(pending.decision.id);
      expect(allocationSnapshot(t.f.db)).toEqual(selectedSnapshot);
      t.f.db.transaction((tx) => dbData.requireAgentTeamControllerDecisionForMaterialization(tx, {
        decisionId: pending.decision.id, now: Date.now(),
      }));
      const review = t.f.db.transaction((tx) => dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: pending.decision.id, now: Date.now(),
      }));
      expect(review.input.resultIds).toEqual([completed.raw.id]);
      expect(review.execution.id).toBe(t.w.review.execution.id);
      expect(fanoutScope(t.f.db, scopeId).controlTurnCount).toBe(settled.controlTurnCount);
      const issued = admit(t.f.db, review.input.queuedMessageId, 61011);
      expect(publishedReviewToken(t, t.members[0]!.id)).toMatchObject({
        state: "consumed", admission: {
          kind: "control", controlDecisionId: pending.decision.id,
          inputId: review.input.id, queuedMessageId: review.input.queuedMessageId,
          originalRequestId: issued.requestId,
        },
      });
      expect(fanoutScope(t.f.db, scopeId).controlTurnCount).toBe(settled.controlTurnCount + 1);
      expect(fanoutScope(t.f.db, scopeId).fanoutState?.tokens.filter((item) =>
        item.spec.kind !== "review" || item.spec.stageDecisionId !== t.members[0]!.id,
      )).toEqual(protectedTokens);
      const issuedSnapshot = allocationSnapshot(t.f.db);
      expect(() => t.f.db.transaction((tx) => recordQueuedTaskRunsAdmittedInTransaction(tx, {
        threadId: issued.queue.threadId, queuedMessages: [issued.queue],
        requestId: issued.requestId, source: issued.source,
      }))).toThrow();
      expect(allocationSnapshot(t.f.db)).toEqual(issuedSnapshot);
      expect(forkAuthorityHash(committedFanout(t))).toBe(receiptHash);
    },
  );

  it("keeps reverse-order cap2 arrivals serial and the second raw dormant while the selected chief is active", () => {
    const t = publishedSettledFork(61100, 2);
    const before = fanoutScope(t.f.db, t.first.chief.scopeId);
    const a = bindDeveloper(t.f, t.members[0]!.id);
    const b = bindDeveloper(t.f, t.members[1]!.id);
    const bDone = completedMemberRaw(t, b, 61110);
    const first = reserveMemberPending(t, bDone);
    const aDone = completedMemberRaw(t, a, 61111);
    const second = reserveMemberPending(t, aDone);
    expect(first.decision.readyOrdinal).toBeLessThan(second.decision.readyOrdinal!);
    expect(publishedReviewToken(t, t.members[1]!.id)).toMatchObject({
      state: "reserved", binding: { kind: "decision", controlDecisionId: first.decision.id },
    });
    expect(publishedReviewToken(t, t.members[0]!.id)).toMatchObject({ state: "reserved", binding: null });
    const snapshot = allocationSnapshot(t.f.db);
    expect(reserveMemberPending(t, aDone).decision.id).toBe(second.decision.id);
    expect(reserveMemberPending(t, bDone).decision.id).toBe(first.decision.id);
    expect(allocationSnapshot(t.f.db)).toEqual(snapshot);
    expect(() => t.f.db.transaction((tx) => dbData.requireAgentTeamControllerDecisionForMaterialization(tx, {
      decisionId: second.decision.id, now: Date.now(),
    }))).toThrow();
    const review = t.f.db.transaction((tx) => dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
      decisionId: first.decision.id, now: Date.now(),
    }));
    admit(t.f.db, review.input.queuedMessageId, 61112);
    const active = allocationSnapshot(t.f.db);
    const result = t.f.db.transaction((tx) => reconcileAgentTeamControllerInputInTransaction(tx, {
      inputId: a.inputId, now: Date.now(),
    }));
    expect(result.decisionIds).toEqual([]);
    expect(allocationSnapshot(t.f.db)).toEqual(active);
    expect(publishedReviewToken(t, t.members[0]!.id)).toMatchObject({ state: "reserved", binding: null });
    expect(fanoutScope(t.f.db, before.id)).toMatchObject({
      currentControlInputId: review.input.id, waitEpoch: before.waitEpoch + 1,
      controlTurnCount: before.controlTurnCount + 1,
    });
  });

  it.each(["nonterminal", "terminal-unquiescent"] as const)(
    "persists a new B raw fact without selection while the lawful later current chief is %s",
    (nativeState) => {
      const t = publishedSettledFork(61200, 2);
      const a = bindDeveloper(t.f, t.members[0]!.id);
      const b = bindDeveloper(t.f, t.members[1]!.id);
      const aDone = completedMemberRaw(t, a, 61210);
      const aPending = t.f.db.transaction((tx) => dbData.reserveAgentTeamControllerReviewInTransaction(tx, {
        resultId: aDone.raw.id, now: Date.now(),
      }));
      const review = t.f.db.transaction((tx) => dbData.bindAgentTeamControllerControlInputInTransaction(tx, {
        decisionId: aPending.decision.id, now: Date.now(),
      }));
      const currentRun = admit(t.f.db, review.input.queuedMessageId, 61211);
      if (nativeState === "terminal-unquiescent") {
        finish(t.f.db, currentRun);
        t.f.db.update(threads).set({ status: "active" })
          .where(eq(threads.id, currentRun.queue.threadId)).run();
      }
      const bDone = completedMemberRaw(t, b, 61212);
      const before = fanoutScope(t.f.db, t.first.chief.scopeId);
      const beforeRows = allocationSnapshot(t.f.db);
      const producerBefore = t.f.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, t.w.producer.id)).get();
      const producingRunBefore = t.f.db.select().from(dbData.queuedTaskRuns)
        .where(eq(dbData.queuedTaskRuns.queuedMessageId, t.w.review.input.queuedMessageId)).get();
      const currentBefore = t.f.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, aPending.decision.id)).get();
      const currentRunBefore = t.f.db.select().from(dbData.queuedTaskRuns)
        .where(eq(dbData.queuedTaskRuns.queuedMessageId, currentRun.queue.id)).get();
      expect(producerBefore).toMatchObject({ capacityState: "released" });
      expect(producingRunBefore).toMatchObject({ state: "succeeded" });
      expect(currentBefore).toMatchObject({ capacityState: "held", targetInputId: review.input.id });
      expect(currentRunBefore).toMatchObject({
        state: nativeState === "nonterminal" ? "running" : "succeeded",
        requestId: currentRun.requestId, turnId: currentRun.turnId,
      });
      expect(before.currentControlInputId).toBe(review.input.id);
      expect(before.currentControlInputId).not.toBe(t.w.review.input.id);
      expect(publishedReviewToken(t, t.members[1]!.id)).toMatchObject({ state: "reserved", binding: null });
      const bPending = t.f.db.transaction((tx) => dbData.reserveAgentTeamControllerReviewInTransaction(tx, {
        resultId: bDone.raw.id, now: Date.now(),
      }));
      expect(bPending.created).toBe(true);
      expect(bPending.decision).toMatchObject({
        state: "reserved", targetInputId: null, targetQueuedMessageId: expect.any(String),
        capacityState: "dormant", admissionLease: null,
        sourceInputId: b.inputId, sourceResultId: bDone.raw.id,
        branchRootDecisionId: t.members[1]!.id, waitEpoch: before.waitEpoch,
        readyOrdinal: before.fanoutState?.nextReadyOrdinal,
      });
      const after = fanoutScope(t.f.db, before.id);
      expect(after).toEqual({
        ...before,
        fanoutState: {
          ...before.fanoutState,
          revision: before.fanoutState!.revision + 1,
          nextReadyOrdinal: before.fanoutState!.nextReadyOrdinal + 1,
        },
        updatedAt: expect.any(Number),
      });
      expect(after.fanoutState?.tokens).toEqual(before.fanoutState?.tokens);
      expect(after.fanoutState?.tokens.some((token) =>
        token.state === "reserved" && token.binding?.kind === "decision",
      )).toBe(false);
      expect(t.f.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, t.w.producer.id)).get()).toEqual(producerBefore);
      expect(t.f.db.select().from(dbData.queuedTaskRuns)
        .where(eq(dbData.queuedTaskRuns.queuedMessageId, t.w.review.input.queuedMessageId)).get()).toEqual(producingRunBefore);
      expect(t.f.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, aPending.decision.id)).get()).toEqual(currentBefore);
      expect(t.f.db.select().from(dbData.queuedTaskRuns)
        .where(eq(dbData.queuedTaskRuns.queuedMessageId, currentRun.queue.id)).get()).toEqual(currentRunBefore);
      const afterRows = allocationSnapshot(t.f.db);
      for (const table of [
        "agent_team_tasks", "agent_team_task_results", "agent_team_managed_inputs",
        "agent_team_task_executions", "queued_thread_messages", "queued_task_runs", "threads",
      ]) expect(afterRows[table]).toEqual(beforeRows[table]);
      expect(afterRows.agent_team_graph_decisions).toHaveLength(beforeRows.agent_team_graph_decisions!.length + 1);
      expect(afterRows.agent_team_graph_decisions?.filter((row) => row.id !== bPending.decision.id)).toEqual(
        beforeRows.agent_team_graph_decisions!.map((row) =>
          row.id === t.members[1]!.id
            ? { ...row, capacity_state: "released", updated_at: expect.any(Number) }
            : row,
        ),
      );
      const snapshot = allocationSnapshot(t.f.db);
      expect(t.f.db.transaction((tx) => dbData.reserveAgentTeamControllerReviewInTransaction(tx, {
        resultId: bDone.raw.id, now: Date.now(),
      })).created).toBe(false);
      expect(t.f.db.transaction((tx) => reconcileAgentTeamControllerInputInTransaction(tx, {
        inputId: b.inputId, now: Date.now(),
      }))).toMatchObject({ handled: true, decisionIds: [], wakeThreadIds: [] });
      expect(() => t.f.db.transaction((tx) => dbData.requireAgentTeamControllerDecisionForMaterialization(tx, {
        decisionId: bPending.decision.id, now: Date.now(),
      }))).toThrow(dbData.AgentTeamStateError);
      expect(allocationSnapshot(t.f.db)).toEqual(snapshot);
    },
  );

  it.each(["original-producer-nonterminal", "original-producer-unquiescent", "scope-cancel", "request-cancel", "task-cancel", "request-generation", "owner-generation", "member-generation", "member-stop", "scope-epoch", "foreign-raw-input", "member-current-visit", "receipt", "account"] as const)(
    "retains the exact late-activation fence for %s without effects",
    (mutation) => {
      const t = publishedSettledFork(61300);
      const a = bindDeveloper(t.f, t.members[0]!.id);
      const completed = completedMemberRaw(t, a, 61310);
      const sql = t.f.db.$client;
      if (mutation === "original-producer-nonterminal") sql.prepare("UPDATE queued_task_runs SET state='running' WHERE queued_message_id=?").run(t.w.review.input.queuedMessageId);
      if (mutation === "original-producer-unquiescent") t.f.db.update(threads).set({ status: "active" }).where(eq(threads.id, t.first.chief.control.id)).run();
      if (mutation === "scope-cancel") sql.prepare("UPDATE agent_team_graph_scopes SET phase='cancel_pending' WHERE id=?").run(t.first.chief.scopeId);
      if (mutation === "request-cancel") sql.prepare("UPDATE agent_team_requests SET status='cancelled' WHERE id=?").run(t.f.accepted.request.id);
      if (mutation === "task-cancel") sql.prepare("UPDATE agent_team_tasks SET status='cancelled' WHERE id=?").run(t.f.accepted.task.id);
      if (mutation === "request-generation") sql.prepare("UPDATE agent_team_requests SET generation=generation+1 WHERE id=?").run(t.f.accepted.request.id);
      if (mutation === "owner-generation") sql.prepare("UPDATE agent_team_tasks SET generation=generation+1 WHERE id=?").run(t.f.accepted.task.id);
      if (mutation === "member-generation") sql.prepare("UPDATE agent_team_tasks SET generation=generation+1 WHERE id=?").run(completed.raw.taskId);
      if (mutation === "member-stop") sql.prepare("UPDATE agent_team_task_executions SET stop_requested_at=1,stop_provider_id='codex' WHERE thread_id=?").run(a.thread.id);
      if (mutation === "scope-epoch") sql.prepare("UPDATE agent_team_graph_scopes SET cancel_epoch=cancel_epoch+1 WHERE id=?").run(t.first.chief.scopeId);
      if (mutation === "foreign-raw-input") {
        expect(t.w.review.input.id).not.toBe(completed.raw.inputId);
        expect(dbData.getAgentTeamResultByInput(t.f.db, t.w.review.input.id)).toBeNull();
        expect(sql.prepare("UPDATE agent_team_task_results SET input_id=? WHERE id=?")
          .run(t.w.review.input.id, completed.raw.id).changes).toBe(1);
      }
      if (mutation === "member-current-visit") {
        const member = t.members[0]!;
        if (member.branchState === null) throw new Error("Actual member branch state missing");
        t.f.db.update(agentTeamGraphDecisions).set({ branchState: {
          ...member.branchState, currentVisitDecisionId: t.members[1]!.id,
        } }).where(eq(agentTeamGraphDecisions.id, member.id)).run();
      }
      if (mutation === "receipt") rewriteForkReceipt(t, (receipt) => { receipt.members[0].targetDecisionId = t.w.producer.id; });
      if (mutation === "account") t.f.db.update(dbData.providerAccountBindings).set({ revokedAt: Date.now() }).where(eq(dbData.providerAccountBindings.id, t.f.binding.id)).run();
      const before = allocationSnapshot(t.f.db);
      let failure: unknown = null;
      try {
        t.f.db.transaction((tx) => dbData.reserveAgentTeamControllerReviewInTransaction(tx, {
          resultId: completed.raw.id, now: Date.now(),
        }));
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(dbData.AgentTeamStateError);
      if (failure instanceof dbData.AgentTeamStateError) {
        if (mutation === "original-producer-nonterminal") {
          expect(failure.code).toBe("stopped");
          expect(failure.message).toBe("Fork source has not retained its exact successful producing chief settlement");
        }
        if (mutation === "original-producer-unquiescent") {
          expect(failure.code).toBe("stopped");
          expect(failure.message).toBe("Producing chief native transport is not yet quiescent");
        }
      }
      expect(allocationSnapshot(t.f.db)).toEqual(before);
      expect(publishedReviewToken(t, t.members[0]!.id)).toMatchObject({ state: "reserved", binding: null });
    },
  );

  it.each(["raw-output", "source-hash", "foreign-source-result"] as const)(
    "rejects changed immutable %s on late raw replay without another token or control charge",
    (mutation) => {
      const t = publishedSettledFork(61400);
      const a = bindDeveloper(t.f, t.members[0]!.id);
      const completed = completedMemberRaw(t, a, 61410);
      const pending = reserveMemberPending(t, completed);
      const sql = t.f.db.$client;
      if (mutation === "raw-output") sql.prepare("UPDATE agent_team_task_results SET output='changed report' WHERE id=?").run(completed.raw.id);
      if (mutation === "source-hash") {
        const changedHash = pending.decision.sourceHash === "f".repeat(64) ? "e".repeat(64) : "f".repeat(64);
        expect(changedHash).not.toBe(pending.decision.sourceHash);
        expect(sql.prepare("UPDATE agent_team_graph_decisions SET source_hash=? WHERE id=?")
          .run(changedHash, pending.decision.id).changes).toBe(1);
      }
      if (mutation === "foreign-source-result") sql.prepare("UPDATE agent_team_graph_decisions SET source_result_id=? WHERE id=?").run(t.w.raw.id, pending.decision.id);
      const before = allocationSnapshot(t.f.db);
      expect(() => t.f.db.transaction((tx) => dbData.reserveAgentTeamControllerReviewInTransaction(tx, {
        resultId: completed.raw.id, now: Date.now(),
      }))).toThrow(dbData.AgentTeamStateError);
      expect(allocationSnapshot(t.f.db)).toEqual(before);
    },
  );
});
