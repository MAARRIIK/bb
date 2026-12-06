import { eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLocalServerOwnerPassword } from "@bb/config/server-owner-auth";
import { HOST_API_AUTH_HEADER } from "@bb/host-daemon-contract";
import {
  environments,
  getActiveProviderAccountProfileAuthRun,
  prepareProviderAccountProfileAuthRunInTransaction,
  getProviderAccountProfileRevocation,
  listActiveProviderAccountBindings,
} from "@bb/db";
import type {
  ProviderCurrentAccountIdentity,
  ProviderAccountProfileSelector,
} from "@bb/domain";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { requireRegistration } from "../helpers/provider-model-catalogs.js";
import { seedPrimaryHost, seedThreadFixture } from "../helpers/seed.js";
import {
  createTestAppHarness,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PROVIDER = "account-profiles-test";
const profiles = [
  "profile_00000000-0000-4000-8000-000000000001",
  "profile_00000000-0000-4000-8000-000000000002",
  "profile_00000000-0000-4000-8000-000000000003",
] as const;
function identity(
  selector: ProviderAccountProfileSelector,
): ProviderCurrentAccountIdentity {
  return {
    evidenceVersion: 1,
    routeMode: "nativeDirect",
    assurance: "ephemeral-auth-owner-v1",
    profile: { ...selector, fingerprint: "a".repeat(64) },
    account: { id: "private-account", userId: "private-user" },
  };
}
function fixture(harness: TestAppHarness) {
  const original = requireRegistration(harness, "codex");
  harness.deps.providerRegistry.register({
    ...original,
    info: {
      ...original.info,
      id: PROVIDER,
      maintenance: {
        ...original.info.maintenance,
        experimental_currentAccount: true,
        experimental_accountProfiles: true,
      },
    },
  });
  const f = seedThreadFixture(harness, { thread: { providerId: PROVIDER } });
  seedPrimaryHost(harness.deps, f.host.id);
  return {
    ...f,
    scope: { providerId: PROVIDER, environmentId: f.environment.id },
  };
}
function sdk(harness: TestAppHarness) {
  return createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (input, init) => harness.app.fetch(new Request(input, init)),
    }),
  });
}
function post(
  harness: TestAppHarness,
  suffix: string,
  body: object,
  headers: Record<string, string> = {},
) {
  return harness.app.request(`/api/v1/system/providers/${PROVIDER}/${suffix}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
function bindings(harness: TestAppHarness, hostId: string) {
  return listActiveProviderAccountBindings(harness.db, {
    hostId,
    providerId: PROVIDER,
  });
}
function denyEnvironmentResolution() {
  const resolveProviderEnv = vi.fn(async () => {
    throw new Error("Registry operations must not resolve native environment");
  });
  setPluginAgentContributions({
    listSkillRootContributions: () => [],
    listAgentTools: () => [],
    listInstructionContributions: () => [],
    findAgentTool: () => undefined,
    invokeAgentTool: async () => ({ success: false, contentItems: [] }),
    resolveMention: async () => ({ ok: false, error: "unused" }),
    resolveProviderEnv,
  });
  return resolveProviderEnv;
}
afterEach(() => setPluginAgentContributions(undefined));

describe("registered account profiles public API", () => {
  it("keeps three profiles and current capture distinct through the actual SDK and HTTP routes", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const rpc = registerHostRpcResponder(harness, {
        hostId: f.host.id,
        sessionId: f.session.id,
        handle: ({ command }) => {
          if (command.type === "provider.account.profiles.list")
            return {
              ok: true,
              result: profiles.map((profileId) => ({
                profileId,
                state: "registered" as const,
              })),
            };
          if (command.type === "provider.account.profiles.create")
            return { ok: true, result: { profileId: profiles[2] } };
          if (command.type === "provider.account.current")
            return {
              ok: true,
              result: identity(command.accountProfile ?? { kind: "current" }),
            };
          throw new Error("Unexpected registry command");
        },
      });
      const api = sdk(harness).providers;
      expect(await api.experimental_accountProfiles.list(f.scope)).toEqual({
        hostId: f.host.id,
        providerId: PROVIDER,
        profiles: profiles.map((profileId) => ({
          profileId,
          state: "registered",
        })),
      });
      expect(await api.experimental_accountProfiles.create(f.scope)).toEqual({
        hostId: f.host.id,
        providerId: PROVIDER,
        profileId: profiles[2],
      });
      const ids = new Set<string>();
      for (const profileId of profiles) {
        const input = {
          ...f.scope,
          accountProfile: { kind: "registered" as const, profileId },
          expectedHostId: f.host.id,
        };
        const first = await api.captureCurrentAccount(input);
        const second = await api.captureCurrentAccount(input);
        expect(first.created).toBe(true);
        expect(second).toEqual({ binding: first.binding, created: false });
        expect(first.binding).toMatchObject({
          hostId: f.host.id,
          providerId: PROVIDER,
          profileKind: "registered",
          profileId,
        });
        ids.add(first.binding.bindingId);
      }
      expect(ids.size).toBe(3);
      const current = await api.captureCurrentAccount(f.scope);
      expect(current.binding).toMatchObject({
        profileKind: "current",
        profileId: null,
      });
      expect(ids.has(current.binding.bindingId)).toBe(false);
      expect(bindings(harness, f.host.id)).toHaveLength(4);
      const listed = await api.accountBindings(f.scope);
      const serialized = JSON.stringify(listed);
      for (const secret of [
        "private-account",
        "private-user",
        "fingerprint",
        "identity",
        "home",
        "dataDir",
      ])
        expect(serialized).not.toContain(secret);
      const captures = rpc.requests.filter(
        (request) => request.command.type === "provider.account.current",
      );
      expect(
        captures.map((request) =>
          request.command.type === "provider.account.current"
            ? request.command.accountProfile
            : null,
        ),
      ).toEqual([
        ...profiles.flatMap((profileId) => [
          { kind: "registered", profileId },
          { kind: "registered", profileId },
        ]),
        { kind: "current" },
      ]);
    });
  });
  it.each(["current", "another-registered"] as const)(
    "rejects a host reply for %s instead of capturing the requested profile",
    async (wrong) => {
      await withTestHarness(async (harness) => {
        const f = fixture(harness);
        const rpc = registerHostRpcResponder(harness, {
          hostId: f.host.id,
          sessionId: f.session.id,
          handle: () => ({
            ok: true,
            result: identity(
              wrong === "current"
                ? { kind: "current" }
                : { kind: "registered", profileId: profiles[1] },
            ),
          }),
        });
        const response = await post(harness, "account-bindings/capture", {
          environmentId: f.environment.id,
          accountProfile: { kind: "registered", profileId: profiles[0] },
          expectedHostId: f.host.id,
        });
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          code: "account_identity_mismatch",
        });
        expect(bindings(harness, f.host.id)).toEqual([]);
        expect(rpc.requests).toHaveLength(1);
      });
    },
  );
  it.each(["fingerprint", "account"] as const)(
    "refuses immutable %s drift for the same registered profile without changing the accepted binding",
    async (changedField) => {
      await withTestHarness(async (harness) => {
        const f = fixture(harness);
        let changed = false;
        const selected = {
          kind: "registered" as const,
          profileId: profiles[0],
        };
        const rpc = registerHostRpcResponder(harness, {
          hostId: f.host.id,
          sessionId: f.session.id,
          handle: ({ command }) => {
            expect(command.type).toBe("provider.account.current");
            const original = identity(selected);
            return {
              ok: true,
              result: !changed
                ? original
                : changedField === "fingerprint"
                  ? {
                      ...original,
                      profile: {
                        ...original.profile,
                        fingerprint: "b".repeat(64),
                      },
                    }
                  : {
                      ...original,
                      account: {
                        id: "private-drifted-account",
                        userId: "private-drifted-user",
                      },
                    },
            };
          },
        });
        const body = {
          environmentId: f.environment.id,
          accountProfile: selected,
          expectedHostId: f.host.id,
        };
        expect(
          (await post(harness, "account-bindings/capture", body)).status,
        ).toBe(200);
        const accepted = bindings(harness, f.host.id);
        changed = true;
        const response = await post(harness, "account-bindings/capture", body);
        expect(response.status).toBe(409);
        const error = await response.json();
        expect(error).toEqual({
          code: "account_binding_unavailable",
          message: "The selected account binding is no longer available",
        });
        expect(bindings(harness, f.host.id)).toEqual(accepted);
        expect(rpc.requests).toHaveLength(2);
        for (const request of rpc.requests)
          expect(request.command).toMatchObject({
            type: "provider.account.current",
            accountProfile: selected,
          });
      });
    },
  );
  it("refuses an incorrect host before native environment resolution or RPC and does not guess current", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const other = seedThreadFixture(harness, {
        thread: { providerId: PROVIDER },
      });
      const resolve = denyEnvironmentResolution();
      const rpc = registerHostRpcResponder(harness, {
        hostId: f.host.id,
        sessionId: f.session.id,
        handle: () => ({ ok: true, result: identity({ kind: "current" }) }),
      });
      const body = {
        environmentId: f.environment.id,
        accountProfile: { kind: "registered", profileId: profiles[0] },
      };
      expect(
        (await post(harness, "account-bindings/capture", body)).status,
      ).toBe(400);
      expect(
        (
          await post(harness, "account-bindings/capture", {
            ...body,
            expectedHostId: other.host.id,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await post(harness, "account-profiles/revoke", {
            environmentId: f.environment.id,
            profileId: profiles[0],
            expectedHostId: other.host.id,
          })
        ).status,
      ).toBe(409);
      expect(resolve).not.toHaveBeenCalled();
      expect(rpc.requests).toEqual([]);
      expect(bindings(harness, f.host.id)).toEqual([]);
      expect(
        getProviderAccountProfileRevocation(harness.db, {
          hostId: f.host.id,
          providerId: PROVIDER,
          profileId: profiles[0],
        }),
      ).toBeNull();
    });
  });
  it("uses pure registry commands, retains zero-history revoking on RPC failure, then acknowledges the same profile", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const resolve = denyEnvironmentResolution();
      let failed = false;
      const rpc = registerHostRpcResponder(harness, {
        hostId: f.host.id,
        sessionId: f.session.id,
        handle: ({ command }) => {
          if (command.type === "provider.account.profiles.list")
            return {
              ok: true,
              result: profiles.map((profileId) => ({
                profileId,
                state: "registered" as const,
              })),
            };
          if (command.type === "provider.account.profiles.create")
            return { ok: true, result: { profileId: profiles[2] } };
          if (command.type === "provider.account.profiles.revoke") {
            expect(
              getProviderAccountProfileRevocation(harness.db, {
                hostId: f.host.id,
                providerId: PROVIDER,
                profileId: command.profileId,
              }),
            ).toMatchObject({ appliedAt: null });
            if (!failed) {
              failed = true;
              return {
                ok: false,
                errorCode: "host-failed",
                errorMessage: "private provider failure",
              };
            }
            return { ok: true, result: { ok: true } };
          }
          throw new Error("Must not capture a denied profile");
        },
      });
      const api = sdk(harness).providers;
      await api.experimental_accountProfiles.create(f.scope);
      const request = {
        ...f.scope,
        profileId: profiles[0],
        expectedHostId: f.host.id,
      };
      await expect(
        api.experimental_accountProfiles.revoke(request),
      ).rejects.toMatchObject({ status: 409 });
      const tombstone = getProviderAccountProfileRevocation(harness.db, {
        hostId: f.host.id,
        providerId: PROVIDER,
        profileId: profiles[0],
      });
      expect(tombstone?.appliedAt).toBeNull();
      expect(
        (await api.experimental_accountProfiles.list(f.scope)).profiles[0],
      ).toEqual({ profileId: profiles[0], state: "revoking" });
      const count = rpc.requests.length;
      await expect(
        api.captureCurrentAccount({
          ...f.scope,
          accountProfile: { kind: "registered", profileId: profiles[0] },
          expectedHostId: f.host.id,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(rpc.requests).toHaveLength(count);
      expect(
        await api.experimental_accountProfiles.revoke(request),
      ).toMatchObject({
        ok: true,
        state: "revoked",
        profileId: profiles[0],
        hostId: f.host.id,
      });
      expect(
        getProviderAccountProfileRevocation(harness.db, {
          hostId: f.host.id,
          providerId: PROVIDER,
          profileId: profiles[0],
        }),
      ).toMatchObject({
        requestedAt: tombstone?.requestedAt,
        appliedAt: expect.any(Number),
      });
      expect(
        (await api.experimental_accountProfiles.list(f.scope)).profiles[0],
      ).toEqual({ profileId: profiles[0], state: "revoked" });
      expect(resolve).not.toHaveBeenCalled();
      for (const request of rpc.requests)
        expect(Object.keys(request.command).sort()).toEqual(
          (request.command.type === "provider.account.profiles.revoke"
            ? ["type", "providerId", "profileId", "bridgeLaunch"]
            : ["type", "providerId", "bridgeLaunch"]
          ).sort(),
        );
      expect(bindings(harness, f.host.id)).toEqual([]);
    });
  });
  it("keeps the same profile ID isolated by host and fences a capture after an awaited environment change", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const other = seedThreadFixture(harness, {
        thread: { providerId: PROVIDER },
      });
      registerHostRpcResponder(harness, {
        hostId: f.host.id,
        sessionId: f.session.id,
        handle: ({ command }) => {
          if (command.type === "provider.account.profiles.revoke")
            return { ok: true, result: { ok: true } };
          throw new Error("First host only revokes");
        },
      });
      const rpc = registerHostRpcResponder(harness, {
        hostId: other.host.id,
        sessionId: other.session.id,
        handle: ({ command }) => {
          if (command.type !== "provider.account.current")
            throw new Error("Second host only captures");
          return {
            ok: true,
            result: identity(command.accountProfile ?? { kind: "current" }),
          };
        },
      });
      const api = sdk(harness).providers;
      await api.experimental_accountProfiles.revoke({
        ...f.scope,
        profileId: profiles[0],
        expectedHostId: f.host.id,
      });
      const input = {
        providerId: PROVIDER,
        environmentId: other.environment.id,
        accountProfile: { kind: "registered" as const, profileId: profiles[0] },
        expectedHostId: other.host.id,
      };
      const accepted = await api.captureCurrentAccount(input);
      expect(accepted.binding.hostId).toBe(other.host.id);
      expect(rpc.requests).toHaveLength(1);
      rpc.unregister();
      registerHostRpcResponder(harness, {
        hostId: other.host.id,
        sessionId: other.session.id,
        handle: () => {
          harness.db
            .update(environments)
            .set({ path: "/tmp/moved-profile-context" })
            .where(eq(environments.id, other.environment.id))
            .run();
          return {
            ok: true,
            result: identity({ kind: "registered", profileId: profiles[1] }),
          };
        },
      });
      await expect(
        api.captureCurrentAccount({
          ...input,
          accountProfile: { kind: "registered", profileId: profiles[1] },
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(bindings(harness, other.host.id)).toHaveLength(1);
    });
  });
  it("acknowledges the captured revoke scope before reporting a context change", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const other = seedThreadFixture(harness, {
        thread: { providerId: PROVIDER },
      });
      registerHostRpcResponder(harness, {
        hostId: f.host.id,
        sessionId: f.session.id,
        handle: () => {
          harness.db
            .update(environments)
            .set({ hostId: other.host.id })
            .where(eq(environments.id, f.environment.id))
            .run();
          return { ok: true, result: { ok: true } };
        },
      });
      const response = await post(harness, "account-profiles/revoke", {
        environmentId: f.environment.id,
        profileId: profiles[0],
        expectedHostId: f.host.id,
      });
      expect(response.status).toBe(409);
      expect(
        getProviderAccountProfileRevocation(harness.db, {
          hostId: f.host.id,
          providerId: PROVIDER,
          profileId: profiles[0],
        }),
      ).toMatchObject({ appliedAt: expect.any(Number) });
      expect(
        getProviderAccountProfileRevocation(harness.db, {
          hostId: other.host.id,
          providerId: PROVIDER,
          profileId: profiles[0],
        }),
      ).toBeNull();
    });
  });
  it("rejects private management input and unknown selectors before RPC", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const rpc = registerHostRpcResponder(harness, {
        hostId: f.host.id,
        sessionId: f.session.id,
        handle: () => {
          throw new Error("Invalid request reached host");
        },
      });
      for (const extra of [
        { cwd: "/tmp/private" },
        { home: "/tmp/private" },
        { contributedEnv: { TOKEN: "secret" } },
        { providerOptions: {} },
      ]) {
        expect(
          (
            await post(harness, "account-profiles", {
              environmentId: f.environment.id,
              ...extra,
            })
          ).status,
        ).toBe(400);
        expect(
          (
            await post(harness, "account-profiles/revoke", {
              environmentId: f.environment.id,
              profileId: profiles[0],
              expectedHostId: f.host.id,
              ...extra,
            })
          ).status,
        ).toBe(400);
      }
      expect(
        (
          await post(harness, "account-bindings/capture", {
            environmentId: f.environment.id,
            accountProfile: {
              kind: "registered",
              profileId: "guessed-current",
            },
            expectedHostId: f.host.id,
          })
        ).status,
      ).toBe(400);
      expect(rpc.requests).toEqual([]);
    });
  });
  it("preserves current capture authorization and requires an actual owner session for registered operations", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-profile-owner-"));
    try {
      await setLocalServerOwnerPassword({
        dataDir,
        username: "owner",
        password: "test profile owner password",
      });
      const harness = await createTestAppHarness({
        dataDir,
        ownerAuthEnabled: true,
      });
      try {
        const f = fixture(harness);
        registerHostRpcResponder(harness, {
          hostId: f.host.id,
          sessionId: f.session.id,
          handle: ({ command }) => {
            if (command.type === "provider.account.current")
              return {
                ok: true,
                result: identity(command.accountProfile ?? { kind: "current" }),
              };
            if (command.type === "provider.account.profiles.list")
              return { ok: true, result: [] };
            if (command.type === "provider.account.profiles.create")
              return { ok: true, result: { profileId: profiles[0] } };
            return { ok: true, result: { ok: true } };
          },
        });
        const key = await harness.deps.machineAuth.issueDaemonHostKey({
          hostId: f.host.id,
        });
        const machine = {
          [HOST_API_AUTH_HEADER]: key,
          "x-bb-gate-auth": "session",
        };
        const registered = {
          environmentId: f.environment.id,
          accountProfile: { kind: "registered", profileId: profiles[0] },
          expectedHostId: f.host.id,
        };
        const listPath = `/api/v1/system/providers/${PROVIDER}/account-profiles?environmentId=${f.environment.id}`;
        expect(
          (await harness.app.request(listPath, { headers: machine })).status,
        ).toBe(403);
        expect(
          (
            await post(
              harness,
              "account-profiles",
              { environmentId: f.environment.id },
              machine,
            )
          ).status,
        ).toBe(403);
        expect(
          (
            await post(
              harness,
              "account-profiles/revoke",
              {
                environmentId: f.environment.id,
                profileId: profiles[0],
                expectedHostId: f.host.id,
              },
              machine,
            )
          ).status,
        ).toBe(403);
        expect(
          (await post(harness, "account-bindings/capture", registered, machine))
            .status,
        ).toBe(403);
        expect(
          (
            await post(
              harness,
              "account-bindings/capture",
              { environmentId: f.environment.id },
              machine,
            )
          ).status,
        ).toBe(200);
        expect(
          (
            await harness.app.request(listPath, {
              headers: { "x-bb-gate-auth": "session" },
            })
          ).status,
        ).toBe(401);
        const login = await harness.app.request("/api/v1/owner-auth/login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://bb.example.test",
          },
          body: JSON.stringify({
            username: "owner",
            password: "test profile owner password",
          }),
        });
        expect(login.status).toBe(200);
        const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
        const owner = { cookie };
        expect(
          (await harness.app.request(listPath, { headers: owner })).status,
        ).toBe(200);
        expect(
          (
            await post(
              harness,
              "account-profiles",
              { environmentId: f.environment.id },
              owner,
            )
          ).status,
        ).toBe(200);
        expect(
          (await post(harness, "account-bindings/capture", registered, owner))
            .status,
        ).toBe(200);
        expect(
          (
            await post(
              harness,
              "account-profiles/revoke",
              {
                environmentId: f.environment.id,
                profileId: profiles[0],
                expectedHostId: f.host.id,
              },
              owner,
            )
          ).status,
        ).toBe(200);
      } finally {
        await harness.cleanup();
      }
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

it.each(["before_rpc", "during_rpc"] as const)(
  "fences generic registered capture against profile sign-in %s",
  async (timing) => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const scope = {
        hostId: f.host.id,
        providerId: PROVIDER,
        profileId: profiles[0],
      };
      const prepare = () =>
        harness.db.transaction(
          (tx) => {
            const now = Date.now();
            return prepareProviderAccountProfileAuthRunInTransaction(tx, {
              ...scope,
              projectId: f.environment.projectId,
              environmentId: f.environment.id,
              hostSessionId: f.session.id,
              clientRequestId: "capture-race",
              ownerServerEpoch: "11111111-1111-4111-8111-111111111111",
              deadlineAt: now + 60_000,
              now,
            });
          },
          { behavior: "immediate" },
        );
      if (timing === "before_rpc") prepare();
      const rpc = registerHostRpcResponder(harness, {
        hostId: f.host.id,
        sessionId: f.session.id,
        handle: ({ command }) => {
          if (command.type !== "provider.account.current")
            throw new Error("Unexpected profile capture command");
          const profile = command.accountProfile ?? {
            kind: "current" as const,
          };
          if (profile.kind === "registered" && timing === "during_rpc")
            prepare();
          return { ok: true, result: identity(profile) };
        },
      });
      const response = await post(harness, "account-bindings/capture", {
        environmentId: f.environment.id,
        accountProfile: { kind: "registered", profileId: profiles[0] },
        expectedHostId: f.host.id,
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "account_binding_unavailable",
      });
      expect(bindings(harness, f.host.id)).toEqual([]);
      expect(rpc.requests).toHaveLength(timing === "before_rpc" ? 0 : 1);
      expect(
        getActiveProviderAccountProfileAuthRun(harness.db, scope),
      ).toMatchObject({
        phase: "preparing",
        releasedAt: null,
      });
      const current = await sdk(harness).providers.captureCurrentAccount(
        f.scope,
      );
      expect(current.binding).toMatchObject({
        profileKind: "current",
        profileId: null,
      });
    });
  },
);
