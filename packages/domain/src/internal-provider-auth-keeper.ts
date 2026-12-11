import { z } from "zod";
import { providerAccountProfileIdSchema } from "./provider-account-binding.js";

const token = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u);
const credentialIdentity = z.string().min(1).max(256);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const uuid = z.string().uuid();
const generation = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS = Object.freeze({
  attempt: "m2b-auth-attempt-v1",
  leasePin: "m2b-keeper-lease-pin-v2",
  noCreateFence: "m2b-no-create-fence-v2",
  noCreateDecision: "m2b-no-create-decision-v2",
  noCreateAttestation: "m2b-no-create-attestation-v2",
  spawnFence: "m2b-spawn-fence-v2",
  proofFact: "m2b-auth-keeper-proof-fact-v2",
  cleanupAuthority: "m2b-auth-keeper-cleanup-authority-v2",
  binding: "bb-auth-keeper-deadline-v1",
});
export const internalProviderAuthKeeperAttemptPinSchema = z.strictObject({
  version: z.literal(1),
  operation: z.literal("logout").optional(),
  hostId: token,
  providerId: z.literal("codex"),
  profileId: providerAccountProfileIdSchema,
  runId: token,
  generation,
  originalOwnerServerEpoch: uuid,
  originalHostSessionId: token,
  originalEnrollmentId: credentialIdentity,
  originalDaemonIncarnation: uuid,
  deadlineAt: time,
  launchDigest: digest,
});
export const internalProviderAuthKeeperLeasePinSchema = z.strictObject({
  version: z.literal(1),
  attemptPinHash: digest,
  leaseId: uuid,
  keeperIncarnation: uuid,
  anchorIncarnation: uuid,
  workerIncarnation: uuid,
});
export const internalProviderAuthKeeperRunBindingSchema = z.strictObject({
  ownerServerEpoch: uuid,
  runId: token,
  generation,
  bridgeEpoch: uuid,
  deadlineAt: time,
});
export const internalProviderAuthKeeperNativeAdmissionSchema = z.strictObject({
  operation: z.literal("logout").optional(),
  hostId: z.string().min(1).max(256),
  hostSessionId: z.string().min(1).max(256),
  providerId: z.literal("codex"),
  profileId: providerAccountProfileIdSchema,
  profileFingerprint: digest,
  runId: z.string().min(1).max(256),
  generation,
  bridgeEpoch: uuid,
  deadlineAt: z.number().int().nonnegative(),
});
export const internalProviderAuthKeeperBindingAckSchema = z.strictObject({
  attemptPinHash: digest,
  leasePinHash: digest,
  ack: z.strictObject({
    kind: z.literal("bound-deadline"),
    leaseId: uuid,
    anchorIncarnation: uuid,
    workerIncarnation: uuid,
    digest,
    deadlineAt: time,
  }),
});
export const internalProviderAuthKeeperCurrentAuthoritySchema = z.strictObject({
  hostId: token,
  currentEnrollmentId: credentialIdentity,
  currentHostSessionId: token,
  currentDaemonIncarnation: uuid,
});
export const internalProviderAuthKeeperCleanupGrantSchema = z.strictObject({
  grantId: uuid,
  hostId: token,
  leaseId: uuid,
  leasePinHash: digest,
  originalEnrollmentId: credentialIdentity,
  currentEnrollmentId: credentialIdentity,
  currentHostSessionId: token,
  currentDaemonIncarnation: uuid,
  attemptPinHash: digest,
  binding: internalProviderAuthKeeperRunBindingSchema.nullable(),
  expiresAt: time,
});
export const internalProviderAuthKeeperProofRefSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("native-retired"), id: uuid }),
    z.strictObject({ kind: z.literal("no-created"), id: uuid }),
  ],
);
export const internalProviderAuthKeeperServerRetirementCasSchema =
  z.strictObject({
    retirementCasId: uuid,
    attemptPinHash: digest,
    leasePinHash: digest,
    proofRef: internalProviderAuthKeeperProofRefSchema,
    evidenceDigest: digest,
    cleanupClaimId: uuid.nullable(),
    appliedAt: time,
  });
export const internalProviderAuthKeeperRenewalGrantSchema = z.strictObject({
  version: z.literal(1),
  renewalId: uuid,
  hostId: token,
  providerId: z.literal("codex"),
  profileId: providerAccountProfileIdSchema,
  previousAttemptPinHash: digest,
  previousLeaseId: uuid,
  previousProof: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("native-retired"),
      id: uuid,
      retirementCasId: uuid,
    }),
    z.strictObject({
      kind: z.literal("no-created"),
      id: uuid,
      retirementCasId: uuid,
    }),
  ]),
  nextAttemptPinHash: digest,
  currentEnrollmentId: credentialIdentity,
  currentHostSessionId: token,
  currentDaemonIncarnation: uuid,
  expiresAt: time,
});
export const internalProviderAuthKeeperNativeRetirementEvidenceSchema = z
  .strictObject({
    kind: z.literal("native-retired"),
    leaseId: uuid,
    keeperIncarnation: uuid,
    anchorIncarnation: uuid,
    workerIncarnation: uuid,
    attemptPinHash: digest,
    binding: internalProviderAuthKeeperRunBindingSchema.nullable(),
    terminalProofId: uuid,
    retiredAt: time,
    source: z.enum(["owner-ipc", "cleanup-uds"]),
    cleanupGrantId: uuid.nullable(),
    cleanupAuthorityDigest: digest.nullable(),
  })
  .superRefine((value, context) => {
    if (
      (value.source === "owner-ipc" &&
        (value.cleanupGrantId !== null ||
          value.cleanupAuthorityDigest !== null)) ||
      (value.source === "cleanup-uds" &&
        (value.cleanupGrantId === null ||
          value.cleanupAuthorityDigest === null))
    )
      context.addIssue({
        code: "custom",
        message: "Invalid retirement source authority",
      });
  });
export const internalProviderAuthKeeperNoCreateFencePayloadSchema = z
  .strictObject({
    version: z.literal(2),
    kind: z.literal("no-create"),
    attemptPinHash: digest,
    leasePinHash: digest,
    fenceDecisionId: uuid,
    winnerGrant: internalProviderAuthKeeperCleanupGrantSchema,
    operationAdmittedAt: time,
  })
  .superRefine((value, context) => {
    if (
      value.winnerGrant.binding !== null ||
      value.winnerGrant.attemptPinHash !== value.attemptPinHash ||
      value.winnerGrant.leasePinHash !== value.leasePinHash ||
      value.operationAdmittedAt >= value.winnerGrant.expiresAt
    )
      context.addIssue({
        code: "custom",
        message: "Invalid no-create admission",
      });
  });
export const internalProviderAuthKeeperNoCreateDecisionSchema = z
  .strictObject({
    version: z.literal(2),
    kind: z.literal("no-create-decision"),
    attemptPinHash: digest,
    leasePinHash: digest,
    fenceDecisionId: uuid,
    winnerCommitDigest: digest,
    winnerGrant: internalProviderAuthKeeperCleanupGrantSchema,
    mac: digest,
    operationAdmittedAt: time,
  })
  .superRefine((value, context) => {
    if (
      value.winnerGrant.binding !== null ||
      value.winnerGrant.attemptPinHash !== value.attemptPinHash ||
      value.winnerGrant.leasePinHash !== value.leasePinHash ||
      value.operationAdmittedAt >= value.winnerGrant.expiresAt
    )
      context.addIssue({
        code: "custom",
        message: "Invalid no-create decision admission",
      });
  });
export const internalProviderAuthKeeperNoCreatedEvidenceSchema = z
  .strictObject({
    version: z.literal(2),
    kind: z.literal("no-created"),
    decision: internalProviderAuthKeeperNoCreateDecisionSchema,
    grantId: uuid,
    currentEnrollmentId: credentialIdentity,
    currentHostSessionId: token,
    currentDaemonIncarnation: uuid,
    cleanupAuthorityDigest: digest,
    attestedAt: time,
    operationAdmittedAt: time,
    mac: digest,
  })
  .superRefine((value, context) => {
    if (value.attestedAt < value.operationAdmittedAt)
      context.addIssue({
        code: "custom",
        message: "Invalid no-created attestation observation",
      });
  });
export const internalProviderAuthKeeperRetirementEvidenceSchema =
  z.discriminatedUnion("kind", [
    internalProviderAuthKeeperNativeRetirementEvidenceSchema,
    internalProviderAuthKeeperNoCreatedEvidenceSchema,
  ]);
export const internalProviderAuthKeeperTimingSchema = z.strictObject({
  contextMs: z.number().int().min(100).max(120_000),
  maxNativeMs: z.number().int().min(100).max(900_000),
  cleanupMs: z.number().int().min(100).max(10_000),
});
export const internalProviderAuthKeeperRenewalAuthoritySchema = z
  .strictObject({
    grant: internalProviderAuthKeeperRenewalGrantSchema,
    previousProof: internalProviderAuthKeeperRetirementEvidenceSchema,
    retirementCas: internalProviderAuthKeeperServerRetirementCasSchema,
  })
  .superRefine((value, context) => {
    const proof = value.previousProof;
    const kind = proof.kind;
    const id =
      proof.kind === "native-retired"
        ? proof.terminalProofId
        : proof.decision.fenceDecisionId;
    const attemptPinHash =
      proof.kind === "native-retired"
        ? proof.attemptPinHash
        : proof.decision.attemptPinHash;
    const leaseId =
      proof.kind === "native-retired"
        ? proof.leaseId
        : proof.decision.winnerGrant.leaseId;
    const { grant, retirementCas } = value;
    if (
      grant.previousProof.kind !== kind ||
      grant.previousProof.id !== id ||
      retirementCas.proofRef.kind !== kind ||
      retirementCas.proofRef.id !== id ||
      grant.previousProof.retirementCasId !== retirementCas.retirementCasId ||
      grant.previousAttemptPinHash !== attemptPinHash ||
      retirementCas.attemptPinHash !== attemptPinHash ||
      grant.previousLeaseId !== leaseId ||
      (proof.kind === "no-created" &&
        retirementCas.leasePinHash !== proof.decision.leasePinHash)
    )
      context.addIssue({
        code: "custom",
        message: "Invalid renewal predecessor membership",
      });
  });
export const INTERNAL_PROVIDER_AUTH_KEEPER_WORKER_MODE_ENV =
  "BB_INTERNAL_AUTH_KEEPER_PERMIT_MODE";
export const internalProviderAuthKeeperSpawnFenceSchema = z.strictObject({
  version: z.literal(2),
  kind: z.literal("spawn-admitted"),
  attemptPinHash: digest,
  leasePinHash: digest,
  keeperIncarnation: uuid,
  anchorIncarnation: uuid,
  workerIncarnation: uuid,
  workerReadyAdmissionNonceDigest: digest,
});
export const internalProviderAuthKeeperPrivateWorkerConfigSchema =
  z.strictObject({
    protocolVersion: z.literal(2),
    kind: z.literal("prepare-worker"),
    attemptPin: internalProviderAuthKeeperAttemptPinSchema,
    leasePin: internalProviderAuthKeeperLeasePinSchema,
    leasePinHash: digest,
    artifactDigest: digest,
    timing: internalProviderAuthKeeperTimingSchema,
    contextDeadlineAt: time,
  });
export const internalProviderAuthKeeperPrivateWorkerReadySchema =
  z.strictObject({
    protocolVersion: z.literal(2),
    kind: z.literal("worker-ready"),
    leasePinHash: digest,
    attemptPinHash: digest,
    leaseId: uuid,
    keeperIncarnation: uuid,
    anchorIncarnation: uuid,
    workerIncarnation: uuid,
    nonce: digest,
  });
export const internalProviderAuthKeeperPrivateWorkerPermitSchema =
  z.strictObject({
    protocolVersion: z.literal(2),
    kind: z.literal("permit-effects"),
    leasePin: internalProviderAuthKeeperLeasePinSchema,
    leasePinHash: digest,
    attemptPinHash: digest,
    nonce: digest,
    winnerCommitDigest: digest,
    timing: internalProviderAuthKeeperTimingSchema,
    contextDeadlineAt: time,
    deadlineAt: time,
  });
export type InternalProviderAuthKeeperSpawnFence = z.infer<
  typeof internalProviderAuthKeeperSpawnFenceSchema
>;
export type InternalProviderAuthKeeperPrivateWorkerConfig = z.infer<
  typeof internalProviderAuthKeeperPrivateWorkerConfigSchema
>;
export type InternalProviderAuthKeeperPrivateWorkerReady = z.infer<
  typeof internalProviderAuthKeeperPrivateWorkerReadySchema
>;
export type InternalProviderAuthKeeperPrivateWorkerPermit = z.infer<
  typeof internalProviderAuthKeeperPrivateWorkerPermitSchema
>;
export const internalProviderAuthKeeperBindingObservationSchema =
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("observed"),
      binding: internalProviderAuthKeeperRunBindingSchema.nullable(),
    }),
    z.strictObject({ kind: z.literal("uncertain") }),
  ]);
export const internalProviderAuthKeeperCleanupPreparationResultSchema =
  z.discriminatedUnion("kind", [
    z
      .strictObject({
        kind: z.literal("prepared-cleanup"),
        attemptPinHash: digest,
        leasePin: internalProviderAuthKeeperLeasePinSchema,
        leasePinHash: digest,
        bindingObservation: internalProviderAuthKeeperBindingObservationSchema,
      })
      .superRefine((value, context) => {
        if (value.leasePin.attemptPinHash !== value.attemptPinHash)
          context.addIssue({
            code: "custom",
            message: "Invalid cleanup preparation attempt membership",
          });
      }),
    z.strictObject({ kind: z.literal("uncertain") }),
  ]);
export type InternalProviderAuthKeeperBindingObservation = z.infer<
  typeof internalProviderAuthKeeperBindingObservationSchema
>;
export type InternalProviderAuthKeeperCleanupPreparationResult = z.infer<
  typeof internalProviderAuthKeeperCleanupPreparationResultSchema
>;
export type InternalProviderAuthKeeperTiming = z.infer<
  typeof internalProviderAuthKeeperTimingSchema
>;
export type InternalProviderAuthKeeperRenewalAuthority = z.infer<
  typeof internalProviderAuthKeeperRenewalAuthoritySchema
>;
export type InternalProviderAuthKeeperAttemptPin = z.infer<
  typeof internalProviderAuthKeeperAttemptPinSchema
>;
export type InternalProviderAuthKeeperLeasePin = z.infer<
  typeof internalProviderAuthKeeperLeasePinSchema
>;
export type InternalProviderAuthKeeperRunBinding = z.infer<
  typeof internalProviderAuthKeeperRunBindingSchema
>;
export type InternalProviderAuthKeeperNativeAdmission = z.infer<
  typeof internalProviderAuthKeeperNativeAdmissionSchema
>;
export type InternalProviderAuthKeeperBindingAck = z.infer<
  typeof internalProviderAuthKeeperBindingAckSchema
>;
export type InternalProviderAuthKeeperCurrentAuthority = z.infer<
  typeof internalProviderAuthKeeperCurrentAuthoritySchema
>;
export type InternalProviderAuthKeeperCleanupGrant = z.infer<
  typeof internalProviderAuthKeeperCleanupGrantSchema
>;
export type InternalProviderAuthKeeperProofRef = z.infer<
  typeof internalProviderAuthKeeperProofRefSchema
>;
export type InternalProviderAuthKeeperServerRetirementCas = z.infer<
  typeof internalProviderAuthKeeperServerRetirementCasSchema
>;
export type InternalProviderAuthKeeperRenewalGrant = z.infer<
  typeof internalProviderAuthKeeperRenewalGrantSchema
>;
export type InternalProviderAuthKeeperNativeRetirementEvidence = z.infer<
  typeof internalProviderAuthKeeperNativeRetirementEvidenceSchema
>;
export type InternalProviderAuthKeeperNoCreateFencePayload = z.infer<
  typeof internalProviderAuthKeeperNoCreateFencePayloadSchema
>;
export type InternalProviderAuthKeeperNoCreateDecision = z.infer<
  typeof internalProviderAuthKeeperNoCreateDecisionSchema
>;
export type InternalProviderAuthKeeperNoCreatedEvidence = z.infer<
  typeof internalProviderAuthKeeperNoCreatedEvidenceSchema
>;
export type InternalProviderAuthKeeperRetirementEvidence = z.infer<
  typeof internalProviderAuthKeeperRetirementEvidenceSchema
>;
export function internalProviderAuthKeeperCanonicalJson(
  value: unknown,
): string {
  const active = new WeakSet<object>();
  function encode(item: unknown): string {
    if (item === null || typeof item === "string" || typeof item === "boolean")
      return JSON.stringify(item);
    if (typeof item === "number" && Number.isFinite(item))
      return JSON.stringify(item);
    if (typeof item !== "object" || item === null || active.has(item))
      throw new Error("Invalid private keeper canonical value");
    active.add(item);
    try {
      if (Array.isArray(item))
        return (
          "[" +
          Array.from(item, (child) =>
            child === undefined ? "null" : encode(child),
          ).join(",") +
          "]"
        );
      if (
        Object.getPrototypeOf(item) !== Object.prototype &&
        Object.getPrototypeOf(item) !== null
      )
        throw new Error("Invalid private keeper canonical object");
      return (
        "{" +
        Object.entries(item)
          .filter(([, child]) => child !== undefined)
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
          .map(([key, child]) => JSON.stringify(key) + ":" + encode(child))
          .join(",") +
        "}"
      );
    } finally {
      active.delete(item);
    }
  }
  return encode(value);
}
export function internalProviderAuthKeeperHashInput(
  domain: string,
  value: unknown,
): string {
  return internalProviderAuthKeeperCanonicalJson([domain, value]);
}
export function internalProviderAuthKeeperBindingHashInput(
  binding: InternalProviderAuthKeeperRunBinding,
  admission: InternalProviderAuthKeeperNativeAdmission,
): string {
  return JSON.stringify([
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.binding,
    internalProviderAuthKeeperRunBindingSchema.parse(binding),
    internalProviderAuthKeeperNativeAdmissionSchema.parse(admission),
  ]);
}
export function internalProviderAuthKeeperProofFact(
  evidence: InternalProviderAuthKeeperRetirementEvidence,
) {
  const parsed =
    internalProviderAuthKeeperRetirementEvidenceSchema.parse(evidence);
  if (parsed.kind === "no-created")
    return { kind: parsed.kind, decision: parsed.decision };
  const { source, cleanupGrantId, cleanupAuthorityDigest, ...fact } = parsed;
  void source;
  void cleanupGrantId;
  void cleanupAuthorityDigest;
  return fact;
}
export function internalProviderAuthKeeperProofFactHashInput(
  evidence: InternalProviderAuthKeeperRetirementEvidence,
): string {
  return internalProviderAuthKeeperHashInput(
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.proofFact,
    internalProviderAuthKeeperProofFact(evidence),
  );
}
