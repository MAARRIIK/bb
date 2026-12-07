import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperCurrentAuthoritySchema,
  internalProviderAuthKeeperRenewalAuthoritySchema,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperProofFactHashInput,
} from "@bb/domain/internal-provider-auth-keeper";

const requestSchema = z.strictObject({
  attemptPin: internalProviderAuthKeeperAttemptPinSchema,
  attemptPinHash: z.string().regex(/^[a-f0-9]{64}$/u),
  renewalAuthority: internalProviderAuthKeeperRenewalAuthoritySchema.nullable(),
  currentAuthority: internalProviderAuthKeeperCurrentAuthoritySchema,
});
type Request = z.infer<typeof requestSchema>;
const authorities = new WeakMap<
  object,
  {
    request: Request;
    signal: AbortSignal;
    isCurrent(): boolean;
    now(): number;
    highwater: number;
    stopAt: number;
  }
>();
class CleanupPreparationAuthority {
  #opaque = true;
  constructor() {
    Object.freeze(this);
  }
  recognized(): boolean {
    return this.#opaque && authorities.has(this);
  }
}
export type RuntimeAuthKeeperCleanupPreparationAuthority = CleanupPreparationAuthority;
export class RuntimeAuthKeeperCleanupPreparationError extends Error {
  constructor() {
    super("Auth keeper cleanup preparation is uncertain");
    this.name = "RuntimeAuthKeeperCleanupPreparationError";
  }
}
function sha(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}
export function createRuntimeAuthKeeperCleanupPreparationAuthority(options: {
  request: Request;
  currentAuthority: z.infer<typeof internalProviderAuthKeeperCurrentAuthoritySchema>;
  signal: AbortSignal;
  isCurrent(): boolean;
}): RuntimeAuthKeeperCleanupPreparationAuthority {
  const now = performance.now.bind(performance);
  const capturedAt = now();
  if (!Number.isFinite(capturedAt) || capturedAt < 0 || !Number.isFinite(capturedAt + 10_000))
    throw new RuntimeAuthKeeperCleanupPreparationError();
  const request = requestSchema.parse(options.request);
  const actual = internalProviderAuthKeeperCurrentAuthoritySchema.parse(options.currentAuthority);
  if (
    options.signal.aborted ||
    !options.isCurrent() ||
    !isDeepStrictEqual(request.currentAuthority, actual) ||
    request.attemptPin.hostId !== actual.hostId ||
    request.attemptPinHash !==
      sha(
        internalProviderAuthKeeperHashInput(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
          request.attemptPin,
        ),
      )
  )
    throw new RuntimeAuthKeeperCleanupPreparationError();
  const renewal = request.renewalAuthority;
  if (renewal !== null) {
    const { grant, retirementCas, previousProof } = renewal;
    const attempt = request.attemptPin;
    if (
      grant.nextAttemptPinHash !== request.attemptPinHash ||
      grant.hostId !== attempt.hostId ||
      grant.providerId !== attempt.providerId ||
      grant.profileId !== attempt.profileId ||
      grant.currentEnrollmentId !== attempt.originalEnrollmentId ||
      grant.currentHostSessionId !== attempt.originalHostSessionId ||
      grant.currentDaemonIncarnation !== attempt.originalDaemonIncarnation ||
      retirementCas.evidenceDigest !==
        sha(internalProviderAuthKeeperProofFactHashInput(previousProof))
    )
      throw new RuntimeAuthKeeperCleanupPreparationError();
  }
  const authority = new CleanupPreparationAuthority();
  authorities.set(authority, {
    request: structuredClone(request),
    signal: options.signal,
    isCurrent: options.isCurrent,
    now,
    highwater: capturedAt,
    stopAt: capturedAt + 10_000,
  });
  return authority;
}
export function internal_DO_NOT_USE_runtimeAuthKeeperReadCleanupPreparationAuthority(
  authority: RuntimeAuthKeeperCleanupPreparationAuthority,
): Request {
  const held = authorities.get(authority);
  if (held === undefined) throw new RuntimeAuthKeeperCleanupPreparationError();
  const now = held.now();
  if (
    !Number.isFinite(now) ||
    now < held.highwater ||
    now >= held.stopAt ||
    held.signal.aborted ||
    !held.isCurrent()
  )
    throw new RuntimeAuthKeeperCleanupPreparationError();
  held.highwater = now;
  return structuredClone(held.request);
}
