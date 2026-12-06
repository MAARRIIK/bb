import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  acceptAgentTeamRequestInTransaction,
  enqueueAgentTeamTaskInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  cancelAgentTeamTaskTree,
  getQueuedThreadMessage,
  getThread,
  queuedThreadMessages,
  threads,
  agentTeamTaskExecutions,
} from "@bb/db";
import { agentTeamDefinitionSchema } from "@bb/domain";
import { listEvents } from "@bb/db/testing";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { seedThread, seedThreadIdentity } from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { attemptDispatch } from "../../src/services/threads/dispatch-attempt.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { editThreadMessage } from "../../src/services/threads/thread-edit-message.js";
import { listQueuedThreadCommands } from "../helpers/commands.js";
import { seedTurnStarted } from "../helpers/seed.js";
import {
  sendNextQueuedMessageIfPresent,
  sendQueuedMessageNow,
} from "../../src/services/threads/queued-messages.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  invokePluginInline,
  setPluginHookProvider,
} from "../../src/services/plugins/plugin-hook-registry.js";

afterEach(() => setPluginHookProvider(undefined));

function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  const definition = agentTeamDefinitionSchema.parse({
    id: "team-admission",
    name: "Team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 10, maxDepth: 1 },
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
        instructions: { systemPrompt: "Lead prompt", rules: "", revision: 0 },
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
  const accept = (key: string) =>
    harness.db.transaction((tx) =>
      acceptAgentTeamRequestInTransaction(tx, {
        projectId: data.thread.projectId,
        originThreadId: data.thread.id,
        originRequestId: key,
        idempotencyKey: key,
        input: textInput(key),
        permissionCeiling: "accept-edits",
      }),
    );
  const queue = (key: string) => {
    const accepted = accept(key);
    const thread = seedThread(harness.deps, {
      projectId: data.thread.projectId,
      environmentId: data.environment.id,
      parentThreadId: data.thread.id,
      status: "pending",
    });
    const execution = harness.db.transaction((tx) =>
      enqueueAgentTeamTaskInTransaction(tx, {
        taskId: accepted.task.id,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId: thread.id,
      }),
    );
    harness.db
      .update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, thread.id))
      .run();
    seedThreadIdentity(harness.deps, {
      threadId: thread.id,
      environmentId: data.environment.id,
      providerThreadId: "native-" + key,
    });
    return {
      ...accepted,
      thread: getThread(harness.db, thread.id)!,
      execution,
    };
  };
  const createPending = (
    accepted: ReturnType<typeof accept>,
    model = "gpt-5",
  ) =>
    createThreadFromRequest(
      harness.deps,
      {
        environment: {
          type: "host",
          hostId: data.host.id,
          workspace: { type: "unmanaged", path: data.environment.path },
        },
        parentThreadId: data.thread.id,
        projectId: data.thread.projectId,
        providerId: "codex",
        model,
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        serviceTier: "default",
        input: accepted.request.input,
        origin: "app",
        startedOnBehalfOf: null,
      },
      {
        managedTask: {
          taskId: accepted.task.id,
          taskGeneration: 0,
          requestGeneration: 0,
        },
      },
    );
  return { ...data, queue, accept, createPending };
}

function requests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId }).filter(
    (event) => event.type === "client/turn/requested",
  );
}

describe("managed team dispatch admission", () => {
  it("rejects message editing before stopping or rewinding an active managed execution", async () => {
    await withTestHarness(async (harness) => {
      const { queue, environment } = fixture(harness);
      const bound = queue("editable");
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: bound.thread.id,
      });
      const request = requests(harness, bound.thread.id)[0]!;
      seedTurnStarted(harness.deps, {
        threadId: bound.thread.id,
        environmentId: environment.id,
        providerThreadId: "native-editable",
        turnId: "managed-edit-turn",
      });
      harness.db
        .update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, bound.thread.id))
        .run();
      const readCommands = () =>
        (
          ["thread.stop", "thread.rewind.prepare", "turn.submit"] as const
        ).flatMap((type) =>
          listQueuedThreadCommands(harness, type, bound.thread.id),
        );
      const commands = readCommands();
      await expect(
        editThreadMessage(harness.deps, {
          environment,
          thread: getThread(harness.db, bound.thread.id)!,
          payload: {
            operationId: "managed-edit",
            expectedRequestSequence: request.sequence,
            input: textInput("Changed"),
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "accept-edits",
            serviceTier: "default",
          },
        }),
      ).rejects.toMatchObject({
        status: 409,
        body: { code: "agent_team_dispatch_rejected" },
      });
      expect(getThread(harness.db, bound.thread.id)?.status).toBe("active");
      expect(readCommands()).toEqual(commands);
      expect(requests(harness, bound.thread.id)).toHaveLength(1);
    });
  });
  it("binds the pending conversation and owned queue before the first possible dispatch", async () => {
    await withTestHarness(async (harness) => {
      const { accept, createPending } = fixture(harness);
      const accepted = accept("cold-first");
      const pending = await createPending(accepted);
      expect(pending.status).toBe("pending");
      const execution = harness.db
        .select()
        .from(agentTeamTaskExecutions)
        .where(eq(agentTeamTaskExecutions.taskId, accepted.task.id))
        .get()!;
      expect(execution.threadId).toBe(pending.id);
      expect(
        getQueuedThreadMessage(harness.db, execution.queuedMessageId)?.threadId,
      ).toBe(pending.id);
      expect(requests(harness, pending.id)).toHaveLength(0);
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: pending.id,
      });
      expect(getThread(harness.db, pending.id)?.status).toBe("starting");
      expect(requests(harness, pending.id)).toHaveLength(1);
      expect(
        getQueuedThreadMessage(harness.db, execution.queuedMessageId),
      ).toBeNull();
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: pending.id,
      });
      expect(requests(harness, pending.id)).toHaveLength(1);
    });
  });

  it.each(["changed-input", "cancelled"] as const)(
    "rolls thread and queue back when %s cannot bind",
    async (reason) => {
      await withTestHarness(async (harness) => {
        const { accept, createPending } = fixture(harness);
        const accepted = accept("atomic");
        if (reason === "cancelled")
          cancelAgentTeamTaskTree(harness.db, {
            taskId: accepted.task.id,
            expectedGeneration: 0,
          });
        const before = harness.db
          .select({ id: threads.id })
          .from(threads)
          .all();
        await expect(
          createPending(
            accepted,
            reason === "changed-input" ? "different-model" : "gpt-5",
          ),
        ).rejects.toThrow();
        expect(
          harness.db.select({ id: threads.id }).from(threads).all(),
        ).toEqual(before);
        expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
          [],
        );
        expect(harness.db.select().from(queuedThreadMessages).all()).toEqual(
          [],
        );
      });
    },
  );

  it("rejects inline input and operation dispatch before producing a turn", async () => {
    await withTestHarness(async (harness) => {
      const { queue, environment } = fixture(harness);
      const bound = queue("first");
      await expect(
        acceptThreadSendRequest(harness.deps, {
          thread: bound.thread,
          payload: { input: textInput("Bypass"), mode: "auto" },
        }),
      ).rejects.toMatchObject({
        status: 409,
        body: { code: "agent_team_dispatch_rejected" },
      });
      await expect(
        attemptDispatch(harness.deps, {
          thread: bound.thread,
          payload: { input: textInput("Bypass"), mode: "auto" },
          source: { kind: "operation", environment },
          queuePayload: { kind: "inline" },
          pluginSubmission: null,
          systemNotice: null,
          origin: "app",
          originPluginId: null,
          startedOnBehalfOf: null,
          trigger: "user",
        }),
      ).rejects.toMatchObject({
        status: 409,
        body: { code: "agent_team_dispatch_rejected" },
      });
      expect(requests(harness, bound.thread.id)).toHaveLength(0);
      expect(
        getQueuedThreadMessage(harness.db, bound.execution.queuedMessageId),
      ).not.toBeNull();
    });
  });

  it("does not let Send now bypass a running sibling and resumes on the existing due sweep", async () => {
    await withTestHarness(async (harness) => {
      const { queue } = fixture(harness);
      const one = queue("first");
      const two = queue("second");
      harness.db
        .update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, one.thread.id))
        .run();
      await expect(
        sendQueuedMessageNow(harness.deps, {
          threadId: two.thread.id,
          queuedMessageId: two.execution.queuedMessageId,
          mode: "auto",
        }),
      ).rejects.toMatchObject({ status: 409 });
      const waiting = getQueuedThreadMessage(
        harness.db,
        two.execution.queuedMessageId,
      )!;
      expect(JSON.parse(waiting.waitingOn!)).toEqual({
        kind: "team-capacity",
        scope: "team",
      });
      expect(waiting.recheckAt).toBeGreaterThan(Date.now());
      expect(requests(harness, two.thread.id)).toHaveLength(0);
      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, one.thread.id))
        .run();
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: waiting.recheckAt! + 1,
      });
      expect(requests(harness, two.thread.id)).toHaveLength(1);
      expect(
        getQueuedThreadMessage(harness.db, two.execution.queuedMessageId),
      ).toBeNull();
    });
  });

  it.each(["edit", "stop", "occupy"] as const)(
    "rechecks %s during a plugin await before appending or consuming input",
    async (change) => {
      await withTestHarness(async (harness) => {
        const { queue } = fixture(harness);
        const one = queue("first");
        const two = queue("second");
        setPluginHookProvider({
          listHooks: (hook) =>
            hook === "message.dispatch"
              ? [
                  {
                    pluginId: "team-admission-test",
                    handler: () => {
                      if (change === "edit")
                        harness.db
                          .update(queuedThreadMessages)
                          .set({ model: "different-model" })
                          .where(
                            eq(
                              queuedThreadMessages.id,
                              two.execution.queuedMessageId,
                            ),
                          )
                          .run();
                      if (change === "stop")
                        cancelAgentTeamTaskTree(harness.db, {
                          taskId: two.task.id,
                          expectedGeneration: 0,
                        });
                      if (change === "occupy")
                        harness.db
                          .update(threads)
                          .set({ status: "starting" })
                          .where(eq(threads.id, one.thread.id))
                          .run();
                      return { action: "proceed" };
                    },
                  },
                ]
              : [],
          invokeHook: (_pluginId, _label, run) => invokePluginInline(run),
          decisionTimeoutMs: 10_000,
        });
        const dispatch = sendNextQueuedMessageIfPresent(harness.deps, {
          threadId: two.thread.id,
        });
        if (change === "occupy") await dispatch;
        else
          await expect(dispatch).rejects.toMatchObject({
            status: 409,
            body: { code: "agent_team_dispatch_rejected" },
          });
        expect(requests(harness, two.thread.id)).toHaveLength(0);
        const remaining = getQueuedThreadMessage(
          harness.db,
          two.execution.queuedMessageId,
        );
        if (change === "stop") expect(remaining).toBeNull();
        else expect(remaining).not.toBeNull();
        if (change === "occupy")
          expect(
            JSON.parse(
              getQueuedThreadMessage(harness.db, two.execution.queuedMessageId)!
                .waitingOn!,
            ),
          ).toEqual({ kind: "team-capacity", scope: "team" });
      });
    },
  );
});
