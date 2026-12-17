import { eq } from "drizzle-orm";
import { hostDaemonSessions } from "@bb/db";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  type HostPlatform,
} from "@bb/host-daemon-contract";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/browser";
import { describe, expect, it } from "vitest";
import { requireRegistration } from "../helpers/provider-model-catalogs.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function fixture(harness: TestAppHarness, platform: HostPlatform) {
  const provider = requireRegistration(harness, "codex");
  provider.info = {
    ...provider.info,
    available: true,
    maintenance: {
      ...provider.info.maintenance,
      experimental_currentAccount: true,
      experimental_accountProfiles: true,
    },
  };
  const f = seedThreadFixture(harness, {
    session: { platform },
    thread: { providerId: "codex" },
  });
  const rpc = registerHostRpcResponder(harness, {
    hostId: f.host.id,
    sessionId: f.session.id,
    handle: () => {
      throw new Error("Policy reads must not invoke a host primitive");
    },
  });
  const api = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (input, init) => harness.app.fetch(new Request(input, init)),
    }),
  }).providers.experimental_accountRegistry;
  const scope = {
    providerId: "codex",
    environmentId: f.environment.id,
    expectedHostId: f.host.id,
  };
  return { ...f, api, scope, rpc };
}

describe("account registry UI policy", () => {
  it("reads only the explicit machine registry before a new environment exists without native IO", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, "darwin");
      const { environmentId: _environmentId, ...hostScope } = f.scope;
      expect(await f.api.list(hostScope)).toEqual(await f.api.list(f.scope));
      await expect(
        f.api.list({ ...hostScope, expectedHostId: "missing-host" }),
      ).rejects.toMatchObject({ status: 409 });
      expect(f.rpc.requests).toHaveLength(0);
    });
  });
  for (const [platform, supported, blocker] of [
    ["darwin", true, null],
    ["linux", true, null],
    ["wsl", true, null],
    ["win32", false, "host_platform_unsupported"],
    ["unknown", null, "host_platform_unknown"],
  ] as const)
    it(`exposes the server gate and implementation platform support for ${platform} without native probes`, async () => {
      await withTestHarness(async (harness) => {
        const f = fixture(harness, platform);
        expect((await f.api.list(f.scope)).policy).toEqual({
          requiredHostDaemonProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          host: { connected: true, compatible: true, platform },
          signIn: {
            providerSupported: true,
            platformSupported: supported,
            publicStartEnabled: blocker === null,
            startBlocker: blocker,
          },
          profileUsage:
            blocker === null
              ? { supported: true, scope: "verified_profile" }
              : { supported: false, scope: "machine_provider_only" },
          logout: { supported: blocker === null },
        });
        expect(f.rpc.requests).toHaveLength(0);
      });
    });

  it("observes protocol, lease and disconnected authority without disabling offline registry metadata", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, "darwin");
      const set = (values: Partial<typeof hostDaemonSessions.$inferInsert>) =>
        harness.db
          .update(hostDaemonSessions)
          .set(values)
          .where(eq(hostDaemonSessions.id, f.session.id))
          .run();
      set({ protocolVersion: 1 });
      expect((await f.api.list(f.scope)).policy).toMatchObject({
        host: { connected: true, compatible: false },
        signIn: {
          publicStartEnabled: false,
          startBlocker: "host_protocol_incompatible",
        },
      });
      set({ protocolVersion: HOST_DAEMON_PROTOCOL_VERSION, leaseExpiresAt: 1 });
      expect((await f.api.list(f.scope)).policy).toMatchObject({
        host: { connected: false, compatible: false, platform: null },
        signIn: { startBlocker: "host_disconnected", platformSupported: null },
      });
      set({
        leaseExpiresAt: Date.now() + 60_000,
        status: "closed",
        closedAt: Date.now(),
      });
      expect((await f.api.list(f.scope)).policy.host.connected).toBe(false);
      set({ status: "active", closedAt: null });
      expect((await f.api.list(f.scope)).policy.host.connected).toBe(true);
      f.rpc.unregister();
      const offline = await f.api.setDefault({ ...f.scope, accountRef: null });
      expect(offline.policy.host).toEqual({
        connected: false,
        compatible: false,
        platform: null,
      });
      expect(offline.capabilities.registryMetadata).toBe(true);
      expect(offline.defaultAccountRef).toBeNull();
      await expect(
        f.api.list({ ...f.scope, expectedHostId: "foreign-host" }),
      ).rejects.toMatchObject({ status: 409 });
      expect(f.rpc.requests).toHaveLength(0);
      const provider = requireRegistration(harness, "codex");
      provider.info = { ...provider.info, available: false };
      expect((await f.api.list(f.scope)).policy.signIn).toMatchObject({
        providerSupported: false,
        publicStartEnabled: false,
        startBlocker: "provider_unsupported",
      });
    });
  });
});
