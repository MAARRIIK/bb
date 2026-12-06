import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
  type AgentTeamChatVisiblePromptInput,
  type PromptInput,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import {
  acceptAgentTeamRequestInTransaction,
  agentTeamChatIntents,
  agentTeamChatSourceAttachmentRefs,
  agentTeamRequests,
  agentTeams,
  captureProviderAccountBindingInTransaction,
  claimNextQueuedThreadMessageGroup,
  claimPendingAgentTeamChatPreparationInTransaction,
  claimQueuedThreadMessageGroup,
  claimProjectAttachments,
  completeAgentTeamChatPreparationInTransaction,
  createConnection,
  createProject,
  createThread,
  deleteThread,
  enqueueAgentTeamTaskInTransaction,
  environments,
  events,
  finishAgentTeamChatQueuePreparationInTransaction,
  getAgentTeamChatIntent,
  getQueuedThreadMessage,
  hosts,
  noopNotifier,
  projectAgentTeamBindings,
  projectAttachmentBackfills,
  projectAttachments,
  projectAttachmentThreads,
  projects,
  providerAccountBindings,
  queuedTaskRuns,
  queuedThreadMessages,
  recordProjectAttachment,
  recordQueuedTaskRunsAdmittedInTransaction,
  resolveAgentTeamRoleAccountBindings,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  setQueuedThreadMessageGroupBoundary,
  threadMessageMutations,
  threadTurnRequests,
  threads,
  PROJECT_ATTACHMENT_GRACE_MS,
  type DbConnection,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";
import {
  captureAgentTeamChatIntentInTransaction,
  getAgentTeamChatCaptureReplay,
} from "../src/data/agent-team-chat-capture.js";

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

function markBackfillDone(db: DbConnection, projectId: string) {
  db.insert(projectAttachmentBackfills)
    .values({
      projectId,
      phase: "done",
      threadCursor: "",
      inputCursor: 0,
      inputId: "",
      inputSequence: 0,
      attemptedAt: 1,
    })
    .onConflictDoUpdate({
      target: projectAttachmentBackfills.projectId,
      set: { phase: "done" },
    })
    .run();
}

function assertNothingCaptured(db: DbConnection) {
  expect(db.select().from(agentTeamChatIntents).all()).toEqual([]);
  expect(db.select().from(agentTeamChatSourceAttachmentRefs).all()).toEqual([]);
  expect(db.select().from(threadMessageMutations).all()).toEqual([]);
}

describe("atomic initial team chat capture", () => {
  it("captures create, send and queue-create as durable pending intents without native work", () => {
    const data = fixture();
    for (const operation of ["create", "send", "queue-create"] as const) {
      const args = command(data, operation, operation);
      const accepted = requireCreated(capture(data, args));
      expect(accepted.intent).toMatchObject({
        sourceInput: publicInput,
        executionInput: null,
        executionHash: null,
        preparationState: "pending",
        preparationGeneration: 0,
        state: "accepted",
        snapshot: data.definition,
        roleAccountBindings: data.route.roleAccountBindings,
        originHostId: "host",
        permissionCeiling: "full",
      });
      expect(accepted.queuedMessage).toMatchObject({
        targetKind: "team",
        teamIntentId: accepted.intent.id,
        routeHash: accepted.intent.routeHash,
        content: JSON.stringify(publicInput),
        providerId: "codex",
        providerSessionId: null,
        model: "real-entry-model",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        clientLanguage: "ru",
        deliveryMode: "queue",
        state: "waiting",
      });
      expect(JSON.parse(accepted.queuedMessage.waitingOn!)).toEqual({
        kind: "team-preparing",
        intentId: accepted.intent.id,
      });
      expect(accepted.mutation).toMatchObject({
        operation,
        threadId: data.origin.id,
        teamIntentId: accepted.intent.id,
        nativeRequestId: null,
        queuedMessageId: accepted.queuedMessage.id,
        scopeKey:
          operation === "create"
            ? "project:" + PERSONAL_PROJECT_ID
            : "thread:" + data.origin.id,
      });
      expect(
        data.db
          .select()
          .from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, accepted.queuedMessage.id))
          .get(),
      ).toMatchObject({
        targetKind: "team",
        teamIntentId: accepted.intent.id,
        state: "queued",
        originalRequestId: null,
        requestId: null,
        providerId: null,
        providerSessionId: null,
        turnId: null,
      });
    }
    expect(data.db.select().from(agentTeamRequests).all()).toEqual([]);
    expect(data.db.select().from(threadTurnRequests).all()).toEqual([]);
    expect(data.db.select().from(events).all()).toEqual([]);
  });

  it("replays before changed binding, revoked account, archived origin and supplied route", () => {
    const data = fixture();
    const args = command(data);
    const first = requireCreated(capture(data, args));
    data.db.delete(projectAgentTeamBindings).run();
    data.db.update(agentTeams).set({ archivedAt: 2100 }).run();
    data.db.update(providerAccountBindings).set({ revokedAt: 2100 }).run();
    data.db
      .update(threads)
      .set({ archivedAt: 2100 })
      .where(eq(threads.id, data.origin.id))
      .run();
    const replay = data.db.transaction((tx) =>
      Reflect.apply(captureAgentTeamChatIntentInTransaction, undefined, [
        tx,
        { ...args, route: null, now: -1 },
      ]),
    );
    expect(replay).toMatchObject({
      kind: "replayed",
      mutation: first.mutation,
      intent: first.intent,
      queuedMessage: first.queuedMessage,
    });
    expect(getAgentTeamChatCaptureReplay(data.db, args)?.intent?.id).toBe(
      first.intent.id,
    );
    expect(data.db.select().from(agentTeamChatIntents).all()).toHaveLength(1);
    expect(data.db.select().from(queuedThreadMessages).all()).toHaveLength(1);
  });

  it("rejects changed source fields under the same mutation before route lookup", () => {
    const data = fixture();
    const args = command(data);
    capture(data, args);
    data.db.delete(projectAgentTeamBindings).run();
    const changes: Partial<CaptureArgs["source"]>[] = [
      { input: [{ type: "text", text: "Changed request", mentions: [] }] },
      { sendAt: 9000 },
      { deliveryMode: "steer" },
      { serviceTier: "fast" },
      { clientLanguage: "en" },
      { permissionCeiling: "auto" },
      { dependsOnQueuedMessageIds: ["different_dependency"] },
      {
        requestedEnvironmentIntent: {
          type: "reuse",
          environmentId: "environment",
        },
      },
    ];
    for (const change of changes)
      expect(() =>
        capture(data, { ...args, source: { ...args.source, ...change } }),
      ).toThrow("The thread message mutation identity has already been used");
    expect(data.db.select().from(agentTeamChatIntents).all()).toHaveLength(1);
    expect(data.db.select().from(queuedThreadMessages).all()).toHaveLength(1);
  });

  it("keeps create identity independent of a retry's newly allocated origin", () => {
    const data = fixture();
    const args = command(data, "create");
    const first = requireCreated(capture(data, args));
    const another = createThread(data.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      providerId: "codex",
      status: "idle",
    });
    expect(
      capture(data, { ...args, originThreadId: another.id }),
    ).toMatchObject({
      kind: "replayed",
      intent: { originThreadId: data.origin.id },
      mutation: first.mutation,
    });
    expect(data.db.select().from(agentTeamChatIntents).all()).toHaveLength(1);
    expect(() =>
      capture(data, {
        ...args,
        identity: { operation: "send", clientMutationId: "different_mutation" },
      }),
    ).toThrow("The team chat message identity has already been used");
  });

  it("does not recreate a removed queue or a hard-purged accepted origin", () => {
    const data = fixture();
    const args = command(data, "create");
    const first = requireCreated(capture(data, args));
    data.db
      .delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, first.queuedMessage.id))
      .run();
    expect(capture(data, args)).toMatchObject({
      kind: "replayed",
      intent: { id: first.intent.id },
      queuedMessage: null,
    });
    expect(data.db.select().from(queuedThreadMessages).all()).toEqual([]);
    expect(deleteThread(data.db, noopNotifier, data.origin.id)).toBe(true);
    expect(() => capture(data, args)).toThrow(
      "The accepted team chat intent is no longer available",
    );
    expect(data.db.select().from(threadMessageMutations).all()).toEqual([
      first.mutation,
    ]);
    expect(data.db.select().from(agentTeamChatIntents).all()).toEqual([]);
  });

  it("treats a present provider receipt as replay rather than missing team routing", () => {
    const data = fixture();
    const args = command(data, "create");
    const first = requireCreated(capture(data, args));
    data.db
      .update(threadMessageMutations)
      .set({ targetKind: "provider", teamIntentId: null })
      .run();
    const before = data.db.select().from(threadMessageMutations).all();
    data.db.delete(projectAgentTeamBindings).run();
    expect(capture(data, args)).toMatchObject({
      kind: "replayed",
      intent: null,
      queuedMessage: null,
      mutation: { targetKind: "provider", threadId: data.origin.id },
    });
    expect(data.db.select().from(agentTeamChatIntents).all()).toHaveLength(1);
    expect(data.db.select().from(queuedThreadMessages).all()).toHaveLength(1);
    expect(data.db.select().from(threadMessageMutations).all()).toEqual(before);
    expect(first.intent.id).toBe(
      getAgentTeamChatIntent(data.db, first.intent.id)?.id,
    );
  });

  it("rejects stale fresh snapshots, account revocation and lower permission ceilings", () => {
    for (const failure of [
      "definition",
      "binding",
      "account",
      "permission",
    ] as const) {
      const data = fixture();
      const args = command(data);
      if (failure === "definition")
        args.route = {
          ...args.route,
          snapshot: {
            ...data.definition,
            name: "Unattached supplied definition",
          },
        };
      if (failure === "binding") data.db.delete(projectAgentTeamBindings).run();
      if (failure === "account")
        data.db.update(providerAccountBindings).set({ revokedAt: 2100 }).run();
      if (failure === "permission") args.source.permissionCeiling = "auto";
      expect(() => capture(data, args)).toThrow();
      assertNothingCaptured(data.db);
      expect(data.db.select().from(queuedThreadMessages).all()).toEqual([]);
    }
  });

  it("excludes actual managed execution threads from project-team capture", () => {
    const data = fixture();
    const accepted = data.db.transaction((tx) =>
      acceptAgentTeamRequestInTransaction(tx, {
        projectId: PERSONAL_PROJECT_ID,
        originThreadId: data.origin.id,
        originRequestId: "existing_team_origin",
        idempotencyKey: "existing_team_origin",
        input: publicInput,
        executionInput: publicInput,
        permissionCeiling: "full",
      }),
    );
    const managed = createThread(data.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "environment",
      providerId: "codex",
      parentThreadId: data.origin.id,
      status: "pending",
    });
    data.db.transaction((tx) =>
      enqueueAgentTeamTaskInTransaction(tx, {
        taskId: accepted.task.id,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId: managed.id,
      }),
    );
    const before = data.db.select().from(queuedThreadMessages).all();
    expect(() =>
      capture(data, { ...command(data), originThreadId: managed.id }),
    ).toThrow("Managed executions cannot capture project team input");
    assertNothingCaptured(data.db);
    expect(data.db.select().from(queuedThreadMessages).all()).toEqual(before);
  });

  it("pins canonical cross-project source without copying or acquiring target ownership", () => {
    const data = fixture();
    const other = createProject(data.db, noopNotifier, {
      name: "source",
      source: {
        type: "local_path",
        hostId: "host",
        path: "/tmp/team-capture-source",
      },
    }).project;
    recordProjectAttachment(data.db, {
      projectId: other.id,
      storedPath: "source.txt",
      originalName: "source.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      createdAt: 1,
      readyAt: 1,
    });
    markBackfillDone(data.db, other.id);
    const args = command(data);
    args.source.input = [
      {
        type: "localFile",
        path: "uploads/../source.txt",
        sourceProjectId: other.id,
      },
      { type: "localFile", path: "source.txt", sourceProjectId: other.id },
    ];
    const accepted = requireCreated(capture(data, args));
    expect(
      data.db.select().from(agentTeamChatSourceAttachmentRefs).all(),
    ).toEqual([
      {
        intentId: accepted.intent.id,
        sourceProjectId: other.id,
        storedPath: "source.txt",
      },
    ]);
    expect(accepted.intent.sourceInput).toEqual(args.source.input);
    expect(data.db.select().from(projectAttachmentThreads).all()).toEqual([]);
    expect(
      data.db
        .select()
        .from(projectAttachments)
        .where(eq(projectAttachments.projectId, PERSONAL_PROJECT_ID))
        .all(),
    ).toEqual([]);
    expect(
      claimProjectAttachments(
        data.db,
        other.id,
        PROJECT_ATTACHMENT_GRACE_MS + 10_000,
      ),
    ).toEqual([]);
  });

  it("permits legacy uninventoried refs only before backfill is done", () => {
    const legacy = fixture();
    legacy.db
      .delete(projectAttachmentBackfills)
      .where(eq(projectAttachmentBackfills.projectId, PERSONAL_PROJECT_ID))
      .run();
    const args = command(legacy);
    args.source.input = [{ type: "localImage", path: "legacy/image.png" }];
    const accepted = requireCreated(capture(legacy, args));
    expect(
      legacy.db.select().from(agentTeamChatSourceAttachmentRefs).all(),
    ).toEqual([
      {
        intentId: accepted.intent.id,
        sourceProjectId: PERSONAL_PROJECT_ID,
        storedPath: "legacy/image.png",
      },
    ]);
    const done = fixture();
    markBackfillDone(done.db, PERSONAL_PROJECT_ID);
    expect(() =>
      capture(done, { ...command(done), source: args.source }),
    ).toThrow("A team chat source attachment is unavailable");
    assertNothingCaptured(done.db);
  });

  it("rejects unready, deletion-claimed and inaccessible uploaded source before pinning", () => {
    for (const failure of ["unready", "claimed", "deleted-project"] as const) {
      const data = fixture();
      const other = createProject(data.db, noopNotifier, {
        name: "source",
        source: {
          type: "local_path",
          hostId: "host",
          path: "/tmp/team-capture-invalid-source",
        },
      }).project;
      const file = recordProjectAttachment(data.db, {
        projectId: other.id,
        storedPath: "source.txt",
        originalName: "source.txt",
        mimeType: "text/plain",
        sizeBytes: 4,
        createdAt: 1,
        readyAt: failure === "unready" ? null : 1,
      });
      if (failure === "claimed")
        data.db
          .update(projectAttachments)
          .set({ deletionClaimedAt: 1000 })
          .where(eq(projectAttachments.id, file.id))
          .run();
      if (failure === "deleted-project")
        data.db
          .update(projects)
          .set({ deletedAt: 1000 })
          .where(eq(projects.id, other.id))
          .run();
      const args = command(data);
      args.source.input = [
        { type: "localFile", path: "source.txt", sourceProjectId: other.id },
      ];
      expect(() => capture(data, args)).toThrow();
      assertNothingCaptured(data.db);
      expect(data.db.select().from(queuedThreadMessages).all()).toEqual([]);
    }
  });

  it("validates runtime file host and project provenance without async reads", () => {
    const valid = fixture();
    const args = command(valid);
    args.source.input = [
      { type: "localFile", path: "/workspace/a.txt", hostId: "host" },
    ];
    requireCreated(capture(valid, args));
    expect(
      valid.db.select().from(agentTeamChatSourceAttachmentRefs).all(),
    ).toEqual([]);
    for (const input of [
      { type: "localFile", path: "/workspace/a.txt", hostId: "other_host" },
      {
        type: "localFile",
        path: "/workspace/a.txt",
        sourceProjectId: PERSONAL_PROJECT_ID,
      },
      { type: "localFile", path: "upload.txt", hostId: "host" },
      { type: "localFile", path: "../escape.txt" },
    ] satisfies AgentTeamChatVisiblePromptInput[]) {
      const data = fixture();
      const rejected = command(data);
      rejected.source.input = [input];
      expect(() => capture(data, rejected)).toThrow();
      assertNothingCaptured(data.db);
    }
  });

  it("rolls back intent, pins, queue and receipt when dependency validation fails", () => {
    const data = fixture();
    recordProjectAttachment(data.db, {
      projectId: PERSONAL_PROJECT_ID,
      storedPath: "source.txt",
      originalName: "source.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      createdAt: 1,
      readyAt: 1,
    });
    const args = command(data);
    args.source.input = [{ type: "localFile", path: "source.txt" }];
    args.source.dependsOnQueuedMessageIds = ["missing_dependency"];
    expect(() => capture(data, args)).toThrow();
    assertNothingCaptured(data.db);
    expect(data.db.select().from(queuedThreadMessages).all()).toEqual([]);
    expect(data.db.select().from(queuedTaskRuns).all()).toEqual([]);
    expect(data.db.select().from(projectAttachmentThreads).all()).toEqual([]);
  });

  it("keeps source preparation as a hard claim gate while preserving scheduled time", () => {
    const data = fixture();
    const args = command(data);
    const future = Date.now() + 60_000;
    args.source.sendAt = future;
    const accepted = requireCreated(capture(data, args));
    expect(accepted.queuedMessage).toMatchObject({
      state: "scheduled",
      sendAt: future,
    });
    expect(
      claimQueuedThreadMessageGroup(
        data.db,
        noopNotifier,
        accepted.queuedMessage.id,
        { kind: "explicit-send" },
      ),
    ).toBeNull();
    expect(
      claimQueuedThreadMessageGroup(
        data.db,
        noopNotifier,
        accepted.queuedMessage.id,
        {
          kind: "automatic",
          isGroupEligible: () => true,
          retryingFailure: false,
        },
      ),
    ).toBeNull();
    expect(
      claimNextQueuedThreadMessageGroup(
        data.db,
        noopNotifier,
        data.origin.id,
        () => true,
      ),
    ).toBeNull();
    const intent = prepared(data, accepted);
    expect(
      data.db.transaction((tx) =>
        finishAgentTeamChatQueuePreparationInTransaction(tx, intent),
      ),
    ).toBe(true);
    const row = getQueuedThreadMessage(data.db, accepted.queuedMessage.id);
    expect(row).toMatchObject({
      state: "scheduled",
      sendAt: future,
      targetKind: "team",
    });
    expect(JSON.parse(row!.waitingOn!)).toEqual({ kind: "time" });
    expect(
      getAgentTeamChatIntent(data.db, accepted.intent.id)?.sourceInput,
    ).toEqual(publicInput);
  });

  it("never admits a captured team dependency receipt to a native turn", () => {
    const data = fixture();
    const accepted = requireCreated(capture(data));
    const before = data.db.select().from(queuedTaskRuns).all();
    expect(() =>
      data.db.transaction((tx) =>
        recordQueuedTaskRunsAdmittedInTransaction(tx, {
          queuedMessages: [accepted.queuedMessage],
          requestId: encodeClientTurnRequestIdNumber({ value: 30 }),
          source: { providerId: "codex", providerSessionId: null },
          threadId: data.origin.id,
        }),
      ),
    ).toThrow(
      "A team queue request cannot be admitted to a native provider turn",
    );
    expect(data.db.select().from(queuedTaskRuns).all()).toEqual(before);
    expect(data.db.select().from(threadTurnRequests).all()).toEqual([]);
    expect(data.db.select().from(events).all()).toEqual([]);
  });

  it("refuses grouping independently frozen routes even when native entry tuples match", () => {
    const data = fixture();
    const first = requireCreated(capture(data));
    const changed = agentTeamDefinitionSchema.parse({
      ...data.definition,
      revision: 2,
      instructions: { rules: "A different frozen policy", revision: 1 },
    });
    saveAgentTeamDefinition(data.db, {
      definition: changed,
      expectedRevision: 1,
    });
    const next = command(data, "send", "two");
    next.route = { ...data.route, snapshot: changed };
    const second = requireCreated(capture(data, next));
    expect(first.intent.routeHash).not.toBe(second.intent.routeHash);
    expect(first.queuedMessage.model).toBe(second.queuedMessage.model);
    expect(
      setQueuedThreadMessageGroupBoundary({
        db: data.db,
        notifier: noopNotifier,
        threadId: data.origin.id,
        expectedGroupedPrefixQueuedMessageIds: [
          first.queuedMessage.id,
          second.queuedMessage.id,
        ],
        groupBoundaryQueuedMessageId: second.queuedMessage.id,
      }).kind,
    ).toBe("invalid_execution_options");
    expect(
      getQueuedThreadMessage(data.db, first.queuedMessage.id)?.groupWithNext,
    ).toBe(false);
  });

  it("rejects malformed target combinations and private source at the boundary", () => {
    const data = fixture();
    const accepted = requireCreated(capture(data));
    for (const patch of [
      { targetKind: "provider" },
      { routeHash: null },
      { providerSessionId: "fake_origin_session" },
      { payloadKind: "retry" },
    ] satisfies Partial<typeof queuedThreadMessages.$inferInsert>[]) {
      expect(() =>
        data.db
          .update(queuedThreadMessages)
          .set(patch)
          .where(eq(queuedThreadMessages.id, accepted.queuedMessage.id))
          .run(),
      ).toThrow();
    }
    const rejected = fixture();
    const args = command(rejected);
    const privateInput: PromptInput[] = [
      {
        type: "text",
        text: "Private context cannot become source",
        mentions: [],
        visibility: "agent-only",
      },
    ];
    args.source.input = privateInput;
    expect(() => capture(rejected, args)).toThrow(
      "Invalid team chat capture source",
    );
    assertNothingCaptured(rejected.db);
    const tooManyDependencies = command(rejected);
    tooManyDependencies.source.dependsOnQueuedMessageIds = Array.from(
      { length: 17 },
      (_, index) => "dependency_" + index,
    );
    expect(() => capture(rejected, tooManyDependencies)).toThrow(
      "Invalid team chat capture dependencies",
    );
    assertNothingCaptured(rejected.db);
    const oversized = command(rejected);
    oversized.source.input = Array.from({ length: 129 }, () => ({
      type: "text",
      text: "x",
      mentions: [],
    }));
    expect(() => capture(rejected, oversized)).toThrow(
      "Invalid team chat capture source",
    );
    assertNothingCaptured(rejected.db);
  });

  it("freezes unplaced existing-host environment intent and rejects invented placement", () => {
    const data = fixture(false);
    const args = command(data, "create");
    const environment: CaptureArgs["route"]["originEnvironmentIntent"] = {
      type: "provider",
      environmentProviderId: "local-environment",
      machine: { type: "existing", hostId: "host" },
      inputs: null,
      selectionResolved: true,
    };
    args.route = { ...data.route, originEnvironmentIntent: environment };
    args.source.requestedEnvironmentIntent = environment;
    expect(
      requireCreated(capture(data, args)).intent.originEnvironmentIntent,
    ).toEqual(environment);
    const placed = fixture();
    const rejected = command(placed);
    rejected.route = { ...placed.route, originEnvironmentIntent: environment };
    expect(() => capture(placed, rejected)).toThrow(
      "The team chat origin placement changed",
    );
    assertNothingCaptured(placed.db);
    const unplaced = fixture(false);
    const newMachine = command(unplaced);
    newMachine.route = {
      ...unplaced.route,
      originEnvironmentIntent: {
        type: "provider",
        environmentProviderId: "local-environment",
        machine: {
          type: "new",
          machineProviderId: "new-machine",
          inputs: null,
        },
        inputs: null,
        selectionResolved: true,
      },
    };
    expect(() => capture(unplaced, newMachine)).toThrow(
      "Team chat capture requires an existing reserved host",
    );
    assertNothingCaptured(unplaced.db);
    const mismatch = fixture();
    const mismatched = command(mismatch);
    mismatched.source.requestedEnvironmentIntent = {
      type: "reuse",
      environmentId: "different_environment",
    };
    expect(() => capture(mismatch, mismatched)).toThrow(
      "The requested environment differs from the frozen route",
    );
    assertNothingCaptured(mismatch.db);
  });

  it("reopens and replays the same captured identity without appending another queue row", async () => {
    const data = fixture();
    const args = command(data);
    const accepted = requireCreated(capture(data, args));
    const directory = mkdtempSync(join(tmpdir(), "team-chat-capture-"));
    directories.push(directory);
    const path = join(directory, "captured.sqlite");
    await data.db.$client.backup(path);
    const db = createConnection(path);
    opened.push(db);
    const reopened = { ...data, db };
    db.delete(projectAgentTeamBindings).run();
    expect(capture(reopened, args)).toMatchObject({
      kind: "replayed",
      intent: accepted.intent,
      mutation: accepted.mutation,
      queuedMessage: accepted.queuedMessage,
    });
    expect(db.select().from(agentTeamChatIntents).all()).toHaveLength(1);
    expect(db.select().from(queuedThreadMessages).all()).toHaveLength(1);
    expect(db.$client.pragma("foreign_key_check")).toEqual([]);
  });
});
