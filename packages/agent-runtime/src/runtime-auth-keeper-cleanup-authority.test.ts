import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperCurrentAuthoritySchema,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  createRuntimeAuthKeeperCleanupPreparationAuthority,
  internal_DO_NOT_USE_runtimeAuthKeeperReadCleanupPreparationAuthority as read,
} from "./runtime-auth-keeper-cleanup-authority.js";
function fixture() {
  const attemptPin = internalProviderAuthKeeperAttemptPinSchema.parse({
    version: 1,
    hostId: "test_host",
    providerId: "codex",
    profileId: "profile_11111111-1111-4111-8111-111111111111",
    runId: "run_original",
    generation: 1,
    originalOwnerServerEpoch: randomUUID(),
    originalHostSessionId: "old_session",
    originalEnrollmentId: "test:testHost",
    originalDaemonIncarnation: randomUUID(),
    deadlineAt: 1,
    launchDigest: "a".repeat(64),
  });
  const currentAuthority = internalProviderAuthKeeperCurrentAuthoritySchema.parse({
    hostId: attemptPin.hostId,
    currentEnrollmentId: "rotated:credential",
    currentHostSessionId: "new_session",
    currentDaemonIncarnation: randomUUID(),
  });
  return {
    request: {
      attemptPin,
      attemptPinHash: createHash("sha256")
        .update(
          internalProviderAuthKeeperHashInput(
            INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
            attemptPin,
          ),
        )
        .digest("hex"),
      renewalAuthority: null,
      currentAuthority,
    },
    currentAuthority,
    signal: new AbortController().signal,
    isCurrent: () => true,
  };
}
it("holds historical original attempt unchanged while authorizing only exact independent current cleanup closure", () => {
  const options = fixture();
  const authority = createRuntimeAuthKeeperCleanupPreparationAuthority(options);
  expect(read(authority)).toEqual(options.request);
  options.request.attemptPin.runId = "mutated_after_capture";
  expect(read(authority).attemptPin.runId).toBe("run_original");
});
it("denies body current authority substitution and altered canonical attempt hash", () => {
  const options = fixture();
  expect(() =>
    createRuntimeAuthKeeperCleanupPreparationAuthority({
      ...options,
      currentAuthority: { ...options.currentAuthority, currentEnrollmentId: "foreign" },
    }),
  ).toThrow();
  expect(() =>
    createRuntimeAuthKeeperCleanupPreparationAuthority({
      ...options,
      request: { ...options.request, attemptPinHash: "b".repeat(64) },
    }),
  ).toThrow();
});
it("never renews the fixed metadata budget by repeated reads", () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  try {
    const authority = createRuntimeAuthKeeperCleanupPreparationAuthority(fixture());
    vi.advanceTimersByTime(8_900);
    expect(read(authority).attemptPin.runId).toBe("run_original");
    vi.advanceTimersByTime(1_100);
    expect(() => read(authority)).toThrow();
  } finally {
    vi.useRealTimers();
  }
});
it("denies cancelled or disconnected closure after zero-IO admission", () => {
  const abort = new AbortController();
  let current = true;
  const authority = createRuntimeAuthKeeperCleanupPreparationAuthority({
    ...fixture(),
    signal: abort.signal,
    isCurrent: () => current,
  });
  current = false;
  expect(() => read(authority)).toThrow();
  current = true;
  abort.abort();
  expect(() => read(authority)).toThrow();
});
it("fails closed when the monotonic authority moves backwards", () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);
  try {
    const authority = createRuntimeAuthKeeperCleanupPreparationAuthority(fixture());
    clock.mockReturnValue(99);
    expect(() => read(authority)).toThrow();
  } finally {
    clock.mockRestore();
    vi.useRealTimers();
  }
});
