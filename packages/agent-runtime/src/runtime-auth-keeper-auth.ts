import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperCurrentAuthoritySchema,
  internalProviderAuthKeeperServerRetirementCasSchema,
  type InternalProviderAuthKeeperCurrentAuthority,
  type InternalProviderAuthKeeperServerRetirementCas,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  RUNTIME_AUTH_KEEPER_PROTOCOL_VERSION,
  runtimeAuthKeeperCleanupGrantSchema,
  runtimeAuthKeeperControlRequestSchema,
  runtimeAuthKeeperControlResponseSchema,
  runtimeAuthKeeperLeaseSchema,
  runtimeAuthKeeperReceiptSchema,
  type RuntimeAuthKeeperCleanupGrant,
  type RuntimeAuthKeeperControlRequest,
  type RuntimeAuthKeeperControlResponse,
  type RuntimeAuthKeeperLease,
  type RuntimeAuthKeeperReceipt,
} from "./runtime-auth-keeper-protocol.js";
const NONCE_TTL_MS = 30_000;
const MAX_OUTSTANDING_NONCES = 128;
export class RuntimeAuthKeeperAuthenticationError extends Error {
  constructor() {
    super("Auth keeper authentication failed");
    this.name = "RuntimeAuthKeeperAuthenticationError";
  }
}
function mac(capability: string, purpose: string, value: unknown): string {
  if (!/^[a-f0-9]{64}$/u.test(capability)) throw new RuntimeAuthKeeperAuthenticationError();
  return createHmac("sha256", Buffer.from(capability, "hex"))
    .update(
      internalProviderAuthKeeperCanonicalJson([
        "bb-private-auth-keeper",
        RUNTIME_AUTH_KEEPER_PROTOCOL_VERSION,
        purpose,
        value,
      ]),
    )
    .digest("hex");
}
function sameMac(actual: string, expected: string): boolean {
  return (
    /^[a-f0-9]{64}$/u.test(actual) &&
    timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"))
  );
}
function challengePayload(
  lease: RuntimeAuthKeeperLease,
  nonce: string,
  currentAuthority: InternalProviderAuthKeeperCurrentAuthority,
) {
  return {
    leaseId: lease.leaseId,
    keeperIncarnation: lease.keeperIncarnation,
    anchorIncarnation: lease.anchorIncarnation,
    workerIncarnation: lease.workerIncarnation,
    attemptPinHash: lease.attemptPinHash,
    leasePinHash: lease.leasePinHash,
    identity: lease.identity,
    binding: lease.binding,
    phase: lease.phase,
    nonce,
    currentAuthority,
  };
}
function retirementPayload(
  lease: RuntimeAuthKeeperLease,
  nonce: string,
  currentAuthority: InternalProviderAuthKeeperCurrentAuthority,
  grant: RuntimeAuthKeeperCleanupGrant,
) {
  return { ...challengePayload(lease, nonce, currentAuthority), grant };
}
function immutableLease(lease: RuntimeAuthKeeperLease) {
  const { phase, binding, terminalProofId, updatedAt, identity, ...fixed } = lease;
  void phase;
  void binding;
  void terminalProofId;
  void updatedAt;
  return { ...fixed, identity: { ...identity, profileFingerprint: null } };
}
function matchesCurrent(
  grant: RuntimeAuthKeeperCleanupGrant,
  current: InternalProviderAuthKeeperCurrentAuthority,
): boolean {
  return (
    grant.hostId === current.hostId &&
    grant.currentEnrollmentId === current.currentEnrollmentId &&
    grant.currentHostSessionId === current.currentHostSessionId &&
    grant.currentDaemonIncarnation === current.currentDaemonIncarnation
  );
}
function matchesGrant(
  lease: RuntimeAuthKeeperLease,
  grant: RuntimeAuthKeeperCleanupGrant,
  current: InternalProviderAuthKeeperCurrentAuthority,
): boolean {
  return (
    matchesCurrent(grant, current) &&
    grant.leaseId === lease.leaseId &&
    grant.leasePinHash === lease.leasePinHash &&
    grant.attemptPinHash === lease.attemptPinHash &&
    grant.originalEnrollmentId === lease.identity.originalEnrollmentId &&
    isDeepStrictEqual(grant.binding, lease.binding)
  );
}
export class RuntimeAuthKeeperLiveAuthentication {
  private lease: RuntimeAuthKeeperLease;
  private clockHighwater = 0;
  private readonly nonces = new Map<
    string,
    {
      issuedAt: number;
      expiresAt: number;
      consumed: boolean;
      currentAuthority: InternalProviderAuthKeeperCurrentAuthority;
    }
  >();
  constructor(
    lease: RuntimeAuthKeeperLease,
    private readonly now: () => number,
  ) {
    this.lease = runtimeAuthKeeperLeaseSchema.parse(lease);
  }
  updateLeaseSnapshot(input: RuntimeAuthKeeperLease): void {
    const next = runtimeAuthKeeperLeaseSchema.parse(input);
    const current = this.lease;
    if (
      !isDeepStrictEqual(immutableLease(next), immutableLease(current)) ||
      !(
        current.phase === next.phase ||
        (current.phase === "prepared" && ["bound", "retiring", "uncertain"].includes(next.phase)) ||
        (current.phase === "bound" && ["retiring", "uncertain"].includes(next.phase)) ||
        (current.phase === "retiring" && ["retired", "uncertain"].includes(next.phase)) ||
        (current.phase === "uncertain" && next.phase === "retiring")
      ) ||
      next.updatedAt < current.updatedAt ||
      (current.identity.profileFingerprint !== null &&
        current.identity.profileFingerprint !== next.identity.profileFingerprint) ||
      (current.binding !== null && !isDeepStrictEqual(current.binding, next.binding)) ||
      (current.phase === "retired" && !isDeepStrictEqual(current, next))
    )
      throw new RuntimeAuthKeeperAuthenticationError();
    this.lease = next;
  }
  private readClock(): number {
    const now = this.now();
    if (!Number.isSafeInteger(now) || now < 0 || now < this.clockHighwater)
      throw new RuntimeAuthKeeperAuthenticationError();
    this.clockHighwater = now;
    return now;
  }
  challenge(input: unknown): RuntimeAuthKeeperControlResponse {
    const request = runtimeAuthKeeperControlRequestSchema.parse(input);
    if (
      request.op !== "challenge" ||
      request.leaseId !== this.lease.leaseId ||
      request.attemptPinHash !== this.lease.attemptPinHash ||
      request.leasePinHash !== this.lease.leasePinHash ||
      request.currentAuthority.hostId !== this.lease.identity.hostId
    )
      throw new RuntimeAuthKeeperAuthenticationError();
    const now = this.readClock();
    for (const [nonce, entry] of this.nonces) if (entry.expiresAt <= now) this.nonces.delete(nonce);
    if (this.nonces.size >= MAX_OUTSTANDING_NONCES || this.nonces.has(request.nonce))
      throw new RuntimeAuthKeeperAuthenticationError();
    this.nonces.set(request.nonce, {
      issuedAt: now,
      expiresAt: now + NONCE_TTL_MS,
      consumed: false,
      currentAuthority: request.currentAuthority,
    });
    return {
      protocolVersion: 2,
      op: "challenge",
      phase: this.lease.phase,
      bindingScope: this.lease.binding,
      proof: {
        leaseId: this.lease.leaseId,
        keeperIncarnation: this.lease.keeperIncarnation,
        nonce: request.nonce,
        challengeMac: mac(
          this.lease.capability,
          "server-challenge",
          challengePayload(this.lease, request.nonce, request.currentAuthority),
        ),
      },
    };
  }
  private consume(nonce: string) {
    const entry = this.nonces.get(nonce);
    const consumed = entry?.consumed ?? true;
    if (entry !== undefined) entry.consumed = true;
    const now = this.readClock();
    if (entry === undefined || consumed || now < entry.issuedAt || now >= entry.expiresAt)
      throw new RuntimeAuthKeeperAuthenticationError();
    return { entry, now };
  }
  authenticateRetirementRequest(input: unknown): RuntimeAuthKeeperCleanupGrant {
    const request = runtimeAuthKeeperControlRequestSchema.parse(input);
    if (request.op !== "retire") throw new RuntimeAuthKeeperAuthenticationError();
    const { entry, now } = this.consume(request.authorization.nonce);
    const grant = request.grant;
    if (
      grant.expiresAt <= now ||
      grant.expiresAt > now + NONCE_TTL_MS ||
      request.authorization.leaseId !== this.lease.leaseId ||
      request.authorization.keeperIncarnation !== this.lease.keeperIncarnation ||
      !matchesGrant(this.lease, grant, entry.currentAuthority) ||
      !sameMac(
        request.authorization.retirementMac,
        mac(
          this.lease.capability,
          "client-retirement",
          retirementPayload(this.lease, request.authorization.nonce, entry.currentAuthority, grant),
        ),
      )
    )
      throw new RuntimeAuthKeeperAuthenticationError();
    return structuredClone(grant);
  }
  authenticateResourceAcknowledgement(
    input: unknown,
  ): InternalProviderAuthKeeperServerRetirementCas {
    const request = runtimeAuthKeeperControlRequestSchema.parse(input);
    if (request.op !== "ack-retirement-cas") throw new RuntimeAuthKeeperAuthenticationError();
    const { entry } = this.consume(request.authorization.nonce);
    if (
      request.authorization.leaseId !== this.lease.leaseId ||
      request.authorization.keeperIncarnation !== this.lease.keeperIncarnation ||
      !isDeepStrictEqual(request.currentAuthority, entry.currentAuthority) ||
      request.retirementCas.attemptPinHash !== this.lease.attemptPinHash ||
      request.retirementCas.leasePinHash !== this.lease.leasePinHash ||
      !sameMac(
        request.authorization.retirementMac,
        mac(this.lease.capability, "client-resource-ack", {
          ...challengePayload(this.lease, request.authorization.nonce, entry.currentAuthority),
          retirementCas: request.retirementCas,
        }),
      )
    )
      throw new RuntimeAuthKeeperAuthenticationError();
    return request.retirementCas;
  }
}
export class RuntimeAuthKeeperCleanupChallenge {
  private lease: RuntimeAuthKeeperLease;
  private readonly currentAuthority: InternalProviderAuthKeeperCurrentAuthority;
  private readonly nonce = randomBytes(32).toString("hex");
  private accepted = false;
  private consumed = false;
  private verified = false;
  private grant: RuntimeAuthKeeperCleanupGrant | null = null;
  private readonly createdAt: number;
  private clockHighwater: number;
  constructor(
    lease: RuntimeAuthKeeperLease,
    currentAuthority: InternalProviderAuthKeeperCurrentAuthority,
    private readonly now: () => number,
  ) {
    this.lease = runtimeAuthKeeperLeaseSchema.parse(lease);
    this.currentAuthority =
      internalProviderAuthKeeperCurrentAuthoritySchema.parse(currentAuthority);
    this.createdAt = now();
    this.clockHighwater = this.createdAt;
    if (
      !Number.isSafeInteger(this.createdAt) ||
      this.createdAt < 0 ||
      this.currentAuthority.hostId !== lease.identity.hostId
    )
      throw new RuntimeAuthKeeperAuthenticationError();
  }
  private fresh(): number {
    const now = this.now();
    if (!Number.isSafeInteger(now) || now < this.clockHighwater)
      throw new RuntimeAuthKeeperAuthenticationError();
    this.clockHighwater = now;
    if (now >= this.createdAt + NONCE_TTL_MS) throw new RuntimeAuthKeeperAuthenticationError();
    return now;
  }
  request(): RuntimeAuthKeeperControlRequest {
    return {
      protocolVersion: 2,
      op: "challenge",
      leaseId: this.lease.leaseId,
      attemptPinHash: this.lease.attemptPinHash,
      leasePinHash: this.lease.leasePinHash,
      currentAuthority: this.currentAuthority,
      nonce: this.nonce,
    };
  }
  accept(input: unknown): void {
    this.fresh();
    const response = runtimeAuthKeeperControlResponseSchema.parse(input);
    if (
      this.accepted ||
      response.op !== "challenge" ||
      response.proof.leaseId !== this.lease.leaseId ||
      response.proof.keeperIncarnation !== this.lease.keeperIncarnation ||
      response.proof.nonce !== this.nonce
    )
      throw new RuntimeAuthKeeperAuthenticationError();
    const observed = { ...this.lease, binding: response.bindingScope, phase: response.phase };
    if (
      !sameMac(
        response.proof.challengeMac,
        mac(
          this.lease.capability,
          "server-challenge",
          challengePayload(observed, this.nonce, this.currentAuthority),
        ),
      )
    )
      throw new RuntimeAuthKeeperAuthenticationError();
    this.lease = observed;
    this.accepted = true;
  }
  bindingObservation() {
    this.fresh();
    if (!this.accepted) throw new RuntimeAuthKeeperAuthenticationError();
    return { kind: "observed", binding: structuredClone(this.lease.binding) } satisfies {
      kind: "observed";
      binding: RuntimeAuthKeeperLease["binding"];
    };
  }
  retirement(input: RuntimeAuthKeeperCleanupGrant): RuntimeAuthKeeperControlRequest {
    const now = this.fresh();
    const grant = runtimeAuthKeeperCleanupGrantSchema.parse(input);
    if (
      !this.accepted ||
      this.consumed ||
      grant.expiresAt <= now ||
      grant.expiresAt > now + NONCE_TTL_MS ||
      !matchesGrant(this.lease, grant, this.currentAuthority)
    )
      throw new RuntimeAuthKeeperAuthenticationError();
    this.consumed = true;
    this.grant = grant;
    return {
      protocolVersion: 2,
      op: "retire",
      grant,
      authorization: {
        leaseId: this.lease.leaseId,
        keeperIncarnation: this.lease.keeperIncarnation,
        nonce: this.nonce,
        retirementMac: mac(
          this.lease.capability,
          "client-retirement",
          retirementPayload(this.lease, this.nonce, this.currentAuthority, grant),
        ),
      },
    };
  }
  resourceAcknowledgement(
    input: InternalProviderAuthKeeperServerRetirementCas,
  ): RuntimeAuthKeeperControlRequest {
    this.fresh();
    const retirementCas = internalProviderAuthKeeperServerRetirementCasSchema.parse(input);
    if (
      !this.accepted ||
      this.consumed ||
      retirementCas.attemptPinHash !== this.lease.attemptPinHash ||
      retirementCas.leasePinHash !== this.lease.leasePinHash
    )
      throw new RuntimeAuthKeeperAuthenticationError();
    this.consumed = true;
    return {
      protocolVersion: 2,
      op: "ack-retirement-cas",
      currentAuthority: this.currentAuthority,
      retirementCas,
      authorization: {
        leaseId: this.lease.leaseId,
        keeperIncarnation: this.lease.keeperIncarnation,
        nonce: this.nonce,
        retirementMac: mac(this.lease.capability, "client-resource-ack", {
          ...challengePayload(this.lease, this.nonce, this.currentAuthority),
          retirementCas,
        }),
      },
    };
  }
  verifyRetirementReceipt(input: unknown): RuntimeAuthKeeperReceipt {
    this.fresh();
    if (!this.accepted || !this.consumed || this.verified || this.grant === null)
      throw new RuntimeAuthKeeperAuthenticationError();
    const receipt = runtimeAuthKeeperReceiptSchema.parse(input);
    const { mac: signature, ...payload } = receipt;
    const evidence = receipt.evidence;
    if (
      receipt.challengeNonce !== this.nonce ||
      evidence.leaseId !== this.lease.leaseId ||
      evidence.keeperIncarnation !== this.lease.keeperIncarnation ||
      evidence.anchorIncarnation !== this.lease.anchorIncarnation ||
      evidence.workerIncarnation !== this.lease.workerIncarnation ||
      evidence.attemptPinHash !== this.lease.attemptPinHash ||
      !isDeepStrictEqual(evidence.binding, this.grant.binding) ||
      evidence.cleanupGrantId !== this.grant.grantId ||
      evidence.cleanupAuthorityDigest !==
        createHash("sha256")
          .update(
            internalProviderAuthKeeperHashInput(
              INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.cleanupAuthority,
              this.grant,
            ),
          )
          .digest("hex") ||
      evidence.retiredAt > this.clockHighwater ||
      !sameMac(
        signature,
        mac(this.lease.capability, "server-retirement-receipt", {
          receipt: payload,
          grant: this.grant,
        }),
      )
    )
      throw new RuntimeAuthKeeperAuthenticationError();
    this.verified = true;
    return receipt;
  }
}
export { mac as internal_DO_NOT_USE_runtimeAuthKeeperMac };
