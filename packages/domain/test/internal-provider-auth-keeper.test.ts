import { createHash, createHmac } from "node:crypto";
import { expect, it } from "vitest";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS as domains,
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperLeasePinSchema,
  internalProviderAuthKeeperRunBindingSchema,
  internalProviderAuthKeeperNativeAdmissionSchema,
  internalProviderAuthKeeperBindingAckSchema,
  internalProviderAuthKeeperBindingObservationSchema,
  internalProviderAuthKeeperCleanupPreparationResultSchema,
  internalProviderAuthKeeperNoCreateFencePayloadSchema,
  internalProviderAuthKeeperNoCreateDecisionSchema,
  internalProviderAuthKeeperNativeRetirementEvidenceSchema,
  internalProviderAuthKeeperNoCreatedEvidenceSchema,
  internalProviderAuthKeeperRetirementEvidenceSchema,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperBindingHashInput,
  internalProviderAuthKeeperProofFactHashInput,
} from "../src/internal-provider-auth-keeper.js";
const vectors = {
  attempt: {
    version: 1,
    hostId: "host_fixture",
    providerId: "codex",
    profileId: "profile_11111111-1111-4111-8111-111111111111",
    runId: "run_fixture",
    generation: 7,
    originalOwnerServerEpoch: "22222222-2222-4222-8222-222222222222",
    originalHostSessionId: "session_fixture",
    originalEnrollmentId: "original_32char_credential",
    originalDaemonIncarnation: "33333333-3333-4333-8333-333333333333",
    deadlineAt: 2000000,
    launchDigest:
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  },
  attemptInput:
    '["m2b-auth-attempt-v1",{"deadlineAt":2000000,"generation":7,"hostId":"host_fixture","launchDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalDaemonIncarnation":"33333333-3333-4333-8333-333333333333","originalEnrollmentId":"original_32char_credential","originalHostSessionId":"session_fixture","originalOwnerServerEpoch":"22222222-2222-4222-8222-222222222222","profileId":"profile_11111111-1111-4111-8111-111111111111","providerId":"codex","runId":"run_fixture","version":1}]',
  attemptSha256:
    "1b45b774da42a260b5332ef7e19be16795c13cbca39ff1ca6318d38b07b34516",
  leasePin: {
    version: 1,
    attemptPinHash:
      "1b45b774da42a260b5332ef7e19be16795c13cbca39ff1ca6318d38b07b34516",
    leaseId: "44444444-4444-4444-8444-444444444444",
    keeperIncarnation: "55555555-5555-4555-8555-555555555555",
    anchorIncarnation: "66666666-6666-4666-8666-666666666666",
    workerIncarnation: "11111111-1111-4111-8111-111111111111",
  },
  leaseInput:
    '["m2b-keeper-lease-pin-v2",{"anchorIncarnation":"66666666-6666-4666-8666-666666666666","attemptPinHash":"1b45b774da42a260b5332ef7e19be16795c13cbca39ff1ca6318d38b07b34516","keeperIncarnation":"55555555-5555-4555-8555-555555555555","leaseId":"44444444-4444-4444-8444-444444444444","version":1,"workerIncarnation":"11111111-1111-4111-8111-111111111111"}]',
  leaseSha256:
    "74e8df7c1a1c5bda895c4a54fdab8bb0c8f14c67998626edf8d33f731521c34c",
  binding: {
    ownerServerEpoch: "22222222-2222-4222-8222-222222222222",
    runId: "run_fixture",
    generation: 7,
    bridgeEpoch: "33333333-3333-4333-8333-333333333333",
    deadlineAt: 2000000,
  },
  admission: {
    hostId: "host_fixture",
    hostSessionId: "session_fixture",
    providerId: "codex",
    profileId: "profile_11111111-1111-4111-8111-111111111111",
    profileFingerprint:
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    runId: "run_fixture",
    generation: 7,
    bridgeEpoch: "33333333-3333-4333-8333-333333333333",
    deadlineAt: 2000000,
  },
  bindingInput:
    '["bb-auth-keeper-deadline-v1",{"ownerServerEpoch":"22222222-2222-4222-8222-222222222222","runId":"run_fixture","generation":7,"bridgeEpoch":"33333333-3333-4333-8333-333333333333","deadlineAt":2000000},{"hostId":"host_fixture","hostSessionId":"session_fixture","providerId":"codex","profileId":"profile_11111111-1111-4111-8111-111111111111","profileFingerprint":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","runId":"run_fixture","generation":7,"bridgeEpoch":"33333333-3333-4333-8333-333333333333","deadlineAt":2000000}]',
  bindingSha256:
    "83ea178c678b76462bea4bed70996f15c20e2220b3c27f48ee1335453e679a1b",
  grant: {
    grantId: "11111111-1111-4111-8111-111111111111",
    hostId: "host_fixture",
    leaseId: "44444444-4444-4444-8444-444444444444",
    leasePinHash:
      "74e8df7c1a1c5bda895c4a54fdab8bb0c8f14c67998626edf8d33f731521c34c",
    originalEnrollmentId: "original_32char_credential",
    currentEnrollmentId: "current_32char_credential",
    currentHostSessionId: "session_current",
    currentDaemonIncarnation: "22222222-2222-4222-8222-222222222222",
    attemptPinHash:
      "1b45b774da42a260b5332ef7e19be16795c13cbca39ff1ca6318d38b07b34516",
    binding: null,
    expiresAt: 1100000,
  },
  payload: {
    version: 2,
    kind: "no-create",
    attemptPinHash:
      "1b45b774da42a260b5332ef7e19be16795c13cbca39ff1ca6318d38b07b34516",
    leasePinHash:
      "74e8df7c1a1c5bda895c4a54fdab8bb0c8f14c67998626edf8d33f731521c34c",
    fenceDecisionId: "33333333-3333-4333-8333-333333333333",
    winnerGrant: {
      grantId: "11111111-1111-4111-8111-111111111111",
      hostId: "host_fixture",
      leaseId: "44444444-4444-4444-8444-444444444444",
      leasePinHash:
        "74e8df7c1a1c5bda895c4a54fdab8bb0c8f14c67998626edf8d33f731521c34c",
      originalEnrollmentId: "original_32char_credential",
      currentEnrollmentId: "current_32char_credential",
      currentHostSessionId: "session_current",
      currentDaemonIncarnation: "22222222-2222-4222-8222-222222222222",
      attemptPinHash:
        "1b45b774da42a260b5332ef7e19be16795c13cbca39ff1ca6318d38b07b34516",
      binding: null,
      expiresAt: 1100000,
    },
    operationAdmittedAt: 1000000,
  },
  fenceInput:
    '["m2b-no-create-fence-v2",{"attemptPinHash":"1b45b774da42a260b5332ef7e19be16795c13cbca39ff1ca6318d38b07b34516","fenceDecisionId":"33333333-3333-4333-8333-333333333333","kind":"no-create","leasePinHash":"74e8df7c1a1c5bda895c4a54fdab8bb0c8f14c67998626edf8d33f731521c34c","operationAdmittedAt":1000000,"version":2,"winnerGrant":{"attemptPinHash":"1b45b774da42a260b5332ef7e19be16795c13cbca39ff1ca6318d38b07b34516","binding":null,"currentDaemonIncarnation":"22222222-2222-4222-8222-222222222222","currentEnrollmentId":"current_32char_credential","currentHostSessionId":"session_current","expiresAt":1100000,"grantId":"11111111-1111-4111-8111-111111111111","hostId":"host_fixture","leaseId":"44444444-4444-4444-8444-444444444444","leasePinHash":"74e8df7c1a1c5bda895c4a54fdab8bb0c8f14c67998626edf8d33f731521c34c","originalEnrollmentId":"original_32char_credential"}}]',
  fenceSha256:
    "4339226377a8e59057c7b24bfd8025eb66e92f50248aeaf32444e7ef715cfffc",
  decisionMacInput:
    '["m2b-no-create-decision-v2",{"payload":{"attemptPinHash":"1b45b774da42a260b5332ef7e19be16795c13cbca39ff1ca6318d38b07b34516","fenceDecisionId":"33333333-3333-4333-8333-333333333333","kind":"no-create","leasePinHash":"74e8df7c1a1c5bda895c4a54fdab8bb0c8f14c67998626edf8d33f731521c34c","operationAdmittedAt":1000000,"version":2,"winnerGrant":{"attemptPinHash":"1b45b774da42a260b5332ef7e19be16795c13cbca39ff1ca6318d38b07b34516","binding":null,"currentDaemonIncarnation":"22222222-2222-4222-8222-222222222222","currentEnrollmentId":"current_32char_credential","currentHostSessionId":"session_current","expiresAt":1100000,"grantId":"11111111-1111-4111-8111-111111111111","hostId":"host_fixture","leaseId":"44444444-4444-4444-8444-444444444444","leasePinHash":"74e8df7c1a1c5bda895c4a54fdab8bb0c8f14c67998626edf8d33f731521c34c","originalEnrollmentId":"original_32char_credential"}},"winnerCommitDigest":"4339226377a8e59057c7b24bfd8025eb66e92f50248aeaf32444e7ef715cfffc"}]',
  decisionMac:
    "6133a5eab9796fb74f6c57179d7028aeb74f7b29f7dace34e3d3ca356c521432",
};
const sha = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
it("canonicalizes actual wire absence, finite numbers and array positions without losing meaningful values", () => {
  const sparse = [];
  sparse.length = 2;
  sparse[1] = "last";
  expect(
    internalProviderAuthKeeperCanonicalJson({
      z: undefined,
      b: [undefined, 0.5, null],
      a: sparse,
    }),
  ).toBe('{"a":[null,"last"],"b":[null,0.5,null]}');
  for (const value of [NaN, Infinity, () => undefined, new Date()])
    expect(() => internalProviderAuthKeeperCanonicalJson(value)).toThrow();
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  expect(() => internalProviderAuthKeeperCanonicalJson(cyclic)).toThrow();
  expect(internalProviderAuthKeeperCanonicalJson({ b: 2, a: 1 })).toBe(
    internalProviderAuthKeeperCanonicalJson({ a: 1, b: 2 }),
  );
});
it("matches independent exact attempt and stable lease pin SHA256 vectors", () => {
  const attempt = internalProviderAuthKeeperAttemptPinSchema.parse(
    vectors.attempt,
  );
  const lease = internalProviderAuthKeeperLeasePinSchema.parse(
    vectors.leasePin,
  );
  expect(internalProviderAuthKeeperHashInput(domains.attempt, attempt)).toBe(
    vectors.attemptInput,
  );
  expect(sha(vectors.attemptInput)).toBe(vectors.attemptSha256);
  expect(internalProviderAuthKeeperHashInput(domains.leasePin, lease)).toBe(
    vectors.leaseInput,
  );
  expect(sha(vectors.leaseInput)).toBe(vectors.leaseSha256);
  expect(
    sha(
      internalProviderAuthKeeperHashInput(domains.attempt, {
        ...attempt,
        originalHostSessionId: "different_session",
      }),
    ),
  ).not.toBe(vectors.attemptSha256);
});
it("preserves existing native binding ACK hash byte order independently of caller insertion order", () => {
  const binding = internalProviderAuthKeeperRunBindingSchema.parse(
    Object.fromEntries(Object.entries(vectors.binding).reverse()),
  );
  const admission = internalProviderAuthKeeperNativeAdmissionSchema.parse(
    Object.fromEntries(Object.entries(vectors.admission).reverse()),
  );
  expect(internalProviderAuthKeeperBindingHashInput(binding, admission)).toBe(
    vectors.bindingInput,
  );
  expect(
    sha(internalProviderAuthKeeperBindingHashInput(binding, admission)),
  ).toBe(vectors.bindingSha256);
});
it("seals a noncircular complete no-create payload with independent digest and HMAC vectors", () => {
  const payload = internalProviderAuthKeeperNoCreateFencePayloadSchema.parse(
    vectors.payload,
  );
  const fence = internalProviderAuthKeeperHashInput(
    domains.noCreateFence,
    payload,
  );
  expect(fence).toBe(vectors.fenceInput);
  expect(sha(fence)).toBe(vectors.fenceSha256);
  const macInput = internalProviderAuthKeeperHashInput(
    domains.noCreateDecision,
    { payload, winnerCommitDigest: sha(fence) },
  );
  expect(macInput).toBe(vectors.decisionMacInput);
  expect(
    createHmac("sha256", Buffer.from("1".repeat(64), "hex"))
      .update(macInput, "utf8")
      .digest("hex"),
  ).toBe(vectors.decisionMac);
});
it("keeps native immutable proof facts stable across transport and fresh cleanup authority", () => {
  const lease = vectors.leasePin;
  const native = internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse(
    {
      kind: "native-retired",
      leaseId: lease.leaseId,
      keeperIncarnation: lease.keeperIncarnation,
      anchorIncarnation: lease.anchorIncarnation,
      workerIncarnation: lease.workerIncarnation,
      attemptPinHash: lease.attemptPinHash,
      binding: null,
      terminalProofId: vectors.grant.grantId,
      retiredAt: 1000010,
      source: "owner-ipc",
      cleanupGrantId: null,
      cleanupAuthorityDigest: null,
    },
  );
  const cleanup =
    internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse({
      ...native,
      source: "cleanup-uds",
      cleanupGrantId: vectors.payload.fenceDecisionId,
      cleanupAuthorityDigest: "c".repeat(64),
    });
  expect(internalProviderAuthKeeperProofFactHashInput(native)).toBe(
    internalProviderAuthKeeperProofFactHashInput(cleanup),
  );
  expect(
    internalProviderAuthKeeperProofFactHashInput({
      ...native,
      retiredAt: 1000011,
    }),
  ).not.toBe(internalProviderAuthKeeperProofFactHashInput(native));
  expect(
    internalProviderAuthKeeperNativeRetirementEvidenceSchema.safeParse({
      ...native,
      source: "cleanup-uds",
    }).success,
  ).toBe(false);
});
it("keeps the complete no-created decision stable across fresh attestations without proof-id-only collapse", () => {
  const payload = vectors.payload;
  const decision = internalProviderAuthKeeperNoCreateDecisionSchema.parse({
    ...payload,
    kind: "no-create-decision",
    winnerCommitDigest: vectors.fenceSha256,
    mac: vectors.decisionMac,
  });
  const evidence = internalProviderAuthKeeperNoCreatedEvidenceSchema.parse({
    version: 2,
    kind: "no-created",
    decision,
    grantId: vectors.grant.grantId,
    currentEnrollmentId: "current_enrollment",
    currentHostSessionId: "current_session",
    currentDaemonIncarnation: vectors.grant.currentDaemonIncarnation,
    cleanupAuthorityDigest: "d".repeat(64),
    attestedAt: 1200000,
    operationAdmittedAt: 1199999,
    mac: "e".repeat(64),
  });
  const fresh = internalProviderAuthKeeperNoCreatedEvidenceSchema.parse({
    ...evidence,
    grantId: decision.fenceDecisionId,
    currentHostSessionId: "new_session",
    operationAdmittedAt: 1300000,
    attestedAt: 1300001,
    mac: "f".repeat(64),
  });
  expect(internalProviderAuthKeeperProofFactHashInput(evidence)).toBe(
    internalProviderAuthKeeperProofFactHashInput(fresh),
  );
  expect(
    internalProviderAuthKeeperProofFactHashInput({
      ...evidence,
      decision: { ...decision, winnerCommitDigest: "f".repeat(64) },
    }),
  ).not.toBe(internalProviderAuthKeeperProofFactHashInput(evidence));
  expect(
    internalProviderAuthKeeperRetirementEvidenceSchema.safeParse({
      ...evidence,
      terminalProofId: decision.fenceDecisionId,
    }).success,
  ).toBe(false);
});
it("rejects extra/version-mixed records and binding intent posing as actual ACK", () => {
  expect(
    internalProviderAuthKeeperAttemptPinSchema.safeParse({
      ...vectors.attempt,
      version: 2,
    }).success,
  ).toBe(false);
  expect(
    internalProviderAuthKeeperAttemptPinSchema.safeParse({
      ...vectors.attempt,
      profileFingerprint: "a".repeat(64),
    }).success,
  ).toBe(false);
  expect(
    internalProviderAuthKeeperNoCreateFencePayloadSchema.safeParse({
      ...vectors.payload,
      winnerGrant: { ...vectors.grant, binding: vectors.binding },
    }).success,
  ).toBe(false);
  expect(
    internalProviderAuthKeeperNoCreateFencePayloadSchema.safeParse({
      ...vectors.payload,
      operationAdmittedAt: vectors.grant.expiresAt,
    }).success,
  ).toBe(false);
  expect(
    internalProviderAuthKeeperBindingAckSchema.safeParse(vectors.binding)
      .success,
  ).toBe(false);
});

it("preserves opaque historical credential identities without token or path normalization", () => {
  expect(
    internalProviderAuthKeeperAttemptPinSchema.parse({
      ...vectors.attempt,
      originalEnrollmentId: "test:testHost",
    }).originalEnrollmentId,
  ).toBe("test:testHost");
  expect(
    internalProviderAuthKeeperAttemptPinSchema.safeParse({
      ...vectors.attempt,
      originalEnrollmentId: "",
    }).success,
  ).toBe(false);
  expect(
    internalProviderAuthKeeperAttemptPinSchema.safeParse({
      ...vectors.attempt,
      originalEnrollmentId: "x".repeat(257),
    }).success,
  ).toBe(false);
  expect(
    internalProviderAuthKeeperNoCreateFencePayloadSchema.parse({
      ...vectors.payload,
      winnerGrant: {
        ...vectors.grant,
        originalEnrollmentId: "historical/custom",
        currentEnrollmentId: "test:testHost",
      },
    }).winnerGrant.currentEnrollmentId,
  ).toBe("test:testHost");
});

it("keeps cleanup preparation metadata disjoint from retirement authority and uncertain binding", () => {
  const prepared = {
    kind: "prepared-cleanup",
    attemptPinHash: vectors.attemptSha256,
    leasePin: vectors.leasePin,
    leasePinHash: vectors.leaseSha256,
    bindingObservation: { kind: "uncertain" },
  };
  expect(
    internalProviderAuthKeeperCleanupPreparationResultSchema.parse(prepared)
      .kind,
  ).toBe("prepared-cleanup");
  expect(
    internalProviderAuthKeeperBindingObservationSchema.parse({
      kind: "uncertain",
    }),
  ).toEqual({ kind: "uncertain" });
  expect(
    internalProviderAuthKeeperBindingObservationSchema.safeParse({
      kind: "uncertain",
      binding: null,
    }).success,
  ).toBe(false);
  expect(
    internalProviderAuthKeeperCleanupPreparationResultSchema.safeParse({
      ...prepared,
      attemptPinHash: "f".repeat(64),
    }).success,
  ).toBe(false);
  expect(
    internalProviderAuthKeeperCleanupPreparationResultSchema.safeParse({
      ...prepared,
      retired: true,
    }).success,
  ).toBe(false);
  expect(
    internalProviderAuthKeeperCleanupPreparationResultSchema.safeParse({
      ...prepared,
      bindingAck: {},
    }).success,
  ).toBe(false);
  expect(
    internalProviderAuthKeeperCleanupPreparationResultSchema.parse({
      ...prepared,
      bindingObservation: { kind: "observed", binding: null },
    }).kind,
  ).toBe("prepared-cleanup");
});
