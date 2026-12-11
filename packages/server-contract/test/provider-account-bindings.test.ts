import { describe, expect, it } from "vitest";
import {
  providerAccountBindingScopeSchema,
  providerAccountProfilesScopeSchema,
  providerAccountBindingCaptureRequestSchema,
  providerAccountProfileRevokeRequestSchema,
  providerAccountBindingInfoSchema,
  providerAccountRegistryScopeSchema,
  providerAccountRegistryReadScopeSchema,
  providerAccountProfileLogoutRequestSchema,
  providerProfileSignInResponseSchema,
  providerAccountRegistryRenameRequestSchema,
  providerAccountRegistryEntryRequestSchema,
  providerAccountRegistryDefaultRequestSchema,
  providerAccountRegistryResponseSchema,
  createThreadRequestSchema,
} from "../src/index.js";

const binding = {
  bindingId: "binding",
  hostId: "host",
  providerId: "codex",
  revision: 1,
  profileKind: "current",
  profileId: null,
  createdAt: 1,
  revokedAt: null,
};

describe("provider account binding public contract", () => {
  it("allows host-pinned registry reads before provisioning without weakening mutation scopes", () => {
    expect(
      providerAccountRegistryReadScopeSchema.parse({ expectedHostId: "host" }),
    ).toEqual({ expectedHostId: "host" });
    expect(providerAccountRegistryReadScopeSchema.safeParse({}).success).toBe(
      false,
    );
    for (const [schema, body] of [
      [
        providerAccountRegistryRenameRequestSchema,
        { accountRef: "ref", displayName: "Name" },
      ],
      [providerAccountRegistryEntryRequestSchema, { accountRef: "ref" }],
      [providerAccountRegistryDefaultRequestSchema, { accountRef: null }],
    ] as const)
      expect(
        schema.safeParse({ expectedHostId: "host", ...body }).success,
      ).toBe(false);
  });
  it("requires logout replay identity and rejects cross-purpose success and device prompts", () => {
    const request = {
      environmentId: "env",
      expectedHostId: "host",
      profileId: "profile_00000000-0000-4000-8000-000000000001",
      clientRequestId: "logout-request",
    };
    expect(providerAccountProfileLogoutRequestSchema.parse(request)).toEqual(
      request,
    );
    expect(
      providerAccountProfileLogoutRequestSchema.safeParse({
        ...request,
        clientRequestId: undefined,
      }).success,
    ).toBe(false);
    const view = {
      operation: "logout",
      runId: "run",
      hostId: "host",
      providerId: "codex",
      profileId: request.profileId,
      generation: 1,
      state: "logged_out",
      deadlineAt: 100,
      quiescent: true,
      reason: null,
      capturedBindingId: null,
    };
    expect(providerProfileSignInResponseSchema.parse(view)).toEqual(view);
    for (const invalid of [
      { ...view, operation: undefined },
      { ...view, quiescent: false },
      { ...view, capturedBindingId: "binding" },
      ...["waiting", "awaiting_capture", "capturing", "captured"].map(
        (state) => ({ ...view, state }),
      ),
      {
        ...view,
        prompt: {
          kind: "device-code",
          userCode: "code",
          verificationUrl: "https://auth.openai.com/codex/device",
        },
      },
    ])
      expect(
        providerProfileSignInResponseSchema.safeParse(invalid).success,
      ).toBe(false);
  });
  it("supports an exact host pin for profile list/create without accepting native paths", () => {
    for (const body of [
      { environmentId: "env" },
      { environmentId: "env", expectedHostId: "host" },
    ])
      expect(providerAccountProfilesScopeSchema.parse(body)).toEqual(body);
    for (const extra of [
      { expectedHostId: "" },
      { home: "/private" },
      { profileId: "guessed" },
    ])
      expect(
        providerAccountProfilesScopeSchema.safeParse({
          environmentId: "env",
          ...extra,
        }).success,
      ).toBe(false);
  });
  it("keeps UI policy explicit and rejects invented successful auth, profile quota and private host data", () => {
    const policy = {
      requiredHostDaemonProtocolVersion: 293,
      host: { connected: false, compatible: false, platform: null },
      signIn: {
        providerSupported: true,
        platformSupported: null,
        publicStartEnabled: false,
        startBlocker: "host_disconnected",
      },
      profileUsage: { supported: false, scope: "machine_provider_only" },
      logout: { supported: false },
    };
    const response = {
      hostId: "host",
      providerId: "codex",
      defaultAccountRef: null,
      entries: [],
      capabilities: {
        accountBinding: true,
        isolatedProfiles: true,
        registryMetadata: true,
        logout: false,
      },
      policy,
    };
    expect(providerAccountRegistryResponseSchema.parse(response)).toEqual(
      response,
    );
    for (const unsupported of [
      undefined,
      { ...policy, signIn: { ...policy.signIn, publicStartEnabled: true } },
      { ...policy, logout: { supported: true } },
      { ...policy, profileUsage: { supported: true, scope: "profile" } },
      { ...policy, host: { ...policy.host, dataDir: "/private" } },
      { ...policy, signIn: { ...policy.signIn, canStart: true } },
    ])
      expect(
        providerAccountRegistryResponseSchema.safeParse({
          ...response,
          policy: unsupported,
        }).success,
      ).toBe(false);
  });
  it("pins registry scopes and rejects credential, native-home and fallback overrides", () => {
    const scope = { environmentId: "env", expectedHostId: "host" };
    for (const [schema, body] of [
      [providerAccountRegistryScopeSchema, scope],
      [
        providerAccountRegistryRenameRequestSchema,
        { ...scope, accountRef: "ref", displayName: "label" },
      ],
      [
        providerAccountRegistryEntryRequestSchema,
        { ...scope, accountRef: "ref" },
      ],
      [
        providerAccountRegistryDefaultRequestSchema,
        { ...scope, accountRef: null },
      ],
    ] as const) {
      expect(schema.safeParse(body).success).toBe(true);
      for (const extra of [
        { home: "/private" },
        { identity: {} },
        { contributedEnv: { TOKEN: "secret" } },
        { fallback: true },
      ])
        expect(schema.safeParse({ ...body, ...extra }).success).toBe(false);
      expect(
        schema.safeParse({ ...body, expectedHostId: undefined }).success,
      ).toBe(false);
    }
    expect(
      providerAccountRegistryEntryRequestSchema.safeParse({
        ...scope,
        accountRef: null,
      }).success,
    ).toBe(false);
  });
  it("rejects private identity and caller-selected host or thread scope", () => {
    for (const extra of [
      { identity: {} },
      { fingerprint: "secret" },
      { account: { userId: "private" } },
      { home: "/private" },
    ])
      expect(
        providerAccountBindingInfoSchema.safeParse({ ...binding, ...extra })
          .success,
      ).toBe(false);
    for (const scope of [
      {},
      { environmentId: "" },
      { environmentId: "env", hostId: "host" },
      { environmentId: "env", threadId: "thread" },
    ])
      expect(providerAccountBindingScopeSchema.safeParse(scope).success).toBe(
        false,
      );
    expect(
      providerAccountBindingScopeSchema.parse({ environmentId: "env" }),
    ).toEqual({ environmentId: "env" });
  });
  it("preserves explicit binding selection and omission on thread creation", () => {
    const request = {
      projectId: "project",
      origin: "sdk",
      input: [{ type: "text", text: "hello" }],
      environment: { type: "reuse", environmentId: "env" },
    };
    expect(createThreadRequestSchema.parse(request)).not.toHaveProperty(
      "accountBindingId",
    );
    expect(
      createThreadRequestSchema.parse({ ...request, accountBindingId: null })
        .accountBindingId,
    ).toBeNull();
    expect(
      createThreadRequestSchema.parse({
        ...request,
        accountBindingId: "binding",
      }).accountBindingId,
    ).toBe("binding");
    expect(
      createThreadRequestSchema.safeParse({ ...request, accountBindingId: "" })
        .success,
    ).toBe(false);
  });
});

it("defaults current capture once and requires exact opaque registered-profile and host selectors", () => {
  const profileId = "profile_00000000-0000-4000-8000-000000000001";
  expect(
    providerAccountBindingCaptureRequestSchema.parse({ environmentId: "env" }),
  ).toEqual({ environmentId: "env", accountProfile: { kind: "current" } });
  for (const body of [
    { environmentId: "env", accountProfile: { kind: "registered", profileId } },
    {
      environmentId: "env",
      accountProfile: { kind: "registered", profileId: "current" },
      expectedHostId: "host",
    },
    {
      environmentId: "env",
      accountProfile: { kind: "current", home: "/private" },
    },
    { environmentId: "env", contributedEnv: { TOKEN: "secret" } },
  ])
    expect(
      providerAccountBindingCaptureRequestSchema.safeParse(body).success,
    ).toBe(false);
  expect(
    providerAccountProfileRevokeRequestSchema.safeParse({
      environmentId: "env",
      profileId,
    }).success,
  ).toBe(false);
  expect(providerAccountBindingInfoSchema.parse(binding)).toEqual(binding);
});
