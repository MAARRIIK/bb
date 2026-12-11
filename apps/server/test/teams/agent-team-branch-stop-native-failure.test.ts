import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import {
  agentTeamGraphDecisions,
  createConnection,
  getAgentTeamGraphScope,
  findAgentTeamControllerBranchReviewNativeFailure,
  findAgentTeamControllerBranchReviewStopOperation,
  getThread,
  queuedTaskRuns,
  readThreadRunState,
  writeThreadLifecycleStateInTransaction,
} from "@bb/db";
import {
  admit, begin, cleanupConnectedFixture, finish, noRootResult, requests, until, rpcFor,
} from "../helpers/agent-team-fanout-connected.js";
import { createTestAppHarness, withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import type { CommandResultReportForType } from "../../src/internal/command-result-side-effects.js";
import { captureAgentTeamBranchStopCommand, settleAgentTeamBranchStopCommandResult } from "../../src/services/teams/agent-team-branch-stop-command.js";
import { reconcileAgentTeamBranchStop } from "../../src/services/teams/agent-team-branch-stop-reconcile.js";
import { retryAgentTeamBranchStop } from "../../src/services/teams/agent-team-branch-stop-retry.js";

afterEach(cleanupConnectedFixture);

it("preserves a real failed A review Stop obligation without cancelling the business branch or succeeding the root", async () => {
  await withTestHarness(async (harness) => {
    const { data, rpc, chief, members } = await begin(harness, 2, 2, 1);
    try {
      await finish(harness, data, chief.threadId, "C-produce");
      await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
      const a = members.find((member) => requests(harness, member.targetThreadId).length === 1);
      const b = members.find((member) => member.id !== a?.id);
      if (a === undefined || b === undefined) throw new Error("Missing actual fork members");
      await admit(harness, data, rpc, a.targetThreadId, "branch-A-raw");
      await finish(harness, data, a.targetThreadId, "branch-A-raw", "Actual stopped branch A evidence");
      await until(harness, () => requests(harness, chief.threadId).length === 3);
      await admit(harness, data, rpc, chief.threadId, "chief-review-A");
      const response = await harness.app.request("/api/v1/threads/" + a.targetThreadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, progress: "in-progress" });
      const stop = readThreadRunState(harness.db, chief.threadId).stop;
      if (stop?.owner?.purpose !== "graph-branch-review") throw new Error("Missing captured branch Stop owner");
      const operationId = stop.owner.operationId;
      await until(harness, () => {
        const operation = findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: operationId });
        return operation.kind === "known" && operation.receipt.settlement !== null;
      });
      const operation = findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: operationId });
      if (operation.kind !== "known") throw new Error("Missing durable branch Stop receipt");
      await finish(harness, data, chief.threadId, operation.receipt.turnId!, "Actual native failed review", "failed");
      const nativeFailure = findAgentTeamControllerBranchReviewNativeFailure(harness.db, { stopOperationId: operationId });
      const held = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, operation.reviewDecisionId)).get();
      const bAfter = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, b.id)).get();
      const capture = {
        source: {
          providerId: operation.receipt.providerId,
          providerSessionId: operation.receipt.providerSessionId,
          originalRequestId: operation.receipt.originalRequestId,
          requestId: operation.receipt.currentRequestId,
          turnId: operation.receipt.turnId,
          aimedAt: operation.receipt.aimedAt,
        },
        receipt: operation.receipt,
        nativeFailure,
        core: readThreadRunState(harness.db, chief.threadId),
        thread: getThread(harness.db, chief.threadId),
        run: harness.db.select().from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, operation.receipt.queuedMessageId)).get(),
        review: held,
        branchB: { before: b, after: bAfter, requests: requests(harness, b.targetThreadId) },
        rootQueue: harness.db.select().from(queuedTaskRuns)
          .where(eq(queuedTaskRuns.queuedMessageId, data.teamQueueId!)).get(),
      };
      expect(capture.source.turnId).toBe("chief-review-A");
      expect(capture.run?.state).toBe("failed");
      expect(capture.core.heldCompletion).toBeNull();
      expect(capture.thread?.status).toBe("error");
      expect(held?.capacityState).toBe("held");
      expect(operation.receipt.settlement).not.toBeNull();
      noRootResult(harness, data);
      expect(nativeFailure).toMatchObject({
        kind: "native-failed",
        source: {
          originalRequestId: operation.receipt.originalRequestId,
          requestId: operation.receipt.currentRequestId,
          turnId: operation.receipt.turnId,
          providerId: operation.receipt.providerId,
          providerSessionId: operation.receipt.providerSessionId,
        },
        obligations: { stopAcknowledgement: "recorded", capacity: "held" },
      });
    } finally {
      rpc.unregister();
    }
  });
}, 60_000);

async function failedBeforeAck(harness: TestAppHarness, retained = false, unknownFirst = false) {
  const started = await begin(harness, 2, 2, 1);
  const { data, chief, members } = started;
  started.rpc.unregister();
  let release!: () => void;
  let entered = false;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const rpc = rpcFor(harness, data, async (threadId) => {
    if (threadId === chief.threadId) {
      entered = true;
      await gate;
    }
  }, retained, unknownFirst);
  rpc.requests.push(...started.rpc.requests);
  try {
    await finish(harness, data, chief.threadId, "C-produce");
    await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
    const a = members.find((member) => requests(harness, member.targetThreadId).length === 1);
    const b = members.find((member) => member.id !== a?.id);
    if (a === undefined || b === undefined) throw new Error("Missing actual fork members");
    await admit(harness, data, rpc, a.targetThreadId, "branch-A-raw");
    await finish(harness, data, a.targetThreadId, "branch-A-raw", "Actual stopped branch A evidence");
    await until(harness, () => requests(harness, chief.threadId).length === 3);
    await admit(harness, data, rpc, chief.threadId, "chief-review-A");
    const response = await harness.app.request("/api/v1/threads/" + a.targetThreadId + "/stop", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    await until(harness, () => entered);
    const marker = readThreadRunState(harness.db, chief.threadId).stop;
    if (marker?.owner?.purpose !== "graph-branch-review") throw new Error("Missing owned Stop");
    const captured = captureAgentTeamBranchStopCommand(harness.db, {
      threadId: chief.threadId, owner: marker.owner, now: Date.now(),
    });
    if (captured === null) throw new Error("Missing exact Stop capture");
    if (unknownFirst) {
      release();
      await until(harness, () => {
        const operation = findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: marker.owner!.operationId });
        return operation.kind === "known" && operation.receipt.settlement !== null;
      });
    }
    await finish(harness, data, chief.threadId, "chief-review-A", "Native review failed before ACK", "failed");
    const proof = findAgentTeamControllerBranchReviewNativeFailure(harness.db, { stopOperationId: marker.owner.operationId });
    expect(proof).toMatchObject({ kind: "native-failed", obligations: { stopAcknowledgement: "owed", capacity: "held" } });
    if (proof.kind !== "native-failed") throw new Error("Missing native failure proof");
    return { data, chief, a, b, rpc, release, marker, captured, proof, operationId: marker.owner.operationId };
  } catch (error) {
    release();
    rpc.unregister();
    throw error;
  }
}

it("records intent before a delayed real ACK, then consumes only its failed completion once", async () => {
  await withTestHarness(async (harness) => {
    const f = await failedBeforeAck(harness);
    try {
      const before = readThreadRunState(harness.db, f.chief.threadId);
      expect(before).toMatchObject({ heldCompletion: { turnId: "chief-review-A", status: "failed" }, stop: { ackedAt: null } });
      const operation = findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: f.operationId });
      if (operation.kind !== "known") throw new Error("Missing owned operation");
      const bBefore = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, f.b.id)).get();
      const scope = getAgentTeamGraphScope(harness.db, operation.receipt.scopeId);
      expect(scope?.fanoutState?.aggregateFailure).toMatchObject({
        reason: "chief-native-failed", sourceProofHash: f.proof.proofHash,
      });
      f.release();
      await until(harness, () => readThreadRunState(harness.db, f.chief.threadId).stop?.ackedAt != null);
      await until(harness, () => readThreadRunState(harness.db, f.chief.threadId).heldCompletion === null);
      const after = readThreadRunState(harness.db, f.chief.threadId);
      expect(after.stop).toMatchObject({ owner: f.marker.owner, requestedAt: f.marker.requestedAt });
      expect(getThread(harness.db, f.chief.threadId)?.status).toBe("error");
      expect(findAgentTeamControllerBranchReviewNativeFailure(harness.db, { stopOperationId: f.operationId }))
        .toMatchObject({ kind: "native-failed", proofHash: f.proof.proofHash,
          obligations: { stopAcknowledgement: "recorded", capacity: "held" } });
      const scopeAfter = getAgentTeamGraphScope(harness.db, operation.receipt.scopeId);
      expect(harness.db.transaction((tx) => settleAgentTeamBranchStopCommandResult(tx, {
        command: f.captured.command, execution: f.captured.execution,
        report: { type: "thread.stop", executionId: f.operationId, completedAt: Date.now(),
          ok: true, result: { providerCheckpointId: null } },
      }))).toMatchObject({ kind: "handled", acked: true });
      expect(readThreadRunState(harness.db, f.chief.threadId)).toEqual(after);
      reconcileAgentTeamBranchStop(harness.deps, { stopOperationId: f.operationId, now: Date.now() });
      reconcileAgentTeamBranchStop(harness.deps, { stopOperationId: f.operationId, now: Date.now() });
      expect(readThreadRunState(harness.db, f.chief.threadId)).toEqual(after);
      expect(getAgentTeamGraphScope(harness.db, operation.receipt.scopeId)).toEqual(scopeAfter);
      expect(harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, f.b.id)).get()).toEqual(bBefore);
      expect(rpcStopCount(f.rpc, f.chief.threadId)).toBe(1);
      noRootResult(harness, f.data);
    } finally { f.release(); f.rpc.unregister(); }
  });
}, 60_000);

function rpcStopCount(rpc: ReturnType<typeof rpcFor>, threadId: string) {
  return rpc.requests.filter(({ command }) => command.type === "thread.stop" && command.threadId === threadId).length;
}

it.each(["host", "environment", "source", "session", "aim", "request", "execution", "operation", "owner", "owner-hash", "retained", "unknown", "error", "early"] as const)(
  "does not acknowledge or consume a failed native completion for %s mismatch", async (mutation) => {
    await withTestHarness(async (harness) => {
      const f = await failedBeforeAck(harness);
      try {
        const command = structuredClone(f.captured.command);
        const execution = structuredClone(f.captured.execution);
        let report: CommandResultReportForType<"thread.stop"> = {
          type: "thread.stop", executionId: execution.id, completedAt: Date.now(),
          ok: true, result: { providerCheckpointId: null },
        };
        if (mutation === "host") execution.hostId = "foreign-host";
        if (mutation === "environment") command.environmentId = "foreign-environment";
        if (mutation === "source") command.source = { providerId: "claude-code", providerSessionId: null };
        if (mutation === "session") command.source = { providerId: "codex", providerSessionId: "foreign-session" };
        if (mutation === "aim") command.aimedAt = { turnId: "foreign-turn", requestIds: [] };
        if (mutation === "request") {
          if (command.aimedAt === null) throw new Error("Missing captured aim");
          command.aimedAt.requestIds = ["foreign-request"];
        }
        if (mutation === "execution") report.executionId = "foreign-execution";
        if (mutation === "operation") { execution.id = "foreign-operation"; report.executionId = execution.id; }
        if (mutation === "owner-hash") execution.threadStopOwner = {
          version: 1, purpose: "graph-branch-review", operationId: execution.id, branchOwnerHash: "a".repeat(64),
        };
        if (mutation === "owner") execution.threadStopOwner = { version: 1, purpose: "ordinary", operationId: execution.id };
        if (mutation === "retained") report.result.activeTurnRetained = true;
        if (mutation === "unknown" || mutation === "error") report = {
          type: "thread.stop", executionId: execution.id, completedAt: Date.now(), ok: false,
          errorCode: mutation === "unknown" ? "unknown_environment" : "rpc-error", errorMessage: "Synthetic rejected response",
        };
        if (mutation === "early") report.completedAt = f.marker.requestedAt - 1;
        const before = readThreadRunState(harness.db, f.chief.threadId);
        const result = harness.db.transaction((tx) => settleAgentTeamBranchStopCommandResult(tx, { command, execution, report }));
        expect(result).toMatchObject({ kind: "handled", acked: false });
        expect(readThreadRunState(harness.db, f.chief.threadId)).toEqual(before);
        expect(findAgentTeamControllerBranchReviewNativeFailure(harness.db, { stopOperationId: f.operationId }))
          .toMatchObject({ kind: "native-failed", proofHash: f.proof.proofHash,
            obligations: { stopAcknowledgement: "owed", capacity: "held" } });
        noRootResult(harness, f.data);
      } finally {
        f.release();
        await until(harness, () => readThreadRunState(harness.db, f.chief.threadId).stop?.ackedAt != null);
        f.rpc.unregister();
      }
    });
  }, 60_000,
);

it("restores the same native failure intent from SQLite and accepts a real recovery ACK", async () => {
  await withTestHarness(async (harness) => {
    const f = await failedBeforeAck(harness, true);
    const directory = await mkdtemp(join(tmpdir(), "native-failure-ack-"));
    let reopened: TestAppHarness | null = null;
    let recoveryRpc: ReturnType<typeof registerHostRpcResponder> | null = null;
    try {
      const databasePath = join(directory, "restart.sqlite");
      await harness.db.$client.backup(databasePath);
      f.release();
      reopened = await createTestAppHarness({ database: createConnection(databasePath) });
      const target = reopened;
      expect(findAgentTeamControllerBranchReviewNativeFailure(target.db, { stopOperationId: f.operationId }))
        .toMatchObject({ kind: "native-failed", proofHash: f.proof.proofHash,
          obligations: { stopAcknowledgement: "owed", capacity: "held" } });
      recoveryRpc = registerHostRpcResponder(target, {
        hostId: f.data.host.id, sessionId: f.data.session.id,
        handle: ({ command }) => {
          if (command.type !== "thread.stop") throw new Error("Unexpected native failure recovery command " + command.type);
          expect(command).toEqual(f.captured.command);
          return { ok: true, result: { providerCheckpointId: null } };
        },
      });
      await expect.poll(() => retryAgentTeamBranchStop(target.deps, {
        stopOperationId: f.operationId, now: (f.marker.sentAt ?? f.marker.requestedAt) + 60_001,
      })).toMatchObject({ kind: "dispatched", executionId: f.operationId });
      await until(target, () => readThreadRunState(target.db, f.chief.threadId).stop?.ackedAt != null);
      await until(target, () => readThreadRunState(target.db, f.chief.threadId).heldCompletion === null);
      expect(findAgentTeamControllerBranchReviewNativeFailure(target.db, { stopOperationId: f.operationId }))
        .toMatchObject({ kind: "native-failed", proofHash: f.proof.proofHash,
          obligations: { stopAcknowledgement: "recorded", capacity: "held" } });
      const acknowledgedAttempts = recoveryRpc.requests.length;
      expect(acknowledgedAttempts).toBeGreaterThanOrEqual(1);
      expect(retryAgentTeamBranchStop(target.deps, {
        stopOperationId: f.operationId, now: (f.marker.sentAt ?? f.marker.requestedAt) + 120_002,
      })).toEqual({ kind: "not-current" });
      expect(recoveryRpc.requests).toHaveLength(acknowledgedAttempts);
      expect(getThread(target.db, f.chief.threadId)?.status).toBe("error");
      noRootResult(target, f.data);
    } finally {
      f.release(); f.rpc.unregister(); recoveryRpc?.unregister();
      if (reopened !== null) { await reopened.cleanup(); reopened.db.$client.close(); }
      await rm(directory, { recursive: true, force: true });
    }
  });
}, 60_000);

it("requires a real ACK when runtime-gone was recorded before the failed terminal", async () => {
  await withTestHarness(async (harness) => {
    const f = await failedBeforeAck(harness, false, true);
    let recoveryRpc: ReturnType<typeof registerHostRpcResponder> | null = null;
    try {
      expect(readThreadRunState(harness.db, f.chief.threadId).heldCompletion?.status).toBe("failed");
      const old = findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: f.operationId });
      if (old.kind !== "known") throw new Error("Missing runtime-gone receipt");
      expect(old.receipt.settlement).not.toBeNull();
      reconcileAgentTeamBranchStop(harness.deps, { stopOperationId: f.operationId, now: Date.now() });
      expect(readThreadRunState(harness.db, f.chief.threadId).heldCompletion?.status).toBe("failed");
      f.rpc.unregister();
      recoveryRpc = registerHostRpcResponder(harness, {
        hostId: f.data.host.id, sessionId: f.data.session.id,
        handle: ({ command }) => {
          if (command.type !== "thread.stop") throw new Error("Unexpected failure ACK recovery command");
          expect(command).toEqual(f.captured.command);
          return { ok: true, result: { providerCheckpointId: null } };
        },
      });
      await expect.poll(() => retryAgentTeamBranchStop(harness.deps, {
        stopOperationId: f.operationId, now: (f.marker.sentAt ?? f.marker.requestedAt) + 60_001,
      })).toMatchObject({ kind: "dispatched", executionId: f.operationId });
      await until(harness, () => readThreadRunState(harness.db, f.chief.threadId).heldCompletion === null);
      const acked = findAgentTeamControllerBranchReviewStopOperation(harness.db, { stopOperationId: f.operationId });
      if (acked.kind !== "known") throw new Error("Missing actual ACK receipt");
      expect(acked.receipt.settlement?.sourceProofHash).not.toBe(old.receipt.settlement?.sourceProofHash);
      expect(findAgentTeamControllerBranchReviewNativeFailure(harness.db, { stopOperationId: f.operationId }))
        .toMatchObject({ kind: "native-failed", proofHash: f.proof.proofHash,
          obligations: { stopAcknowledgement: "recorded", capacity: "held" } });
      const acknowledgedAttempts = recoveryRpc.requests.length;
      expect(acknowledgedAttempts).toBeGreaterThanOrEqual(1);
      expect(retryAgentTeamBranchStop(harness.deps, {
        stopOperationId: f.operationId, now: (f.marker.sentAt ?? f.marker.requestedAt) + 120_002,
      })).toEqual({ kind: "not-current" });
      expect(recoveryRpc.requests).toHaveLength(acknowledgedAttempts);
      noRootResult(harness, f.data);
    } finally { f.release(); f.rpc.unregister(); recoveryRpc?.unregister(); }
  });
}, 60_000);

it("rejects an unacked quiescent failed completion instead of manufacturing ACK authority", async () => {
  await withTestHarness(async (harness) => {
    const f = await failedBeforeAck(harness);
    const before = readThreadRunState(harness.db, f.chief.threadId);
    try {
      expect(harness.db.transaction((tx) => writeThreadLifecycleStateInTransaction(tx, {
        threadId: f.chief.threadId, expectedStatus: "stopping", previous: before,
        next: { ...before, status: "error", heldCompletion: null },
      })).kind).toBe("written");
      expect(findAgentTeamControllerBranchReviewNativeFailure(harness.db, { stopOperationId: f.operationId }))
        .toEqual({ kind: "unavailable" });
      noRootResult(harness, f.data);
    } finally {
      const current = readThreadRunState(harness.db, f.chief.threadId);
      harness.db.transaction((tx) => writeThreadLifecycleStateInTransaction(tx, {
        threadId: f.chief.threadId, expectedStatus: "error", previous: current,
        next: { ...before, status: "stopping" },
      }));
      f.release();
      await until(harness, () => readThreadRunState(harness.db, f.chief.threadId).heldCompletion === null);
      f.rpc.unregister();
    }
  });
}, 60_000);
