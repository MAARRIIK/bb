import { z } from "zod";
import { providerAccountProfileIdSchema } from "@bb/domain";
import {
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperLeasePinSchema,
  internalProviderAuthKeeperRunBindingSchema,
  internalProviderAuthKeeperCleanupGrantSchema,
  internalProviderAuthKeeperCurrentAuthoritySchema,
  internalProviderAuthKeeperServerRetirementCasSchema,
  internalProviderAuthKeeperNativeRetirementEvidenceSchema,
} from "@bb/domain/internal-provider-auth-keeper";

export const RUNTIME_AUTH_KEEPER_PROTOCOL_VERSION = 2;
export const RUNTIME_AUTH_KEEPER_MAX_LEASES = 128;
export const RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES = 16_384;
const token = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const runtimeAuthKeeperIdentitySchema = z.strictObject({
  hostId: token,
  originalEnrollmentId: z.string().min(1).max(256),
  originalHostSessionId: token,
  profileId: providerAccountProfileIdSchema,
  profileFingerprint: digest.nullable(),
  providerId: z.literal("codex"),
  launchDigest: digest,
});
export const runtimeAuthKeeperRunBindingSchema = internalProviderAuthKeeperRunBindingSchema;
export const runtimeAuthKeeperCleanupGrantSchema = internalProviderAuthKeeperCleanupGrantSchema;
const phase = z.enum(["prepared", "bound", "retiring", "retired", "uncertain"]);
const leaseObject = z.strictObject({
  protocolVersion: z.literal(RUNTIME_AUTH_KEEPER_PROTOCOL_VERSION),
  leaseId: z.string().uuid(),
  keeperIncarnation: z.string().uuid(),
  anchorIncarnation: z.string().uuid(),
  workerIncarnation: z.string().uuid(),
  identity: runtimeAuthKeeperIdentitySchema,
  attemptPin: internalProviderAuthKeeperAttemptPinSchema,
  attemptPinHash: digest,
  leasePin: internalProviderAuthKeeperLeasePinSchema,
  leasePinHash: digest,
  binding: runtimeAuthKeeperRunBindingSchema.nullable(),
  endpointId: z.string().uuid(),
  capability: digest,
  phase,
  terminalProofId: z.string().uuid().nullable(),
  createdAt: time,
  updatedAt: time,
});
function validateLease(value: z.infer<typeof leaseObject>, context: z.RefinementCtx): void {
  const { attemptPin, leasePin, identity, binding } = value;
  if (
    value.updatedAt < value.createdAt ||
    value.leaseId !== leasePin.leaseId ||
    value.keeperIncarnation !== leasePin.keeperIncarnation ||
    value.anchorIncarnation !== leasePin.anchorIncarnation ||
    value.workerIncarnation !== leasePin.workerIncarnation ||
    value.attemptPinHash !== leasePin.attemptPinHash ||
    identity.hostId !== attemptPin.hostId ||
    identity.providerId !== attemptPin.providerId ||
    identity.profileId !== attemptPin.profileId ||
    identity.launchDigest !== attemptPin.launchDigest ||
    identity.originalEnrollmentId !== attemptPin.originalEnrollmentId ||
    identity.originalHostSessionId !== attemptPin.originalHostSessionId ||
    (value.phase === "prepared" && binding !== null) ||
    (value.phase === "bound" && (binding === null || identity.profileFingerprint === null)) ||
    (binding !== null &&
      (identity.profileFingerprint === null ||
        binding.ownerServerEpoch !== attemptPin.originalOwnerServerEpoch ||
        binding.runId !== attemptPin.runId ||
        binding.generation !== attemptPin.generation ||
        binding.deadlineAt !== attemptPin.deadlineAt)) ||
    (value.phase === "retired") !== (value.terminalProofId !== null)
  )
    context.addIssue({ code: "custom", message: "Invalid auth keeper lifecycle membership" });
}
export const runtimeAuthKeeperLeaseSchema = leaseObject.superRefine(validateLease);
const discoveryObject = leaseObject.omit({ capability: true });
export const runtimeAuthKeeperDiscoverySchema = discoveryObject.superRefine((value, context) =>
  validateLease({ ...value, capability: "0".repeat(64) }, context),
);
const challengeProof = z.strictObject({
  leaseId: z.string().uuid(),
  keeperIncarnation: z.string().uuid(),
  nonce: digest,
  challengeMac: digest,
});
const authorization = z.strictObject({
  leaseId: z.string().uuid(),
  keeperIncarnation: z.string().uuid(),
  nonce: digest,
  retirementMac: digest,
});
export const runtimeAuthKeeperControlRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({
    protocolVersion: z.literal(2),
    op: z.literal("challenge"),
    leaseId: z.string().uuid(),
    attemptPinHash: digest,
    leasePinHash: digest,
    currentAuthority: internalProviderAuthKeeperCurrentAuthoritySchema,
    nonce: digest,
  }),
  z.strictObject({
    protocolVersion: z.literal(2),
    op: z.literal("retire"),
    authorization,
    grant: runtimeAuthKeeperCleanupGrantSchema,
  }),
  z.strictObject({
    protocolVersion: z.literal(2),
    op: z.literal("ack-retirement-cas"),
    authorization,
    currentAuthority: internalProviderAuthKeeperCurrentAuthoritySchema,
    retirementCas: internalProviderAuthKeeperServerRetirementCasSchema,
  }),
]);
export const runtimeAuthKeeperReceiptSchema = z.strictObject({
  protocolVersion: z.literal(2),
  evidence: internalProviderAuthKeeperNativeRetirementEvidenceSchema,
  challengeNonce: digest,
  mac: digest,
});
export const runtimeAuthKeeperControlResponseSchema = z.union([
  z.strictObject({
    protocolVersion: z.literal(2),
    op: z.literal("challenge"),
    proof: challengeProof,
    phase,
    bindingScope: runtimeAuthKeeperRunBindingSchema.nullable(),
  }),
  z.strictObject({
    protocolVersion: z.literal(2),
    op: z.literal("retire"),
    outcome: z.literal("confirmed"),
    receipt: runtimeAuthKeeperReceiptSchema,
  }),
  z.strictObject({
    protocolVersion: z.literal(2),
    op: z.literal("retire"),
    outcome: z.literal("uncertain"),
  }),
  z.strictObject({
    protocolVersion: z.literal(2),
    op: z.literal("ack-retirement-cas"),
    acknowledged: z.literal(true),
  }),
]);
export type RuntimeAuthKeeperLease = z.infer<typeof runtimeAuthKeeperLeaseSchema>;
export type RuntimeAuthKeeperDiscovery = z.infer<typeof runtimeAuthKeeperDiscoverySchema>;
export type RuntimeAuthKeeperRunBinding = z.infer<typeof runtimeAuthKeeperRunBindingSchema>;
export type RuntimeAuthKeeperCleanupGrant = z.infer<typeof runtimeAuthKeeperCleanupGrantSchema>;
export type RuntimeAuthKeeperReceipt = z.infer<typeof runtimeAuthKeeperReceiptSchema>;
export type RuntimeAuthKeeperControlRequest = z.infer<typeof runtimeAuthKeeperControlRequestSchema>;
export type RuntimeAuthKeeperControlResponse = z.infer<
  typeof runtimeAuthKeeperControlResponseSchema
>;
