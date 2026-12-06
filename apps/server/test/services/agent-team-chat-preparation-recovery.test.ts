import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentTeamRequests,
  captureAgentTeamChatIntentInTransaction,
  captureProviderAccountBindingInTransaction,
  claimPendingAgentTeamChatPreparationInTransaction,
  createConnection,
  getAgentTeamChatIntent,
  getQueuedThreadMessage,
  replaceAgentTeamChatQueuedMessageInTransaction,
  resolveAgentTeamRoleAccountBindings,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  agentTeamDefinitionSchema,
  type AgentTeamChatVisiblePromptInput,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import { resolvePluginMention } from "../../src/services/plugins/plugin-agent-contributions.js";
import { prepareAgentTeamChatIntent } from "../../src/services/agent-team-chat-preparation.js";
import { agentTeamChatPreparationRecoverySweep } from "../../src/services/agent-team-chat-preparation-recovery.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

vi.mock(
  "../../src/services/plugins/plugin-agent-contributions.js",
  async (original) => ({
    ...(await original<
      typeof import("../../src/services/plugins/plugin-agent-contributions.js")
    >()),
    resolvePluginMention: vi.fn(),
  }),
);

afterEach(() => {
  vi.mocked(resolvePluginMention).mockReset();
  vi.useRealTimers();
});

const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "b".repeat(64) },
  account: { id: "recovery-owner", userId: "user" },
};

function sourceInput(itemId = "initial"): AgentTeamChatVisiblePromptInput[] {
  const text = "@Task";
  return [
    {
      type: "text",
      text,
      mentions: [
        {
          start: 0,
          end: text.length,
          resource: {
            kind: "plugin",
            pluginId: "recovery-fixture",
            itemId,
            label: "Task",
          },
        },
      ],
    },
  ];
}

function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  const binding = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: data.host.id,
      providerId: "codex",
      identity,
    }),
  ).binding;
  const definition = agentTeamDefinitionSchema.parse({
    id: "recovery-team",
    name: "Recovery team",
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
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  const route = {
    snapshot: definition,
    roleAccountBindings: resolveAgentTeamRoleAccountBindings(harness.db, {
      definition,
      hostId: data.host.id,
    }),
    originHostId: data.host.id,
    originEnvironmentIntent: {
      type: "reuse" as const,
      environmentId: data.environment.id,
    },
  };
  const source = {
    input: sourceInput(),
    deliveryMode: "queue" as const,
    sendAt: Date.now() + 60_000,
    dependsOnQueuedMessageIds: [],
    clientLanguage: "ru" as const,
    permissionCeiling: "accept-edits" as const,
    serviceTier: "fast",
    requestedEnvironmentIntent: null,
  };
  const captured = harness.db.transaction((tx) =>
    captureAgentTeamChatIntentInTransaction(tx, {
      identity: { operation: "send", clientMutationId: "recovery_mutation" },
      projectId: data.thread.projectId,
      originThreadId: data.thread.id,
      clientMessageId: "recovery_message",
      source,
      route,
      now: Date.now(),
    }),
  );
  if (captured.kind !== "created")
    throw new Error("Expected a captured request");
  return { ...data, captured, route, source };
}

function privateResult(context = "Frozen recovery context") {
  return { ok: true as const, context, images: [] };
}

function assertNoAdmission(harness: TestAppHarness, threadId: string) {
  expect(harness.db.select().from(agentTeamRequests).all()).toEqual([]);
  expect(
    listEvents(harness.db, { threadId }).filter(
      (event) =>
        event.type === "client/turn/requested" ||
        event.type === "client/team/requested",
    ),
  ).toEqual([]);
}

describe("team preparation crash recovery", () => {
  it("prepares a never-started pending0 capture after reopening without replaying the callback", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      vi.mocked(resolvePluginMention).mockResolvedValue(privateResult());
      const reopened = createConnection(harness.db.$client.serialize());
      const deps = { ...harness.deps, db: reopened };
      try {
        await agentTeamChatPreparationRecoverySweep(deps).run(deps, Date.now());
        const prepared = getAgentTeamChatIntent(
          reopened,
          data.captured.intent.id,
        );
        expect(prepared).toMatchObject({
          preparationState: "prepared",
          preparationGeneration: 1,
          preparationErrorCode: null,
        });
        expect(prepared?.executionInput?.at(-1)).toMatchObject({
          visibility: "agent-only",
          text: expect.stringContaining("Frozen recovery context"),
        });
        expect(
          getQueuedThreadMessage(reopened, data.captured.queuedMessage.id),
        ).toMatchObject({
          state: "scheduled",
          sendAt: data.source.sendAt,
          waitingOn: JSON.stringify({ kind: "time" }),
        });
        vi.mocked(resolvePluginMention).mockResolvedValue(
          privateResult("Must not replace frozen context"),
        );
        await agentTeamChatPreparationRecoverySweep(deps).run(deps, Date.now());
        expect(resolvePluginMention).toHaveBeenCalledTimes(1);
        expect(
          getAgentTeamChatIntent(reopened, data.captured.intent.id)
            ?.executionInput,
        ).toEqual(prepared?.executionInput);
        expect(reopened.select().from(agentTeamRequests).all()).toEqual([]);
        await new Promise<void>((resolve) => setImmediate(resolve));
      } finally {
        reopened.$client.close();
      }
    });
  });

  it("serializes overlapping startup and periodic sweeps with the existing preparation claim", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const held =
        createDeferredPromise<
          Awaited<ReturnType<typeof resolvePluginMention>>
        >();
      vi.mocked(resolvePluginMention).mockReturnValue(held.promise);
      const startup = agentTeamChatPreparationRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      await expect
        .poll(() => vi.mocked(resolvePluginMention).mock.calls.length)
        .toBe(1);
      await agentTeamChatPreparationRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(
        getAgentTeamChatIntent(harness.db, data.captured.intent.id),
      ).toMatchObject({
        preparationState: "resolving",
        preparationGeneration: 1,
      });
      expect(resolvePluginMention).toHaveBeenCalledTimes(1);
      held.resolve(privateResult());
      await startup;
      await agentTeamChatPreparationRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(resolvePluginMention).toHaveBeenCalledTimes(1);
      expect(
        getAgentTeamChatIntent(harness.db, data.captured.intent.id)
          ?.preparationState,
      ).toBe("prepared");
      assertNoAdmission(harness, data.thread.id);
    });
  });

  it("marks an expired resolving claim uncertain without invoking or automatically retrying its resolver", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const data = fixture(harness);
      harness.db.transaction((tx) =>
        claimPendingAgentTeamChatPreparationInTransaction(tx, {
          intentId: data.captured.intent.id,
          expectedGeneration: 0,
          claimToken: "crashed_resolver",
          now: Date.now(),
          leaseUntil: Date.now() + 1000,
        }),
      );
      vi.advanceTimersByTime(1001);
      const updates: Array<string | null> = [];
      const unsubscribe = harness.hub.onChangedMessage((message) => {
        if (
          message.entity === "thread" &&
          message.id === data.thread.id &&
          message.changes.includes("queue-changed")
        )
          updates.push(
            getAgentTeamChatIntent(harness.db, data.captured.intent.id)
              ?.preparationErrorCode ?? null,
          );
      });
      await agentTeamChatPreparationRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(
        getAgentTeamChatIntent(harness.db, data.captured.intent.id),
      ).toMatchObject({
        preparationState: "failed",
        preparationGeneration: 1,
        preparationErrorCode: "uncertain",
        executionInput: null,
        preparationClaimToken: null,
      });
      await agentTeamChatPreparationRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      await prepareAgentTeamChatIntent(
        { db: harness.db, dataDir: harness.config.dataDir, hub: harness.hub },
        {
          intentId: data.captured.intent.id,
          expectedGeneration: 1,
          claimToken: "must_not_retry",
          now: Date.now(),
          leaseUntil: Date.now() + 1000,
        },
      );
      unsubscribe();
      expect(updates).toEqual(["uncertain"]);
      expect(resolvePluginMention).not.toHaveBeenCalled();
      assertNoAdmission(harness, data.thread.id);
    });
  });

  it("recovers only the new pending0 intent after an atomic cancel-and-replace reused the queue ID", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const replacement = harness.db.transaction((tx) =>
        replaceAgentTeamChatQueuedMessageInTransaction(tx, {
          projectId: data.thread.projectId,
          originThreadId: data.thread.id,
          queuedMessageId: data.captured.queuedMessage.id,
          expectedIntentId: data.captured.intent.id,
          expectedUpdatedAt: data.captured.queuedMessage.updatedAt,
          clientMutationId: "recovery_replacement_mutation",
          clientMessageId: "recovery_replacement_message",
          requestIdentity: { operation: "replace" },
          source: { ...data.source, input: sourceInput("replacement") },
          route: data.route,
          now: Date.now(),
        }),
      );
      if (replacement.kind !== "created")
        throw new Error("Expected replacement capture");
      vi.mocked(resolvePluginMention).mockResolvedValue(privateResult());
      await agentTeamChatPreparationRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(resolvePluginMention).toHaveBeenCalledExactlyOnceWith({
        pluginId: "recovery-fixture",
        itemId: "replacement",
      });
      expect(
        getAgentTeamChatIntent(harness.db, data.captured.intent.id),
      ).toMatchObject({
        state: "cancelled",
        preparationState: "pending",
        preparationGeneration: 0,
      });
      expect(
        getAgentTeamChatIntent(harness.db, replacement.intent.id),
      ).toMatchObject({
        state: "accepted",
        preparationState: "prepared",
        preparationGeneration: 1,
      });
      expect(
        getQueuedThreadMessage(harness.db, data.captured.queuedMessage.id)
          ?.teamIntentId,
      ).toBe(replacement.intent.id);
      assertNoAdmission(harness, data.thread.id);
    });
  });

  it("does not run callbacks for an unavailable origin or repeat a callback that failed uncertain", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      harness.db
        .update(threads)
        .set({ archivedAt: Date.now() })
        .where(eq(threads.id, data.thread.id))
        .run();
      await agentTeamChatPreparationRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(resolvePluginMention).not.toHaveBeenCalled();
      expect(
        getAgentTeamChatIntent(harness.db, data.captured.intent.id)
          ?.preparationGeneration,
      ).toBe(0);
      harness.db
        .update(threads)
        .set({ archivedAt: null })
        .where(eq(threads.id, data.thread.id))
        .run();
      vi.mocked(resolvePluginMention).mockRejectedValue(
        new Error("Private callback failure"),
      );
      await agentTeamChatPreparationRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(
        getAgentTeamChatIntent(harness.db, data.captured.intent.id),
      ).toMatchObject({
        preparationState: "failed",
        preparationErrorCode: "uncertain",
        preparationGeneration: 1,
      });
      await agentTeamChatPreparationRecoverySweep(harness.deps).run(
        harness.deps,
        Date.now(),
      );
      expect(resolvePluginMention).toHaveBeenCalledTimes(1);
      expect(
        JSON.stringify(
          getAgentTeamChatIntent(harness.db, data.captured.intent.id),
        ),
      ).not.toContain("Private callback failure");
      assertNoAdmission(harness, data.thread.id);
    });
  });
});
