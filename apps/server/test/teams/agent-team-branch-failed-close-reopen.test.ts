import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import {
  agentTeamChatLaunches,
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  createConnection,
  events,
  findAgentTeamControllerBranchReviewStopOperation,
  migrate,
  queuedTaskRuns,
  readThreadRunState,
} from "@bb/db";
import { agentTeamChatStatusEventDataSchema, turnScope } from "@bb/domain";
import { agentTeamBranchStopRecoverySweep } from "../../src/services/teams/agent-team-branch-stop-reconcile.js";
import { agentTeamGraphMaterializationRecoverySweep } from "../../src/services/teams/agent-team-graph-materialize.js";
import { agentTeamResultRecoverySweep } from "../../src/services/teams/agent-team-results.js";
import {
  admit,
  begin,
  cleanupConnectedFixture,
  connectedToolResult,
  finish,
  noRootResult,
  post,
  recover,
  reportPage,
  requests,
  rpcFor,
  tool,
  until,
  untilTarget,
} from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

it("keeps a failed root close stable across file reopen and repeated recovery after branch Stop", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bb-branch-stop-reopen-"));
  const databasePath = join(directory, "bb.db");
  let operationId = "";
  let chiefThreadId = "";
  let branchBThreadId = "";
  let branchBDecisionId = "";
  let branchBReviewDecisionId = "";
  let branchBDecisionBeforeRestart: typeof agentTeamGraphDecisions.$inferSelect | undefined;
  let scopeBeforeRestart: typeof agentTeamGraphScopes.$inferSelect | undefined;
  let teamQueueId = "";
  let launchId = "";
  let originThreadId = "";
  let durableStateBeforeRestart: ReturnType<typeof readThreadRunState> | undefined;
  let operationBeforeRestart: ReturnType<typeof findAgentTeamControllerBranchReviewStopOperation> | undefined;
  let fixtureData: Awaited<ReturnType<typeof begin>>["data"];

  try {
    const firstDb = createConnection(databasePath);
    migrate(firstDb);
    try {
      await withTestHarness({ database: firstDb }, async (harness) => {
        const { data, rpc, chief, members } = await begin(harness, 2, 2, 1);
        fixtureData = data;
        chiefThreadId = chief.threadId;
        originThreadId = data.thread.id;
        teamQueueId = data.teamQueueId!;
        launchId = data.launchId!;
        try {
          await finish(harness, data, chief.threadId, "C-produce");
          await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
          const branchA = members.find((member) => requests(harness, member.targetThreadId).length === 1);
          const branchB = members.find((member) => member.id !== branchA?.id);
          if (branchA === undefined || branchB === undefined) throw new Error("Missing actual fork members");
          branchBThreadId = branchB.targetThreadId;
          branchBDecisionId = branchB.id;
          await admit(harness, data, rpc, branchA.targetThreadId, "branch-A-raw");
          await finish(harness, data, branchA.targetThreadId, "branch-A-raw", "Actual stopped branch A evidence");
          await agentTeamResultRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await agentTeamGraphMaterializationRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await untilTarget(harness, chief.threadId, () => requests(harness, chief.threadId).length === 3);
          await admit(harness, data, rpc, chief.threadId, "chief-review-A");
          const response = await harness.app.request("/api/v1/threads/" + branchA.targetThreadId + "/stop", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          });
          expect(response.status, await response.clone().text()).toBe(200);
          expect(await response.json()).toMatchObject({ ok: true, progress: "in-progress" });
          const marker = readThreadRunState(harness.db, chief.threadId).stop;
          if (marker?.owner?.purpose !== "graph-branch-review") throw new Error("Missing captured branch Stop owner");
          operationId = marker.owner.operationId;
          await until(harness, () => {
            const operation = findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: operationId });
            return operation.kind === "known" && operation.receipt.settlement !== null;
          });
          const operation = findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: operationId });
          if (operation.kind !== "known") throw new Error("Missing durable branch Stop ACK receipt");
          expect(operation.receipt.turnId).toBe("chief-review-A");
          branchBReviewDecisionId = operation.reviewDecisionId;
          expect(harness.db.select().from(agentTeamGraphDecisions)
            .where(eq(agentTeamGraphDecisions.id, operation.reviewDecisionId)).get()?.capacityState).toBe("held");
          branchBDecisionBeforeRestart = harness.db.select().from(agentTeamGraphDecisions)
            .where(eq(agentTeamGraphDecisions.id, branchB.id)).get();
          expect(branchBDecisionBeforeRestart).toBeDefined();
          expect(requests(harness, branchB.targetThreadId)).toHaveLength(0);
          scopeBeforeRestart = harness.db.select().from(agentTeamGraphScopes)
            .where(eq(agentTeamGraphScopes.id, chief.scopeId)).get();
          expect(scopeBeforeRestart).toBeDefined();
          expect(harness.db.select().from(agentTeamTaskExecutions)
            .where(eq(agentTeamTaskExecutions.id, operation.receipt.chiefExecutionId)).get()?.stopRequestedAt).toBeNull();
          expect(marker.ackedAt).not.toBeNull();
          durableStateBeforeRestart = readThreadRunState(harness.db, chief.threadId);
          operationBeforeRestart = operation;
          noRootResult(harness, data);
        } finally {
          rpc.unregister();
        }
      });
    } finally {
      firstDb.$client.close();
    }

    const reopenedDb = createConnection(databasePath);
    migrate(reopenedDb);
    try {
      await withTestHarness({ database: reopenedDb }, async (harness) => {
        const data = fixtureData;
        if (data === undefined || durableStateBeforeRestart === undefined || operationBeforeRestart === undefined ||
            branchBDecisionBeforeRestart === undefined || scopeBeforeRestart === undefined) {
          throw new Error("Missing durable pre-restart fixture");
        }
        const stateAfterRestart = readThreadRunState(harness.db, chiefThreadId);
        expect(stateAfterRestart).toEqual(durableStateBeforeRestart);
        const operationAfterRestart = findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: operationId });
        expect(operationAfterRestart).toEqual(operationBeforeRestart);
        if (operationAfterRestart.kind !== "known") throw new Error("Branch Stop ACK was not durable after restart");
        expect(operationAfterRestart.receipt.settlement).not.toBeNull();
        expect(operationAfterRestart.receipt.turnId).toBe("chief-review-A");
        expect(harness.db.select().from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, branchBReviewDecisionId)).get()?.capacityState).toBe("held");
        expect(harness.db.select().from(agentTeamGraphDecisions)
          .where(eq(agentTeamGraphDecisions.id, branchBDecisionId)).get()).toEqual(branchBDecisionBeforeRestart);
        expect(harness.db.select().from(agentTeamGraphScopes)
          .where(eq(agentTeamGraphScopes.id, scopeBeforeRestart.id)).get()).toEqual(scopeBeforeRestart);
        expect(requests(harness, branchBThreadId)).toHaveLength(0);
        noRootResult(harness, data);
        const rpc = rpcFor(harness, data);
        try {
          await agentTeamBranchStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          expect(readThreadRunState(harness.db, chiefThreadId)).toEqual(durableStateBeforeRestart);
          expect(findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: operationId }))
            .toEqual(operationBeforeRestart);
          expect(harness.db.select().from(agentTeamGraphDecisions)
            .where(eq(agentTeamGraphDecisions.id, branchBReviewDecisionId)).get()?.capacityState).toBe("held");
          expect(harness.db.select().from(agentTeamGraphDecisions)
            .where(eq(agentTeamGraphDecisions.id, branchBDecisionId)).get()).toEqual(branchBDecisionBeforeRestart);
          expect(requests(harness, branchBThreadId)).toHaveLength(0);
          expect(rpc.requests.filter(({ command }) =>
            command.type === "thread.start" || command.type === "turn.submit",
          )).toHaveLength(0);
          await post(harness, data, chiefThreadId, [{
            type: "turn/completed",
            threadId: chiefThreadId,
            providerThreadId: "native-" + chiefThreadId,
            scope: turnScope("chief-review-A"),
            status: "interrupted",
          }]);
          await agentTeamBranchStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await until(harness, () => requests(harness, branchBThreadId).length === 1);
          expect(harness.db.select().from(agentTeamGraphDecisions)
            .where(eq(agentTeamGraphDecisions.id, branchBReviewDecisionId)).get()?.capacityState).toBe("released");
          expect(readThreadRunState(harness.db, chiefThreadId).stop).toBeNull();
          await admit(harness, data, rpc, branchBThreadId, "branch-B-raw");
          await finish(harness, data, branchBThreadId, "branch-B-raw", "Actual independent B success");
          await recover(harness);
          await agentTeamBranchStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await until(harness, () => requests(harness, chiefThreadId).length === 4);
          await expect.poll(() => rpc.requests.filter(({ command }) =>
            command.type === "turn.submit" && command.threadId === chiefThreadId,
          ).length).toBe(1);
          const chiefReviewRequest = requests(harness, chiefThreadId).at(-1);
          if (chiefReviewRequest === undefined) throw new Error("Missing actual B review request");
          await post(harness, data, chiefThreadId, [
            {
              type: "turn/started",
              threadId: chiefThreadId,
              providerThreadId: "native-" + chiefThreadId,
              scope: turnScope("chief-review-B"),
            },
            {
              type: "turn/input/accepted",
              threadId: chiefThreadId,
              providerThreadId: "native-" + chiefThreadId,
              scope: turnScope("chief-review-B"),
              clientRequestId: chiefReviewRequest.requestId,
            },
          ]);
          const page = connectedToolResult(
            await tool(harness, data, chiefThreadId, "managed_results", {}, "branch-B-results", "chief-review-B"),
            reportPage,
          );
          const raw = page.results.find((item) => item.output === "Actual independent B success");
          if (raw === undefined) throw new Error("Missing actual B raw result");
          connectedToolResult(await tool(harness, data, chiefThreadId, "managed_verify", {
            resultId: raw.id,
            verdict: "accepted",
            outcome: "success",
            evidence: { summary: "B remained independently valid", references: ["branch-B-raw"] },
          }, "branch-B-verify", "chief-review-B"), z.object({ verdict: z.literal("accepted") }));
          await finish(harness, data, chiefThreadId, "chief-review-B");
          await recover(harness);
          await agentTeamBranchStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          const launch = harness.db.select().from(agentTeamChatLaunches).where(eq(agentTeamChatLaunches.id, launchId)).get();
          expect(launch).toMatchObject({ phase: "settled", closeReason: "launch-failed", settlementKind: "failed" });
          expect(harness.db.select().from(queuedTaskRuns)
            .where(eq(queuedTaskRuns.queuedMessageId, teamQueueId)).get())
            .toMatchObject({ targetKind: "team", state: "failed", teamResultId: null });
          expect(harness.db.select().from(agentTeamTaskResults)
            .where(eq(agentTeamTaskResults.taskId, data.accepted.task.id)).all()).toEqual([]);
          expect(requests(harness, chiefThreadId)).toHaveLength(4);
          noRootResult(harness, data);
          const statuses = harness.db.select().from(events).where(and(
            eq(events.threadId, originThreadId),
            eq(events.type, "system/team/status"),
          )).orderBy(events.sequence).all().map((event) => agentTeamChatStatusEventDataSchema.parse(JSON.parse(event.data)));
          expect(statuses.at(-1)).toMatchObject({ phase: "failed", resultId: null, rawStatus: null, verdict: null });
          expect(statuses.filter((status) => status.phase === "failed")).toHaveLength(1);
        } finally {
          rpc.unregister();
        }
      });
    } finally {
      reopenedDb.$client.close();
    }

    const closedDb = createConnection(databasePath);
    migrate(closedDb);
    try {
      await withTestHarness({ database: closedDb }, async (harness) => {
        const data = fixtureData;
        if (data === undefined) throw new Error("Missing durable failed-close fixture");
        const launchBefore = harness.db.select().from(agentTeamChatLaunches)
          .where(eq(agentTeamChatLaunches.id, launchId)).get();
        const queueBefore = harness.db.select().from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, teamQueueId)).get();
        const scopeBefore = harness.db.select().from(agentTeamGraphScopes)
          .where(eq(agentTeamGraphScopes.id, scopeBeforeRestart!.id)).get();
        if (scopeBefore === undefined) throw new Error("Missing durable failed scope");
        const scopeStateSchema = z.object({ tokens: z.array(z.object({ spec: z.object({ kind: z.string() }), state: z.string() })) });
        const scopeStateBefore = scopeStateSchema.parse(scopeBefore.fanoutState);
        expect(scopeStateBefore.tokens.filter((token) => token.spec.kind === "final")).toHaveLength(1);
        expect(scopeStateBefore.tokens.some((token) => token.state === "refunded")).toBe(false);
        const statusesBefore = harness.db.select().from(events).where(and(
          eq(events.threadId, originThreadId),
          eq(events.type, "system/team/status"),
        )).orderBy(events.sequence).all();
        const parsedStatusesBefore = statusesBefore.map((event) => agentTeamChatStatusEventDataSchema.parse(JSON.parse(event.data)));
        expect(parsedStatusesBefore.filter((status) => status.phase === "failed")).toHaveLength(1);
        const rpc = rpcFor(harness, data);
        try {
          await recover(harness);
          await agentTeamBranchStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await recover(harness);
          await agentTeamBranchStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          expect(rpc.requests.filter(({ command }) =>
            command.type === "thread.start" || command.type === "turn.submit",
          )).toHaveLength(0);
          expect(harness.db.select().from(agentTeamChatLaunches)
            .where(eq(agentTeamChatLaunches.id, launchId)).get()).toEqual(launchBefore);
          expect(harness.db.select().from(queuedTaskRuns)
            .where(eq(queuedTaskRuns.queuedMessageId, teamQueueId)).get()).toEqual(queueBefore);
          expect(harness.db.select().from(agentTeamGraphScopes)
            .where(eq(agentTeamGraphScopes.id, scopeBefore.id)).get()).toEqual(scopeBefore);
          const statusesAfter = harness.db.select().from(events).where(and(
            eq(events.threadId, originThreadId),
            eq(events.type, "system/team/status"),
          )).orderBy(events.sequence).all();
          expect(statusesAfter).toEqual(statusesBefore);
          const parsedStatusesAfter = statusesAfter.map((event) => agentTeamChatStatusEventDataSchema.parse(JSON.parse(event.data)));
          expect(parsedStatusesAfter.at(-1)).toMatchObject({ phase: "failed", resultId: null, rawStatus: null, verdict: null });
          expect(parsedStatusesAfter.filter((status) => status.phase === "failed")).toHaveLength(1);
          const scopeAfter = harness.db.select().from(agentTeamGraphScopes)
            .where(eq(agentTeamGraphScopes.id, scopeBefore.id)).get();
          if (scopeAfter === undefined) throw new Error("Missing repeated-recovery scope");
          const scopeStateAfter = scopeStateSchema.parse(scopeAfter.fanoutState);
          expect(scopeStateAfter).toEqual(scopeStateBefore);
          expect(scopeStateAfter.tokens.filter((token) => token.spec.kind === "final")).toHaveLength(1);
          expect(scopeStateAfter.tokens.some((token) => token.state === "refunded")).toBe(false);
          noRootResult(harness, data);
        } finally {
          rpc.unregister();
        }
      });
    } finally {
      closedDb.$client.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);
