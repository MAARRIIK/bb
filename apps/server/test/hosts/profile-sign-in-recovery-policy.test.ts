import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { getSessionById, hostDaemonSessions, updateHost } from "@bb/db";
import {
  hostDaemonOnlineRpcCommandSchema,
  hostDaemonOnlineRpcResponseMessageSchema,
} from "@bb/host-daemon-contract";
import {
  callHostOnlineRpc,
  callHostOnlineRpcForWork,
} from "../../src/services/hosts/online-rpc.js";
import { withHostCleanup } from "../../src/services/hosts/cleanup-context.js";
import { installMachineProvider } from "../helpers/machine-provider.js";
import { setPluginMachineProviderBridge } from "../../src/services/plugins/plugin-machine-provider-registry.js";
import { seedHostSession } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import { TRANSPORT_TEST_BRIDGE_LAUNCH } from "../helpers/provider-registry.js";

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const types = [
  "provider.profile.signin.discover",
  "provider.profile.signin.cleanup",
  "provider.profile.signin.retirement_ack",
  "provider.profile.signin.prepare_cleanup",
] as const;
function fixture(
  hostId: string,
  sessionId: string,
  enrollment: string,
  incarnation: string,
) {
  const attemptPinHash = "a".repeat(64),
    leasePinHash = "b".repeat(64);
  const attemptPin = {
    version: 1,
    hostId,
    providerId: "codex",
    profileId: "profile_11111111-1111-4111-8111-111111111111",
    runId: "run_policy",
    generation: 1,
    originalOwnerServerEpoch: uuid(2),
    originalHostSessionId: sessionId,
    originalEnrollmentId: enrollment,
    originalDaemonIncarnation: incarnation,
    deadlineAt: 1000,
    launchDigest: "c".repeat(64),
  };
  const leasePin = {
    version: 1,
    attemptPinHash,
    leaseId: uuid(3),
    keeperIncarnation: uuid(4),
    anchorIncarnation: uuid(5),
    workerIncarnation: uuid(6),
  };
  const currentAuthority = {
    hostId,
    currentHostSessionId: sessionId,
    currentEnrollmentId: enrollment,
    currentDaemonIncarnation: incarnation,
  };
  const cleanupGrant = {
    grantId: uuid(7),
    leaseId: leasePin.leaseId,
    leasePinHash,
    originalEnrollmentId: enrollment,
    ...currentAuthority,
    attemptPinHash,
    binding: null,
    expiresAt: 2000,
  };
  const retirementCas = {
    retirementCasId: uuid(8),
    attemptPinHash,
    leasePinHash,
    proofRef: { kind: "no-created", id: uuid(9) },
    evidenceDigest: "d".repeat(64),
    cleanupClaimId: cleanupGrant.grantId,
    appliedAt: 100,
  };
  return {
    attemptPin,
    attemptPinHash,
    leasePin,
    leasePinHash,
    currentAuthority,
    cleanupGrant,
    retirementCas,
  };
}
function command(
  type: (typeof types)[number],
  data: ReturnType<typeof fixture>,
  authority = data.currentAuthority,
) {
  if (type === "provider.profile.signin.discover")
    return hostDaemonOnlineRpcCommandSchema.parse({
      type,
      attemptPin: data.attemptPin,
      attemptPinHash: data.attemptPinHash,
      currentAuthority: authority,
    });
  if (type === "provider.profile.signin.prepare_cleanup")
    return hostDaemonOnlineRpcCommandSchema.parse({
      type,
      attemptPin: data.attemptPin,
      attemptPinHash: data.attemptPinHash,
      renewalAuthority: null,
      currentAuthority: authority,
    });
  const resource = {
    attemptPin: data.attemptPin,
    attemptPinHash: data.attemptPinHash,
    leasePin: data.leasePin,
    leasePinHash: data.leasePinHash,
    currentAuthority: authority,
  };
  return hostDaemonOnlineRpcCommandSchema.parse(
    type === "provider.profile.signin.cleanup"
      ? {
          type,
          ...resource,
          cleanupGrant: { ...data.cleanupGrant, ...authority },
        }
      : { type, ...resource, retirementCas: data.retirementCas },
  );
}
afterEach(() => {
  vi.restoreAllMocks();
  setPluginMachineProviderBridge(undefined);
});
it.each(types)(
  "limits removing-host %s to exact live authenticated cleanup context",
  async (type) => {
    await withTestHarness(async (h) => {
      const { host, session: initial } = seedHostSession(h.deps, {
        id: "host_policy",
      });
      h.db
        .update(hostDaemonSessions)
        .set({ instanceId: uuid(1) })
        .where(eq(hostDaemonSessions.id, initial.id))
        .run();
      const session = getSessionById(h.db, { sessionId: initial.id });
      if (!session || session.credentialEnrollmentId === null)
        throw new Error("Expected current authenticated fixture session");
      const data = fixture(
        host.id,
        session.id,
        session.credentialEnrollmentId,
        session.instanceId,
      );
      const request = vi
        .spyOn(h.hub, "requestHostOnlineRpc")
        .mockImplementation(async (args) =>
          hostDaemonOnlineRpcResponseMessageSchema.parse({
            type: "host-rpc.response",
            requestId: args.message.requestId,
            commandType: args.message.command.type,
            ok: true,
            result:
              type === "provider.profile.signin.discover"
                ? { kind: "none" }
                : { kind: "uncertain" },
          }),
        );
      for (const kind of [
        "no_context",
        "wrong_context",
        "no_pin",
        "wrong_session",
        "wrong_enrollment",
        "wrong_incarnation",
        "null_enrollment",
        "expired",
        "closed",
        "destroyed",
      ]) {
        updateHost(h.db, h.hub, host.id, {
          phase: "removing",
          destroyedAt: kind === "destroyed" ? Date.now() : null,
        });
        h.db
          .update(hostDaemonSessions)
          .set({
            credentialEnrollmentId:
              kind === "null_enrollment"
                ? null
                : session.credentialEnrollmentId,
            closedAt: kind === "closed" ? Date.now() : null,
            leaseExpiresAt: Date.now() + (kind === "expired" ? -1 : 30000),
          })
          .where(eq(hostDaemonSessions.id, session.id))
          .run();
        const authority = {
          ...data.currentAuthority,
          ...(kind === "wrong_session"
            ? { currentHostSessionId: "foreign_session" }
            : {}),
          ...(kind === "wrong_enrollment"
            ? { currentEnrollmentId: "foreign:key" }
            : {}),
          ...(kind === "wrong_incarnation"
            ? { currentDaemonIncarnation: uuid(11) }
            : {}),
        };
        const call = () =>
          callHostOnlineRpc(h.deps, {
            hostId: host.id,
            ...(kind === "no_pin" ? {} : { expectedSessionId: session.id }),
            timeoutMs: 100,
            command: command(type, data, authority),
          });
        await expect(
          kind === "no_context"
            ? call()
            : withHostCleanup(
                h.deps,
                kind === "wrong_context" ? "foreign_host" : host.id,
                call,
              ),
        ).rejects.toMatchObject({ body: { code: "host_unavailable" } });
        expect(request).not.toHaveBeenCalled();
      }
      updateHost(h.db, h.hub, host.id, {
        phase: "removing",
        destroyedAt: null,
      });
      h.db
        .update(hostDaemonSessions)
        .set({
          credentialEnrollmentId: session.credentialEnrollmentId,
          closedAt: null,
          leaseExpiresAt: Date.now() + 30000,
        })
        .where(eq(hostDaemonSessions.id, session.id))
        .run();
      await expect(
        withHostCleanup(h.deps, host.id, () =>
          callHostOnlineRpc(h.deps, {
            hostId: host.id,
            expectedSessionId: session.id,
            timeoutMs: 100,
            command: command(type, data),
          }),
        ),
      ).resolves.toEqual(
        type === "provider.profile.signin.discover"
          ? { kind: "none" }
          : { kind: "uncertain" },
      );
      expect(request).toHaveBeenCalledOnce();
    });
  },
);
it("never wakes suspended hosts for recovery RPCs and never permits start/context through a cleanup exception", async () => {
  await withTestHarness(async (h) => {
    const { host, session } = seedHostSession(h.deps, {
      id: "host_recovery_policy",
    });
    const data = fixture(host.id, session.id, `test:${host.id}`, uuid(1));
    const resume = vi.fn(async () => ({ resource: { id: "resumed" } }));
    installMachineProvider({
      resume,
      suspend: async () => ({ resource: { id: "saved" } }),
    });
    updateHost(h.db, h.hub, host.id, {
      phase: "suspended",
      machineProviderId: "test-machine",
      resource: { id: "saved" },
      suspendedAt: 1,
    });
    const request = vi.spyOn(h.hub, "requestHostOnlineRpc");
    for (const type of types)
      await expect(
        withHostCleanup(h.deps, host.id, () =>
          callHostOnlineRpcForWork(h.deps, {
            hostId: host.id,
            expectedSessionId: session.id,
            timeoutMs: 100,
            command: command(type, data),
          }),
        ),
      ).rejects.toMatchObject({ body: { code: "host_unavailable" } });
    expect(resume).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    updateHost(h.db, h.hub, host.id, { phase: "removing" });
    const commands = [
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "provider.profile.signin.context",
        hostId: host.id,
        hostSessionId: session.id,
        providerId: "codex",
        profileId: data.attemptPin.profileId,
        bridgeLaunch: TRANSPORT_TEST_BRIDGE_LAUNCH,
        attemptPin: data.attemptPin,
        attemptPinHash: data.attemptPinHash,
        renewalAuthority: null,
        timing: { contextMs: 20000, maxNativeMs: 900000, cleanupMs: 10000 },
      }),
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "provider.profile.signin.start",
        hostId: host.id,
        hostSessionId: session.id,
        providerId: "codex",
        profileId: data.attemptPin.profileId,
        profileFingerprint: "c".repeat(64),
        runId: data.attemptPin.runId,
        generation: 1,
        bridgeEpoch: uuid(12),
        deadlineAt: 1000,
        bridgeLaunch: TRANSPORT_TEST_BRIDGE_LAUNCH,
        attemptPinHash: data.attemptPinHash,
        leasePinHash: data.leasePinHash,
      }),
    ];
    for (const cmd of commands)
      await expect(
        withHostCleanup(h.deps, host.id, () =>
          callHostOnlineRpc(h.deps, {
            hostId: host.id,
            expectedSessionId: session.id,
            timeoutMs: 100,
            command: cmd,
          }),
        ),
      ).rejects.toMatchObject({ body: { code: "host_unavailable" } });
    expect(request).not.toHaveBeenCalled();
  });
});
