import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { agentTeamGraphDecisions, agentTeamGraphScopes, agentTeamOriginDeliveries, agentTeamTaskResults,
  createConnection, requireAgentTeamControllerScopeContext, verifyAgentTeamResultInTransaction,
  getAgentTeamManagedInput, requireAgentTeamControllerDecisionForMaterialization,
  agentTeamChatLaunches, queuedTaskRuns, getThread,
  prepareAgentTeamControllerRawBranchStopInTransaction } from "@bb/db";
import { AGENT_TEAM_RESULT_OPERATION, turnScope } from "@bb/domain";
import { listEvents } from "@bb/db/testing";
import { regionsDefinition } from "../helpers/controller-regions-fixture.js";
import { bootstrapAgentTeamControllerGraphChatLaunch } from "../../src/services/teams/agent-team-graph-launch.js";
import { reconcileAgentTeamChatLaunch } from "../../src/services/teams/agent-team-chat-lifecycle.js";
import { agentTeamStopRecoverySweep } from "../../src/services/teams/agent-team-stop.js";
import { agentTeamResultRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { agentTeamGraphMaterializationRecoverySweep } from "../../src/services/teams/agent-team-graph-materialize.js";
import { admit, cleanupConnectedFixture, connectedToolResult, finish, fixture, installCapacity, noRootResult,
  parsedDispatch, post, recover, reportPage, requests, rpcFor, tool, until, holdThreadDrain } from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

it("keeps a managed child slot through ACK and resumes the same stage after its exact cancellation", async () => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness, 2, undefined, { regionDefinition: (bindingId, projectId) => regionsDefinition({ child: true, bindingId, projectId }) });
    const rpc = rpcFor(harness, data);
    await installCapacity(harness, data, 1, 1);
    const chief = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, { launchId: data.launchId!, compilerVersion: "controller-regions-v1" });
    try {
      await until(harness, () => requests(harness, chief.threadId).length === 1);
      await admit(harness, data, rpc, chief.threadId, "child-plan");
      const dispatched = parsedDispatch(await tool(harness, data, chief.threadId, "graph_dispatch",
        { edgeId: "dispatch", prompt: "MANAGED_REGION_SPEC" }, "child-dispatch", "child-plan"));
      await finish(harness, data, chief.threadId, "child-plan");
      const d = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, dispatched.decisionId)).get()!;
      await until(harness, () => requests(harness, d.targetThreadId).length === 1);
      await admit(harness, data, rpc, d.targetThreadId, "D-child");
      const child = connectedToolResult(await tool(harness, data, d.targetThreadId, "managed_delegate", {
        roleId: "s", prompt: "Real managed descendant",
      }, "delegate-s", "D-child"), z.object({ taskId: z.string(), executionId: z.string(), threadId: z.string() }));
      connectedToolResult(await tool(harness, data, d.targetThreadId, "managed_yield", {
        awaitedTaskIds: [child.taskId],
      }, "yield-s", "D-child"), z.object({}).passthrough());
      await finish(harness, data, d.targetThreadId, "D-child");
      await until(harness, () => requests(harness, child.threadId).length === 1);
      await admit(harness, data, rpc, child.threadId, "S-child");
      const stopped = await harness.app.request("/api/v1/threads/" + child.threadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      expect(stopped.status, await stopped.clone().text()).toBe(200);
      await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
      expect(getThread(harness.db, child.threadId)?.status).toBe("stopping");
      expect(requests(harness, d.targetThreadId)).toHaveLength(1);
      await post(harness, data, child.threadId, [{ type: "turn/completed", threadId: child.threadId,
        providerThreadId: "native-" + child.threadId, scope: turnScope("S-child"), status: "interrupted" }]);
      await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await until(harness, () => requests(harness, d.targetThreadId).length === 2);
      await admit(harness, data, rpc, d.targetThreadId, "D-after-child");
      expect(harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.taskId, child.taskId)).all()).toEqual([]);
      const page = connectedToolResult(await tool(harness, data, d.targetThreadId, "managed_results", {}, "child-cancellations", "D-after-child"),
        z.object({ cancellations: z.array(z.object({ taskId: z.string() })) }).passthrough());
      expect(page.cancellations.map((item) => item.taskId)).toEqual([child.taskId]);
      expect(rpc.requests.filter(({ command }) => command.type === "thread.start" && command.threadId === d.targetThreadId)).toHaveLength(1);
      expect(rpc.requests.filter(({ command }) => command.type === "turn.submit" && command.threadId === d.targetThreadId)).toHaveLength(1);
      noRootResult(harness, data);
    } finally { rpc.unregister(); }
  });
}, 60_000);

it.each(["budget", "cancel"] as const)("closes %s through real launch settlement without a join or fabricated final", async (mode) => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness, 2, undefined, { regionDefinition: (bindingId, projectId) =>
      regionsDefinition({ bindingId, projectId, maxTasks: mode === "budget" ? 3 : 64 }) });
    const rpc = rpcFor(harness, data);
    await installCapacity(harness, data, 2, 2);
    const chief = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, { launchId: data.launchId!, compilerVersion: "controller-regions-v1" });
    const scope = () => harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get()!;
    const visit = (nodeId: string) => {
      const row = scope().regionState!.visits.find((item) => item.nodeId === nodeId && item.phase === "open")!;
      return harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, row.id)).get()!;
    };
    try {
      await until(harness, () => requests(harness, chief.threadId).length === 1);
      await admit(harness, data, rpc, chief.threadId, "failure-plan");
      parsedDispatch(await tool(harness, data, chief.threadId, "graph_dispatch", { edgeId: "dispatch", prompt: "FAILURE_SPEC" }, "failure-dispatch", "failure-plan"));
      await finish(harness, data, chief.threadId, "failure-plan");
      const d = visit("D");
      await until(harness, () => requests(harness, d.targetThreadId).length === 1);
      await admit(harness, data, rpc, d.targetThreadId, "failure-D");
      await finish(harness, data, d.targetThreadId, "failure-D", "RAW_D");
      await until(harness, () => requests(harness, chief.threadId).length === 2);
      await admit(harness, data, rpc, chief.threadId, "failure-review");
      const page = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", {}, "failure-results", "failure-review"), reportPage);
      const raw = page.results[0]!;
      const verified = connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", { resultId: raw.id,
        verdict: "accepted", outcome: "success", evidence: { summary: "Checked original D", references: [raw.id] } },
      "failure-verify", "failure-review"), z.object({ regionDisposition: z.object({ disposition: z.string(), reason: z.string().nullable() }) }));
      if (mode === "budget") {
        expect(verified.regionDisposition).toMatchObject({ disposition: "failed", reason: "tasks" });
        expect(scope().regionState!.visits).toHaveLength(1);
        expect(scope().regionState!.forks).toEqual([]);
      }
      await finish(harness, data, chief.threadId, "failure-review");
      if (mode === "cancel") {
        const a = visit("A"), b = visit("B");
        await until(harness, () => requests(harness, a.targetThreadId).length === 1 && requests(harness, b.targetThreadId).length === 1);
        await admit(harness, data, rpc, a.targetThreadId, "cancel-A");
        await admit(harness, data, rpc, b.targetThreadId, "cancel-B");
        const response = await harness.app.request("/api/v1/threads/" + a.targetThreadId + "/stop", {
          method: "POST", headers: { "content-type": "application/json" }, body: "{}",
        });
        expect(response.status, await response.clone().text()).toBe(200);
        await reconcileAgentTeamChatLaunch(harness.deps, data.launchId!);
        expect(getThread(harness.db, a.targetThreadId)?.status).toBe("stopping");
        expect(scope().regionState!.phase).toBe("failed");
        expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get()?.capacityState).toBe("held");
        expect(harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, data.teamQueueId!)).get()?.state).toBe("running");
        for (const [decision, turnId] of [[a, "cancel-A"], [b, "cancel-B"]] as const)
          await post(harness, data, decision.targetThreadId, [{ type: "turn/completed", threadId: decision.targetThreadId,
            providerThreadId: "native-" + decision.targetThreadId, scope: turnScope(turnId), status: "interrupted" }]);
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
        await reconcileAgentTeamChatLaunch(harness.deps, data.launchId!);
        await recover(harness);
      }
      expect(harness.db.select().from(agentTeamChatLaunches).where(eq(agentTeamChatLaunches.id, data.launchId!)).get())
        .toMatchObject({ phase: "settled", settlementKind: "failed" });
      expect(harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, data.teamQueueId!)).get()?.state).toBe("failed");
      expect(harness.db.select().from(agentTeamGraphDecisions).all().filter((decision) => decision.kind === "finalize")).toEqual([]);
      expect(scope().regionState!.visits.some((visit) => visit.nodeId === "K")).toBe(false);
      expect(harness.db.select().from(agentTeamGraphDecisions).all().filter((decision) => decision.capacityState === "held")).toEqual([]);
      noRootResult(harness, data);
    } finally { rpc.unregister(); }
  });
}, 60_000);


it.each([{ name: "join", nested: false, rework: false, cycle: false, direct: false },
  { name: "nested", nested: true, rework: false, cycle: false, direct: false },
  { name: "rework", nested: false, rework: true, cycle: false, direct: false },
  { name: "cycle", nested: false, rework: false, cycle: true, direct: false },
  { name: "direct-arrival", nested: false, rework: false, cycle: false, direct: true }])("executes $name through real branches and one same-chief final", async ({ nested, rework, cycle, direct }) => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness, 2, undefined, { regionDefinition: (bindingId, projectId) => regionsDefinition({ nested, cycle, direct, bindingId, projectId }) });
    const rpc = rpcFor(harness, data);
    const gate = await installCapacity(harness, data, 2, 2);
    const chief = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, { launchId: data.launchId!, compilerVersion: "controller-regions-v1" });
    let chiefCount = 1;
    const scope = () => {
      const row = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get();
      if (!row?.regionState) throw new Error("Missing durable region state");
      return row;
    };
    const visit = (nodeId: string) => {
      const found = scope().regionState!.visits.find((visit) => visit.nodeId === nodeId && visit.phase === "open");
      if (!found) throw new Error("Missing open visit " + nodeId);
      const decision = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, found.id)).get();
      if (!decision) throw new Error("Missing persisted stage decision");
      return decision;
    };
    async function start(nodeId: string) {
      const decision = visit(nodeId);
      await until(harness, () => requests(harness, decision.targetThreadId).length === 1);
      await admit(harness, data, rpc, decision.targetThreadId, "work-" + nodeId);
      const sources = connectedToolResult(await tool(harness, data, decision.targetThreadId, "managed_results", { limit: 10 },
        "sources-" + decision.id, "work-" + nodeId), reportPage);
      const incoming = scope().regionState!.visits.find((item) => item.id === decision.id)!.sourceVisitIds;
      for (const id of incoming) {
        const receipt = scope().regionState!.receipts.find((item) => item.visitId === id)!;
        expect(sources.results.some((item) => item.id === receipt.resultId)).toBe(true);
      }
      return decision;
    }
    async function complete(nodeId: string, outcome: "success" | "failure" | "rework" = "success") {
      const decision = visit(nodeId);
      await finish(harness, data, decision.targetThreadId, "work-" + nodeId, "RAW_" + nodeId,
        outcome === "failure" ? "failed" : "completed");
      chiefCount++;
      await until(harness, () => requests(harness, chief.threadId).length === chiefCount);
      const turn = "review-" + nodeId + "-" + chiefCount;
      await admit(harness, data, rpc, chief.threadId, turn);
      const page = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", {}, turn + "-results", turn), reportPage);
      const raw = page.results.find((item) => item.output === "RAW_" + nodeId);
      if (!raw) throw new Error("Missing exact raw " + nodeId);
      const args = { resultId: raw.id, verdict: outcome === "rework" ? "rejected" : "accepted",
        ...(outcome === "rework" ? {} : { outcome }), evidence: { summary: "Checked " + nodeId, references: [raw.id] } };
      connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", args, turn + "-verify", turn),
        z.object({ verdict: z.literal(outcome === "rework" ? "rejected" : "accepted") }));
      const snapshot = structuredClone(scope().regionState);
      connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", args, turn + "-replay", turn),
        z.object({ verdict: z.literal(outcome === "rework" ? "rejected" : "accepted") }));
      expect(scope().regionState).toEqual(snapshot);
      for (const id of snapshot!.receipts.find((receipt) => receipt.resultId === raw.id)!.successorIds) {
        const successor = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, id)).get()!;
        expect(requests(harness, successor.targetThreadId)).toHaveLength(0);
      }
      noRootResult(harness, data);
      if (snapshot!.phase === "complete") {
        const drain = await holdThreadDrain(harness, chief.threadId);
        try {
          await finish(harness, data, chief.threadId, turn);
          await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
          expect(scope().phase).toBe("finalizing");
          const epoch = scope().waitEpoch;
          await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
          expect(scope().waitEpoch).toBe(epoch);
          await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
          const final = harness.db.select().from(agentTeamGraphDecisions).all().find((decision) => decision.scopeId === chief.scopeId && decision.kind === "finalize")!;
          const source = harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.id, snapshot!.receipts[0]!.resultId)).get()!;
          const input = getAgentTeamManagedInput(harness.db, source.inputId)!;
          const original = harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId)).get()!.originalRequestId;
          const check = () => requireAgentTeamControllerDecisionForMaterialization(harness.db, { decisionId: final.id, now: Date.now() });
          expect(check).not.toThrow();
          harness.db.update(queuedTaskRuns).set({ originalRequestId: requests(harness, chief.threadId)[0]!.requestId })
            .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId)).run();
          expect(check).toThrow("Region receipt source hash changed");
          harness.db.update(queuedTaskRuns).set({ originalRequestId: original }).where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId)).run();
          expect(check).not.toThrow();
        } finally { drain.release(); await drain.settled; }
      } else await finish(harness, data, chief.threadId, turn);
      return decision;
    }
    try {
      await until(harness, () => requests(harness, chief.threadId).length === 1);
      await admit(harness, data, rpc, chief.threadId, "plan");
      parsedDispatch(await tool(harness, data, chief.threadId, "graph_dispatch", { edgeId: "dispatch", prompt: "EXACT_REGIONAL_SPEC" }, "dispatch", "plan"));
      await finish(harness, data, chief.threadId, "plan");
      await start("D"); await complete("D");
      const a = visit("A"), b = direct ? null : visit("B");
      await until(harness, () => requests(harness, a.targetThreadId).length === 1 && (b === null || requests(harness, b.targetThreadId).length === 1));
      await admit(harness, data, rpc, a.targetThreadId, "work-A");
      if (b !== null) await admit(harness, data, rpc, b.targetThreadId, "work-B");
      let closed = b === null ? a : await complete("B", "failure");
      expect(scope().regionState!.visits.some((visit) => visit.nodeId === "K")).toBe(false);
      if (b !== null) {
      const directory = mkdtempSync(join(tmpdir(), "bb-regions-reopen-"));
      try {
        const path = join(directory, "state.sqlite");
        await harness.db.$client.backup(path);
        const reopened = createConnection(path);
        try {
          const saved = requireAgentTeamControllerScopeContext(reopened, chief.scopeId).scope;
          expect(saved.regionState).toEqual(scope().regionState);
          const receipt = saved.regionState!.receipts.at(-1)!;
          const source = reopened.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.id, receipt.resultId)).get()!;
          const before = reopened.select().from(agentTeamGraphDecisions).all();
          reopened.transaction((tx) => verifyAgentTeamResultInTransaction(tx, { resultId: source.id,
            verdict: "accepted", outcome: "failure", evidence: source.evidence!,
            verifier: { kind: "managed-input", inputId: receipt.reviewInputId } }));
          expect(reopened.select().from(agentTeamGraphDecisions).all()).toEqual(before);
        } finally { reopened.$client.close(); }
      } finally { rmSync(directory, { recursive: true, force: true }); }
      }
      if (rework) { await complete("A", "rework"); await start("A"); }
      const acceptedA = await complete("A");
      if (direct) closed = acceptedA;
      if (nested) {
        const x = visit("X"), y = visit("Y");
        await until(harness, () => requests(harness, x.targetThreadId).length === 1 && requests(harness, y.targetThreadId).length === 1);
        await admit(harness, data, rpc, x.targetThreadId, "work-X");
        await admit(harness, data, rpc, y.targetThreadId, "work-Y");
        await complete("Y", "failure");
        expect(scope().regionState!.visits.some((visit) => visit.nodeId === "J")).toBe(false);
        await complete("X");
        await start("J"); await complete("J");
      }
      expect(() => harness.db.transaction((tx) => prepareAgentTeamControllerRawBranchStopInTransaction(tx, {
        taskId: closed.targetTaskId, operationId: "late-closed-stop", now: Date.now(),
      }))).toThrow("branch_closed");
      await start("K"); await complete("K");
      if (cycle) { await start("D"); await complete("D", "failure"); }
      expect(scope().regionState!.phase).toBe("complete");
      chiefCount++;
      await until(harness, () => requests(harness, chief.threadId).length === chiefCount);
      await admit(harness, data, rpc, chief.threadId, "final");
      await finish(harness, data, chief.threadId, "final", "ONE_REGIONAL_FINAL");
      await recover(harness);
      await post(harness, data, chief.threadId, [{ type: "turn/completed", threadId: chief.threadId,
        providerThreadId: "native-" + chief.threadId, scope: turnScope("final"), status: "completed" }]);
      await recover(harness);
      expect(harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.taskId, data.accepted.task.id)).all()).toHaveLength(1);
      expect(harness.db.select().from(agentTeamOriginDeliveries).all()).toHaveLength(1);
      expect(listEvents(harness.db, { threadId: data.thread.id }).filter((event) => event.type === "system/operation" &&
        JSON.parse(event.data).operation === AGENT_TEAM_RESULT_OPERATION)).toHaveLength(1);
      expect(scope().regionState!.visits.filter((visit) => visit.nodeId === "K")).toHaveLength(1);
      expect(rpc.requests.filter(({ command }) => command.type === "thread.start" && command.threadId === chief.threadId)).toHaveLength(1);
      expect(gate.snapshots.every((sample) => sample.running.length <= 2 && new Set(sample.running).size === sample.running.length)).toBe(true);
    } finally { rpc.unregister(); }
  });
}, 90_000);
