import { expect, it } from "vitest";
import {
  providerProfileSignInAdmissionSchema,
  providerProfileSignInContextParamsSchema,
  providerProfileSignInContextResultSchema,
  providerProfileSignInViewSchema,
} from "../src/index.js";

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
const base = {
  runId: admission.runId,
  generation: admission.generation,
  bridgeEpoch: admission.bridgeEpoch,
  profileId: admission.profileId,
  deadlineAt: admission.deadlineAt,
};
const prompt = {
  kind: "device-code",
  verificationUrl: "https://auth.openai.com/codex/device",
  userCode: "SYNTHETIC-CODE",
};

it("retains the exact frozen native tuple with no injected defaults, paths, credentials or unsupported provider", () => {
  expect(providerProfileSignInAdmissionSchema.parse(admission)).toEqual(
    admission,
  );
  for (const field of Object.keys(admission)) {
    const incomplete = Object.fromEntries(
      Object.entries(admission).filter(([key]) => key !== field),
    );
    expect(
      providerProfileSignInAdmissionSchema.safeParse(incomplete).success,
    ).toBe(false);
  }
  for (const extra of [
    { cwd: "/secret" },
    { home: "/secret" },
    { env: {} },
    { nativeLoginId: "secret" },
    { token: "secret" },
    { accountProfile: { kind: "current" } },
  ])
    expect(
      providerProfileSignInAdmissionSchema.safeParse({ ...admission, ...extra })
        .success,
    ).toBe(false);
  for (const invalid of [
    { providerId: "other" },
    { generation: 0 },
    { generation: 1.5 },
    { deadlineAt: -1 },
    { profileId: "current" },
    { profileFingerprint: "wrong" },
    { bridgeEpoch: "wrong" },
  ])
    expect(
      providerProfileSignInAdmissionSchema.safeParse({
        ...admission,
        ...invalid,
      }).success,
    ).toBe(false);
});

it("keeps context metadata independent of admission and rejects native homes or identity evidence", () => {
  expect(
    providerProfileSignInContextParamsSchema.parse({
      providerId: "codex",
      profileId: admission.profileId,
    }),
  ).toEqual({ providerId: "codex", profileId: admission.profileId });
  expect(
    providerProfileSignInContextResultSchema.parse({
      bridgeEpoch: admission.bridgeEpoch,
      profileFingerprint: admission.profileFingerprint,
    }),
  ).toEqual({
    bridgeEpoch: admission.bridgeEpoch,
    profileFingerprint: admission.profileFingerprint,
  });
  for (const extra of [
    { home: "/secret" },
    { nativeMessage: "secret" },
    { accountIdentity: {} },
    { token: "secret" },
  ])
    expect(
      providerProfileSignInContextResultSchema.safeParse({
        bridgeEpoch: admission.bridgeEpoch,
        profileFingerprint: admission.profileFingerprint,
        ...extra,
      }).success,
    ).toBe(false);
});

it("admits only bounded device prompt while waiting and represents real quiescence rather than elapsed deadlines", () => {
  expect(
    providerProfileSignInViewSchema.parse({
      ...base,
      state: "waiting",
      quiescent: false,
      prompt,
    }),
  ).toEqual({ ...base, state: "waiting", quiescent: false, prompt });
  for (const state of ["starting", "closing"])
    expect(
      providerProfileSignInViewSchema.safeParse({
        ...base,
        state,
        quiescent: false,
      }).success,
    ).toBe(true);
  for (const state of ["awaiting_capture", "cancelled", "expired", "failed"]) {
    expect(
      providerProfileSignInViewSchema.safeParse({
        ...base,
        state,
        quiescent: true,
      }).success,
    ).toBe(true);
    expect(
      providerProfileSignInViewSchema.safeParse({
        ...base,
        state,
        quiescent: false,
      }).success,
    ).toBe(false);
    expect(
      providerProfileSignInViewSchema.safeParse({
        ...base,
        state,
        quiescent: true,
        prompt,
      }).success,
    ).toBe(false);
  }
  for (const quiescent of [true, false])
    expect(
      providerProfileSignInViewSchema.safeParse({
        ...base,
        state: "interrupted",
        quiescent,
        reason: "quiescence_unknown",
      }).success,
    ).toBe(true);
  expect(
    providerProfileSignInViewSchema.safeParse({
      ...base,
      state: "waiting",
      quiescent: true,
      prompt,
    }).success,
  ).toBe(false);
});

it("rejects secret fields, unreviewed URLs, native login IDs and free-text errors at either view level", () => {
  const waiting = { ...base, state: "waiting", quiescent: false, prompt };
  for (const extra of [
    { token: "secret" },
    { loginId: "native-login" },
    { nativeMessage: "secret" },
    { error: "secret" },
    { reason: "secret raw message" },
    { home: "/secret" },
  ])
    expect(
      providerProfileSignInViewSchema.safeParse({ ...waiting, ...extra })
        .success,
    ).toBe(false);
  for (const extra of [
    { token: "secret" },
    { loginId: "native-login" },
    { authUrl: "https://secret.invalid" },
    { expiresAt: 1234 },
  ])
    expect(
      providerProfileSignInViewSchema.safeParse({
        ...waiting,
        prompt: { ...prompt, ...extra },
      }).success,
    ).toBe(false);
  for (const verificationUrl of [
    "http://auth.openai.com/codex/device",
    "https://other.invalid/codex/device",
    "https://auth.openai.com/other",
    "https://auth.openai.com/codex/device?token=secret",
    "https://user:secret@auth.openai.com/codex/device",
  ])
    expect(
      providerProfileSignInViewSchema.safeParse({
        ...waiting,
        prompt: { ...prompt, verificationUrl },
      }).success,
    ).toBe(false);
});
