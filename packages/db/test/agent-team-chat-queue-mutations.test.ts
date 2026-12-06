import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  jsonObjectSchema,
} from "@bb/domain";
import {
  agentTeamChatIntents,
  agentTeamChatLaunches,
  agentTeamChatSourceAttachmentRefs,
  agentTeamRequests,
  captureAgentTeamChatIntentInTransaction,
  claimPendingAgentTeamChatPreparationInTransaction,
  claimQueuedThreadMessageGroup,
  completeAgentTeamChatPreparationInTransaction,
  createConnection,
  createQueuedThreadMessageInTransaction,
  createThread,
  deleteThread,
  environments,
  finishAgentTeamChatQueuePreparationInTransaction,
  getAgentTeamChatIntent,
  getQueuedThreadMessage,
  hostDaemonSessions,
  hosts,
  noopNotifier,
  projectAgentTeamBindings,
  queuedTaskRuns,
  queuedThreadMessages,
  recordProjectAttachment,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  setQueuedThreadMessageGroupBoundary,
  threadMessageMutations,
  threadTurnRequests,
  admitPreparedAgentTeamChatGroupInTransaction,
  type DbConnection,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";
import {
  deleteAgentTeamChatQueuedMessageInTransaction,
  replaceAgentTeamChatQueuedMessageInTransaction,
} from "../src/data/agent-team-chat-queue-mutations.js";

const opened: DbConnection[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
});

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
  const definition = agentTeamDefinitionSchema.parse({
    id: "team",
    name: "Edit team",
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
        model: "entry-model",
        reasoningLevel: "medium",
        permissionMode: "full",
        accountBindingId: null,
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
  const route: Parameters<
    typeof captureAgentTeamChatIntentInTransaction
  >[1]["route"] = {
    snapshot: definition,
    roleAccountBindings: {},
    originHostId: "host",
    originEnvironmentIntent: { type: "reuse", environmentId: "environment" },
  };
  const source: Parameters<
    typeof captureAgentTeamChatIntentInTransaction
  >[1]["source"] = {
    input: [{ type: "text", text: "Original source", mentions: [] }],
    deliveryMode: "queue",
    sendAt: null,
    dependsOnQueuedMessageIds: [],
    clientLanguage: "ru",
    permissionCeiling: "full",
    serviceTier: "fast",
    requestedEnvironmentIntent: null,
  };
  return { db, origin, definition, route, source };
}
type Fixture = ReturnType<typeof fixture>;
function capture(data: Fixture, suffix = "old", source = data.source) {
  const result = data.db.transaction(
    (tx) =>
      captureAgentTeamChatIntentInTransaction(tx, {
        projectId: PERSONAL_PROJECT_ID,
        originThreadId: data.origin.id,
        clientMessageId: "message_" + suffix,
        identity: {
          operation: "queue-create",
          clientMutationId: "capture_" + suffix,
        },
        source,
        route: data.route,
        now: Date.now(),
      }),
    { behavior: "immediate" },
  );
  if (result.kind !== "created") throw new Error("Expected capture");
  return result;
}
function replaceArgs(
  data: Fixture,
  captured: ReturnType<typeof capture>,
  suffix = "edit",
) {
  const queued = getQueuedThreadMessage(data.db, captured.queuedMessage.id)!;
  const input = [
    { type: "text" as const, text: "Replacement " + suffix, mentions: [] },
  ];
  const request = {
    clientMutationId: "mutation_" + suffix,
    clientMessageId: "message_" + suffix,
    expectedIntentId: captured.intent.id,
    expectedUpdatedAt: queued.updatedAt,
    input,
  };
  return {
    projectId: PERSONAL_PROJECT_ID,
    originThreadId: data.origin.id,
    queuedMessageId: queued.id,
    expectedIntentId: captured.intent.id,
    expectedUpdatedAt: queued.updatedAt,
    clientMutationId: request.clientMutationId,
    clientMessageId: request.clientMessageId,
    requestIdentity: jsonObjectSchema.parse(request),
    route: data.route,
    source: { ...data.source, input },
    now: Date.now(),
  };
}
function replace(data: Fixture, args: ReturnType<typeof replaceArgs>) {
  return data.db.transaction(
    (tx) => replaceAgentTeamChatQueuedMessageInTransaction(tx, args),
    { behavior: "immediate" },
  );
}
function deletion(
  data: Fixture,
  captured: ReturnType<typeof capture>,
  suffix = "delete",
) {
  const queue = getQueuedThreadMessage(data.db, captured.queuedMessage.id)!;
  const request = {
    clientMutationId: "mutation_" + suffix,
    expectedIntentId: captured.intent.id,
    expectedUpdatedAt: queue.updatedAt,
  };
  return {
    originThreadId: data.origin.id,
    queuedMessageId: queue.id,
    ...request,
    requestIdentity: jsonObjectSchema.parse(request),
    now: Date.now(),
  };
}
function remove(data: Fixture, args: ReturnType<typeof deletion>) {
  return data.db.transaction(
    (tx) => deleteAgentTeamChatQueuedMessageInTransaction(tx, args),
    { behavior: "immediate" },
  );
}
function prepare(data: Fixture, captured: ReturnType<typeof capture>) {
  const now = Date.now();
  const claimed = data.db.transaction((tx) =>
    claimPendingAgentTeamChatPreparationInTransaction(tx, {
      intentId: captured.intent.id,
      expectedGeneration: 0,
      claimToken: "prepare_" + captured.intent.id,
      now,
      leaseUntil: now + 60_000,
    }),
  );
  if (claimed.kind !== "claimed") throw new Error("Expected preparation claim");
  const result = data.db.transaction((tx) =>
    completeAgentTeamChatPreparationInTransaction(tx, {
      intentId: captured.intent.id,
      generation: claimed.claim.generation,
      claimToken: claimed.claim.claimToken,
      outcome: {
        kind: "prepared",
        executionInput: captured.intent.sourceInput,
      },
      now: Date.now(),
    }),
  );
  if (result.kind !== "prepared") throw new Error("Expected preparation");
  data.db.transaction((tx) =>
    finishAgentTeamChatQueuePreparationInTransaction(tx, result.intent),
  );
}
function session(data: Fixture) {
  const now = Date.now();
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
      leaseTimeoutMs: 60_000,
      status: "active",
      leaseExpiresAt: now + 60_000,
      createdAt: now,
      updatedAt: now,
    })
    .run();
}
function state(data: Fixture) {
  return {
    intents: data.db.select().from(agentTeamChatIntents).all(),
    queue: data.db.select().from(queuedThreadMessages).all(),
    runs: data.db.select().from(queuedTaskRuns).all(),
    mutations: data.db.select().from(threadMessageMutations).all(),
  };
}

describe("captured team queue mutations", () => {
  it("replaces source under the same logical queue task, preserves dependent IDs and freezes the current route", () => {
    const data = fixture();
    const prefix = capture(data, "prefix");
    const old = capture(data);
    setQueuedThreadMessageGroupBoundary({
      db: data.db,
      notifier: noopNotifier,
      threadId: data.origin.id,
      groupBoundaryQueuedMessageId: old.queuedMessage.id,
      expectedGroupedPrefixQueuedMessageIds: [
        prefix.queuedMessage.id,
        old.queuedMessage.id,
      ],
    });
    const dependent = data.db.transaction((tx) =>
      createQueuedThreadMessageInTransaction(tx, {
        threadId: data.origin.id,
        providerId: "codex",
        providerSessionId: null,
        providerSwitchPolicy: "manual",
        dependsOnQueuedMessageIds: [old.queuedMessage.id],
        content: [{ type: "text", text: "Dependent", mentions: [] }],
        model: "native-model",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        waitingOn: null,
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: null,
      }),
    );
    const next = {
      ...data.definition,
      revision: 2,
      instructions: { rules: "New route", revision: 1 },
    };
    saveAgentTeamDefinition(data.db, { definition: next, expectedRevision: 1 });
    const args = replaceArgs(data, old);
    args.route = { ...data.route, snapshot: next };
    const result = replace(data, args);
    expect(result.kind).toBe("created");
    expect(result.intent.replacesIntentId).toBe(old.intent.id);
    expect(result.intent.snapshot).toEqual(next);
    expect(result.queuedMessage).toMatchObject({
      id: old.queuedMessage.id,
      sortKey: old.queuedMessage.sortKey,
      createdAt: old.queuedMessage.createdAt,
      serviceTier: "fast",
      clientLanguage: "ru",
      editHeldUntil: null,
    });
    expect(getAgentTeamChatIntent(data.db, old.intent.id)).toMatchObject({
      state: "cancelled",
      cancelledReason: "replaced",
      sourceInput: old.intent.sourceInput,
    });
    expect(
      data.db
        .select()
        .from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, old.queuedMessage.id))
        .get(),
    ).toMatchObject({
      state: "queued",
      teamIntentId: result.intent.id,
      requestId: null,
      providerId: null,
      teamLaunchId: null,
    });
    expect(
      getQueuedThreadMessage(data.db, dependent.id)?.dependsOnQueuedMessageIds,
    ).toEqual([old.queuedMessage.id]);
    expect(
      getQueuedThreadMessage(data.db, prefix.queuedMessage.id)?.groupWithNext,
    ).toBe(false);
    expect(data.db.select().from(threadTurnRequests).all()).toEqual([]);
    expect(data.db.select().from(agentTeamRequests).all()).toEqual([]);
  });
  it("preserves a compatible group during source replacement and detaches it on deletion", () => {
    const data = fixture();
    const prefix = capture(data, "prefix");
    const old = capture(data);
    setQueuedThreadMessageGroupBoundary({
      db: data.db,
      notifier: noopNotifier,
      threadId: data.origin.id,
      groupBoundaryQueuedMessageId: old.queuedMessage.id,
      expectedGroupedPrefixQueuedMessageIds: [
        prefix.queuedMessage.id,
        old.queuedMessage.id,
      ],
    });
    const result = replace(data, replaceArgs(data, old));
    expect(
      getQueuedThreadMessage(data.db, prefix.queuedMessage.id)?.groupWithNext,
    ).toBe(true);
    remove(
      data,
      deletion(
        data,
        { ...old, intent: result.intent, queuedMessage: result.queuedMessage! },
        "delete_grouped",
      ),
    );
    expect(
      getQueuedThreadMessage(data.db, prefix.queuedMessage.id)?.groupWithNext,
    ).toBe(false);
  });
  it("replays before binding checks, keeps old replacement identity after deletion, and never recreates a purged receipt", () => {
    const data = fixture();
    const old = capture(data);
    const args = replaceArgs(data, old);
    const result = replace(data, args);
    data.db.update(projectAgentTeamBindings).set({ teamId: null }).run();
    expect(replace(data, args)).toMatchObject({
      kind: "replayed",
      intent: { id: result.intent.id },
    });
    const deleted = deletion(
      data,
      { ...old, intent: result.intent, queuedMessage: result.queuedMessage! },
      "delete_replacement",
    );
    expect(remove(data, deleted)).toMatchObject({
      kind: "created",
      intent: { id: result.intent.id, state: "cancelled" },
    });
    expect(replace(data, args)).toMatchObject({
      kind: "replayed",
      intent: {
        id: result.intent.id,
        state: "cancelled",
        cancelledReason: "deleted",
      },
      queuedMessage: null,
    });
    const changed = {
      ...args,
      requestIdentity: { ...args.requestIdentity, serviceTier: "other" },
    };
    expect(() => replace(data, changed)).toThrow(
      "identity has already been used",
    );
    expect(deleteThread(data.db, noopNotifier, data.origin.id)).toBe(true);
    expect(() => replace(data, args)).toThrow("no longer available");
    expect(data.db.select().from(threadMessageMutations).all()).toHaveLength(3);
  });
  it("cancels the logical dependency task exactly once and keeps cancelled source audit", () => {
    const data = fixture();
    const old = capture(data);
    const args = deletion(data, old);
    const first = remove(data, args);
    const again = remove(data, args);
    expect(first.kind).toBe("created");
    expect(again).toMatchObject({
      kind: "replayed",
      intent: {
        id: old.intent.id,
        state: "cancelled",
        cancelledReason: "deleted",
      },
    });
    expect(getQueuedThreadMessage(data.db, old.queuedMessage.id)).toBeNull();
    expect(
      data.db
        .select()
        .from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, old.queuedMessage.id))
        .get(),
    ).toMatchObject({
      state: "cancelled",
      teamIntentId: old.intent.id,
      requestId: null,
    });
    expect(data.db.select().from(threadMessageMutations).all()).toHaveLength(2);
    expect(() =>
      remove(data, { ...args, clientMutationId: "new_delete" }),
    ).toThrow("admitted or cancelled");
  });
  it("rolls a stale route or cyclic dependency replacement back with its old source, order and receipt", () => {
    const data = fixture();
    const old = capture(data);
    const args = replaceArgs(data, old);
    const before = state(data);
    expect(() =>
      replace(data, {
        ...args,
        source: {
          ...args.source,
          dependsOnQueuedMessageIds: [old.queuedMessage.id],
        },
      }),
    ).toThrow("depend on itself");
    expect(state(data)).toEqual(before);
    saveAgentTeamDefinition(data.db, {
      definition: { ...data.definition, revision: 2 },
      expectedRevision: 1,
    });
    expect(() => replace(data, args)).toThrow("changed before capture");
    expect(state(data)).toEqual(before);
  });
  it("fences an in-flight old preparation, retains source pins and leaves the replacement unprepared", () => {
    const data = fixture();
    recordProjectAttachment(data.db, {
      projectId: PERSONAL_PROJECT_ID,
      storedPath: "old.txt",
      originalName: "old.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      createdAt: 1,
      readyAt: 1,
    });
    const old = capture(data, "file", {
      ...data.source,
      input: [{ type: "localFile", path: "old.txt", mimeType: "text/plain" }],
    });
    const now = Date.now();
    const claimed = data.db.transaction((tx) =>
      claimPendingAgentTeamChatPreparationInTransaction(tx, {
        intentId: old.intent.id,
        expectedGeneration: 0,
        claimToken: "old_claim",
        now,
        leaseUntil: now + 60_000,
      }),
    );
    if (claimed.kind !== "claimed") throw new Error("Expected claim");
    const result = replace(data, replaceArgs(data, old));
    expect(
      data.db.transaction((tx) =>
        completeAgentTeamChatPreparationInTransaction(tx, {
          intentId: old.intent.id,
          generation: claimed.claim.generation,
          claimToken: claimed.claim.claimToken,
          outcome: { kind: "prepared", executionInput: old.intent.sourceInput },
          now: Date.now(),
        }),
      ),
    ).toEqual({ kind: "stopped" });
    expect(result.intent.preparationState).toBe("pending");
    expect(
      data.db.select().from(agentTeamChatSourceAttachmentRefs).all(),
    ).toEqual([
      expect.objectContaining({
        intentId: old.intent.id,
        storedPath: "old.txt",
      }),
    ]);
  });
  it("rejects a claimed or admitted target and protects the replacement against stale deletes", () => {
    const data = fixture();
    const old = capture(data);
    prepare(data, old);
    session(data);
    const edit = replaceArgs(data, old);
    const deletionArgs = deletion(data, old);
    const claims = claimQueuedThreadMessageGroup(
      data.db,
      noopNotifier,
      old.queuedMessage.id,
      { kind: "explicit-send" },
    );
    if (claims === null) throw new Error("Expected claim");
    expect(() => replace(data, edit)).toThrow("already claimed");
    expect(() => remove(data, deletionArgs)).toThrow("already claimed");
    const admitted = data.db.transaction(
      (tx) =>
        admitPreparedAgentTeamChatGroupInTransaction(tx, {
          originThreadId: data.origin.id,
          claimed: claims.map(({ id, claimToken }) => ({ id, claimToken })),
          policy: "explicit-send",
          daemonSessionId: "session",
          now: Date.now(),
        }),
      { behavior: "immediate" },
    );
    expect(admitted.kind).toBe("admitted");
    expect(() => replace(data, edit)).toThrow("admitted or cancelled");
    expect(() => remove(data, deletionArgs)).toThrow("admitted or cancelled");
    expect(data.db.select().from(agentTeamChatLaunches).all()).toHaveLength(1);
    const fresh = fixture();
    const original = capture(fresh);
    const staleDelete = deletion(fresh, original);
    const replacement = replace(fresh, replaceArgs(fresh, original));
    expect(() => remove(fresh, staleDelete)).toThrow("admitted or cancelled");
    expect(
      getQueuedThreadMessage(fresh.db, original.queuedMessage.id)?.teamIntentId,
    ).toBe(replacement.intent.id);
  });
  it.each(["delete", "admit"] as const)(
    "serializes concurrent replacement and %s across independent SQLite writers",
    async (other) => {
      const data = fixture();
      const old = capture(data);
      prepare(data, old);
      session(data);
      const edit = replaceArgs(data, old);
      const removeArgs = deletion(data, old);
      const directory = mkdtempSync(join(tmpdir(), "team-queue-mutation-"));
      const path = join(directory, "db.sqlite");
      writeFileSync(path, data.db.$client.serialize());
      const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
      const workers: Worker[] = [];
      let ready = 0;
      try {
        const results = await Promise.all(
          ["replace", other].map(
            (operation) =>
              new Promise<{ kind: string }>((resolve, reject) => {
                const worker = new Worker(
                  new URL(
                    "./fixtures/agent-team-chat-queue-mutation-worker.cjs",
                    import.meta.url,
                  ),
                  {
                    execArgv: ["--conditions=source"],
                    workerData: {
                      databasePath: path,
                      barrier,
                      operation,
                      edit,
                      deletion: removeArgs,
                      connectionModule: fileURLToPath(
                        new URL("../src/connection.ts", import.meta.url),
                      ),
                      mutationModule: fileURLToPath(
                        new URL(
                          "../src/data/agent-team-chat-queue-mutations.ts",
                          import.meta.url,
                        ),
                      ),
                      queueModule: fileURLToPath(
                        new URL(
                          "../src/data/queued-thread-messages.ts",
                          import.meta.url,
                        ),
                      ),
                      launchModule: fileURLToPath(
                        new URL(
                          "../src/data/agent-team-chat-launches.ts",
                          import.meta.url,
                        ),
                      ),
                      notifierModule: fileURLToPath(
                        new URL("../src/notifier.ts", import.meta.url),
                      ),
                    },
                  },
                );
                workers.push(worker);
                worker.on("error", reject);
                worker.on(
                  "message",
                  (message: { ready?: boolean; result?: { kind: string } }) => {
                    if (message.ready && ++ready === 2) {
                      Atomics.store(new Int32Array(barrier), 0, 1);
                      Atomics.notify(new Int32Array(barrier), 0);
                    }
                    if (message.result) resolve(message.result);
                  },
                );
                worker.on("exit", (code) => {
                  if (code !== 0) reject(new Error("Worker exited " + code));
                });
              }),
          ),
        );
        expect(
          results.filter(
            (result) => result.kind === "created" || result.kind === "admitted",
          ),
        ).toHaveLength(1);
        expect(
          results.filter(
            (result) => result.kind === "conflict" || result.kind === "blocked",
          ),
        ).toHaveLength(1);
        const reopened = createConnection(path);
        opened.push(reopened);
        expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
        expect(
          reopened.select().from(agentTeamChatLaunches).all().length,
        ).toBeLessThanOrEqual(1);
        expect(reopened.select().from(threadTurnRequests).all()).toEqual([]);
      } finally {
        await Promise.all(workers.map((worker) => worker.terminate()));
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});
