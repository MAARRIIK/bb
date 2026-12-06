import { mkdir, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  type AgentTeamChatVisiblePromptInput,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import {
  agentTeamChatIntents,
  captureProviderAccountBindingInTransaction,
  captureAgentTeamChatIntentInTransaction,
  claimPendingAgentTeamChatPreparationInTransaction,
  createThread,
  environments,
  getAgentTeamChatIntent,
  getProjectAttachment,
  hashAgentTeamChatInput,
  hashAgentTeamChatRoute,
  hosts,
  noopNotifier,
  projects,
  queuedThreadMessages,
  resolveAgentTeamRoleAccountBindings,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threadMessageMutations,
  projectAttachmentThreads,
  projectAttachments,
  threads,
  type DbConnection,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { makeTempDir } from "@bb/test-helpers";
import {
  prepareAgentTeamChatIntent,
  recoverInterruptedAgentTeamChatPreparation,
  retryAgentTeamChatIntentPreparation,
} from "../../src/services/agent-team-chat-preparation.js";
import * as attachments from "../../src/services/projects/attachments.js";
import { resolvePluginMention } from "../../src/services/plugins/plugin-agent-contributions.js";

vi.mock("../../src/services/plugins/plugin-agent-contributions.js", () => ({
  resolvePluginMention: vi.fn(),
}));

const opened: DbConnection[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(resolvePluginMention).mockReset();
  for (const db of opened.splice(0)) db.$client.close();
});

const accountIdentity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "a".repeat(64) },
  account: { id: "workspace", userId: "user" },
};

const sourceInput: AgentTeamChatVisiblePromptInput[] = [
  { type: "text", text: "Public request", mentions: [] },
];
async function fixture(
  source: AgentTeamChatVisiblePromptInput[] = sourceInput,
  sendAt: number | null = null,
  useCapture = false,
) {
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
      hostId: "host",
      projectId: PERSONAL_PROJECT_ID,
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
  const definition = agentTeamDefinitionSchema.parse({
    id: "team",
    name: "Captured team",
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
        model: "captured-model",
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
  const route = {
    projectId: PERSONAL_PROJECT_ID,
    teamId: definition.id,
    teamRevision: definition.revision,
    snapshot: definition,
    roleAccountBindings: resolveAgentTeamRoleAccountBindings(db, {
      definition,
      hostId: "host",
    }),
    originHostId: "host",
    originEnvironmentIntent: { type: "reuse", environmentId: "environment" },
    permissionCeiling: "full",
  } satisfies Parameters<typeof hashAgentTeamChatRoute>[0];
  const hub = { notifyThread: vi.fn() };
  const deps = { db, dataDir: await makeTempDir(), hub };
  if (useCapture) {
    const captured = db.transaction(
      (tx) =>
        captureAgentTeamChatIntentInTransaction(tx, {
          identity: { operation: "send", clientMutationId: "capture_mutation" },
          projectId: PERSONAL_PROJECT_ID,
          originThreadId: origin.id,
          clientMessageId: "captured_message",
          source: {
            input: source,
            deliveryMode: "queue",
            sendAt,
            dependsOnQueuedMessageIds: [],
            clientLanguage: null,
            permissionCeiling: "full",
            serviceTier: "default",
            requestedEnvironmentIntent: null,
          },
          route,
          now: 1000,
        }),
      { behavior: "immediate" },
    );
    if (captured.kind !== "created" || captured.intent === null)
      throw new Error("Expected a fresh captured team intent");
    return {
      db,
      origin,
      binding,
      definition,
      intent: captured.intent,
      mutation: captured.mutation,
      route,
      deps,
    };
  }
  const intent = db
    .insert(agentTeamChatIntents)
    .values({
      ...route,
      id: "intent",
      originThreadId: origin.id,
      clientMessageId: "client_message",
      queuedMessageId: "queued_message",
      sourceInput: source,
      sourceHash: hashAgentTeamChatInput(source),
      routeHash: hashAgentTeamChatRoute(route),
      createdAt: 1000,
      updatedAt: 1000,
    })
    .returning()
    .get();
  db.insert(queuedThreadMessages)
    .values({
      id: intent.queuedMessageId,
      threadId: origin.id,
      targetKind: "team",
      teamIntentId: intent.id,
      routeHash: intent.routeHash,
      content: JSON.stringify(source),
      providerId: "codex",
      providerSessionId: null,
      model: "captured-model",
      reasoningLevel: "medium",
      permissionMode: "full",
      serviceTier: "default",
      state: sendAt === null ? "waiting" : "scheduled",
      sendAt,
      waitingOn: JSON.stringify({
        kind: "team-preparing",
        intentId: intent.id,
      }),
      waitHolder: null,
      sortKey: "a0",
      createdAt: 1000,
      updatedAt: 1000,
    })
    .run();
  const mutation = db
    .insert(threadMessageMutations)
    .values({
      scopeKey: "thread:" + origin.id,
      clientMutationId: "accept_mutation",
      operation: "send",
      mutationHash: createHash("sha256")
        .update(JSON.stringify([source, "auto"]))
        .digest("hex"),
      threadId: origin.id,
      targetKind: "team",
      clientMessageId: intent.clientMessageId,
      queuedMessageId: intent.queuedMessageId,
      teamIntentId: intent.id,
      nativeRequestId: null,
      preparationGeneration: null,
      createdAt: 1000,
    })
    .returning()
    .get();
  return { db, origin, binding, definition, intent, mutation, route, deps };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const mentionInput: AgentTeamChatVisiblePromptInput[] = [
  {
    type: "text",
    text: "@Task",
    mentions: [
      {
        start: 0,
        end: 5,
        resource: {
          kind: "plugin",
          pluginId: "fixture",
          itemId: "task",
          label: "Task",
        },
      },
    ],
  },
];

function claimArgs(data: Fixture, token = "initial_claim") {
  return {
    intentId: data.intent.id,
    expectedGeneration: 0,
    claimToken: token,
    now: 1100,
    leaseUntil: 2100,
  };
}

function queue(data: Fixture) {
  return data.db
    .select()
    .from(queuedThreadMessages)
    .where(eq(queuedThreadMessages.id, data.intent.queuedMessageId))
    .get();
}

function retryArgs(data: Fixture) {
  return {
    intentId: data.intent.id,
    expectedPreparationGeneration: 1,
    claimToken: "retry_claim",
    now: 3100,
    leaseUntil: 4100,
    identity: {
      scopeKey: "thread:" + data.origin.id,
      clientMutationId: "retry_mutation",
      operation: "prepare-retry" as const,
    },
  };
}

function interrupt(data: Fixture) {
  return recoverInterruptedAgentTeamChatPreparation(data.deps, {
    intentId: data.intent.id,
    generation: 1,
    claimToken: "initial_claim",
    now: 2100,
    reason: "uncertain",
  });
}

function pendingMention() {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(resolvePluginMention).mockImplementation(async () => {
    await pending;
    return { ok: true, context: "Private frozen context", images: [] };
  });
  return release;
}

async function seedCrossProjectFile(data: Fixture) {
  data.db
    .insert(projects)
    .values({
      id: "source-project",
      name: "Source",
      kind: "standard",
      sortKey: "source",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  const dir = join(data.deps.dataDir, "attachments", "source-project");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "source.txt"), "Frozen source attachment");
}

const sourceAttachment: AgentTeamChatVisiblePromptInput = {
  type: "localFile",
  path: "source.txt",
  sourceProjectId: "source-project",
};

async function expectNoAttachmentEffects(data: Fixture) {
  expect(
    getProjectAttachment(data.db, "source-project", "source.txt"),
  ).toBeUndefined();
  expect(
    getProjectAttachment(data.db, PERSONAL_PROJECT_ID, "source.txt"),
  ).toBeUndefined();
  await expect(
    stat(
      join(data.deps.dataDir, "attachments", PERSONAL_PROJECT_ID, "source.txt"),
    ),
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(data.db.select().from(projectAttachmentThreads).all()).toEqual([]);
}

describe("durable agent team chat preparation", () => {
  it("prepares an actually captured queue intent with one frozen private input", async () => {
    const data = await fixture(mentionInput, null, true);
    expect(queue(data)).toMatchObject({
      targetKind: "team",
      teamIntentId: data.intent.id,
      waitingOn: JSON.stringify({
        kind: "team-preparing",
        intentId: data.intent.id,
      }),
    });
    expect(resolvePluginMention).not.toHaveBeenCalled();
    const release = pendingMention();
    const running = prepareAgentTeamChatIntent(data.deps, claimArgs(data));
    expect(getAgentTeamChatIntent(data.db, data.intent.id)).toMatchObject({
      sourceInput: mentionInput,
      preparationState: "resolving",
      executionInput: null,
    });
    release();
    expect(await running).toMatchObject({
      kind: "prepared",
      intent: { sourceInput: mentionInput },
    });
    expect(
      getAgentTeamChatIntent(data.db, data.intent.id)?.executionInput,
    ).toContainEqual({
      type: "text",
      text: 'Context for @Task (resolved by plugin "fixture"):\n\nPrivate frozen context',
      mentions: [],
      visibility: "agent-only",
    });
    expect(queue(data)).toMatchObject({
      state: "queued",
      waitingOn: null,
      targetKind: "team",
    });
    expect(resolvePluginMention).toHaveBeenCalledTimes(1);
  });

  it("resolves only the winning claim and returns exact frozen execution on replay", async () => {
    const data = await fixture(mentionInput);
    const release = pendingMention();
    const first = prepareAgentTeamChatIntent(data.deps, claimArgs(data));
    expect(resolvePluginMention).toHaveBeenCalledTimes(1);
    expect(
      getAgentTeamChatIntent(data.db, data.intent.id)?.preparationState,
    ).toBe("resolving");
    expect(
      await prepareAgentTeamChatIntent(
        data.deps,
        claimArgs(data, "duplicate_claim"),
      ),
    ).toMatchObject({ kind: "resolving", generation: 1 });
    release();
    const prepared = await first;
    expect(prepared.kind).toBe("prepared");
    const frozen = getAgentTeamChatIntent(data.db, data.intent.id);
    expect(frozen?.executionInput).toEqual([
      ...mentionInput,
      {
        type: "text",
        text: 'Context for @Task (resolved by plugin "fixture"):\n\nPrivate frozen context',
        mentions: [],
        visibility: "agent-only",
      },
    ]);
    vi.mocked(resolvePluginMention).mockResolvedValue({
      ok: true,
      context: "Changed private context",
      images: [],
    });
    expect(
      await prepareAgentTeamChatIntent(
        data.deps,
        claimArgs(data, "replay_claim"),
      ),
    ).toMatchObject({
      kind: "prepared",
      intent: {
        executionHash: frozen?.executionHash,
        executionInput: frozen?.executionInput,
      },
    });
    expect(resolvePluginMention).toHaveBeenCalledTimes(1);
    expect(data.deps.hub.notifyThread).toHaveBeenCalledTimes(1);
    expect(queue(data)).toMatchObject({
      state: "queued",
      waitingOn: null,
      targetKind: "team",
    });
  });

  it("never reclaims an expired attempt and explicit retry invokes the resolver once", async () => {
    const data = await fixture(mentionInput);
    data.db.transaction((tx) =>
      claimPendingAgentTeamChatPreparationInTransaction(tx, claimArgs(data)),
    );
    expect(
      await prepareAgentTeamChatIntent(data.deps, {
        ...claimArgs(data, "restart_claim"),
        now: 2200,
        leaseUntil: 3200,
      }),
    ).toMatchObject({ kind: "resolving" });
    expect(resolvePluginMention).not.toHaveBeenCalled();
    expect(interrupt(data)).toMatchObject({ kind: "failed", created: true });
    expect(interrupt(data)).toMatchObject({ kind: "failed", created: false });
    const release = pendingMention();
    const retried = retryAgentTeamChatIntentPreparation(
      data.deps,
      retryArgs(data),
    );
    expect(
      await retryAgentTeamChatIntentPreparation(data.deps, retryArgs(data)),
    ).toMatchObject({ kind: "replayed", acceptedGeneration: 2 });
    release();
    expect(await retried).toMatchObject({
      kind: "prepared",
      intent: { preparationGeneration: 2 },
    });
    expect(resolvePluginMention).toHaveBeenCalledTimes(1);
    expect(data.deps.hub.notifyThread).toHaveBeenCalledTimes(2);
  });

  it("fences an old callback after interruption and explicit retry", async () => {
    const data = await fixture(mentionInput);
    const release = pendingMention();
    const first = prepareAgentTeamChatIntent(data.deps, claimArgs(data));
    expect(interrupt(data)).toMatchObject({ kind: "failed" });
    vi.mocked(resolvePluginMention).mockResolvedValue({
      ok: true,
      context: "New attempt context",
      images: [],
    });
    const second = await retryAgentTeamChatIntentPreparation(
      data.deps,
      retryArgs(data),
    );
    expect(second).toMatchObject({ kind: "prepared" });
    release();
    expect(await first).toEqual({ kind: "stale" });
    expect(
      getAgentTeamChatIntent(data.db, data.intent.id)?.executionInput,
    ).toContainEqual({
      type: "text",
      text: 'Context for @Task (resolved by plugin "fixture"):\n\nNew attempt context',
      mentions: [],
      visibility: "agent-only",
    });
  });

  it("does not complete or acquire ownership after cancellation", async () => {
    const data = await fixture(mentionInput);
    const release = pendingMention();
    const running = prepareAgentTeamChatIntent(data.deps, claimArgs(data));
    data.db
      .update(agentTeamChatIntents)
      .set({ state: "cancelled", cancelledReason: "deleted" })
      .where(eq(agentTeamChatIntents.id, data.intent.id))
      .run();
    release();
    expect(await running).toEqual({ kind: "stopped" });
    expect(
      getAgentTeamChatIntent(data.db, data.intent.id)?.executionInput,
    ).toBeNull();
    expect(data.db.select().from(projectAttachmentThreads).all()).toEqual([]);
    expect(data.deps.hub.notifyThread).not.toHaveBeenCalled();
  });

  it.each([
    "cancelled",
    "archived",
    "deleted-project",
    "missing-queue",
  ] as const)(
    "does not start attachment normalization after a suspended mention becomes %s",
    async (change) => {
      const data = await fixture([...mentionInput, sourceAttachment]);
      await seedCrossProjectFile(data);
      const attachmentResolver = vi.spyOn(
        attachments,
        "resolvePromptAttachmentReferences",
      );
      const release = pendingMention();
      const running = prepareAgentTeamChatIntent(data.deps, claimArgs(data));
      if (change === "cancelled") {
        data.db
          .update(agentTeamChatIntents)
          .set({ state: "cancelled", cancelledReason: "deleted" })
          .where(eq(agentTeamChatIntents.id, data.intent.id))
          .run();
      } else if (change === "archived") {
        data.db
          .update(threads)
          .set({ archivedAt: Date.now() })
          .where(eq(threads.id, data.origin.id))
          .run();
      } else if (change === "deleted-project") {
        data.db
          .update(projects)
          .set({ deletedAt: Date.now() })
          .where(eq(projects.id, PERSONAL_PROJECT_ID))
          .run();
      } else {
        data.db
          .delete(queuedThreadMessages)
          .where(eq(queuedThreadMessages.id, data.intent.queuedMessageId))
          .run();
      }
      release();
      expect(await running).toEqual({
        kind: "stopped",
      });
      expect(attachmentResolver).not.toHaveBeenCalled();
      await expectNoAttachmentEffects(data);
      expect(data.deps.hub.notifyThread).not.toHaveBeenCalled();
    },
  );

  it("does not start an old attachment stage while an explicit retry owns a new suspended callback", async () => {
    const data = await fixture([...mentionInput, sourceAttachment]);
    await seedCrossProjectFile(data);
    const attachmentResolver = vi.spyOn(
      attachments,
      "resolvePromptAttachmentReferences",
    );
    const releaseFirst = pendingMention();
    const first = prepareAgentTeamChatIntent(data.deps, claimArgs(data));
    expect(interrupt(data)).toMatchObject({ kind: "failed" });
    const releaseRetry = pendingMention();
    const retry = retryAgentTeamChatIntentPreparation(
      data.deps,
      retryArgs(data),
    );
    releaseFirst();
    expect(await first).toEqual({ kind: "stale" });
    expect(attachmentResolver).not.toHaveBeenCalled();
    await expectNoAttachmentEffects(data);
    expect(data.deps.hub.notifyThread).toHaveBeenCalledTimes(1);
    releaseRetry();
    expect(await retry).toMatchObject({
      kind: "prepared",
      intent: { preparationGeneration: 2 },
    });
    expect(attachmentResolver).toHaveBeenCalledTimes(1);
    expect(data.deps.hub.notifyThread).toHaveBeenCalledTimes(2);
    expect(
      getProjectAttachment(data.db, PERSONAL_PROJECT_ID, "source.txt")?.readyAt,
    ).not.toBeNull();
  });

  it.each(["cancelled", "retried"] as const)(
    "does not start a second plugin callback when the first becomes %s",
    async (change) => {
      const source: AgentTeamChatVisiblePromptInput[] = [
        {
          type: "text",
          text: "@Task @Second",
          mentions: [
            {
              start: 0,
              end: 5,
              resource: {
                kind: "plugin",
                pluginId: "fixture",
                itemId: "task",
                label: "Task",
              },
            },
            {
              start: 6,
              end: 13,
              resource: {
                kind: "plugin",
                pluginId: "fixture",
                itemId: "second",
                label: "Second",
              },
            },
          ],
        },
      ];
      const data = await fixture(source);
      const releaseFirst = pendingMention();
      const first = prepareAgentTeamChatIntent(data.deps, claimArgs(data));
      let retry: ReturnType<typeof retryAgentTeamChatIntentPreparation> | null =
        null;
      let releaseRetry = () => {};
      if (change === "cancelled") {
        data.db
          .update(agentTeamChatIntents)
          .set({ state: "cancelled", cancelledReason: "deleted" })
          .where(eq(agentTeamChatIntents.id, data.intent.id))
          .run();
      } else {
        expect(interrupt(data)).toMatchObject({ kind: "failed" });
        releaseRetry = pendingMention();
        retry = retryAgentTeamChatIntentPreparation(data.deps, retryArgs(data));
      }
      releaseFirst();
      expect(await first).toEqual({
        kind: change === "cancelled" ? "stopped" : "stale",
      });
      expect(
        vi.mocked(resolvePluginMention).mock.calls.map(([args]) => args.itemId),
      ).toEqual(change === "cancelled" ? ["task"] : ["task", "task"]);
      if (retry !== null) {
        releaseRetry();
        expect(await retry).toMatchObject({
          kind: "prepared",
          intent: { preparationGeneration: 2 },
        });
        expect(
          vi
            .mocked(resolvePluginMention)
            .mock.calls.map(([args]) => args.itemId),
        ).toEqual(["task", "task", "second"]);
      }
    },
  );

  it("does not start another attachment copy after cancellation between copied files", async () => {
    const data = await fixture([
      {
        type: "localFile",
        path: "source.txt",
        sourceProjectId: "source-project",
      },
      {
        type: "localFile",
        path: "second.txt",
        sourceProjectId: "source-project",
      },
    ]);
    await seedCrossProjectFile(data);
    await writeFile(
      join(data.deps.dataDir, "attachments", "source-project", "second.txt"),
      "Second source",
    );
    const resolveActualAttachments =
      attachments.resolvePromptAttachmentReferences;
    let cancelled = false;
    vi.spyOn(
      attachments,
      "resolvePromptAttachmentReferences",
    ).mockImplementation(async (args) =>
      resolveActualAttachments({
        ...args,
        beforeResolve: () => {
          const copied = getProjectAttachment(
            data.db,
            PERSONAL_PROJECT_ID,
            "source.txt",
          );
          if (
            !cancelled &&
            copied?.readyAt !== undefined &&
            copied.readyAt !== null
          ) {
            cancelled = true;
            data.db
              .update(agentTeamChatIntents)
              .set({ state: "cancelled", cancelledReason: "deleted" })
              .where(eq(agentTeamChatIntents.id, data.intent.id))
              .run();
          }
          args.beforeResolve?.();
        },
      }),
    );
    expect(
      await prepareAgentTeamChatIntent(data.deps, claimArgs(data)),
    ).toEqual({ kind: "stopped" });
    expect(cancelled).toBe(true);
    expect(
      getProjectAttachment(data.db, PERSONAL_PROJECT_ID, "source.txt")?.readyAt,
    ).not.toBeNull();
    expect(
      getProjectAttachment(data.db, PERSONAL_PROJECT_ID, "second.txt"),
    ).toBeUndefined();
    await expect(
      stat(
        join(
          data.deps.dataDir,
          "attachments",
          PERSONAL_PROJECT_ID,
          "second.txt",
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      getAgentTeamChatIntent(data.db, data.intent.id)?.executionInput,
    ).toBeNull();
    expect(data.db.select().from(projectAttachmentThreads).all()).toEqual([]);
    expect(data.deps.hub.notifyThread).not.toHaveBeenCalled();
  });

  it("uses captured source, host and route after mutable origin placement changes", async () => {
    const source: AgentTeamChatVisiblePromptInput[] = [
      ...mentionInput,
      {
        type: "localFile",
        path: "/tmp/frozen-source.txt",
        hostId: "host",
      },
    ];
    const data = await fixture(source);
    const release = pendingMention();
    const running = prepareAgentTeamChatIntent(data.deps, claimArgs(data));
    data.db
      .update(threads)
      .set({ environmentId: null, providerId: "other-provider" })
      .where(eq(threads.id, data.origin.id))
      .run();
    release();
    expect(await running).toMatchObject({
      kind: "prepared",
      intent: {
        sourceInput: source,
        originHostId: "host",
        routeHash: data.intent.routeHash,
        roleAccountBindings: data.intent.roleAccountBindings,
        snapshot: data.intent.snapshot,
        executionInput: expect.arrayContaining([
          { type: "localFile", path: "/tmp/frozen-source.txt" },
        ]),
      },
    });
  });

  it("keeps future send time after successful preparation", async () => {
    const sendAt = Date.now() + 60_000;
    const data = await fixture(sourceInput, sendAt);
    expect(
      await prepareAgentTeamChatIntent(data.deps, claimArgs(data)),
    ).toMatchObject({ kind: "prepared" });
    expect(queue(data)).toMatchObject({
      state: "scheduled",
      sendAt,
      waitingOn: JSON.stringify({ kind: "time" }),
    });
  });

  it("copies cross-project attachments before atomically acquiring target ownership", async () => {
    const data = await fixture([
      {
        type: "localFile",
        path: "source.txt",
        sourceProjectId: "source-project",
      },
    ]);
    data.db
      .insert(projects)
      .values({
        id: "source-project",
        name: "Source",
        kind: "standard",
        sortKey: "source",
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
    const dir = join(data.deps.dataDir, "attachments", "source-project");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "source.txt"), "Frozen source attachment");
    expect(
      await prepareAgentTeamChatIntent(data.deps, claimArgs(data)),
    ).toMatchObject({
      kind: "prepared",
      intent: { executionInput: [{ type: "localFile", path: "source.txt" }] },
    });
    const copied = getProjectAttachment(
      data.db,
      PERSONAL_PROJECT_ID,
      "source.txt",
    );
    expect(copied?.readyAt).not.toBeNull();
    expect(data.db.select().from(projectAttachmentThreads).all()).toEqual([
      { attachmentId: copied?.id, threadId: data.origin.id },
    ]);
    expect(queue(data)).toMatchObject({ state: "queued", waitingOn: null });
  });

  it("rolls back private completion and ownership when target inventory is claimed after copying", async () => {
    const data = await fixture([
      {
        type: "localFile",
        path: "source.txt",
        sourceProjectId: "source-project",
      },
    ]);
    data.db
      .insert(projects)
      .values({
        id: "source-project",
        name: "Source",
        kind: "standard",
        sortKey: "source",
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
    const dir = join(data.deps.dataDir, "attachments", "source-project");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "source.txt"), "Frozen source attachment");
    const resolveActualAttachments =
      attachments.resolvePromptAttachmentReferences;
    vi.spyOn(
      attachments,
      "resolvePromptAttachmentReferences",
    ).mockImplementation(async (args) => {
      const resolved = await resolveActualAttachments(args);
      data.db
        .update(projectAttachments)
        .set({ deletionClaimedAt: Date.now() })
        .where(eq(projectAttachments.projectId, PERSONAL_PROJECT_ID))
        .run();
      return resolved;
    });
    expect(
      await prepareAgentTeamChatIntent(data.deps, claimArgs(data)),
    ).toMatchObject({
      kind: "failed",
      intent: {
        preparationState: "failed",
        preparationErrorCode: "attachment_unavailable",
        executionInput: null,
        executionHash: null,
      },
    });
    expect(data.db.select().from(projectAttachmentThreads).all()).toEqual([]);
    expect(queue(data)).toMatchObject({
      state: "waiting",
      waitingOn: JSON.stringify({
        kind: "team-preparing",
        intentId: data.intent.id,
      }),
    });
    expect(data.deps.hub.notifyThread).toHaveBeenCalledTimes(1);
  });

  it("persists only typed callback failure and does not retry it automatically", async () => {
    const data = await fixture(mentionInput);
    vi.mocked(resolvePluginMention).mockRejectedValue(
      new Error("private callback detail"),
    );
    expect(
      await prepareAgentTeamChatIntent(data.deps, claimArgs(data)),
    ).toMatchObject({
      kind: "failed",
      intent: { preparationErrorCode: "uncertain", executionInput: null },
    });
    expect(
      await prepareAgentTeamChatIntent(
        data.deps,
        claimArgs(data, "duplicate_claim"),
      ),
    ).toMatchObject({ kind: "failed" });
    expect(resolvePluginMention).toHaveBeenCalledTimes(1);
    expect(queue(data)).toMatchObject({
      state: "waiting",
      waitingOn: JSON.stringify({
        kind: "team-preparing",
        intentId: data.intent.id,
      }),
    });
    expect(
      JSON.stringify(getAgentTeamChatIntent(data.db, data.intent.id)),
    ).not.toContain("private callback detail");
  });

  it("does not proceed when its queued target disappears during mention resolution", async () => {
    const data = await fixture(mentionInput);
    const release = pendingMention();
    const running = prepareAgentTeamChatIntent(data.deps, claimArgs(data));
    data.db
      .delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, data.intent.queuedMessageId))
      .run();
    release();
    expect(await running).toEqual({ kind: "stopped" });
    expect(getAgentTeamChatIntent(data.db, data.intent.id)).toMatchObject({
      preparationState: "resolving",
      executionInput: null,
    });
    expect(resolvePluginMention).toHaveBeenCalledTimes(1);
    expect(data.deps.hub.notifyThread).not.toHaveBeenCalled();
  });
});
