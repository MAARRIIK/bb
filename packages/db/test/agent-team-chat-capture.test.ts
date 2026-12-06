import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate as drizzleMigrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  clientTurnRequestIdSchema,
  jsonObjectSchema,
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
  type AgentTeamChatVisiblePromptInput,
  type PromptInput,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import {
  acceptAgentTeamRequestInTransaction,
  setStartingThreadProvisioningStartupContext,
  bindAgentTeamChatOriginEnvironmentInTransaction,
  materializeFrozenAgentTeamChatRequestInTransaction,
  getPublicThreadMessageMutationReplay,
  reserveProviderThreadMessageMutationInTransaction,
  bindProviderThreadMessageMutationThreadInTransaction,
  assertProviderThreadMessageMutationClaimInTransaction,
  commitProviderThreadMessageMutationInTransaction,
  commitProviderThreadCreatedMutationInTransaction,
  markProviderThreadMessageMutationUncertainInTransaction,
  createQueuedThreadMessageInTransaction,
  appendStoredThreadEventInTransaction,
  type DbTransaction,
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
  migrate,
  getThreadMessageMutationReplay,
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

  it("keeps the published capture hash when no full request identity was supplied", () => {
    const data = fixture();
    const accepted = requireCreated(capture(data, command(data, "create")));
    expect(accepted.mutation.mutationHash).toBe(
      "181e71b44ba27b3485081242657b328808b032d84d535aae6e65894872d0e68d",
    );
  });

  it("includes create metadata in stable request replay before current route resolution", () => {
    const data = fixture();
    const args = {
      ...command(data, "create"),
      requestIdentity: { title: "Release plan", sectionId: null, pinned: true },
    };
    const accepted = requireCreated(capture(data, args));
    data.db.delete(projectAgentTeamBindings).run();
    expect(
      getAgentTeamChatCaptureReplay(data.db, {
        ...args,
        originThreadId: "not_allocated",
        requestIdentity: {
          pinned: true,
          sectionId: null,
          title: "Release plan",
        },
      }),
    ).toMatchObject({ kind: "replayed", mutation: accepted.mutation });
    for (const requestIdentity of [
      { title: "Changed title", sectionId: null, pinned: true },
      { title: "Release plan", sectionId: "new-section", pinned: true },
      { title: "Release plan", sectionId: null, pinned: false },
    ]) {
      expect(() =>
        getAgentTeamChatCaptureReplay(data.db, { ...args, requestIdentity }),
      ).toThrow("The thread message mutation identity has already been used");
    }
    expect(data.db.select().from(agentTeamChatIntents).all()).toHaveLength(1);
    expect(data.db.select().from(queuedThreadMessages).all()).toHaveLength(1);
  });

  it("rejects malformed full request identity before accepting a team mutation", () => {
    const data = fixture();
    expect(() =>
      capture(data, {
        ...command(data),
        requestIdentity: { title: Number.NaN },
      }),
    ).toThrow("Invalid team chat request identity");
    expect(data.db.select().from(threadMessageMutations).all()).toEqual([]);
    expect(data.db.select().from(agentTeamChatIntents).all()).toEqual([]);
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
    expect(() => capture(data, args)).toThrow(
      "startup operation is unavailable",
    );
    assertNothingCaptured(data.db);
    data.db
      .update(threads)
      .set({
        status: "starting",
        startupContext: JSON.stringify({
          kind: "provisioning",
          request: { environmentIntent: environment },
          state: { provisioningId: "unplaced_capture", environmentId: null },
        }),
      })
      .where(eq(threads.id, data.origin.id))
      .run();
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

function publicIdentity(
  data: Fixture,
  operation: "create" | "send" | "queue-create" = "send",
  suffix = "public",
) {
  return {
    operation,
    projectId: PERSONAL_PROJECT_ID,
    ...(operation === "create" ? {} : { originThreadId: data.origin.id }),
    clientMutationId: "public_mutation_" + suffix,
    clientMessageId: "public_message_" + suffix,
    requestIdentity: {
      input: publicInput,
      title: "Original title",
      sectionId: null,
      pinned: false,
    },
  };
}
function reserveProvider(
  data: Fixture,
  operation: "create" | "send" | "queue-create" = "send",
  suffix = "provider",
) {
  const identity = publicIdentity(data, operation, suffix);
  const reserved = data.db.transaction(
    (tx) =>
      reserveProviderThreadMessageMutationInTransaction(tx, {
        ...identity,
        now: 3000,
        leaseUntil: 9000,
      }),
    { behavior: "immediate" },
  );
  if (reserved.kind !== "reserved")
    throw new Error("Expected reservation winner");
  return { identity, ...reserved };
}
function nativeRequested(
  tx: DbTransaction,
  data: Fixture,
  requestId: string,
  providerId = "codex",
) {
  appendStoredThreadEventInTransaction(tx, {
    threadId: data.origin.id,
    type: "client/turn/requested",
    scope: { kind: "thread" },
    data: {
      direction: "outbound",
      requestId: clientTurnRequestIdSchema.parse(requestId),
      source: "tell",
      initiator: "user",
      senderThreadId: null,
      input: publicInput,
      target: { kind: "new-turn" },
      request: { method: "turn/start", params: {} },
      execution: {
        model: "real-entry-model",
        serviceTier: "default",
        reasoningLevel: "medium",
        permissionMode: "full",
        source: "client/turn/requested",
      },
    },
  });
  if (providerId !== "codex")
    tx.update(events)
      .set({ providerId })
      .where(eq(events.threadId, data.origin.id))
      .run();
}

describe("public mutation identity and provider reservation admission", () => {
  it("replays a full public create before allocation and ignores changed resolved defaults", () => {
    const data = fixture();
    const identity = publicIdentity(data, "create");
    const args = {
      ...command(data, "create"),
      clientMessageId: identity.clientMessageId,
      identity: {
        operation: identity.operation,
        clientMutationId: identity.clientMutationId,
      },
      requestIdentity: identity.requestIdentity,
    };
    const accepted = requireCreated(capture(data, args));
    data.db.delete(projectAgentTeamBindings).run();
    const changed = {
      ...args,
      source: {
        ...args.source,
        serviceTier: "",
        clientLanguage: "en" as const,
        input: [
          {
            type: "text" as const,
            text: "Different resolved defaults",
            mentions: [],
          },
        ],
      },
    };
    expect(capture(data, changed)).toMatchObject({
      kind: "replayed",
      mutation: accepted.mutation,
    });
    expect(
      getPublicThreadMessageMutationReplay(data.db, { ...identity, now: 4000 }),
    ).toMatchObject({ kind: "replayed", mutation: accepted.mutation });
    for (const body of [
      { ...identity.requestIdentity, title: "Different" },
      { ...identity.requestIdentity, sectionId: "new" },
      { ...identity.requestIdentity, pinned: true },
      {
        ...identity.requestIdentity,
        input: [{ type: "text", text: "Changed raw body", mentions: [] }],
      },
    ])
      expect(() =>
        getPublicThreadMessageMutationReplay(data.db, {
          ...identity,
          requestIdentity: body,
          now: 4000,
        }),
      ).toThrow("identity has already been used");
  });

  it("admits one provider owner, never takes over expiry, and fences a late creator", () => {
    const data = fixture();
    const reserved = reserveProvider(data, "create");
    expect(reserved.mutation.threadId).toMatch(/^thr_/);
    expect(
      getPublicThreadMessageMutationReplay(data.db, {
        ...reserved.identity,
        now: 4000,
      }),
    ).toMatchObject({ kind: "in-flight" });
    expect(
      data.db.transaction((tx) =>
        reserveProviderThreadMessageMutationInTransaction(tx, {
          ...reserved.identity,
          now: 4000,
          leaseUntil: 10000,
        }),
      ),
    ).toMatchObject({ kind: "in-flight" });
    expect(
      data.db.transaction((tx) =>
        reserveProviderThreadMessageMutationInTransaction(tx, {
          ...reserved.identity,
          now: 9000,
          leaseUntil: 15000,
        }),
      ),
    ).toMatchObject({ kind: "uncertain", reason: "expired" });
    const count = data.db.select().from(threads).all().length;
    expect(() =>
      createThread(data.db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
        beforeCommit: ({ tx, threadId }) => {
          bindProviderThreadMessageMutationThreadInTransaction(tx, {
            claim: reserved.claim,
            threadId,
            now: 9001,
          });
        },
      }),
    ).toThrow("uncertain or no longer owned");
    expect(data.db.select().from(threads).all()).toHaveLength(count);
    expect(() =>
      data.db.transaction((tx) =>
        assertProviderThreadMessageMutationClaimInTransaction(tx, {
          claim: reserved.claim,
          now: 9001,
        }),
      ),
    ).toThrow("uncertain or no longer owned");
    expect(data.db.select().from(threadMessageMutations).all()).toHaveLength(1);
  });

  it("binds a real created thread before commit and rejects missing native proof", () => {
    const data = fixture();
    const reserved = reserveProvider(data, "create");
    const created = createThread(data.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      providerId: "codex",
      beforeCommit: ({ tx, threadId }) => {
        bindProviderThreadMessageMutationThreadInTransaction(tx, {
          claim: reserved.claim,
          threadId,
          now: 4000,
        });
      },
    });
    expect(created.id).not.toBe(reserved.mutation.threadId);
    expect(
      getPublicThreadMessageMutationReplay(data.db, {
        ...reserved.identity,
        now: 4001,
      })?.mutation.threadId,
    ).toBe(created.id);
    expect(() =>
      data.db.transaction((tx) =>
        commitProviderThreadMessageMutationInTransaction(tx, {
          claim: reserved.claim,
          nativeRequestId: encodeClientTurnRequestIdNumber({ value: 91 }),
          queuedMessageId: null,
          providerId: "codex",
          now: 4002,
        }),
      ),
    ).toThrow("native request admission is unavailable");
    expect(data.db.select().from(threadTurnRequests).all()).toEqual([]);
    expect(data.db.select().from(events).all()).toEqual([]);
  });

  it("commits an exact canonical native request in its admission transaction and preserves rollback", () => {
    const data = fixture();
    const reserved = reserveProvider(data);
    const requestId = encodeClientTurnRequestIdNumber({ value: 92 });
    expect(() =>
      data.db.transaction((tx) => {
        assertProviderThreadMessageMutationClaimInTransaction(tx, {
          claim: reserved.claim,
          now: 4000,
        });
        nativeRequested(tx, data, requestId);
        commitProviderThreadMessageMutationInTransaction(tx, {
          claim: reserved.claim,
          nativeRequestId: requestId,
          queuedMessageId: null,
          providerId: "codex",
          now: 4000,
        });
        throw new Error("Rollback native admission");
      }),
    ).toThrow("Rollback native admission");
    expect(data.db.select().from(events).all()).toEqual([]);
    expect(
      getPublicThreadMessageMutationReplay(data.db, {
        ...reserved.identity,
        now: 4001,
      }),
    ).toMatchObject({ kind: "in-flight", mutation: { nativeRequestId: null } });
    data.db.transaction((tx) => {
      nativeRequested(tx, data, requestId);
      commitProviderThreadMessageMutationInTransaction(tx, {
        claim: reserved.claim,
        nativeRequestId: requestId,
        queuedMessageId: null,
        providerId: "codex",
        now: 4002,
      });
    });
    data.db.delete(projectAgentTeamBindings).run();
    expect(
      getPublicThreadMessageMutationReplay(data.db, {
        ...reserved.identity,
        now: 20000,
      }),
    ).toMatchObject({
      kind: "replayed",
      mutation: {
        targetKind: "provider",
        reservationState: "committed",
        nativeRequestId: requestId,
      },
    });
    expect(() =>
      data.db.transaction((tx) =>
        assertProviderThreadMessageMutationClaimInTransaction(tx, {
          claim: reserved.claim,
          now: 4003,
        }),
      ),
    ).toThrow("uncertain or no longer owned");
  });

  it("rejects wrong-provider canonical events even when a pending request exists", () => {
    const data = fixture();
    const reserved = reserveProvider(data);
    const requestId = encodeClientTurnRequestIdNumber({ value: 93 });
    data.db.transaction((tx) => {
      nativeRequested(tx, data, requestId, "other-provider");
      tx.insert(threadTurnRequests)
        .values({
          requestId,
          threadId: data.origin.id,
          kind: "new-turn",
          phase: "accepted",
          hostId: "host",
          syncTitle: false,
          sentAt: 4000,
        })
        .run();
    });
    expect(() =>
      data.db.transaction((tx) =>
        commitProviderThreadMessageMutationInTransaction(tx, {
          claim: reserved.claim,
          nativeRequestId: requestId,
          queuedMessageId: null,
          providerId: "codex",
          now: 4001,
        }),
      ),
    ).toThrow("native request admission is unavailable");
    expect(
      data.db.transaction((tx) =>
        markProviderThreadMessageMutationUncertainInTransaction(tx, {
          claim: reserved.claim,
          reason: "failed",
          now: 4002,
        }),
      ),
    ).toBe(true);
    expect(
      getPublicThreadMessageMutationReplay(data.db, {
        ...reserved.identity,
        now: 4003,
      }),
    ).toMatchObject({ kind: "uncertain", reason: "failed" });
  });

  it("commits a durable provider queue without inventing a native request", () => {
    const data = fixture();
    const reserved = reserveProvider(data, "queue-create");
    const queue = data.db.transaction((tx) => {
      assertProviderThreadMessageMutationClaimInTransaction(tx, {
        claim: reserved.claim,
        now: 4000,
      });
      const queue = createQueuedThreadMessageInTransaction(tx, {
        threadId: data.origin.id,
        providerId: "future-provider",
        providerSessionId: null,
        providerSwitchPolicy: "manual",
        dependsOnQueuedMessageIds: [],
        content: publicInput,
        model: "real-entry-model",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        waitingOn: null,
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: null,
      });
      commitProviderThreadMessageMutationInTransaction(tx, {
        claim: reserved.claim,
        nativeRequestId: null,
        queuedMessageId: queue.id,
        providerId: "future-provider",
        now: 4000,
      });
      return queue;
    });
    expect(
      getPublicThreadMessageMutationReplay(data.db, {
        ...reserved.identity,
        now: 20000,
      }),
    ).toMatchObject({
      kind: "replayed",
      mutation: { queuedMessageId: queue.id, nativeRequestId: null },
    });
    expect(data.db.select().from(threadTurnRequests).all()).toEqual([]);
  });

  it("commits only an actually empty create without native work and accepts legacy null receipts", () => {
    const data = fixture();
    const identity = {
      ...publicIdentity(data, "create"),
      requestIdentity: { input: [], originKind: "system" },
    };
    const reserved = data.db.transaction((tx) =>
      reserveProviderThreadMessageMutationInTransaction(tx, {
        ...identity,
        now: 3000,
        leaseUntil: 9000,
      }),
    );
    if (reserved.kind !== "reserved") throw new Error("Expected reservation");
    createThread(data.db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      providerId: "codex",
      beforeCommit: ({ tx, threadId }) => {
        bindProviderThreadMessageMutationThreadInTransaction(tx, {
          claim: reserved.claim,
          threadId,
          now: 4000,
        });
        commitProviderThreadCreatedMutationInTransaction(tx, {
          claim: reserved.claim,
          identity,
          now: 4000,
        });
      },
    });
    expect(
      getPublicThreadMessageMutationReplay(data.db, {
        ...identity,
        now: 20000,
      }),
    ).toMatchObject({
      kind: "replayed",
      mutation: {
        nativeRequestId: null,
        queuedMessageId: null,
        reservationState: "committed",
      },
    });
    data.db
      .update(threadMessageMutations)
      .set({
        reservationState: null,
        reservationClaimToken: null,
        reservationLeaseUntil: null,
        reservationUncertainty: null,
      })
      .run();
    expect(
      getPublicThreadMessageMutationReplay(data.db, {
        ...identity,
        now: 20000,
      }),
    ).toMatchObject({
      kind: "replayed",
      mutation: { reservationState: null, nativeRequestId: null },
    });
  });
  it("rolls back a newly allocated team origin when a provider reservation won the create identity", () => {
    const data = fixture();
    const reserved = reserveProvider(data, "create");
    const count = data.db.select().from(threads).all().length;
    expect(() =>
      createThread(data.db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
        beforeCommit: ({ tx, threadId }) => {
          captureAgentTeamChatIntentInTransaction(tx, {
            ...command(data, "create"),
            originThreadId: threadId,
            identity: {
              operation: "create",
              clientMutationId: reserved.identity.clientMutationId,
            },
            clientMessageId: reserved.identity.clientMessageId,
            requestIdentity: reserved.identity.requestIdentity,
          });
        },
      }),
    ).toThrow("still pending or uncertain");
    expect(data.db.select().from(threads).all()).toHaveLength(count);
    expect(data.db.select().from(agentTeamChatIntents).all()).toEqual([]);
    expect(
      getPublicThreadMessageMutationReplay(data.db, {
        ...reserved.identity,
        now: 4000,
      }),
    ).toMatchObject({ kind: "in-flight" });
  });
});

it("upgrades populated 0186 legacy provider receipts without inventing reservation ownership", () => {
  const directory = mkdtempSync(
    join(tmpdir(), "m3-provider-reservation-upgrade-"),
  );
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
    (entry: { idx: number }) => entry.idx < 187,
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
  const path = join(directory, "legacy.sqlite");
  const old = createConnection(path);
  old.$client.exec(
    "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL)",
  );
  old.$client.pragma("foreign_keys = OFF");
  drizzleMigrate(old, { migrationsFolder: historical });
  old.$client.pragma("foreign_keys = ON");
  old.$client
    .prepare(
      "INSERT INTO thread_message_mutations (scope_key, client_mutation_id, operation, mutation_hash, thread_id, target_kind, client_message_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      "project:" + PERSONAL_PROJECT_ID,
      "legacy_provider",
      "create",
      "e".repeat(64),
      "purged_original_thread",
      "provider",
      "legacy_message",
      1,
    );
  old.$client.close();
  const upgraded = createConnection(path);
  opened.push(upgraded);
  migrate(upgraded);
  const receipt = getThreadMessageMutationReplay(upgraded, {
    scopeKey: "project:" + PERSONAL_PROJECT_ID,
    clientMutationId: "legacy_provider",
    operation: "create",
    mutationHash: "e".repeat(64),
  });
  expect(receipt).toMatchObject({
    mutation: {
      targetKind: "provider",
      threadId: "purged_original_thread",
      mutationHash: "e".repeat(64),
      nativeRequestId: null,
      reservationState: null,
      reservationClaimToken: null,
      reservationLeaseUntil: null,
      reservationUncertainty: null,
    },
    intent: null,
  });
  expect(upgraded.$client.pragma("foreign_key_check")).toEqual([]);
});

function providerPlacementFixture(withStartup = true) {
  const data = fixture(false);
  const raw = {
    type: "provider" as const,
    environmentProviderId: "workspace-provider",
    machine: { type: "existing" as const, hostId: "host" },
    inputs: { folder: "raw-user-path" },
    selectionResolved: false,
  };
  const normalized = {
    ...raw,
    inputs: { folder: "/normalized/workspace" },
    selectionResolved: true,
  };
  const context = (
    environmentId: string | null,
    resolved = false,
    provisioningId = "startup_188",
  ) =>
    JSON.stringify({
      kind: "provisioning",
      request: {
        clientRequestId: encodeClientTurnRequestIdNumber({ value: 188 }),
        environmentIntent: resolved ? normalized : raw,
        execution: null,
        fork: null,
        input: [],
        titleProvided: true,
        seedWithoutRun: true,
        initiator: "user",
      },
      state: {
        environmentId,
        provisionEventSequence: null,
        provisioningId,
        workspaceReadyEventSequence: null,
      },
    });
  data.db
    .update(threads)
    .set({
      status: "starting",
      startupContext: withStartup ? context(null) : null,
    })
    .where(eq(threads.id, data.origin.id))
    .run();
  const args = command(data);
  args.route = { ...data.route, originEnvironmentIntent: raw };
  args.source.requestedEnvironmentIntent = raw;
  const accepted = requireCreated(capture(data, args));
  prepared(data, accepted);
  data.db
    .update(environments)
    .set({
      environmentProviderId: raw.environmentProviderId,
      environmentProviderSelection: {
        machine: raw.machine,
        inputs: normalized.inputs,
      },
    })
    .where(eq(environments.id, "environment"))
    .run();
  return { ...data, raw, normalized, context, accepted };
}

describe("durable project detachment and team provider environment ownership", () => {
  it("retains a detached binding revision and rejects attach-detach ABA without changing captured replay", () => {
    const data = fixture();
    const accepted = requireCreated(capture(data));
    expect(
      setProjectAgentTeam(data.db, {
        projectId: PERSONAL_PROJECT_ID,
        teamId: null,
        expectedRevision: 1,
      }),
    ).toMatchObject({ teamId: null, revision: 2 });
    expect(() => capture(data, command(data, "send", "detached"))).toThrow(
      "attached team changed",
    );
    expect(capture(data)).toMatchObject({
      kind: "replayed",
      mutation: accepted.mutation,
    });
    expect(
      setProjectAgentTeam(data.db, {
        projectId: PERSONAL_PROJECT_ID,
        teamId: data.definition.id,
        expectedRevision: 2,
      }),
    ).toMatchObject({ teamId: data.definition.id, revision: 3 });
    expect(() =>
      setProjectAgentTeam(data.db, {
        projectId: PERSONAL_PROJECT_ID,
        teamId: null,
        expectedRevision: 1,
      }),
    ).toThrow("binding changed");
  });

  it("binds a transformed raw provider selection only from its exact normalized persisted startup", () => {
    const data = providerPlacementFixture();
    const before = getAgentTeamChatIntent(data.db, data.accepted.intent.id)!;
    expect(before).toMatchObject({
      originProvisioningId: "startup_188",
      resolvedOriginEnvironmentId: null,
    });
    data.db.transaction((tx) => {
      tx.update(threads)
        .set({ environmentId: "environment" })
        .where(eq(threads.id, data.origin.id))
        .run();
      expect(
        setStartingThreadProvisioningStartupContext(tx, {
          threadId: data.origin.id,
          provisioningId: "startup_188",
          replace: false,
          startupContext: data.context("environment", true),
        }),
      ).toBe(true);
    });
    const bound = getAgentTeamChatIntent(data.db, data.accepted.intent.id)!;
    expect(bound).toMatchObject({
      originProvisioningId: "startup_188",
      resolvedOriginEnvironmentId: "environment",
      sourceHash: before.sourceHash,
      routeHash: before.routeHash,
      originEnvironmentIntent: data.raw,
    });
    data.db
      .update(threads)
      .set({ startupContext: null, status: "idle" })
      .where(eq(threads.id, data.origin.id))
      .run();
    expect(
      data.db.transaction((tx) =>
        materializeFrozenAgentTeamChatRequestInTransaction(tx, {
          launchId: "pinned_launch",
          intentIds: [bound.id],
          originEnvironmentId: "environment",
          now: Date.now(),
        }),
      ).request.originEnvironmentId,
    ).toBe("environment");
  });

  it("rolls back environment attachment and startup writes for another provisioning operation or provider", () => {
    for (const mismatch of ["provisioning", "provider", "selection"] as const) {
      const data = providerPlacementFixture();
      if (mismatch === "provider")
        data.db
          .update(environments)
          .set({ environmentProviderId: "substituted-provider" })
          .run();
      if (mismatch === "selection")
        data.db
          .update(environments)
          .set({
            environmentProviderSelection: {
              machine: data.raw.machine,
              inputs: { folder: "/substituted/path" },
            },
          })
          .run();
      const original = data.db
        .select()
        .from(threads)
        .where(eq(threads.id, data.origin.id))
        .get()!;
      expect(() =>
        data.db.transaction((tx) => {
          tx.update(threads)
            .set({ environmentId: "environment" })
            .where(eq(threads.id, data.origin.id))
            .run();
          setStartingThreadProvisioningStartupContext(tx, {
            threadId: data.origin.id,
            provisioningId:
              mismatch === "provisioning" ? "another_startup" : "startup_188",
            replace: true,
            startupContext: data.context(
              "environment",
              true,
              mismatch === "provisioning" ? "another_startup" : "startup_188",
            ),
          });
        }),
      ).toThrow();
      expect(
        data.db
          .select()
          .from(threads)
          .where(eq(threads.id, data.origin.id))
          .get(),
      ).toMatchObject({
        environmentId: null,
        startupContext: original.startupContext,
      });
      expect(
        getAgentTeamChatIntent(data.db, data.accepted.intent.id)
          ?.resolvedOriginEnvironmentId,
      ).toBeNull();
      expect(data.db.select().from(agentTeamRequests).all()).toEqual([]);
    }
  });

  it("never rebinds an immutable pin and fails closed for legacy provider intents without owned startup", () => {
    const data = providerPlacementFixture();
    data.db.transaction((tx) => {
      tx.update(threads)
        .set({ environmentId: "environment" })
        .where(eq(threads.id, data.origin.id))
        .run();
      setStartingThreadProvisioningStartupContext(tx, {
        threadId: data.origin.id,
        provisioningId: "startup_188",
        replace: false,
        startupContext: data.context("environment", true),
      });
    });
    data.db
      .insert(environments)
      .values({
        id: "another_environment",
        projectId: PERSONAL_PROJECT_ID,
        hostId: "host",
        status: "ready",
        environmentProviderId: data.raw.environmentProviderId,
        environmentProviderSelection: {
          machine: data.raw.machine,
          inputs: data.normalized.inputs,
        },
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
    data.db
      .update(threads)
      .set({ environmentId: "another_environment" })
      .where(eq(threads.id, data.origin.id))
      .run();
    expect(() =>
      data.db.transaction((tx) =>
        bindAgentTeamChatOriginEnvironmentInTransaction(tx, {
          intentId: data.accepted.intent.id,
          environmentId: "another_environment",
          now: Date.now(),
        }),
      ),
    ).toThrow("cannot be rebound");
    expect(() => providerPlacementFixture(false)).toThrow(
      "startup operation is unavailable",
    );
  });
});

it("upgrades populated 0187 bindings and provider intents without manufacturing environment ownership", () => {
  const data = providerPlacementFixture();
  const original = getAgentTeamChatIntent(data.db, data.accepted.intent.id)!;
  const directory = mkdtempSync(join(tmpdir(), "m3-provider-pin-upgrade-"));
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
    (entry: { idx: number }) => entry.idx < 188,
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
  const path = join(directory, "old187.sqlite");
  const old = createConnection(path);
  old.$client.exec(
    "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL)",
  );
  old.$client.pragma("foreign_keys = OFF");
  drizzleMigrate(old, { migrationsFolder: historical });
  for (const table of [
    "hosts",
    "environments",
    "threads",
    "provider_account_bindings",
    "agent_teams",
    "project_agent_team_bindings",
    "agent_team_chat_intents",
  ]) {
    const columns = old.$client
      .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
      .all()
      .map((column) => column.name);
    const rows = data.db.$client.prepare(`SELECT * FROM ${table}`).all();
    const insert = old.$client.prepare(
      `INSERT INTO ${table} (${columns.map((name) => '"' + name + '"').join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    );
    for (const row of rows) {
      const object = jsonObjectSchema.parse(row);
      insert.run(...columns.map((column) => object[column]));
    }
  }
  old.$client.pragma("foreign_keys = ON");
  expect(old.$client.pragma("foreign_key_check")).toEqual([]);
  old.$client.close();
  const upgraded = createConnection(path);
  migrate(upgraded);
  expect(getAgentTeamChatIntent(upgraded, original.id)).toMatchObject({
    sourceHash: original.sourceHash,
    routeHash: original.routeHash,
    snapshot: original.snapshot,
    originProvisioningId: null,
    resolvedOriginEnvironmentId: null,
  });
  expect(() =>
    upgraded.transaction((tx) =>
      materializeFrozenAgentTeamChatRequestInTransaction(tx, {
        launchId: "legacy_unbound_after_188",
        intentIds: [original.id],
        originEnvironmentId: "environment",
        now: Date.now(),
      }),
    ),
  ).toThrow("not durably bound");
  expect(upgraded.select().from(agentTeamRequests).all()).toEqual([]);
  expect(
    setProjectAgentTeam(upgraded, {
      projectId: PERSONAL_PROJECT_ID,
      teamId: null,
      expectedRevision: 1,
    }),
  ).toMatchObject({ teamId: null, revision: 2 });
  expect(upgraded.$client.pragma("foreign_key_check")).toEqual([]);
  upgraded.$client.close();
  const reopened = createConnection(path);
  opened.push(reopened);
  migrate(reopened);
  expect(
    reopened
      .select()
      .from(projectAgentTeamBindings)
      .where(eq(projectAgentTeamBindings.projectId, PERSONAL_PROJECT_ID))
      .get(),
  ).toMatchObject({ teamId: null, revision: 2 });
  expect(
    getAgentTeamChatIntent(reopened, original.id)?.resolvedOriginEnvironmentId,
  ).toBeNull();
  expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
});
