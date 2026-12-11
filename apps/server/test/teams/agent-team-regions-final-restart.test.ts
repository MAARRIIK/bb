import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { createConnection, agentTeamTaskResults, agentTeamOriginDeliveries, agentTeamChatLaunches, queuedTaskRuns } from "@bb/db";
import { AGENT_TEAM_RESULT_OPERATION } from "@bb/domain";
import { listEvents } from "@bb/db/testing";
import { agentTeamOriginDeliveryRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import { regionFaultFixture } from "../helpers/agent-team-regions-faults.js";
import { cleanupConnectedFixture, finish, installCapacity, noRootResult, recover, requests, rpcFor } from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

it("resumes the same admitted final after restart and retains one result delivery across another restart", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bb-regions-final-restart-"));
  const path = join(directory, "before.sqlite"), after = join(directory, "after.sqlite");
  let saved: Awaited<ReturnType<typeof regionFaultFixture>> | undefined;
  let chiefRequests = 0;
  let result: typeof agentTeamTaskResults.$inferSelect | undefined;
  try {
    await withTestHarness(async (harness) => {
      saved = await regionFaultFixture(harness, "final");
      try {
        chiefRequests = requests(harness, saved.chief.threadId).length;
        noRootResult(harness, saved.data);
        await harness.db.$client.backup(path);
      } finally { saved.rpc.unregister(); }
    });
    if (!saved) throw new Error("Missing persisted final");
    const { data, chief } = saved;
    const second = createConnection(path);
    try {
      await withTestHarness({ database: second }, async (harness) => {
        await installCapacity(harness, data, 2, 2);
        const rpc = rpcFor(harness, data);
        try {
          await recover(harness);
          expect(requests(harness, chief.threadId)).toHaveLength(chiefRequests);
          await finish(harness, data, chief.threadId, "final", "ACTUAL_RESTARTED_FINAL");
          await recover(harness);
          const results = harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.taskId, data.accepted.task.id)).all();
          expect(results).toHaveLength(1);
          result = results[0]!;
          expect(result.output).toBe("ACTUAL_RESTARTED_FINAL");
          expect(harness.db.select().from(agentTeamOriginDeliveries).all()).toHaveLength(1);
          expect(rpc.requests.filter(({ command }) => command.type === "thread.start" || command.type === "turn.submit")).toEqual([]);
          await harness.db.$client.backup(after);
        } finally { rpc.unregister(); }
      });
    } finally { second.$client.close(); }
    const third = createConnection(after);
    try {
      await withTestHarness({ database: third }, async (harness) => {
        await installCapacity(harness, data, 2, 2);
        const rpc = rpcFor(harness, data);
        try {
          await agentTeamOriginDeliveryRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await recover(harness);
          await finish(harness, data, chief.threadId, "final", "LATE_DUPLICATE_FINAL");
          await recover(harness);
          expect(harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.taskId, data.accepted.task.id)).all()).toEqual([result]);
          expect(harness.db.select().from(agentTeamOriginDeliveries).all()).toHaveLength(1);
          expect(listEvents(harness.db, { threadId: data.thread.id }).filter((event) => event.type === "system/operation" &&
            JSON.parse(event.data).operation === AGENT_TEAM_RESULT_OPERATION)).toHaveLength(1);
          expect(harness.db.select().from(agentTeamChatLaunches).where(eq(agentTeamChatLaunches.id, data.launchId!)).get())
            .toMatchObject({ phase: "settled", settlementKind: "report" });
          expect(harness.db.select().from(queuedTaskRuns).where(eq(queuedTaskRuns.queuedMessageId, data.teamQueueId!)).get()?.state).toBe("succeeded");
          expect(requests(harness, chief.threadId)).toHaveLength(chiefRequests);
          expect(rpc.requests.filter(({ command }) => command.type === "thread.start" || command.type === "turn.submit")).toEqual([]);
        } finally { rpc.unregister(); }
      });
    } finally { third.$client.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 90_000);
