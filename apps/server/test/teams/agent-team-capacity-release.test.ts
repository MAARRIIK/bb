import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { agentTeamGraphDecisions, getThread, queuedThreadMessages } from "@bb/db";
import { queuedMessageWaitingOnSchema, turnScope } from "@bb/domain";
import { threadRunningResponseSchema } from "@bb/server-contract";
import { bootstrapAgentTeamControllerGraphChatLaunch } from "../../src/services/teams/agent-team-graph-launch.js";
import { agentTeamStopRecoverySweep } from "../../src/services/teams/agent-team-stop.js";
import {
  admit, begin, cleanupConnectedFixture, connectedToolResult, deferred, finish, fixture, noRootResult,
  post, recover, reportPage, requests, rpcFor, targetAutomaticQueue, tool, until, untilTarget,
} from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

async function running(harness: TestAppHarness) {
  const response = await harness.app.request("/api/v1/threads/running");
  expect(response.status).toBe(200);
  const rows = threadRunningResponseSchema.parse(await response.json());
  expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  return rows;
}

it.each([{ team: 1, stage: 1 }, { team: 2, stage: 1 }])(
  "separates team=$team and stage=$stage from global2/host2 with one parked chief", async ({ team, stage }) => {
    await withTestHarness(async (harness) => {
      const { data, rpc, chief, members } = await begin(harness, 2, 2, stage, { teamLimit: team });
      try {
        await finish(harness, data, chief.threadId, "C-produce");
        await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
        const first = members.find((member) => requests(harness, member.targetThreadId).length === 1)!;
        const second = members.find((member) => member.id !== first.id)!;
        await admit(harness, data, rpc, first.targetThreadId, "team-first");
        expect(requests(harness, second.targetThreadId)).toHaveLength(0);
        expect((await running(harness)).map((row) => row.id)).toEqual([first.targetThreadId]);
        await finish(harness, data, first.targetThreadId, "team-first", "Team cap raw");
        await until(harness, () => requests(harness, second.targetThreadId).length === 1 || requests(harness, chief.threadId).length === 3);
        if (team === 2) {
          await until(harness, () => requests(harness, second.targetThreadId).length === 1 && requests(harness, chief.threadId).length === 3);
          await admit(harness, data, rpc, second.targetThreadId, "team-second");
          await admit(harness, data, rpc, chief.threadId, "team-review");
          expect((await running(harness)).map((row) => row.id).sort()).toEqual([second.targetThreadId, chief.threadId].sort());
        } else {
          const secondFirst = requests(harness, second.targetThreadId).length === 1;
          expect(requests(harness, chief.threadId)).toHaveLength(secondFirst ? 2 : 3);
          expect((await running(harness)).length).toBe(1);
          if (secondFirst) {
            await admit(harness, data, rpc, second.targetThreadId, "team-second");
            await finish(harness, data, second.targetThreadId, "team-second", "Second team raw");
            await until(harness, () => requests(harness, chief.threadId).length === 3);
          }
          await admit(harness, data, rpc, chief.threadId, "team-review");
          const page = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", {}, "team-results", "team-review"), reportPage);
          const raw = page.results.find((item) => item.output === "Team cap raw");
          if (!raw) throw new Error("Missing first owned raw");
          connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", { resultId: raw.id,
            verdict: "accepted", outcome: "success", evidence: { summary: "Checked team-cap raw", references: ["team-first"] },
          }, "team-verify", "team-review"), z.object({ verdict: z.literal("accepted") }));
          await finish(harness, data, chief.threadId, "team-review");
          if (!secondFirst) {
            await until(harness, () => requests(harness, second.targetThreadId).length === 1);
            await admit(harness, data, rpc, second.targetThreadId, "team-second");
          }
          expect((await running(harness)).length).toBeLessThanOrEqual(1);
        }
        noRootResult(harness, data);
      } finally { rpc.unregister(); }
    });
  }, 60_000,
);

it.each([1, 2])("holds the actual slot after ACK and reacquires once after native terminal at global/host%s", async (limit) => {
  await withTestHarness(async (harness) => {
    const started = await begin(harness, limit, limit, 2);
    const { data, chief, members, gate } = started;
    const stopEntered = deferred();
    const stopReleased = deferred();
    let rpc = started.rpc;
    try {
      await finish(harness, data, chief.threadId, "C-produce");
      await until(harness, () => members.filter((member) => requests(harness, member.targetThreadId).length === 1).length === limit);
      const active = members.filter((member) => requests(harness, member.targetThreadId).length === 1);
      const stopped = active[0]!;
      for (const [index, member] of active.entries()) await admit(harness, data, rpc, member.targetThreadId, "occupied-" + index);
      expect((await running(harness)).map((row) => row.id).sort()).toEqual(active.map((member) => member.targetThreadId).sort());
      const contender = limit === 2 ? fixture(harness, 2, data) : null;
      const next = contender === null ? null : bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, {
        launchId: contender.launchId!, compilerVersion: "controller-fanout-v1",
      });
      if (next !== null) {
        await targetAutomaticQueue(harness, next.threadId);
        expect(requests(harness, next.threadId)).toHaveLength(0);
      }
      rpc.unregister();
      const priorRequests = rpc.requests;
      rpc = rpcFor(harness, data, async (threadId) => {
        if (threadId === stopped.targetThreadId) { stopEntered.release(); await stopReleased.promise; }
      });
      rpc.requests.push(...priorRequests);
      const responsePromise = harness.app.request("/api/v1/threads/" + stopped.targetThreadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      await stopEntered.promise;
      expect((await running(harness)).length).toBe(limit);
      stopReleased.release();
      const response = await responsePromise;
      expect(response.status, await response.clone().text()).toBe(200);
      await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await recover(harness);
      expect(getThread(harness.db, stopped.targetThreadId)?.status).toBe("stopping");
      expect((await running(harness)).map((row) => row.id).sort()).toEqual(active.map((member) => member.targetThreadId).sort());
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, stopped.id)).get()?.capacityState).toBe("held");
      expect(requests(harness, next?.threadId ?? members.find((member) => member.id !== stopped.id)!.targetThreadId)).toHaveLength(0);
      await post(harness, data, stopped.targetThreadId, [{ type: "turn/completed", threadId: stopped.targetThreadId,
        providerThreadId: "native-" + stopped.targetThreadId, scope: turnScope("occupied-0"), status: "interrupted" }]);
      await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await recover(harness);
      const target = next?.threadId ?? members.find((member) => member.id !== stopped.id)!.targetThreadId;
      await until(harness, () => requests(harness, target).length === 1);
      await admit(harness, contender ?? data, rpc, target, "reacquired");
      const expected = [...active.filter((member) => member.id !== stopped.id).map((member) => member.targetThreadId), target].sort();
      expect((await running(harness)).map((row) => row.id).sort()).toEqual(expected);
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, stopped.id)).get()?.capacityState).toBe("released");
      await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await recover(harness);
      expect(requests(harness, target)).toHaveLength(1);
      expect((await running(harness)).map((row) => row.id).sort()).toEqual(expected);
      expect(gate.snapshots.every((sample) => sample.running.length <= limit && new Set(sample.running).size === sample.running.length)).toBe(true);
      noRootResult(harness, data);
    } finally { stopReleased.release(); rpc.unregister(); }
  });
}, 60_000);

it("uses independent host pools under the same global limit and rechecks a changed host limit", async () => {
  await withTestHarness(async (harness) => {
    const { data, rpc, gate, chief, members } = await begin(harness, 2, 1, 2);
    let otherRpc: ReturnType<typeof rpcFor> | undefined;
    try {
      await finish(harness, data, chief.threadId, "C-produce");
      await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
      const first = members.find((member) => requests(harness, member.targetThreadId).length === 1)!;
      await admit(harness, data, rpc, first.targetThreadId, "host-one-work");
      const other = fixture(harness, 2, undefined, { teamId: "capacity-other-host" });
      otherRpc = rpcFor(harness, other);
      expect(other.host.id).not.toBe(data.host.id);
      const otherChief = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, {
        launchId: other.launchId!, compilerVersion: "controller-fanout-v1",
      });
      await untilTarget(harness, otherChief.threadId, () => requests(harness, otherChief.threadId).length === 1);
      await admit(harness, other, otherRpc, otherChief.threadId, "host-two-work");
      const occupied = await running(harness);
      expect(occupied.map((row) => row.hostId).sort()).toEqual([data.host.id, other.host.id].sort());
      const queued = fixture(harness, 2, data);
      const waiting = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, {
        launchId: queued.launchId!, compilerVersion: "controller-fanout-v1",
      });
      await targetAutomaticQueue(harness, waiting.threadId);
      expect(requests(harness, waiting.threadId)).toHaveLength(0);
      await finish(harness, other, otherChief.threadId, "host-two-work");
      await recover(harness);
      await targetAutomaticQueue(harness, waiting.threadId);
      expect(requests(harness, waiting.threadId)).toHaveLength(0);
      const row = harness.db.select().from(queuedThreadMessages).where(eq(queuedThreadMessages.threadId, waiting.threadId)).get();
      expect(row?.waitingOn && queuedMessageWaitingOnSchema.parse(JSON.parse(row.waitingOn))).toMatchObject({ kind: "plugin", pluginId: "concurrency-limit" });
      expect((await running(harness)).map((row) => row.id)).toEqual([first.targetThreadId]);
      await gate.configure(2, 2);
      const sibling = members.find((member) => member.id !== first.id)!;
      await until(harness, () => requests(harness, waiting.threadId).length === 1 || requests(harness, sibling.targetThreadId).length === 1);
      const target = requests(harness, waiting.threadId).length === 1 ? waiting.threadId : sibling.targetThreadId;
      const loser = target === waiting.threadId ? sibling.targetThreadId : waiting.threadId;
      await admit(harness, target === waiting.threadId ? queued : data, rpc, target, "host-one-reconfigured");
      expect(requests(harness, loser)).toHaveLength(0);
      expect((await running(harness)).map((row) => row.id).sort()).toEqual([first.targetThreadId, target].sort());
      await recover(harness);
      expect(requests(harness, target)).toHaveLength(1);
      expect(requests(harness, loser)).toHaveLength(0);
      expect(gate.snapshots.every((sample) => sample.running.length <= 2)).toBe(true);
      expect(requests(harness, otherChief.threadId)).toHaveLength(1);
      noRootResult(harness, data);
    } finally { otherRpc?.unregister(); rpc.unregister(); }
  });
}, 60_000);
