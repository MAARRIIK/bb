import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  environments,
  getProviderAccountProfileAuthRun,
  hostDaemonSessions,
  providerAccountBindings,
  requestProviderAccountProfileRevocationInTransaction,
} from "@bb/db";
import type { HostDaemonOnlineRpcRequestMessage } from "@bb/host-daemon-contract";
import { createProviderProfileSignInService } from "../../src/services/providers/provider-profile-sign-in.js";
import { registerHostRpcResponder, type HostRpcHandlerResult } from "../helpers/host-rpc.js";
import { createProviderProfileSignInKeeperRpcFixture } from "../helpers/provider-profile-sign-in-keeper.js";
import { requireRegistration } from "../helpers/provider-model-catalogs.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedSession,
  seedThreadFixture,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const profileId = "profile_00000000-0000-4000-8000-000000000001";
const epoch = "00000000-0000-4000-8000-000000000002";
const bridgeEpoch = "00000000-0000-4000-8000-000000000003";
const nextEpoch = "00000000-0000-4000-8000-000000000004";
const fingerprint = "a".repeat(64);
const canary = "PRIVATE-DEVICE-PROMPT-CANARY";
const prompt = {
  kind: "device-code" as const,
  verificationUrl: "https://auth.openai.com/codex/device",
  userCode: canary,
};
type Request = HostDaemonOnlineRpcRequestMessage;
const keeper = createProviderProfileSignInKeeperRpcFixture();
type Handler = (request: Request) => HostRpcHandlerResult | Promise<HostRpcHandlerResult>;

function answer(
  request: Request,
  state: "waiting" | "awaiting_capture" | "cancelled" = "waiting",
): HostRpcHandlerResult {
  const command = request.command;
  const recovery = keeper.recovery(command);
  if (recovery !== null) return recovery;
  if (command.type === "provider.profile.signin.context")
    return keeper.context(command, { bridgeEpoch, profileFingerprint: fingerprint });
  if (command.type === "provider.account.current")
    return {
      ok: true,
      result: {
        evidenceVersion: 1,
        routeMode: "nativeDirect",
        assurance: "ephemeral-auth-owner-v1",
        profile: { kind: "registered", profileId, fingerprint },
        account: { id: "account-one", userId: "user-one" },
      },
    };
  if (
    command.type !== "provider.profile.signin.start" &&
    command.type !== "provider.profile.signin.status" &&
    command.type !== "provider.profile.signin.cancel"
  )
    throw new Error("Unexpected fake RPC");
  const tuple = {
    runId: command.runId,
    generation: command.generation,
    bridgeEpoch: command.bridgeEpoch,
    profileId: command.profileId,
    deadlineAt: command.deadlineAt,
  };
  return state === "waiting"
    ? keeper.operation(command, { ...tuple, state, quiescent: false, prompt })
    : keeper.operation(command, { ...tuple, state, quiescent: true });
}
function fixture(harness: TestAppHarness, handle: Handler = (request) => answer(request)) {
  const original = requireRegistration(harness, "codex");
  original.info = {
    ...original.info,
    maintenance: {
      ...original.info.maintenance,
      experimental_currentAccount: true,
      experimental_accountProfiles: true,
    },
  };
  const f = seedThreadFixture(harness, { thread: { providerId: "codex" } });
  harness.db
    .update(hostDaemonSessions)
    .set({ instanceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" })
    .where(eq(hostDaemonSessions.id, f.session.id))
    .run();
  seedPrimaryHost(harness.deps, f.host.id);
  const rpc = registerHostRpcResponder(harness, {
    hostId: f.host.id,
    sessionId: f.session.id,
    handle,
  });
  return {
    ...f,
    rpc,
    service: createProviderProfileSignInService(harness.deps, {
      ownerServerEpoch: epoch,
      enabled: true,
    }),
    args: {
      environmentId: f.environment.id,
      expectedHostId: f.host.id,
      providerId: "codex" as const,
      profileId,
      clientRequestId: "owner-action-1",
    },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
function row(harness: TestAppHarness, runId: string) {
  const run = getProviderAccountProfileAuthRun(harness.db, runId);
  expect(run).not.toBeNull();
  if (run === null) throw new Error("Missing run");
  return run;
}

afterEach(() => {
  keeper.reset();
  vi.restoreAllMocks();
});

describe("private owner profile sign-in service", () => {
  it.each(["enrollment", "incarnation", "lease"] as const)(
    "rejects a delayed capture identity after in-place %s drift of the enrolled host",
    async (drift) => {
      await withTestHarness(async (harness) => {
        const reached = deferred<Request>();
        const response = deferred<HostRpcHandlerResult>();
        const f = fixture(harness, (request) => {
          if (request.command.type === "provider.account.current") {
            reached.resolve(request);
            return response.promise;
          }
          return answer(request, "awaiting_capture");
        });
        const started = await f.service.start(f.args);
        const capture = f.service.capture({ runId: started.runId });
        const rejection = expect(capture).rejects.toMatchObject({
          body: { code: "provider_profile_signin_unavailable" },
        });
        const request = await reached.promise;
        const before = row(harness, started.runId);
        harness.db.update(hostDaemonSessions).set(
          drift === "enrollment" ? { credentialEnrollmentId: "replacement-key" }
            : drift === "incarnation" ? { instanceId: nextEpoch }
              : { leaseExpiresAt: Date.now() - 1 },
        ).where(eq(hostDaemonSessions.id, f.session.id)).run();
        response.resolve(answer(request));
        await rejection;
        expect(harness.db.select().from(providerAccountBindings).all()).toHaveLength(0);
        const after = row(harness, started.runId);
        expect(after).toMatchObject({
          runId: started.runId, generation: started.generation, capturedBindingId: null,
          releasedAt: null, keeperAttemptPin: before.keeperAttemptPin,
          keeperRetirementProof: before.keeperRetirementProof,
        });
        expect(f.rpc.requests.filter((r) => r.command.type === "provider.account.current")).toHaveLength(1);
        expect(f.rpc.requests.filter((r) => r.command.type === "provider.profile.signin.start")).toHaveLength(1);
      });
    },
  );
  it.each(["restart", "capture-lease-expiry"] as const)(
    "releases the proven quiescent capture orphan after %s without accepting its late identity",
    async (interruption) => {
      await withTestHarness(async (harness) => {
        let active = true;
        const reached = deferred<Request>();
        const response = deferred<HostRpcHandlerResult>();
        const f = fixture(harness, (request) => {
          if (request.command.type === "provider.account.current") {
            reached.resolve(request);
            return response.promise;
          }
          return answer(request, "awaiting_capture");
        });
        const original = createProviderProfileSignInService(harness.deps, {
          ownerServerEpoch: epoch,
          enabled: true,
          isActive: () => active,
        });
        const started = await original.start(f.args);
        const capture = original.capture({ runId: started.runId });
        const rejection = expect(capture).rejects.toMatchObject({
          body: { code: "provider_profile_signin_unavailable" },
        });
        const request = await reached.promise;
        const before = row(harness, started.runId);
        expect(before.phase).toBe("capturing");
        expect(before.keeperRetirementProof).not.toBeNull();
        if (interruption === "restart") active = false;
        else {
          if (before.captureLeaseUntil === null) throw new Error("Missing capture lease");
          vi.spyOn(Date, "now").mockReturnValue(before.captureLeaseUntil + 1);
          harness.db.update(hostDaemonSessions).set({ leaseExpiresAt: before.captureLeaseUntil + 60_000 })
            .where(eq(hostDaemonSessions.id, f.session.id)).run();
        }
        const restarted = createProviderProfileSignInService(harness.deps, {
          ownerServerEpoch: interruption === "restart" ? nextEpoch : epoch,
          enabled: true,
        });
        await restarted.quarantine();
        response.resolve(answer(request));
        await rejection;
        expect(harness.db.select().from(providerAccountBindings).all()).toHaveLength(0);
        await restarted.recoverPage({ afterRunId: null, limit: 128 });
        expect(row(harness, started.runId)).toMatchObject({
          phase: "failed",
          releasedAt: expect.any(Number),
          captureClaimToken: null,
          captureLeaseUntil: null,
          keeperRetirementProof: before.keeperRetirementProof,
        });
        expect(await restarted.start(f.args)).toMatchObject({
          runId: started.runId,
          generation: started.generation,
          state: "failed",
        });
        expect(f.rpc.requests.filter((r) => r.command.type === "provider.profile.signin.start")).toHaveLength(1);
        expect(f.rpc.requests.filter((r) => r.command.type === "provider.account.current")).toHaveLength(1);
        const successor = await restarted.start({ ...f.args, clientRequestId: "explicit-successor" });
        expect(successor.runId).not.toBe(started.runId);
        expect(successor.generation).toBe(started.generation + 1);
        const boundary = f.rpc.requests.length;
        await restarted.recoverPage({ afterRunId: null, limit: 128 });
        expect(f.rpc.requests.slice(boundary)).toEqual([]);
        expect(harness.db.select().from(providerAccountBindings).all()).toHaveLength(0);
      });
    },
  );
  it("keeps capability disabled by default before any native request", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const disabled = createProviderProfileSignInService(harness.deps, {
        ownerServerEpoch: epoch,
      });
      await expect(disabled.start(f.args)).rejects.toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      expect(f.rpc.requests).toHaveLength(0);
    });
  });
  it("rejects extra public tuple fields and an unexpected host before native admission", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      await expect(f.service.start({ ...f.args, ...{ bridgeEpoch } })).rejects.toMatchObject({
        body: { code: "invalid_request" },
      });
      await expect(
        f.service.start({ ...f.args, expectedHostId: "unexpected-host" }),
      ).rejects.toMatchObject({
        body: { code: "provider_profile_signin_conflict" },
      });
      expect(f.rpc.requests).toHaveLength(0);
      expect(
        harness.db.$client
          .prepare("SELECT COUNT(*) AS count FROM provider_account_profile_auth_runs")
          .get(),
      ).toEqual({ count: 0 });
    });
  });
  it("reserves before context, starts once and persists only metadata", async () => {
    await withTestHarness(async (harness) => {
      const logger = vi.spyOn(harness.deps.logger, "error");
      const f = fixture(harness, (request) => {
        if (request.command.type === "provider.profile.signin.context") {
          const runs = harness.db.$client
            .prepare("SELECT phase FROM provider_account_profile_auth_runs")
            .all();
          expect(runs).toEqual([{ phase: "preparing" }]);
        }
        return answer(request);
      });
      const result = await f.service.start(f.args);
      expect(result).toMatchObject({ state: "waiting", prompt });
      const stored = row(harness, result.runId);
      expect(stored).toMatchObject({
        hostSessionId: f.session.id,
        bridgeEpoch,
        profileFingerprint: fingerprint,
        generation: 1,
        phase: "waiting",
      });
      expect(JSON.stringify(stored)).not.toContain(canary);
      expect(JSON.stringify(stored)).not.toContain(prompt.verificationUrl);
      expect(JSON.stringify(logger.mock.calls)).not.toContain(canary);
      const replay = await f.service.start(f.args);
      expect(replay.runId).toBe(result.runId);
      expect(replay).not.toHaveProperty("prompt");
      expect(f.rpc.requests.map((request) => request.command.type)).toEqual([
        "provider.profile.signin.context",
        "provider.profile.signin.start",
      ]);
      logger.mockRestore();
    });
  });
  it("returns the original metadata after environment deletion and rejects a conflicting environment", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const result = await f.service.start(f.args);
      harness.db.delete(environments).where(eq(environments.id, f.environment.id)).run();
      expect(await f.service.start(f.args)).toMatchObject({
        runId: result.runId,
        state: "waiting",
      });
      await expect(
        f.service.start({ ...f.args, environmentId: "different-environment" }),
      ).rejects.toMatchObject({
        body: { code: "provider_profile_signin_conflict" },
      });
      expect(f.rpc.requests).toHaveLength(2);
    });
  });
  it("replays a preparing run while its first context is still pending", async () => {
    await withTestHarness(async (harness) => {
      const reached = deferred<Request>();
      const response = deferred<HostRpcHandlerResult>();
      const f = fixture(harness, (request) => {
        if (request.command.type === "provider.profile.signin.context") {
          reached.resolve(request);
          return response.promise;
        }
        return answer(request);
      });
      const first = f.service.start(f.args);
      const contextRequest = await reached.promise;
      const second = await f.service.start(f.args);
      expect(second.state).toBe("preparing");
      expect(f.rpc.requests).toHaveLength(1);
      response.resolve(answer(contextRequest));
      expect((await first).runId).toBe(second.runId);
      expect(f.rpc.requests).toHaveLength(2);
    });
  });
  it("obtains a lost transient prompt only with explicit exact status", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const transport = vi.spyOn(harness.hub, "requestHostOnlineRpc");
      const result = await f.service.start(f.args);
      expect(await f.service.status({ runId: result.runId })).toMatchObject({
        runId: result.runId,
        state: "waiting",
        prompt,
      });
      const first = f.rpc.requests[1]?.command;
      const status = f.rpc.requests[2]?.command;
      expect(status).toEqual({
        ...first,
        type: "provider.profile.signin.status",
      });
      expect(transport.mock.calls).toHaveLength(3);
      expect(transport.mock.calls.every(([args]) => args.expectedSessionId === f.session.id)).toBe(
        true,
      );
    });
  });
  it("suppresses a prompt after an environment moves and cancels the original host", async () => {
    await withTestHarness(async (harness) => {
      let cancellation = false;
      const f = fixture(harness, (request) =>
        answer(request, cancellation ? "cancelled" : "waiting"),
      );
      const result = await f.service.start(f.args);
      const moved = seedHostSession(harness.deps);
      harness.db
        .update(environments)
        .set({ hostId: moved.host.id })
        .where(eq(environments.id, f.environment.id))
        .run();
      const status = await f.service.status({ runId: result.runId });
      expect(status.state).toBe("uncertain");
      expect(status).not.toHaveProperty("prompt");
      cancellation = true;
      expect(await f.service.cancel({ runId: result.runId })).toMatchObject({
        state: "cancelled",
        quiescent: true,
      });
      expect(
        f.rpc.requests
          .filter((request) => request.command.type === "provider.profile.signin.cancel")
          .at(-1)?.command,
      ).toMatchObject({
        type: "provider.profile.signin.cancel",
        hostId: f.host.id,
        hostSessionId: f.session.id,
      });
      expect(row(harness, result.runId).releasedAt).not.toBeNull();
    });
  });
  it("quarantines uncertain start failure without replaying native start or leaking raw errors", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) =>
        request.command.type === "provider.profile.signin.start"
          ? {
              ok: false,
              errorCode: canary,
              errorMessage: prompt.verificationUrl + canary,
            }
          : answer(request),
      );
      await expect(f.service.start(f.args)).rejects.toMatchObject({
        body: {
          code: "provider_profile_signin_unavailable",
          message: "Profile sign-in is unavailable or requires explicit recovery",
        },
      });
      const replay = await f.service.start(f.args);
      expect(replay.state).toBe("uncertain");
      expect(row(harness, replay.runId).releasedAt).toBeNull();
      expect(
        f.rpc.requests.filter(
          (request) => request.command.type === "provider.profile.signin.start",
        ),
      ).toHaveLength(1);
      expect(JSON.stringify(replay)).not.toContain(canary);
    });
  });
  it("quarantines connection loss after start send and never dispatches that run twice", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) => {
        if (request.command.type === "provider.profile.signin.start")
          harness.hub.unregisterDaemon(request.command.hostSessionId);
        return answer(request);
      });
      await expect(f.service.start(f.args)).rejects.toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      const replay = await f.service.start(f.args);
      expect(replay.state).toBe("uncertain");
      expect(replay).not.toHaveProperty("prompt");
      expect(row(harness, replay.runId)).toMatchObject({
        releasedAt: null,
        dispatchClaimedAt: expect.any(Number),
      });
      expect(f.rpc.requests.map((request) => request.command.type)).toEqual([
        "provider.profile.signin.context",
        "provider.profile.signin.start",
      ]);
    });
  });
  it("sanitizes a malformed native prompt response instead of returning or persisting it", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) => {
        if (request.command.type === "provider.profile.signin.start")
          return keeper.operation(request.command, {
            runId: request.command.runId,
            generation: request.command.generation,
            bridgeEpoch: request.command.bridgeEpoch,
            profileId: request.command.profileId,
            deadlineAt: request.command.deadlineAt,
            state: "waiting",
            quiescent: false,
            prompt: {
              ...prompt,
              verificationUrl: "https://invalid.example/" + canary,
            },
          });
        return answer(request);
      });
      let failure: unknown;
      try {
        await f.service.start(f.args);
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      expect(JSON.stringify(failure)).not.toContain(canary);
      expect(JSON.stringify(failure)).not.toContain("invalid.example");
      const replay = await f.service.start(f.args);
      expect(replay).toMatchObject({ state: "uncertain" });
      expect(JSON.stringify(row(harness, replay.runId))).not.toContain(canary);
    });
  });
  it("rejects session replacement after context without sending native start", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) => {
        if (request.command.type === "provider.profile.signin.context")
          seedSession(harness.deps, request.command.hostId, {
            instanceId: "replacement",
          });
        return answer(request);
      });
      await expect(f.service.start(f.args)).rejects.toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      expect(f.rpc.requests).toHaveLength(1);
      const replay = await f.service.start(f.args);
      expect(replay.state).toBe("uncertain");
      expect(row(harness, replay.runId).releasedAt).toBeNull();
      expect(row(harness, replay.runId).dispatchClaimedAt).toBeNull();
    });
  });
  it("rejects tuple mismatch and retains the native writer lock", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) => {
        const result = answer(request);
        if (request.command.type === "provider.profile.signin.status")
          return keeper.operation(request.command, {
            runId: "wrong-run",
            generation: request.command.generation,
            bridgeEpoch: request.command.bridgeEpoch,
            profileId: request.command.profileId,
            deadlineAt: request.command.deadlineAt,
            state: "waiting",
            quiescent: false,
            prompt,
          });
        return result;
      });
      const result = await f.service.start(f.args);
      await expect(f.service.status({ runId: result.runId })).rejects.toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      expect(row(harness, result.runId)).toMatchObject({
        phase: "uncertain",
        releasedAt: null,
      });
    });
  });
  it("retains the lock when native identity does not match the frozen profile fingerprint", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) => {
        if (request.command.type === "provider.account.current")
          return {
            ok: true,
            result: {
              evidenceVersion: 1,
              routeMode: "nativeDirect",
              assurance: "ephemeral-auth-owner-v1",
              profile: {
                kind: "registered",
                profileId,
                fingerprint: "b".repeat(64),
              },
              account: { id: "account-one", userId: "user-one" },
            },
          };
        return answer(request, "awaiting_capture");
      });
      const result = await f.service.start(f.args);
      await expect(f.service.capture({ runId: result.runId })).rejects.toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      expect(row(harness, result.runId)).toMatchObject({
        phase: "uncertain",
        releasedAt: null,
        capturedBindingId: null,
      });
      expect(harness.db.select().from(providerAccountBindings).all()).toHaveLength(0);
    });
  });
  it("does not return a late waiting prompt after cancellation wins", async () => {
    await withTestHarness(async (harness) => {
      const reached = deferred<Request>();
      const response = deferred<HostRpcHandlerResult>();
      const f = fixture(harness, (request) => {
        if (request.command.type === "provider.profile.signin.start") {
          keeper.prepareBinding(request.command);
          reached.resolve(request);
          return response.promise;
        }
        return answer(
          request,
          request.command.type === "provider.profile.signin.cancel" ? "cancelled" : "waiting",
        );
      });
      const start = f.service.start(f.args);
      const rejection = expect(start).rejects.toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      const request = await reached.promise;
      const replay = await f.service.start(f.args);
      expect(await f.service.cancel({ runId: replay.runId })).toMatchObject({
        state: "cancelled",
      });
      response.resolve(answer(request));
      await rejection;
      expect(row(harness, replay.runId)).toMatchObject({
        phase: "cancelled",
        cancelRequestedAt: expect.any(Number),
      });
      expect(await f.service.start(f.args)).not.toHaveProperty("prompt");
    });
  });
  it("quarantines a previous server epoch and cleans the same frozen run without adopting its native owner", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const result = await f.service.start(f.args);
      const restarted = createProviderProfileSignInService(harness.deps, {
        ownerServerEpoch: nextEpoch,
        enabled: true,
      });
      expect(await restarted.quarantine()).toEqual([
        expect.objectContaining({
          runId: result.runId,
          state: "uncertain",
          reason: "server_restart",
        }),
      ]);
      expect(f.rpc.requests).toHaveLength(2);
      expect(await restarted.start(f.args)).toMatchObject({
        runId: result.runId,
        state: "uncertain",
      });
      const recovered = await restarted.status({ runId: result.runId });
      expect(recovered).toMatchObject({
        runId: result.runId,
        generation: result.generation,
        deadlineAt: result.deadlineAt,
        state: "failed",
        quiescent: true,
      });
      expect(recovered).not.toHaveProperty("prompt");
      expect(
        f.rpc.requests.filter(
          (request) => request.command.type === "provider.profile.signin.cleanup",
        ),
      ).toHaveLength(1);
      expect(
        f.rpc.requests.filter(
          (request) => request.command.type === "provider.profile.signin.context",
        ),
      ).toHaveLength(1);
      expect(
        f.rpc.requests.filter(
          (request) => request.command.type === "provider.profile.signin.start",
        ),
      ).toHaveLength(1);
    });
  });
  it("does not contact a replaced or expired host session for status", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const result = await f.service.start(f.args);
      harness.db
        .update(hostDaemonSessions)
        .set({ leaseExpiresAt: Date.now() - 1 })
        .where(eq(hostDaemonSessions.id, f.session.id))
        .run();
      await expect(f.service.status({ runId: result.runId })).rejects.toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      expect(f.rpc.requests).toHaveLength(2);
      expect(row(harness, result.runId).phase).toBe("uncertain");
    });
  });
  it("creates no binding until explicit capture and commits through the existing immutable binding creator", async () => {
    await withTestHarness(async (harness) => {
      let complete = false;
      const f = fixture(harness, (request) =>
        answer(request, complete ? "awaiting_capture" : "waiting"),
      );
      const result = await f.service.start(f.args);
      complete = true;
      expect(await f.service.status({ runId: result.runId })).toMatchObject({
        state: "awaiting_capture",
        quiescent: true,
      });
      expect(harness.db.select().from(providerAccountBindings).all()).toHaveLength(0);
      const captured = await f.service.capture({ runId: result.runId });
      expect(captured).toMatchObject({
        created: true,
        binding: { hostId: f.host.id, providerId: "codex" },
      });
      expect(row(harness, result.runId)).toMatchObject({
        phase: "captured",
        capturedBindingId: captured.binding.id,
        releasedAt: expect.any(Number),
      });
      expect(f.rpc.requests.at(-1)?.command).toMatchObject({
        type: "provider.account.current",
        accountProfile: { kind: "registered", profileId },
        contributedEnv: [],
      });
    });
  });
  it("replays a committed capture after a lost response without a new identity request", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) => answer(request, "awaiting_capture"));
      const result = await f.service.start(f.args);
      const captured = await f.service.capture({ runId: result.runId });
      const requestCount = f.rpc.requests.length;
      harness.db.delete(environments).where(eq(environments.id, f.environment.id)).run();
      f.rpc.unregister();
      const restarted = createProviderProfileSignInService(harness.deps, {
        ownerServerEpoch: nextEpoch,
        enabled: true,
      });
      expect(await restarted.capture({ runId: result.runId })).toEqual({
        binding: captured.binding,
        created: false,
      });
      expect(f.rpc.requests).toHaveLength(requestCount);
      harness.db.transaction(
        (tx) =>
          requestProviderAccountProfileRevocationInTransaction(tx, {
            hostId: f.host.id,
            providerId: "codex",
            profileId,
            now: Date.now(),
          }),
        { behavior: "immediate" },
      );
      await expect(restarted.capture({ runId: result.runId })).rejects.toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      expect(f.rpc.requests).toHaveLength(requestCount);
    });
  });
  it("does not commit identity after revoke invalidates an in-flight capture claim", async () => {
    await withTestHarness(async (harness) => {
      const reached = deferred<Request>();
      const response = deferred<HostRpcHandlerResult>();
      const f = fixture(harness, (request) => {
        if (request.command.type === "provider.account.current") {
          reached.resolve(request);
          return response.promise;
        }
        return answer(request, "awaiting_capture");
      });
      const result = await f.service.start(f.args);
      const capture = f.service.capture({ runId: result.runId });
      const rejection = expect(capture).rejects.toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      const request = await reached.promise;
      harness.db.transaction(
        (tx) =>
          requestProviderAccountProfileRevocationInTransaction(tx, {
            hostId: f.host.id,
            providerId: "codex",
            profileId,
            now: Date.now(),
          }),
        { behavior: "immediate" },
      );
      response.resolve(answer(request));
      await rejection;
      expect(harness.db.select().from(providerAccountBindings).all()).toHaveLength(0);
      expect(row(harness, result.runId)).toMatchObject({
        phase: "closing",
        captureClaimToken: null,
        releasedAt: null,
      });
    });
  });
});
