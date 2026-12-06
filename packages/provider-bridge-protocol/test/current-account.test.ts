import { describe, expect, it } from "vitest";
import { providerAccountBindingSnapshotSchema } from "@bb/domain";
import {
  bridgeCapabilitiesSchema,
  bridgeExecutionOptionsSchema,
  modelListParamsSchema,
  providerAccountCurrentParamsSchema,
  threadIdentityResultSchema,
} from "../src/index.js";

const identity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "a".repeat(64) },
  account: { id: "account-a", userId: "user-a" },
} as const;
const binding = providerAccountBindingSnapshotSchema.parse({
  bindingId: "binding-a",
  revision: 1,
  hostId: "host-a",
  providerId: "fake",
  identity,
});

describe("current account transport", () => {
  it("keeps old bridges unbound and requires explicit current-account capability", () => {
    expect(bridgeCapabilitiesSchema.parse({}).experimental_currentAccount).toBe(
      false,
    );
    expect(modelListParamsSchema.parse({})).toEqual({});
    expect(
      bridgeExecutionOptionsSchema.parse({
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      }).accountBinding,
    ).toBeUndefined();
  });
  it("requires the actual workspace for capture and carries exact typed validation evidence", () => {
    expect(
      providerAccountCurrentParamsSchema.safeParse({ providerId: "fake" })
        .success,
    ).toBe(false);
    expect(
      providerAccountCurrentParamsSchema.parse({
        providerId: "fake",
        cwd: "/workspace",
      }).accountBinding,
    ).toBeNull();
    expect(
      providerAccountCurrentParamsSchema.parse({
        providerId: "fake",
        cwd: "/workspace",
        accountBinding: binding,
      }).accountBinding,
    ).toEqual(binding);
    expect(
      modelListParamsSchema.parse({
        cwd: "/workspace",
        accountBinding: binding,
      }).accountBinding,
    ).toEqual(binding);
  });
  it("retains native identity receipts and rejects credentials disguised as identity evidence", () => {
    expect(
      threadIdentityResultSchema.parse({
        providerThreadId: "native-a",
        accountIdentity: identity,
      }).accountIdentity,
    ).toEqual(identity);
    expect(
      threadIdentityResultSchema.safeParse({
        providerThreadId: "native-a",
        accountIdentity: {
          ...identity,
          profile: { kind: "current", path: "/secret/home" },
        },
      }).success,
    ).toBe(false);
    expect(
      providerAccountBindingSnapshotSchema.safeParse({
        ...binding,
        identity: {
          ...identity,
          account: { ...identity.account, token: "synthetic-secret" },
        },
      }).success,
    ).toBe(false);
  });
});
