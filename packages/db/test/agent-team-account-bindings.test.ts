import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import { createMigratedConnection } from "../src/testing.js";
import {
  acceptAgentTeamRequestInTransaction,
  agentTeamRequests,
  agentTeamTaskExecutions,
  assertAgentTeamDispatchInTransaction,
  assertProviderAccountBindingCurrent,
  bindQueuedTaskRunsToTurnInTransaction,
  cancelAgentTeamTaskTree,
  captureProviderAccountBindingInTransaction,
  createThread,
  createConnection,
  enqueueAgentTeamContinuationInTransaction,
  enqueueAgentTeamTaskInTransaction,
  environments,
  getAgentTeamManagedInputByQueue,
  getAgentTeamRequest,
  getQueuedThreadMessage,
  getThreadProviderAccountBinding,
  hosts,
  noopNotifier,
  providerAccountBindings,
  queuedThreadMessages,
  recordManagedYieldInTransaction,
  recordQueuedTaskRunsAdmittedInTransaction,
  reserveAgentTeamChildTaskInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  settleQueuedTaskRunsForTurnInTransaction,
  threadProviderAccountBindings,
  threads,
  type DbConnection,
} from "../src/index.js";

const open: DbConnection[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.$client.close();
});
const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "a".repeat(64) },
  account: { id: "workspace", userId: "user" },
};
function setup(bound = true) {
  const db = createMigratedConnection();
  open.push(db);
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
      id: "env",
      hostId: "host",
      projectId: PERSONAL_PROJECT_ID,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  const origin = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "env",
    providerId: "codex",
    status: "idle",
  });
  const binding = db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: "host",
      providerId: "codex",
      identity,
    }),
  ).binding;
  const role = (id: string, isLead: boolean) => ({
    id,
    name: id,
    kind: isLead ? "orchestrator" : "worker",
    providerId: "codex",
    model: "model",
    reasoningLevel: "medium",
    permissionMode: "full",
    accountBindingId: bound ? binding.id : null,
    instructions: { systemPrompt: "", rules: "", revision: 0 },
    delegation: {
      enabled: isLead,
      allowedRoleIds: isLead ? ["worker"] : [],
      maxChildren: isLead ? 1 : 0,
      maxConcurrentChildren: isLead ? 1 : 0,
    },
  });
  const team = agentTeamDefinitionSchema.parse({
    id: "team",
    name: "Team",
    projectId: PERSONAL_PROJECT_ID,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 2, maxDepth: 1 },
    roles: [role("lead", true), role("worker", false)],
    edges: [],
  });
  saveAgentTeamDefinition(db, { definition: team, expectedRevision: null });
  setProjectAgentTeam(db, {
    projectId: PERSONAL_PROJECT_ID,
    teamId: team.id,
    expectedRevision: null,
  });
  const args = {
    projectId: PERSONAL_PROJECT_ID,
    originThreadId: origin.id,
    originRequestId: "req",
    idempotencyKey: "key",
    input: [{ type: "text" as const, text: "Run", mentions: [] }],
    permissionCeiling: "full" as const,
  };
  return { db, origin, binding, team, args };
}
function accept(data: ReturnType<typeof setup>) {
  return data.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, data.args),
  );
}
function pending(data: ReturnType<typeof setup>) {
  return createThread(data.db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "env",
    providerId: "codex",
    parentThreadId: data.origin.id,
    status: "pending",
  });
}
function enqueue(
  data: ReturnType<typeof setup>,
  taskId: string,
  threadId: string,
) {
  return data.db.transaction((tx) =>
    enqueueAgentTeamTaskInTransaction(tx, {
      taskId,
      taskGeneration: 0,
      requestGeneration: 0,
      threadId,
    }),
  );
}
function revoke(data: ReturnType<typeof setup>) {
  data.db
    .update(providerAccountBindings)
    .set({ revokedAt: Date.now() })
    .where(eq(providerAccountBindings.id, data.binding.id))
    .run();
}

describe("accepted team role account bindings", () => {
  it("snapshots every selected role and binds the root to its exact snapshot", () => {
    const data = setup();
    const accepted = accept(data);
    const request = getAgentTeamRequest(data.db, accepted.request.id)!;
    expect(request.roleAccountBindings).toMatchObject({
      lead: {
        bindingId: data.binding.id,
        hostId: "host",
        providerId: "codex",
        identity,
      },
      worker: { bindingId: data.binding.id, identity },
    });
    const thread = pending(data);
    const execution = enqueue(data, accepted.task.id, thread.id);
    expect(getThreadProviderAccountBinding(data.db, thread.id)).toEqual(
      request.roleAccountBindings!.lead,
    );
    expect(
      data.db.transaction((tx) =>
        assertAgentTeamDispatchInTransaction(tx, {
          threadId: thread.id,
          queuedMessageIds: [execution.queuedMessageId],
        }),
      ),
    ).not.toBeNull();
    revoke(data);
    expect(
      getAgentTeamRequest(data.db, accepted.request.id)?.roleAccountBindings,
    ).toEqual(request.roleAccountBindings);
    expect(
      data.db.transaction((tx) =>
        acceptAgentTeamRequestInTransaction(tx, data.args),
      ).request.id,
    ).toBe(accepted.request.id);
    expect(() =>
      data.db.transaction((tx) =>
        assertAgentTeamDispatchInTransaction(tx, {
          threadId: thread.id,
          queuedMessageIds: [execution.queuedMessageId],
        }),
      ),
    ).toThrow();
  });
  it("preserves bound and legacy snapshots after closing and reopening a SQLite backup", async () => {
    const data = setup();
    const accepted = accept(data);
    const thread = pending(data);
    const execution = enqueue(data, accepted.task.id, thread.id);
    const request = getAgentTeamRequest(data.db, accepted.request.id)!;
    const snapshot = getThreadProviderAccountBinding(data.db, thread.id)!;
    const queue = getQueuedThreadMessage(data.db, execution.queuedMessageId)!;
    const legacy = data.db.transaction((tx) =>
      acceptAgentTeamRequestInTransaction(tx, {
        ...data.args,
        originRequestId: "legacy-request",
        idempotencyKey: "legacy-key",
      }),
    );
    data.db
      .update(agentTeamRequests)
      .set({ roleAccountBindings: null })
      .where(eq(agentTeamRequests.id, legacy.request.id))
      .run();
    const directory = mkdtempSync(join(tmpdir(), "bb-team-binding-reopen-"));
    const path = join(directory, "backup.sqlite");
    try {
      await data.db.$client.backup(path);
      data.db.$client.close();
      open.splice(open.indexOf(data.db), 1);
      const reopened = createConnection(path);
      try {
        expect(
          getAgentTeamRequest(reopened, accepted.request.id)
            ?.roleAccountBindings,
        ).toEqual(request.roleAccountBindings);
        expect(getThreadProviderAccountBinding(reopened, thread.id)).toEqual(
          snapshot,
        );
        expect(
          getQueuedThreadMessage(reopened, execution.queuedMessageId),
        ).toEqual(queue);
        expect(() =>
          assertProviderAccountBindingCurrent(reopened, snapshot),
        ).not.toThrow();
        expect(
          getAgentTeamRequest(reopened, legacy.request.id)?.roleAccountBindings,
        ).toBeNull();
        reopened
          .update(providerAccountBindings)
          .set({ revokedAt: 1 })
          .where(eq(providerAccountBindings.id, data.binding.id))
          .run();
        expect(() =>
          assertProviderAccountBindingCurrent(reopened, snapshot),
        ).toThrow();
        expect(
          getAgentTeamRequest(reopened, accepted.request.id)
            ?.roleAccountBindings,
        ).toEqual(request.roleAccountBindings);
        expect(getThreadProviderAccountBinding(reopened, thread.id)).toEqual(
          snapshot,
        );
        expect(
          getAgentTeamRequest(reopened, legacy.request.id)?.roleAccountBindings,
        ).toBeNull();
      } finally {
        reopened.$client.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it("rejects revocation before enqueue without binding or creating a queue", () => {
    const data = setup();
    const accepted = accept(data);
    const thread = pending(data);
    revoke(data);
    expect(() => enqueue(data, accepted.task.id, thread.id)).toThrow();
    expect(getThreadProviderAccountBinding(data.db, thread.id)).toBeNull();
    expect(data.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
    expect(data.db.select().from(queuedThreadMessages).all()).toEqual([]);
  });
  it("rejects an execution whose persisted account differs from its accepted role", () => {
    const data = setup();
    const accepted = accept(data);
    const thread = pending(data);
    const execution = enqueue(data, accepted.task.id, thread.id);
    const other = data.db.transaction((tx) =>
      captureProviderAccountBindingInTransaction(tx, {
        hostId: "host",
        providerId: "codex",
        identity: { ...identity, account: { id: "other", userId: "user" } },
      }),
    ).binding;
    const previous = getThreadProviderAccountBinding(data.db, thread.id)!;
    data.db
      .update(threadProviderAccountBindings)
      .set({
        snapshot: {
          ...previous,
          bindingId: other.id,
          identity: other.identity,
        },
      })
      .where(eq(threadProviderAccountBindings.threadId, thread.id))
      .run();
    expect(() =>
      data.db.transaction((tx) =>
        assertAgentTeamDispatchInTransaction(tx, {
          threadId: thread.id,
          queuedMessageIds: [execution.queuedMessageId],
        }),
      ),
    ).toThrow();
  });
  it("refuses legacy null snapshots for bound roles but permits unbound legacy roles", () => {
    for (const bound of [true, false]) {
      const data = setup(bound);
      const accepted = accept(data);
      const thread = pending(data);
      data.db
        .update(agentTeamRequests)
        .set({ roleAccountBindings: null })
        .where(eq(agentTeamRequests.id, accepted.request.id))
        .run();
      if (bound) {
        expect(() => enqueue(data, accepted.task.id, thread.id)).toThrow();
        expect(data.db.select().from(agentTeamTaskExecutions).all()).toEqual(
          [],
        );
      } else {
        const execution = enqueue(data, accepted.task.id, thread.id);
        expect(getThreadProviderAccountBinding(data.db, thread.id)).toBeNull();
        expect(
          data.db.transaction((tx) =>
            assertAgentTeamDispatchInTransaction(tx, {
              threadId: thread.id,
              queuedMessageIds: [execution.queuedMessageId],
            }),
          ),
        ).not.toBeNull();
      }
    }
  });
  it("does not resume a yielded execution after its account is revoked", () => {
    const data = setup();
    const accepted = accept(data);
    const thread = pending(data);
    const execution = enqueue(data, accepted.task.id, thread.id);
    const child = data.db.transaction((tx) =>
      reserveAgentTeamChildTaskInTransaction(tx, {
        parentTaskId: accepted.task.id,
        parentGeneration: 0,
        requestGeneration: 0,
        delegationKey: "child",
        roleId: "worker",
        prompt: "Work",
      }),
    );
    const queue = getQueuedThreadMessage(data.db, execution.queuedMessageId)!;
    const input = getAgentTeamManagedInputByQueue(data.db, queue.id)!;
    const requestId = encodeClientTurnRequestIdNumber({ value: 1001 });
    const turnId = "turn-1001";
    const source = { providerId: "codex", providerSessionId: null };
    data.db.transaction((tx) => {
      recordQueuedTaskRunsAdmittedInTransaction(tx, {
        queuedMessages: [queue],
        requestId,
        threadId: thread.id,
        source,
      });
      tx.delete(queuedThreadMessages)
        .where(eq(queuedThreadMessages.id, queue.id))
        .run();
      bindQueuedTaskRunsToTurnInTransaction(tx, {
        threadId: thread.id,
        requestId,
        turnId,
        source,
      });
      tx.update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, thread.id))
        .run();
      recordManagedYieldInTransaction(tx, {
        inputId: input.id,
        requestId,
        turnId,
        source,
        awaitedTaskIds: [child.id],
      });
      settleQueuedTaskRunsForTurnInTransaction(tx, {
        threadId: thread.id,
        turnId,
        source,
        state: "succeeded",
        failureReason: null,
      });
      tx.update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, thread.id))
        .run();
    });
    cancelAgentTeamTaskTree(data.db, {
      taskId: child.id,
      expectedGeneration: 0,
    });
    revoke(data);
    expect(() =>
      data.db.transaction((tx) =>
        enqueueAgentTeamContinuationInTransaction(tx, {
          yieldInputId: input.id,
        }),
      ),
    ).toThrow();
    expect(data.db.select().from(queuedThreadMessages).all()).toEqual([]);
  });
});
