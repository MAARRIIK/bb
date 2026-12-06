import { dropTeamChatQueueTargetSchema } from "./helpers/rewind.js";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  type AgentTeamChatVisiblePromptInput,
  type PromptInput,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import {
  agentTeams,
  captureProviderAccountBindingInTransaction,
  createConnection,
  createThread,
  deleteThread,
  environments,
  hosts,
  migrate,
  noopNotifier,
  projectAgentTeamBindings,
  providerAccountBindings,
  resolveAgentTeamRoleAccountBindings,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
  type DbConnection,
} from "../src/index.js";
import {
  agentTeamChatIntents,
  agentTeamChatSourceAttachmentRefs,
  threadMessageMutations,
} from "../src/agent-team-chat-schema.js";
import {
  AGENT_TEAM_CHAT_MAX_PREPARATION_LEASE_MS,
  claimPendingAgentTeamChatPreparationInTransaction,
  completeAgentTeamChatPreparationInTransaction,
  getAgentTeamChatIntent,
  getAgentTeamChatSourceAttachmentRefs,
  getThreadMessageMutationReplay,
  hashAgentTeamChatInput,
  hashAgentTeamChatRoute,
  markAgentTeamChatPreparationInterruptedInTransaction,
  retryAgentTeamChatPreparationInTransaction,
} from "../src/data/agent-team-chat-intents.js";
import { createMigratedConnection } from "../src/testing.js";

const opened: DbConnection[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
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
const executionInput: PromptInput[] = [
  ...sourceInput,
  {
    type: "text",
    text: "Frozen private mention context",
    mentions: [],
    visibility: "agent-only",
  },
];

function fixture(source: AgentTeamChatVisiblePromptInput[] = sourceInput) {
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
  return { db, origin, binding, definition, intent, mutation, route };
}

type Fixture = ReturnType<typeof fixture>;

function claim(data: Fixture, token = "initial_claim") {
  return data.db.transaction(
    (tx) =>
      claimPendingAgentTeamChatPreparationInTransaction(tx, {
        intentId: data.intent.id,
        expectedGeneration: 0,
        claimToken: token,
        now: 1100,
        leaseUntil: 2100,
      }),
    { behavior: "immediate" },
  );
}

function complete(
  data: Fixture,
  input: PromptInput[] = executionInput,
  generation = 1,
  token = "initial_claim",
) {
  return data.db.transaction(
    (tx) =>
      completeAgentTeamChatPreparationInTransaction(tx, {
        intentId: data.intent.id,
        generation,
        claimToken: token,
        outcome: { kind: "prepared", executionInput: input },
        now: 2200,
      }),
    { behavior: "immediate" },
  );
}

function interrupt(data: Fixture) {
  return data.db.transaction((tx) =>
    markAgentTeamChatPreparationInterruptedInTransaction(tx, {
      intentId: data.intent.id,
      generation: 1,
      claimToken: "initial_claim",
      reason: "uncertain",
      now: 2100,
    }),
  );
}

function retry(
  data: Fixture,
  clientMutationId = "retry_mutation",
  expectedPreparationGeneration = 1,
  claimToken = "retry_claim",
) {
  return data.db.transaction(
    (tx) =>
      retryAgentTeamChatPreparationInTransaction(tx, {
        identity: {
          scopeKey: "thread:" + data.origin.id,
          clientMutationId,
          operation: "prepare-retry",
        },
        intentId: data.intent.id,
        expectedPreparationGeneration,
        claimToken,
        now: 2150,
        leaseUntil: 3150,
      }),
    { behavior: "immediate" },
  );
}

function replay(data: Fixture, mutationHash = data.mutation.mutationHash) {
  return getThreadMessageMutationReplay(data.db, {
    scopeKey: data.mutation.scopeKey,
    clientMutationId: data.mutation.clientMutationId,
    operation: "send",
    mutationHash,
  });
}

describe("captured team chat preparation", () => {
  it("keeps visible source and frozen route before private execution exists", () => {
    const data = fixture();
    expect(getAgentTeamChatIntent(data.db, data.intent.id)).toMatchObject({
      sourceInput,
      executionInput: null,
      executionHash: null,
      preparationState: "pending",
      preparationGeneration: 0,
      snapshot: data.definition,
      roleAccountBindings: data.route.roleAccountBindings,
      originHostId: "host",
      originEnvironmentIntent: { type: "reuse", environmentId: "environment" },
    });
    expect(data.db.select().from(threadMessageMutations).all()).toHaveLength(1);
  });

  it("replays before live project binding, team, origin or account checks", () => {
    const data = fixture();
    data.db.delete(projectAgentTeamBindings).run();
    data.db
      .update(agentTeams)
      .set({ archivedAt: 2000 })
      .where(eq(agentTeams.id, data.definition.id))
      .run();
    data.db
      .update(providerAccountBindings)
      .set({ revokedAt: 2000 })
      .where(eq(providerAccountBindings.id, data.binding.id))
      .run();
    data.db
      .update(threads)
      .set({ archivedAt: 2000 })
      .where(eq(threads.id, data.origin.id))
      .run();
    expect(replay(data)?.intent).toMatchObject({
      id: data.intent.id,
      sourceInput,
      teamRevision: 1,
      roleAccountBindings: data.route.roleAccountBindings,
    });
    expect(() => replay(data, "b".repeat(64))).toThrow(
      "The thread message mutation identity has already been used",
    );
    expect(claim(data)).toEqual({ kind: "stopped" });
  });

  it("authorizes one claimant and never resumes a repeated or expired claim", () => {
    const data = fixture();
    expect(claim(data)).toMatchObject({
      kind: "claimed",
      created: true,
      claim: { generation: 1, claimToken: "initial_claim", sourceInput },
    });
    expect(claim(data)).toEqual({
      kind: "resolving",
      generation: 1,
      leaseUntil: 2100,
    });
    expect(claim(data, "competing_claim")).toEqual({
      kind: "resolving",
      generation: 1,
      leaseUntil: 2100,
    });
    const expired = data.db.transaction((tx) =>
      claimPendingAgentTeamChatPreparationInTransaction(tx, {
        intentId: data.intent.id,
        expectedGeneration: 1,
        claimToken: "automatic_reclaim",
        now: 3000,
        leaseUntil: 4000,
      }),
    );
    expect(expired).toEqual({
      kind: "resolving",
      generation: 1,
      leaseUntil: 2100,
    });
    expect(
      getAgentTeamChatIntent(data.db, data.intent.id)?.preparationGeneration,
    ).toBe(1);
  });

  it("commits an exact private output even after lease expiry without takeover", () => {
    const data = fixture();
    claim(data);
    expect(complete(data)).toMatchObject({
      kind: "prepared",
      created: true,
      intent: {
        executionInput,
        executionHash: hashAgentTeamChatInput(executionInput),
        sourceInput,
        preparationGeneration: 1,
        preparationCompletedClaimToken: "initial_claim",
        preparationClaimToken: null,
      },
    });
    expect(complete(data)).toMatchObject({ kind: "prepared", created: false });
    const changed: PromptInput[] = [
      { type: "text", text: "Different resolution", mentions: [] },
    ];
    expect(() => complete(data, changed)).toThrow(
      "A completed team chat preparation cannot be replaced",
    );
    data.db
      .update(providerAccountBindings)
      .set({ revokedAt: 2300 })
      .where(eq(providerAccountBindings.id, data.binding.id))
      .run();
    expect(claim(data, "never_resolve_again")).toMatchObject({
      kind: "prepared",
      intent: { executionInput },
    });
    expect(replay(data)?.intent?.executionInput).toEqual(executionInput);
  });

  it("turns an uncompleted expired attempt into an idempotent uncertain failure", () => {
    const data = fixture();
    claim(data);
    const early = data.db.transaction((tx) =>
      markAgentTeamChatPreparationInterruptedInTransaction(tx, {
        intentId: data.intent.id,
        generation: 1,
        claimToken: "initial_claim",
        reason: "uncertain",
        now: 2099,
      }),
    );
    expect(early).toEqual({ kind: "not_expired", leaseUntil: 2100 });
    expect(interrupt(data)).toMatchObject({
      kind: "failed",
      created: true,
      intent: {
        preparationErrorCode: "uncertain",
        executionInput: null,
        preparationCompletedClaimToken: "initial_claim",
      },
    });
    expect(interrupt(data)).toMatchObject({ kind: "failed", created: false });
    expect(complete(data)).toEqual({ kind: "stale" });
    expect(claim(data, "no_automatic_retry")).toMatchObject({ kind: "failed" });
  });

  it("retries explicitly once per stable mutation and fences the older generation", () => {
    const data = fixture();
    claim(data);
    interrupt(data);
    expect(retry(data)).toMatchObject({
      kind: "claimed",
      created: true,
      claim: { generation: 2, claimToken: "retry_claim", sourceInput },
    });
    expect(retry(data)).toMatchObject({
      kind: "replayed",
      acceptedGeneration: 2,
      created: false,
    });
    expect(retry(data, "other_retry", 1, "other_claim")).toEqual({
      kind: "conflict",
    });
    expect(() => retry(data, "retry_mutation", 2)).toThrow(
      "The thread message mutation identity has already been used",
    );
    expect(complete(data)).toEqual({ kind: "stale" });
    expect(complete(data, executionInput, 2, "retry_claim")).toMatchObject({
      kind: "prepared",
      created: true,
    });
    data.db
      .update(threads)
      .set({ archivedAt: 3000 })
      .where(eq(threads.id, data.origin.id))
      .run();
    expect(retry(data)).toMatchObject({
      kind: "replayed",
      acceptedGeneration: 2,
      intent: { preparationState: "prepared" },
      created: false,
    });
    expect(data.db.select().from(threadMessageMutations).all()).toHaveLength(2);
  });

  it("uses prepared output for a retry action without creating a new claim", () => {
    const data = fixture();
    claim(data);
    complete(data);
    expect(retry(data)).toMatchObject({ kind: "prepared", created: false });
    expect(retry(data)).toMatchObject({
      kind: "replayed",
      acceptedGeneration: 1,
      created: false,
    });
    expect(
      getAgentTeamChatIntent(data.db, data.intent.id)?.preparationGeneration,
    ).toBe(1);
  });

  it("requires new claim identity and a live origin for an explicit retry", () => {
    const data = fixture();
    claim(data);
    interrupt(data);
    expect(() => retry(data, "same_token_retry", 1, "initial_claim")).toThrow(
      "A preparation retry requires a new claim identity",
    );
    data.db
      .update(threads)
      .set({ deletedAt: 2150 })
      .where(eq(threads.id, data.origin.id))
      .run();
    expect(retry(data)).toEqual({ kind: "stopped" });
    expect(data.db.select().from(threadMessageMutations).all()).toHaveLength(1);
  });

  it("independently bounds execution and makes deterministic failure nonretryable", () => {
    const data = fixture();
    claim(data);
    const oversized: PromptInput[] = Array.from({ length: 129 }, () => ({
      type: "text",
      text: "x",
      mentions: [],
      visibility: "agent-only",
    }));
    expect(complete(data, oversized)).toMatchObject({
      kind: "failed",
      created: true,
      intent: {
        sourceInput,
        executionInput: null,
        executionHash: null,
        preparationErrorCode: "input_budget",
      },
    });
    expect(complete(data, oversized)).toMatchObject({
      kind: "failed",
      created: false,
    });
    expect(retry(data)).toEqual({
      kind: "not_retryable",
      code: "input_budget",
    });
    expect(() => hashAgentTeamChatInput(oversized)).toThrow(
      "Invalid team chat input",
    );
  });

  it("allows explicit retry of known availability failure and never stores raw errors", () => {
    const data = fixture();
    claim(data);
    const failure = {
      intentId: data.intent.id,
      generation: 1,
      claimToken: "initial_claim",
      outcome: { kind: "failed", code: "mention_unavailable" },
      now: 2000,
    } satisfies Parameters<
      typeof completeAgentTeamChatPreparationInTransaction
    >[1];
    expect(
      data.db.transaction((tx) =>
        completeAgentTeamChatPreparationInTransaction(tx, failure),
      ),
    ).toMatchObject({
      kind: "failed",
      intent: { preparationErrorCode: "mention_unavailable" },
    });
    expect(
      data.db.transaction((tx) =>
        completeAgentTeamChatPreparationInTransaction(tx, failure),
      ),
    ).toMatchObject({ created: false });
    expect(retry(data)).toMatchObject({ kind: "claimed", created: true });
    expect(() =>
      data.db.transaction((tx) =>
        Reflect.apply(
          completeAgentTeamChatPreparationInTransaction,
          undefined,
          [
            tx,
            {
              intentId: data.intent.id,
              generation: 2,
              claimToken: "retry_claim",
              now: 2200,
              outcome: { kind: "failed", code: "private secret error" },
            },
          ],
        ),
      ),
    ).toThrow("Invalid team chat preparation failure code");
    expect(getAgentTeamChatIntent(data.db, data.intent.id)).toMatchObject({
      preparationState: "resolving",
      preparationErrorCode: null,
    });
  });

  it("fences completion and explicit retries after queue cancellation", () => {
    const data = fixture();
    claim(data);
    data.db
      .update(agentTeamChatIntents)
      .set({ state: "cancelled", cancelledReason: "deleted", updatedAt: 2000 })
      .where(eq(agentTeamChatIntents.id, data.intent.id))
      .run();
    expect(complete(data)).toEqual({ kind: "stopped" });
    expect(interrupt(data)).toEqual({ kind: "stopped" });
    expect(retry(data)).toEqual({ kind: "stopped" });
    expect(replay(data)?.intent).toMatchObject({
      state: "cancelled",
      sourceInput,
      executionInput: null,
    });
  });

  it("checks source, route, account and private-input integrity without current lookups", () => {
    const source = fixture();
    source.db
      .update(agentTeamChatIntents)
      .set({ sourceInput: executionInput })
      .where(eq(agentTeamChatIntents.id, source.intent.id))
      .run();
    expect(() => getAgentTeamChatIntent(source.db, source.intent.id)).toThrow(
      "The frozen team chat source input is inconsistent",
    );
    expect(() => replay(source, "c".repeat(64))).toThrow(
      "The thread message mutation identity has already been used",
    );
    const route = fixture();
    route.db
      .update(agentTeamChatIntents)
      .set({ originHostId: "another_host" })
      .where(eq(agentTeamChatIntents.id, route.intent.id))
      .run();
    expect(() => getAgentTeamChatIntent(route.db, route.intent.id)).toThrow(
      "The frozen team chat role accounts are inconsistent",
    );
    const prepared = fixture();
    claim(prepared);
    complete(prepared);
    prepared.db
      .update(agentTeamChatIntents)
      .set({ executionInput: sourceInput })
      .where(eq(agentTeamChatIntents.id, prepared.intent.id))
      .run();
    expect(() =>
      getAgentTeamChatIntent(prepared.db, prepared.intent.id),
    ).toThrow("The frozen team chat execution input is inconsistent");
  });

  it("validates identities, safe generations and bounded leases before changing state", () => {
    const data = fixture();
    for (const patch of [
      { claimToken: "invalid\nclaim" },
      { expectedGeneration: Number.NaN },
      { now: -1 },
      { leaseUntil: Number.MAX_SAFE_INTEGER + 1 },
      { leaseUntil: 1100 + AGENT_TEAM_CHAT_MAX_PREPARATION_LEASE_MS + 1 },
    ]) {
      expect(() =>
        data.db.transaction((tx) =>
          claimPendingAgentTeamChatPreparationInTransaction(tx, {
            intentId: data.intent.id,
            expectedGeneration: 0,
            claimToken: "valid_claim",
            now: 1100,
            leaseUntil: 2100,
            ...patch,
          }),
        ),
      ).toThrow();
    }
    expect(getAgentTeamChatIntent(data.db, data.intent.id)).toMatchObject({
      preparationState: "pending",
      preparationGeneration: 0,
    });
  });

  it("enforces paired execution and known completion constraints in SQLite", () => {
    const data = fixture();
    expect(() =>
      data.db
        .update(agentTeamChatIntents)
        .set({ executionHash: "a".repeat(64) })
        .where(eq(agentTeamChatIntents.id, data.intent.id))
        .run(),
    ).toThrow();
    expect(() =>
      data.db
        .update(agentTeamChatIntents)
        .set({
          preparationState: "failed",
          preparationGeneration: 1,
          preparationCompletedAt: 2000,
          preparationCompletedClaimToken: "claim",
          preparationErrorCode: null,
        })
        .where(eq(agentTeamChatIntents.id, data.intent.id))
        .run(),
    ).toThrow();
    expect(() =>
      data.db
        .update(agentTeamChatIntents)
        .set({ state: "cancelled", cancelledReason: null })
        .where(eq(agentTeamChatIntents.id, data.intent.id))
        .run(),
    ).toThrow();
  });

  it("retains logical source pins without requiring an attachment inventory row", () => {
    const data = fixture([
      { type: "localFile", path: "uploads/source.txt", mimeType: "text/plain" },
    ]);
    data.db
      .insert(agentTeamChatSourceAttachmentRefs)
      .values({
        intentId: data.intent.id,
        sourceProjectId: PERSONAL_PROJECT_ID,
        storedPath: "uploads/source.txt",
      })
      .run();
    expect(
      getAgentTeamChatSourceAttachmentRefs(data.db, data.intent.id),
    ).toEqual([
      {
        intentId: data.intent.id,
        sourceProjectId: PERSONAL_PROJECT_ID,
        storedPath: "uploads/source.txt",
      },
    ]);
    data.db
      .update(agentTeamChatSourceAttachmentRefs)
      .set({ storedPath: "uploads/../source.txt" })
      .run();
    expect(() =>
      getAgentTeamChatSourceAttachmentRefs(data.db, data.intent.id),
    ).toThrow("The team chat attachment reference is not canonical");
  });

  it("keeps mutation tombstones while hard purge removes private intent and pins", () => {
    const data = fixture([
      { type: "localFile", path: "uploads/purge.txt", mimeType: "text/plain" },
    ]);
    claim(data);
    interrupt(data);
    retry(data);
    const preparedInput: PromptInput[] = [
      ...data.intent.sourceInput,
      {
        type: "text",
        text: "Private resolution removed by purge",
        mentions: [],
        visibility: "agent-only",
      },
    ];
    complete(data, preparedInput, 2, "retry_claim");
    data.db
      .insert(agentTeamChatSourceAttachmentRefs)
      .values({
        intentId: data.intent.id,
        sourceProjectId: PERSONAL_PROJECT_ID,
        storedPath: "uploads/purge.txt",
      })
      .run();
    const createReceipt = data.db
      .insert(threadMessageMutations)
      .values({
        ...data.mutation,
        scopeKey: "project:" + PERSONAL_PROJECT_ID,
        clientMutationId: "create_mutation",
        operation: "create",
      })
      .returning()
      .get();
    const before = data.db.select().from(threadMessageMutations).all();
    expect(before).toHaveLength(3);
    expect(
      getAgentTeamChatIntent(data.db, data.intent.id)?.executionInput,
    ).toEqual(preparedInput);
    expect(deleteThread(data.db, noopNotifier, data.origin.id)).toBe(true);
    expect(data.db.select().from(agentTeamChatIntents).all()).toEqual([]);
    expect(
      data.db.select().from(agentTeamChatSourceAttachmentRefs).all(),
    ).toEqual([]);
    expect(data.db.select().from(threadMessageMutations).all()).toEqual(before);
    const createReplay = () =>
      getThreadMessageMutationReplay(data.db, {
        scopeKey: createReceipt.scopeKey,
        clientMutationId: createReceipt.clientMutationId,
        operation: "create",
        mutationHash: createReceipt.mutationHash,
      });
    for (const action of [
      createReplay,
      () => replay(data),
      () => retry(data),
    ]) {
      let failure: unknown;
      try {
        action();
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({
        name: "AgentTeamStateError",
        code: "not_found",
        message: "The accepted team chat intent is no longer available",
      });
    }
    expect(() => replay(data, "d".repeat(64))).toThrow(
      "The thread message mutation identity has already been used",
    );
    expect(data.db.select().from(threadMessageMutations).all()).toEqual(before);
    expect(data.db.select().from(agentTeamChatIntents).all()).toEqual([]);
    expect(data.db.select().from(threads).all()).toEqual([]);
  });

  it("keeps provider creation mutation identity after its origin is hard purged", () => {
    const data = fixture();
    const receipt = data.db
      .insert(threadMessageMutations)
      .values({
        scopeKey: "project:" + PERSONAL_PROJECT_ID,
        clientMutationId: "provider_create_mutation",
        operation: "create",
        mutationHash: "e".repeat(64),
        threadId: data.origin.id,
        targetKind: "provider",
        clientMessageId: "provider_client_message",
        queuedMessageId: null,
        teamIntentId: null,
        nativeRequestId: null,
        preparationGeneration: null,
        createdAt: 1000,
      })
      .returning()
      .get();
    const before = data.db.select().from(threadMessageMutations).all();
    expect(deleteThread(data.db, noopNotifier, data.origin.id)).toBe(true);
    const args = {
      scopeKey: receipt.scopeKey,
      clientMutationId: receipt.clientMutationId,
      operation: receipt.operation,
      mutationHash: receipt.mutationHash,
    };
    expect(getThreadMessageMutationReplay(data.db, args)).toEqual({
      mutation: receipt,
      intent: null,
    });
    expect(() =>
      getThreadMessageMutationReplay(data.db, {
        ...args,
        mutationHash: "f".repeat(64),
      }),
    ).toThrow("The thread message mutation identity has already been used");
    expect(data.db.select().from(threadMessageMutations).all()).toEqual(before);
    expect(data.db.select().from(threads).all()).toEqual([]);
  });

  it("preserves populated 0183 receipts and private state through 0184 twice and reopen", async () => {
    const data = fixture([
      {
        type: "localFile",
        path: "uploads/upgrade.txt",
        mimeType: "text/plain",
      },
    ]);
    claim(data);
    interrupt(data);
    retry(data);
    const preparedInput: PromptInput[] = [
      ...data.intent.sourceInput,
      {
        type: "text",
        text: "Private populated upgrade context",
        mentions: [],
        visibility: "agent-only",
      },
    ];
    complete(data, preparedInput, 2, "retry_claim");
    data.db
      .insert(agentTeamChatSourceAttachmentRefs)
      .values({
        intentId: data.intent.id,
        sourceProjectId: PERSONAL_PROJECT_ID,
        storedPath: "uploads/upgrade.txt",
      })
      .run();
    data.db
      .insert(threadMessageMutations)
      .values({
        scopeKey: "project:" + PERSONAL_PROJECT_ID,
        clientMutationId: "populated_provider_creation",
        operation: "create",
        mutationHash: "a".repeat(64),
        threadId: data.origin.id,
        targetKind: "provider",
        clientMessageId: "provider_message",
        queuedMessageId: null,
        teamIntentId: null,
        nativeRequestId: null,
        preparationGeneration: null,
        createdAt: 1000,
      })
      .run();
    const before = {
      intents: data.db.select().from(agentTeamChatIntents).all(),
      pins: data.db.select().from(agentTeamChatSourceAttachmentRefs).all(),
      mutations: data.db
        .select()
        .from(threadMessageMutations)
        .orderBy(
          threadMessageMutations.scopeKey,
          threadMessageMutations.clientMutationId,
        )
        .all(),
      ledger: data.db.$client
        .prepare(
          "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at",
        )
        .all(),
    };
    const migrations = readMigrationFiles({
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
    });
    const historicalMigration = migrations.find((entry) =>
      entry.sql.some((statement) =>
        statement.includes("CREATE TABLE `thread_message_mutations`"),
      ),
    );
    const upgradeMigration = migrations.find((entry) =>
      entry.sql.some((statement) =>
        statement.includes("CREATE TABLE `__new_thread_message_mutations`"),
      ),
    );
    const queueUpgradeMigration = migrations.find((entry) =>
      entry.sql.some((statement) =>
        statement.includes("CREATE TABLE `__new_queued_task_runs`"),
      ),
    );
    const historicalTaskMigration = migrations.find((entry) =>
      entry.sql.some((statement) =>
        statement.includes("CREATE TABLE `queued_task_runs`"),
      ),
    );
    if (!queueUpgradeMigration || !historicalTaskMigration)
      throw new Error("Queue migrations missing");
    if (!historicalMigration || !upgradeMigration)
      throw new Error("Team chat receipt migrations are missing");
    const historicalReceiptStatements = historicalMigration.sql.filter(
      (statement) =>
        statement.includes("CREATE TABLE `thread_message_mutations`") ||
        statement.includes(
          "CREATE INDEX `thread_message_mutations_intent_idx`",
        ),
    );
    expect(historicalReceiptStatements).toHaveLength(2);
    const directory = mkdtempSync(join(tmpdir(), "team-receipt-upgrade-"));
    directories.push(directory);
    const historicalPath = join(directory, "populated0183.sqlite");
    await data.db.$client.backup(historicalPath);
    const historical = createConnection(historicalPath);
    opened.push(historical);
    dropTeamChatQueueTargetSchema(historical);
    historical.transaction(() => {
      if (
        historical.$client
          .prepare(
            "SELECT 1 FROM queued_task_runs WHERE target_kind <> 'provider' LIMIT 1",
          )
          .get()
      )
        throw new Error("Cannot rewind team-targeted task runs");
      const taskCreate = historicalTaskMigration.sql.find((statement) =>
        statement.includes("CREATE TABLE `queued_task_runs`"),
      );
      if (!taskCreate) throw new Error("Historical task schema missing");
      const taskIndexes = historical.$client
        .prepare<[], { sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'queued_task_runs' AND sql IS NOT NULL",
        )
        .all();
      historical.$client.exec(
        "CREATE TEMP TABLE __tasks_before_rewind AS SELECT * FROM queued_task_runs; DROP TABLE queued_task_runs",
      );
      historical.$client.exec(taskCreate);
      const taskColumns = historical.$client
        .prepare<[], { name: string }>("PRAGMA table_info(queued_task_runs)")
        .all();
      const taskNames = taskColumns
        .map((column) => `"${column.name}"`)
        .join(", ");
      historical.$client.exec(
        `INSERT INTO queued_task_runs (${taskNames}) SELECT ${taskNames} FROM __tasks_before_rewind; DROP TABLE __tasks_before_rewind`,
      );
      for (const index of taskIndexes) historical.$client.exec(index.sql);
      expect(
        historical.$client
          .prepare("DELETE FROM __drizzle_migrations WHERE created_at = ?")
          .run(queueUpgradeMigration.folderMillis).changes,
      ).toBe(1);
      historical.$client.exec("DROP TABLE thread_message_mutations");
      for (const statement of historicalReceiptStatements)
        historical.$client.exec(statement);
      const mutationColumns = historical.$client
        .prepare<[], { name: string }>(
          "PRAGMA table_info(thread_message_mutations)",
        )
        .all()
        .map((column) => column.name);
      const mutationNames = mutationColumns
        .map((name) => `"${name}"`)
        .join(", ");
      const historicalMutations = data.db.$client
        .prepare<[], Record<string, string | number | null>>(
          `SELECT ${mutationNames} FROM thread_message_mutations`,
        )
        .all();
      const insertMutation = historical.$client.prepare<
        Record<string, string | number | null>
      >(
        `INSERT INTO thread_message_mutations (${mutationNames}) VALUES (${mutationColumns.map((name) => "@" + name).join(", ")})`,
      );
      for (const mutation of historicalMutations) insertMutation.run(mutation);
      const removed = historical.$client
        .prepare("DELETE FROM __drizzle_migrations WHERE created_at = ?")
        .run(upgradeMigration.folderMillis);
      expect(removed.changes).toBe(1);
    });
    expect(
      historical.$client
        .prepare("PRAGMA foreign_key_list(thread_message_mutations)")
        .all(),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: "threads",
          from: "thread_id",
          on_delete: "CASCADE",
        }),
        expect.objectContaining({
          table: "agent_team_chat_intents",
          from: "team_intent_id",
          on_delete: "CASCADE",
        }),
      ]),
    );
    expect(historical.$client.pragma("foreign_key_check")).toEqual([]);
    expect(
      historical.$client
        .prepare("SELECT max(created_at) AS latest FROM __drizzle_migrations")
        .get(),
    ).toEqual({ latest: historicalMigration.folderMillis });
    migrate(historical);
    const migratedLedger = historical.$client
      .prepare(
        "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at",
      )
      .all();
    expect(migratedLedger).toEqual(before.ledger);
    migrate(historical);
    expect(
      historical.$client
        .prepare(
          "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at",
        )
        .all(),
    ).toEqual(migratedLedger);
    const upgradedPath = join(directory, "upgraded0184.sqlite");
    await historical.$client.backup(upgradedPath);
    const reopened = createConnection(upgradedPath);
    opened.push(reopened);
    expect(reopened.select().from(agentTeamChatIntents).all()).toEqual(
      before.intents,
    );
    expect(
      reopened.select().from(agentTeamChatSourceAttachmentRefs).all(),
    ).toEqual(before.pins);
    expect(
      reopened
        .select()
        .from(threadMessageMutations)
        .orderBy(
          threadMessageMutations.scopeKey,
          threadMessageMutations.clientMutationId,
        )
        .all(),
    ).toEqual(before.mutations);
    expect(getAgentTeamChatIntent(reopened, data.intent.id)).toMatchObject({
      preparationGeneration: 2,
      executionInput: preparedInput,
      preparationCompletedClaimToken: "retry_claim",
    });
    expect(reopened.$client.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
    expect(
      reopened.$client
        .prepare("PRAGMA foreign_key_list(thread_message_mutations)")
        .all(),
    ).toEqual([]);
    expect(deleteThread(reopened, noopNotifier, data.origin.id)).toBe(true);
    expect(reopened.select().from(agentTeamChatIntents).all()).toEqual([]);
    expect(
      reopened.select().from(agentTeamChatSourceAttachmentRefs).all(),
    ).toEqual([]);
    expect(
      reopened
        .select()
        .from(threadMessageMutations)
        .orderBy(
          threadMessageMutations.scopeKey,
          threadMessageMutations.clientMutationId,
        )
        .all(),
    ).toEqual(before.mutations);
    expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
  });

  it("preserves active fences and durable completion across real database reopen", async () => {
    const data = fixture();
    claim(data);
    const directory = mkdtempSync(join(tmpdir(), "team-chat-preparation-"));
    directories.push(directory);
    const path = join(directory, "captured.sqlite");
    await data.db.$client.backup(path);
    const reopened = createConnection(path);
    opened.push(reopened);
    const restored = { ...data, db: reopened };
    expect(claim(restored, "cannot_resume_after_restart")).toEqual({
      kind: "resolving",
      generation: 1,
      leaseUntil: 2100,
    });
    expect(interrupt(restored)).toMatchObject({
      kind: "failed",
      intent: { preparationErrorCode: "uncertain" },
    });
    expect(retry(restored)).toMatchObject({ kind: "claimed", created: true });
    expect(complete(restored, executionInput, 2, "retry_claim")).toMatchObject({
      kind: "prepared",
    });
    const completedPath = join(directory, "prepared.sqlite");
    await reopened.$client.backup(completedPath);
    const completedDb = createConnection(completedPath);
    opened.push(completedDb);
    const completed = { ...data, db: completedDb };
    expect(claim(completed, "no_repeat")).toMatchObject({
      kind: "prepared",
      intent: { executionInput, preparationGeneration: 2 },
    });
    expect(retry(completed)).toMatchObject({
      kind: "replayed",
      acceptedGeneration: 2,
      created: false,
    });
  });
});
