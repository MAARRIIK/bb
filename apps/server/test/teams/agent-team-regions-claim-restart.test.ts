import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { agentTeamGraphDecisions, agentTeamGraphScopes, agentTeamTaskResults, createConnection,
  queuedTaskRuns, readThreadRunState } from "@bb/db";
import { turnScope, threadScope } from "@bb/domain";
import { cleanupConnectedFixture, finish, installCapacity, noRootResult, post, recover, requests, rpcFor, until } from "../helpers/agent-team-fanout-connected.js";
import { regionFaultFixture, settleRegionStop, stopRegion, type RegionFaultPhase } from "../helpers/agent-team-regions-faults.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

it.each<RegionFaultPhase>(["dormant", "issued", "verified", "join-wait", "final-issued"])(
  "restarts %s without duplicate claims or receipts and fences late request acceptance after Stop", async (phase) => {
    const directory = mkdtempSync(join(tmpdir(), "bb-region-claim-restart-"));
    const path = join(directory, "state.sqlite");
    let saved: Awaited<ReturnType<typeof regionFaultFixture>> | undefined;
    let ledger: typeof agentTeamGraphDecisions.$inferSelect[] = [];
    let snapshot: typeof agentTeamGraphScopes.$inferSelect | undefined;
    let results: typeof agentTeamTaskResults.$inferSelect[] = [];
    const counts = new Map<string, number>();
    try {
      await withTestHarness(async (harness) => {
        saved = await regionFaultFixture(harness, phase);
        try {
          ledger = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, saved.chief.scopeId)).all();
          snapshot = saved.scope();
          results = harness.db.select().from(agentTeamTaskResults).all();
          for (const decision of ledger) counts.set(decision.targetThreadId, requests(harness, decision.targetThreadId).length);
          await harness.db.$client.backup(path);
        } finally { saved.rpc.unregister(); }
      });
      if (!saved || !snapshot) throw new Error("Missing persisted claim fixture");
      const state = saved;
      const active = new Map(state.active);
      const db = createConnection(path);
      try {
        await withTestHarness({ database: db }, async (harness) => {
          await installCapacity(harness, state.data, 2, 2);
          const rpc = rpcFor(harness, state.data);
          try {
            await recover(harness);
            expect(harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, state.chief.scopeId)).get()).toEqual(snapshot);
            expect(harness.db.select().from(agentTeamTaskResults).all()).toEqual(results);
            expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, state.chief.scopeId)).all()).toEqual(ledger);
            for (const [threadId, count] of counts) expect(requests(harness, threadId)).toHaveLength(count);
            expect(rpc.requests.filter(({ command }) => command.type === "thread.start" || command.type === "turn.submit")).toEqual([]);
            if (phase === "dormant") {
              await finish(harness, state.data, state.chief.threadId, "plan");
              active.delete(state.chief.threadId);
              const worker = ledger.find((decision) => decision.targetNodeId === "D")!;
              await until(harness, () => rpc.requests.some(({ command }) => command.type === "thread.start" && command.threadId === worker.targetThreadId));
            }
            await stopRegion(harness, state.data, state.chief.threadId);
            const issued = harness.db.select().from(queuedTaskRuns).all().filter((run) =>
              run.requestId !== null && run.turnId === null && ledger.some((decision) => decision.targetThreadId === run.threadId));
            for (const run of issued) {
              const turn = "late-accept-" + run.requestId!;
              const threadId = run.threadId!;
              expect(readThreadRunState(harness.db, threadId).stop?.ackedAt).toEqual(expect.any(Number));
              await post(harness, state.data, threadId, [
                { type: "thread/identity", threadId, providerThreadId: "native-" + threadId, scope: threadScope() },
                { type: "turn/started", threadId, providerThreadId: "native-" + threadId, scope: turnScope(turn) },
                { type: "turn/input/accepted", threadId, providerThreadId: "native-" + threadId, scope: turnScope(turn),
                  clientRequestId: run.requestId! },
              ]);
              active.set(threadId, turn);
            }
            await settleRegionStop(harness, state.data, active);
            const finalCounts = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, state.chief.scopeId)).all().length;
            await recover(harness);
            expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.scopeId, state.chief.scopeId)).all()).toHaveLength(finalCounts);
            for (const [threadId] of issued.map((run) => [run.threadId!] as const)) expect(requests(harness, threadId)).toHaveLength(counts.get(threadId) || 1);
            noRootResult(harness, state.data);
          } finally { rpc.unregister(); }
        });
      } finally { db.$client.close(); }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 90_000,
);
