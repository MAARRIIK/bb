import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import {
  agentTeamGraphDecisions,
  findAgentTeamControllerBranchReviewStopOperation,
  readThreadRunState,
} from "@bb/db";
import type { HostDaemonOnlineRpcRequestMessage } from "@bb/host-daemon-contract";
import { turnScope } from "@bb/domain";
import {
  admit, begin, cleanupConnectedFixture, finish, noRootResult, post, requests, until,
} from "../helpers/agent-team-fanout-connected.js";
import { registerHostRpcResponder, EMPTY_WORKSPACE_AGENT_CONTEXT } from "../helpers/host-rpc.js";
import { modelList } from "../helpers/provider-model-catalogs.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

function barrier() {
  let release!: () => void;
  let entered!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  const arrived = new Promise<void>((resolve) => { entered = resolve; });
  return { promise, arrived, release, enter: entered };
}

it("late branch Stop ACK cannot settle a same-clock root Stop or let B bypass it", async () => {
  await withTestHarness(async (harness) => {
    const { data, rpc: priorRpc, chief, members } = await begin(harness, 1, 1, 1);
    await finish(harness, data, chief.threadId, "C-produce");
    await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
    const a = members.find((member) => requests(harness, member.targetThreadId).length === 1);
    const b = members.find((member) => member.id !== a?.id);
    if (!a || !b) throw new Error("Missing actual fork members");
    priorRpc.unregister();
    const branchRpc = barrier();
    const rootRpc = barrier();
    const responder = registerHostRpcResponder(harness, {
      hostId: data.host.id,
      sessionId: data.session.id,
      onMachineEnvironment: () => {},
      handle: async ({ command }: HostDaemonOnlineRpcRequestMessage) => {
        if (command.type === "provider.list_models") return { ok: true, result: {
          accountIdentity: { evidenceVersion: 1, routeMode: "nativeDirect", assurance: "ephemeral-auth-owner-v1",
            profile: { kind: "current", fingerprint: "e".repeat(64) }, account: { id: "controller-fixture", userId: "controller-owner" } },
          models: modelList("gpt-5"), selectedOnlyModels: [],
        } };
        if (command.type === "host.read_workspace_agent_context") return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
        if (command.type === "thread.start") return { ok: true, result: {
          accountIdentity: { evidenceVersion: 1, routeMode: "nativeDirect", assurance: "ephemeral-auth-owner-v1",
            profile: { kind: "current", fingerprint: "e".repeat(64) }, account: { id: "controller-fixture", userId: "controller-owner" } },
          providerThreadId: "native-" + command.threadId,
        } };
        if (command.type === "turn.submit") return { ok: true, result: { trace: { spans: [] } } };
        if (command.type === "thread.stop") {
          if (command.threadId === chief.threadId) {
            if (readThreadRunState(harness.db, chief.threadId).stop?.owner?.purpose === "graph-branch-review") {
              branchRpc.enter();
              await branchRpc.promise;
            } else {
              rootRpc.enter();
              await rootRpc.promise;
            }
          }
          return { ok: true, result: { providerCheckpointId: null } };
        }
        throw new Error("Unexpected controller RPC " + command.type);
      },
    });
    try {
      await admit(harness, data, responder, a.targetThreadId, "branch-A-raw");
      await finish(harness, data, a.targetThreadId, "branch-A-raw", "Actual A raw");
      await until(harness, () => requests(harness, chief.threadId).length === 3);
      const reviewRequest = requests(harness, chief.threadId).at(-1);
      if (reviewRequest === undefined) throw new Error("Missing actual chief review request");
      await until(harness, () => responder.requests.some(({ command }) =>
        command.type === "turn.submit" && command.threadId === chief.threadId &&
        command.requestId === reviewRequest.requestId));
      expect(responder.requests.some(({ command }) =>
        command.type === "turn.submit" && command.threadId === chief.threadId &&
        command.requestId === reviewRequest.requestId)).toBe(true);
      await post(harness, data, chief.threadId, [
        {
          type: "turn/started",
          threadId: chief.threadId,
          providerThreadId: "native-" + chief.threadId,
          scope: turnScope("chief-review-A"),
        },
        {
          type: "turn/input/accepted",
          threadId: chief.threadId,
          providerThreadId: "native-" + chief.threadId,
          scope: turnScope("chief-review-A"),
          clientRequestId: reviewRequest.requestId,
        },
      ]);
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now);
      const branchStop = harness.app.request("/api/v1/threads/" + a.targetThreadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      await branchRpc.arrived;
      const oldOwner = readThreadRunState(harness.db, chief.threadId).stop?.owner;
      if (oldOwner?.purpose !== "graph-branch-review") throw new Error("Branch Stop owner was not persisted");
      const oldMarker = readThreadRunState(harness.db, chief.threadId).stop;
      const frozenOperation = findAgentTeamControllerBranchReviewStopOperation(harness.db, {
        stopOperationId: oldOwner.operationId,
      });
      expect(frozenOperation.kind).toBe("known");
      if (frozenOperation.kind !== "known") throw new Error("Missing frozen branch Stop receipt");
      expect(frozenOperation.receipt).toMatchObject({
        originalRequestId: reviewRequest.requestId,
        currentRequestId: reviewRequest.requestId,
        turnId: "chief-review-A",
        providerId: "codex",
        providerSessionId: null,
        aimedAt: { turnId: "chief-review-A", requestIds: [reviewRequest.requestId] },
        settlement: null,
      });
      const rootStop = harness.app.request("/api/v1/threads/" + chief.threadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      await rootRpc.arrived;
      const newMarker = readThreadRunState(harness.db, chief.threadId).stop;
      if (newMarker?.owner?.purpose !== "ordinary") throw new Error("Root Stop did not capture an ordinary owner");
      expect(newMarker.owner.operationId).not.toBe(oldOwner.operationId);
      expect(newMarker.requestedAt).toBe(oldMarker?.requestedAt);
      expect(readThreadRunState(harness.db, chief.threadId).stop).toEqual(newMarker);
      noRootResult(harness, data);
      expect(requests(harness, b.targetThreadId)).toHaveLength(0);
      branchRpc.release();
      const branchResponse = await branchStop;
      expect(branchResponse.status).toBe(200);
      const operationId = oldOwner.operationId;
      const operation = findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: operationId });
      expect(operation.kind).toBe("known");
      if (operation.kind === "known") {
        expect(operation.receipt).toEqual(frozenOperation.receipt);
        expect(operation.receipt.settlement).toBeNull();
        expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, operation.reviewDecisionId)).get()?.capacityState).toBe("held");
      }
      expect(readThreadRunState(harness.db, chief.threadId).stop).toEqual(newMarker);
      expect(requests(harness, b.targetThreadId)).toHaveLength(0);
      noRootResult(harness, data);
      rootRpc.release();
      const rootResponse = await rootStop;
      expect(rootResponse.status).toBe(200);
      await post(harness, data, chief.threadId, [{
        type: "turn/completed", threadId: chief.threadId, providerThreadId: "native-" + chief.threadId,
        scope: turnScope("chief-review-A"), status: "interrupted",
      }]);
      expect(requests(harness, b.targetThreadId)).toHaveLength(0);
      noRootResult(harness, data);
    } finally {
      vi.restoreAllMocks();
      branchRpc.release();
      rootRpc.release();
      responder.unregister();
    }
  });
}, 60_000);
