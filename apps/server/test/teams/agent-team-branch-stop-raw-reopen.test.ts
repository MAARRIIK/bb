import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import {
  agentTeamGraphDecisions, agentTeamGraphScopes, agentTeamTaskResults,
  createConnection, migrate, readThreadRunState,
} from "@bb/db";
import { turnScope } from "@bb/domain";
import { agentTeamStopRecoverySweep } from "../../src/services/teams/agent-team-stop.js";
import {
  admit, begin, cleanupConnectedFixture, finish, noRootResult, post, recover, requests, rpcFor, until,
} from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

it("reopens a raw worker Stop ACK before terminal and retains B raw across a second restart without redispatch",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "bb-raw-branch-reopen-"));
    const databasePath = join(directory, "bb.db");
    type Started = Awaited<ReturnType<typeof begin>>;
    let saved: { data: Started["data"]; chief: Started["chief"];
      a: typeof agentTeamGraphDecisions.$inferSelect;
      b: typeof agentTeamGraphDecisions.$inferSelect;
      scope: typeof agentTeamGraphScopes.$inferSelect;
      core: ReturnType<typeof readThreadRunState> } | undefined;
    let rawBeforeRestart: typeof agentTeamTaskResults.$inferSelect | undefined;
    let reviewInputId: string | null = null;
    try {
      const firstDb = createConnection(databasePath);
      migrate(firstDb);
      try {
        await withTestHarness({ database: firstDb }, async (harness) => {
          const { data, rpc, chief, members } = await begin(harness, 1, 1, 1);
          try {
            await finish(harness, data, chief.threadId, "C-produce");
            await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
            const a = members.find((member) => requests(harness, member.targetThreadId).length === 1);
            const b = members.find((member) => member.id !== a?.id);
            if (!a || !b) throw new Error("Missing actual raw and parked branches");
            await admit(harness, data, rpc, a.targetThreadId, "raw-A");
            const response = await harness.app.request("/api/v1/threads/" + a.targetThreadId + "/stop", {
              method: "POST", headers: { "content-type": "application/json" }, body: "{}",
            });
            expect(response.status, await response.clone().text()).toBe(200);
            const pending = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get();
            const scope = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get();
            const sibling = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, b.id)).get();
            if (!pending || !scope || !sibling) throw new Error("Missing captured durable state");
            const core = readThreadRunState(harness.db, a.targetThreadId);
            expect(core.stop?.ackedAt).not.toBeNull();
            expect(pending.capacityState).toBe("held");
            expect(pending.branchState?.stop).toMatchObject({ state: "requested", reviewStopOperationId: null });
            expect(requests(harness, b.targetThreadId)).toHaveLength(0);
            saved = { data, chief, a: pending, b: sibling, scope, core };
            noRootResult(harness, data);
          } finally { rpc.unregister(); }
        });
      } finally { firstDb.$client.close(); }

      const secondDb = createConnection(databasePath);
      migrate(secondDb);
      try {
        await withTestHarness({ database: secondDb }, async (harness) => {
          if (!saved) throw new Error("Missing first persisted fixture");
          const { data, chief, a, b, scope, core } = saved;
          const rpc = rpcFor(harness, data);
          try {
            expect(readThreadRunState(harness.db, a.targetThreadId)).toEqual(core);
            await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
            await recover(harness);
            expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get()).toEqual(a);
            expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, b.id)).get()).toEqual(b);
            expect(harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, scope.id)).get()).toEqual(scope);
            expect(requests(harness, b.targetThreadId)).toHaveLength(0);
            expect(rpc.requests.filter(({ command }) =>
              command.type === "thread.start" || command.type === "turn.submit" || command.type === "thread.stop")).toHaveLength(0);
            await post(harness, data, a.targetThreadId, [{
              type: "turn/completed", threadId: a.targetThreadId, providerThreadId: "native-" + a.targetThreadId,
              scope: turnScope("raw-A"), status: "interrupted",
            }]);
            await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
            await recover(harness);
            expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get()?.capacityState,
              JSON.stringify({ warnings: data.warnings.mock.calls, errors: data.errors.mock.calls })).toBe("released");
            await until(harness, () => requests(harness, b.targetThreadId).length === 1);
            const settled = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, a.id)).get();
            expect(settled?.capacityState).toBe("released");
            expect(settled?.branchState?.stop?.state).toBe("settled");
            expect(settled?.branchState?.stop?.operationId).toBe(a.branchState?.stop?.operationId);
            expect(settled?.branchProvenance).toEqual(a.branchProvenance);
            await admit(harness, data, rpc, b.targetThreadId, "raw-B");
            await finish(harness, data, b.targetThreadId, "raw-B", "Persisted unverified B");
            await recover(harness);
            await until(harness, () => requests(harness, chief.threadId).length === 3);
            rawBeforeRestart = harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.taskId, b.targetTaskId)).get();
            expect(rawBeforeRestart).toMatchObject({ output: "Persisted unverified B", verdict: "unverified" });
            reviewInputId = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get()!.currentControlInputId;
            expect(reviewInputId).not.toBeNull();
            noRootResult(harness, data);
          } finally { rpc.unregister(); }
        });
      } finally { secondDb.$client.close(); }

      const thirdDb = createConnection(databasePath);
      migrate(thirdDb);
      try {
        await withTestHarness({ database: thirdDb }, async (harness) => {
          if (!saved || !rawBeforeRestart) throw new Error("Missing persisted B raw result");
          const { data, chief, b } = saved;
          const rpc = rpcFor(harness, data);
          try {
            await recover(harness);
            await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
            await recover(harness);
            expect(harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.id, rawBeforeRestart.id)).get()).toEqual(rawBeforeRestart);
            expect(harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get()?.currentControlInputId).toBe(reviewInputId);
            expect(requests(harness, b.targetThreadId)).toHaveLength(1);
            expect(requests(harness, chief.threadId)).toHaveLength(3);
            expect(rpc.requests.filter(({ command }) =>
              command.type === "thread.start" || command.type === "turn.submit" || command.type === "thread.stop")).toHaveLength(0);
            noRootResult(harness, data);
          } finally { rpc.unregister(); }
        });
      } finally { thirdDb.$client.close(); }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 60_000);
