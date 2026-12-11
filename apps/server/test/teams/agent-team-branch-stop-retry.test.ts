import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import {
  agentTeamGraphDecisions,
  findAgentTeamControllerBranchReviewStopOperation,
  queuedTaskRuns,
  readThreadRunState,
} from "@bb/db";
import { turnScope } from "@bb/domain";
import { listEvents } from "@bb/db/testing";
import { agentTeamBranchStopRecoverySweep } from "../../src/services/teams/agent-team-branch-stop-reconcile.js";
import {
  admit, begin, cleanupConnectedFixture, finish, noRootResult, post, requests, until,
} from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

it("branch Stop keeps a request-only review held until its exact native turn is accepted and interrupted", async () => {
  await withTestHarness(async (harness) => {
    const { data, rpc, chief, members } = await begin(harness, 1, 1, 1);
    try {
      await finish(harness, data, chief.threadId, "C-produce");
      await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
      const a = members.find((member) => requests(harness, member.targetThreadId).length === 1);
      const b = members.find((member) => member.id !== a?.id);
      if (a === undefined || b === undefined) throw new Error("Missing actual fork members");
      await admit(harness, data, rpc, a.targetThreadId, "branch-A-raw");
      await finish(harness, data, a.targetThreadId, "branch-A-raw", "Actual stopped branch A evidence");
      await until(harness, () => requests(harness, chief.threadId).length === 3);
      const reviewRequest = requests(harness, chief.threadId).at(-1);
      if (reviewRequest === undefined) throw new Error("Missing actual chief review request");
      const response = await harness.app.request("/api/v1/threads/" + a.targetThreadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, progress: "in-progress" });
      const marker = readThreadRunState(harness.db, chief.threadId).stop;
      if (marker?.owner?.purpose !== "graph-branch-review") throw new Error("Missing captured branch Stop owner");
      const operation = findAgentTeamControllerBranchReviewStopOperation(harness.db, {
        stopOperationId: marker.owner.operationId,
      });
      expect(operation.kind).toBe("known");
      if (operation.kind !== "known") throw new Error("Missing durable branch Stop receipt");
      const frozenReceipt = structuredClone(operation.receipt);
      expect(frozenReceipt).toMatchObject({
        version: 1,
        purpose: "graph-branch-review",
        stopOperationId: marker.owner.operationId,
        originalRequestId: reviewRequest.requestId,
        currentRequestId: reviewRequest.requestId,
        turnId: null,
        providerId: "codex",
        providerSessionId: null,
        aimedAt: { turnId: null, requestIds: [reviewRequest.requestId] },
        requestedAt: marker.requestedAt,
        coreStopMarker: { requestedAt: marker.requestedAt },
        state: "settled",
      });
      expect(frozenReceipt.coreStopMarker.purposeOwnerHash).toMatch(/^[a-f0-9]{64}$/);
      expect(frozenReceipt.settlement?.sourceProofHash).toMatch(/^[a-f0-9]{64}$/);
      expect(frozenReceipt.settlement).not.toBeNull();
      expect(harness.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, operation.reviewDecisionId)).get()?.capacityState).toBe("held");
      expect(requests(harness, b.targetThreadId)).toHaveLength(0);
      noRootResult(harness, data);
      const foreignTurnId = "foreign-review-turn";
      await post(harness, data, chief.threadId, [
        {
          type: "turn/started",
          threadId: chief.threadId,
          providerThreadId: "native-" + chief.threadId,
          scope: turnScope(foreignTurnId),
        },
        {
          type: "turn/input/accepted",
          threadId: chief.threadId,
          providerThreadId: "native-" + chief.threadId,
          scope: turnScope(foreignTurnId),
          clientRequestId: "creq_23456789ab",
        },
      ]);
      await agentTeamBranchStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
      const foreignAcceptedEvents = listEvents(harness.db, { threadId: chief.threadId }).filter(
        (event) => event.type === "turn/input/accepted" && event.turnId === foreignTurnId,
      );
      expect(foreignAcceptedEvents).toHaveLength(1);
      expect(JSON.parse(foreignAcceptedEvents[0]!.data)).toMatchObject({
        clientRequestId: "creq_23456789ab",
      });
      expect(findAgentTeamControllerBranchReviewStopOperation(harness.db, {
        stopOperationId: marker.owner.operationId,
      })).toMatchObject({ kind: "known", receipt: frozenReceipt });
      const unboundRun = harness.db.select().from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, frozenReceipt.queuedMessageId)).get();
      expect(unboundRun).toMatchObject({
        originalRequestId: frozenReceipt.originalRequestId,
        requestId: frozenReceipt.currentRequestId,
        turnId: null,
      });
      expect(harness.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, operation.reviewDecisionId)).get()?.capacityState).toBe("held");
      expect(requests(harness, b.targetThreadId)).toHaveLength(0);
      const actualTurnId = "actual-review-turn";
      await post(harness, data, chief.threadId, [
        {
          type: "turn/started",
          threadId: chief.threadId,
          providerThreadId: "native-" + chief.threadId,
          scope: turnScope(actualTurnId),
        },
        {
          type: "turn/input/accepted",
          threadId: chief.threadId,
          providerThreadId: "native-" + chief.threadId,
          scope: turnScope(actualTurnId),
          clientRequestId: frozenReceipt.currentRequestId,
        },
      ]);
      const acceptedEvents = listEvents(harness.db, { threadId: chief.threadId }).filter(
        (event) => event.type === "turn/input/accepted" && event.turnId === actualTurnId,
      );
      expect(acceptedEvents).toHaveLength(1);
      expect(acceptedEvents[0]).toMatchObject({
        threadId: chief.threadId,
        providerThreadId: "native-" + chief.threadId,
        turnId: actualTurnId,
        providerId: frozenReceipt.providerId,
        providerSessionId: frozenReceipt.providerSessionId,
      });
      expect(JSON.parse(acceptedEvents[0]!.data)).toMatchObject({
        clientRequestId: frozenReceipt.currentRequestId,
      });
      await agentTeamBranchStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
      const acceptedOperation = findAgentTeamControllerBranchReviewStopOperation(harness.db, {
        stopOperationId: marker.owner.operationId,
      });
      expect(acceptedOperation.kind).toBe("known");
      if (acceptedOperation.kind !== "known") throw new Error("Missing accepted branch Stop receipt");
      expect(acceptedOperation.receipt).toEqual(frozenReceipt);
      const acceptedRun = harness.db.select().from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, frozenReceipt.queuedMessageId)).get();
      expect(acceptedRun).toMatchObject({
        originalRequestId: frozenReceipt.originalRequestId,
        requestId: frozenReceipt.currentRequestId,
        turnId: actualTurnId,
        providerId: frozenReceipt.providerId,
        providerSessionId: frozenReceipt.providerSessionId,
      });
      expect(acceptedOperation.receipt).toMatchObject({
        currentRequestId: frozenReceipt.currentRequestId,
        turnId: null,
        aimedAt: { turnId: null, requestIds: [frozenReceipt.currentRequestId] },
      });
      expect(acceptedOperation.receipt.settlement).toEqual(frozenReceipt.settlement);
      expect(harness.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, operation.reviewDecisionId)).get()?.capacityState).toBe("held");
      expect(requests(harness, b.targetThreadId)).toHaveLength(0);
      await post(harness, data, chief.threadId, [{
        type: "turn/completed",
        threadId: chief.threadId,
        providerThreadId: "native-" + chief.threadId,
        scope: turnScope(actualTurnId),
        status: "interrupted",
      }]);
      await agentTeamBranchStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await until(harness, () => requests(harness, b.targetThreadId).length === 1);
      expect(harness.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.id, operation.reviewDecisionId)).get()?.capacityState).toBe("released");
      expect(readThreadRunState(harness.db, chief.threadId).stop).toBeNull();
      noRootResult(harness, data);
    } finally {
      rpc.unregister();
    }
  });
}, 60_000);
