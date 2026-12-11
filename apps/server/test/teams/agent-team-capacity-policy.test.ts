import { z } from "zod";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { threadRunningResponseSchema } from "@bb/server-contract";
import { queuedMessageWaitingOnSchema } from "@bb/domain";
import { providerAccountBindings, environments, threads, threadTurnRequests, threadRunStates,
  getAgentTeamExecutionStop, getAgentTeamGraphScopeByRequest, agentTeamManagedInputs, queuedTaskRuns,
  threadRunDispatches, agentTeamGraphDecisions, agentTeamTaskExecutions, agentTeamTaskResults,
  getThread, queuedThreadMessages } from "@bb/db";
import { withThreadContextChangeGuard } from "../../src/services/threads/thread-session-guard.js";
import * as threadSendService from "../../src/services/threads/thread-send.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { bootstrapAgentTeamControllerGraphChatLaunch } from "../../src/services/teams/agent-team-graph-launch.js";
import { agentTeamGraphMaterializationRecoverySweep } from "../../src/services/teams/agent-team-graph-materialize.js";
import { agentTeamResultRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { agentTeamStopRecoverySweep } from "../../src/services/teams/agent-team-stop.js";
import { withTestHarness } from "../helpers/test-app.js";
import { activation, rawDOutput, fixture, rpcFor, installCapacity, begin, startSpecialist, admit,
  finish, tool, parsedDispatch, noRootResult, connectedToolResult, deferred, recover, until,
  untilTarget, targetAutomaticQueue, waitPluginPacing, holdThreadDrain, requests,
  assertExactAdmission, reportPage, cleanupConnectedFixture } from "../helpers/agent-team-fanout-connected.js";

afterEach(cleanupConnectedFixture);

describe("fanout connected production policy", () => {
  it.each([{ global: 1, host: 2 }, { global: 2, host: 1 }, { global: 2, host: 2 }])(
    "cold A/cold B honor global=$global host=$host independently from cap2", async ({ global, host }) => {
      await withTestHarness(async (harness) => {
        const state = await begin(harness, global, host, 2);
        const { data, rpc, gate, chief, members } = state;
        let releaseRace: (() => void) | undefined;
      try {
          const barrier = gate.pauseNextRead();
          releaseRace = barrier.release;
          await finish(harness, data, chief.threadId, "C-produce");
          const pending = recover(harness);
          await barrier.entered;
          expect(members.every((member) => requests(harness, member.targetThreadId).length === 0)).toBe(true);
          barrier.release();
          await pending;
          const expected = global === 2 && host === 2 ? 2 : 1;
          await until(harness, () => members.filter((member) => requests(harness, member.targetThreadId).length === 1).length === expected);
          const started = members.filter((member) => requests(harness, member.targetThreadId).length === 1);
          for (const [index, member] of started.entries()) {
            await admit(harness, data, rpc, member.targetThreadId, "member-" + index);
            assertExactAdmission(harness, member.id);
          }
          const running = threadRunningResponseSchema.parse(await (await harness.app.request("/api/v1/threads/running")).json());
          expect(running.map((row) => row.id).sort()).toEqual(started.map((row) => row.targetThreadId).sort());
          expect(rpc.requests.filter(({ command }) => command.type === "thread.start" && members.some((member) => member.targetThreadId === command.threadId))).toHaveLength(expected);
          if (expected === 1) {
            const first = started[0]!;
            const loser = members.find((member) => member.id !== first.id)!;
            await recover(harness);
            expect(gate.snapshots.some((sample) => sample.candidate === loser.targetThreadId && sample.running.includes(first.targetThreadId))).toBe(true);
            expect(requests(harness, loser.targetThreadId)).toHaveLength(0);
            await finish(harness, data, first.targetThreadId, "member-0", "A raw");
            await until(harness, () => requests(harness, loser.targetThreadId).length === 1 || requests(harness, chief.threadId).length === 3);
            if (requests(harness, loser.targetThreadId).length === 0) {
              await admit(harness, data, rpc, chief.threadId, "serialized-review-A");
              const page = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results",
                {}, "serialized-A-results", "serialized-review-A"), reportPage);
              const report = page.results[0];
              if (!report) throw new Error("Expected serial chief A report");
              connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", {
                resultId: report.id, verdict: "accepted", outcome: "success",
                evidence: { summary: "Checked actual A", references: ["member-0"] },
              }, "serialized-A-verify", "serialized-review-A"), z.object({ verdict: z.literal("accepted") }));
              await finish(harness, data, chief.threadId, "serialized-review-A");
            }
            await until(harness, () => requests(harness, loser.targetThreadId).length === 1);
            await admit(harness, data, rpc, loser.targetThreadId, "member-loser");
          } else {
            expect(started).toHaveLength(2);
            expect(started.every((member) => getThread(harness.db, member.targetThreadId)?.status === "active")).toBe(true);
            const contender = fixture(harness, 2, data);
            const third = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, {
              launchId: contender.launchId!, compilerVersion: "controller-fanout-v1",
            });
            await untilTarget(harness, third.threadId, () => gate.snapshots.some((sample) => sample.candidate === third.threadId &&
              started.every((member) => sample.running.includes(member.targetThreadId))));
            expect(requests(harness, third.threadId)).toHaveLength(0);
            expect(gate.snapshots.some((sample) => sample.candidate === third.threadId &&
              started.every((member) => sample.running.includes(member.targetThreadId)))).toBe(true);
          }
          noRootResult(harness, data);
        } finally { releaseRace?.(); rpc.unregister(); }
      });
    },
  );

  it("managed_results returns full canonical spec and owned prefix, rejects sibling cursor", async () => {
    await withTestHarness(async (harness) => {
      const { data, rpc, chief, members, raw } = await begin(harness, 2, 2, 2);
      try {
        await finish(harness, data, chief.threadId, "C-produce");
        await until(harness, () => members.every((member) => requests(harness, member.targetThreadId).length === 1));
        for (const [index, member] of members.entries()) await admit(harness, data, rpc, member.targetThreadId, "source-" + index);
        const a = members[0]!, b = members[1]!;
        const page = connectedToolResult(await tool(harness, data, a.targetThreadId, "managed_results",
          { limit: 10 }, "A-owned-prefix", "source-0"), reportPage);
        expect(page.stageSourceContext?.canonicalSpecification.prompt).toBe(activation);
        expect(page.stageSourceContext?.ancestry.map((entry) => entry.resultId)).toEqual([raw.id]);
        expect(page.results.find((result) => result.id === raw.id)?.output).toBe(rawDOutput);
        await finish(harness, data, b.targetThreadId, "source-1", "PRIVATE-B-RAW");
        await recover(harness);
        const bResult = harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.taskId, b.targetTaskId)).get();
        if (!bResult) throw new Error("Expected real B raw result");
        const forbidden = await tool(harness, data, a.targetThreadId, "managed_results",
          { afterResultId: bResult.id }, "A-denied-sibling", "source-0");
        expect(forbidden.success).toBe(false);
        const again = connectedToolResult(await tool(harness, data, a.targetThreadId, "managed_results",
          { limit: 10 }, "A-still-owned", "source-0"), reportPage);
        expect(again.results.some((result) => result.id === bResult.id)).toBe(false);
      } finally { rpc.unregister(); }
    });
  });
});

it.each([{ global: 2, host: 2 }])(
  "cap1 keeps stages serial while ready C/cold B obey global=$global host=$host", async ({ global, host }) => {
    await withTestHarness(async (harness) => {
      const { data, rpc, gate, chief, members } = await begin(harness, global, host, 1);
      let releaseRace: (() => void) | undefined;
      try {
        await finish(harness, data, chief.threadId, "C-produce");
        await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
        const a = members.find((member) => requests(harness, member.targetThreadId).length === 1)!;
        const b = members.find((member) => member.id !== a.id)!;
        await admit(harness, data, rpc, a.targetThreadId, "cap1-A");
        expect(requests(harness, b.targetThreadId)).toHaveLength(0);
        const barrier = gate.pauseNextRead();
        releaseRace = barrier.release;
        await finish(harness, data, a.targetThreadId, "cap1-A", "Actual A raw");
        const competing = recover(harness);
        await barrier.entered;
        barrier.release();
        await competing;
        await until(harness, () => requests(harness, b.targetThreadId).length === 1 && requests(harness, chief.threadId).length === 3);
        await admit(harness, data, rpc, b.targetThreadId, "cap1-B");
        await admit(harness, data, rpc, chief.threadId, "cap1-C-A");
        assertExactAdmission(harness, b.id);
        const running = threadRunningResponseSchema.parse(await (await harness.app.request("/api/v1/threads/running")).json());
        expect(running.map((row) => row.id).sort()).toEqual([b.targetThreadId, chief.threadId].sort());
        expect(getThread(harness.db, a.targetThreadId)?.status).toBe("idle");
        const chiefScope = getAgentTeamGraphScopeByRequest(harness.db, {
          requestId: data.accepted.request.id, requestGeneration: data.accepted.request.generation,
        });
        expect(chiefScope?.controlThreadId).toBe(chief.threadId);
        const reviewPage = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results",
          {}, "cap1-C-A-results", "cap1-C-A"), reportPage);
        const aReport = reviewPage.results[0];
        if (!aReport) throw new Error("Expected A report in original chief");
        connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", {
          resultId: aReport.id, verdict: "accepted", outcome: "success",
          evidence: { summary: "Chief checked A business facts", references: ["cap1-A"] },
        }, "cap1-C-A-verify", "cap1-C-A"), z.object({ verdict: z.literal("accepted"), businessOutcome: z.literal("success") }));
        await finish(harness, data, chief.threadId, "cap1-C-A");
        expect(getThread(harness.db, b.targetThreadId)?.status).toBe("active");
        assertExactAdmission(harness, b.id);
        const bPage = connectedToolResult(await tool(harness, data, b.targetThreadId, "managed_results",
          { limit: 10 }, "B-after-chief-review-A", "cap1-B"), reportPage);
        expect(bPage.stageSourceContext?.canonicalSpecification.prompt).toBe(activation);
        expect(gate.snapshots.some((sample) => sample.candidate === chief.threadId && sample.running.includes(b.targetThreadId)) ||
          gate.snapshots.some((sample) => sample.candidate === b.targetThreadId && sample.running.includes(chief.threadId))).toBe(true);
        noRootResult(harness, data);
      } finally { releaseRace?.(); rpc.unregister(); }
    });
  },
);

it.each([{ global: 1, host: 2 }, { global: 2, host: 1 }])(
  "cross-scope same-D after S versus cold stage shares global=$global host=$host", async ({ global, host }) => {
    await withTestHarness(async (harness) => {
      const { data, rpc, gate, d, child } = await startSpecialist(harness, 2, 2, 2);
      let releaseRace: (() => void) | undefined;
      let chiefDrain: Awaited<ReturnType<typeof holdThreadDrain>> | undefined;
      const memberDrains: Array<{
        threadId: string;
        release: () => void;
        settled: Promise<void>;
      }> = [];
      const memberThreadIds: string[] = [];
      try {
        const contender = fixture(harness, 2, data);
        const secondChief = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, {
          launchId: contender.launchId!, compilerVersion: "controller-fanout-v1",
        });
        expect(contender.thread.id).not.toBe(data.thread.id);
        expect(contender.environment.id).toBe(data.environment.id);
        expect(contender.host.id).toBe(data.host.id);
        await untilTarget(harness, secondChief.threadId, () => requests(harness, secondChief.threadId).length === 1);
        await admit(harness, contender, rpc, secondChief.threadId, "cross-C-plan");
        const dispatched = parsedDispatch(await tool(harness, contender, secondChief.threadId,
          "graph_dispatch", { edgeId: "dispatch-D", prompt: "Independent graph cold contender" },
          "cross-C-dispatch", "cross-C-plan"));
        const cold = harness.db.select().from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, dispatched.decisionId)).get();
        if (!cold) throw new Error("Expected separate scope cold decision");
        expect(cold.scopeId).not.toBe(d.scopeId);
        await gate.configure(global, host);
        const barrier = gate.pauseNextRead();
        releaseRace = barrier.release;
        await Promise.all([
          finish(harness, data, child.threadId, "S-work", "Actual S raw"),
          finish(harness, contender, secondChief.threadId, "cross-C-plan"),
        ]);
        const advancing = recover(harness);
        await barrier.entered;
        barrier.release();
        await advancing;
        await untilTarget(harness, d.targetThreadId, () => requests(harness, d.targetThreadId).length === 2 || requests(harness, cold.targetThreadId).length === 1);
        await recover(harness);
        const readyFirst = requests(harness, d.targetThreadId).length === 2;
        const firstId = readyFirst ? d.targetThreadId : cold.targetThreadId;
        const waitingId = readyFirst ? cold.targetThreadId : d.targetThreadId;
        expect(requests(harness, waitingId)).toHaveLength(readyFirst ? 0 : 1);
        expect(gate.snapshots.some((sample) => sample.candidate === waitingId && sample.running.includes(firstId))).toBe(true);
        if (!readyFirst) {
          await targetAutomaticQueue(harness, d.targetThreadId);
          expect(requests(harness, d.targetThreadId)).toHaveLength(1);
          await admit(harness, contender, rpc, cold.targetThreadId, "cross-cold");
          chiefDrain = await holdThreadDrain(harness, secondChief.threadId);
          await finish(harness, contender, cold.targetThreadId, "cross-cold", "Independent scope raw");
          chiefDrain.release();
          await chiefDrain.settled;
          chiefDrain = undefined;
          await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await targetAutomaticQueue(harness, secondChief.threadId);
          await untilTarget(harness, secondChief.threadId, () => requests(harness, secondChief.threadId).length === 2);
          await admit(harness, contender, rpc, secondChief.threadId, "cross-review-cold");
          const coldPage = connectedToolResult(await tool(harness, contender, secondChief.threadId,
            "managed_results", {}, "cross-cold-results", "cross-review-cold"), reportPage);
          const coldReport = coldPage.results.find((item) => item.output === "Independent scope raw");
          if (!coldReport) throw new Error("Expected actual cold scope report for review");
          const verifiedCold = connectedToolResult(await tool(harness, contender, secondChief.threadId, "managed_verify", {
            resultId: coldReport.id, verdict: "accepted", outcome: "success",
            evidence: { summary: "Checked actual independent cold output", references: ["cross-cold"] },
          }, "cross-cold-verify", "cross-review-cold"), z.object({
            verdict: z.literal("accepted"),
            fanoutDisposition: z.object({
              kind: z.literal("fork-reserved"),
              members: z.array(z.object({ targetDecisionId: z.string() })),
            }),
          }));
          for (const { targetDecisionId } of verifiedCold.fanoutDisposition.members) {
            const member = harness.db.select().from(agentTeamGraphDecisions)
              .where(eq(agentTeamGraphDecisions.id, targetDecisionId)).get();
            if (member?.targetThreadId === undefined || member.targetThreadId === null)
              throw new Error("Expected persisted cold fanout member thread");
            memberThreadIds.push(member.targetThreadId);
            const drain = await holdThreadDrain(harness, member.targetThreadId);
            memberDrains.push({ threadId: member.targetThreadId, ...drain });
          }
          chiefDrain = await holdThreadDrain(harness, secondChief.threadId);
          await finish(harness, contender, secondChief.threadId, "cross-review-cold");
          await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await runQueuedMessageDispatch(harness.deps, { kind: "thread-ready", threadId: d.targetThreadId });
          await untilTarget(harness, d.targetThreadId, () => requests(harness, d.targetThreadId).length === 2);
          await admit(harness, data, rpc, d.targetThreadId, "cross-D-resume");
          for (const drain of memberDrains) drain.release();
          await Promise.allSettled(memberDrains.map((drain) => drain.settled));
          for (const threadId of memberThreadIds) {
            await targetAutomaticQueue(harness, threadId);
            expect(requests(harness, threadId)).toHaveLength(0);
          }
        }
        expect(rpc.requests.filter(({ command }) => command.type === "thread.start" && command.threadId === d.targetThreadId)).toHaveLength(1);
      } finally {
        releaseRace?.();
        chiefDrain?.release();
        for (const drain of memberDrains) drain.release();
        await Promise.allSettled([
          ...(chiefDrain === undefined ? [] : [chiefDrain.settled]),
          ...memberDrains.map((drain) => drain.settled),
        ]);
        rpc.unregister();
      }
    });
  },
);

it.each([{ global: 1, host: 2 }, { global: 2, host: 1 }, { global: 1, host: 1 }])(
  "actual B native first holds original C review: global=$global host=$host stagecap1", async ({ global, host }) => {
    await withTestHarness(async (harness) => {
      const { data, rpc, gate, chief, members } = await begin(harness, global, host, 1);
      let chiefDrain: Awaited<ReturnType<typeof holdThreadDrain>> | undefined;
      try {
        await finish(harness, data, chief.threadId, "C-produce");
        await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
        const a = members.find((member) => requests(harness, member.targetThreadId).length === 1)!;
        const b = members.find((member) => member.id !== a.id)!;
        await admit(harness, data, rpc, a.targetThreadId, "directed-A");
        assertExactAdmission(harness, a.id);
        expect(requests(harness, b.targetThreadId)).toHaveLength(0);
        chiefDrain = await holdThreadDrain(harness, chief.threadId);
        const chiefChecks = gate.snapshots.filter((sample) => sample.candidate === chief.threadId).length;
        await finish(harness, data, a.targetThreadId, "directed-A", "Actual directed A report");
        await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
        await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
        await untilTarget(harness, b.targetThreadId, () => requests(harness, b.targetThreadId).length === 1);
        await admit(harness, data, rpc, b.targetThreadId, "directed-B");
        assertExactAdmission(harness, b.id);
        expect(getThread(harness.db, a.targetThreadId)?.status).toBe("idle");
        expect(getThread(harness.db, b.targetThreadId)?.status).toBe("active");
        expect(requests(harness, chief.threadId)).toHaveLength(2);
        expect(gate.snapshots.filter((sample) => sample.candidate === chief.threadId)).toHaveLength(chiefChecks);
        const runningBeforeC = threadRunningResponseSchema.parse(await (await harness.app.request("/api/v1/threads/running")).json());
        expect(runningBeforeC.map((row) => row.id)).toEqual([b.targetThreadId]);
        chiefDrain.release();
        await chiefDrain.settled;
        await targetAutomaticQueue(harness, chief.threadId);
        const chiefWaits = gate.snapshots.filter((sample) => sample.candidate === chief.threadId).slice(chiefChecks);
        expect(chiefWaits.length).toBeGreaterThan(0);
        expect(chiefWaits.every((sample) => sample.running.includes(b.targetThreadId))).toBe(true);
        expect(requests(harness, chief.threadId)).toHaveLength(2);
        expect(rpc.requests.filter(({ command }) => command.type === "turn.submit" && command.threadId === chief.threadId)).toHaveLength(1);
        const heldChiefQueue = harness.db.select().from(queuedThreadMessages).where(eq(queuedThreadMessages.threadId, chief.threadId)).get();
        if (!heldChiefQueue?.waitingOn) throw new Error("Expected chief queue plugin wait");
        expect(queuedMessageWaitingOnSchema.parse(JSON.parse(heldChiefQueue.waitingOn)))
          .toMatchObject({ kind: "plugin", pluginId: "concurrency-limit" });
        assertExactAdmission(harness, b.id);
        await finish(harness, data, b.targetThreadId, "directed-B", "Actual directed B terminal");
        await until(harness, () => requests(harness, chief.threadId).length === 3);
        await admit(harness, data, rpc, chief.threadId, "directed-C-after-B");
        expect(rpc.requests.filter(({ command }) => command.type === "thread.start" && command.threadId === chief.threadId)).toHaveLength(1);
        expect(rpc.requests.filter(({ command }) => command.type === "turn.submit" && command.threadId === chief.threadId)).toHaveLength(2);
        const runningAfterB = threadRunningResponseSchema.parse(await (await harness.app.request("/api/v1/threads/running")).json());
        expect(runningAfterB.map((row) => row.id)).toEqual([chief.threadId]);
        noRootResult(harness, data);
      } finally {
        chiefDrain?.release();
        if (chiefDrain !== undefined) await chiefDrain.settled;
        rpc.unregister();
      }
    });
  },
);

it("always global1/host1: dormant cross-scope cold stage competes with exact same-D continuation after S", async () => {
  await withTestHarness(async (harness) => {
    const contender = fixture(harness, 2);
    const rpc = rpcFor(harness, contender);
    const gate = await installCapacity(harness, contender, 1, 1);
    let coldDrain: Awaited<ReturnType<typeof holdThreadDrain>> | undefined;
    let chiefDrain: Awaited<ReturnType<typeof holdThreadDrain>> | undefined;
    let raceBarrier: ReturnType<typeof gate.pauseNextRead> | undefined;
    try {
      const secondChief = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, {
        launchId: contender.launchId!, compilerVersion: "controller-fanout-v1",
      });
      await until(harness, () => requests(harness, secondChief.threadId).length === 1);
      await admit(harness, contender, rpc, secondChief.threadId, "initial-one-C2");
      const dispatched = parsedDispatch(await tool(harness, contender, secondChief.threadId, "graph_dispatch",
        { edgeId: "dispatch-D", prompt: "Real independent cold stage on initial capacity one" },
        "initial-one-dispatch", "initial-one-C2"));
      const cold = harness.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, dispatched.decisionId)).get();
      if (!cold) throw new Error("Expected separate scope cold decision");
      coldDrain = await holdThreadDrain(harness, cold.targetThreadId);
      await finish(harness, contender, secondChief.threadId, "initial-one-C2");
      await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await runQueuedMessageDispatch(harness.deps, { kind: "thread-ready", threadId: secondChief.threadId });
      await until(harness, () => harness.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, cold.id)).get()?.state === "bound");
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, cold.id)).get())
        .toMatchObject({ state: "bound", capacityState: "dormant", admissionLease: { admission: null } });
      expect(requests(harness, cold.targetThreadId)).toHaveLength(0);
      expect(threadRunningResponseSchema.parse(await (await harness.app.request("/api/v1/threads/running")).json())).toEqual([]);
      const primary = fixture(harness, 2, contender);
      const { data, chief, d, child } = await startSpecialist(harness, 1, 1, 2, { data: primary, rpc, gate });
      expect(primary.host.id).toBe(contender.host.id);
      expect(primary.environment.id).toBe(contender.environment.id);
      expect(primary.thread.id).not.toBe(contender.thread.id);
      expect(d.scopeId).not.toBe(cold.scopeId);
      const dExecution = harness.db.select().from(agentTeamTaskExecutions)
        .where(eq(agentTeamTaskExecutions.threadId, d.targetThreadId)).get();
      if (!dExecution) throw new Error("Expected exact original D execution");
      expect(requests(harness, d.targetThreadId)).toHaveLength(1);
      expect(threadRunningResponseSchema.parse(await (await harness.app.request("/api/v1/threads/running")).json())
        .map((row) => row.id)).toEqual([child.threadId]);
      coldDrain.release();
      await coldDrain.settled;
      await targetAutomaticQueue(harness, cold.targetThreadId);
      expect(requests(harness, cold.targetThreadId)).toHaveLength(0);
      expect(gate.snapshots.some((sample) => sample.candidate === cold.targetThreadId && sample.running.includes(child.threadId))).toBe(true);
      const beforeRace = gate.snapshots.length;
      raceBarrier = gate.pauseNextRead();
      await finish(harness, data, child.threadId, "S-work", "Actual initial-one S raw");
      await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
      const readyAttempt = targetAutomaticQueue(harness, d.targetThreadId);
      await raceBarrier.entered;
      expect(gate.snapshots.at(-1)?.candidate).toBe(d.targetThreadId);
      const coldAttempt = runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
      raceBarrier.release();
      await Promise.all([readyAttempt, coldAttempt]);
      await untilTarget(harness, d.targetThreadId, () => requests(harness, d.targetThreadId).length === 2);
      await targetAutomaticQueue(harness, cold.targetThreadId);
      expect(requests(harness, cold.targetThreadId)).toHaveLength(0);
      expect(gate.snapshots.slice(beforeRace).some((sample) => sample.candidate === cold.targetThreadId && sample.running.includes(d.targetThreadId))).toBe(true);
      await admit(harness, data, rpc, d.targetThreadId, "initial-one-D-resume");
      expect(harness.db.select().from(agentTeamTaskExecutions)
        .where(eq(agentTeamTaskExecutions.threadId, d.targetThreadId)).get()?.id).toBe(dExecution.id);
      const resumedRequest = requests(harness, d.targetThreadId).at(-1);
      if (!resumedRequest) throw new Error("Expected same-D second request");
      const resumedRun = harness.db.select().from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.requestId, resumedRequest.requestId)).get();
      if (!resumedRun) throw new Error("Expected exact same-D continuation run");
      const resumedInput = harness.db.select().from(agentTeamManagedInputs)
        .where(eq(agentTeamManagedInputs.queuedMessageId, resumedRun.queuedMessageId)).get();
      expect(resumedRun).toMatchObject({ state: "running", turnId: "initial-one-D-resume", threadId: d.targetThreadId });
      expect(resumedInput).toMatchObject({ executionId: dExecution.id, kind: "child-results" });
      expect(resumedInput?.id).not.toBe(d.targetInputId);
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, d.id)).get()?.admissionLease?.admission)
        .toMatchObject({ inputId: resumedInput?.id, queuedMessageId: resumedRun.queuedMessageId,
          requestId: resumedRequest.requestId, executionId: dExecution.id });
      const sPage = connectedToolResult(await tool(harness, data, d.targetThreadId, "managed_results",
        {}, "initial-one-S-results", "initial-one-D-resume"), reportPage);
      const sResult = sPage.results[0];
      if (!sResult) throw new Error("Expected actual S source in same-D continuation");
      expect(sResult.output).toBe("Actual initial-one S raw");
      connectedToolResult(await tool(harness, data, d.targetThreadId, "managed_verify", {
        resultId: sResult.id, verdict: "accepted", evidence: { summary: "D reviewed actual S source", references: ["S-work"] },
      }, "initial-one-S-verify", "initial-one-D-resume"), z.object({ verdict: z.literal("accepted") }));
      chiefDrain = await holdThreadDrain(harness, chief.threadId);
      await finish(harness, data, d.targetThreadId, "initial-one-D-resume", "Actual same-D after accepted S");
      await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await untilTarget(harness, cold.targetThreadId, () => requests(harness, cold.targetThreadId).length === 1);
      await admit(harness, contender, rpc, cold.targetThreadId, "initial-one-cold-after-D");
      assertExactAdmission(harness, cold.id);
      expect(rpc.requests.filter(({ command }) => command.type === "thread.start" && command.threadId === d.targetThreadId)).toHaveLength(1);
      expect(rpc.requests.filter(({ command }) => command.type === "turn.submit" && command.threadId === d.targetThreadId)).toHaveLength(1);
      expect(requests(harness, cold.targetThreadId)).toHaveLength(1);
      noRootResult(harness, data);
      noRootResult(harness, contender);
    } finally {
      raceBarrier?.release();
      coldDrain?.release();
      chiefDrain?.release();
      await Promise.allSettled([coldDrain?.settled, chiefDrain?.settled]);
      rpc.unregister();
    }
  });
});

it("ready original C commits under policy lock before same-fork cold B reads capacity", async () => {
  await withTestHarness(async (harness) => {
    const { data, rpc, gate, chief, members } = await begin(harness, 1, 2, 1);
    let releaseRace: (() => void) | undefined;
    try {
      await finish(harness, data, chief.threadId, "C-produce");
      await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
      const a = members.find((member) => requests(harness, member.targetThreadId).length === 1)!;
      const b = members.find((member) => member.id !== a.id)!;
      await admit(harness, data, rpc, a.targetThreadId, "ready-race-A");
      await targetAutomaticQueue(harness, b.targetThreadId);
      await waitPluginPacing(b.targetThreadId, "concurrency-limit");
      expect(requests(harness, b.targetThreadId)).toHaveLength(0);
      const samplesBefore = gate.snapshots.length;
      const barrier = gate.pauseNextRead();
      releaseRace = barrier.release;
      await finish(harness, data, a.targetThreadId, "ready-race-A", "Actual A raw for ready-first race");
      const ready = (async () => {
        await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
        await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
        await runQueuedMessageDispatch(harness.deps, { kind: "thread-ready", threadId: chief.threadId });
      })();
      await barrier.entered;
      expect(gate.snapshots.at(-1)?.candidate).toBe(chief.threadId);
      const cold = runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });
      barrier.release();
      await Promise.all([ready, cold]);
      await untilTarget(harness, chief.threadId, () => requests(harness, chief.threadId).length === 3);
      await targetAutomaticQueue(harness, b.targetThreadId);
      expect(requests(harness, b.targetThreadId)).toHaveLength(0);
      expect(gate.snapshots.slice(samplesBefore).some((sample) => sample.candidate === b.targetThreadId && sample.running.includes(chief.threadId))).toBe(true);
      await admit(harness, data, rpc, chief.threadId, "ready-race-C-A");
      const page = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results",
        {}, "ready-race-A-results", "ready-race-C-A"), reportPage);
      const report = page.results[0];
      if (!report) throw new Error("Expected actual A report in original chief");
      connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", {
        resultId: report.id, verdict: "accepted", outcome: "success",
        evidence: { summary: "Checked actual A result", references: ["ready-race-A"] },
      }, "ready-race-A-verify", "ready-race-C-A"), z.object({ verdict: z.literal("accepted") }));
      await finish(harness, data, chief.threadId, "ready-race-C-A");
      await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await untilTarget(harness, b.targetThreadId, () => requests(harness, b.targetThreadId).length === 1);
      await admit(harness, data, rpc, b.targetThreadId, "ready-race-B-after-C");
      assertExactAdmission(harness, b.id);
      noRootResult(harness, data);
    } finally { releaseRace?.(); rpc.unregister(); }
  });
});

it.each(["stop", "account", "environment", "source", "context-change"] as const)(
  "fences committed same-D request before deferred launch after %s changes", async (change) => {
    await withTestHarness(async (harness) => {
      const { data, rpc, d, child } = await startSpecialist(harness, 1, 1, 2);
      const entered = deferred(), released = deferred();
      const actualSend = threadSendService.sendThreadMessage;
      let paused = false;
      const wrapper = vi.spyOn(threadSendService, "sendThreadMessage").mockImplementation(async (deps, args) => {
        const result = await actualSend(deps, args);
        if (!paused && args.thread.id === d.targetThreadId) {
          paused = true;
          entered.release();
          await released.promise;
        }
        return result;
      });
      let recovery: Promise<void> | undefined;
      let contextChange: Promise<void> | undefined;
      let releaseContext: (() => void) | undefined;
      let stopCommandsAfterAck = 0;
      try {
        await finish(harness, data, child.threadId, "S-work", "Actual S before deferred launch fence");
        recovery = (async () => {
          await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await runQueuedMessageDispatch(harness.deps, { kind: "thread-ready", threadId: d.targetThreadId });
        })();
        await entered.promise;
        const currentRequest = requests(harness, d.targetThreadId).at(-1);
        if (!currentRequest) throw new Error("Expected committed same-D request");
        const runBefore = harness.db.select().from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.requestId, currentRequest.requestId)).get();
        if (!runBefore) throw new Error("Expected canonical committed queue run");
        const inputBefore = harness.db.select().from(agentTeamManagedInputs)
          .where(eq(agentTeamManagedInputs.queuedMessageId, runBefore.queuedMessageId)).get();
        const decisionBefore = harness.db.select().from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, d.id)).get();
        if (!inputBefore || !decisionBefore?.admissionLease?.admission)
          throw new Error("Expected exact committed managed input and admission receipt");
        expect(runBefore).toMatchObject({ state: "running", turnId: null, originalRequestId: currentRequest.requestId });
        expect(inputBefore?.executionId).toBe(decisionBefore?.admissionLease?.binding.executionId);
        expect(decisionBefore?.admissionLease?.admission).toMatchObject({ requestId: currentRequest.requestId, inputId: inputBefore?.id });
        expect(rpc.requests.filter(({ command }) => command.type === "turn.submit" && command.threadId === d.targetThreadId)).toHaveLength(0);
        if (change === "stop") {
          const response = await harness.app.request(`/api/v1/threads/${d.targetThreadId}/stop`, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
          });
          expect(response.status, await response.clone().text()).toBe(200);
          stopCommandsAfterAck = rpc.requests.filter(({ command }) => command.type === "thread.stop" && command.threadId === d.targetThreadId).length;
          expect(stopCommandsAfterAck).toBeGreaterThan(0);
          expect(harness.db.select().from(threadTurnRequests).where(eq(threadTurnRequests.requestId, currentRequest.requestId)).get()).toMatchObject({
            threadId: d.targetThreadId, phase: "sent",
          });
          expect(getAgentTeamExecutionStop(harness.db, inputBefore.executionId)).toMatchObject({
            stopRequestedAt: expect.any(Number), stopSettledAt: expect.any(Number), stopOutcome: "runtime-ack",
          });
          expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, d.id)).get()).toMatchObject({
            state: "bound", capacityState: "held",
          });
          await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          expect(harness.db.select().from(threadTurnRequests).where(eq(threadTurnRequests.requestId, currentRequest.requestId)).get()).toMatchObject({ phase: "sent" });
          expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, d.id)).get()?.capacityState).toBe("held");
          expect(rpc.requests.filter(({ command }) => command.type === "thread.stop" && command.threadId === d.targetThreadId)).toHaveLength(stopCommandsAfterAck);
        } else if (change === "context-change") {
          const contextEntered = deferred(), contextReleased = deferred();
          releaseContext = contextReleased.release;
          contextChange = withThreadContextChangeGuard(d.targetThreadId, async () => {
            contextEntered.release();
            await contextReleased.promise;
          });
          await contextEntered.promise;
        } else if (change === "account") {
          harness.db.update(providerAccountBindings).set({ revokedAt: Date.now() }).where(eq(providerAccountBindings.id, data.binding.id)).run();
        } else if (change === "environment") {
          harness.db.update(environments).set({ status: "destroyed" }).where(eq(environments.id, data.environment.id)).run();
        } else {
          harness.db.update(threads).set({ providerSessionId: "new-current-session" }).where(eq(threads.id, d.targetThreadId)).run();
        }
        const sourceChangedState = change !== "source" ? null : {
          pending: harness.db.select().from(threadTurnRequests).where(eq(threadTurnRequests.threadId, d.targetThreadId)).all(),
          native: harness.db.select().from(threadRunStates).where(eq(threadRunStates.threadId, d.targetThreadId)).all(),
        };
        released.release();
        await recovery;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(rpc.requests.filter(({ command }) => command.type === "turn.submit" && command.threadId === d.targetThreadId)).toHaveLength(0);
        expect(requests(harness, d.targetThreadId)).toHaveLength(2);
        expect(harness.db.select().from(queuedThreadMessages).where(eq(queuedThreadMessages.threadId, d.targetThreadId)).all()).toEqual([]);
        const runAfter = harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, runBefore.queuedMessageId)).get();
        expect(runAfter?.originalRequestId).toBe(currentRequest.requestId);
        expect(harness.db.select().from(agentTeamManagedInputs).where(eq(agentTeamManagedInputs.id, inputBefore.id)).get()?.queuedMessageId).toBe(runBefore.queuedMessageId);
        expect(harness.db.select().from(threadRunDispatches).where(eq(threadRunDispatches.requestId, currentRequest.requestId)).all()).toEqual([]);
        if (change === "stop") {
          expect(runAfter?.state).toBe("cancelled");
          expect(harness.db.select().from(threadTurnRequests).where(eq(threadTurnRequests.threadId, d.targetThreadId)).all()).toEqual([]);
          const stopReceiptBeforeRecovery = getAgentTeamExecutionStop(harness.db, inputBefore.executionId);
          expect(stopReceiptBeforeRecovery).toMatchObject({ stopSettledAt: expect.any(Number), stopOutcome: "runtime-ack" });
          expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, d.id)).get()).toMatchObject({
            state: "bound", capacityState: "held",
          });
          await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          const decisionAfter = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, d.id)).get();
          expect(decisionAfter?.capacityState).toBe("released");
          expect(getAgentTeamExecutionStop(harness.db, inputBefore.executionId)).toEqual(stopReceiptBeforeRecovery);
          expect(rpc.requests.filter(({ command }) => command.type === "thread.stop" && command.threadId === d.targetThreadId)).toHaveLength(stopCommandsAfterAck);
          await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, d.id)).get()).toEqual(decisionAfter);
          expect(getAgentTeamExecutionStop(harness.db, inputBefore.executionId)).toEqual(stopReceiptBeforeRecovery);
          expect(rpc.requests.filter(({ command }) => command.type === "thread.stop" && command.threadId === d.targetThreadId)).toHaveLength(stopCommandsAfterAck);
          expect(decisionAfter?.admissionLease?.admission).toEqual(decisionBefore?.admissionLease?.admission);
          expect(harness.db.select().from(threadTurnRequests).where(eq(threadTurnRequests.threadId, d.targetThreadId)).all()).toEqual([]);
          const native = harness.db.select().from(threadRunStates).where(eq(threadRunStates.threadId, d.targetThreadId)).get();
          expect(native?.heldTurnId ?? null).toBeNull();
          expect(native?.stopRequestedAt == null || native.stopAckedAt !== null).toBe(true);
          const execution = harness.db.select().from(agentTeamTaskExecutions).where(eq(agentTeamTaskExecutions.threadId, d.targetThreadId)).get();
          if (!execution) throw new Error("Expected stopped managed execution");
          expect(getAgentTeamExecutionStop(harness.db, execution.id)).toMatchObject({
            stopSettledAt: expect.any(Number), stopOutcome: expect.any(String),
          });
        } else if (change === "source") {
          expect(harness.db.select().from(threadTurnRequests).where(eq(threadTurnRequests.threadId, d.targetThreadId)).all()).toEqual(sourceChangedState?.pending);
          expect(harness.db.select().from(threadRunStates).where(eq(threadRunStates.threadId, d.targetThreadId)).all()).toEqual(sourceChangedState?.native);
          expect(getThread(harness.db, d.targetThreadId)?.providerSessionId).toBe("new-current-session");
        } else {
          expect(runAfter?.state).toBe("failed");
          expect(harness.db.select().from(threadTurnRequests).where(eq(threadTurnRequests.threadId, d.targetThreadId)).all()).toEqual([]);
        }
      } finally {
        released.release();
        releaseContext?.();
        await Promise.allSettled([recovery, contextChange]);
        wrapper.mockRestore();
        rpc.unregister();
      }
    });
  },
);
