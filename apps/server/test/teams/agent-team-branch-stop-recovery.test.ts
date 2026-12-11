import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import {
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  createConnection,
  environments,
  prepareAgentTeamControllerBranchReviewStopInTransaction,
  getThread,
  readThreadRunState,
  threads,
  writeThreadLifecycleStateInTransaction,
} from "@bb/db";
import { expect, it, afterEach } from "vitest";
import {
  admit,
  begin,
  cleanupConnectedFixture,
  finish,
  rpcFor,
  requests,
  until,
} from "../helpers/agent-team-fanout-connected.js";
import { captureAgentTeamBranchStopCommand } from "../../src/services/teams/agent-team-branch-stop-command.js";
import { dispatchAgentTeamBranchStopCommand, retryAgentTeamBranchStop } from "../../src/services/teams/agent-team-branch-stop-retry.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { seedHostSession } from "../helpers/seed.js";
import { createTestAppHarness, withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

async function createOwedStop(harness: TestAppHarness) {
  const { data, rpc, chief, members } = await begin(harness, 2, 2, 1);
  await finish(harness, data, chief.threadId, "C-produce");
  await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
  const branch = members.find((member) => requests(harness, member.targetThreadId).length === 1);
  if (branch === undefined) throw new Error("Missing actual branch");
  await admit(harness, data, rpc, branch.targetThreadId, "branch-raw");
  await finish(harness, data, branch.targetThreadId, "branch-raw", "Actual stopped branch");
  await until(harness, () => requests(harness, chief.threadId).length === 3);
  await admit(harness, data, rpc, chief.threadId, "chief-review");
  rpc.unregister();
  const stage = harness.db.select().from(agentTeamGraphDecisions).where(and(
    eq(agentTeamGraphDecisions.targetThreadId, branch.targetThreadId),
    eq(agentTeamGraphDecisions.targetKind, "stage"),
    eq(agentTeamGraphDecisions.state, "bound"),
  )).get();
  if (stage === undefined || stage.branchRootDecisionId === null)
    throw new Error("Missing current fork stage");
  const branchRootDecisionId = stage.branchRootDecisionId;
  const now = Date.now();
  const target = harness.db.transaction((tx) => {
    const prepared = prepareAgentTeamControllerBranchReviewStopInTransaction(tx, {
      branchRootDecisionId,
      branchStopOperationId: "branch-stop-retry-test",
      stopOperationId: "branch-review-stop-retry-test",
      reason: "manual-stop",
      now,
    });
    if (prepared.kind !== "prepared") throw new Error("Branch Stop receipt was not prepared");
    const thread = getThread(tx, prepared.target.threadId);
    const previous = readThreadRunState(tx, prepared.target.threadId);
    if (thread === null) throw new Error("Missing shared controller thread");
    const written = writeThreadLifecycleStateInTransaction(tx, {
      threadId: thread.id,
      expectedStatus: thread.status,
      previous,
      next: { ...previous, status: thread.status === "active" ? "stopping" : thread.status,
        stop: { owner: prepared.target.expectedCoreOwner, requestedAt: prepared.target.receipt.requestedAt,
          reason: "manual-stop", ackedAt: null, sentAt: now } },
    });
    if (written.kind !== "written") throw new Error("Core Stop marker was not written");
    return prepared.target;
  }, { behavior: "immediate" });
  const marker = readThreadRunState(harness.db, target.threadId).stop;
  const owner = marker?.owner;
  const sentAt = marker?.sentAt;
  if (marker === null || sentAt == null || owner?.purpose !== "graph-branch-review")
    throw new Error("Missing captured branch Stop");
  const canonical = captureAgentTeamBranchStopCommand(harness.db, {
    threadId: target.threadId,
    owner,
    now: sentAt + 1,
  });
  if (canonical === null) throw new Error("Missing canonical branch Stop command");
  return { data, chief: { ...chief, threadId: target.threadId }, marker, owner, sentAt, canonical, target };
}

function branchLedger(harness: TestAppHarness, target: { receipt: {
  branchRootDecisionId: string; reviewDecisionId: string; scopeId: string;
} }) {
  return {
    root: harness.db.select().from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, target.receipt.branchRootDecisionId)).get(),
    review: harness.db.select().from(agentTeamGraphDecisions)
      .where(eq(agentTeamGraphDecisions.id, target.receipt.reviewDecisionId)).get(),
    scope: harness.db.select().from(agentTeamGraphScopes)
      .where(eq(agentTeamGraphScopes.id, target.receipt.scopeId)).get(),
  };
}

function expectUnchangedRetryFence(
  harness: TestAppHarness,
  args: {
    threadId: string;
    beforeCore: ReturnType<typeof readThreadRunState>;
    beforeLedger: ReturnType<typeof branchLedger>;
    beforeStatus: string;
    target: Parameters<typeof branchLedger>[1];
    sentAt: number | null;
  },
) {
  const after = readThreadRunState(harness.db, args.threadId);
  expect(after.heldCompletion).toEqual(args.beforeCore.heldCompletion);
  expect(after.requests).toEqual(args.beforeCore.requests);
  expect(after.stop).toEqual(args.beforeCore.stop === null ? null : {
    ...args.beforeCore.stop,
    sentAt: args.sentAt,
  });
  expect(getThread(harness.db, args.threadId)?.status).toBe(args.beforeStatus);
  expect(branchLedger(harness, args.target)).toEqual(args.beforeLedger);
}

async function closeHarness(harness: TestAppHarness, hostId: string) {
  const sessionId = harness.hub.getDaemonSessionIdForHost(hostId);
  if (sessionId !== null) harness.hub.unregisterDaemon(sessionId);
  await harness.cleanup();
  harness.db.$client.close();
}

async function closeAndReopen(harness: TestAppHarness, hostId: string, databasePath: string) {
  await closeHarness(harness, hostId);
  return createTestAppHarness({ database: createConnection(databasePath) });
}

it("retries the exact owed branch Stop after reopening SQLite and suppresses duplicate work", async () => {
  const directory = await mkdtemp(join(tmpdir(), "branch-stop-retry-"));
  let harness = await createTestAppHarness();
  let hostId = "host-1";
  try {
    const owed = await createOwedStop(harness);
    const { data, chief, marker, owner, sentAt, canonical, target } = owed;
    hostId = data.host.id;
    const beforeCore = readThreadRunState(harness.db, chief.threadId);
    const beforeStatus = getThread(harness.db, chief.threadId)?.status ?? "missing";
    const beforeLedger = branchLedger(harness, target);
    let releaseInitial!: () => void;
    const initialGate = new Promise<void>((resolve) => { releaseInitial = resolve; });
    const initialRpc = registerHostRpcResponder(harness, {
      hostId: data.host.id,
      sessionId: data.session.id,
      handle: async ({ command }) => {
        if (command.type !== "thread.stop") throw new Error("Unexpected initial branch command " + command.type);
        await initialGate;
        return { ok: true, result: { providerCheckpointId: null, activeTurnRetained: true } };
      },
    });
    try {
      expect(dispatchAgentTeamBranchStopCommand(harness.deps, canonical)).toEqual({
        kind: "started", executionId: canonical.execution.id,
      });
      await expect.poll(() => initialRpc.requests.filter(({ command }) => command.type === "thread.stop")).toHaveLength(1);
      expect(retryAgentTeamBranchStop(harness.deps, {
        stopOperationId: owner.operationId,
        now: sentAt + 60_000,
      })).toEqual({ kind: "duplicate" });
      expectUnchangedRetryFence(harness, {
        threadId: chief.threadId, beforeCore, beforeLedger, beforeStatus, target, sentAt,
      });

      const databasePath = join(directory, "restart.sqlite");
      await harness.db.$client.backup(databasePath);
      releaseInitial();
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      harness = await closeAndReopen(harness, hostId, databasePath);
    } finally {
      releaseInitial();
      initialRpc.unregister();
    }

    const operationId = owner.operationId;
    const reopened = readThreadRunState(harness.db, chief.threadId).stop;
    expect(reopened).toMatchObject({ owner, requestedAt: marker.requestedAt, sentAt: marker.sentAt, ackedAt: null });
    expect(branchLedger(harness, target)).toEqual(beforeLedger);
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => { releaseResponse = resolve; });
    const retryRpc = registerHostRpcResponder(harness, {
      hostId: data.host.id,
      sessionId: data.session.id,
      handle: async ({ command }) => {
        if (command.type !== "thread.stop") throw new Error("Unexpected recovery command " + command.type);
        await responseGate;
        return { ok: true, result: { providerCheckpointId: null, activeTurnRetained: true } };
      },
    });
    try {
      const retryAt = sentAt + 60_000;
      expect(retryAgentTeamBranchStop(harness.deps, {
        stopOperationId: operationId,
        now: retryAt,
      })).toEqual({ kind: "dispatched", executionId: canonical.execution.id, threadId: chief.threadId });
      await expect.poll(() => retryRpc.requests.filter(({ command }) => command.type === "thread.stop")).toHaveLength(1);
      expect(retryRpc.requests.map(({ command }) => command.type)).toEqual(["thread.stop"]);
      expect(retryRpc.requests[0]?.command).toEqual(canonical.command);
      expect(retryAgentTeamBranchStop(harness.deps, {
        stopOperationId: operationId,
        now: retryAt + 60_000,
      })).toEqual({ kind: "duplicate" });
      expect(retryRpc.requests.filter(({ command }) => command.type === "thread.stop")).toHaveLength(1);
      releaseResponse();
      await expect.poll(() => readThreadRunState(harness.db, chief.threadId).stop?.sentAt).toBe(retryAt);
      expectUnchangedRetryFence(harness, {
        threadId: chief.threadId, beforeCore, beforeLedger, beforeStatus, target, sentAt: retryAt,
      });
      expect(retryAgentTeamBranchStop(harness.deps, {
        stopOperationId: operationId,
        now: retryAt + 30_000,
      })).toEqual({ kind: "duplicate" });
      expect(retryRpc.requests.filter(({ command }) => command.type === "thread.stop")).toHaveLength(1);
      await new Promise<void>((resolve) => setImmediate(resolve));
      retryRpc.unregister();

      const unavailableRpc = registerHostRpcResponder(harness, {
        hostId: data.host.id,
        sessionId: data.session.id,
        handle: ({ command }) => {
          if (command.type !== "thread.stop") throw new Error("Unexpected recovery command " + command.type);
          return { ok: false, errorCode: "host_unavailable", errorMessage: "Controlled unavailable response" };
        },
      });
      try {
        expect(retryAgentTeamBranchStop(harness.deps, {
          stopOperationId: operationId,
          now: retryAt + 60_000,
        })).toEqual({ kind: "dispatched", executionId: canonical.execution.id, threadId: chief.threadId });
        await expect.poll(() => unavailableRpc.requests.length).toBe(1);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expectUnchangedRetryFence(harness, {
          threadId: chief.threadId, beforeCore, beforeLedger, beforeStatus, target, sentAt: retryAt + 60_000,
        });
      } finally {
        unavailableRpc.unregister();
      }

      const unknownRpc = registerHostRpcResponder(harness, {
        hostId: data.host.id,
        sessionId: data.session.id,
        handle: ({ command }) => {
          if (command.type !== "thread.stop") throw new Error("Unexpected recovery command " + command.type);
          return { ok: false, errorCode: "unrecognized_result", errorMessage: "Controlled unknown response" };
        },
      });
      try {
        expect(retryAgentTeamBranchStop(harness.deps, {
          stopOperationId: operationId,
          now: retryAt + 120_000,
        })).toEqual({ kind: "dispatched", executionId: canonical.execution.id, threadId: chief.threadId });
        await expect.poll(() => unknownRpc.requests.length).toBe(1);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expectUnchangedRetryFence(harness, {
          threadId: chief.threadId, beforeCore, beforeLedger, beforeStatus, target, sentAt: retryAt + 120_000,
        });
      } finally {
        unknownRpc.unregister();
      }
    } finally {
      releaseResponse();
      retryRpc.unregister();
    }
  } finally {
    await closeHarness(harness, hostId);
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

it.each(["source-session", "environment-host"] as const)(
  "does not retry after %s placement is substituted",
  async (substitution) => {
    await withTestHarness(async (harness) => {
      const { data, chief, target, owner, sentAt } = await createOwedStop(harness);
      const coreBefore = readThreadRunState(harness.db, chief.threadId);
      const ledgerBefore = branchLedger(harness, target);
      const statusBefore = getThread(harness.db, chief.threadId)?.status;
      if (substitution === "source-session") {
        harness.db.update(threads).set({ providerSessionId: "substituted-provider-session" })
          .where(eq(threads.id, chief.threadId)).run();
      } else {
        const foreign = seedHostSession(harness.deps, { id: "host-branch-stop-placement-substitution" });
        harness.db.update(environments).set({ hostId: foreign.host.id })
          .where(eq(environments.id, data.environment.id)).run();
      }
      const retryRpc = rpcFor(harness, data);
      try {
        expect(retryAgentTeamBranchStop(harness.deps, {
          stopOperationId: owner.operationId,
          now: sentAt + 60_000,
        })).toEqual({ kind: "not-current" });
        expect(retryRpc.requests.filter(({ command }) => command.type === "thread.stop")).toHaveLength(0);
        expect(readThreadRunState(harness.db, chief.threadId)).toEqual(coreBefore);
        expect(getThread(harness.db, chief.threadId)?.status).toBe(statusBefore);
        expect(branchLedger(harness, target)).toEqual(ledgerBefore);
      } finally {
        retryRpc.unregister();
      }
    });
  },
);

it("recovers an owed current Stop when sentAt is null", async () => {
  await withTestHarness(async (harness) => {
    const { data, chief, marker, owner, sentAt } = await createOwedStop(harness);
    const warmupRpc = rpcFor(harness, data);
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    warmupRpc.unregister();
    const before = readThreadRunState(harness.db, chief.threadId);
    const thread = getThread(harness.db, chief.threadId);
    const stop = before.stop;
    if (stop === null || thread === null) throw new Error("Missing durable Stop to reset");
    harness.db.transaction((tx) => writeThreadLifecycleStateInTransaction(tx, {
      threadId: chief.threadId,
      expectedStatus: thread.status,
      previous: before,
      next: { ...before, status: thread.status, stop: { ...stop, sentAt: null } },
    }));
    const retryRpc = registerHostRpcResponder(harness, {
      hostId: data.host.id,
      sessionId: data.session.id,
      handle: ({ command }) => {
        if (command.type !== "thread.stop") throw new Error("Unexpected recovery command " + command.type);
        return { ok: true, result: { providerCheckpointId: null, activeTurnRetained: true } };
      },
    });
    try {
      expect(retryAgentTeamBranchStop(harness.deps, {
        stopOperationId: owner.operationId,
        now: marker.requestedAt,
      })).toEqual({ kind: "dispatched", executionId: owner.operationId, threadId: chief.threadId });
      await expect.poll(() => retryRpc.requests.filter(({ command }) => command.type === "thread.stop")).toHaveLength(1);
      expect(retryRpc.requests.map(({ command }) => command.type)).toEqual(["thread.stop"]);
      expect(readThreadRunState(harness.db, chief.threadId)).toMatchObject({
        heldCompletion: before.heldCompletion,
        requests: before.requests,
        stop: { owner, requestedAt: marker.requestedAt, sentAt: marker.requestedAt, ackedAt: null },
      });
      expect(sentAt).toBeGreaterThanOrEqual(marker.requestedAt);
    } finally {
      retryRpc.unregister();
    }
  });
}, 60_000);

it("does not dispatch a stale Stop after an ordinary Stop replaces its durable owner", async () => {
  await withTestHarness(async (harness) => {
    const { data, chief, owner, sentAt } = await createOwedStop(harness);
    harness.db.transaction((tx) => {
      const state = readThreadRunState(tx, chief.threadId);
      if (state.stop === null) throw new Error("Missing Stop to replace");
      const thread = getThread(tx, chief.threadId);
      if (thread === null) throw new Error("Missing chief thread");
      writeThreadLifecycleStateInTransaction(tx, {
        threadId: chief.threadId,
        expectedStatus: thread.status,
        previous: state,
        next: { ...state, status: thread.status, stop: {
          ...state.stop,
          owner: { version: 1, purpose: "ordinary", operationId: "replacement-stop" },
        } },
      });
    });
    const retryRpc = rpcFor(harness, data);
    try {
      expect(retryAgentTeamBranchStop(harness.deps, {
        stopOperationId: owner.operationId,
        now: sentAt + 60_000,
      })).toEqual({ kind: "not-current" });
      expect(retryRpc.requests.filter(({ command }) => command.type === "thread.stop")).toHaveLength(0);
    } finally {
      retryRpc.unregister();
    }
  });
}, 60_000);
