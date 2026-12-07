import { expect, it } from "vitest";
import {
  decodeHostDaemonDaemonWsMessage,
  encodeHostDaemonDaemonWsMessage,
  hostDaemonDaemonWsMessageSchema,
  hostDaemonOnlineRpcResponseMessageSchema,
  hostDaemonCommandRegistry,
  hostDaemonOnlineRpcCommandSchema,
  hostDaemonCommandSchema,
} from "../src/index.js";

const launch = {
  pluginId: "provider-codex",
  source: { kind: "artifact", digest: "a".repeat(64), byteLength: 4096 },
  providerOptions: {},
  envPassthrough: [],
  capabilities: {
    providerInstallation: false,
    supportsServiceTier: false,
    permissionModes: ["full"],
    supportsThreadArchive: false,
    supportsThreadRename: false,
    fork: "none",
  },
};
const admission = {
  hostId: "host-a",
  hostSessionId: "session-a",
  providerId: "codex",
  profileId: "profile_12345678-1234-4123-8123-123456789abc",
  profileFingerprint: "a".repeat(64),
  runId: "run-a",
  generation: 1,
  bridgeEpoch: "12345678-1234-4123-8123-123456789abc",
  deadlineAt: 1234,
};
const attemptPinHash = "a".repeat(64);
const leasePinHash = "b".repeat(64);
const attemptPin = {
  version: 1,
  hostId: admission.hostId,
  providerId: admission.providerId,
  profileId: admission.profileId,
  runId: admission.runId,
  generation: admission.generation,
  originalOwnerServerEpoch: "00000000-0000-4000-8000-000000000001",
  originalHostSessionId: admission.hostSessionId,
  originalEnrollmentId: "test:key",
  originalDaemonIncarnation: "00000000-0000-4000-8000-000000000002",
  deadlineAt: admission.deadlineAt,
  launchDigest: "c".repeat(64),
};
const leasePin = {
  version: 1,
  attemptPinHash,
  leaseId: "00000000-0000-4000-8000-000000000003",
  keeperIncarnation: "00000000-0000-4000-8000-000000000004",
  anchorIncarnation: "00000000-0000-4000-8000-000000000005",
  workerIncarnation: "00000000-0000-4000-8000-000000000006",
};
const keeperPins = { attemptPinHash, leasePin, leasePinHash };
const currentAuthority = {
  hostId: admission.hostId,
  currentEnrollmentId: attemptPin.originalEnrollmentId,
  currentHostSessionId: admission.hostSessionId,
  currentDaemonIncarnation: attemptPin.originalDaemonIncarnation,
};
const cleanupGrant = {
  grantId: "00000000-0000-4000-8000-000000000007",
  leaseId: leasePin.leaseId,
  leasePinHash,
  originalEnrollmentId: attemptPin.originalEnrollmentId,
  ...currentAuthority,
  attemptPinHash,
  binding: null,
  expiresAt: 2000,
};
const retirementCas = {
  retirementCasId: "00000000-0000-4000-8000-000000000008",
  attemptPinHash,
  leasePinHash,
  proofRef: { kind: "no-created", id: "00000000-0000-4000-8000-000000000009" },
  evidenceDigest: "d".repeat(64),
  cleanupClaimId: cleanupGrant.grantId,
  appliedAt: 100,
};
const resource = { attemptPin, ...keeperPins, currentAuthority };

const types = [
  "provider.profile.signin.context",
  "provider.profile.signin.start",
  "provider.profile.signin.status",
  "provider.profile.signin.cancel",
  "provider.profile.signin.discover",
  "provider.profile.signin.cleanup",
  "provider.profile.signin.retirement_ack",
  "provider.profile.signin.prepare_cleanup",
] as const;

it("uses only private online RPC with no retry, event flush or environment lane", () => {
  for (const type of types) {
    const descriptor = hostDaemonCommandRegistry[type];
    expect(descriptor.transport).toBe("onlineRpc");
    expect(descriptor.retryable).toBe(false);
    expect(descriptor.flushEventsBeforeResult).toBe(false);
    expect(descriptor.envLane).toBeNull();
    const command =
      type === "provider.profile.signin.context"
        ? {
            type,
            providerId: "codex",
            profileId: admission.profileId,
            hostId: admission.hostId,
            hostSessionId: admission.hostSessionId,
            bridgeLaunch: launch,
            attemptPin,
            attemptPinHash,
            renewalAuthority: null,
            timing: { contextMs: 20000, maxNativeMs: 900000, cleanupMs: 10000 },
          }
        : type === "provider.profile.signin.discover"
          ? { type, attemptPin, attemptPinHash, currentAuthority }
          : type === "provider.profile.signin.cleanup"
            ? { type, ...resource, cleanupGrant }
            : type === "provider.profile.signin.prepare_cleanup"
              ? {
                  type,
                  attemptPin,
                  attemptPinHash,
                  renewalAuthority: null,
                  currentAuthority,
                }
              : type === "provider.profile.signin.retirement_ack"
                ? { type, ...resource, retirementCas }
                : {
                    type,
                    ...admission,
                    attemptPinHash,
                    leasePinHash,
                    bridgeLaunch: launch,
                  };
    expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toEqual(command);
    expect(hostDaemonCommandSchema.safeParse(command).success).toBe(false);
    for (const extra of [
      { cwd: "/secret" },
      { home: "/secret" },
      { contributedEnv: [] },
      { envVars: {} },
      { nativeLoginId: "secret" },
      { token: "secret" },
    ])
      expect(
        hostDaemonOnlineRpcCommandSchema.safeParse({ ...command, ...extra })
          .success,
      ).toBe(false);
    for (const key of Object.keys(command))
      expect(
        hostDaemonOnlineRpcCommandSchema.safeParse(
          Object.fromEntries(
            Object.entries(command).filter(([name]) => name !== key),
          ),
        ).success,
      ).toBe(false);
  }
});

it("wraps native context and raw views in strict keeper resource metadata", () => {
  const context =
    hostDaemonCommandRegistry["provider.profile.signin.context"].resultSchema;
  expect(
    context.parse({
      context: {
        bridgeEpoch: admission.bridgeEpoch,
        profileFingerprint: admission.profileFingerprint,
      },
      keeper: keeperPins,
    }),
  ).toEqual({
    context: {
      bridgeEpoch: admission.bridgeEpoch,
      profileFingerprint: admission.profileFingerprint,
    },
    keeper: keeperPins,
  });
  const view = {
    runId: admission.runId,
    generation: admission.generation,
    bridgeEpoch: admission.bridgeEpoch,
    profileId: admission.profileId,
    deadlineAt: admission.deadlineAt,
    state: "interrupted",
    quiescent: false,
    reason: "quiescence_unknown",
  };
  for (const type of [
    "provider.profile.signin.start",
    "provider.profile.signin.status",
    "provider.profile.signin.cancel",
  ] as const) {
    const result = {
      kind: "view",
      view,
      keeper: { ...keeperPins, bindingAck: null, retirementEvidence: null },
    };
    expect(hostDaemonCommandRegistry[type].resultSchema.parse(result)).toEqual(
      result,
    );
    for (const extra of [
      { token: "secret" },
      { loginId: "secret" },
      { error: "raw native error" },
      {
        prompt: {
          kind: "device-code",
          userCode: "secret",
          verificationUrl: "https://auth.openai.com/codex/device",
        },
      },
    ])
      expect(
        hostDaemonCommandRegistry[type].resultSchema.safeParse({
          ...result,
          view: { ...view, ...extra },
        }).success,
      ).toBe(false);
  }
});

it("round-trips an ephemeral waiting prompt only through its strict signin online response", () => {
  const message = {
    type: "host-rpc.response",
    requestId: "signin-response",
    commandType: "provider.profile.signin.status",
    ok: true,
    result: {
      kind: "view",
      keeper: { ...keeperPins, bindingAck: null, retirementEvidence: null },
      view: {
        runId: admission.runId,
        generation: admission.generation,
        bridgeEpoch: admission.bridgeEpoch,
        profileId: admission.profileId,
        deadlineAt: admission.deadlineAt,
        state: "waiting",
        quiescent: false,
        prompt: {
          kind: "device-code",
          verificationUrl: "https://auth.openai.com/codex/device",
          userCode: "SYNTHETIC-CODE",
        },
      },
    },
  };
  const encoded = encodeHostDaemonDaemonWsMessage(
    hostDaemonDaemonWsMessageSchema.parse(message),
  );
  const decoded = decodeHostDaemonDaemonWsMessage(
    JSON.parse(encoded.json),
    encoded.attachment,
  );
  expect(decoded.ok).toBe(true);
  if (!decoded.ok)
    throw new Error("Synthetic signin response failed to decode");
  expect(decoded.message).toEqual(message);
  for (const extra of [
    { token: "secret" },
    { nativeMessage: "secret" },
    { loginId: "secret" },
  ])
    expect(
      hostDaemonOnlineRpcResponseMessageSchema.safeParse({
        ...message,
        result: { ...message.result, ...extra },
      }).success,
    ).toBe(false);
});
