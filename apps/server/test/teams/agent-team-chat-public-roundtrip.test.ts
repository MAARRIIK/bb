import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import {
  agentTeamChatIntents,
  agentTeamChatLaunches,
  agentTeamOriginDeliveries,
  agentTeamRequests,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  captureProviderAccountBindingInTransaction,
  createConnection,
  getAgentTeamChatLaunch,
  getAgentTeamExecutionByTask,
  getAgentTeamOriginDelivery,
  getAgentTeamRequest,
  getThread,
  listQueuedTaskRunsByIds,
  listQueuedThreadMessages,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  AGENT_TEAM_RESULT_OPERATION,
  agentTeamChatStatusEventDataSchema,
  agentTeamDefinitionSchema,
  threadScope,
  turnRequestEventDataSchema,
  turnScope,
  type ProviderCurrentAccountIdentity,
  type ThreadEvent,
} from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import { reconcileAgentTeamChatLaunch } from "../../src/services/teams/agent-team-chat-lifecycle.js";
import {
  agentTeamOriginDeliveryRecoverySweep,
  agentTeamResultRecoverySweep,
} from "../../src/services/teams/agent-team-results.js";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  registerHostRpcResponder,
} from "../helpers/host-rpc.js";
import { internalAuthHeaders } from "../helpers/commands.js";
import {
  modelList,
  requireRegistration,
} from "../helpers/provider-model-catalogs.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  createTestAppHarness,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "d".repeat(64) },
  account: { id: "roundtrip-fixture", userId: "roundtrip-owner" },
};
const syntheticReport =
  "Synthetic final report supplied by the fake native transport for the public roundtrip.";

function sdk(harness: TestAppHarness) {
  return createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (input, init) => harness.app.fetch(new Request(input, init)),
    }),
  });
}
function requests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}
function statuses(harness: TestAppHarness, threadId: string, intentId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "system/team/status")
    .map((event) =>
      agentTeamChatStatusEventDataSchema.parse(JSON.parse(event.data)),
    )
    .filter((status) => status.intentId === intentId);
}
async function postNative(
  harness: TestAppHarness,
  sessionId: string,
  events: ThreadEvent[],
) {
  const response = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId,
      eventGroups: groupHostDaemonEvents(
        events.map((event) => ({
          threadId: event.threadId,
          source: { providerId: "codex", providerSessionId: null },
          event,
        })),
      ),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

async function publicReports(api: ReturnType<typeof sdk>, threadId: string) {
  return (
    await api.threads.events.list({ threadId, types: ["system/operation"] })
  ).filter(
    (event) =>
      event.type === "system/operation" &&
      event.data.operation === AGENT_TEAM_RESULT_OPERATION,
  );
}

describe("public one-role team chat roundtrip", () => {
  it("delivers one synthetic native report to its original SDK-created conversation and preserves public replay after SQLite reopen", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        status: "ready",
      });
      requireRegistration(
        harness,
        "codex",
      ).info.maintenance.experimental_currentAccount = true;
      const binding = harness.db.transaction((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          hostId: host.id,
          providerId: "codex",
          identity,
        }),
      ).binding;
      const definition = agentTeamDefinitionSchema.parse({
        id: "public-roundtrip-team",
        projectId: project.id,
        name: "Public roundtrip team",
        revision: 1,
        entryRoleId: "lead",
        instructions: { rules: "Frozen public roundtrip rules", revision: 0 },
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
            instructions: {
              systemPrompt: "Return a report to the captured origin",
              rules: "Roundtrip role rules",
              revision: 0,
            },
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
      const api = sdk(harness);
      expect(
        await api.experimental_agentTeams.save({
          projectId: project.id,
          definition,
          expectedRevision: null,
        }),
      ).toEqual(definition);
      expect(
        await api.experimental_agentTeams.bind({
          projectId: project.id,
          teamId: definition.id,
          expectedTeamRevision: 1,
          expectedRevision: null,
        }),
      ).toMatchObject({ teamId: definition.id, revision: 1 });
      const rpc = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        onMachineEnvironment: () => {},
        handle: ({ command }) => {
          if (command.type === "provider.list_models")
            return {
              ok: true,
              result: {
                accountIdentity: identity,
                models: modelList("gpt-5"),
                selectedOnlyModels: [],
              },
            };
          if (command.type === "host.read_workspace_agent_context")
            return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
          if (command.type === "thread.start")
            return {
              ok: true,
              result: {
                accountIdentity: identity,
                providerThreadId: "roundtrip-native-" + command.threadId,
              },
            };
          if (command.type === "thread.stop")
            return { ok: true, result: { providerCheckpointId: null } };
          throw new Error("Unexpected fake roundtrip RPC " + command.type);
        },
      });
      try {
        const future = Date.now() + 3_600_000;
        const creation = {
          projectId: project.id,
          expectedProjectTeam: {
            teamId: definition.id,
            revision: definition.revision,
          },
          clientMutationId: "roundtrip-create",
          clientMessageId: "roundtrip-source",
          title: "Public roundtrip",
          input: textInput("Return this public objective to this conversation"),
          environment: {
            type: "reuse" as const,
            environmentId: environment.id,
          },
          origin: "sdk" as const,
          clientLanguage: "ru" as const,
          serviceTier: "fast" as const,
          sendAt: future,
        };
        await expect(
          api.threads.spawn({
            ...creation,
            clientMutationId: "wrong-assigned-team",
            clientMessageId: "wrong-assigned-team-message",
            expectedProjectTeam: {
              teamId: definition.id,
              revision: definition.revision + 1,
            },
          }),
        ).rejects.toMatchObject({ status: 409, code: "project_team_changed" });
        const origin = await api.threads.spawn(creation);
        expect(origin).toMatchObject({
          executionKind: "team-origin",
          status: "idle",
        });
        expect(getThread(harness.db, origin.id)?.providerSessionId).toBeNull();
        const initial = listQueuedThreadMessages(harness.db, origin.id);
        expect(initial).toHaveLength(1);
        const queued = initial[0]!;
        const intent = harness.db
          .select()
          .from(agentTeamChatIntents)
          .where(eq(agentTeamChatIntents.id, queued.teamIntentId!))
          .get()!;
        expect(intent).toMatchObject({
          originThreadId: origin.id,
          preparationState: "prepared",
          sourceInput: creation.input,
          executionInput: creation.input,
          roleAccountBindings: { lead: { bindingId: binding.id } },
        });
        const following = {
          threadId: origin.id,
          clientMutationId: "roundtrip-following",
          clientMessageId: "roundtrip-following-source",
          input: textInput("Keep this following public message scheduled"),
          mode: "auto" as const,
          sendAt: future + 60_000,
        };
        const followingReceipt = await api.threads.send(following);
        expect(followingReceipt.delivery).toBe("queued");
        const other = await api.threads.spawn({
          ...creation,
          clientMutationId: "isolated-create",
          clientMessageId: "isolated-source",
          title: "Separate origin",
          input: textInput("Keep the other origin separate"),
        });
        const otherEvents = listEvents(harness.db, { threadId: other.id });
        expect(harness.db.select().from(agentTeamRequests).all()).toEqual([]);
        expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
          [],
        );
        await api.threads.queuedMessages.send({
          threadId: origin.id,
          queuedMessageId: queued.id,
          mode: "auto",
        });
        await expect
          .poll(
            () => harness.db.select().from(agentTeamChatLaunches).all().length,
          )
          .toBe(1);
        const launch = harness.db.select().from(agentTeamChatLaunches).get()!;
        expect(launch).toMatchObject({
          originThreadId: origin.id,
          entryServiceTier: "fast",
          clientLanguage: "ru",
        });
        await expect
          .poll(
            () =>
              getAgentTeamExecutionByTask(harness.db, launch.rootTaskId)
                ?.threadId ?? null,
          )
          .not.toBeNull();
        const execution = getAgentTeamExecutionByTask(
          harness.db,
          launch.rootTaskId,
        )!;
        await expect
          .poll(() => requests(harness, execution.threadId).length)
          .toBe(1);
        await expect
          .poll(
            () =>
              rpc.requests.filter(
                ({ command }) => command.type === "thread.start",
              ).length,
          )
          .toBe(1);
        expect(
          getAgentTeamRequest(harness.db, launch.requestId)?.snapshot,
        ).toEqual(definition);
        expect(getThread(harness.db, execution.threadId)).toMatchObject({
          parentThreadId: origin.id,
          environmentId: environment.id,
          executionKind: "provider",
        });
        const native = requests(harness, execution.threadId)[0]!;
        expect(native).toMatchObject({
          input: intent.executionInput,
          clientLanguage: "ru",
          execution: {
            serviceTier: "fast",
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "accept-edits",
          },
        });
        expect(requests(harness, origin.id)).toEqual([]);
        const providerThreadId = "roundtrip-native-" + execution.threadId;
        const turnId = "roundtrip-report-turn";
        await postNative(harness, session.id, [
          {
            type: "thread/identity",
            threadId: execution.threadId,
            providerThreadId,
            scope: threadScope(),
          },
          {
            type: "turn/started",
            threadId: execution.threadId,
            providerThreadId,
            scope: turnScope(turnId),
          },
          {
            type: "turn/input/accepted",
            threadId: execution.threadId,
            providerThreadId,
            scope: turnScope(turnId),
            clientRequestId: native.requestId,
          },
        ]);
        expect(statuses(harness, origin.id, intent.id).at(-1)?.phase).toBe(
          "running",
        );
        const terminal: ThreadEvent[] = [
          {
            type: "item/completed",
            threadId: execution.threadId,
            providerThreadId,
            scope: turnScope(turnId),
            item: {
              type: "agentMessage",
              id: "roundtrip-report-message",
              text: syntheticReport,
            },
          },
          {
            type: "turn/completed",
            threadId: execution.threadId,
            providerThreadId,
            scope: turnScope(turnId),
            status: "completed",
          },
        ];
        await postNative(harness, session.id, terminal);
        await reconcileAgentTeamChatLaunch(harness.deps, launch.id);
        await expect
          .poll(() => getAgentTeamChatLaunch(harness.db, launch.id)?.phase)
          .toBe("settled");
        const result = harness.db.select().from(agentTeamTaskResults).get()!;
        expect(result).toMatchObject({
          taskId: launch.rootTaskId,
          actualRequestId: native.requestId,
          turnId,
          terminalState: "succeeded",
          verdict: "unverified",
          output: syntheticReport,
        });
        const delivery = getAgentTeamOriginDelivery(harness.db, result.id);
        expect(delivery, JSON.stringify(delivery)).toMatchObject({
          originThreadId: origin.id,
          status: "delivered",
        });
        const reports = await publicReports(api, origin.id);
        expect(reports).toHaveLength(1);
        expect(reports[0]?.data).toMatchObject({
          operation: AGENT_TEAM_RESULT_OPERATION,
          status: "received",
          message: expect.stringContaining(syntheticReport),
          metadata: {
            resultId: result.id,
            requestId: launch.requestId,
            originThreadId: origin.id,
            executionThreadId: execution.threadId,
            actualRequestId: native.requestId,
            verdict: "unverified",
          },
        });
        const projected = statuses(harness, origin.id, intent.id);
        expect(projected.at(-1)).toMatchObject({
          phase: "report_received",
          resultId: result.id,
          rawStatus: "succeeded",
          verdict: "pending",
        });
        expect(projected.map((status) => status.revision)).toEqual(
          projected.map((_status, index) => index + 1),
        );
        expect(
          listQueuedTaskRunsByIds(harness.db, {
            threadId: origin.id,
            queuedMessageIds: [queued.id],
          })[0],
        ).toMatchObject({
          targetKind: "team",
          state: "succeeded",
          requestId: null,
          providerId: null,
          turnId: null,
        });
        await postNative(harness, session.id, terminal);
        await agentTeamResultRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        await agentTeamOriginDeliveryRecoverySweep(harness.deps).run(
          harness.deps,
          Date.now(),
        );
        await reconcileAgentTeamChatLaunch(harness.deps, launch.id);
        expect((await api.threads.spawn(creation)).id).toBe(origin.id);
        expect(await api.threads.send(following)).toEqual(followingReceipt);
        expect(await publicReports(api, origin.id)).toEqual(reports);
        expect(await publicReports(api, other.id)).toEqual([]);
        expect(listEvents(harness.db, { threadId: other.id })).toEqual(
          otherEvents,
        );
        expect(statuses(harness, origin.id, intent.id)).toEqual(projected);
        expect(
          harness.db.select().from(agentTeamTaskExecutions).all(),
        ).toHaveLength(1);
        expect(
          harness.db.select().from(agentTeamTaskResults).all(),
        ).toHaveLength(1);
        expect(
          harness.db.select().from(agentTeamOriginDeliveries).all(),
        ).toHaveLength(1);
        expect(
          rpc.requests.filter(({ command }) => command.type === "thread.start"),
        ).toHaveLength(1);
        expect(getThread(harness.db, origin.id)).toMatchObject({
          executionKind: "team-origin",
          providerSessionId: null,
          status: "idle",
        });
        const reopened = createConnection(harness.db.$client.serialize());
        const restarted = await createTestAppHarness({
          database: reopened,
          seedFirstPartyProviders: false,
        });
        try {
          const afterRestart = sdk(restarted);
          expect(await publicReports(afterRestart, origin.id)).toEqual(reports);
          expect(await publicReports(afterRestart, other.id)).toEqual([]);
          expect((await afterRestart.threads.spawn(creation)).id).toBe(
            origin.id,
          );
          expect(await afterRestart.threads.send(following)).toEqual(
            followingReceipt,
          );
          await agentTeamResultRecoverySweep(restarted.deps).run(
            restarted.deps,
            Date.now(),
          );
          await agentTeamOriginDeliveryRecoverySweep(restarted.deps).run(
            restarted.deps,
            Date.now(),
          );
          expect(await publicReports(afterRestart, origin.id)).toEqual(reports);
          expect(
            reopened.select().from(agentTeamTaskExecutions).all(),
          ).toHaveLength(1);
          expect(
            reopened.select().from(agentTeamTaskResults).all(),
          ).toHaveLength(1);
          expect(
            reopened.select().from(agentTeamOriginDeliveries).all(),
          ).toHaveLength(1);
          expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
        } finally {
          await restarted.cleanup();
          reopened.$client.close();
        }
      } finally {
        rpc.unregister();
      }
    });
  });
});
