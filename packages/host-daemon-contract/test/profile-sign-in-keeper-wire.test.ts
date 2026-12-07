import { expect, it } from "vitest";
import {
  hostDaemonCommandRegistry,
  hostDaemonCommandSchema,
  hostDaemonOnlineRpcCommandSchema,
  hostDaemonOnlineRpcResponseMessageSchema,
} from "../src/index.js";

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hash = (value: string) => value.repeat(64);
const launch = {
  pluginId: "provider-codex",
  source: { kind: "artifact", digest: hash("a"), byteLength: 4096 },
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
const attemptPin = {
  version: 1,
  hostId: "host_a",
  providerId: "codex",
  profileId: "profile_12345678-1234-4123-8123-123456789abc",
  runId: "run_a",
  generation: 1,
  originalOwnerServerEpoch: uuid(1),
  originalHostSessionId: "session_a",
  originalEnrollmentId: "original:key",
  originalDaemonIncarnation: uuid(2),
  deadlineAt: 1000,
  launchDigest: hash("c"),
};
const attemptPinHash = hash("a");
const leasePinHash = hash("b");
const leasePin = {
  version: 1,
  attemptPinHash,
  leaseId: uuid(3),
  keeperIncarnation: uuid(4),
  anchorIncarnation: uuid(5),
  workerIncarnation: uuid(6),
};
const keeperPins = { attemptPinHash, leasePin, leasePinHash };
const currentAuthority = {
  hostId: attemptPin.hostId,
  currentEnrollmentId: "current:key",
  currentHostSessionId: "session_b",
  currentDaemonIncarnation: uuid(10),
};
const cleanupGrant = {
  grantId: uuid(7),
  hostId: attemptPin.hostId,
  leaseId: leasePin.leaseId,
  leasePinHash,
  originalEnrollmentId: attemptPin.originalEnrollmentId,
  currentEnrollmentId: currentAuthority.currentEnrollmentId,
  currentHostSessionId: currentAuthority.currentHostSessionId,
  currentDaemonIncarnation: currentAuthority.currentDaemonIncarnation,
  attemptPinHash,
  binding: null,
  expiresAt: 2000,
};
const decision = {
  version: 2,
  kind: "no-create-decision",
  attemptPinHash,
  leasePinHash,
  fenceDecisionId: uuid(8),
  winnerCommitDigest: hash("d"),
  winnerGrant: cleanupGrant,
  mac: hash("e"),
  operationAdmittedAt: 50,
};
const evidence = {
  version: 2,
  kind: "no-created",
  decision,
  grantId: cleanupGrant.grantId,
  currentEnrollmentId: currentAuthority.currentEnrollmentId,
  currentHostSessionId: currentAuthority.currentHostSessionId,
  currentDaemonIncarnation: currentAuthority.currentDaemonIncarnation,
  cleanupAuthorityDigest: hash("f"),
  attestedAt: 60,
  operationAdmittedAt: 50,
  mac: hash("e"),
};
const retirementCas = {
  retirementCasId: uuid(9),
  attemptPinHash,
  leasePinHash,
  proofRef: { kind: "no-created", id: decision.fenceDecisionId },
  evidenceDigest: hash("f"),
  cleanupClaimId: cleanupGrant.grantId,
  appliedAt: 70,
};
const admission = {
  hostId: attemptPin.hostId,
  hostSessionId: attemptPin.originalHostSessionId,
  providerId: attemptPin.providerId,
  profileId: attemptPin.profileId,
  profileFingerprint: hash("c"),
  runId: attemptPin.runId,
  generation: attemptPin.generation,
  bridgeEpoch: uuid(11),
  deadlineAt: attemptPin.deadlineAt,
};
const nativeView = {
  runId: admission.runId,
  generation: admission.generation,
  bridgeEpoch: admission.bridgeEpoch,
  profileId: admission.profileId,
  deadlineAt: admission.deadlineAt,
  state: "waiting",
  quiescent: false,
};
const contextCommand = {
  type: "provider.profile.signin.context",
  providerId: admission.providerId,
  profileId: admission.profileId,
  hostId: admission.hostId,
  hostSessionId: admission.hostSessionId,
  bridgeLaunch: launch,
  attemptPin,
  attemptPinHash,
  renewalAuthority: null,
  timing: { contextMs: 20000, maxNativeMs: 900000, cleanupMs: 10000 },
};
const retirement = {
  kind: "retirement",
  view: null,
  keeper: { ...keeperPins, bindingAck: null, retirementEvidence: evidence },
};
const resource = { ...keeperPins, attemptPin, currentAuthority };
function response(commandType: string, result: unknown) {
  return hostDaemonOnlineRpcResponseMessageSchema.safeParse({
    type: "host-rpc.response",
    requestId: "synthetic-wire-request",
    commandType,
    ok: true,
    result,
  });
}

it("requires a frozen full attempt and timing on the existing context API instead of accepting host/session alone", () => {
  const oldContext = Object.fromEntries(
    Object.entries(contextCommand).filter(
      ([key]) =>
        ![
          "attemptPin",
          "attemptPinHash",
          "renewalAuthority",
          "timing",
        ].includes(key),
    ),
  );
  expect(hostDaemonOnlineRpcCommandSchema.safeParse(oldContext).success).toBe(
    false,
  );
  expect(hostDaemonOnlineRpcCommandSchema.parse(contextCommand)).toEqual(
    contextCommand,
  );
  for (const extra of [
    { token: "secret" },
    { capability: "secret" },
    { socketPath: "/private" },
    { pid: 123 },
  ])
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...contextCommand,
        ...extra,
      }).success,
    ).toBe(false);
  expect(
    hostDaemonOnlineRpcCommandSchema.safeParse({
      ...contextCommand,
      hostSessionId: "other_session",
    }).success,
  ).toBe(false);
});
it("requires both exact attempt and lease references on existing native admission operations", () => {
  for (const type of [
    "provider.profile.signin.start",
    "provider.profile.signin.status",
    "provider.profile.signin.cancel",
  ] as const) {
    const old = { type, ...admission, bridgeLaunch: launch };
    expect(hostDaemonOnlineRpcCommandSchema.safeParse(old).success).toBe(false);
    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        ...old,
        attemptPinHash,
        leasePinHash,
      }),
    ).toEqual({ ...old, attemptPinHash, leasePinHash });
  }
});
it("carries native context separately from exact keeper resource metadata", () => {
  const value = {
    context: {
      bridgeEpoch: admission.bridgeEpoch,
      profileFingerprint: admission.profileFingerprint,
    },
    keeper: keeperPins,
  };
  expect(
    hostDaemonCommandRegistry[
      "provider.profile.signin.context"
    ].resultSchema.parse(value),
  ).toEqual(value);
  expect(
    hostDaemonCommandRegistry[
      "provider.profile.signin.context"
    ].resultSchema.safeParse(value.context).success,
  ).toBe(false);
  expect(
    hostDaemonCommandRegistry[
      "provider.profile.signin.context"
    ].resultSchema.safeParse({
      ...value,
      keeper: {
        ...keeperPins,
        leasePin: { ...leasePin, attemptPinHash: hash("f") },
      },
    }).success,
  ).toBe(false);
});
it("permits explicit proof-only cancellation before native binding without inventing a native cancelled view", () => {
  const parser =
    hostDaemonCommandRegistry["provider.profile.signin.cancel"].resultSchema;
  expect(parser.parse(retirement)).toEqual(retirement);
  expect(
    parser.safeParse({
      ...retirement,
      keeper: { ...retirement.keeper, retirementEvidence: null },
    }).success,
  ).toBe(false);
  expect(
    parser.safeParse({
      ...retirement,
      view: { ...nativeView, state: "cancelled", quiescent: true },
    }).success,
  ).toBe(false);
  expect(
    parser.safeParse({
      kind: "view",
      view: nativeView,
      keeper: { ...keeperPins, bindingAck: null, retirementEvidence: null },
    }).success,
  ).toBe(true);
  expect(
    parser.safeParse({
      kind: "view",
      view: { ...nativeView, state: "cancelled", quiescent: true },
      keeper: retirement.keeper,
    }).success,
  ).toBe(false);
});
it("rejects foreign binding acknowledgement or retirement resource membership", () => {
  const parser =
    hostDaemonCommandRegistry["provider.profile.signin.status"].resultSchema;
  const bindingAck = {
    attemptPinHash,
    leasePinHash,
    ack: {
      kind: "bound-deadline",
      leaseId: leasePin.leaseId,
      anchorIncarnation: leasePin.anchorIncarnation,
      workerIncarnation: leasePin.workerIncarnation,
      digest: hash("d"),
      deadlineAt: admission.deadlineAt,
    },
  };
  const value = {
    kind: "view",
    view: nativeView,
    keeper: { ...keeperPins, bindingAck, retirementEvidence: null },
  };
  expect(parser.safeParse(value).success).toBe(true);
  expect(
    parser.safeParse({
      ...value,
      keeper: {
        ...value.keeper,
        bindingAck: { ...bindingAck, leasePinHash: hash("f") },
      },
    }).success,
  ).toBe(false);
  expect(
    parser.safeParse({
      ...retirement,
      keeper: {
        ...retirement.keeper,
        retirementEvidence: {
          ...evidence,
          decision: {
            ...decision,
            leasePinHash: hash("f"),
            winnerGrant: { ...cleanupGrant, leasePinHash: hash("f") },
          },
        },
      },
    }).success,
  ).toBe(false);
});
it("exposes discovery as bounded metadata states with no native evidence or release authority", () => {
  const type = "provider.profile.signin.discover";
  const command = { type, attemptPin, attemptPinHash, currentAuthority };
  expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toEqual(command);
  expect(
    response(type, { kind: "found", keeper: { ...keeperPins, binding: null } })
      .success,
  ).toBe(false);
  for (const result of [
    { kind: "none" },
    { kind: "ambiguous" },
    {
      kind: "found",
      keeper: { ...keeperPins, bindingObservation: { kind: "uncertain" } },
    },
  ])
    expect(response(type, result).success).toBe(true);
  expect(
    response(type, {
      kind: "found",
      keeper: {
        ...keeperPins,
        bindingObservation: { kind: "observed", binding: null },
      },
    }).success,
  ).toBe(true);
  expect(
    response(type, {
      kind: "found",
      keeper: {
        ...keeperPins,
        bindingObservation: { kind: "uncertain", binding: null },
      },
    }).success,
  ).toBe(false);
  expect(
    response(type, {
      kind: "found",
      keeper: { ...keeperPins, bindingObservation: { kind: "observed" } },
    }).success,
  ).toBe(false);
  const persistedBinding = {
    ownerServerEpoch: attemptPin.originalOwnerServerEpoch,
    runId: attemptPin.runId,
    generation: attemptPin.generation,
    bridgeEpoch: admission.bridgeEpoch,
    deadlineAt: attemptPin.deadlineAt,
  };
  expect(
    response(type, {
      kind: "found",
      keeper: {
        ...keeperPins,
        bindingObservation: { kind: "observed", binding: persistedBinding },
      },
    }).success,
  ).toBe(true);
  expect(
    response(type, {
      kind: "found",
      keeper: {
        ...keeperPins,
        bindingObservation: { kind: "observed", binding: persistedBinding },
        bindingAck: null,
      },
    }).success,
  ).toBe(false);
  expect(
    response(type, {
      kind: "found",
      keeper: {
        ...keeperPins,
        bindingObservation: { kind: "uncertain" },
        retirementEvidence: evidence,
      },
    }).success,
  ).toBe(false);
  expect(
    response(type, {
      kind: "found",
      keeper: {
        ...keeperPins,
        bindingObservation: { kind: "uncertain" },
        pid: 1,
        socketPath: "/private",
        capability: "secret",
      },
    }).success,
  ).toBe(false);
});
it("requires full resource pins, expected current authority and cleanup grant without native admission", () => {
  const type = "provider.profile.signin.cleanup";
  const command = { type, ...resource, cleanupGrant };
  expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toEqual(command);
  expect(
    hostDaemonOnlineRpcCommandSchema.safeParse({
      ...command,
      currentAuthority: {
        ...currentAuthority,
        currentEnrollmentId: "foreign:key",
      },
    }).success,
  ).toBe(false);
  expect(
    hostDaemonOnlineRpcCommandSchema.safeParse({
      ...command,
      cleanupGrant: { ...cleanupGrant, leasePinHash: hash("f") },
    }).success,
  ).toBe(false);
  expect(response(type, retirement).success).toBe(true);
  expect(response(type, { kind: "uncertain" }).success).toBe(true);
  expect(
    response(type, {
      kind: "view",
      view: nativeView,
      keeper: retirement.keeper,
    }).success,
  ).toBe(false);
});
it("acknowledges only pinned resource CAS metadata and permits uncertainty after restart", () => {
  const type = "provider.profile.signin.retirement_ack";
  const command = { type, ...resource, retirementCas };
  expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toEqual(command);
  expect(
    hostDaemonOnlineRpcCommandSchema.safeParse({
      ...command,
      retirementCas: { ...retirementCas, attemptPinHash: hash("f") },
    }).success,
  ).toBe(false);
  expect(
    hostDaemonOnlineRpcCommandSchema.safeParse({ ...command, admission })
      .success,
  ).toBe(false);
  expect(
    response(type, {
      acknowledged: true,
      attemptPinHash,
      leasePinHash,
      retirementCasId: retirementCas.retirementCasId,
    }).success,
  ).toBe(true);
  expect(response(type, { kind: "uncertain" }).success).toBe(true);
  expect(
    response(type, {
      acknowledged: true,
      attemptPinHash,
      leasePinHash,
      retirementCasId: retirementCas.retirementCasId,
      retirementEvidence: evidence,
    }).success,
  ).toBe(false);
});
it("keeps all private operations outside the settled command journal", () => {
  const commands = [
    contextCommand,
    ...["start", "status", "cancel"].map((name) => ({
      type: `provider.profile.signin.${name}`,
      ...admission,
      attemptPinHash,
      leasePinHash,
      bridgeLaunch: launch,
    })),
    {
      type: "provider.profile.signin.discover",
      attemptPin,
      attemptPinHash,
      currentAuthority,
    },
    { type: "provider.profile.signin.cleanup", ...resource, cleanupGrant },
    {
      type: "provider.profile.signin.retirement_ack",
      ...resource,
      retirementCas,
    },
  ];
  for (const command of commands) {
    expect(hostDaemonOnlineRpcCommandSchema.safeParse(command).success).toBe(
      true,
    );
    expect(hostDaemonCommandSchema.safeParse(command).success).toBe(false);
  }
});

it("rejects disagreement between native view, actual ACK deadline and native retirement binding", () => {
  const parser =
    hostDaemonCommandRegistry["provider.profile.signin.cancel"].resultSchema;
  const binding = {
    ownerServerEpoch: attemptPin.originalOwnerServerEpoch,
    runId: admission.runId,
    generation: admission.generation,
    bridgeEpoch: admission.bridgeEpoch,
    deadlineAt: admission.deadlineAt,
  };
  const bindingAck = {
    attemptPinHash,
    leasePinHash,
    ack: {
      kind: "bound-deadline",
      leaseId: leasePin.leaseId,
      anchorIncarnation: leasePin.anchorIncarnation,
      workerIncarnation: leasePin.workerIncarnation,
      digest: hash("d"),
      deadlineAt: admission.deadlineAt,
    },
  };
  const nativeEvidence = {
    kind: "native-retired",
    leaseId: leasePin.leaseId,
    keeperIncarnation: leasePin.keeperIncarnation,
    anchorIncarnation: leasePin.anchorIncarnation,
    workerIncarnation: leasePin.workerIncarnation,
    attemptPinHash,
    binding,
    terminalProofId: uuid(20),
    retiredAt: 80,
    source: "owner-ipc",
    cleanupGrantId: null,
    cleanupAuthorityDigest: null,
  };
  const value = {
    kind: "view",
    view: { ...nativeView, state: "cancelled", quiescent: true },
    keeper: { ...keeperPins, bindingAck, retirementEvidence: nativeEvidence },
  };
  expect(parser.safeParse(value).success).toBe(true);
  for (const changed of [
    { runId: "foreign_run" },
    { generation: 2 },
    { bridgeEpoch: uuid(21) },
    { deadlineAt: admission.deadlineAt + 1 },
  ])
    expect(
      parser.safeParse({ ...value, view: { ...value.view, ...changed } })
        .success,
    ).toBe(false);
  const wrongAck = {
    ...bindingAck,
    ack: { ...bindingAck.ack, deadlineAt: admission.deadlineAt + 1 },
  };
  expect(
    parser.safeParse({
      kind: "view",
      view: nativeView,
      keeper: { ...keeperPins, bindingAck: wrongAck, retirementEvidence: null },
    }).success,
  ).toBe(false);
  expect(
    parser.safeParse({
      kind: "retirement",
      view: null,
      keeper: {
        ...keeperPins,
        bindingAck: wrongAck,
        retirementEvidence: nativeEvidence,
      },
    }).success,
  ).toBe(false);
});

it("rejects no-created evidence combined with a nonnull actual binding ACK", () => {
  const parser =
    hostDaemonCommandRegistry["provider.profile.signin.cancel"].resultSchema;
  expect(parser.safeParse(retirement).success).toBe(true);
  const bindingAck = {
    attemptPinHash,
    leasePinHash,
    ack: {
      kind: "bound-deadline",
      leaseId: leasePin.leaseId,
      anchorIncarnation: leasePin.anchorIncarnation,
      workerIncarnation: leasePin.workerIncarnation,
      digest: hash("d"),
      deadlineAt: admission.deadlineAt,
    },
  };
  expect(
    parser.safeParse({
      ...retirement,
      keeper: { ...retirement.keeper, bindingAck },
    }).success,
  ).toBe(false);
});

it("prepares cleanup with required original renewal history and fresh independent current authority, without native inputs", () => {
  const type = "provider.profile.signin.prepare_cleanup";
  const first = {
    type,
    attemptPin,
    attemptPinHash,
    renewalAuthority: null,
    currentAuthority,
  };
  expect(hostDaemonOnlineRpcCommandSchema.parse(first)).toEqual(first);
  for (const missing of [
    "attemptPin",
    "attemptPinHash",
    "renewalAuthority",
    "currentAuthority",
  ])
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse(
        Object.fromEntries(
          Object.entries(first).filter(([key]) => key !== missing),
        ),
      ).success,
    ).toBe(false);
  for (const extra of [
    { bridgeLaunch: launch },
    { leasePin },
    { timing: { contextMs: 20000, maxNativeMs: 900000, cleanupMs: 10000 } },
    { deadlineAt: 99999 },
    { pid: 1 },
    { socketPath: "/private" },
    { capability: "secret" },
    { env: { TOKEN: "secret" } },
  ])
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({ ...first, ...extra })
        .success,
    ).toBe(false);
  expect(hostDaemonCommandSchema.safeParse(first).success).toBe(false);
  const oldTarget = {
    ...attemptPin,
    runId: "successor_b",
    generation: 2,
    originalEnrollmentId: "old-target:key",
    originalHostSessionId: "old_target_session",
    originalDaemonIncarnation: uuid(30),
  };
  const nextAttemptPinHash = hash("c");
  const originalGrant = {
    version: 1,
    renewalId: uuid(31),
    hostId: attemptPin.hostId,
    providerId: attemptPin.providerId,
    profileId: attemptPin.profileId,
    previousAttemptPinHash: attemptPinHash,
    previousLeaseId: leasePin.leaseId,
    previousProof: {
      kind: "no-created",
      id: decision.fenceDecisionId,
      retirementCasId: retirementCas.retirementCasId,
    },
    nextAttemptPinHash,
    currentEnrollmentId: oldTarget.originalEnrollmentId,
    currentHostSessionId: oldTarget.originalHostSessionId,
    currentDaemonIncarnation: oldTarget.originalDaemonIncarnation,
    expiresAt: 1,
  };
  const renewalAuthority = {
    grant: originalGrant,
    previousProof: evidence,
    retirementCas,
  };
  const historical = {
    type,
    attemptPin: oldTarget,
    attemptPinHash: nextAttemptPinHash,
    renewalAuthority,
    currentAuthority,
  };
  expect(hostDaemonOnlineRpcCommandSchema.parse(historical)).toEqual(
    historical,
  );
  expect(
    hostDaemonOnlineRpcCommandSchema.safeParse({
      ...historical,
      renewalAuthority: {
        ...renewalAuthority,
        grant: {
          ...originalGrant,
          currentEnrollmentId: currentAuthority.currentEnrollmentId,
        },
      },
    }).success,
  ).toBe(false);
  expect(
    hostDaemonOnlineRpcCommandSchema.safeParse({
      ...historical,
      attemptPinHash: hash("f"),
    }).success,
  ).toBe(false);
  const prepared = {
    kind: "prepared-cleanup",
    ...keeperPins,
    bindingObservation: { kind: "observed", binding: null },
  };
  expect(response(type, prepared).success).toBe(true);
  expect(
    response(type, { ...prepared, bindingObservation: { kind: "uncertain" } })
      .success,
  ).toBe(true);
  expect(response(type, { kind: "uncertain" }).success).toBe(true);
  for (const extra of [
    { retirementEvidence: evidence },
    { bindingAck: null },
    { quiescent: true },
    { released: true },
    { keeper: keeperPins },
  ])
    expect(response(type, { ...prepared, ...extra }).success).toBe(false);
  expect(response(type, { kind: "uncertain", ...keeperPins }).success).toBe(
    false,
  );
});
