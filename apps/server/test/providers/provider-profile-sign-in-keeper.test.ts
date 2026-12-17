import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  getProviderAccountProfileAuthRun,
  getProviderAccountProfileAuthRunByClientKey,
  hostDaemonSessions,
  providerAccountBindings,
  providerAccountProfileAuthKeeperMetadata,
  providerAccountProfileAuthRuns,
} from "@bb/db";
import type { HostDaemonOnlineRpcRequestMessage } from "@bb/host-daemon-contract";
import { createProviderProfileSignInService } from "../../src/services/providers/provider-profile-sign-in.js";
import { registerHostRpcResponder, type HostRpcHandlerResult } from "../helpers/host-rpc.js";
import { createProviderProfileSignInKeeperRpcFixture } from "../helpers/provider-profile-sign-in-keeper.js";
import { requireRegistration } from "../helpers/provider-model-catalogs.js";
import { seedPrimaryHost, seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const profileId = "profile_11111111-1111-4111-8111-111111111111";
const epoch = "22222222-2222-4222-8222-222222222222";
const bridgeEpoch = "33333333-3333-4333-8333-333333333333";
const fingerprint = "a".repeat(64);
const canary = "PRIVATE-KEEPER-DEVICE-PROMPT";
type Request = HostDaemonOnlineRpcRequestMessage;
type Mode = "waiting" | "boolean-terminal" | "failed-proof";

function fixture(harness: TestAppHarness) {
  const registration = requireRegistration(harness, "codex");
  registration.info = {
    ...registration.info,
    maintenance: {
      ...registration.info.maintenance,
      experimental_currentAccount: true,
      experimental_accountProfiles: true,
    },
  };
  const base = seedThreadFixture(harness, { thread: { providerId: "codex" } });
  seedPrimaryHost(harness.deps, base.host.id);
  harness.db
    .update(hostDaemonSessions)
    .set({
      instanceId: "44444444-4444-4444-8444-444444444444",
      credentialEnrollmentId: `test:${base.host.id}`,
    })
    .where(eq(hostDaemonSessions.id, base.session.id))
    .run();
  const keeper = createProviderProfileSignInKeeperRpcFixture();
  const state: {
    contextCreated: boolean;
    loseContext: boolean;
    dropBeforeAllocation: boolean;
    ackLosses: number;
    mode: Mode;
    requests: Request[];
  } = {
    contextCreated: false,
    loseContext: false,
    dropBeforeAllocation: false,
    ackLosses: 0,
    mode: "waiting",
    requests: [],
  };
  const handle = (request: Request): HostRpcHandlerResult | Promise<HostRpcHandlerResult> => {
    state.requests.push(request);
    const command = request.command;
    if (command.type === "provider.profile.signin.context") {
      if (state.dropBeforeAllocation) {
        state.dropBeforeAllocation = false;
        queueMicrotask(() => harness.hub.unregisterDaemon(command.hostSessionId));
        return new Promise<HostRpcHandlerResult>(() => {});
      }
      state.contextCreated = true;
      const response = keeper.context(command, { bridgeEpoch, profileFingerprint: fingerprint });
      if (state.loseContext) {
        state.loseContext = false;
        queueMicrotask(() => harness.hub.unregisterDaemon(command.hostSessionId));
        return new Promise<HostRpcHandlerResult>(() => {});
      }
      return response;
    }
    if (
      command.type === "provider.profile.signin.start" ||
      command.type === "provider.profile.signin.status" ||
      command.type === "provider.profile.signin.cancel"
    ) {
      const tuple = {
        runId: command.runId,
        generation: command.generation,
        bridgeEpoch: command.bridgeEpoch,
        profileId: command.profileId,
        deadlineAt: command.deadlineAt,
      };
      if (state.mode === "waiting")
        return keeper.operation(command, {
          ...tuple,
          state: "waiting",
          quiescent: false,
          prompt: {
            kind: "device-code",
            verificationUrl: "https://auth.openai.com/codex/device",
            userCode: canary,
          },
        });
      const response = keeper.operation(command, {
        ...tuple,
        state: state.mode === "failed-proof" ? "failed" : "awaiting_capture",
        quiescent: true,
      });
      if (state.mode === "boolean-terminal")
        return {
          ok: true,
          result: {
            ...response.result,
            keeper: { ...response.result.keeper, retirementEvidence: null },
          },
        };
      return response;
    }
    if (command.type === "provider.profile.signin.retirement_ack" && state.ackLosses > 0) {
      state.ackLosses--;
      return { ok: true, result: { kind: "uncertain" } };
    }
    const recovery = keeper.recovery(command);
    if (recovery !== null) return recovery;
    throw new Error("Unexpected fake keeper command");
  };
  const connect = () =>
    registerHostRpcResponder(harness, { hostId: base.host.id, sessionId: base.session.id, handle });
  connect();
  const service = createProviderProfileSignInService(harness.deps, {
    ownerServerEpoch: epoch,
    enabled: true,
  });
  const args = {
    environmentId: base.environment.id,
    expectedHostId: base.host.id,
    providerId: "codex" as const,
    profileId,
    clientRequestId: "keeper-owner-action",
  };
  const load = () => {
    const run = getProviderAccountProfileAuthRunByClientKey(harness.db, {
      hostId: base.host.id,
      providerId: "codex",
      profileId,
      clientRequestId: args.clientRequestId,
    });
    if (run === null) throw new Error("Run missing");
    return run;
  };
  return { ...base, state, service, args, connect, load };
}

it("retains a same-owner lost context reply and cleans it before the original deadline", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    f.state.loseContext = true;
    await expect(f.service.start(f.args)).rejects.toMatchObject({
      body: { code: "provider_profile_signin_unavailable" },
    });
    expect(f.state.contextCreated).toBe(true);
    const lost = f.load();
    expect(lost.phase).toBe("uncertain");
    expect(lost.contextDispatchClaimedAt).not.toBeNull();
    expect(lost.releasedAt).toBeNull();
    expect(lost.bridgeEpoch).toBeNull();
    f.connect();
    await f.service.recoverPage({ afterRunId: null, limit: 128 });
    const recovered = f.load();
    expect(recovered.deadlineAt).toBe(lost.deadlineAt);
    expect(Date.now()).toBeLessThan(recovered.deadlineAt);
    expect(recovered.releasedAt).not.toBeNull();
    expect(providerAccountProfileAuthKeeperMetadata(recovered).retirementProof?.evidence.kind).toBe(
      "native-retired",
    );
    expect(
      f.state.requests.filter(
        (request) => request.command.type === "provider.profile.signin.context",
      ),
    ).toHaveLength(1);
    expect(
      f.state.requests.filter(
        (request) => request.command.type === "provider.profile.signin.start",
      ),
    ).toHaveLength(0);
    expect(
      f.state.requests.filter(
        (request) => request.command.type === "provider.profile.signin.cleanup",
      ),
    ).toHaveLength(1);
  });
});

it("does not expose capture readiness from a terminal Boolean without native evidence", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    f.state.mode = "boolean-terminal";
    const result = await f.service.start(f.args);
    expect(result.state).toBe("uncertain");
    expect(result.quiescent).toBe(false);
    expect(f.load().releasedAt).toBeNull();
    expect(providerAccountProfileAuthKeeperMetadata(f.load()).bindingAck).not.toBeNull();
    await expect(f.service.capture({ runId: result.runId })).rejects.toBeDefined();
    expect(harness.db.select().from(providerAccountBindings).all()).toEqual([]);
  });
});

it("retries only resource acknowledgment for an already released accepted proof", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    f.state.mode = "failed-proof";
    f.state.ackLosses = 1;
    const result = await f.service.start(f.args);
    expect(result.state).toBe("failed");
    expect(result.quiescent).toBe(true);
    const before = f.load();
    expect(before.releasedAt).not.toBeNull();
    await f.service.recoverPage({ afterRunId: null, limit: 128 });
    const after = f.load();
    expect(after.keeperRetirementProof).toBe(before.keeperRetirementProof);
    expect(after.releasedAt).toBe(before.releasedAt);
    expect(
      f.state.requests.filter(
        (request) => request.command.type === "provider.profile.signin.retirement_ack",
      ),
    ).toHaveLength(2);
    expect(
      f.state.requests.filter(
        (request) => request.command.type === "provider.profile.signin.cleanup",
      ),
    ).toHaveLength(0);
    expect(
      f.state.requests.filter(
        (request) => request.command.type === "provider.profile.signin.start",
      ),
    ).toHaveLength(1);
  });
});

it("leaves a normal pending native admission out of the recovery page", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    const result = await f.service.start(f.args);
    expect(result.state).toBe("waiting");
    expect(result.prompt).toMatchObject({ kind: "device-code", userCode: canary });
    expect(harness.db.$client.serialize().includes(Buffer.from(canary))).toBe(false);
    const page = await f.service.recoverPage({ afterRunId: null, limit: 128 });
    expect(page.count).toBe(0);
    expect(
      f.state.requests.filter(
        (request) =>
          request.command.type === "provider.profile.signin.cleanup" ||
          request.command.type === "provider.profile.signin.discover",
      ),
    ).toHaveLength(0);
  });
});

it("projects a legacy Boolean-only awaiting-capture row as unproven", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    const now = Date.now();
    harness.db
      .insert(providerAccountProfileAuthRuns)
      .values({
        runId: "legacy-unproven",
        hostId: f.host.id,
        providerId: "codex",
        profileId,
        projectId: f.project.id,
        environmentId: f.environment.id,
        hostSessionId: f.session.id,
        clientRequestId: "legacy",
        requestHash: "a".repeat(64),
        generation: 1,
        ownerServerEpoch: epoch,
        phase: "awaiting_capture",
        nativeState: "awaiting_capture",
        bridgeEpoch,
        profileFingerprint: fingerprint,
        dispatchClaimedAt: now,
        quiescentAt: now,
        finishedAt: now,
        createdAt: now,
        updatedAt: now,
        deadlineAt: now + 900_000,
      })
      .run();
    const result = await f.service.status({ runId: "legacy-unproven" });
    expect(result.state).toBe("uncertain");
    expect(result.quiescent).toBe(false);
    await expect(f.service.capture({ runId: "legacy-unproven" })).rejects.toBeDefined();
    expect(getProviderAccountProfileAuthRun(harness.db, "legacy-unproven")?.releasedAt).toBeNull();
    expect(f.state.requests).toHaveLength(0);
  });
});

it("registers a never-allocated claimed attempt for no-created cleanup before one explicit successor admission", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    f.state.dropBeforeAllocation = true;
    await expect(f.service.start(f.args)).rejects.toBeDefined();
    const lost = f.load();
    expect(lost.contextDispatchClaimedAt).not.toBeNull();
    expect(lost.keeperLeasePin).toBeNull();
    expect(f.state.contextCreated).toBe(false);
    f.connect();
    await f.service.recoverPage({ afterRunId: null, limit: 128 });
    const closed = f.load();
    expect(closed.releasedAt).not.toBeNull();
    expect(providerAccountProfileAuthKeeperMetadata(closed).retirementProof?.evidence.kind).toBe(
      "no-created",
    );
    expect(f.state.contextCreated).toBe(false);
    expect(
      f.state.requests.filter(
        (request) => request.command.type === "provider.profile.signin.prepare_cleanup",
      ),
    ).toHaveLength(1);
    expect(
      f.state.requests.filter(
        (request) => request.command.type === "provider.profile.signin.start",
      ),
    ).toHaveLength(0);
    const next = await f.service.start({ ...f.args, clientRequestId: "explicit-successor" });
    expect(next.state).toBe("waiting");
    expect(next.generation).toBe(closed.generation + 1);
    const previous = getProviderAccountProfileAuthRun(harness.db, closed.runId);
    expect(previous?.keeperRetirementProof).toBe(closed.keeperRetirementProof);
    expect(previous?.keeperRenewalGrant).not.toBeNull();
    expect(
      f.state.requests.filter(
        (request) => request.command.type === "provider.profile.signin.context",
      ),
    ).toHaveLength(2);
    expect(
      f.state.requests.filter(
        (request) => request.command.type === "provider.profile.signin.start",
      ),
    ).toHaveLength(1);
  });
});

it("retries a predecessor resource ACK after successor publication without disturbing the live successor", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    f.state.mode = "failed-proof";
    f.state.ackLosses = 1;
    await f.service.start(f.args);
    const retired = f.load();
    expect(retired.releasedAt).not.toBeNull();
    const proof = providerAccountProfileAuthKeeperMetadata(retired).retirementProof;
    expect(proof).not.toBeNull();
    f.state.mode = "waiting";
    const successor = await f.service.start({ ...f.args, clientRequestId: "live-successor" });
    expect(successor.state).toBe("waiting");
    const liveBefore = getProviderAccountProfileAuthRun(harness.db, successor.runId);
    expect(liveBefore?.releasedAt).toBeNull();
    const retiredBeforeRecovery = getProviderAccountProfileAuthRun(harness.db, retired.runId);
    const boundary = f.state.requests.length;
    await f.service.recoverPage({ afterRunId: null, limit: 128 });
    const recoveryRequests = f.state.requests.slice(boundary);
    const oldAcks = recoveryRequests.filter(
      (request) =>
        request.command.type === "provider.profile.signin.retirement_ack" &&
        request.command.attemptPin.runId === retired.runId,
    );
    expect(oldAcks).toHaveLength(1);
    expect(recoveryRequests).toHaveLength(1);
    const oldCommand = oldAcks[0]?.command;
    if (oldCommand?.type !== "provider.profile.signin.retirement_ack")
      throw new Error("Expected predecessor resource acknowledgment");
    expect(oldCommand.retirementCas).toEqual(proof?.retirementCas);
    expect(getProviderAccountProfileAuthRun(harness.db, successor.runId)).toEqual(liveBefore);
    const retiredAfter = getProviderAccountProfileAuthRun(harness.db, retired.runId);
    expect(retiredAfter?.keeperRetirementProof).toBe(retired.keeperRetirementProof);
    expect(retiredAfter?.releasedAt).toBe(retired.releasedAt);
    expect(retiredAfter?.updatedAt).toBe(retiredBeforeRecovery?.updatedAt);
    expect(retiredAfter?.keeperRenewalGrant).toBe(retiredBeforeRecovery?.keeperRenewalGrant);
    const freshService = createProviderProfileSignInService(harness.deps, {
      ownerServerEpoch: epoch,
      enabled: true,
    });
    const completedBoundary = f.state.requests.length;
    await freshService.recoverPage({ afterRunId: null, limit: 128 });
    expect(f.state.requests.slice(completedBoundary)).toEqual([]);
    expect(getProviderAccountProfileAuthRun(harness.db, successor.runId)).toEqual(liveBefore);
  });
});

it("recovers a lost first private allocation after released legacy history without inventing legacy proof", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    const now = Date.now();
    harness.db.insert(providerAccountProfileAuthRuns).values({
      runId: "released-legacy-before-private-head",
      hostId: f.host.id,
      providerId: "codex",
      profileId,
      projectId: f.project.id,
      environmentId: f.environment.id,
      hostSessionId: f.session.id,
      clientRequestId: "legacy-released",
      requestHash: "b".repeat(64),
      generation: 1,
      ownerServerEpoch: epoch,
      phase: "cancelled",
      reason: "not_dispatched",
      createdAt: now,
      updatedAt: now,
      deadlineAt: now + 900_000,
      quiescentAt: now,
      finishedAt: now,
      releasedAt: now,
    }).run();
    const legacy = getProviderAccountProfileAuthRun(harness.db, "released-legacy-before-private-head");
    f.state.dropBeforeAllocation = true;
    await expect(f.service.start(f.args)).rejects.toBeDefined();
    const lost = f.load();
    expect(lost.generation).toBe(2);
    expect(lost.contextDispatchClaimedAt).not.toBeNull();
    expect(lost.keeperLeasePin).toBeNull();
    const originalContext = f.state.requests.find(
      (request) => request.command.type === "provider.profile.signin.context",
    )?.command;
    if (originalContext?.type !== "provider.profile.signin.context")
      throw new Error("Expected initial private context request");
    expect(originalContext.renewalAuthority).toBeNull();
    f.connect();
    await f.service.recoverPage({ afterRunId: null, limit: 128 });
    const closed = f.load();
    expect(closed.releasedAt).not.toBeNull();
    expect(providerAccountProfileAuthKeeperMetadata(closed).retirementProof?.evidence.kind).toBe("no-created");
    const preparation = f.state.requests.filter(
      (request) => request.command.type === "provider.profile.signin.prepare_cleanup",
    );
    expect(preparation).toHaveLength(1);
    const preparationCommand = preparation[0]?.command;
    if (preparationCommand?.type !== "provider.profile.signin.prepare_cleanup")
      throw new Error("Expected first private cleanup registration");
    expect(preparationCommand.renewalAuthority).toBeNull();
    expect(f.state.contextCreated).toBe(false);
    expect(getProviderAccountProfileAuthRun(harness.db, "released-legacy-before-private-head")).toEqual(legacy);
    expect(legacy?.keeperAttemptPin).toBeNull();
    expect(legacy?.keeperRetirementProof).toBeNull();
    const successor = await f.service.start({ ...f.args, clientRequestId: "after-legacy-recovery" });
    expect(successor.state).toBe("waiting");
    expect(successor.generation).toBe(3);
    expect(getProviderAccountProfileAuthRun(harness.db, closed.runId)?.keeperRenewalGrant).not.toBeNull();
  });
});

it("advances bounded recovery pages past failed old resource ACKs without touching the live successor", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    f.state.mode = "failed-proof";
    f.state.ackLosses = 20;
    const retiredIds: string[] = [];
    for (let index = 0; index < 3; index++) {
      const result = await f.service.start({ ...f.args, clientRequestId: `failed-ack-${index}` });
      expect(result.state).toBe("failed");
      retiredIds.push(result.runId);
    }
    f.state.mode = "waiting";
    const live = await f.service.start({ ...f.args, clientRequestId: "live-after-failed-acks" });
    const liveBefore = getProviderAccountProfileAuthRun(harness.db, live.runId);
    const boundary = f.state.requests.length;
    let cursor: string | null = null;
    for (let index = 0; index < 3; index++) {
      const page = await f.service.recoverPage({ afterRunId: cursor, limit: 1 });
      expect(page.count).toBe(1);
      expect(page.nextAfterRunId).not.toBe(cursor);
      cursor = page.nextAfterRunId;
    }
    const exhausted = await f.service.recoverPage({ afterRunId: cursor, limit: 1 });
    expect(exhausted).toEqual({ nextAfterRunId: null, count: 0 });
    const requests = f.state.requests.slice(boundary);
    expect(requests).toHaveLength(3);
    const acknowledgedIds = requests.map((request) => {
      if (request.command.type !== "provider.profile.signin.retirement_ack")
        throw new Error("Expected resource-only recovery");
      return request.command.attemptPin.runId;
    });
    expect(acknowledgedIds).toEqual([...retiredIds].sort());
    expect(getProviderAccountProfileAuthRun(harness.db, live.runId)).toEqual(liveBefore);
    f.state.ackLosses = 0;
    await f.service.recoverPage({ afterRunId: null, limit: 128 });
    const freshService = createProviderProfileSignInService(harness.deps, { ownerServerEpoch: epoch, enabled: true });
    expect(await freshService.recoverPage({ afterRunId: null, limit: 128 })).toEqual({ nextAfterRunId: null, count: 0 });
    expect(getProviderAccountProfileAuthRun(harness.db, live.runId)).toEqual(liveBefore);
  });
});
