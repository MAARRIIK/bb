import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { agentTeamChatLaunches, agentTeamGraphDecisions, agentTeamGraphScopes, agentTeamTaskExecutions,
  getThread, readThreadRunState } from "@bb/db";
import { bootstrapAgentTeamControllerGraphChatLaunch } from "../../src/services/teams/agent-team-graph-launch.js";
import { regionsDefinition } from "../helpers/controller-regions-fixture.js";
import { regionFaultFixture, settleRegionStop, stopRegion, type RegionFaultPhase } from "../helpers/agent-team-regions-faults.js";
import { admit, cleanupConnectedFixture, fixture, finish, noRootResult, recover, requests, until } from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

it.each<RegionFaultPhase>(["planning", "dormant", "worker", "managed", "review", "verified", "join-wait", "join", "final"])(
  "root Stop fences %s and late success without cancelling another request", async (phase) => {
    await withTestHarness(async (harness) => {
      const state = await regionFaultFixture(harness, phase);
      const { data, rpc, chief, active } = state;
      try {
        const other = fixture(harness, 2, data, { regionDefinition: (bindingId, projectId) => regionsDefinition({ child: true, bindingId, projectId }) });
        const independent = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, {
          launchId: other.launchId!, compilerVersion: "controller-regions-v1",
        });
        await until(harness, () => requests(harness, independent.threadId).length === 1);
        await admit(harness, other, rpc, independent.threadId, "independent-plan");
        const otherExecution = harness.db.select().from(agentTeamTaskExecutions).where(eq(agentTeamTaskExecutions.threadId, independent.threadId)).get()!;
        const before = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, chief.scopeId)).all();
        await stopRegion(harness, data, chief.threadId);
        for (const [threadId] of active) {
          expect(readThreadRunState(harness.db, threadId).stop?.ackedAt).toEqual(expect.any(Number));
          expect(getThread(harness.db, threadId)?.status).toBe("stopping");
        }
        expect(harness.db.select().from(agentTeamChatLaunches).where(eq(agentTeamChatLaunches.id, data.launchId!)).get()?.phase).not.toBe("settled");
        await settleRegionStop(harness, data, active);
        const frozen = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get()!;
        const settledDecisions = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, chief.scopeId)).all();
        expect(settledDecisions).toHaveLength(before.length);
        expect(settledDecisions.filter((decision) => decision.capacityState === "held")).toEqual([]);
        for (const [threadId, turn] of active)
          await finish(harness, data, threadId, turn, "LATE_CANCELLED_SUCCESS");
        await recover(harness);
        expect(harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get()).toEqual(frozen);
        expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, chief.scopeId)).all()).toEqual(settledDecisions);
        expect(harness.db.select().from(agentTeamTaskExecutions).where(eq(agentTeamTaskExecutions.id, otherExecution.id)).get()).toEqual(otherExecution);
        expect(getThread(harness.db, independent.threadId)?.status).toBe("active");
        noRootResult(harness, data);
        noRootResult(harness, other);
      } finally { rpc.unregister(); }
    });
  }, 90_000,
);
