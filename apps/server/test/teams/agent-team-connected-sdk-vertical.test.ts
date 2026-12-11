import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import { getActiveAgentTeamChatLaunchForOrigin, agentTeamGraphDecisions, agentTeamOriginDeliveries, agentTeamTaskExecutions, agentTeamTaskResults, createConnection, getThreadRunDispatch, queuedTaskRuns } from "@bb/db";
import { AGENT_TEAM_RESULT_OPERATION, agentTeamDefinitionSchema } from "@bb/domain";
import { agentTeamChatLaunchRecoverySweep } from "../../src/services/teams/agent-team-launch.js";
import { seedThread } from "../helpers/seed.js";
import { agentTeamOriginDeliveryRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { regionsDefinition } from "../helpers/controller-regions-fixture.js";
import { admit, cleanupConnectedFixture, connectedToolResult, finish, fixture, installCapacity, noRootResult, parsedDispatch, recover, reportPage, requests, rpcFor, tool, until } from "../helpers/agent-team-fanout-connected.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function sdk(harness: TestAppHarness) {
  return createBbSdk({ transport: createHttpTransport({ baseUrl: "http://localhost", runtime: "node",
    fetch: async (input, init) => harness.app.fetch(new Request(input, init)),
  }) });
}

async function reports(api: ReturnType<typeof sdk>, threadId: string) {
  return (await api.threads.events.list({ threadId, types: ["system/operation"] }))
    .filter((event) => event.type === "system/operation" && event.data.operation === AGENT_TEAM_RESULT_OPERATION);
}

async function activity(api: ReturnType<typeof sdk>, harness: TestAppHarness, threadId: string, requestId: string, executionIds: string[]) {
  const projection = await api.experimental_agentTeams.activity({ threadId, limit: 100 });
  if (projection === null) throw new Error("Expected SDK team activity");
  expect(projection.request.id).toBe(requestId);
  expect(projection.nextCursor).toBeNull();
  expect([...new Set(projection.items.flatMap((item) => item.execution ? [item.execution.id] : []))].sort()).toEqual([...executionIds].sort());
  for (const item of projection.items) {
    expect(item).not.toHaveProperty("output");
    if (item.result) expect(item.result).not.toHaveProperty("output");
    if (item.native && item.execution && item.input) {
      const run = harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, item.input.queuedMessageId)).get()!;
      expect(item.native.providerRunId).toBe(run.turnId);
      expect(item.native.providerRunId).toEqual(expect.any(String));
      expect(item.native.providerRunId).not.toBe(item.configuredRole?.id);
      expect(item.native.providerThreadId).toBe("native-" + item.execution.threadId);
      if (run.requestId === null) throw new Error("Expected admitted native request");
      const dispatch = getThreadRunDispatch(harness.db, { threadId: item.execution.threadId, requestId: run.requestId });
      expect(item.native.dispatchExecutionId).toBe(dispatch?.executionId);
      expect(item.native.dispatchExecutionId).toEqual(expect.any(String));
      expect(item.native.dispatchExecutionId).not.toBe(item.configuredRole?.id);
    }
  }
  const serialized = JSON.stringify(projection);
  for (const text of ["Controlled native worker raw evidence", "Controlled native subagent raw evidence", "Controlled native final report"]) {
    expect(serialized).not.toContain(text);
  }
  return projection;
}

afterEach(cleanupConnectedFixture);

it("exposes one controlled-native chief-worker-subagent-chief report through SDK after reconnect and terminal replay", async () => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness, 2, undefined, { regionDefinition: (bindingId, projectId) => {
      const definition = regionsDefinition({ child: true, bindingId, projectId });
      return agentTeamDefinitionSchema.parse({ ...definition, roles: definition.roles.filter((role) => ["chief", "d", "s"].includes(role.id)),
        execution: { ...definition.execution, graph: { ...definition.execution.graph,
          nodes: definition.execution.graph.nodes.filter((node) => ["C", "D"].includes(node.id)),
          edges: definition.execution.graph.edges.filter((edge) => edge.id === "dispatch" || edge.id === "D-failure-C")
            .concat([{ id: "D-success-C", producer: "stage-outcome", trigger: "success", from: { kind: "stage", nodeId: "D" }, to: { kind: "controller", nodeId: "C" } }]),
          joins: [],
        } },
      });
    } });
    let rpc = rpcFor(harness, data);
    await installCapacity(harness, data, 2, 2);
    const api = sdk(harness);
    const following = { threadId: data.thread.id, clientMutationId: "sdk-vertical-following", clientMessageId: "sdk-vertical-following-message",
      input: textInput("Keep this following SDK message scheduled"), mode: "auto" as const, sendAt: Date.now() + 3_600_000 };
    const receipt = await api.threads.send(following);
    expect(receipt.delivery).toBe("queued");
    try {
      await agentTeamChatLaunchRecoverySweep(harness.deps).run(harness.deps, Date.now());
      const chief = {threadId: harness.db.select().from(agentTeamGraphDecisions).all()[0]!.targetThreadId!};
      await until(harness, () => requests(harness, chief.threadId).length === 1);
      await admit(harness, data, rpc, chief.threadId, "sdk-plan");
      const dispatched = parsedDispatch(await tool(harness, data, chief.threadId, "graph_dispatch", {
        edgeId: "dispatch", prompt: "Controlled native worker specification",
      }, "sdk-dispatch", "sdk-plan"));
      await finish(harness, data, chief.threadId, "sdk-plan");
      await until(harness, () => harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, dispatched.decisionId)).get()?.state === "bound");
      const decision = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, dispatched.decisionId)).get()!;
      await until(harness, () => requests(harness, decision.targetThreadId).length === 1);
      await admit(harness, data, rpc, decision.targetThreadId, "sdk-delegate");
      const child = connectedToolResult(await tool(harness, data, decision.targetThreadId, "managed_delegate", {
        roleId: "s", prompt: "Controlled native subagent evidence",
      }, "sdk-child", "sdk-delegate"), z.object({ taskId: z.string(), executionId: z.string(), threadId: z.string() }));
      const beforeAdmission = await api.experimental_agentTeams.activity({ threadId: data.thread.id, limit: 100 });
      expect(beforeAdmission?.request.id).toBe(data.accepted.request.id);
      const dormantChild = beforeAdmission?.items.find((item) => item.task.id === child.taskId);
      expect(dormantChild?.execution?.id).toBe(child.executionId);
      expect(dormantChild?.native?.providerRunId ?? null).toBeNull();
      expect(dormantChild?.native?.providerThreadId ?? null).toBeNull();
      expect(dormantChild?.native?.dispatchExecutionId ?? null).toBeNull();
      connectedToolResult(await tool(harness, data, decision.targetThreadId, "managed_yield", { awaitedTaskIds: [child.taskId] },
        "sdk-yield", "sdk-delegate"), z.object({}));
      await finish(harness, data, decision.targetThreadId, "sdk-delegate");
      await until(harness, () => requests(harness, child.threadId).length === 1);
      await admit(harness, data, rpc, child.threadId, "sdk-child-work");
      rpc.unregister();
      const previous = rpc.requests;
      rpc = rpcFor(harness, data);
      rpc.requests.push(...previous);
      const reconnected = sdk(harness);
      await finish(harness, data, child.threadId, "sdk-child-work", "Controlled native subagent raw evidence");
      await until(harness, () => requests(harness, decision.targetThreadId).length === 2);
      await admit(harness, data, rpc, decision.targetThreadId, "sdk-worker-resume");
      const childRaw = connectedToolResult(await tool(harness, data, decision.targetThreadId, "managed_results", {},
        "sdk-child-read", "sdk-worker-resume"), reportPage).results[0]!;
      expect(childRaw.output).toBe("Controlled native subagent raw evidence");
      connectedToolResult(await tool(harness, data, decision.targetThreadId, "managed_verify", {
        resultId: childRaw.id, verdict: "accepted", evidence: { summary: "Worker checked child evidence", references: [childRaw.id] },
      }, "sdk-child-verify", "sdk-worker-resume"), z.object({ verdict: z.literal("accepted") }));
      await finish(harness, data, decision.targetThreadId, "sdk-worker-resume", "Controlled native worker raw evidence");
      await until(harness, () => requests(harness, chief.threadId).length === 2);
      await admit(harness, data, rpc, chief.threadId, "sdk-chief-review");
      const raw = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", {},
        "sdk-worker-read", "sdk-chief-review"), reportPage).results[0]!;
      expect(raw.output).toBe("Controlled native worker raw evidence");
      noRootResult(harness, data);
      expect(await reports(reconnected, data.thread.id)).toEqual([]);
      connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", {
        resultId: raw.id, verdict: "accepted", outcome: "success", evidence: { summary: "Chief checked worker evidence", references: [raw.id] },
      }, "sdk-worker-verify", "sdk-chief-review"), z.object({ verdict: z.literal("accepted") }));
      await finish(harness, data, chief.threadId, "sdk-chief-review");
      await until(harness, () => requests(harness, chief.threadId).length === 3);
      await admit(harness, data, rpc, chief.threadId, "sdk-chief-final");
      await finish(harness, data, chief.threadId, "sdk-chief-final", "Controlled native final report");
      await recover(harness);
      const delivered = await reports(reconnected, data.thread.id);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.data).toMatchObject({ message: expect.stringContaining("Controlled native final report"),
        metadata: { originThreadId: data.thread.id, executionThreadId: chief.threadId } });
      const root = harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.taskId, data.accepted.task.id)).get()!;
      expect(root).toMatchObject({ output: "Controlled native final report", actualRequestId: requests(harness, chief.threadId).at(-1)!.requestId });
      const executionSnapshot = harness.db.select().from(agentTeamTaskExecutions).all();
      expect(executionSnapshot).toHaveLength(3);
      const executionIds = executionSnapshot.map((execution) => execution.id);
      const finalActivity = await activity(reconnected, harness, data.thread.id, data.accepted.request.id, executionIds);
      const nativeCalls = rpc.requests.filter(({ command }) => command.type === "thread.start" || command.type === "turn.submit");
      expect(nativeCalls.filter(({ command }) => command.type === "thread.start")).toHaveLength(3);
      const final = nativeCalls.at(-1)?.command;
      expect(final).toMatchObject({ type: "turn.submit", threadId: chief.threadId, resumeContext: { providerThreadId: "native-" + chief.threadId } });
      await finish(harness, data, chief.threadId, "sdk-chief-final", "Controlled native final report");
      await finish(harness, data, child.threadId, "sdk-child-work", "Controlled native subagent raw evidence");
      await recover(harness);
      await agentTeamOriginDeliveryRecoverySweep(harness.deps).run(harness.deps, Date.now());
      expect(await reports(sdk(harness), data.thread.id)).toEqual(delivered);
      expect(await activity(sdk(harness), harness, data.thread.id, data.accepted.request.id, executionIds)).toEqual(finalActivity);
      await expect(api.threads.send(following)).resolves.toEqual(receipt);
      expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(executionSnapshot);
      expect(harness.db.select().from(agentTeamOriginDeliveries).all()).toHaveLength(1);
      expect(rpc.requests.filter(({ command }) => command.type === "thread.start" || command.type === "turn.submit")).toEqual(nativeCalls);
      const reopened = createConnection(harness.db.$client.serialize());
      try {
        await withTestHarness({ database: reopened }, async (restarted) => {
          await agentTeamOriginDeliveryRecoverySweep(restarted.deps).run(restarted.deps, Date.now());
          expect(await reports(sdk(restarted), data.thread.id)).toEqual(delivered);
          expect(await activity(sdk(restarted), restarted, data.thread.id, data.accepted.request.id, executionIds)).toEqual(finalActivity);
          await expect(sdk(restarted).threads.send(following)).resolves.toEqual(receipt);
          expect(reopened.select().from(agentTeamTaskExecutions).all()).toEqual(executionSnapshot);
          expect(reopened.select().from(agentTeamOriginDeliveries).all()).toHaveLength(1);
          expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
        });
      } finally { reopened.$client.close(); }
    } finally { rpc.unregister(); }
  });
}, 90_000);

it("starts a bound controller graph from a public chat send and deduplicates replay", async () => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness, 2, undefined, {
      regionDefinition: (bindingId, projectId) =>
        regionsDefinition({ bindingId, projectId }),
    });
    const rpc = rpcFor(harness, data);
    try {
      const api = sdk(harness);
      const projectId = data.thread.projectId;
      const config = await api.experimental_agentTeams.list({ projectId });
      const team = config.teams.find(
        (item) => item.id === config.binding?.teamId,
      )!;
      await expect(
        api.experimental_agentTeams.bind({
          projectId,
          teamId: team.id,
          expectedTeamRevision: team.revision,
          expectedRevision: config.binding!.revision,
        }),
      ).resolves.toMatchObject({ teamId: team.id });
      const thread = seedThread(harness.deps, {
        projectId: data.thread.projectId,
        environmentId: data.environment.id,
        providerId: "codex",
        status: "idle",
      });
      const send = {
        threadId: thread.id,
        clientMutationId: "public-controller",
        clientMessageId: "public-controller-input",
        mode: "auto" as const,
        input: textInput("Controlled controller start"),
      };
      const receipt = await api.threads.send(send);
      await until(
        harness,
        () =>
          getActiveAgentTeamChatLaunchForOrigin(harness.db, thread.id)
            ?.phase === "running",
      );
      const launch = getActiveAgentTeamChatLaunchForOrigin(
        harness.db,
        thread.id,
      )!;
      expect(launch.requestId).not.toBe(data.accepted.request.id);
      expect(receipt.delivery).toBe("queued");
      await expect(api.threads.send(send)).resolves.toMatchObject({
        delivery: "sent",
        messageSequence: 1,
      });
      expect(
        getActiveAgentTeamChatLaunchForOrigin(harness.db, thread.id)?.id,
      ).toBe(launch.id);
      const activity = await api.experimental_agentTeams.activity({
        threadId: thread.id,
        limit: 100,
      });
      expect(activity?.request.id).toBe(launch.requestId);
      expect(activity?.graph).toBeTruthy();
    } finally {
      rpc.unregister();
    }
  });
}, 30000);
