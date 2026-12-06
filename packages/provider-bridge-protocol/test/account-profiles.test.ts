import { describe, expect, it } from "vitest";
import { providerAccountBindingSnapshotSchema } from "@bb/domain";
import {
  assertProviderAccountProfileIdentity,
  bridgeCapabilitiesSchema,
  providerAccountCurrentParamsSchema,
  providerAccountProfilesListParamsSchema,
  providerAccountProfilesCreateParamsSchema,
  providerAccountProfilesRevokeParamsSchema,
  providerAccountProfilesListResultSchema,
  providerAccountProfilesCreateResultSchema,
  providerAccountProfilesRevokeResultSchema,
  resolveProviderAccountProfileSelector,
} from "../src/index.js";

const profileId = "profile_12345678-1234-4123-8123-123456789abc";
const otherProfileId = "profile_12345678-1234-4123-9123-123456789abc";
const registeredIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "registered", profileId, fingerprint: "a".repeat(64) },
  account: { id: "account-a", userId: "user-a" },
} as const;
const binding = providerAccountBindingSnapshotSchema.parse({
  bindingId: "binding-a",
  revision: 1,
  hostId: "host-a",
  providerId: "fake",
  identity: registeredIdentity,
});

describe("registered account profile protocol boundaries", () => {
  it("keeps legacy omitted selectors current without overriding an accepted registered binding", () => {
    expect(
      bridgeCapabilitiesSchema.parse({}).experimental_accountProfiles,
    ).toBe(false);
    expect(resolveProviderAccountProfileSelector({})).toEqual({
      kind: "current",
    });
    const parsed = providerAccountCurrentParamsSchema.parse({
      providerId: "fake",
      cwd: "/workspace",
      accountBinding: binding,
    });
    expect(parsed.accountProfile).toBeUndefined();
    expect(resolveProviderAccountProfileSelector(parsed)).toEqual({
      kind: "registered",
      profileId,
    });
    for (const accountProfile of [
      { kind: "current" },
      { kind: "registered", profileId: otherProfileId },
    ] as const) {
      expect(() =>
        resolveProviderAccountProfileSelector({
          accountBinding: binding,
          accountProfile,
        }),
      ).toThrow("does not match the accepted binding");
    }
  });

  it("rejects profile receipt substitution even when the account evidence is otherwise well formed", () => {
    expect(() =>
      assertProviderAccountProfileIdentity(
        { kind: "registered", profileId },
        registeredIdentity,
      ),
    ).not.toThrow();
    expect(() =>
      assertProviderAccountProfileIdentity(
        { kind: "registered", profileId: otherProfileId },
        registeredIdentity,
      ),
    ).toThrow("does not match the selected profile");
    expect(() =>
      assertProviderAccountProfileIdentity(
        { kind: "current" },
        registeredIdentity,
      ),
    ).toThrow("does not match the selected profile");
  });

  it("admits only opaque IDs and operation fields for registry management", () => {
    const schemas = [
      providerAccountProfilesListParamsSchema,
      providerAccountProfilesCreateParamsSchema,
    ];
    for (const schema of schemas) {
      expect(schema.parse({ providerId: "fake" })).toEqual({
        providerId: "fake",
      });
      for (const extra of [
        { cwd: "/secret" },
        { home: "/secret" },
        { envVars: { CODEX_HOME: "/secret" } },
        { providerOptions: { home: "/secret" } },
      ])
        expect(schema.safeParse({ providerId: "fake", ...extra }).success).toBe(
          false,
        );
    }
    expect(
      providerAccountProfilesRevokeParamsSchema.parse({
        providerId: "fake",
        profileId,
      }),
    ).toEqual({ providerId: "fake", profileId });
    expect(
      providerAccountProfilesRevokeParamsSchema.safeParse({
        providerId: "fake",
        profileId: "../../secret",
      }).success,
    ).toBe(false);
    expect(
      providerAccountProfilesRevokeParamsSchema.safeParse({
        providerId: "fake",
        profileId,
        envVars: {},
      }).success,
    ).toBe(false);
  });

  it("keeps registry receipts free of local homes, credentials and unknown states", () => {
    expect(
      providerAccountProfilesListResultSchema.parse([
        { profileId, state: "registered" },
      ]),
    ).toEqual([{ profileId, state: "registered" }]);
    expect(
      providerAccountProfilesCreateResultSchema.parse({ profileId }),
    ).toEqual({ profileId });
    expect(
      providerAccountProfilesRevokeResultSchema.parse({ ok: true }),
    ).toEqual({ ok: true });
    expect(
      providerAccountProfilesListResultSchema.safeParse([
        { profileId, state: "registered", home: "/secret" },
      ]).success,
    ).toBe(false);
    expect(
      providerAccountProfilesListResultSchema.safeParse([
        { profileId, state: "logged-in" },
      ]).success,
    ).toBe(false);
    expect(
      providerAccountProfilesCreateResultSchema.safeParse({
        profileId,
        token: "synthetic-secret",
      }).success,
    ).toBe(false);
    expect(
      providerAccountProfilesRevokeResultSchema.safeParse({
        ok: true,
        profileId,
      }).success,
    ).toBe(false);
  });
});
