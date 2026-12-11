import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { agentTeamGraphDecisions, queuedTaskRuns } from "@bb/db";
import * as threadSend from "../../src/services/threads/thread-send.js";
import { agentTeamResultRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { regionFaultFixture, settleRegionStop, stopRegion } from "../helpers/agent-team-regions-faults.js";
import { cleanupConnectedFixture, deferred, noRootResult, recover, requests } from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

it("Stop before the cold admission commit wins over an eligible region stage", async () => {
  await withTestHarness(async (harness) => {
    const state = await regionFaultFixture(harness, "dormant");
    const { rpc, data, chief, gate } = state;
    const worker = state.decision("D");
    const barrier = gate.pauseNextRead();
    let pending: Promise<void> | undefined;
    try {
      await state.end(chief.threadId);
      pending = recover(harness);
      await barrier.entered;
      expect(requests(harness, worker.targetThreadId)).toHaveLength(0);
      await stopRegion(harness, data, chief.threadId);
      barrier.release();
      await pending;
      await settleRegionStop(harness, data, state.active);
      expect(requests(harness, worker.targetThreadId)).toHaveLength(0);
      expect(rpc.requests.filter(({ command }) => command.type === "thread.start" && command.threadId === worker.targetThreadId)).toEqual([]);
      noRootResult(harness, data);
    } finally { barrier.release(); await pending; rpc.unregister(); }
  });
}, 60_000);

it("Stop after a ready review request commit prevents its deferred native submit", async () => {
  await withTestHarness(async (harness) => {
    const state = await regionFaultFixture(harness, "worker");
    const { data, rpc, chief } = state;
    const entered = deferred(), released = deferred();
    const actual = threadSend.sendThreadMessage;
    let paused = false;
    const wrapper = vi.spyOn(threadSend, "sendThreadMessage").mockImplementation(async (deps, args) => {
      const result = await actual(deps, args);
      if (!paused && args.thread.id === chief.threadId) {
        paused = true; entered.release(); await released.promise;
      }
      return result;
    });
    let pending: Promise<void> | undefined;
    try {
      await state.end(state.decision("D").targetThreadId, "RAW_BEFORE_READY_STOP");
      pending = (async () => {
        await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
        await runQueuedMessageDispatch(harness.deps, { kind: "thread-ready", threadId: chief.threadId });
      })();
      await entered.promise;
      const request = requests(harness, chief.threadId).at(-1)!;
      const run = harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.requestId, request.requestId)).get()!;
      expect(run).toMatchObject({ state: "running", turnId: null, originalRequestId: request.requestId });
      expect(rpc.requests.filter(({ command }) => command.type === "turn.submit" && command.threadId === chief.threadId)).toEqual([]);
      await stopRegion(harness, data, chief.threadId);
      released.release();
      await pending;
      await settleRegionStop(harness, data, state.active);
      expect(rpc.requests.filter(({ command }) => command.type === "turn.submit" && command.threadId === chief.threadId)).toEqual([]);
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, chief.scopeId)).all()
        .filter((decision) => decision.capacityState === "held")).toEqual([]);
      noRootResult(harness, data);
    } finally { released.release(); await pending; wrapper.mockRestore(); rpc.unregister(); }
  });
}, 60_000);
