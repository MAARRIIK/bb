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
const types = [
  "provider.profile.signin.context",
  "provider.profile.signin.start",
  "provider.profile.signin.status",
  "provider.profile.signin.cancel",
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
          }
        : { type, ...admission, bridgeLaunch: launch };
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
    for (const key of ["hostId", "hostSessionId", "bridgeLaunch"])
      expect(
        hostDaemonOnlineRpcCommandSchema.safeParse(
          Object.fromEntries(
            Object.entries(command).filter(([name]) => name !== key),
          ),
        ).success,
      ).toBe(false);
  }
});

it("limits context to epoch/fingerprint and all auth receipts to the strict shared raw view", () => {
  const context =
    hostDaemonCommandRegistry["provider.profile.signin.context"].resultSchema;
  expect(
    context.parse({
      bridgeEpoch: admission.bridgeEpoch,
      profileFingerprint: admission.profileFingerprint,
    }),
  ).toEqual({
    bridgeEpoch: admission.bridgeEpoch,
    profileFingerprint: admission.profileFingerprint,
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
    expect(hostDaemonCommandRegistry[type].resultSchema.parse(view)).toEqual(
      view,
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
          ...view,
          ...extra,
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
