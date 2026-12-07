import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  isAgentTeamControllerGraphDefinition,
  type AgentTeamChatVisiblePromptInput,
  type PermissionMode,
  type PromptInput,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import {
  agentTeamChatLaunchMembers,
  agentTeamChatLaunches,
  agentTeamChatIntents,
  agentTeamTasks,
  agentTeamTaskExecutions,
  agentTeamGraphScopes,
  agentTeamRequests,
  hostDaemonSessions,
  captureProviderAccountBindingInTransaction,
  claimPendingAgentTeamChatPreparationInTransaction,
  claimQueuedThreadMessageGroup,
  completeAgentTeamChatPreparationInTransaction,
  createConnection,
  createThread,
  environments,
  finishAgentTeamChatQueuePreparationInTransaction,
  getAgentTeamChatIntent,
  getAgentTeamControllerGraphChatRoutePin,
  getAgentTeamGraphScopeByRequest,
  hosts,
  noopNotifier,
  queuedTaskRuns,
  queuedThreadMessages,
  resolveAgentTeamRoleAccountBindings,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  registerAgentTeamControllerGraphScopeInTransaction,
  reserveAgentTeamControllerBootstrapInTransaction,
  bindAgentTeamGraphDecisionInTransaction,
  type DbConnection,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";
import * as capture from "../src/data/agent-team-chat-capture.js";
import * as launches from "../src/data/agent-team-chat-launches.js";
const compilerVersion = "controller-sequential-v1" as const;
const captureGraph =
  capture.captureAgentTeamControllerGraphChatIntentInTransaction ??
  capture.captureAgentTeamChatIntentInTransaction;
const admitGraph =
  launches.admitPreparedAgentTeamControllerGraphChatGroupInTransaction ??
  launches.admitPreparedAgentTeamChatGroupInTransaction;
const opened: DbConnection[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const publicInput: AgentTeamChatVisiblePromptInput[] = [
  { type: "text", text: "Run the captured project request", mentions: [] },
];
const accountIdentity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "a".repeat(64) },
  account: { id: "workspace", userId: "user" },
};
type CaptureArgs = Parameters<
  typeof capture.captureAgentTeamChatIntentInTransaction
>[1];

function fixture() {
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
      id: "environment",
      projectId: PERSONAL_PROJECT_ID,
      hostId: "host",
      status: "ready",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  const origin = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "environment",
    providerId: "codex",
    status: "idle",
  });
  const binding = db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: "host",
      providerId: "codex",
      identity: accountIdentity,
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
    id: "team",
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
  saveAgentTeamDefinition(db, { definition, expectedRevision: null });
  setProjectAgentTeam(db, {
    projectId: PERSONAL_PROJECT_ID,
    teamId: definition.id,
    expectedRevision: null,
  });
  const route: CaptureArgs["route"] = {
    snapshot: definition,
    roleAccountBindings: resolveAgentTeamRoleAccountBindings(db, {
      definition,
      hostId: "host",
    }),
    originHostId: "host",
    originEnvironmentIntent: { type: "reuse", environmentId: "environment" },
  };
  return { db, origin, binding, definition, route };
}
type Fixture = ReturnType<typeof fixture>;

function command(
  data: Fixture,
  operation: CaptureArgs["identity"]["operation"] = "send",
  suffix = "one",
): CaptureArgs {
  return {
    identity: { operation, clientMutationId: "mutation_" + suffix },
    projectId: PERSONAL_PROJECT_ID,
    originThreadId: data.origin.id,
    clientMessageId: "client_message_" + suffix,
    source: {
      input: publicInput,
      deliveryMode: "queue",
      sendAt: null,
      dependsOnQueuedMessageIds: [],
      clientLanguage: "ru",
      permissionCeiling: "full",
      serviceTier: "default",
      requestedEnvironmentIntent: null,
    },
    route: data.route,
    now: 2000,
  };
}

function requireCreated(
  result: ReturnType<typeof capture.captureAgentTeamChatIntentInTransaction>,
) {
  if (result.kind !== "created")
    throw new Error("Expected a newly captured team intent");
  return result;
}

function prepared(data: Fixture, accepted: ReturnType<typeof requireCreated>) {
  const claimed = data.db.transaction((tx) =>
    claimPendingAgentTeamChatPreparationInTransaction(tx, {
      intentId: accepted.intent.id,
      expectedGeneration: 0,
      claimToken: "preparation_claim",
      now: 2100,
      leaseUntil: 3100,
    }),
  );
  if (claimed.kind !== "claimed")
    throw new Error("Expected a preparation claim");
  const executionInput: PromptInput[] = [
    ...accepted.intent.sourceInput,
    {
      type: "text",
      text: "Frozen private context",
      mentions: [],
      visibility: "agent-only",
    },
  ];
  const completed = data.db.transaction((tx) =>
    completeAgentTeamChatPreparationInTransaction(tx, {
      intentId: accepted.intent.id,
      generation: claimed.claim.generation,
      claimToken: claimed.claim.claimToken,
      outcome: { kind: "prepared", executionInput },
      now: 2200,
    }),
  );
  if (completed.kind !== "prepared")
    throw new Error("Expected prepared execution input");
  return completed.intent;
}

function prepareQueue(data: Fixture, suffix = "one") {
  const args = command(data, "send", suffix);
  args.source.serviceTier = "fast";
  const accepted = requireCreated(
    data.db.transaction((tx) => captureGraph(tx, { ...args, compilerVersion })),
  );
  const intent = prepared(data, accepted);
  data.db.transaction((tx) =>
    finishAgentTeamChatQueuePreparationInTransaction(tx, intent),
  );
  return accepted;
}
function addSession(data: Fixture) {
  data.db
    .insert(hostDaemonSessions)
    .values({
      id: "session",
      hostId: "host",
      instanceId: "instance",
      hostName: "host",
      dataDir: "/tmp",
      protocolVersion: 1,
      heartbeatIntervalMs: 1000,
      leaseTimeoutMs: 10000,
      status: "active",
      leaseExpiresAt: Date.now() + 100000,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
}
function claim(data: Fixture, id: string) {
  const rows = claimQueuedThreadMessageGroup(data.db, noopNotifier, id, {
    kind: "explicit-send",
  });
  if (rows === null) throw new Error("Expected queue claim");
  return rows.map(({ id, claimToken }) => ({ id, claimToken }));
}

describe("internal persisted controller graph chat launch", () => {
  it("captures a compiler-pinned graph using the real team queue and keeps public capture fenced", () => {
    const data = fixture();
    const args = command(data);
    expect(() =>
      data.db.transaction((tx) =>
        capture.captureAgentTeamChatIntentInTransaction(tx, args),
      ),
    ).toThrow("Graph capture requires its persisted graph admission");
    expect(data.db.select().from(agentTeamChatIntents).all()).toHaveLength(0);
    const captured = requireCreated(
      data.db.transaction((tx) =>
        captureGraph(tx, { ...args, compilerVersion }),
      ),
    );
    expect(captured.intent.snapshot).toEqual(data.definition);
    expect(() =>
      getAgentTeamControllerGraphChatRoutePin(captured.intent, "f".repeat(64)),
    ).toThrow("compiler pin is inconsistent");
    expect(() => capture.getAgentTeamChatCaptureReplay(data.db, args)).toThrow(
      "Graph capture requires its persisted graph admission",
    );
    expect(captured.queuedMessage.teamIntentId).toBe(captured.intent.id);
    expect(getAgentTeamChatIntent(data.db, captured.intent.id)).toEqual(
      captured.intent,
    );
    expect(() =>
      data.db.transaction((tx) =>
        captureGraph(tx, {
          ...args,
          compilerVersion: "controller-sequential-rework-v1",
        }),
      ),
    ).toThrow();
    expect(data.db.select().from(agentTeamChatIntents).all()).toHaveLength(1);
    expect(data.db.select().from(queuedThreadMessages).all()).toHaveLength(1);
    expect(data.db.select().from(agentTeamRequests).all()).toHaveLength(0);
  });
  it("recovers the stored compiler pin after disk reopen and rejects a different caller version without effects", () => {
    const data = fixture();
    addSession(data);
    const captured = prepareQueue(data);
    const directory = mkdtempSync(join(tmpdir(), "graph-chat-pin-"));
    directories.push(directory);
    const path = join(directory, "captured.sqlite");
    writeFileSync(path, data.db.$client.serialize());
    opened.splice(opened.indexOf(data.db), 1);
    data.db.$client.close();
    data.db = createConnection(path);
    opened.push(data.db);
    const recovered = getAgentTeamChatIntent(data.db, captured.intent.id);
    expect(recovered?.routeHash).toBe(captured.intent.routeHash);
    const claimed = claim(data, captured.queuedMessage.id);
    const args = {
      originThreadId: data.origin.id,
      claimed,
      policy: "explicit-send" as const,
      daemonSessionId: "session",
      now: Date.now(),
    };
    const before = data.db.$client.serialize();
    expect(() =>
      data.db.transaction((tx) =>
        admitGraph(tx, {
          ...args,
          compilerVersion: "controller-sequential-rework-v1",
        }),
      ),
    ).toThrow();
    expect(data.db.$client.serialize()).toEqual(before);
    expect(data.db.select().from(agentTeamRequests).all()).toHaveLength(0);
    expect(data.db.select().from(agentTeamChatLaunches).all()).toHaveLength(0);
    expect(
      data.db.transaction((tx) => admitGraph(tx, { ...args, compilerVersion }))
        .kind,
    ).toBe("admitted");
  });
  it("rejects replay route, source, account and host drift without creating another captured intent", () => {
    const data = fixture();
    const args = command(data);
    requireCreated(
      data.db.transaction((tx) =>
        captureGraph(tx, { ...args, compilerVersion }),
      ),
    );
    const changedSource = {
      ...args,
      source: {
        ...args.source,
        input: [
          { type: "text" as const, text: "Changed request", mentions: [] },
        ],
      },
    };
    expect(() =>
      data.db.transaction((tx) =>
        captureGraph(tx, { ...changedSource, compilerVersion }),
      ),
    ).toThrow();
    const snapshot = agentTeamDefinitionSchema.parse({
      ...data.definition,
      roles: data.definition.roles.map((role) => ({
        ...role,
        model: role.model + "-changed",
      })),
    });
    const changedRoutes = [
      { ...args.route, snapshot },
      { ...args.route, originHostId: "another-host" },
      { ...args.route, roleAccountBindings: {} },
    ];
    for (const route of changedRoutes)
      expect(() =>
        data.db.transaction((tx) =>
          captureGraph(tx, { ...args, route, compilerVersion }),
        ),
      ).toThrow();
    expect(data.db.select().from(agentTeamChatIntents).all()).toHaveLength(1);
    expect(data.db.select().from(queuedThreadMessages).all()).toHaveLength(1);
    expect(data.db.select().from(agentTeamRequests).all()).toHaveLength(0);
  });
  it("does not combine separately captured compiler pins into one launch", () => {
    const data = fixture();
    addSession(data);
    const first = prepareQueue(data);
    if (!isAgentTeamControllerGraphDefinition(data.definition))
      throw new Error("Expected graph definition");
    const execution = data.definition.execution;
    const next = agentTeamDefinitionSchema.parse({
      ...data.definition,
      revision: 2,
      execution: {
        ...execution,
        graph: {
          ...execution.graph,
          edges: [
            ...execution.graph.edges,
            {
              id: "rework",
              producer: "stage-outcome",
              trigger: "rework",
              from: { kind: "stage", nodeId: "work" },
              to: { kind: "stage", nodeId: "work" },
            },
          ],
        },
      },
    });
    saveAgentTeamDefinition(data.db, { definition: next, expectedRevision: 1 });
    const nextArgs = command(data, "send", "two");
    nextArgs.route = { ...data.route, snapshot: next };
    const second = requireCreated(
      data.db.transaction((tx) =>
        captureGraph(tx, {
          ...nextArgs,
          compilerVersion: "controller-sequential-rework-v1",
        }),
      ),
    );
    const secondIntent = prepared(data, second);
    data.db.transaction((tx) =>
      finishAgentTeamChatQueuePreparationInTransaction(tx, secondIntent),
    );
    const claimed = [
      ...claim(data, first.queuedMessage.id),
      ...claim(data, second.queuedMessage.id),
    ];
    const before = data.db.$client.serialize();
    expect(() =>
      data.db.transaction((tx) =>
        admitGraph(tx, {
          originThreadId: data.origin.id,
          claimed,
          policy: "explicit-send",
          daemonSessionId: "session",
          now: Date.now(),
          compilerVersion,
        }),
      ),
    ).toThrow("compiler pin differs");
    expect(data.db.$client.serialize()).toEqual(before);
    expect(data.db.select().from(agentTeamChatLaunches).all()).toHaveLength(0);
    expect(data.db.select().from(agentTeamRequests).all()).toHaveLength(0);
    expect(data.db.select().from(queuedThreadMessages).all()).toHaveLength(2);
  });
  it("admits the durable team run and binds only the original controller execution", () => {
    const data = fixture();
    addSession(data);
    const captured = prepareQueue(data);
    const claimed = claim(data, captured.queuedMessage.id);
    const args = {
      originThreadId: data.origin.id,
      claimed,
      policy: "explicit-send" as const,
      daemonSessionId: "session",
      now: Date.now(),
      compilerVersion,
    };
    const admitted = data.db.transaction((tx) => admitGraph(tx, args));
    expect(admitted.kind).toBe("admitted");
    if (admitted.kind !== "admitted")
      throw new Error("Expected actual graph admission");
    expect(data.db.select().from(queuedTaskRuns).get()).toMatchObject({
      queuedMessageId: captured.queuedMessage.id,
      state: "running",
      targetKind: "team",
      teamLaunchId: admitted.launch.id,
      teamResultId: null,
    });
    expect(
      data.db.select().from(agentTeamChatLaunchMembers).get(),
    ).toMatchObject({
      launchId: admitted.launch.id,
      intentId: captured.intent.id,
    });
    expect(() =>
      launches.requireAgentTeamChatLaunchForStartInTransaction(
        data.db,
        admitted.launch.id,
      ),
    ).toThrow("Graph execution cannot use the manual root launcher");
    const started =
      launches.requireAgentTeamControllerGraphChatLaunchForStartInTransaction(
        data.db,
        admitted.launch.id,
        compilerVersion,
      );
    expect(started.task.id).toBe(admitted.task.id);
    const control = createThread(data.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "environment",
      providerId: "codex",
      parentThreadId: data.origin.id,
      status: "pending",
      beforeCommit: ({ tx, threadId }) => {
        const registered = registerAgentTeamControllerGraphScopeInTransaction(
          tx,
          {
            requestId: admitted.request.id,
            requestGeneration: 0,
            ownerTaskId: admitted.task.id,
            ownerGeneration: 0,
            controlThreadId: threadId,
            now: Date.now(),
          },
        );
        const reserved = reserveAgentTeamControllerBootstrapInTransaction(tx, {
          scopeId: registered.scope.id,
          now: Date.now(),
        });
        bindAgentTeamGraphDecisionInTransaction(tx, {
          decisionId: reserved.decision.id,
          now: Date.now(),
        });
      },
    });
    const execution = data.db
      .select()
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.threadId, control.id))
      .get();
    if (execution === undefined)
      throw new Error("Missing actual controller execution");
    const beforeWrongVersion = data.db.$client.serialize();
    expect(() =>
      data.db.transaction((tx) =>
        launches.recordAgentTeamControllerGraphChatLaunchRunningInTransaction(
          tx,
          {
            launchId: admitted.launch.id,
            executionId: execution.id,
            compilerVersion: "controller-sequential-rework-v1",
            now: Date.now(),
          },
        ),
      ),
    ).toThrow("compiler pin differs");
    expect(data.db.$client.serialize()).toEqual(beforeWrongVersion);
    const bound = data.db.transaction((tx) =>
      launches.recordAgentTeamControllerGraphChatLaunchRunningInTransaction(
        tx,
        {
          launchId: admitted.launch.id,
          executionId: execution.id,
          compilerVersion,
          now: Date.now(),
        },
      ),
    );
    expect(bound).toMatchObject({
      phase: "running",
      rootExecutionId: execution.id,
    });
    expect(
      getAgentTeamGraphScopeByRequest(data.db, {
        requestId: admitted.request.id,
        requestGeneration: 0,
      }),
    ).toMatchObject({
      ownerTaskId: admitted.task.id,
      controlThreadId: control.id,
      compilerVersion,
    });
    expect(data.db.select().from(agentTeamTasks).all()).toHaveLength(1);
    expect(data.db.select().from(agentTeamTaskExecutions).all()).toHaveLength(
      1,
    );
    expect(data.db.select().from(queuedThreadMessages).get()?.id).toBe(
      execution.queuedMessageId,
    );
    expect(data.db.select().from(agentTeamChatLaunches).all()).toHaveLength(1);
    expect(data.db.select().from(agentTeamGraphScopes).all()).toHaveLength(1);
    expect(data.db.transaction((tx) => admitGraph(tx, args)).kind).toBe(
      "replayed",
    );
    expect(() =>
      data.db.transaction((tx) =>
        launches.recordAgentTeamChatLaunchRunningInTransaction(tx, {
          launchId: bound.id,
          executionId: execution.id,
          now: Date.now(),
        }),
      ),
    ).toThrow("Graph execution cannot use the manual root launcher");
  });
});
