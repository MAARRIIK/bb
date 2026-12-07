import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperHashInput,
} from "@bb/domain/internal-provider-auth-keeper";
import { runtimeAuthKeeperLeaseSchema } from "./runtime-auth-keeper-protocol.js";
import { keeperV2Lease } from "./test/runtime-auth-keeper-v2-fixture.js";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  RuntimeAuthKeeperCleanupChallenge,
  RuntimeAuthKeeperLiveAuthentication,
} from "./runtime-auth-keeper-auth.js";
import type {
  RuntimeAuthKeeperCleanupGrant,
  RuntimeAuthKeeperLease,
} from "./runtime-auth-keeper-protocol.js";

function fixture() {
  const lease = keeperV2Lease();
  const base = lease.createdAt;
  let now = base + 1000;
  lease.identity.profileFingerprint = "a".repeat(64);
  lease.binding = {
    ownerServerEpoch: lease.attemptPin.originalOwnerServerEpoch,
    runId: lease.attemptPin.runId,
    generation: lease.attemptPin.generation,
    bridgeEpoch: randomUUID(),
    deadlineAt: lease.attemptPin.deadlineAt,
  };
  lease.phase = "bound";
  lease.updatedAt = base + 2;
  const currentAuthority = {
    hostId: lease.identity.hostId,
    currentEnrollmentId: "new-enrollment",
    currentHostSessionId: "new-session",
    currentDaemonIncarnation: randomUUID(),
  };
  const grant: RuntimeAuthKeeperCleanupGrant = {
    grantId: randomUUID(),
    hostId: lease.identity.hostId,
    leaseId: lease.leaseId,
    leasePinHash: lease.leasePinHash,
    attemptPinHash: lease.attemptPinHash,
    originalEnrollmentId: lease.identity.originalEnrollmentId,
    currentEnrollmentId: currentAuthority.currentEnrollmentId,
    currentHostSessionId: currentAuthority.currentHostSessionId,
    currentDaemonIncarnation: currentAuthority.currentDaemonIncarnation,
    binding: lease.binding,
    expiresAt: base + 10000,
  };
  const server = new RuntimeAuthKeeperLiveAuthentication(lease, () => now);
  const client = new RuntimeAuthKeeperCleanupChallenge(lease, currentAuthority, () => now);
  const challenge = () => client.accept(server.challenge(client.request()));
  return {
    lease,
    grant,
    server,
    client,
    currentAuthority,
    challenge,
    readNow: () => now,
    nowAt: (value: number) => base + value,
    setNow(value: number) {
      now = base + value;
    },
  };
}

it("authenticates exact cleanup across a new enrollment without rebinding the immutable original run", () => {
  const f = fixture();
  f.challenge();
  expect(f.server.authenticateRetirementRequest(f.client.retirement(f.grant))).toEqual(f.grant);
  expect(f.lease.identity.originalEnrollmentId).toBe("test:testHost");
  expect(f.lease.binding?.generation).toBe(1);
});

it("rejects reflecting a server challenge proof into a client retirement authorization", () => {
  const f = fixture();
  const response = f.server.challenge(f.client.request());
  if (response.op !== "challenge") throw new Error("Missing fixture challenge");
  expect(() =>
    f.server.authenticateRetirementRequest({
      protocolVersion: 2,
      op: "retire",
      authorization: {
        leaseId: f.lease.leaseId,
        keeperIncarnation: f.lease.keeperIncarnation,
        nonce: response.proof.nonce,
        retirementMac: response.proof.challengeMac,
      },
      grant: f.grant,
    }),
  ).toThrow();
});

it.each([
  "currentEnrollmentId",
  "currentDaemonIncarnation",
  "currentHostSessionId",
  "leasePinHash",
  "attemptPinHash",
  "expiresAt",
  "generation",
])("covers changed %s in the complete client retirement transcript", (field) => {
  const f = fixture();
  f.challenge();
  const request = f.client.retirement(f.grant);
  if (request.op !== "retire") throw new Error("Missing fixture retirement");
  const grant = structuredClone(request.grant);
  if (field === "currentEnrollmentId") grant.currentEnrollmentId = "other-enrollment";
  if (field === "currentDaemonIncarnation") grant.currentDaemonIncarnation = randomUUID();
  if (field === "currentHostSessionId") grant.currentHostSessionId = "foreign-session";
  if (field === "leasePinHash") grant.leasePinHash = "f".repeat(64);
  if (field === "attemptPinHash") grant.attemptPinHash = "e".repeat(64);
  if (field === "expiresAt") grant.expiresAt += 1;
  if (field === "generation" && grant.binding !== null) grant.binding.generation += 1;
  expect(() => f.server.authenticateRetirementRequest({ ...request, grant })).toThrow();
});

it("consumes each nonce once and rejects a correct request after either a replay or invalid attempt", () => {
  const f = fixture();
  f.challenge();
  const request = f.client.retirement(f.grant);
  expect(f.server.authenticateRetirementRequest(request)).toEqual(f.grant);
  expect(() => f.server.authenticateRetirementRequest(request)).toThrow();
  expect(() => f.server.challenge(f.client.request())).toThrow();
  const other = fixture();
  other.challenge();
  const valid = other.client.retirement(other.grant);
  if (valid.op !== "retire") throw new Error("Missing fixture retirement");
  expect(() =>
    other.server.authenticateRetirementRequest({
      ...valid,
      authorization: { ...valid.authorization, retirementMac: "0".repeat(64) },
    }),
  ).toThrow();
  expect(() => other.server.authenticateRetirementRequest(valid)).toThrow();
});

it("rejects expired or backwards-clock challenge lifetimes and a changed keeper capability", () => {
  const f = fixture();
  f.challenge();
  const request = f.client.retirement(f.grant);
  f.setNow(31_000);
  expect(() => f.server.authenticateRetirementRequest(request)).toThrow();
  const backwards = fixture();
  backwards.challenge();
  const old = backwards.client.retirement(backwards.grant);
  backwards.setNow(999);
  expect(() => backwards.server.authenticateRetirementRequest(old)).toThrow();
  const other = fixture();
  const wrong = new RuntimeAuthKeeperCleanupChallenge(
    { ...other.lease, capability: randomBytes(32).toString("hex") },
    other.currentAuthority,
    other.readNow,
  );
  expect(() => wrong.accept(other.server.challenge(wrong.request()))).toThrow();
});

it("bounds unanswered live challenges instead of accumulating nonce state", () => {
  const f = fixture();
  for (let index = 0; index < 128; index += 1) {
    const client = new RuntimeAuthKeeperCleanupChallenge(f.lease, f.currentAuthority, f.readNow);
    expect(f.server.challenge(client.request()).op).toBe("challenge");
  }
  expect(() => f.server.challenge(f.client.request())).toThrow();
});

it("never accepts a plain terminal journal as a live retirement receipt", () => {
  const f = fixture();
  f.challenge();
  f.client.retirement(f.grant);
  expect(() =>
    f.client.verifyRetirementReceipt({
      ...f.lease,
      phase: "retired",
      terminalProofId: randomUUID(),
    }),
  ).toThrow();
  expect(() =>
    f.client.verifyRetirementReceipt({
      protocolVersion: 2,
      leaseId: f.lease.leaseId,
      keeperIncarnation: f.lease.keeperIncarnation,
      anchorIncarnation: f.lease.anchorIncarnation,
      workerIncarnation: f.lease.workerIncarnation,
      identity: f.lease.identity,
      binding: f.lease.binding,
      terminalProofId: randomUUID(),
      retiredAt: 1_000,
      challengeNonce: "f".repeat(64),
      mac: "f".repeat(64),
    }),
  ).toThrow();
});

it("never resurrects a consumed nonce after TTL pruning followed by wall-clock rollback", () => {
  const f = fixture();
  f.challenge();
  const captured = f.client.retirement(f.grant);
  expect(f.server.authenticateRetirementRequest(captured)).toEqual(f.grant);
  f.setNow(31_001);
  const fresh = new RuntimeAuthKeeperCleanupChallenge(f.lease, f.currentAuthority, () =>
    f.nowAt(31_001),
  );
  f.server.challenge(fresh.request());
  f.setNow(1_000);
  expect(() => f.server.challenge(f.client.request())).toThrow();
  expect(() => f.server.authenticateRetirementRequest(captured)).toThrow();
});

it("retains the client clock floor after observing expiry before a rollback", () => {
  const f = fixture();
  f.challenge();
  f.setNow(31_001);
  expect(() => f.client.retirement(f.grant)).toThrow();
  f.setNow(1_000);
  expect(() => f.client.retirement(f.grant)).toThrow();
});

function canonicalReceiptFixture(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalReceiptFixture).join(",") + "]";
  return (
    "{" +
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => JSON.stringify(key) + ":" + canonicalReceiptFixture(item))
      .join(",") +
    "}"
  );
}
function receiptFixture(
  lease: RuntimeAuthKeeperLease,
  nonce: string,
  grant: RuntimeAuthKeeperCleanupGrant,
) {
  const receipt = {
    protocolVersion: 2,
    evidence: {
      kind: "native-retired",
      leaseId: lease.leaseId,
      keeperIncarnation: lease.keeperIncarnation,
      anchorIncarnation: lease.anchorIncarnation,
      workerIncarnation: lease.workerIncarnation,
      attemptPinHash: lease.attemptPinHash,
      binding: lease.binding,
      terminalProofId: randomUUID(),
      retiredAt: lease.createdAt + 1000,
      source: "cleanup-uds",
      cleanupGrantId: grant.grantId,
      cleanupAuthorityDigest: createHash("sha256")
        .update(
          internalProviderAuthKeeperHashInput(
            INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.cleanupAuthority,
            grant,
          ),
        )
        .digest("hex"),
    },
    challengeNonce: nonce,
  };
  const mac = createHmac("sha256", Buffer.from(lease.capability, "hex"))
    .update(
      canonicalReceiptFixture([
        "bb-private-auth-keeper",
        2,
        "server-retirement-receipt",
        { receipt, grant },
      ]),
    )
    .digest("hex");
  return { ...receipt, mac };
}

it("verifies an authentic synthetic receipt for the exact remembered cleanup grant", () => {
  const f = fixture();
  f.challenge();
  const request = f.client.retirement(f.grant);
  if (request.op !== "retire") throw new Error("Missing fixture retirement");
  f.server.authenticateRetirementRequest(request);
  const receipt = receiptFixture(f.lease, request.authorization.nonce, f.grant);
  expect(f.client.verifyRetirementReceipt(receipt)).toEqual(receipt);
});

it.each(["currentEnrollmentId", "currentDaemonIncarnation", "expiresAt"])(
  "rejects a correctly recomputed synthetic receipt MAC for another cleanup grant's %s",
  (field) => {
    const f = fixture();
    f.challenge();
    const request = f.client.retirement(f.grant);
    if (request.op !== "retire") throw new Error("Missing fixture retirement");
    f.server.authenticateRetirementRequest(request);
    const other = { ...f.grant };
    if (field === "currentEnrollmentId") other.currentEnrollmentId = "other-enrollment";
    if (field === "currentDaemonIncarnation") other.currentDaemonIncarnation = randomUUID();
    if (field === "expiresAt") other.expiresAt += 1;
    const receipt = receiptFixture(f.lease, request.authorization.nonce, other);
    expect(() => f.client.verifyRetirementReceipt(receipt)).toThrow();
  },
);
it("retains consumed nonce and clock authority across retiring-uncertain-retiring snapshots", () => {
  const f = fixture();
  f.challenge();
  const request = f.client.retirement(f.grant);
  expect(f.server.authenticateRetirementRequest(request)).toEqual(f.grant);
  f.server.updateLeaseSnapshot({ ...f.lease, phase: "retiring", updatedAt: f.lease.updatedAt + 1 });
  f.server.updateLeaseSnapshot({
    ...f.lease,
    phase: "uncertain",
    updatedAt: f.lease.updatedAt + 2,
  });
  f.server.updateLeaseSnapshot({ ...f.lease, phase: "retiring", updatedAt: f.lease.updatedAt + 3 });
  expect(() => f.server.authenticateRetirementRequest(request)).toThrow();
  expect(() => f.server.challenge(f.client.request())).toThrow();
  f.setNow(999);
  const fresh = new RuntimeAuthKeeperCleanupChallenge(
    { ...f.lease, phase: "retiring", updatedAt: f.lease.updatedAt + 3 },
    f.currentAuthority,
    f.readNow,
  );
  expect(() => f.server.challenge(fresh.request())).toThrow();
});
it("denies a captured null-binding cleanup after the actual logical binding reservation wins without granting an ACK", () => {
  const f = fixture();
  const initial = runtimeAuthKeeperLeaseSchema.parse({
    ...f.lease,
    identity: { ...f.lease.identity, profileFingerprint: null },
    binding: null,
    phase: "prepared",
  });
  const server = new RuntimeAuthKeeperLiveAuthentication(initial, f.readNow);
  const client = new RuntimeAuthKeeperCleanupChallenge(initial, f.currentAuthority, f.readNow);
  client.accept(server.challenge(client.request()));
  expect(client.bindingObservation()).toEqual({ kind: "observed", binding: null });
  const stale = client.retirement({ ...f.grant, binding: null });
  server.updateLeaseSnapshot(f.lease);
  expect(() => server.authenticateRetirementRequest(stale)).toThrow();
  const current = new RuntimeAuthKeeperCleanupChallenge(f.lease, f.currentAuthority, f.readNow);
  current.accept(server.challenge(current.request()));
  expect(current.bindingObservation()).toEqual({ kind: "observed", binding: f.lease.binding });
  expect(server.authenticateRetirementRequest(current.retirement(f.grant))).toEqual(f.grant);
});
