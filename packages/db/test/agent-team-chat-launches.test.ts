import {
  rmSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate as drizzleMigrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  flattenPromptInputGroups,
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
  type AgentTeamChatVisiblePromptInput,
  type PromptInput,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import {
  agentTeamChatLaunchMembers,
  hostDaemonSessions,
  admitPreparedAgentTeamChatGroupInTransaction,
  enqueueAgentTeamTaskInTransaction,
  recordAgentTeamChatLaunchRunningInTransaction,
  listAgentTeamChatCapacityReservations,
  projectAgentTeamChatLaunchStatusInTransaction,
  getAgentTeamExecutionStop,
  settleAgentTeamExecutionStopInTransaction,
  closeAgentTeamChatLaunchInTransaction,
  settleAgentTeamChatLaunchInTransaction,
  requireAgentTeamChatLaunchForStartInTransaction,
  getActiveAgentTeamChatLaunchForOrigin,
  agentTeamRequests,
  captureProviderAccountBindingInTransaction,
  claimPendingAgentTeamChatPreparationInTransaction,
  claimQueuedThreadMessageGroup,
  setQueuedThreadMessageFailureReason,
  completeAgentTeamChatPreparationInTransaction,
  createThread,
  createConnection,
  migrate,
  recordQueuedThreadMessageWaitInTransaction,
  claimNextQueuedThreadMessageGroup,
  deleteThread,
  environments,
  events,
  finishAgentTeamChatQueuePreparationInTransaction,
  getQueuedThreadMessage,
  hosts,
  noopNotifier,
  queuedTaskRuns,
  queuedThreadMessages,
  resolveAgentTeamRoleAccountBindings,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threadMessageMutations,
  threadTurnRequests,
  threads,
  type DbConnection,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";
import { captureAgentTeamChatIntentInTransaction } from "../src/data/agent-team-chat-capture.js";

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
  typeof captureAgentTeamChatIntentInTransaction
>[1];

function fixture(placed = true) {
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
    environmentId: placed ? "environment" : null,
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
  const definition = agentTeamDefinitionSchema.parse({
    id: "team",
    name: "Capture team",
    projectId: PERSONAL_PROJECT_ID,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 1, maxDepth: 0 },
    roles: [
      {
        id: "lead",
        name: "Lead",
        kind: "orchestrator",
        providerId: "codex",
        model: "real-entry-model",
        reasoningLevel: "medium",
        permissionMode: "full",
        accountBindingId: binding.id,
        instructions: { systemPrompt: "", rules: "", revision: 0 },
        delegation: {
          enabled: false,
          allowedRoleIds: [],
          maxChildren: 0,
          maxConcurrentChildren: 0,
        },
      },
    ],
    edges: [],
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

function capture(data: Fixture, args = command(data)) {
  return data.db.transaction(
    (tx) => captureAgentTeamChatIntentInTransaction(tx, args),
    { behavior: "immediate" },
  );
}

function requireCreated(result: ReturnType<typeof capture>) {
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
  const accepted = requireCreated(capture(data, args));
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
function admit(
  data: Fixture,
  claimed: ReturnType<typeof claim>,
  policy: "automatic" | "explicit-send" = "explicit-send",
  now = Date.now(),
) {
  return data.db.transaction(
    (tx) =>
      admitPreparedAgentTeamChatGroupInTransaction(tx, {
        originThreadId: data.origin.id,
        claimed,
        policy,
        daemonSessionId: "session",
        now,
      }),
    { behavior: "immediate" },
  );
}

describe("atomic frozen team launch admission", () => {
  it("creates one frozen aggregate and replays its exact ordered identity", () => {
    const data = fixture();
    addSession(data);
    const first = prepareQueue(data);
    const second = prepareQueue(data, "two");
    data.db
      .update(queuedThreadMessages)
      .set({ groupWithNext: true })
      .where(eq(queuedThreadMessages.id, first.queuedMessage.id))
      .run();
    const claimed = claim(data, first.queuedMessage.id);
    const accepted = admit(data, claimed);
    expect(accepted.kind).toBe("admitted");
    if (accepted.kind !== "admitted") throw new Error("Expected admission");
    expect(accepted.intentIds).toEqual([first.intent.id, second.intent.id]);
    expect(accepted.launch).toMatchObject({
      phase: "launch_ready",
      entryServiceTier: "fast",
      clientLanguage: "ru",
    });
    expect(accepted.request.snapshot).toEqual(data.definition);
    expect(accepted.request.sourceInput).toEqual(
      flattenPromptInputGroups([
        first.intent.sourceInput,
        second.intent.sourceInput,
      ]),
    );
    expect(
      accepted.request.input.filter(
        (input) => input.type === "text" && input.visibility === "agent-only",
      ),
    ).toHaveLength(2);
    expect(data.db.select().from(queuedThreadMessages).all()).toEqual([]);
    expect(
      data.db.select().from(agentTeamChatLaunchMembers).all(),
    ).toHaveLength(2);
    expect(data.db.select().from(queuedTaskRuns).all()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: "running",
          teamLaunchId: accepted.launch.id,
          requestId: null,
          providerId: null,
          turnId: null,
        }),
      ]),
    );
    expect(admit(data, claimed)).toMatchObject({
      kind: "replayed",
      launch: { id: accepted.launch.id },
    });
    expect(() => admit(data, [...claimed].reverse())).toThrow(
      "membership changed",
    );
    expect(data.db.select().from(agentTeamRequests).all()).toHaveLength(1);
    expect(data.db.select().from(threadTurnRequests).all()).toEqual([]);
    expect(
      data.db
        .select()
        .from(events)
        .all()
        .filter((row) => row.type === "client/team/requested"),
    ).toHaveLength(2);
  });

  it("holds the origin gate and hard purge until a never-started close is proven", () => {
    const data = fixture();
    addSession(data);
    const first = prepareQueue(data);
    const accepted = admit(data, claim(data, first.queuedMessage.id));
    if (accepted.kind !== "admitted") throw new Error("Expected admission");
    const next = prepareQueue(data, "two");
    expect(
      claimQueuedThreadMessageGroup(
        data.db,
        noopNotifier,
        next.queuedMessage.id,
        { kind: "explicit-send" },
      ),
    ).toBeNull();
    expect(deleteThread(data.db, noopNotifier, data.origin.id)).toBe(false);
    expect(
      getActiveAgentTeamChatLaunchForOrigin(data.db, data.origin.id)?.id,
    ).toBe(accepted.launch.id);
    expect(
      data.db.transaction((tx) =>
        settleAgentTeamChatLaunchInTransaction(tx, {
          launchId: accepted.launch.id,
          now: Date.now(),
        }),
      ),
    ).toMatchObject({ kind: "waiting" });
    data.db.transaction((tx) =>
      closeAgentTeamChatLaunchInTransaction(tx, {
        launchId: accepted.launch.id,
        reason: "stop",
        now: Date.now(),
      }),
    );
    expect(() =>
      requireAgentTeamChatLaunchForStartInTransaction(
        data.db,
        accepted.launch.id,
      ),
    ).toThrow("fenced");
    expect(
      data.db.transaction((tx) =>
        settleAgentTeamChatLaunchInTransaction(tx, {
          launchId: accepted.launch.id,
          now: Date.now(),
        }),
      ),
    ).toMatchObject({ kind: "settled", created: true });
    expect(
      getActiveAgentTeamChatLaunchForOrigin(data.db, data.origin.id),
    ).toBeNull();
    expect(
      data.db.transaction((tx) =>
        settleAgentTeamChatLaunchInTransaction(tx, {
          launchId: accepted.launch.id,
          now: Date.now(),
        }),
      ),
    ).toMatchObject({ kind: "settled", created: false });
    expect(deleteThread(data.db, noopNotifier, data.origin.id)).toBe(true);
    expect(data.db.select().from(threadMessageMutations).all()).toHaveLength(2);
  });

  it("rechecks the full queue and restores exact claims when another eligible group moved ahead", () => {
    const data = fixture();
    addSession(data);
    const first = prepareQueue(data);
    const second = prepareQueue(data, "two");
    const claimed = claim(data, second.queuedMessage.id);
    expect(admit(data, claimed, "automatic")).toEqual({
      kind: "waiting",
      reason: "queue-changed",
    });
    expect(
      getQueuedThreadMessage(data.db, second.queuedMessage.id)?.claimToken,
    ).toBeNull();
    expect(data.db.select().from(agentTeamRequests).all()).toEqual([]);
    expect(
      getQueuedThreadMessage(data.db, first.queuedMessage.id),
    ).not.toBeNull();
  });

  it("rejects expired or wrong-host daemon sessions without consuming input", () => {
    const data = fixture();
    addSession(data);
    const first = prepareQueue(data);
    data.db.update(hostDaemonSessions).set({ leaseExpiresAt: 1 }).run();
    expect(admit(data, claim(data, first.queuedMessage.id))).toEqual({
      kind: "waiting",
      reason: "host",
    });
    expect(getQueuedThreadMessage(data.db, first.queuedMessage.id)?.state).toBe(
      "queued",
    );
    expect(data.db.select().from(agentTeamRequests).all()).toEqual([]);
  });
  it("admits a scheduled group when its original time wait is due", () => {
    const data = fixture();
    addSession(data);
    const args = command(data);
    args.source.sendAt = Date.now() + 1000;
    const accepted = requireCreated(capture(data, args));
    const intent = prepared(data, accepted);
    data.db.transaction((tx) =>
      finishAgentTeamChatQueuePreparationInTransaction(tx, intent),
    );
    expect(
      JSON.parse(
        getQueuedThreadMessage(data.db, accepted.queuedMessage.id)!.waitingOn!,
      ),
    ).toEqual({ kind: "time" });
    expect(
      admit(
        data,
        claim(data, accepted.queuedMessage.id),
        "automatic",
        Date.now() + 2000,
      ).kind,
    ).toBe("admitted");
  });
  it("blocks explicit admission while an idle origin still has a native pending request", () => {
    const data = fixture();
    addSession(data);
    const first = prepareQueue(data);
    data.db
      .insert(threadTurnRequests)
      .values({
        requestId: encodeClientTurnRequestIdNumber({ value: 98 }),
        threadId: data.origin.id,
        kind: "new-turn",
        phase: "accepted",
        hostId: "host",
        syncTitle: false,
        sentAt: Date.now(),
      })
      .run();
    expect(admit(data, claim(data, first.queuedMessage.id))).toEqual({
      kind: "waiting",
      reason: "origin-native-active",
    });
    expect(data.db.select().from(agentTeamRequests).all()).toEqual([]);
    expect(
      getQueuedThreadMessage(data.db, first.queuedMessage.id)?.claimToken,
    ).toBeNull();
  });

  it("admits only a booked due retry and leaves exhausted automatic failures untouched", () => {
    const data = fixture();
    addSession(data);
    const first = prepareQueue(data);
    setQueuedThreadMessageFailureReason(data.db, noopNotifier, {
      id: first.queuedMessage.id,
      threadId: data.origin.id,
      failureReason: "Temporary launch hook failure",
      now: Date.now() - 10,
      retryDelaysMs: [1],
    });
    const claims = claimQueuedThreadMessageGroup(
      data.db,
      noopNotifier,
      first.queuedMessage.id,
      { kind: "automatic", retryingFailure: true, isGroupEligible: () => true },
    );
    if (claims === null) throw new Error("Expected due retry claim");
    expect(
      admit(
        data,
        claims.map(({ id, claimToken }) => ({ id, claimToken })),
        "automatic",
      ).kind,
    ).toBe("admitted");
    const exhausted = fixture();
    addSession(exhausted);
    const second = prepareQueue(exhausted);
    setQueuedThreadMessageFailureReason(exhausted.db, noopNotifier, {
      id: second.queuedMessage.id,
      threadId: exhausted.origin.id,
      failureReason: "Exhausted",
      now: Date.now(),
      retryDelaysMs: [],
    });
    expect(
      admit(exhausted, claim(exhausted, second.queuedMessage.id), "automatic"),
    ).toEqual({ kind: "waiting", reason: "queue-changed" });
    expect(exhausted.db.select().from(agentTeamRequests).all()).toEqual([]);
  });
  it("drains a team-busy wait after the authoritative origin gate settles", () => {
    const data = fixture();
    addSession(data);
    const first = prepareQueue(data);
    const accepted = admit(data, claim(data, first.queuedMessage.id));
    if (accepted.kind !== "admitted") throw new Error("Expected admission");
    const next = prepareQueue(data, "two");
    expect(
      JSON.parse(
        getQueuedThreadMessage(data.db, next.queuedMessage.id)!.waitingOn!,
      ),
    ).toEqual({ kind: "team-busy", launchId: accepted.launch.id });
    data.db.transaction((tx) =>
      recordQueuedThreadMessageWaitInTransaction(tx, {
        id: next.queuedMessage.id,
        threadId: data.origin.id,
        expectedClaimToken: null,
        waitingOn: { kind: "team-busy", launchId: accepted.launch.id },
        recheckAt: null,
        now: Date.now(),
      }),
    );
    expect(
      claimNextQueuedThreadMessageGroup(
        data.db,
        noopNotifier,
        data.origin.id,
        () => true,
      ),
    ).toBeNull();
    data.db.transaction((tx) =>
      closeAgentTeamChatLaunchInTransaction(tx, {
        launchId: accepted.launch.id,
        reason: "stop",
        now: Date.now(),
      }),
    );
    data.db.transaction((tx) =>
      settleAgentTeamChatLaunchInTransaction(tx, {
        launchId: accepted.launch.id,
        now: Date.now(),
      }),
    );
    const nextClaim = claimNextQueuedThreadMessageGroup(
      data.db,
      noopNotifier,
      data.origin.id,
      () => true,
    );
    expect(nextClaim?.map((row) => row.id)).toEqual([next.queuedMessage.id]);
    if (nextClaim === null)
      throw new Error("Expected next team group after settlement");
    expect(
      admit(
        data,
        nextClaim.map(({ id, claimToken }) => ({ id, claimToken })),
        "automatic",
      ).kind,
    ).toBe("admitted");
  });

  it("reserves actual root capacity until quiescence and projects durable phases once", () => {
    const data = fixture();
    addSession(data);
    const first = prepareQueue(data);
    const accepted = admit(data, claim(data, first.queuedMessage.id));
    if (accepted.kind !== "admitted") throw new Error("Expected admission");
    const project = () =>
      data.db.transaction((tx) =>
        projectAgentTeamChatLaunchStatusInTransaction(tx, {
          launchId: accepted.launch.id,
          now: Date.now(),
        }),
      );
    expect(listAgentTeamChatCapacityReservations(data.db)).toEqual([
      { id: data.origin.id, hostId: "host" },
    ]);
    expect(project()).toMatchObject({ changed: false, lastSequence: null });
    const managed = createThread(data.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "environment",
      providerId: "codex",
      status: "pending",
      parentThreadId: data.origin.id,
    });
    const execution = data.db.transaction((tx) => {
      const execution = enqueueAgentTeamTaskInTransaction(tx, {
        taskId: accepted.task.id,
        taskGeneration: accepted.task.generation,
        requestGeneration: accepted.request.generation,
        threadId: managed.id,
      });
      recordAgentTeamChatLaunchRunningInTransaction(tx, {
        launchId: accepted.launch.id,
        executionId: execution.id,
        now: Date.now(),
      });
      return execution;
    });
    expect(listAgentTeamChatCapacityReservations(data.db)).toEqual([
      { id: managed.id, hostId: "host" },
    ]);
    expect(project()).toMatchObject({ changed: true });
    const statuses = () =>
      data.db
        .select()
        .from(events)
        .where(eq(events.threadId, data.origin.id))
        .all()
        .filter((row) => row.type === "system/team/status")
        .map((row) => JSON.parse(row.data));
    expect(statuses().at(-1)).toMatchObject({
      phase: "queued",
      revision: 2,
      executionId: execution.id,
    });
    expect(project()).toMatchObject({ changed: false });
    data.db.transaction((tx) =>
      closeAgentTeamChatLaunchInTransaction(tx, {
        launchId: accepted.launch.id,
        reason: "stop",
        now: Date.now(),
      }),
    );
    expect(project()).toMatchObject({ changed: true });
    expect(statuses().at(-1)).toMatchObject({ phase: "stopping", revision: 3 });
    expect(listAgentTeamChatCapacityReservations(data.db)).toEqual([
      { id: managed.id, hostId: "host" },
    ]);
    const stop = getAgentTeamExecutionStop(data.db, execution.id);
    if (stop === null) throw new Error("Expected durable execution Stop");
    expect(
      data.db.transaction((tx) =>
        settleAgentTeamExecutionStopInTransaction(tx, {
          executionId: execution.id,
          stopRequestedAt: stop.stopRequestedAt,
          providerId: stop.stopProviderId,
          providerSessionId: stop.stopProviderSessionId,
          outcome: "never-started",
          settledAt: stop.stopRequestedAt + 1,
        }),
      ),
    ).toBe(true);
    expect(
      data.db.transaction((tx) =>
        settleAgentTeamChatLaunchInTransaction(tx, {
          launchId: accepted.launch.id,
          now: Date.now() + 1,
        }),
      ),
    ).toMatchObject({ kind: "settled" });
    expect(project()).toMatchObject({ changed: true });
    expect(statuses().at(-1)).toMatchObject({
      phase: "cancelled",
      revision: 4,
    });
    expect(project()).toMatchObject({ changed: false });
    expect(listAgentTeamChatCapacityReservations(data.db)).toEqual([]);
  });
});

it("upgrades populated 0185 provider origins and receipts then reopens with foreign keys intact", () => {
  const directory = mkdtempSync(join(tmpdir(), "m3-launch-upgrade-"));
  directories.push(directory);
  const historical = join(directory, "migrations");
  mkdirSync(join(historical, "meta"), { recursive: true });
  const current = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../drizzle",
  );
  const journal = JSON.parse(
    readFileSync(join(current, "meta/_journal.json"), "utf8"),
  );
  journal.entries = journal.entries.filter(
    (entry: { idx: number }) => entry.idx < 186,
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
  old.$client.exec(
    "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL)",
  );
  old.$client.pragma("foreign_keys = OFF");
  drizzleMigrate(old, { migrationsFolder: historical });
  old.$client.pragma("foreign_keys = ON");
  old.$client
    .prepare(
      "INSERT INTO threads (id, project_id, provider_id, provider_session_id, status, latest_attention_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      "upgrade_origin",
      PERSONAL_PROJECT_ID,
      "codex",
      "existing_session",
      "idle",
      1,
      1,
      1,
    );
  old.$client
    .prepare(
      "INSERT INTO queued_task_runs (queued_message_id, thread_id, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("upgrade_receipt", "upgrade_origin", "queued", 1, 1);
  old.$client.close();
  const upgraded = createConnection(database);
  migrate(upgraded);
  expect(
    upgraded
      .select()
      .from(threads)
      .where(eq(threads.id, "upgrade_origin"))
      .get(),
  ).toMatchObject({
    executionKind: "provider",
    providerSessionId: "existing_session",
  });
  expect(
    upgraded
      .select()
      .from(queuedTaskRuns)
      .where(eq(queuedTaskRuns.queuedMessageId, "upgrade_receipt"))
      .get(),
  ).toMatchObject({
    targetKind: "provider",
    teamLaunchId: null,
    teamResultId: null,
    state: "queued",
  });
  expect(upgraded.$client.pragma("foreign_key_check")).toEqual([]);
  upgraded.$client.close();
  const reopened = createConnection(database);
  opened.push(reopened);
  migrate(reopened);
  expect(
    reopened
      .select()
      .from(threads)
      .where(eq(threads.id, "upgrade_origin"))
      .get()?.providerSessionId,
  ).toBe("existing_session");
  expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
});
