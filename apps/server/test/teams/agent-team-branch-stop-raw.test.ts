import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import type { HostDaemonOnlineRpcRequestMessage } from "@bb/host-daemon-contract";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import {
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  queuedTaskRuns,
  readThreadRunState,
  getThread,
} from "@bb/db";
import {
  admit, assertExactAdmission, begin, cleanupConnectedFixture, connectedToolResult, finish,
  noRootResult, post, recover, reportPage, requests, rpcFor, tool, until,
} from "../helpers/agent-team-fanout-connected.js";
import { turnScope } from "@bb/domain";
import { registerHostRpcResponder, EMPTY_WORKSPACE_AGENT_CONTEXT } from "../helpers/host-rpc.js";
import { modelList } from "../helpers/provider-model-catalogs.js";
import { withTestHarness } from "../helpers/test-app.js";
import { internalAuthHeaders } from "../helpers/commands.js";
import { resumeAgentTeamExecutionStop } from "../../src/services/teams/agent-team-stop.js";

afterEach(cleanupConnectedFixture);

function barrier() {
  let release!: () => void;
  let entered!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  const arrived = new Promise<void>((resolve) => { entered = resolve; });
  return { promise, arrived, release, enter: entered };
}

it.each(["ACK-before-terminal", "terminal-before-ACK", "completion-before-ACK", "failure-before-ACK"])("raw-active A Stop preserves B with %s", async (order) => {
  await withTestHarness(async (harness) => {
    const { data, rpc: priorRpc, chief, members } = await begin(harness, 2, 2, 2);
    const stopRpc = barrier();
    let rpc!: ReturnType<typeof registerHostRpcResponder>;
    try {
      await finish(harness, data, chief.threadId, "C-produce");
      await until(harness, () => members.every((member) => requests(harness, member.targetThreadId).length === 1));
      const a = members[0];
      const b = members[1];
      if (a === undefined || b === undefined) throw new Error("Missing actual fork members");
      await admit(harness, data, priorRpc, a.targetThreadId, "branch-A-raw");
      await admit(harness, data, priorRpc, b.targetThreadId, "branch-B-raw");
      assertExactAdmission(harness, a.id);
      assertExactAdmission(harness, b.id);
      priorRpc.unregister();
      rpc = registerHostRpcResponder(harness, {
        hostId: data.host.id,
        sessionId: data.session.id,
        onMachineEnvironment: () => {},
        handle: async ({ command }: HostDaemonOnlineRpcRequestMessage) => {
          if (command.type === "thread.stop" && command.threadId === a.targetThreadId) {
            stopRpc.enter();
            await stopRpc.promise;
            return { ok: true, result: { providerCheckpointId: null } };
          }
          if (command.type === "provider.list_models") return { ok: true, result: {
            accountIdentity: { evidenceVersion: 1, routeMode: "nativeDirect", assurance: "ephemeral-auth-owner-v1",
              profile: { kind: "current", fingerprint: "e".repeat(64) }, account: { id: "controller-fixture", userId: "controller-owner" } },
            models: modelList("gpt-5"), selectedOnlyModels: [],
          } };
          if (command.type === "host.read_workspace_agent_context") return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
          throw new Error("Unexpected RPC after branch admission " + command.type);
        },
      });
      const aRequest = requests(harness, a.targetThreadId).at(-1);
      const bRequest = requests(harness, b.targetThreadId).at(-1);
      const aExecution = harness.db.select().from(agentTeamTaskExecutions).where(eq(agentTeamTaskExecutions.threadId, a.targetThreadId)).get();
      const bDecisionBefore = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, b.id)).get();
      const scopeBefore = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get();
      if (!aRequest || !bRequest || !aExecution || !bDecisionBefore || !scopeBefore) throw new Error("Missing admitted branch authority");
      const aRunBefore = harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.requestId, aRequest.requestId)).get();
      const bRunBefore = harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.requestId, bRequest.requestId)).get();
      const aBefore = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get();
      const stopRequest = harness.app.request("/api/v1/threads/" + a.targetThreadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      await stopRpc.arrived;
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get()?.capacityState).toBe("held");
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, b.id)).get()).toEqual(bDecisionBefore);
      expect(requests(harness, b.targetThreadId)).toHaveLength(1);
      if (order !== "ACK-before-terminal") {
        await post(harness, data, a.targetThreadId, [{
          type: "turn/completed", threadId: a.targetThreadId, providerThreadId: "native-" + a.targetThreadId,
          scope: turnScope("branch-A-raw"), status: order === "completion-before-ACK" ? "completed" : order === "failure-before-ACK" ? "failed" : "interrupted",
          ...(order === "failure-before-ACK" ? { error: { message: "Native turn failed during Stop" } } : {}),
        }]);
        expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get()?.capacityState).toBe("held");
      }
      stopRpc.release();
      const response = await stopRequest;
      expect(response.status, await response.clone().text()).toBe(200);
      const stopAfterAck = readThreadRunState(harness.db, a.targetThreadId).stop;
      expect(stopAfterAck?.ackedAt).not.toBeNull();
      if (order === "ACK-before-terminal") {
        expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get()?.capacityState).toBe("held");
        expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get()?.branchState?.stop?.state).toBe("requested");
        const foreign = await harness.app.request("/internal/session/events", {
          method: "POST", headers: internalAuthHeaders(harness), body: JSON.stringify({
            sessionId: data.session.id, eventGroups: groupHostDaemonEvents([{
              threadId: a.targetThreadId, source: { providerId: "codex", providerSessionId: null }, event: {
                type: "turn/completed", threadId: a.targetThreadId, providerThreadId: "native-" + a.targetThreadId,
                scope: turnScope("foreign-turn"), status: "failed", error: { message: "Stale failure" },
              },
            }]),
          }),
        });
        expect(foreign.status).toBe(409);
        await resumeAgentTeamExecutionStop(harness.deps, aExecution.id);
        expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get()?.capacityState).toBe("held");
      }
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, b.id)).get()).toEqual(bDecisionBefore);
      expect(harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.requestId, aRequest.requestId)).get()?.originalRequestId)
        .toBe(aRunBefore?.originalRequestId);
      expect(harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.requestId, bRequest.requestId)).get()).toEqual(bRunBefore);
      expect(rpc.requests.filter(({ command }) => command.type === "thread.stop" && command.threadId === a.targetThreadId)).toHaveLength(1);
      expect(rpc.requests.some(({ command }) => command.type === "thread.stop" && command.threadId === b.targetThreadId)).toBe(false);
      if (order === "ACK-before-terminal") await post(harness, data, a.targetThreadId, [{
        type: "turn/completed", threadId: a.targetThreadId, providerThreadId: "native-" + a.targetThreadId,
        scope: turnScope("branch-A-raw"), status: "interrupted",
      }]);
      await resumeAgentTeamExecutionStop(harness.deps, aExecution.id);
      const aAfterTerminal = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get();
      const scopeAfterTerminal = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get();
      const runAfterTerminal = harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.requestId, aRequest.requestId)).get();
      expect(aAfterTerminal?.branchState?.failure).toMatchObject({
        version: 1, reason: "branch-cancelled", sourceDecisionId: a.id,
        branchRootDecisionId: a.id, scopeCancelEpoch: scopeAfterTerminal?.cancelEpoch,
        branchEpoch: aBefore!.branchState!.branchCancelEpoch + 1,
      });
      expect(scopeAfterTerminal?.fanoutState?.aggregateFailure).toMatchObject({
        version: 1, reason: "branch-cancelled", sourceDecisionId: a.id, branchRootDecisionId: a.id,
      });
      expect(aAfterTerminal?.branchProvenance).toEqual(aBefore?.branchProvenance);
      expect(aAfterTerminal?.capacityState, JSON.stringify({ core: readThreadRunState(harness.db, a.targetThreadId),
        status: getThread(harness.db, a.targetThreadId)?.status, run: runAfterTerminal,
        warnings: data.warnings.mock.calls, errors: data.errors.mock.calls })).toBe("released");
      expect(aAfterTerminal?.branchState?.phase).toBe("settled");
      expect(aAfterTerminal?.branchState?.stop?.state).toBe("settled");
      expect(aAfterTerminal?.branchState?.branchCancelEpoch).toBe(aBefore!.branchState!.branchCancelEpoch + 1);
      expect(scopeAfterTerminal?.requestGeneration).toBe(scopeBefore.requestGeneration);
      expect(scopeAfterTerminal?.ownerGeneration).toBe(scopeBefore.ownerGeneration);
      expect(scopeAfterTerminal?.cancelEpoch).toBe(scopeBefore.cancelEpoch);
      expect(scopeAfterTerminal?.controlTurnCount).toBe(scopeBefore.controlTurnCount);
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, b.id)).get()).toEqual(bDecisionBefore);
      expect(runAfterTerminal).toMatchObject({
        originalRequestId: aRunBefore?.originalRequestId, requestId: aRunBefore?.requestId,
        providerId: aRunBefore?.providerId, providerSessionId: aRunBefore?.providerSessionId,
      });
      expect(harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.requestId, bRequest.requestId)).get()).toEqual(bRunBefore);
      noRootResult(harness, data);
      const replay = await harness.app.request("/api/v1/threads/" + a.targetThreadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      expect(replay.status).toBe(200);
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get()).toEqual(aAfterTerminal);
      rpc.unregister();
      const allRpcRequests = [...priorRpc.requests, ...rpc.requests];
      rpc = rpcFor(harness, data);
      rpc.requests.push(...allRpcRequests);
      await finish(harness, data, b.targetThreadId, "branch-B-raw", "Independent raw B evidence");
      await recover(harness);
      await until(harness, () => requests(harness, chief.threadId).length === 3);
      const raw = harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.taskId, b.targetTaskId)).get();
      expect(raw).toMatchObject({ output: "Independent raw B evidence", verdict: "unverified", terminalState: "succeeded" });
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, b.id)).get()?.branchState?.arrival).toBeNull();
      await admit(harness, data, rpc, chief.threadId, "chief-review-B");
      const page = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", {},
        "B-results", "chief-review-B"), reportPage);
      expect(page.results.find((item) => item.id === raw?.id)?.verdict).toBe("unverified");
      connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", {
        resultId: raw!.id, verdict: "accepted", outcome: "success",
        evidence: { summary: "Independent B accepted by the same chief", references: ["branch-B-raw"] },
      }, "B-verify", "chief-review-B"), z.object({ verdict: z.literal("accepted") }));
      expect(harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.id, raw!.id)).get()?.verdict).toBe("accepted");
      await finish(harness, data, chief.threadId, "chief-review-B");
      await recover(harness);
      expect(requests(harness, chief.threadId)).toHaveLength(3);
      expect(requests(harness, b.targetThreadId)).toHaveLength(1);
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, b.id)).get()?.branchState?.phase).toBe("settled");
      noRootResult(harness, data);
    } finally { stopRpc.release(); rpc?.unregister(); }
  });
}, 60_000);

it("public Stop on a real dormant target records its own branch failure without admitting it", async () => {
  await withTestHarness(async (harness) => {
    const { data, rpc, chief, members } = await begin(harness, 1, 1, 1);
    try {
      await finish(harness, data, chief.threadId, "C-produce");
      await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
      const active = members.find((member) => requests(harness, member.targetThreadId).length === 1);
      const dormant = members.find((member) => member.id !== active?.id);
      if (active === undefined || dormant === undefined) throw new Error("Missing actual active and dormant fork members");
      await admit(harness, data, rpc, active.targetThreadId, "branch-A-raw");
      const dormantBefore = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, dormant.id)).get();
      const activeBefore = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, active.id)).get();
      const scopeBefore = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get();
      if (!dormantBefore || !activeBefore || !scopeBefore || dormantBefore.capacityState !== "dormant")
        throw new Error("Producer did not create an actual dormant sibling");
      const response = await harness.app.request("/api/v1/threads/" + dormant.targetThreadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      expect(response.status, await response.clone().text()).toBe(200);
      const dormantAfter = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, dormant.id)).get();
      const scopeAfter = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get();
      expect(requests(harness, dormant.targetThreadId)).toHaveLength(0);
      expect(rpc.requests.some(({ command }) => command.type === "thread.stop" && command.threadId === dormant.targetThreadId)).toBe(false);
      expect(dormantAfter?.branchState?.failure).toMatchObject({
        version: 1, reason: "branch-cancelled", sourceDecisionId: dormant.id, branchRootDecisionId: dormant.id,
      });
      expect(scopeAfter?.fanoutState?.aggregateFailure).toMatchObject({
        version: 1, reason: "branch-cancelled", sourceDecisionId: dormant.id, branchRootDecisionId: dormant.id,
      });
      expect(dormantAfter?.branchState?.branchCancelEpoch).toBe(dormantBefore.branchState!.branchCancelEpoch + 1);
      expect(dormantAfter?.branchProvenance).toEqual(dormantBefore.branchProvenance);
      expect(dormantAfter?.capacityState).toBe("released");
      expect(dormantAfter?.branchState?.phase).toBe("settled");
      expect(dormantAfter?.branchState?.stop?.state).toBe("settled");
      expect(scopeAfter?.requestGeneration).toBe(scopeBefore.requestGeneration);
      expect(scopeAfter?.ownerGeneration).toBe(scopeBefore.ownerGeneration);
      expect(scopeAfter?.cancelEpoch).toBe(scopeBefore.cancelEpoch);
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, active.id)).get()).toEqual(activeBefore);
      noRootResult(harness, data);
    } finally { rpc.unregister(); }
  });
}, 60_000);
