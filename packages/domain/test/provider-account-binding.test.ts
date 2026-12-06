import { describe, expect, it } from "vitest";
import {
  providerAccountBindingSnapshotSchema,
  providerAccountProfileIdSchema,
  providerAccountProfileSelectorSchema,
  providerCurrentAccountIdentitySchema,
} from "../src/index.js";

const profileId = "profile_12345678-1234-4234-8234-123456789abc";
const current = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "a".repeat(64) },
  account: { id: "workspace", userId: "user" },
};

describe("provider account profile contracts", () => {
  it("preserves the current identity JSON shape and selector", () => {
    expect(
      JSON.stringify(providerCurrentAccountIdentitySchema.parse(current)),
    ).toBe(JSON.stringify(current));
    expect(
      providerAccountProfileSelectorSchema.parse({ kind: "current" }),
    ).toEqual({ kind: "current" });
    expect(
      providerAccountProfileSelectorSchema.safeParse({
        kind: "current",
        profileId,
      }).success,
    ).toBe(false);
  });

  it("preserves a registered profile selector and identity in a binding snapshot", () => {
    const selector = { kind: "registered", profileId };
    const identity = {
      ...current,
      profile: { ...selector, fingerprint: "b".repeat(64) },
    };
    expect(providerAccountProfileSelectorSchema.parse(selector)).toEqual(
      selector,
    );
    expect(providerCurrentAccountIdentitySchema.parse(identity)).toEqual(
      identity,
    );
    const snapshot = {
      bindingId: "binding",
      revision: 1,
      hostId: "host",
      providerId: "codex",
      identity,
    };
    expect(
      providerAccountBindingSnapshotSchema.parse(
        JSON.parse(JSON.stringify(snapshot)),
      ),
    ).toEqual(snapshot);
  });

  it("accepts only canonical opaque profile UUIDv4 identifiers", () => {
    expect(providerAccountProfileIdSchema.parse(profileId)).toBe(profileId);
    for (const invalid of [
      "",
      "current",
      "../profile",
      profileId.toUpperCase(),
      " " + profileId,
      profileId + "/child",
      profileId.replace("-4234-", "-1234-"),
      profileId.replace("-8234-", "-7234-"),
    ]) {
      expect(providerAccountProfileIdSchema.safeParse(invalid).success).toBe(
        false,
      );
      expect(
        providerAccountProfileSelectorSchema.safeParse({
          kind: "registered",
          profileId: invalid,
        }).success,
      ).toBe(false);
    }
  });

  it("rejects profile paths, credentials, missing IDs and malformed fingerprints", () => {
    for (const selector of [
      { kind: "registered" },
      { kind: "registered", profileId, home: "/tmp/private" },
      { kind: "current", path: "/tmp/private" },
      { kind: "registered", profileId, token: "secret" },
    ])
      expect(
        providerAccountProfileSelectorSchema.safeParse(selector).success,
      ).toBe(false);
    for (const profile of [
      { kind: "registered", fingerprint: "a".repeat(64) },
      { kind: "registered", profileId, fingerprint: "A".repeat(64) },
      { kind: "registered", profileId, fingerprint: "a".repeat(63) },
      {
        kind: "registered",
        profileId,
        fingerprint: "a".repeat(64),
        home: "/tmp/private",
      },
      { kind: "current", profileId, fingerprint: "a".repeat(64) },
    ])
      expect(
        providerCurrentAccountIdentitySchema.safeParse({ ...current, profile })
          .success,
      ).toBe(false);
  });
});
