import { and, eq, inArray } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentTeamChatIntents,
  events,
  threads,
  agentTeamChatLaunches,
  agentTeamRequests,
  captureAgentTeamChatIntentInTransaction,
  claimQueuedThreadMessageGroup,
  createQueuedThreadMessage,
  getAgentTeamChatIntent,
  getQueuedThreadMessage,
  projectAgentTeamBindings,
  queuedTaskRuns,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threadTurnRequests,
  admitPreparedAgentTeamChatGroupInTransaction,
} from "@bb/db";
import { agentTeamDefinitionSchema, type PromptInput } from "@bb/domain";
import { resolvePluginMention } from "../../src/services/plugins/plugin-agent-contributions.js";
import { prepareAndWakeAgentTeamChatIntent } from "../../src/services/teams/agent-team-chat-entry.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { seedThreadIdentity } from "../helpers/seed.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { readJson } from "../helpers/json.js";

vi.mock(
  "../../src/services/plugins/plugin-agent-contributions.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../src/services/plugins/plugin-agent-contributions.js")
    >()),
    resolvePluginMention: vi.fn(),
  }),
);
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(resolvePluginMention).mockReset();
});

function configuredOrigin(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  const definition = agentTeamDefinitionSchema.parse({
    id: "queue-edit-team",
    name: "Queue edit team",
    projectId: data.thread.projectId,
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
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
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
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  return { ...data, definition };
}
function fixture(harness: TestAppHarness) {
  const data = configuredOrigin(harness);
  const definition = data.definition;
  const captured = harness.db.transaction(
    (tx) =>
      captureAgentTeamChatIntentInTransaction(tx, {
        projectId: data.thread.projectId,
        originThreadId: data.thread.id,
        clientMessageId: "initial_queue_message",
        identity: {
          operation: "queue-create",
          clientMutationId: "initial_queue_mutation",
        },
        source: {
          input: [{ type: "text", text: "Original", mentions: [] }],
          deliveryMode: "queue",
          sendAt: Date.now() + 3_600_000,
          dependsOnQueuedMessageIds: [],
          clientLanguage: "ru",
          permissionCeiling: "full",
          serviceTier: "fast",
          requestedEnvironmentIntent: null,
        },
        route: {
          snapshot: definition,
          roleAccountBindings: {},
          originHostId: data.host.id,
          originEnvironmentIntent: {
            type: "reuse",
            environmentId: data.environment.id,
          },
        },
        now: Date.now(),
      }),
    { behavior: "immediate" },
  );
  if (captured.kind !== "created") throw new Error("Expected capture");
  return { ...data, definition, captured };
}
function mentionedInput(): PromptInput[] {
  return [
    {
      type: "text",
      text: "@Task",
      mentions: [
        {
          start: 0,
          end: 5,
          resource: {
            kind: "plugin",
            pluginId: "queue-edit-fixture",
            itemId: "task",
            label: "Task",
          },
        },
      ],
    },
  ];
}
function patchPayload(
  data: ReturnType<typeof fixture>,
  suffix: string,
  input: PromptInput[] = mentionedInput(),
) {
  return {
    clientMutationId: "patch_" + suffix,
    clientMessageId: "message_" + suffix,
    expectedIntentId: data.captured.intent.id,
    expectedUpdatedAt: data.captured.queuedMessage.updatedAt,
    input,
  };
}
function patch(
  harness: TestAppHarness,
  data: ReturnType<typeof fixture>,
  payload: object,
) {
  return harness.app.request(
    `/api/v1/threads/${data.thread.id}/queued-messages/${data.captured.queuedMessage.id}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
}
function remove(
  harness: TestAppHarness,
  data: ReturnType<typeof fixture>,
  query: {
    clientMutationId: string;
    expectedIntentId: string;
    expectedUpdatedAt: number;
  },
) {
  const search = new URLSearchParams({
    clientMutationId: query.clientMutationId,
    expectedIntentId: query.expectedIntentId,
    expectedUpdatedAt: String(query.expectedUpdatedAt),
  });
  return harness.app.request(
    `/api/v1/threads/${data.thread.id}/queued-messages/${data.captured.queuedMessage.id}?${search}`,
    { method: "DELETE" },
  );
}
function intentFor(harness: TestAppHarness, queueId: string) {
  const queue = getQueuedThreadMessage(harness.db, queueId);
  if (queue?.teamIntentId == null) throw new Error("Expected team queue");
  return getAgentTeamChatIntent(harness.db, queue.teamIntentId)!;
}

describe("ordinary captured team queue PATCH/DELETE", () => {
  it("replaces before enrichment, prepares once and returns the original receipt on retries after rebind or another replacement", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      vi.mocked(resolvePluginMention).mockResolvedValue({
        ok: true,
        context: "Private edited context",
        images: [],
      });
      const payload = patchPayload(data, "first");
      const changed = await patch(harness, data, payload);
      expect(
        changed.status,
        JSON.stringify(await readJson(changed.clone())),
      ).toBe(200);
      const body = await readJson(changed);
      expect(body).toMatchObject({
        id: data.captured.queuedMessage.id,
        targetKind: "team",
        serviceTier: "fast",
      });
      expect(JSON.stringify(body)).not.toContain("Private edited context");
      const firstIntent = intentFor(harness, data.captured.queuedMessage.id);
      expect(firstIntent.preparationState).toBe("prepared");
      expect(firstIntent.executionInput).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            visibility: "agent-only",
            text: expect.stringContaining("Private edited context"),
          }),
        ]),
      );
      expect(resolvePluginMention).toHaveBeenCalledTimes(1);
      harness.db
        .update(projectAgentTeamBindings)
        .set({ teamId: null })
        .where(eq(projectAgentTeamBindings.projectId, data.thread.projectId))
        .run();
      const replay = await patch(harness, data, payload);
      expect(replay.status).toBe(200);
      expect(await readJson(replay)).toMatchObject({
        id: data.captured.queuedMessage.id,
        content: mentionedInput(),
      });
      expect(resolvePluginMention).toHaveBeenCalledTimes(1);
      harness.db
        .update(projectAgentTeamBindings)
        .set({ teamId: data.definition.id })
        .where(eq(projectAgentTeamBindings.projectId, data.thread.projectId))
        .run();
      const current = getQueuedThreadMessage(
        harness.db,
        data.captured.queuedMessage.id,
      )!;
      const second = await patch(harness, data, {
        ...payload,
        clientMutationId: "patch_second",
        clientMessageId: "message_second",
        expectedIntentId: firstIntent.id,
        expectedUpdatedAt: current.updatedAt,
        input: [{ type: "text", text: "Newer replacement", mentions: [] }],
      });
      expect(second.status).toBe(200);
      const historic = await patch(harness, data, payload);
      expect(historic.status).toBe(200);
      expect(await readJson(historic)).toEqual({
        kind: "historical-team-mutation",
        receipt: {
          clientMutationId: "patch_first",
          clientMessageId: "message_first",
          intentId: firstIntent.id,
          queuedMessageId: current.id,
          state: "cancelled",
          cancelledReason: "replaced",
        },
      });
      const conflict = await patch(harness, data, {
        ...payload,
        input: [{ type: "text", text: "Changed retry", mentions: [] }],
      });
      expect(conflict.status).toBe(409);
      expect(resolvePluginMention).toHaveBeenCalledTimes(1);
      expect(harness.db.select().from(threadTurnRequests).all()).toEqual([]);
      expect(harness.db.select().from(agentTeamRequests).all()).toEqual([]);
    });
  });
  it("deletes idempotently and rejects a stale expected intent without deleting a later replacement", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const edited = await patch(
        harness,
        data,
        patchPayload(data, "delete_target", [
          { type: "text", text: "Replacement", mentions: [] },
        ]),
      );
      expect(edited.status).toBe(200);
      const next = intentFor(harness, data.captured.queuedMessage.id);
      const queue = getQueuedThreadMessage(
        harness.db,
        data.captured.queuedMessage.id,
      )!;
      const stale = await remove(harness, data, {
        clientMutationId: "delete_stale",
        expectedIntentId: data.captured.intent.id,
        expectedUpdatedAt: data.captured.queuedMessage.updatedAt,
      });
      expect(stale.status).toBe(409);
      expect(getQueuedThreadMessage(harness.db, queue.id)?.teamIntentId).toBe(
        next.id,
      );
      const query = {
        clientMutationId: "delete_exact",
        expectedIntentId: next.id,
        expectedUpdatedAt: queue.updatedAt,
      };
      const deleted = await remove(harness, data, query);
      expect(deleted.status).toBe(200);
      expect(getQueuedThreadMessage(harness.db, queue.id)).toBeNull();
      harness.db.update(projectAgentTeamBindings).set({ teamId: null }).run();
      const replay = await remove(harness, data, query);
      expect(replay.status).toBe(200);
      expect(await readJson(replay)).toEqual(await readJson(deleted));
      expect(
        harness.db
          .select()
          .from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, queue.id))
          .get(),
      ).toMatchObject({
        state: "cancelled",
        teamIntentId: next.id,
        requestId: null,
      });
      expect(resolvePluginMention).not.toHaveBeenCalled();
    });
  });
  it("requires identities before callbacks and rejects ordinary mutations after actual team admission", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const missing = await patch(harness, data, {
        expectedUpdatedAt: data.captured.queuedMessage.updatedAt,
        input: mentionedInput(),
      });
      expect(missing.status).toBe(400);
      expect(resolvePluginMention).not.toHaveBeenCalled();
      await prepareAndWakeAgentTeamChatIntent(harness.deps, {
        intentId: data.captured.intent.id,
        originThreadId: data.thread.id,
      });
      const queue = getQueuedThreadMessage(
        harness.db,
        data.captured.queuedMessage.id,
      )!;
      const payload = {
        ...patchPayload(data, "too_late"),
        expectedUpdatedAt: queue.updatedAt,
      };
      const claims = claimQueuedThreadMessageGroup(
        harness.db,
        harness.deps.hub,
        queue.id,
        { kind: "explicit-send" },
      );
      if (claims === null) throw new Error("Expected claim");
      const admitted = harness.db.transaction(
        (tx) =>
          admitPreparedAgentTeamChatGroupInTransaction(tx, {
            originThreadId: data.thread.id,
            claimed: claims.map(({ id, claimToken }) => ({ id, claimToken })),
            policy: "explicit-send",
            daemonSessionId: data.session.id,
            now: Date.now(),
          }),
        { behavior: "immediate" },
      );
      expect(admitted.kind).toBe("admitted");
      expect((await patch(harness, data, payload)).status).toBe(409);
      expect(
        (
          await remove(harness, data, {
            clientMutationId: "delete_too_late",
            expectedIntentId: data.captured.intent.id,
            expectedUpdatedAt: queue.updatedAt,
          })
        ).status,
      ).toBe(409);
      expect(
        harness.db.select().from(agentTeamChatLaunches).all(),
      ).toHaveLength(1);
      expect(resolvePluginMention).not.toHaveBeenCalled();
    });
  });
  it("preserves native legacy update/delete and rejects accepted team identity fields on a native target", async () => {
    await withTestHarness(async (harness) => {
      const data = seedProviderTransitionInput(harness);
      const queue = createQueuedThreadMessage(harness.db, harness.deps.hub, {
        threadId: data.thread.id,
        providerId: "codex",
        providerSessionId: null,
        providerSwitchPolicy: "manual",
        dependsOnQueuedMessageIds: [],
        content: [{ type: "text", text: "Native original", mentions: [] }],
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        serviceTier: "default",
        waitingOn: { kind: "thread-busy" },
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: null,
      });
      const url = `/api/v1/threads/${data.thread.id}/queued-messages/${queue.id}`;
      const request = (payload: object) =>
        harness.app.request(url, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
      const forbidden = await request({
        expectedUpdatedAt: queue.updatedAt,
        clientMutationId: "native_should_reject",
        clientMessageId: "native_message",
        input: [{ type: "text", text: "Ignored identity", mentions: [] }],
      });
      expect(forbidden.status).toBe(400);
      const updated = await request({
        expectedUpdatedAt: queue.updatedAt,
        input: [{ type: "text", text: "Native edited", mentions: [] }],
      });
      expect(updated.status).toBe(200);
      expect(await readJson(updated)).toMatchObject({
        id: queue.id,
        targetKind: "provider",
        content: [{ type: "text", text: "Native edited", mentions: [] }],
      });
      const deleted = await harness.app.request(url, { method: "DELETE" });
      expect(deleted.status).toBe(200);
      expect(getQueuedThreadMessage(harness.db, queue.id)).toBeNull();
      expect(resolvePluginMention).not.toHaveBeenCalled();
    });
  });
  it("replays an initial scheduled send after deletion as cancelled without another resolver or user bubble", async () => {
    await withTestHarness(async (harness) => {
      const data = configuredOrigin(harness);
      vi.mocked(resolvePluginMention).mockResolvedValue({
        ok: true,
        context: "Original send context",
        images: [],
      });
      const originalPayload = {
        clientMutationId: "original_send_mutation",
        clientMessageId: "original_send_message",
        input: mentionedInput(),
        mode: "auto",
        sendAt: Date.now() + 3_600_000,
        permissionMode: "full",
        serviceTier: "fast",
      };
      const submit = () =>
        harness.app.request(`/api/v1/threads/${data.thread.id}/send`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(originalPayload),
        });
      const accepted = await submit();
      expect(
        accepted.status,
        JSON.stringify(await readJson(accepted.clone())),
      ).toBe(200);
      const intent = harness.db
        .select()
        .from(agentTeamChatIntents)
        .where(
          and(
            eq(agentTeamChatIntents.originThreadId, data.thread.id),
            eq(
              agentTeamChatIntents.clientMessageId,
              originalPayload.clientMessageId,
            ),
          ),
        )
        .get();
      if (intent === undefined)
        throw new Error("Expected original send intent");
      const queue = getQueuedThreadMessage(harness.db, intent.queuedMessageId)!;
      const search = new URLSearchParams({
        clientMutationId: "delete_original_send",
        expectedIntentId: intent.id,
        expectedUpdatedAt: String(queue.updatedAt),
      });
      const deleted = await harness.app.request(
        `/api/v1/threads/${data.thread.id}/queued-messages/${queue.id}?${search}`,
        { method: "DELETE" },
      );
      expect(deleted.status).toBe(200);
      const bubbles = () =>
        harness.db
          .select()
          .from(events)
          .where(
            and(
              eq(events.threadId, data.thread.id),
              inArray(events.type, [
                "client/team/requested",
                "client/turn/requested",
              ]),
            ),
          )
          .all();
      const before = bubbles();
      expect(before).toEqual([]);
      expect(resolvePluginMention).toHaveBeenCalledTimes(1);
      const replay = await submit();
      expect(replay.status).toBe(409);
      expect(await readJson(replay)).toMatchObject({
        code: "team_message_cancelled",
      });
      expect(resolvePluginMention).toHaveBeenCalledTimes(1);
      expect(bubbles()).toEqual(before);
      expect(getQueuedThreadMessage(harness.db, queue.id)).toBeNull();
      expect(harness.db.select().from(threadTurnRequests).all()).toEqual([]);
    });
  });
  it("replays an initial queue-create after replacement as cancelled and leaves the newer row unchanged", async () => {
    await withTestHarness(async (harness) => {
      const data = configuredOrigin(harness);
      harness.db
        .update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, data.thread.id))
        .run();
      vi.mocked(resolvePluginMention).mockResolvedValue({
        ok: true,
        context: "Original queue context",
        images: [],
      });
      const originalPayload = {
        clientMutationId: "original_queue_mutation",
        clientMessageId: "original_queue_message",
        input: mentionedInput(),
        permissionMode: "full",
        serviceTier: "fast",
      };
      const submit = () =>
        harness.app.request(
          `/api/v1/threads/${data.thread.id}/queued-messages`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(originalPayload),
          },
        );
      const accepted = await submit();
      expect(
        accepted.status,
        JSON.stringify(await readJson(accepted.clone())),
      ).toBe(201);
      const intent = harness.db
        .select()
        .from(agentTeamChatIntents)
        .where(
          and(
            eq(agentTeamChatIntents.originThreadId, data.thread.id),
            eq(
              agentTeamChatIntents.clientMessageId,
              originalPayload.clientMessageId,
            ),
          ),
        )
        .get();
      if (intent === undefined)
        throw new Error("Expected original queue intent");
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: data.thread.id,
      });
      const queue = getQueuedThreadMessage(harness.db, intent.queuedMessageId)!;
      const edited = await harness.app.request(
        `/api/v1/threads/${data.thread.id}/queued-messages/${queue.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            clientMutationId: "newer_queue_mutation",
            clientMessageId: "newer_queue_message",
            expectedIntentId: intent.id,
            expectedUpdatedAt: queue.updatedAt,
            input: [{ type: "text", text: "Newer row source", mentions: [] }],
          }),
        },
      );
      expect(
        edited.status,
        JSON.stringify(await readJson(edited.clone())),
      ).toBe(200);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: data.thread.id,
      });
      const newer = getQueuedThreadMessage(harness.db, queue.id)!;
      expect(newer.teamIntentId).not.toBe(intent.id);
      expect(newer.content).toContain("Newer row source");
      const bubbles = () =>
        harness.db
          .select()
          .from(events)
          .where(
            and(
              eq(events.threadId, data.thread.id),
              inArray(events.type, [
                "client/team/requested",
                "client/turn/requested",
              ]),
            ),
          )
          .all();
      const before = bubbles();
      expect(before).toEqual([]);
      expect(resolvePluginMention).toHaveBeenCalledTimes(1);
      const replay = await submit();
      expect(replay.status).toBe(409);
      expect(await readJson(replay)).toMatchObject({
        code: "team_message_cancelled",
      });
      expect(resolvePluginMention).toHaveBeenCalledTimes(1);
      expect(bubbles()).toEqual(before);
      expect(getQueuedThreadMessage(harness.db, queue.id)).toEqual(newer);
      expect(harness.db.select().from(threadTurnRequests).all()).toEqual([]);
    });
  });
  it.each(["replace", "delete"] as const)(
    "projects a blocked initial send through its own cancelled receipt after %s",
    async (operation) => {
      await withTestHarness(async (harness) => {
        const data = configuredOrigin(harness);
        let entered!: () => void;
        let release!: () => void;
        const resolving = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const blocked = new Promise<void>((resolve) => {
          release = resolve;
        });
        vi.mocked(resolvePluginMention).mockImplementationOnce(async () => {
          entered();
          await blocked;
          return { ok: true, context: "Late original context", images: [] };
        });
        const originalPayload = {
          clientMutationId: "blocked_original_mutation",
          clientMessageId: "blocked_original_message",
          input: mentionedInput(),
          mode: "auto",
          sendAt: Date.now() + 3_600_000,
          permissionMode: "full",
          serviceTier: "fast",
        };
        const initialResponse = harness.app.request(
          `/api/v1/threads/${data.thread.id}/send`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(originalPayload),
          },
        );
        await resolving;
        try {
          const intent = harness.db
            .select()
            .from(agentTeamChatIntents)
            .where(
              and(
                eq(agentTeamChatIntents.originThreadId, data.thread.id),
                eq(
                  agentTeamChatIntents.clientMessageId,
                  originalPayload.clientMessageId,
                ),
              ),
            )
            .get();
          if (intent === undefined)
            throw new Error("Expected blocked original intent");
          expect(intent.preparationState).toBe("resolving");
          const queued = getQueuedThreadMessage(
            harness.db,
            intent.queuedMessageId,
          )!;
          const target = {
            clientMutationId: "concurrent_" + operation,
            expectedIntentId: intent.id,
            expectedUpdatedAt: queued.updatedAt,
          };
          const url = `/api/v1/threads/${data.thread.id}/queued-messages/${queued.id}`;
          const mutation =
            operation === "replace"
              ? await harness.app.request(url, {
                  method: "PATCH",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    ...target,
                    clientMessageId: "concurrent_replacement_message",
                    input: [
                      {
                        type: "text",
                        text: "Concurrent replacement source",
                        mentions: [],
                      },
                    ],
                  }),
                })
              : await harness.app.request(
                  url +
                    "?" +
                    new URLSearchParams({
                      ...target,
                      expectedUpdatedAt: String(target.expectedUpdatedAt),
                    }),
                  { method: "DELETE" },
                );
          expect(
            mutation.status,
            JSON.stringify(await readJson(mutation.clone())),
          ).toBe(200);
          const current = getQueuedThreadMessage(harness.db, queued.id);
          if (operation === "replace") {
            expect(current).not.toBeNull();
            expect(current?.teamIntentId).not.toBe(intent.id);
            expect(JSON.parse(current!.content)).toEqual([
              {
                type: "text",
                text: "Concurrent replacement source",
                mentions: [],
              },
            ]);
          } else expect(current).toBeNull();
          release();
          const response = await initialResponse;
          expect(response.status).toBe(409);
          expect(await readJson(response)).toMatchObject({
            code: "team_message_cancelled",
          });
          expect(resolvePluginMention).toHaveBeenCalledTimes(1);
          expect(getQueuedThreadMessage(harness.db, queued.id)).toEqual(
            current,
          );
          expect(getAgentTeamChatIntent(harness.db, intent.id)?.state).toBe(
            "cancelled",
          );
          expect(
            harness.db
              .select()
              .from(events)
              .where(
                and(
                  eq(events.threadId, data.thread.id),
                  inArray(events.type, [
                    "client/team/requested",
                    "client/turn/requested",
                  ]),
                ),
              )
              .all(),
          ).toEqual([]);
          expect(harness.db.select().from(threadTurnRequests).all()).toEqual(
            [],
          );
        } finally {
          release();
          await initialResponse;
        }
      });
    },
  );
  it.each(["deleted", "admitted"] as const)(
    "replays a native scheduled send from its durable %s queue receipt",
    async (disposition) => {
      await withTestHarness(async (harness) => {
        const data = seedProviderTransitionInput(harness);
        seedThreadIdentity(harness.deps, {
          threadId: data.thread.id,
          environmentId: data.environment.id,
          providerThreadId: "native-replay-session",
        });
        const originalPayload = {
          clientMutationId: "native_original_mutation",
          clientMessageId: "native_original_message",
          input: [
            { type: "text", text: "Native original source", mentions: [] },
          ],
          mode: "auto",
          sendAt: Date.now() + 3_600_000,
          permissionMode: "accept-edits",
          model: "gpt-5",
          reasoningLevel: "medium",
        };
        const submit = () =>
          harness.app.request(`/api/v1/threads/${data.thread.id}/send`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(originalPayload),
          });
        const initial = await submit();
        expect(
          initial.status,
          JSON.stringify(await readJson(initial.clone())),
        ).toBe(200);
        const initialBody = await readJson(initial);
        expect(initialBody).toMatchObject({
          delivery: "queued",
          queuedMessage: { targetKind: "provider" },
        });
        const queues = harness.db
          .select()
          .from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.threadId, data.thread.id))
          .all();
        expect(queues).toHaveLength(1);
        const queuedMessageId = queues[0]!.queuedMessageId;
        const queueUrl = `/api/v1/threads/${data.thread.id}/queued-messages/${queuedMessageId}`;
        const mutation =
          disposition === "deleted"
            ? await harness.app.request(queueUrl, { method: "DELETE" })
            : await harness.app.request(queueUrl + "/send", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ mode: "auto" }),
              });
        expect(
          mutation.status,
          JSON.stringify(await readJson(mutation.clone())),
        ).toBe(200);
        expect(getQueuedThreadMessage(harness.db, queuedMessageId)).toBeNull();
        const requests = () =>
          harness.db
            .select()
            .from(events)
            .where(
              and(
                eq(events.threadId, data.thread.id),
                eq(events.type, "client/turn/requested"),
              ),
            )
            .all();
        const before = requests();
        const replay = await submit();
        if (disposition === "deleted") {
          expect(before).toEqual([]);
          expect(replay.status).toBe(409);
          expect(await readJson(replay)).toMatchObject({
            code: "queued_message_cancelled",
          });
        } else {
          expect(before).toHaveLength(1);
          const run = harness.db
            .select()
            .from(queuedTaskRuns)
            .where(eq(queuedTaskRuns.queuedMessageId, queuedMessageId))
            .get();
          expect(run?.originalRequestId).toBe(
            JSON.parse(before[0]!.data).requestId,
          );
          expect(replay.status).toBe(200);
          expect(await readJson(replay)).toMatchObject({
            delivery: "sent",
            messageSequence: before[0]!.sequence,
          });
        }
        expect(requests()).toEqual(before);
        expect(resolvePluginMention).not.toHaveBeenCalled();
      });
    },
  );
});
