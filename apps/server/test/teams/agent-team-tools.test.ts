import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  acceptAgentTeamRequestInTransaction,
  enqueueAgentTeamTaskInTransaction,
  getQueuedThreadMessage,
  cancelAgentTeamTaskTree,
  hostDaemonSessions,
  agentTeamTasks,
  agentTeamTaskExecutions,
  environments,
  queuedThreadMessages,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threads,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  agentTeamDefinitionSchema,
  turnRequestEventDataSchema,
  turnScope,
  type ThreadEvent,
} from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import { sendNextQueuedMessageIfPresent } from "../../src/services/threads/queued-messages.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  internalAuthHeaders,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { seedThread, seedThreadIdentity } from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const source = { providerId: "codex", providerSessionId: null } as const;

function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  const role = (
    id: string,
    kind: "orchestrator" | "worker",
    allowedRoleIds: string[],
  ) => ({
    id,
    name: id,
    kind,
    providerId: "codex",
    model: "gpt-5",
    reasoningLevel: "medium",
    permissionMode: "accept-edits",
    accountBindingId: null,
    instructions: { systemPrompt: id, rules: "", revision: 0 },
    delegation: {
      enabled: allowedRoleIds.length > 0,
      allowedRoleIds,
      maxChildren: allowedRoleIds.length,
      maxConcurrentChildren: allowedRoleIds.length,
    },
  });
  const definition = agentTeamDefinitionSchema.parse({
    id: "hierarchy-team",
    name: "Team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 10, maxDepth: 3 },
    roles: [
      role("lead", "orchestrator", ["worker"]),
      role("worker", "worker", ["reviewer"]),
      role("reviewer", "worker", []),
    ],
    edges: [],
  });
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  const accepted = harness.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, {
      projectId: data.thread.projectId,
      originThreadId: data.thread.id,
      originRequestId: "request",
      idempotencyKey: "request",
      input: textInput("Root"),
      permissionCeiling: "accept-edits",
    }),
  );
  const bind = (taskId: string, parentThreadId: string) => {
    const thread = seedThread(harness.deps, {
      projectId: data.thread.projectId,
      environmentId: data.environment.id,
      parentThreadId,
      status: "pending",
      parentNotifications: "off",
    });
    const execution = harness.db.transaction((tx) =>
      enqueueAgentTeamTaskInTransaction(tx, {
        taskId,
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
      providerThreadId: `native-${thread.id}`,
    });
    return {
      taskId,
      threadId: thread.id,
      execution,
      queueId: execution.queuedMessageId,
    };
  };
  return { ...data, accepted, bind };
}

function requests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}

async function post(
  harness: TestAppHarness,
  sessionId: string,
  threadId: string,
  events: ThreadEvent[],
) {
  const response = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId,
      eventGroups: groupHostDaemonEvents(
        events.map((event) => ({ threadId, source, event })),
      ),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

async function start(
  harness: TestAppHarness,
  sessionId: string,
  threadId: string,
  turnId: string,
) {
  const requestId = requests(harness, threadId).at(-1)!.requestId;
  const providerThreadId = `native-${threadId}`;
  await post(harness, sessionId, threadId, [
    {
      type: "turn/started",
      threadId,
      providerThreadId,
      scope: turnScope(turnId),
    },
    {
      type: "turn/input/accepted",
      threadId,
      providerThreadId,
      scope: turnScope(turnId),
      clientRequestId: requestId,
    },
  ]);
  const command = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "turn.submit" && command.threadId === threadId,
  );
  await reportQueuedCommandSuccess(harness, command, { trace: { spans: [] } });
  return requestId;
}

async function finish(
  harness: TestAppHarness,
  sessionId: string,
  threadId: string,
  turnId: string,
) {
  const providerThreadId = `native-${threadId}`;
  await post(harness, sessionId, threadId, [
    {
      type: "item/completed",
      threadId,
      providerThreadId,
      scope: turnScope(turnId),
      item: {
        type: "agentMessage",
        id: `${turnId}-message`,
        text: `Report from ${turnId}`,
      },
    },
    {
      type: "turn/completed",
      threadId,
      providerThreadId,
      scope: turnScope(turnId),
      status: "completed",
    },
  ]);
}

async function dispatch(harness: TestAppHarness, threadId: string) {
  await runQueuedMessageDispatch(harness.deps, {
    kind: "thread-ready",
    threadId,
  });
}

type ToolEnvelope = {
  success: boolean;
  contentItems: { type: string; text?: string }[];
};
async function tool(
  harness: TestAppHarness,
  args: {
    sessionId: string;
    threadId: string;
    turnId: string;
    name: string;
    input: unknown;
    callId: string;
    providerThreadId?: string;
    source?: { providerId: string; providerSessionId: string | null } | null;
  },
) {
  const response = await harness.app.request("/internal/session/tool-call", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId: args.sessionId,
      threadId: args.threadId,
      providerThreadId: args.providerThreadId ?? `native-${args.threadId}`,
      turnId: args.turnId,
      callId: args.callId,
      tool: args.name,
      arguments: args.input,
      source: args.source === undefined ? source : args.source,
    }),
  });
  const body: ToolEnvelope = await response.json();
  return { status: response.status, body };
}
function result<T>(response: { status: number; body: ToolEnvelope }): T {
  expect(response.status).toBe(200);
  expect(response.body.success).toBe(true);
  return JSON.parse(response.body.contentItems[0]!.text!) as T;
}

describe("managed team tools via daemon endpoint", () => {
  it("delegates once, yields, then lists and verifies a raw child result in the original parent thread", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.accepted.task.id, data.thread.id);
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: root.threadId,
      });
      await start(harness, data.session.id, root.threadId, "root-tool");
      const call = (
        name: string,
        input: unknown,
        callId: string,
        turnId = "root-tool",
      ) =>
        tool(harness, {
          sessionId: data.session.id,
          threadId: root.threadId,
          turnId,
          name,
          input,
          callId,
        });
      const [left, right] = await Promise.all([
        call(
          "managed_delegate",
          { roleId: "worker", prompt: "Investigate" },
          "delegate-1",
        ),
        call(
          "managed_delegate",
          { roleId: "worker", prompt: "Investigate" },
          "delegate-1",
        ),
      ]);
      type Delegated = {
        taskId: string;
        executionId: string;
        threadId: string;
        queuedMessageId: string;
        replayed: boolean;
      };
      const first = result<Delegated>(left);
      const duplicate = result<Delegated>(right);
      expect([first.replayed, duplicate.replayed].sort()).toEqual([
        false,
        true,
      ]);
      expect(first.threadId).not.toBe(root.threadId);
      expect(duplicate).toMatchObject({
        taskId: first.taskId,
        executionId: first.executionId,
        threadId: first.threadId,
        queuedMessageId: first.queuedMessageId,
      });
      expect(
        harness.db.select().from(agentTeamTaskExecutions).all(),
      ).toHaveLength(2);
      expect(
        harness.db
          .select()
          .from(threads)
          .where(eq(threads.parentThreadId, root.threadId))
          .all(),
      ).toHaveLength(1);
      expect(harness.db.select().from(queuedThreadMessages).all()).toHaveLength(
        1,
      );
      expect(
        result<Delegated>(
          await call(
            "managed_delegate",
            { roleId: "worker", prompt: "Investigate" },
            "delegate-1",
          ),
        ),
      ).toMatchObject({
        taskId: first.taskId,
        executionId: first.executionId,
        replayed: true,
      });
      expect(
        (
          await call(
            "managed_delegate",
            { roleId: "worker", prompt: "Different" },
            "delegate-1",
          )
        ).body.success,
      ).toBe(false);
      expect(
        (
          await call(
            "managed_delegate",
            {
              roleId: "worker",
              prompt: "Forgery",
              taskId: first.taskId,
              threadId: root.threadId,
            },
            "forged",
          )
        ).body.success,
      ).toBe(false);
      expect(
        (
          await call(
            "managed_yield",
            { awaitedTaskIds: ["foreign-task"] },
            "foreign-yield",
          )
        ).body.success,
      ).toBe(false);
      expect(
        (await call("managed_results", {}, "early-results")).body.success,
      ).toBe(false);
      result(
        await call(
          "managed_yield",
          { awaitedTaskIds: [first.taskId] },
          "yield-1",
        ),
      );
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: first.threadId,
      });
      expect(requests(harness, first.threadId)).toHaveLength(0);
      await finish(harness, data.session.id, root.threadId, "root-tool");
      const waiting = getQueuedThreadMessage(
        harness.db,
        first.queuedMessageId,
      )!;
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: waiting.recheckAt! + 1,
      });
      await expect.poll(() => requests(harness, first.threadId).length).toBe(1);
      const childCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" &&
          command.threadId === first.threadId,
      );
      await reportQueuedCommandSuccess(harness, childCommand, {
        providerThreadId: `native-${first.threadId}`,
      });
      const childRequest = requests(harness, first.threadId)[0]!.requestId;
      await post(harness, data.session.id, first.threadId, [
        {
          type: "turn/started",
          threadId: first.threadId,
          providerThreadId: `native-${first.threadId}`,
          scope: turnScope("child-tool"),
        },
        {
          type: "turn/input/accepted",
          threadId: first.threadId,
          providerThreadId: `native-${first.threadId}`,
          scope: turnScope("child-tool"),
          clientRequestId: childRequest,
        },
      ]);
      await finish(harness, data.session.id, first.threadId, "child-tool");
      await dispatch(harness, root.threadId);
      await expect.poll(() => requests(harness, root.threadId).length).toBe(2);
      await start(harness, data.session.id, root.threadId, "root-return");
      const list = result<{
        results: { id: string; verdict: string; output: string }[];
      }>(await call("managed_results", {}, "results-1", "root-return"));
      expect(list.results).toHaveLength(1);
      expect(list.results[0]).toMatchObject({
        verdict: "unverified",
        output: "Report from child-tool",
      });
      const verify = {
        resultId: list.results[0]!.id,
        verdict: "accepted",
        evidence: { summary: "Reviewed", references: ["child-tool"] },
      };
      expect(
        (
          await call(
            "managed_verify",
            { ...verify, verifier: { kind: "owner" } },
            "forged-owner",
            "root-return",
          )
        ).body.success,
      ).toBe(false);
      expect(
        (
          await call(
            "managed_verify",
            { ...verify, resultId: "foreign-result" },
            "foreign-result",
            "root-return",
          )
        ).body.success,
      ).toBe(false);
      expect(
        result<{ verdict: string }>(
          await call("managed_verify", verify, "verify-1", "root-return"),
        ).verdict,
      ).toBe("accepted");
    });
  });

  it("rejects unauthorized envelopes, stale protocol and a stopped caller", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const root = data.bind(data.accepted.task.id, data.thread.id);
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: root.threadId,
      });
      await start(harness, data.session.id, root.threadId, "root-guard");
      const args = {
        sessionId: data.session.id,
        threadId: root.threadId,
        turnId: "root-guard",
        name: "managed_delegate",
        input: { roleId: "worker", prompt: "No authority" },
        callId: "guard",
      };
      expect(
        (
          await tool(harness, {
            ...args,
            threadId: data.thread.id,
            callId: "ordinary",
          })
        ).body.success,
      ).not.toBe(true);
      expect(
        (
          await tool(harness, {
            ...args,
            source: null,
            callId: "missing-source",
          })
        ).body.success,
      ).not.toBe(true);
      expect(
        (
          await tool(harness, {
            ...args,
            source: { providerId: "codex", providerSessionId: "wrong" },
            callId: "wrong-source",
          })
        ).body.success,
      ).not.toBe(true);
      expect(
        (
          await tool(harness, {
            ...args,
            providerThreadId: "wrong-native",
            callId: "wrong-native",
          })
        ).body.success,
      ).not.toBe(true);
      expect(
        (
          await tool(harness, {
            ...args,
            turnId: "old-turn",
            callId: "wrong-turn",
          })
        ).body.success,
      ).not.toBe(true);
      const forbidden = await tool(harness, {
        ...args,
        input: { roleId: "reviewer", prompt: "Forbidden" },
        callId: "forbidden-role",
      });
      expect(forbidden.status).toBe(200);
      expect(forbidden.body.success).toBe(false);
      expect(harness.db.select().from(agentTeamTasks).all()).toHaveLength(1);
      result(await tool(harness, { ...args, callId: "valid-control" }));
      expect(harness.db.select().from(agentTeamTasks).all()).toHaveLength(2);
      harness.db
        .update(hostDaemonSessions)
        .set({ protocolVersion: 287 })
        .where(eq(hostDaemonSessions.id, data.session.id))
        .run();
      expect(
        (await tool(harness, { ...args, callId: "old-protocol" })).body.success,
      ).not.toBe(true);
      harness.db
        .update(hostDaemonSessions)
        .set({ protocolVersion: 288 })
        .where(eq(hostDaemonSessions.id, data.session.id))
        .run();
      expect(harness.db.select().from(agentTeamTasks).all()).toHaveLength(2);
      cancelAgentTeamTaskTree(harness.db, {
        taskId: root.taskId,
        expectedGeneration: 0,
      });
      expect(
        (await tool(harness, { ...args, callId: "stopped" })).body.success,
      ).not.toBe(true);
    });
  });
  it.each(["stop", "reparent"] as const)(
    "revalidates %s after a workspace claim settles",
    async (change) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        const root = data.bind(data.accepted.task.id, data.thread.id);
        await sendNextQueuedMessageIfPresent(harness.deps, {
          threadId: root.threadId,
        });
        await start(harness, data.session.id, root.threadId, "root-race");
        const claimOwner = seedThread(harness.deps, {
          projectId: data.thread.projectId,
          status: "starting",
        });
        const claim = data.environment;
        const onChangedMessage = harness.hub.onChangedMessage.bind(harness.hub);
        let claimInstalled = false;
        const subscribe = vi
          .spyOn(harness.hub, "onChangedMessage")
          .mockImplementation((listener) => {
            const unsubscribe = onChangedMessage(listener);
            if (!claimInstalled) {
              claimInstalled = true;
              harness.db
                .update(environments)
                .set({
                  ownerThreadId: claimOwner.id,
                  claimPath: data.environment.path,
                })
                .where(eq(environments.id, claim.id))
                .run();
            }
            return unsubscribe;
          });
        try {
          const pending = tool(harness, {
            sessionId: data.session.id,
            threadId: root.threadId,
            turnId: "root-race",
            name: "managed_delegate",
            input: { roleId: "worker", prompt: "Race" },
            callId: "race",
          });
          await expect
            .poll(() => subscribe.mock.calls.length)
            .toBeGreaterThan(0);
          if (change === "stop")
            cancelAgentTeamTaskTree(harness.db, {
              taskId: root.taskId,
              expectedGeneration: 0,
            });
          else {
            let parentThreadId = data.thread.id;
            for (let depth = 0; depth < 3; depth++)
              parentThreadId = seedThread(harness.deps, {
                projectId: data.thread.projectId,
                parentThreadId,
                status: "idle",
              }).id;
            harness.db
              .update(threads)
              .set({ parentThreadId })
              .where(eq(threads.id, root.threadId))
              .run();
          }
          harness.db
            .update(environments)
            .set({ ownerThreadId: null, claimPath: null })
            .where(eq(environments.id, claim.id))
            .run();
          harness.hub.notifyEnvironment(claim.id, ["metadata-changed"]);
          expect((await pending).body.success).not.toBe(true);
          const children = harness.db
            .select()
            .from(agentTeamTasks)
            .where(eq(agentTeamTasks.parentTaskId, root.taskId))
            .all();
          expect(children).toHaveLength(1);
          expect(children[0]!.status).toBe(
            change === "stop" ? "cancelled" : "accepted",
          );
          expect(
            harness.db.select().from(agentTeamTaskExecutions).all(),
          ).toHaveLength(1);
          expect(
            harness.db
              .select()
              .from(threads)
              .where(eq(threads.parentThreadId, root.threadId))
              .all(),
          ).toHaveLength(0);
          expect(
            harness.db.select().from(queuedThreadMessages).all(),
          ).toHaveLength(0);
        } finally {
          subscribe.mockRestore();
        }
      });
    },
  );
});
