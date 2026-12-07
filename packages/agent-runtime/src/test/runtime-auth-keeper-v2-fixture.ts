import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperLeasePinSchema,
} from "@bb/domain/internal-provider-auth-keeper";
import { runtimeAuthKeeperLeaseSchema } from "../runtime-auth-keeper-protocol.js";
export function keeperV2Lease() {
  const now = Date.now();
  const attemptPin = internalProviderAuthKeeperAttemptPinSchema.parse({
    version: 1,
    hostId: "test_host",
    providerId: "codex",
    profileId: "profile_11111111-1111-4111-8111-111111111111",
    runId: "run_original",
    generation: 1,
    originalOwnerServerEpoch: randomUUID(),
    originalHostSessionId: "original_session",
    originalEnrollmentId: "test:testHost",
    originalDaemonIncarnation: randomUUID(),
    deadlineAt: now + 60_000,
    launchDigest: "a".repeat(64),
  });
  const hash = (domain: string, value: unknown) =>
    createHash("sha256").update(internalProviderAuthKeeperHashInput(domain, value)).digest("hex");
  const attemptPinHash = hash(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt, attemptPin);
  const leasePin = internalProviderAuthKeeperLeasePinSchema.parse({
    version: 1,
    attemptPinHash,
    leaseId: randomUUID(),
    keeperIncarnation: randomUUID(),
    anchorIncarnation: randomUUID(),
    workerIncarnation: randomUUID(),
  });
  return runtimeAuthKeeperLeaseSchema.parse({
    protocolVersion: 2,
    leaseId: leasePin.leaseId,
    keeperIncarnation: leasePin.keeperIncarnation,
    anchorIncarnation: leasePin.anchorIncarnation,
    workerIncarnation: leasePin.workerIncarnation,
    identity: {
      hostId: attemptPin.hostId,
      originalEnrollmentId: attemptPin.originalEnrollmentId,
      originalHostSessionId: attemptPin.originalHostSessionId,
      profileId: attemptPin.profileId,
      profileFingerprint: null,
      providerId: attemptPin.providerId,
      launchDigest: attemptPin.launchDigest,
    },
    attemptPin,
    attemptPinHash,
    leasePin,
    leasePinHash: hash(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin, leasePin),
    binding: null,
    endpointId: randomUUID(),
    capability: randomBytes(32).toString("hex"),
    phase: "prepared",
    terminalProofId: null,
    createdAt: now,
    updatedAt: now,
  });
}
