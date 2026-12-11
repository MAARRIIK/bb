import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { createConnection, agentTeamChatLaunches, agentTeamGraphDecisions, agentTeamGraphScopes, agentTeamTaskResults,
  readThreadRunState, getThread } from "@bb/db";
import { agentTeamStopRecoverySweep } from "../../src/services/teams/agent-team-stop.js";
import { cleanupConnectedFixture, finish, installCapacity, noRootResult, recover, requests, rpcFor } from "../helpers/agent-team-fanout-connected.js";
import { regionFaultFixture, settleRegionStop, stopRegion, type RegionFaultPhase } from "../helpers/agent-team-regions-faults.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

it.each<{ phase: RegionFaultPhase; ack: boolean; terminalBeforeAck?: boolean }>([
  { phase: "worker", ack: false }, { phase: "worker", ack: true },
  { phase: "managed", ack: false }, { phase: "managed", ack: true },
  { phase: "review", ack: false }, { phase: "review", ack: true },
  { phase: "verified", ack: true }, { phase: "join-wait", ack: true },
  { phase: "final", ack: false }, { phase: "final", ack: true },
  { phase: "worker", ack: false, terminalBeforeAck: true },
  { phase: "final", ack: false, terminalBeforeAck: true },
])("restarts $phase with ACK=$ack terminalBeforeAck=$terminalBeforeAck and never replays cancelled work", async ({ phase, ack, terminalBeforeAck }) => {
  const directory = mkdtempSync(join(tmpdir(), "bb-region-stop-restart-"));
  const path = join(directory, "state.sqlite");
  let saved: Awaited<ReturnType<typeof regionFaultFixture>> | undefined;
  let ledger: typeof agentTeamGraphDecisions.$inferSelect[] = [];
  let region: typeof agentTeamGraphScopes.$inferSelect | undefined;
  let results: typeof agentTeamTaskResults.$inferSelect[] = [];
  const markers = new Map<string, ReturnType<typeof readThreadRunState>>();
  const counts = new Map<string, number>();
  try {
    await withTestHarness(async (harness) => {
      const state = await regionFaultFixture(harness, phase);
      saved = state;
      state.rpc.unregister();
      const stopRpc = rpcFor(harness, state.data, undefined, false, ack ? false : "rpc-error");
      try {
        await stopRegion(harness, state.data, state.chief.threadId);
        for (const [threadId] of state.active) {
          expect(getThread(harness.db, threadId)?.status).toBe("stopping");
          const marker = readThreadRunState(harness.db, threadId);
          if (ack) expect(marker.stop?.ackedAt).toEqual(expect.any(Number));
          else expect(marker.stop?.ackedAt).toBeNull();
        }
        if (terminalBeforeAck) {
          for (const [threadId, turn] of state.active) await finish(harness, state.data, threadId, turn, "RACED_BEFORE_ACK");
          expect(harness.db.select().from(agentTeamChatLaunches).where(eq(agentTeamChatLaunches.id, state.data.launchId!)).get()?.phase).not.toBe("settled");
          noRootResult(harness, state.data);
        }
        for (const [threadId] of state.active) markers.set(threadId, readThreadRunState(harness.db, threadId));
        ledger = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, state.chief.scopeId)).all();
        region = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, state.chief.scopeId)).get()!;
        results = harness.db.select().from(agentTeamTaskResults).all();
        for (const row of ledger) counts.set(row.targetThreadId, requests(harness, row.targetThreadId).length);
        await harness.db.$client.backup(path);
      } finally { stopRpc.unregister(); }
    });
    if (!saved || !region) throw new Error("Missing durable restart fixture");
    const state = saved;
    const db = createConnection(path);
    try {
      await withTestHarness({ database: db }, async (harness) => {
        await installCapacity(harness, state.data, 2, 2);
        const rpc = rpcFor(harness, state.data);
        try {
          for (const [threadId, marker] of markers) expect(readThreadRunState(harness.db, threadId)).toEqual(marker);
          await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await recover(harness);
          for (const [threadId] of terminalBeforeAck ? [] : state.active) {
            expect(readThreadRunState(harness.db, threadId).stop?.ackedAt).toEqual(expect.any(Number));
            expect(getThread(harness.db, threadId)?.status).toBe("stopping");
          }
          if (!terminalBeforeAck) expect(harness.db.select().from(agentTeamChatLaunches).where(eq(agentTeamChatLaunches.id, state.data.launchId!)).get()?.phase).not.toBe("settled");
          expect(harness.db.select().from(agentTeamTaskResults).all()).toEqual(results);
          noRootResult(harness, state.data);
          const beforeTerminals = rpc.requests.filter(({ command }) => command.type === "thread.stop").length;
          if (ack) expect(beforeTerminals).toBe(0);
          else expect(beforeTerminals).toBeGreaterThanOrEqual(state.active.size);
          await settleRegionStop(harness, state.data, state.active);
          for (const [threadId, turn] of state.active) await finish(harness, state.data, threadId, turn, "LATE_SUCCESS_AFTER_RESTART");
          await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await recover(harness);
          expect(harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, state.chief.scopeId)).get()?.regionState).toEqual(region!.regionState);
          expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, state.chief.scopeId)).all()).toHaveLength(ledger.length);
          for (const [threadId, count] of counts) expect(requests(harness, threadId)).toHaveLength(count);
          expect(rpc.requests.filter(({ command }) => command.type === "thread.start" || command.type === "turn.submit")).toEqual([]);
          noRootResult(harness, state.data);
        } finally { rpc.unregister(); }
      });
    } finally { db.$client.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 90_000);
