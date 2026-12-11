import { eq } from "drizzle-orm";
import { expect } from "vitest";
import { z } from "zod";
import { agentTeamGraphDecisions, agentTeamGraphScopes, agentTeamChatLaunches,
  agentTeamTaskExecutions, queuedTaskRuns, readThreadRunState } from "@bb/db";
import { turnScope } from "@bb/domain";
import { bootstrapAgentTeamControllerGraphChatLaunch } from "../../src/services/teams/agent-team-graph-launch.js";
import { reconcileAgentTeamChatLaunch } from "../../src/services/teams/agent-team-chat-lifecycle.js";
import { agentTeamStopRecoverySweep } from "../../src/services/teams/agent-team-stop.js";
import { regionsDefinition } from "./controller-regions-fixture.js";
import { admit, connectedToolResult, fixture, finish, installCapacity, noRootResult,
  parsedDispatch, post, recover, reportPage, requests, rpcFor, tool, until } from "./agent-team-fanout-connected.js";
import type { TestAppHarness } from "./test-app.js";

export type RegionFaultPhase = "planning" | "dormant" | "issued" | "worker" | "managed" | "review" | "verified" | "join-wait" | "join" | "final" | "final-issued";

export async function regionFaultFixture(harness: TestAppHarness, phase: RegionFaultPhase) {
  const data = fixture(harness, 2, undefined, { regionDefinition: (bindingId, projectId) =>
    regionsDefinition({ child: true, bindingId, projectId }) });
  const rpc = rpcFor(harness, data);
  const gate = await installCapacity(harness, data, 2, 2);
  const chief = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, {
    launchId: data.launchId!, compilerVersion: "controller-regions-v1",
  });
  const active = new Map<string, string>();
  const scope = () => harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get()!;
  const decision = (nodeId: string) => {
    const visit = scope().regionState!.visits.find((item) => item.nodeId === nodeId && item.phase === "open")!;
    return harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, visit.id)).get()!;
  };
  async function start(threadId: string, turn: string) {
    await until(harness, () => requests(harness, threadId).length > 0);
    await admit(harness, data, rpc, threadId, turn);
    active.set(threadId, turn);
  }
  async function end(threadId: string, text?: string) {
    await finish(harness, data, threadId, active.get(threadId)!, text);
    active.delete(threadId);
  }
  async function review(nodeId: string, outcome: "success" | "failure", verify = true, settle = true) {
    const worker = decision(nodeId);
    const count = requests(harness, chief.threadId).length;
    await end(worker.targetThreadId, "RAW_" + nodeId);
    await until(harness, () => requests(harness, chief.threadId).length > count);
    await start(chief.threadId, "review-" + nodeId);
    if (!verify) return;
    const page = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", {},
      "read-" + nodeId, active.get(chief.threadId)!), reportPage);
    const raw = page.results[0]!;
    connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", {
      resultId: raw.id, verdict: "accepted", outcome,
      evidence: { summary: "Checked " + nodeId, references: [raw.id] },
    }, "verify-" + nodeId, active.get(chief.threadId)!), z.object({ verdict: z.literal("accepted") }));
    if (settle) {
      await end(chief.threadId);
      await recover(harness);
    }
  }
  const state = { data, rpc, gate, chief, active, scope, decision, start, end, review };
  await start(chief.threadId, "plan");
  if (phase === "planning") return state;
  parsedDispatch(await tool(harness, data, chief.threadId, "graph_dispatch",
    { edgeId: "dispatch", prompt: "FAULT_MATRIX_SPEC" }, "dispatch", "plan"));
  if (phase === "dormant") return state;
  await end(chief.threadId);
  if (phase === "issued") {
    await until(harness, () => rpc.requests.some(({ command }) => command.type === "thread.start" && command.threadId === decision("D").targetThreadId));
    return state;
  }
  await start(decision("D").targetThreadId, "work-D");
  if (phase === "worker") return state;
  if (phase === "managed") {
    const child = connectedToolResult(await tool(harness, data, decision("D").targetThreadId, "managed_delegate",
      { roleId: "s", prompt: "Owned managed child" }, "delegate", "work-D"),
    z.object({ taskId: z.string(), threadId: z.string() }));
    connectedToolResult(await tool(harness, data, decision("D").targetThreadId, "managed_yield",
      { awaitedTaskIds: [child.taskId] }, "yield", "work-D"), z.object({}));
    await end(decision("D").targetThreadId);
    await start(child.threadId, "work-s");
    return state;
  }
  await review("D", "success", phase !== "review", phase !== "verified");
  if (phase === "review" || phase === "verified") return state;
  await start(decision("A").targetThreadId, "work-A");
  await start(decision("B").targetThreadId, "work-B");
  await review("B", "failure");
  if (phase === "join-wait") return state;
  await review("A", "success");
  await start(decision("K").targetThreadId, "work-K");
  if (phase === "join") return state;
  const count = requests(harness, chief.threadId).length;
  await review("K", "success");
  await until(harness, () => requests(harness, chief.threadId).length === count + 2);
  if (phase === "final-issued") {
    const requestId = requests(harness, chief.threadId).at(-1)!.requestId;
    await until(harness, () => rpc.requests.some(({ command }) => command.type === "turn.submit" && command.threadId === chief.threadId && command.requestId === requestId));
    return state;
  }
  await start(chief.threadId, "final");
  return state;
}

export async function stopRegion(harness: TestAppHarness, data: ReturnType<typeof fixture>, chiefThreadId: string) {
  const response = await harness.app.request("/api/v1/threads/" + chiefThreadId + "/stop", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  expect(response.status, await response.clone().text()).toBe(200);
  noRootResult(harness, data);
}

export async function settleRegionStop(harness: TestAppHarness, data: ReturnType<typeof fixture>,
  active: ReadonlyMap<string, string>) {
  for (const [threadId, turn] of active) {
    await post(harness, data, threadId, [{ type: "turn/completed", threadId,
      providerThreadId: "native-" + threadId, scope: turnScope(turn), status: "interrupted" }]);
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
    await reconcileAgentTeamChatLaunch(harness.deps, data.launchId!);
    await recover(harness);
  }
  expect(harness.db.select().from(agentTeamChatLaunches).where(eq(agentTeamChatLaunches.id, data.launchId!)).get())
    .toMatchObject({ phase: "settled", settlementKind: "cancelled" });
  expect(harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, data.teamQueueId!)).get()?.state).toBe("cancelled");
  const scope = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.requestId, data.accepted.request.id)).get()!;
  expect(scope.phase).toBe("closed");
  expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, scope.id)).all()
    .filter((decision) => decision.capacityState === "held")).toEqual([]);
  for (const [threadId] of active) {
    expect(harness.db.select().from(agentTeamTaskExecutions).where(eq(agentTeamTaskExecutions.threadId, threadId)).get()?.stopRequestedAt).not.toBeNull();
    expect(readThreadRunState(harness.db, threadId).stop?.ackedAt).toEqual(expect.any(Number));
  }
  noRootResult(harness, data);
}
