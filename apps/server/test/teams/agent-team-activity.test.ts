import { textInput } from "../helpers/prompt-input.js";
import { eq } from "drizzle-orm";
import { regionsDefinition } from "../helpers/controller-regions-fixture.js";
import { bootstrapAgentTeamControllerGraphChatLaunch } from "../../src/services/teams/agent-team-graph-launch.js";
import { afterEach, expect, it } from "vitest";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import { threads, agentTeamTasks, queuedTaskRuns, agentTeamGraphDecisions, agentTeamRequests } from "@bb/db";
import { resolveAgentTeamPolicyContext } from "../../src/services/teams/agent-team-policy-context.js";
import { fixture, startSpecialist, cleanupConnectedFixture, requests, rpcFor, installCapacity, until, admit, parsedDispatch, tool, finish } from "../helpers/agent-team-fanout-connected.js";
import { seedThread } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function sdk(harness: TestAppHarness) {
  return createBbSdk({ transport: createHttpTransport({ baseUrl: "http://localhost", runtime: "node",
    fetch: async (input, init) => harness.app.fetch(new Request(input, init)),
  }) });
}
afterEach(cleanupConnectedFixture);

it.each([
  ["  Проверить сценарии\tи ошибки\r\nPRIVATE_BODY", "Проверить сценарии и ошибки"],
  ["😀".repeat(205) + "\nPRIVATE_BODY", "😀".repeat(200)],
  [" \n\t ", null],
] as const)("projects a bounded first-line title and persisted time without the prompt body", async (prompt, title) => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness);
    const updatedAt = Date.now() + 10_000;
    harness.db.update(agentTeamTasks).set({ prompt, updatedAt }).where(eq(agentTeamTasks.id, data.accepted.task.id)).run();
    const activity = await sdk(harness).experimental_agentTeams.activity({ threadId: data.thread.id });
    const row = activity!.items.find((item) => item.task.id === data.accepted.task.id)!;
    expect(row.task.title).toBe(title);
    expect(row.activityAt).toBe(updatedAt);
    expect(JSON.stringify(activity)).not.toContain("PRIVATE_BODY");
    for (const role of data.definition.roles) expect(JSON.stringify(activity)).not.toContain(role.instructions.systemPrompt);
  });
});

it("keeps an ACKed graph owner's held reservation visible until the original native terminal", async () => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness, 2, undefined, { regionDefinition: (bindingId, projectId) => regionsDefinition({ bindingId, projectId }) });
    const rpc = rpcFor(harness, data);
    try {
      await installCapacity(harness, data, 2, 2);
      const chief = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, { launchId: data.launchId!, compilerVersion: "controller-regions-v1" });
      await until(harness, () => requests(harness, chief.threadId).length === 1);
      await admit(harness, data, rpc, chief.threadId, "ack-plan");
      const dispatch = parsedDispatch(await tool(harness, data, chief.threadId, "graph_dispatch",
        { edgeId: "dispatch", prompt: "ACK_DIAGNOSTIC" }, "ack-dispatch", "ack-plan"));
      await finish(harness, data, chief.threadId, "ack-plan");
      const decision = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, dispatch.decisionId)).get()!;
      await until(harness, () => requests(harness, decision.targetThreadId).length === 1);
      const workerTurn = "ack-worker-" + "x".repeat(300);
      await admit(harness, data, rpc, decision.targetThreadId, workerTurn);
      const stopped = await harness.app.request("/api/v1/threads/" + decision.targetThreadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      expect(stopped.status).toBe(200);
      const activity = await sdk(harness).experimental_agentTeams.activity({ threadId: data.thread.id });
      const row = activity!.items.find((item) => item.execution?.threadId === decision.targetThreadId)!;
      expect(row.execution?.stopAckedAt).toEqual(expect.any(Number));
      expect(row.decision?.capacityState).toBe("held");
      expect(row.execution?.runtimeStatus).toBe("stopping");
      expect(row.diagnostic).toBe("stopping-awaiting-terminal");
      expect(row.native?.providerRunId).toBe(workerTurn);
      expect(activity!.graph?.edges).toContainEqual({ id: "dispatch", fromNodeId: "C", toNodeId: "D", trigger: "dispatch" });
      expect(row.decision).toMatchObject({ kind: "controller-dispatch", edgeId: "dispatch", sourceInputId: decision.sourceInputId });
      expect(row.decision?.sourceExecutionId).toBeTruthy();
      expect(row.decision?.sourceExecutionId).not.toBe(row.execution!.id);
      harness.db.update(agentTeamGraphDecisions).set({ targetTaskGeneration: row.execution!.taskGeneration + 1 }).where(eq(agentTeamGraphDecisions.id, decision.id)).run();
      const historical = await sdk(harness).experimental_agentTeams.activity({ threadId: data.thread.id });
      expect(historical!.items.find((item) => item.execution?.id === row.execution!.id && item.input?.id === row.input?.id)?.decision).toBeNull();
    } finally { rpc.unregister(); }
  });
}, 60_000);

it("reads bounded, exact native facts through SDK without configured identity or private text becoming an agent run", async () => {
  await withTestHarness(async (harness) => {
    const { data, rpc, child } = await startSpecialist(harness, 2, 2, 2);
    try {
      const api = sdk(harness);
      const full = await api.experimental_agentTeams.activity({ threadId: data.thread.id, limit: 100 });
      expect(full?.request.id).toBe(data.accepted.request.id);
      const row = full!.items.find((item) => item.execution?.threadId === child.threadId)!;
      expect(row.native).toMatchObject({ providerRunId: "S-work", providerThreadId: "native-" + child.threadId,
        requestId: requests(harness, child.threadId).at(-1)!.requestId });
      expect(row.native?.dispatchExecutionId).toBeTruthy();
      expect(row.native?.dispatchExecutionId).not.toBe(row.configuredRole?.id);
      expect(row.execution?.id).not.toBe(row.configuredRole?.id);
      expect(row.diagnostic).toBe("native-running");
      const context = resolveAgentTeamPolicyContext(harness.db, child.threadId)!;
      expect(context).toMatchObject({ requestId: full!.request.id, memoryProjectId: data.thread.projectId,
        advisorActivation: "explicit-thread", memoryScope: "project" });
      expect(JSON.stringify(rpc.requests)).toContain("Team server policy: Advisor is opt-in");
      for (const role of data.definition.roles) expect(JSON.stringify(full)).not.toContain(role.instructions.systemPrompt);
      const paged: NonNullable<typeof full>["items"] = [];
      let cursor: string | undefined;
      do {
        const page = await api.experimental_agentTeams.activity({ threadId: data.thread.id, limit: 1, cursor });
        paged.push(...page!.items); cursor = page!.nextCursor ?? undefined;
        expect(paged.length).toBeLessThan(30);
      } while (cursor);
      expect(paged).toEqual(full!.items);
      const firstCursor = (await api.experimental_agentTeams.activity({ threadId: data.thread.id, limit: 1 }))!.nextCursor!;
      const otherRequest = fixture(harness, 2, undefined, { teamId: "activity-other-team" });
      const wrongScope = await harness.app.request("/api/v1/threads/" + otherRequest.thread.id + "/team-activity?cursor=" + encodeURIComponent(firstCursor));
      expect(wrongScope.status).toBe(400);
      rpc.unregister();
      const retained = rpcFor(harness, data, undefined, true);
      try {
      await harness.app.request("/api/v1/threads/" + child.threadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      const stopped = await api.experimental_agentTeams.activity({ threadId: child.threadId });
      const physical = stopped!.items.find((item) => item.execution?.threadId === child.threadId)!;
      expect(physical.execution?.stopAckedAt).toBeNull();
      expect(physical.execution?.runtimeStatus).toBe("stopping");
      expect(physical.diagnostic).toBe("stopping-awaiting-terminal");
      } finally { retained.unregister(); }
    } finally { rpc.unregister(); }
  });
}, 60_000);

it("diagnoses failed and stale attempts without disclosing failure details or promoting historical facts", async () => {
  await withTestHarness(async (harness) => {
    const { data, rpc, child } = await startSpecialist(harness, 2, 2, 2);
    try {
      const api = sdk(harness);
      harness.db.update(queuedTaskRuns).set({ state: "failed", failureReason: "TOKEN_SECRET_private_failure" })
        .where(eq(queuedTaskRuns.threadId, child.threadId)).run();
      const failed = await api.experimental_agentTeams.activity({ threadId: child.threadId });
      expect(failed!.items.find((item) => item.execution?.threadId === child.threadId)?.diagnostic).toBe("failed");
      expect(JSON.stringify(failed)).not.toContain("TOKEN_SECRET");
      const laterGenerationAt = Date.now() + 10_000;
      harness.db.update(agentTeamTasks).set({ generation: 1, updatedAt: laterGenerationAt }).where(eq(agentTeamTasks.id, child.taskId)).run();
      const stale = await api.experimental_agentTeams.activity({ threadId: child.threadId });
      const row = stale!.items.find((item) => item.execution?.threadId === child.threadId)!;
      expect(row.generationCurrent).toBe(false);
      expect(row.activityAt).toBeLessThan(laterGenerationAt);
      expect(row.diagnostic).toBe("stale-generation");
      expect(row.native?.providerRunId).toBe("S-work");
      const cursor = (await api.experimental_agentTeams.activity({ threadId: data.thread.id, limit: 1 }))!.nextCursor!;
      harness.db.update(agentTeamRequests).set({ generation: 1 }).where(eq(agentTeamRequests.id, data.accepted.request.id)).run();
      const changed = await harness.app.request("/api/v1/threads/" + data.thread.id + "/team-activity?cursor=" + encodeURIComponent(cursor));
      expect(changed.status).toBe(409);
    } finally { rpc.unregister(); }
  });
}, 60_000);

it("rejects foreign requests and invalid cursors without widening ownership, and leaves pending native IDs absent", async () => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness);
    const api = sdk(harness);
    const pending = await api.experimental_agentTeams.activity({ threadId: data.thread.id });
    expect(pending!.items.every((item) => item.native?.providerRunId == null && item.native?.dispatchExecutionId == null)).toBe(true);
    const other = seedThread(harness.deps, { projectId: data.thread.projectId, environmentId: data.environment.id, providerId: "codex", status: "idle" });
    expect(await api.experimental_agentTeams.activity({ threadId: other.id })).toBeNull();
    const foreign = await harness.app.request("/api/v1/threads/" + other.id + "/team-activity?requestId=" + data.accepted.request.id);
    expect(foreign.status).toBe(404);
    for (const query of ["cursor=bad", "limit=0", "limit=101", "policy=enabled"]) {
      expect((await harness.app.request("/api/v1/threads/" + data.thread.id + "/team-activity?" + query)).status).toBe(400);
    }
  });
});

it("returns latest visible request totals only when requested", async () => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness);
    const api = sdk(harness).experimental_agentTeams;
    const projectId = data.thread.projectId;
    expect((await api.list({projectId})).summaries).toBeUndefined();
    const list = async () => (await api.list({projectId, summaries:true})).summaries;
    expect(await list()).toEqual([{teamId:data.definition.id, latest:{requestId:data.accepted.request.id,threadId:data.thread.id}, status:data.accepted.request.status, total:1, completed:0}]);
    harness.db.update(agentTeamTasks).set({status:"completed"}).where(eq(agentTeamTasks.id,data.accepted.task.id)).run();
    expect(await list()).toMatchObject([{total:1,completed:1}]);
    harness.db.update(threads).set({visibility:"hidden"}).where(eq(threads.id,data.thread.id)).run();
    expect(await list()).toEqual([]);
    harness.db.update(threads).set({visibility:"visible", archivedAt:Date.now()}).where(eq(threads.id,data.thread.id)).run();
    expect(await list()).toEqual([]);
  });
});

it("opts into the attached controller's chat route for its exact revision without requesting history", async () => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness, 2, undefined, { regionDefinition: (bindingId, projectId) => regionsDefinition({ bindingId, projectId }) });
    const api = sdk(harness).experimental_agentTeams;
    const projectId = data.thread.projectId;
    expect((await api.list({projectId})).controllerRoute).toBeUndefined();
    const response = await api.list({ projectId, controllerRoute: true });
    expect(response.summaries).toBeUndefined();
    expect(response.controllerRoute).toEqual({ teamId: data.definition.id, revision: data.definition.revision });
    const entry = data.definition.roles.find(role => role.id === data.definition.entryRoleId)!;
    const creation = {
      projectId, expectedProjectTeam: response.controllerRoute!,
      providerId: entry.providerId, model: entry.model, reasoningLevel: entry.reasoningLevel,
      permissionMode: entry.permissionMode, clientMutationId: "scheduled-controller",
      clientMessageId: "scheduled-controller-message", input: textInput("Scheduled review"),
      environment: { type: "reuse" as const, environmentId: data.environment.id },
      origin: "sdk" as const, sendAt: Date.now() + 3_600_000,
    };
    const threadsApi = sdk(harness).threads;
    const origin = await threadsApi.spawn(creation);
    expect(origin).toMatchObject({ executionKind: "team-origin", status: "idle" });
    expect((await threadsApi.spawn(creation)).id).toBe(origin.id);

  });
});

it("does not advertise a controller route for the internal fanout fixture", async () => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness);
    const api = sdk(harness).experimental_agentTeams;
    expect((await api.list({ projectId:data.thread.projectId, controllerRoute:true })).controllerRoute).toBeNull();
  });
});

it("saves settings and assignment together and rolls back a stale binding", async () => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness, 2, undefined, { regionDefinition: (bindingId, projectId) => regionsDefinition({ bindingId, projectId }) });
    const api = sdk(harness).experimental_agentTeams;
    const projectId = data.thread.projectId;
    const before = await api.list({ projectId });
    const original = before.teams.find(t => t.id === data.definition.id)!;
    const update = { projectId, expectedRevision: original.revision, definition: { ...original, name: "Review", revision: original.revision + 1 } };
    const revision = before.binding!.revision;
    await expect(api.save({...update,assignment:{attached:false,expectedRevision:revision+1}})).rejects.toMatchObject({status:409});
    expect(await api.list({projectId})).toEqual(before);
    const saved = await api.save({...update,assignment:{attached:false,expectedRevision:revision}});
    const detached = await api.list({projectId});
    expect(detached.binding?.teamId).toBeNull();
    await api.save({projectId,expectedRevision:saved.revision,definition:{...saved,revision:saved.revision+1},assignment:{attached:true,expectedRevision:detached.binding!.revision}});
    expect((await api.list({projectId})).binding?.teamId).toBe(original.id);
  });
});
