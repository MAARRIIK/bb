import { describe, it, expect } from "vitest";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/browser";
import { webProfileNativeResultSchema, type WebProfile } from "@bb/domain";
import { withTestHarness, type TestAppHarness } from "./helpers/test-app.js";
import { seedThreadFixture } from "./helpers/seed.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "./helpers/host-rpc.js";
import type { HostDaemonOnlineRpcRequestMessage } from "@bb/host-daemon-contract";
import { createDeferredPromise } from "@bb/test-helpers";
function fixture(h: TestAppHarness) {
  const seeded = seedThreadFixture(h),
    target = {
      hostId: seeded.host.id,
      instanceId: "window",
      generation: "native-generation",
    };
  const seen: HostDaemonOnlineRpcRequestMessage["command"][] = [];
  let intercept: (
    request: HostDaemonOnlineRpcRequestMessage,
  ) => HostRpcHandlerResult | Promise<HostRpcHandlerResult> | null = () => null;
  registerHostRpcResponder(h, {
    hostId: seeded.host.id,
    sessionId: seeded.session.id,
    handle(request) {
      seen.push(request.command);
      const overridden = intercept(request);
      if (overridden !== null) return overridden;
      const c = request.command;
      if (c.type === "desktop.browser.list_instances")
        return {
          ok: true,
          result: {
            instances: [
              {
                instanceId: target.instanceId,
                generation: target.generation,
                label: "Native",
              },
            ],
          },
        };
      if (c.type === "desktop.browser.web_profile")
        return { ok: true, result: native(c) };
      if (c.type === "desktop.browser.create_tab")
        return {
          ok: true,
          result: {
            tab: {
              tabId: c.tabId,
              threadId: c.threadId,
              url: c.url,
              title: "Private",
              presentation: c.presentation,
              control: null,
            },
          },
        };
      throw new Error("Unexpected RPC " + c.type);
    },
  });
  const sdk = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (input, init) => h.app.fetch(new Request(input, init)),
    }),
  });
  const web = sdk.experimental_webConnections;
  const create = (label: string) =>
    web.create({ hostId: target.hostId, providerId: "deepseek-web", label });
  const act = (
    profile: WebProfile,
    operation: "login" | "finish" | "cancel" | "status" | "logout",
  ) =>
    web.action({
      profileId: profile.id,
      expectedRevision: profile.revision,
      operation,
      target: operation === "login" ? target : null,
    });
  return {
    ...seeded,
    target,
    seen,
    sdk,
    web,
    create,
    act,
    intercept(handler: typeof intercept) {
      intercept = handler;
    },
  };
}
function native(
  c: Extract<
    HostDaemonOnlineRpcRequestMessage["command"],
    { type: "desktop.browser.web_profile" }
  >,
) {
  return webProfileNativeResultSchema.parse({
    profileId: c.profileId,
    storageGeneration:
      c.operation === "logout" ? c.nextStorageGeneration : c.storageGeneration,
    sessionId: c.sessionId,
    sessionGeneration: c.sessionGeneration,
    state: (
      {
        login: "manual-login",
        finish: "unverified",
        cancel: "cancelled",
        status: "unverified",
        logout: "signed-out",
      } as const
    )[c.operation],
    authentication: "unverified",
    windowOpen: c.operation === "login",
    expiresAt: c.operation === "login" ? c.expiresAt : null,
  });
}
describe("private WEB connections common HTTP SDK", () => {
  it("reports all four entries honestly and never marks website opening as a model adapter", async () =>
    withTestHarness(async (h) => {
      const f = fixture(h),
        catalog = await f.web.catalog();
      expect(catalog.providers.map((p) => p.id)).toEqual([
        "claude-web",
        "kimi-web",
        "qwen-web",
        "deepseek-web",
      ]);
      expect(
        catalog.providers
          .filter((p) => p.route === "unsupported")
          .map((p) => p.reason),
      ).toEqual([
        "adapter-not-implemented",
        "adapter-not-implemented",
        "adapter-not-implemented",
      ]);
      expect(
        catalog.providers.find((p) => p.id === "deepseek-web"),
      ).toMatchObject({
        route: "blocked",
        reason: "adapter-not-loaded",
        adapter: "provider-deepseek-web",
      });
      const known = h.deps.providerRegistry.get("codex");
      if (!known) throw Error("Missing fixture provider");
      const registration = h.deps.providerRegistry.register({
        ...known,
        info: { ...known.info, id: "deepseek-web" },
      });
      expect(
        (await f.web.catalog()).providers.find((p) => p.id === "deepseek-web"),
      ).toMatchObject({
        route: "experimental",
        reason: "manual-private-profile-required",
      });
      registration.dispose();
      expect(f.seen).toEqual([]);
    }));
  it("keeps A/B profile sessions independent and pins private tab creation to its exact profile generation", async () =>
    withTestHarness(async (h) => {
      const f = fixture(h);
      let a = await f.create("A"),
        b = await f.create("B");
      expect(a.storageGeneration).not.toBe(b.storageGeneration);
      await expect(
        f.sdk.experimental_desktopBrowsers.createTab({
          ...f.target,
          threadId: f.thread.id,
          url: "https://chat.deepseek.com",
          webProfileId: a.id,
        }),
      ).rejects.toMatchObject({ status: 409 });
      a = await f.act(a, "login");
      b = await f.act(b, "login");
      expect(a.sessionId).not.toBe(b.sessionId);
      a = await f.act(a, "finish");
      b = await f.act(b, "finish");
      const created = await f.sdk.experimental_desktopBrowsers.createTab({
        ...f.target,
        threadId: f.thread.id,
        url: "https://chat.deepseek.com",
        webProfileId: a.id,
      });
      expect(created.tab.tabId).toMatch(/^web-private:/);
      expect(
        [...f.seen]
          .reverse()
          .find((c) => c.type === "desktop.browser.create_tab"),
      ).toMatchObject({
        webProfile: {
          profileId: a.id,
          storageGeneration: a.storageGeneration,
          sessionGeneration: a.sessionGeneration,
          sessionId: a.sessionId,
        },
      });
      const signedOut = await f.act(a, "logout");
      expect(signedOut.state).toBe("signed-out");
      expect(signedOut.storageGeneration).not.toBe(a.storageGeneration);
      expect(
        (await f.web.list({ hostId: f.host.id })).profiles.find(
          (p) => p.id === b.id,
        ),
      ).toEqual(b);
      await expect(
        f.sdk.experimental_desktopBrowsers.createTab({
          ...f.target,
          threadId: f.thread.id,
          webProfileId: a.id,
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(f.act(a, "login")).rejects.toMatchObject({ status: 409 });
    }));
  it("cancels the reserved generation while a delayed login reply is in flight without resurrecting it", async () =>
    withTestHarness(async (h) => {
      const f = fixture(h),
        profile = await f.create("A");
      const admitted = createDeferredPromise<void>(),
        response = createDeferredPromise<HostRpcHandlerResult>();
      f.intercept((request) => {
        if (
          request.command.type === "desktop.browser.web_profile" &&
          request.command.operation === "login"
        ) {
          admitted.resolve();
          return response.promise;
        }
        return null;
      });
      const login = f.act(profile, "login");
      await admitted.promise;
      const current = (await f.web.list({ hostId: f.host.id })).profiles[0]!;
      expect(current.state).toBe("manual-login");
      const cancelled = await f.act(current, "cancel");
      const command = f.seen.find(
        (c) =>
          c.type === "desktop.browser.web_profile" && c.operation === "login",
      )!;
      if (command.type !== "desktop.browser.web_profile")
        throw Error("Missing login");
      response.resolve({ ok: true, result: native(command) });
      expect((await login).state).toBe("cancelled");
      expect((await f.web.list({ hostId: f.host.id })).profiles[0]).toEqual(
        cancelled,
      );
    }));
  it("keeps uncertain logout blocked until explicit retry confirms the same storage rotation", async () =>
    withTestHarness(async (h) => {
      const f = fixture(h);
      let a = await f.act(await f.create("A"), "login");
      a = await f.act(a, "finish");
      const b = await f.create("B");
      let failed = false;
      f.intercept((request) => {
        if (
          request.command.type === "desktop.browser.web_profile" &&
          request.command.operation === "logout" &&
          !failed
        ) {
          failed = true;
          return {
            ok: false,
            errorCode: "connection_lost",
            errorMessage: "Cleanup outcome unknown",
          };
        }
        return null;
      });
      await expect(f.act(a, "logout")).rejects.toThrow();
      const pending = (await f.web.list({ hostId: f.host.id })).profiles.find(
        (p) => p.id === a.id,
      )!;
      expect(pending.state).toBe("cleanup-required");
      expect(pending.pendingStorageGeneration).not.toBeNull();
      await expect(f.act(pending, "login")).rejects.toMatchObject({
        status: 409,
      });
      expect((await f.act(pending, "status")).state).toBe("cleanup-required");
      const latest = (await f.web.list({ hostId: f.host.id })).profiles.find(
        (p) => p.id === a.id,
      )!;
      const done = await f.act(latest, "logout");
      expect(done.storageGeneration).toBe(pending.pendingStorageGeneration);
      expect(done.state).toBe("signed-out");
      expect(
        (await f.web.list({ hostId: f.host.id })).profiles.find(
          (p) => p.id === b.id,
        ),
      ).toEqual(b);
    }));
  it("rejects foreign host, stale revision, wrong native identity and expired sign-in without silently switching", async () =>
    withTestHarness(async (h) => {
      const f = fixture(h),
        other = fixture(h);
      let a = await f.create("A");
      await expect(
        f.web.action({
          profileId: a.id,
          expectedRevision: a.revision,
          operation: "login",
          target: other.target,
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(f.seen).toEqual([]);
      a = await f.act(a, "login");
      f.intercept((request) => {
        if (request.command.type === "desktop.browser.web_profile")
          return {
            ok: true,
            result: {
              ...native(request.command),
              profileId: "00000000-0000-4000-8000-000000000001",
            },
          };
        return null;
      });
      await expect(f.act(a, "status")).rejects.toMatchObject({ status: 409 });
      expect((await f.web.list({ hostId: f.host.id })).profiles[0]).toEqual(a);
      f.intercept((request) => {
        if (request.command.type === "desktop.browser.web_profile")
          return {
            ok: true,
            result: {
              ...native(request.command),
              state: "expired",
              windowOpen: false,
              expiresAt: null,
            },
          };
        return null;
      });
      const expired = await f.act(a, "status");
      expect(expired.state).toBe("expired");
      await expect(
        f.sdk.experimental_desktopBrowsers.createTab({
          ...f.target,
          threadId: f.thread.id,
          webProfileId: a.id,
        }),
      ).rejects.toMatchObject({ status: 409 });
    }));
  it("rejects machine calls and foreign browser origins before reading or mutating profiles", async () =>
    withTestHarness(async (h) => {
      const f = fixture(h),
        a = await f.create("A");
      for (const [path, method, body] of [
        ["catalog", "GET", undefined],
        ["list", "POST", { hostId: f.host.id }],
        [
          "create",
          "POST",
          { hostId: f.host.id, providerId: "kimi-web", label: "X" },
        ],
        [
          "action",
          "POST",
          {
            profileId: a.id,
            expectedRevision: a.revision,
            operation: "login",
            target: f.target,
          },
        ],
      ] as const) {
        const response = await h.app.request(
          "/api/v1/web-connections/" + path,
          {
            method,
            headers: {
              "content-type": "application/json",
              "x-bb-gate-auth": "machine",
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
          },
        );
        expect(response.status).toBe(403);
      }
      const rejected = await h.app.request("/api/v1/web-connections/action", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://foreign.example",
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify({
          profileId: a.id,
          expectedRevision: a.revision,
          operation: "logout",
          target: f.target,
        }),
      });
      expect(rejected.status).toBe(403);
      expect(f.seen).toEqual([]);
    }));
});
