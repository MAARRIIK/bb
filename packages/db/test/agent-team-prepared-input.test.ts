import { dropAgentTeamChatSchema } from "./helpers/rewind.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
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
  agentTeamTasks,
  agentTeamManagedInputs,
  agentTeamTaskResults,
  events,
  migrate,
  recordAgentTeamResultInTransaction,
  bindQueuedTaskRunsToTurnInTransaction,
  captureProviderAccountBindingInTransaction,
  createThread,
  createConnection,
  enqueueAgentTeamTaskInTransaction,
  environments,
  getAgentTeamRequest,
  getQueuedThreadMessage,
  hosts,
  noopNotifier,
  queuedThreadMessages,
  recordQueuedTaskRunsAdmittedInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  settleQueuedTaskRunsForTurnInTransaction,
  threadProviderAccountBindings,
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

const text = (value: string) => [
  { type: "text" as const, text: value, mentions: [] },
];
function prepare(
  data: ReturnType<typeof setup>,
  executionInput = text("Prepared private execution"),
) {
  return data.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, { ...data.args, executionInput }),
  );
}
function completed(data: ReturnType<typeof setup>, key: string) {
  const accepted = data.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, {
      ...data.args,
      originRequestId: key,
      idempotencyKey: key,
    }),
  );
  const thread = pending(data);
  const execution = enqueue(data, accepted.task.id, thread.id);
  const queue = getQueuedThreadMessage(data.db, execution.queuedMessageId)!;
  const requestId = encodeClientTurnRequestIdNumber({ value: 2123 });
  const turnId = "pre-migration-turn";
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
    tx.insert(events)
      .values({
        id: "migration-report",
        threadId: thread.id,
        scopeKind: "turn",
        turnId,
        providerId: "codex",
        providerSessionId: null,
        sequence: 10,
        type: "item/completed",
        itemKind: "agentMessage",
        itemId: "migration-report",
        data: JSON.stringify({
          item: {
            type: "agentMessage",
            id: "migration-report",
            text: "Durable",
          },
        }),
        createdAt: 1,
      })
      .run();
    settleQueuedTaskRunsForTurnInTransaction(tx, {
      threadId: thread.id,
      turnId,
      source,
      state: "succeeded",
      failureReason: null,
    });
    recordAgentTeamResultInTransaction(tx, {
      queuedMessageId: queue.id,
      requestId,
      turnId,
      source,
      terminalState: "succeeded",
      output: "Durable",
      outputEventSequence: 10,
      outputTruncated: false,
    });
  });
}

describe("frozen prepared team input", () => {
  it("keeps source private and freezes execution input for exact replay", () => {
    const data = setup();
    const created = prepare(data);
    const stored = getAgentTeamRequest(data.db, created.request.id)!;
    expect(stored.sourceInput).toEqual(data.args.input);
    expect(stored.input).toEqual(text("Prepared private execution"));
    expect(stored.executionHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      data.db.transaction((tx) =>
        acceptAgentTeamRequestInTransaction(tx, data.args),
      ).request,
    ).toEqual(stored);
    expect(prepare(data).request).toEqual(stored);
    expect(() => prepare(data, text("Changed execution"))).toThrow();
    expect(() =>
      data.db.transaction((tx) =>
        acceptAgentTeamRequestInTransaction(tx, {
          ...data.args,
          input: text("Changed source"),
        }),
      ),
    ).toThrow();
    expect(getAgentTeamRequest(data.db, created.request.id)).toEqual(stored);
    const thread = pending(data);
    const execution = enqueue(data, created.task.id, thread.id);
    expect(
      JSON.parse(
        getQueuedThreadMessage(data.db, execution.queuedMessageId)!.content,
      ),
    ).toEqual(stored.input);
    expect(
      JSON.stringify(
        getQueuedThreadMessage(data.db, execution.queuedMessageId),
      ),
    ).not.toContain(JSON.stringify(data.args.input));
  });
  it("never adopts a newly supplied execution input on an unprepared legacy replay", () => {
    const data = setup();
    const original = accept(data);
    expect(original.request.sourceInput).toBeNull();
    expect(original.request.executionHash).toBeNull();
    expect(() => prepare(data)).toThrow();
    expect(getAgentTeamRequest(data.db, original.request.id)?.input).toEqual(
      data.args.input,
    );
  });
  it("fails closed if stored execution input or hash was changed", () => {
    const data = setup();
    const created = prepare(data);
    data.db
      .update(agentTeamRequests)
      .set({ input: text("Tampered") })
      .where(eq(agentTeamRequests.id, created.request.id))
      .run();
    expect(() => getAgentTeamRequest(data.db, created.request.id)).toThrow();
    expect(() => accept(data)).toThrow();
    expect(data.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
  });
  it("rejects over-budget source or execution without accepting a task", () => {
    for (const kind of ["source", "execution"] as const) {
      const data = setup();
      const oversized = Array.from({ length: 129 }, () => text("x")[0]!);
      expect(() =>
        data.db.transaction((tx) =>
          acceptAgentTeamRequestInTransaction(tx, {
            ...data.args,
            ...(kind === "source"
              ? { input: oversized }
              : { executionInput: oversized }),
          }),
        ),
      ).toThrow();
      expect(data.db.select().from(agentTeamRequests).all()).toEqual([]);
      expect(data.db.select().from(agentTeamTasks).all()).toEqual([]);
    }
  });
  it("migrates populated historical 0181 twice with related rows preserved after reopen", async () => {
    const data = setup();
    const queued = accept(data);
    const thread = pending(data);
    enqueue(data, queued.task.id, thread.id);
    completed(data, "completed");
    const before = {
      requests: data.db.select().from(agentTeamRequests).all(),
      tasks: data.db.select().from(agentTeamTasks).all(),
      executions: data.db.select().from(agentTeamTaskExecutions).all(),
      inputs: data.db.select().from(agentTeamManagedInputs).all(),
      results: data.db.select().from(agentTeamTaskResults).all(),
      queue: data.db.select().from(queuedThreadMessages).all(),
      bindings: data.db.select().from(threadProviderAccountBindings).all(),
    };
    expect(before.results).toHaveLength(1);
    expect(before.queue).toHaveLength(1);
    dropAgentTeamChatSchema(data.db);
    data.db.$client.exec(
      readFileSync(
        new URL(
          "./fixtures/0181_agent_team_prepared_input.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const migration = readMigrationFiles({
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
    }).find((entry) =>
      entry.sql.some((statement) =>
        statement.includes("agent_team_requests_prepared_input_check"),
      ),
    );
    if (!migration) throw new Error("Prepared input migration missing");
    data.db.$client
      .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
      .run(migration.folderMillis);
    migrate(data.db);
    migrate(data.db);
    const directory = mkdtempSync(join(tmpdir(), "bb-prepared-migration-"));
    const path = join(directory, "db.sqlite");
    try {
      await data.db.$client.backup(path);
      data.db.$client.close();
      open.splice(open.indexOf(data.db), 1);
      const reopened = createConnection(path);
      try {
        expect(reopened.select().from(agentTeamRequests).all()).toEqual(
          before.requests.map((row) => ({
            ...row,
            sourceInput: null,
            permissionCeiling: null,
            executionHash: null,
          })),
        );
        expect(reopened.select().from(agentTeamTasks).all()).toEqual(
          before.tasks,
        );
        expect(reopened.select().from(agentTeamTaskExecutions).all()).toEqual(
          before.executions,
        );
        expect(reopened.select().from(agentTeamManagedInputs).all()).toEqual(
          before.inputs,
        );
        expect(reopened.select().from(agentTeamTaskResults).all()).toEqual(
          before.results,
        );
        expect(reopened.select().from(queuedThreadMessages).all()).toEqual(
          before.queue,
        );
        expect(
          reopened.select().from(threadProviderAccountBindings).all(),
        ).toEqual(before.bindings);
        expect(
          reopened.$client.prepare("PRAGMA foreign_key_check").all(),
        ).toEqual([]);
      } finally {
        reopened.$client.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
