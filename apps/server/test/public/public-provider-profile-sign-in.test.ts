import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  setLocalServerOwnerPassword,
  readLocalServerOwnerCredentials,
  createServerOwnerSession,
  SERVER_OWNER_SESSION_SECONDS,
} from "@bb/config/server-owner-auth";
import {
  HOST_API_AUTH_HEADER,
  type HostPlatform,
  type HostDaemonOnlineRpcRequestMessage,
} from "@bb/host-daemon-contract";
import {
  environments,
  hostDaemonSessions,
  getProviderAccountProfileAuthRun,
  getProviderAccountProfileAuthRunByClientKey,
  getProviderAccountBindingSnapshot,
  getProviderAccountProfileRevocation,
  listActiveProviderAccountBindings,
} from "@bb/db";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/browser";
import { registerProviderProfileSignInRoutes } from "../../src/routes/provider-profile-sign-in.js";
import { registerProviderAccountNoStore } from "../../src/routes/provider-account-boundary.js";
import { registerProviderAccountBindingRoutes } from "../../src/routes/provider-account-bindings.js";
import { createProviderProfileSignInService } from "../../src/services/providers/provider-profile-sign-in.js";
import { getProviderProfileSignInLifetime } from "../../src/services/providers/provider-profile-sign-in-lifecycle.js";
import { readProviderAccountRegistry } from "../../src/services/providers/provider-account-registry.js";
import { registerServerOwnerAuth } from "../../src/services/server-owner-auth.js";
import { NotificationHub } from "../../src/ws/hub.js";
import { createServerErrorHandler } from "../../src/errors.js";
import {
  createPluginRpcCallerRegistry,
  PLUGIN_RPC_CALLER_HEADER,
} from "../../src/services/plugins/plugin-rpc-caller.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import { createProviderProfileSignInKeeperRpcFixture } from "../helpers/provider-profile-sign-in-keeper.js";
import { requireRegistration } from "../helpers/provider-model-catalogs.js";
import { seedPrimaryHost, seedThreadFixture } from "../helpers/seed.js";
import {
  createTestAppHarness,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const path = "/api/v1/system/providers/codex/account-profiles/sign-in/";
const profileId = "profile_00000000-0000-4000-8000-000000000001";
const bridgeEpoch = "00000000-0000-4000-8000-000000000002";
const ownerServerEpoch = "00000000-0000-4000-8000-000000000003";
const fingerprint = "a".repeat(64);
const canary = "PRIVATE-OWNER-PROMPT-CANARY";
const prompt = {
  kind: "device-code" as const,
  verificationUrl: "https://auth.openai.com/codex/device",
  userCode: canary,
};
type Request = HostDaemonOnlineRpcRequestMessage;
const keeper = createProviderProfileSignInKeeperRpcFixture();
function answer(
  request: Request,
  state:
    | "waiting"
    | "awaiting_capture"
    | "logged_out"
    | "cancelled"
    | "interrupted"
    | "expired"
    | "failed" = "waiting",
): HostRpcHandlerResult {
  const command = request.command;
  const recovery = keeper.recovery(command);
  if (recovery !== null) return recovery;
  if (command.type === "provider.profile.signin.context")
    return keeper.context(command, {
      bridgeEpoch,
      profileFingerprint: fingerprint,
    });
  if (command.type === "provider.account.current")
    return {
      ok: true,
      result: {
        evidenceVersion: 1,
        routeMode: "nativeDirect",
        assurance: "ephemeral-auth-owner-v1",
        profile: { kind: "registered", profileId, fingerprint },
        account: { id: "private-account-id", userId: "private-user-id" },
      },
    };
  if (command.type === "provider.account.profiles.revoke")
    return { ok: true, result: { ok: true } };
  if (
    command.type !== "provider.profile.signin.start" &&
    command.type !== "provider.profile.signin.status" &&
    command.type !== "provider.profile.signin.cancel"
  )
    throw new Error("Unexpected RPC");
  const tuple = {
    ...(command.operation ? { operation: command.operation } : {}),
    runId: command.runId,
    generation: command.generation,
    bridgeEpoch: command.bridgeEpoch,
    profileId: command.profileId,
    deadlineAt: command.deadlineAt,
  };
  if (state === "waiting")
    return keeper.operation(command, {
      ...tuple,
      state,
      quiescent: false,
      prompt,
    });
  if (state === "interrupted")
    return keeper.operation(command, { ...tuple, state, quiescent: false });
  return keeper.operation(command, { ...tuple, state, quiescent: true });
}
function fixture(
  harness: TestAppHarness,
  handle: (request: Request) => HostRpcHandlerResult = (request) =>
    answer(request),
  readiness: { ready?: () => Promise<void> } = {},
  platform?: HostPlatform,
) {
  const registration = requireRegistration(harness, "codex");
  registration.info = {
    ...registration.info,
    maintenance: {
      ...registration.info.maintenance,
      experimental_currentAccount: true,
      experimental_accountProfiles: true,
    },
  };
  const data = seedThreadFixture(harness, {
    thread: { providerId: "codex" },
    session: { platform: platform ?? "unknown" },
  });
  harness.db
    .update(hostDaemonSessions)
    .set({ instanceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" })
    .where(eq(hostDaemonSessions.id, data.session.id))
    .run();
  seedPrimaryHost(harness.deps, data.host.id);
  const rpc = registerHostRpcResponder(harness, {
    hostId: data.host.id,
    sessionId: data.session.id,
    handle,
  });
  const service = createProviderProfileSignInService(harness.deps, {
    ownerServerEpoch,
    enabled: true,
  });
  const app = new Hono();
  registerProviderAccountNoStore(app, "/api/v1");
  const callers = createPluginRpcCallerRegistry();
  const ownerAuth = registerServerOwnerAuth(app, harness.deps, callers.resolve);
  app.onError(createServerErrorHandler(harness.deps.logger));
  const routes = new Hono();
  registerProviderProfileSignInRoutes(routes, {
    service,
    ...readiness,
    requireOwner: ownerAuth.requireOwner,
  });
  registerProviderAccountBindingRoutes(routes, harness.deps, {
    service,
    ...readiness,
    requireOwner: ownerAuth.requireOwner,
  });
  app.route("/api/v1", routes);
  const responses: Response[] = [];
  const sdk = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (input, init) => {
        const response = await app.fetch(new globalThis.Request(input, init));
        responses.push(response.clone());
        return response;
      },
    }),
  });
  return {
    ...data,
    rpc,
    app,
    service,
    callers,
    responses,
    api: sdk.providers.experimental_accountProfiles.signIn,
    profiles: sdk.providers.experimental_accountProfiles,
    registry: sdk.providers.experimental_accountRegistry,
    args: {
      environmentId: data.environment.id,
      expectedHostId: data.host.id,
      profileId,
      clientRequestId: "explicit-owner-action",
    },
    post: (op: string, payload: object, headers: Record<string, string> = {}) =>
      app.request(path + op, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(payload),
      }),
  };
}
afterEach(() => {
  keeper.reset();
  vi.restoreAllMocks();
});
describe("owner profile sign-in HTTP vertical", () => {
  it("enables production owner routes only on a connected supported host and runs sign-in/capture/logout through one lifetime", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(
        harness,
        (request) =>
          answer(
            request,
            "operation" in request.command &&
              request.command.operation === "logout"
              ? "logged_out"
              : "awaiting_capture",
          ),
        {},
        "darwin",
      );
      const providers = createBbSdk({
        transport: createHttpTransport({
          baseUrl: "http://localhost",
          runtime: "node",
          fetch: async (input, init) =>
            harness.app.fetch(new Request(input, init)),
        }),
      }).providers;
      const scope = {
        environmentId: f.environment.id,
        expectedHostId: f.host.id,
        providerId: "codex",
      };
      expect(
        (await providers.experimental_accountRegistry.list(scope)).policy
          .signIn,
      ).toMatchObject({ publicStartEnabled: true, startBlocker: null });
      const run = await providers.experimental_accountProfiles.signIn.start(
        f.args,
      );
      expect(run.state).toBe("awaiting_capture");
      await providers.experimental_accountProfiles.signIn.capture({
        runId: run.runId,
      });
      expect(
        await providers.experimental_accountProfiles.logout({
          ...scope,
          profileId,
          clientRequestId: "production-logout",
        }),
      ).toMatchObject({
        operation: "logout",
        state: "logged_out",
        quiescent: true,
      });
    });
  });
  it.each(["win32", "unknown"] as const)(
    "keeps production auth closed for %s without provider IO",
    async (platform) => {
      await withTestHarness(async (harness) => {
        const f = fixture(harness, undefined, {}, platform);
        for (const [suffix, body] of [
          ["sign-in/start", f.args],
          ["logout", { ...f.args, providerId: undefined }],
        ] as const) {
          const response = await harness.app.request(
            "/api/v1/system/providers/codex/account-profiles/" + suffix,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            },
          );
          expect(response.status).toBe(409);
          expect(response.headers.get("cache-control")).toBe("no-store");
        }
        expect(f.rpc.requests).toHaveLength(0);
      });
    },
  );
  it("logs out through SDK and the durable keeper once, denies captured profile use until reauthentication, and preserves the immutable binding", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) =>
        answer(
          request,
          "operation" in request.command &&
            request.command.operation === "logout"
            ? "logged_out"
            : "awaiting_capture",
        ),
      );
      const first = await f.api.start(f.args);
      const captured = await f.api.capture({ runId: first.runId });
      const scope = {
        providerId: "codex",
        environmentId: f.environment.id,
        expectedHostId: f.host.id,
      };
      expect(
        readProviderAccountRegistry(harness.deps, scope).entries[0]?.accountRef,
      ).toBe(captured.binding.bindingId);
      await f.registry.setDefault({
        ...scope,
        accountRef: captured.binding.bindingId,
      });
      expect(
        getProviderAccountBindingSnapshot(
          harness.db,
          captured.binding.bindingId,
          { hostId: f.host.id, providerId: "codex" },
        ).bindingId,
      ).toBe(captured.binding.bindingId);
      const input = {
        ...scope,
        profileId,
        clientRequestId: "explicit-native-logout",
      };
      const loggedOut = await f.profiles.logout(input).catch((error) => {
        const run = getProviderAccountProfileAuthRunByClientKey(harness.db, {
          hostId: f.host.id,
          providerId: "codex",
          profileId,
          clientRequestId: input.clientRequestId,
        });
        throw new Error(
          JSON.stringify({
            message: String(error),
            phase: run?.phase,
            reason: run?.reason,
            calls: f.rpc.requests.map(({ command }) => ({
              type: command.type,
              operation: "operation" in command ? command.operation : undefined,
            })),
          }),
        );
      });
      expect(loggedOut).toMatchObject({
        operation: "logout",
        state: "logged_out",
        quiescent: true,
        capturedBindingId: null,
      });
      const rpcCount = f.rpc.requests.length;
      expect(await f.profiles.logout(input)).toEqual(loggedOut);
      expect(await f.api.status({ runId: loggedOut.runId })).toEqual(loggedOut);
      expect(f.rpc.requests).toHaveLength(rpcCount);
      expect(() =>
        getProviderAccountBindingSnapshot(
          harness.db,
          captured.binding.bindingId,
          { hostId: f.host.id, providerId: "codex" },
        ),
      ).toThrow("requires sign-in");
      const registry = await f.registry.list(scope);
      expect(registry.defaultAccountRef).toBe(captured.binding.bindingId);
      expect(registry.entries[0]).toMatchObject({
        accountRef: captured.binding.bindingId,
        requiresSignIn: true,
        revokedAt: null,
      });
      await expect(
        f.api.capture({ runId: loggedOut.runId }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        f.api.start({ ...f.args, clientRequestId: input.clientRequestId }),
      ).rejects.toMatchObject({ status: 409 });
      const retryLogin = await f.api.start({
        ...f.args,
        clientRequestId: "same-owner-reauth",
      });
      const recaptured = await f.api.capture({ runId: retryLogin.runId });
      expect(recaptured.created).toBe(false);
      expect(recaptured.binding).toEqual(captured.binding);
      expect((await f.registry.list(scope)).entries[0]?.requiresSignIn).toBe(
        false,
      );
      expect(
        getProviderAccountBindingSnapshot(
          harness.db,
          captured.binding.bindingId,
          { hostId: f.host.id, providerId: "codex" },
        ).bindingId,
      ).toBe(captured.binding.bindingId);
    });
  });
  it("continues the same run without another login or implicit capture, and rejects logout without changing profile state", async () => {
    await withTestHarness(async (harness) => {
      let completed = false;
      const f = fixture(harness, (request) =>
        answer(request, completed ? "awaiting_capture" : "waiting"),
      );
      const started = await f.api.start(f.args);
      expect(await f.api.continue({ runId: started.runId })).toMatchObject({
        runId: started.runId,
        state: "waiting",
        prompt,
      });
      completed = true;
      expect(await f.api.continue({ runId: started.runId })).toMatchObject({
        state: "awaiting_capture",
        quiescent: true,
      });
      const before = getProviderAccountProfileAuthRun(
        harness.db,
        started.runId,
      );
      const rpcCount = f.rpc.requests.length;
      const scope = {
        providerId: "codex",
        environmentId: f.environment.id,
        expectedHostId: f.host.id,
        profileId,
      };
      expect(
        (
          await f.registry.list({
            providerId: scope.providerId,
            environmentId: scope.environmentId,
            expectedHostId: scope.expectedHostId,
          })
        ).capabilities.logout,
      ).toBe(false);
      for (let retry = 0; retry < 2; retry++)
        await expect(
          f.profiles.logout({ ...scope, clientRequestId: "explicit-logout" }),
        ).rejects.toMatchObject({
          status: 409,
        });
      expect(f.rpc.requests).toHaveLength(rpcCount);
      expect(
        getProviderAccountProfileAuthRun(harness.db, started.runId),
      ).toEqual(before);
      expect(
        getProviderAccountProfileRevocation(harness.db, {
          hostId: f.host.id,
          providerId: "codex",
          profileId,
        }),
      ).toBeNull();
      expect(
        f.rpc.requests.filter(
          (r) => r.command.type === "provider.profile.signin.start",
        ),
      ).toHaveLength(1);
      expect(
        f.rpc.requests.filter(
          (r) => r.command.type === "provider.account.current",
        ),
      ).toHaveLength(0);
      expect(
        (await f.api.capture({ runId: started.runId })).binding.profileId,
      ).toBe(profileId);
      const replay = await f.api.continue({ runId: started.runId });
      expect(replay).toMatchObject({
        state: "captured",
        capturedBindingId: expect.any(String),
      });
      expect(replay).not.toHaveProperty("prompt");
      expect(
        f.responses.every((r) => r.headers.get("cache-control") === "no-store"),
      ).toBe(true);
    });
  });

  it.each(["expired", "failed"] as const)(
    "returns the same %s terminal metadata on continue/status/start replay without prompts or native restart",
    async (state) => {
      await withTestHarness(async (harness) => {
        let terminal = false;
        const f = fixture(harness, (request) =>
          answer(request, terminal ? state : "waiting"),
        );
        const started = await f.api.start(f.args);
        terminal = true;
        const settled = await f.api.continue({ runId: started.runId });
        expect(settled).toMatchObject({
          runId: started.runId,
          state,
          quiescent: true,
        });
        expect(settled).not.toHaveProperty("prompt");
        const count = f.rpc.requests.length;
        for (const operation of ["continue", "status", "cancel"] as const)
          expect(await f.api[operation]({ runId: started.runId })).toEqual(
            settled,
          );
        expect(await f.api.start(f.args)).toEqual(settled);
        await expect(
          f.api.capture({ runId: started.runId }),
        ).rejects.toMatchObject({ status: 409 });
        expect(f.rpc.requests).toHaveLength(count);
      });
    },
  );

  it("keeps an uncertain run explicit through continue/status when native recovery cannot prove retirement", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) =>
        request.command.type === "provider.profile.signin.context"
          ? answer(request)
          : { ok: false, errorCode: canary, errorMessage: canary },
      );
      await expect(f.api.start(f.args)).rejects.toMatchObject({ status: 409 });
      const replay = await f.api.start(f.args);
      for (const operation of ["continue", "status"] as const) {
        const result = await f.api[operation]({ runId: replay.runId });
        expect(result).toMatchObject({
          runId: replay.runId,
          state: "uncertain",
          quiescent: false,
        });
        expect(JSON.stringify(result)).not.toContain(canary);
        expect(result).not.toHaveProperty("prompt");
      }
      expect(
        f.rpc.requests.filter(
          (r) => r.command.type === "provider.profile.signin.start",
        ),
      ).toHaveLength(1);
    });
  });

  it("redacts unexpected readiness failures before response and logging on both auth and revoke", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, undefined, {
        ready: async () => {
          throw new Error(canary + prompt.verificationUrl);
        },
      });
      const error = vi.spyOn(harness.deps.logger, "error");
      for (const operation of [
        "start",
        "continue",
        "status",
        "cancel",
        "capture",
      ])
        expect(
          (
            await f.post(
              operation,
              operation === "start" ? f.args : { runId: "unknown" },
            )
          ).status,
        ).toBe(409);
      const response = await f.app.request(
        "/api/v1/system/providers/codex/account-profiles/revoke",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            environmentId: f.environment.id,
            expectedHostId: f.host.id,
            profileId,
          }),
        },
      );
      expect(response.status).toBe(409);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain(canary);
      expect(JSON.stringify(error.mock.calls)).not.toContain(canary);
      expect(f.rpc.requests).toHaveLength(0);
    });
  });
  it("redacts owner profile operation validation errors before serialization", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const logs = [
        vi.spyOn(harness.deps.logger, "error"),
        vi.spyOn(harness.deps.logger, "warn"),
      ];
      for (const [suffix, payload] of [
        ["account-profiles", { environmentId: f.environment.id }],
        [
          "account-profiles/revoke",
          {
            environmentId: f.environment.id,
            expectedHostId: f.host.id,
            profileId,
          },
        ],
        [
          "account-bindings/capture",
          {
            environmentId: f.environment.id,
            expectedHostId: f.host.id,
            accountProfile: { kind: "registered", profileId },
          },
        ],
        [
          "account-registry/rename",
          {
            environmentId: f.environment.id,
            expectedHostId: f.host.id,
            accountRef: "missing",
            displayName: "label",
          },
        ],
      ] as const) {
        const response = await f.app.request(
          "/api/v1/system/providers/codex/" + suffix,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...payload, [canary]: prompt }),
          },
        );
        expect(response.status).toBe(400);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.text()).not.toContain(canary);
      }
      expect(f.rpc.requests).toHaveLength(0);
      expect(
        JSON.stringify(logs.flatMap((log) => log.mock.calls)),
      ).not.toContain(canary);
    });
  });
  it("keeps production start closed for an unknown host platform and returns no-store", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const response = await harness.app.request(path + "start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(f.args),
      });
      expect(response.status).toBe(409);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(f.rpc.requests).toHaveLength(0);
      expect(getProviderProfileSignInLifetime(harness.deps)).toBe(
        getProviderProfileSignInLifetime(harness.deps),
      );
    });
  });
  it("uses real owner routes through SDK for stable replay, transient status and explicit capture", async () => {
    await withTestHarness(async (harness) => {
      const logs = [
        vi.spyOn(harness.deps.logger, "info"),
        vi.spyOn(harness.deps.logger, "warn"),
        vi.spyOn(harness.deps.logger, "error"),
        vi.spyOn(harness.deps.logger, "debug"),
      ];
      let complete = false;
      const f = fixture(harness, (request) =>
        answer(request, complete ? "awaiting_capture" : "waiting"),
      );
      const started = await f.api.start(f.args);
      expect(started).toMatchObject({ state: "waiting", prompt });
      expect(await f.api.start(f.args)).not.toHaveProperty("prompt");
      expect(await f.api.status({ runId: started.runId })).toMatchObject({
        state: "waiting",
        prompt,
      });
      complete = true;
      expect(await f.api.status({ runId: started.runId })).toMatchObject({
        state: "awaiting_capture",
      });
      expect(
        listActiveProviderAccountBindings(harness.db, {
          hostId: f.host.id,
          providerId: "codex",
        }),
      ).toHaveLength(0);
      const captured = await f.api.capture({ runId: started.runId });
      expect(captured).toMatchObject({
        created: true,
        binding: { profileKind: "registered", profileId },
      });
      expect(JSON.stringify(captured)).not.toContain("private-account-id");
      expect(await f.api.capture({ runId: started.runId })).toEqual({
        ...captured,
        created: false,
      });
      expect(
        f.responses.every(
          (response) => response.headers.get("cache-control") === "no-store",
        ),
      ).toBe(true);
      const stored = JSON.stringify(
        getProviderAccountProfileAuthRun(harness.db, started.runId),
      );
      expect(stored).not.toContain(canary);
      expect(stored).not.toContain(prompt.verificationUrl);
      expect(harness.db.$client.serialize().includes(Buffer.from(canary))).toBe(
        false,
      );
      expect(
        harness.db.$client
          .serialize()
          .includes(Buffer.from(prompt.verificationUrl)),
      ).toBe(false);
      const logged = JSON.stringify(logs.flatMap((log) => log.mock.calls));
      expect(logged).not.toContain(canary);
      expect(logged).not.toContain(prompt.verificationUrl);
      expect(
        f.rpc.requests.filter(
          (request) => request.command.type === "provider.profile.signin.start",
        ),
      ).toHaveLength(1);
      expect(
        f.rpc.requests.filter(
          (request) => request.command.type === "provider.account.current",
        ),
      ).toHaveLength(1);
    });
  });
  it("rejects private input and malformed JSON without echoing canaries or logging prompt bodies", async () => {
    await withTestHarness(async (harness) => {
      const logs = [
        vi.spyOn(harness.deps.logger, "info"),
        vi.spyOn(harness.deps.logger, "warn"),
        vi.spyOn(harness.deps.logger, "error"),
        vi.spyOn(harness.deps.logger, "debug"),
      ];
      const f = fixture(harness);
      for (const extra of [
        { clientRequestId: { sensitive: canary } },
        { bridgeEpoch: canary },
        { hostSessionId: canary },
        { contributedEnv: { TOKEN: canary } },
        { [canary]: prompt },
      ]) {
        const response = await f.post("start", { ...f.args, ...extra });
        expect(response.status).toBe(400);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.text()).not.toContain(canary);
      }
      const malformed = await f.app.request(path + "status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{" + canary,
      });
      expect(malformed.status).toBe(400);
      expect(malformed.headers.get("cache-control")).toBe("no-store");
      expect(await malformed.text()).not.toContain(canary);
      expect(f.rpc.requests).toHaveLength(0);
      expect(
        JSON.stringify(logs.flatMap((log) => log.mock.calls)),
      ).not.toContain(canary);
    });
  });
  it("sanitizes native transport failure and preserves metadata replay without another login", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) =>
        request.command.type === "provider.profile.signin.start"
          ? {
              ok: false,
              errorCode: canary,
              errorMessage: prompt.verificationUrl + canary,
            }
          : answer(request),
      );
      const response = await f.post("start", f.args);
      expect(response.status).toBe(409);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain(canary);
      const replay = await f.api.start(f.args);
      expect(replay).toMatchObject({ state: "uncertain" });
      expect(replay).not.toHaveProperty("prompt");
      expect(f.rpc.requests).toHaveLength(2);
    });
  });
  it("tombstones, cancels the exact old run and retries physical revoke after lost reply and environment deletion", async () => {
    await withTestHarness(async (harness) => {
      let firstPhysical = true;
      const f = fixture(harness, (request) => {
        if (request.command.type === "provider.profile.signin.cancel") {
          expect(
            getProviderAccountProfileRevocation(harness.db, {
              hostId: f.host.id,
              providerId: "codex",
              profileId,
            }),
          ).not.toBeNull();
          expect(request.command.hostSessionId).toBe(f.session.id);
          return answer(request, "cancelled");
        }
        if (request.command.type === "provider.account.profiles.revoke") {
          const run = harness.db.$client
            .prepare(
              "SELECT native_state, quiescent_at FROM provider_account_profile_auth_runs WHERE host_id = ? AND provider_id = ? AND profile_id = ?",
            )
            .get(f.host.id, "codex", profileId);
          expect(run).toMatchObject({
            native_state: "cancelled",
            quiescent_at: expect.any(Number),
          });
          if (firstPhysical) {
            firstPhysical = false;
            return { ok: false, errorCode: "lost-reply", errorMessage: canary };
          }
        }
        return answer(request);
      });
      const started = await f.api.start(f.args);
      harness.db
        .delete(environments)
        .where(eq(environments.id, f.environment.id))
        .run();
      const payload = {
        environmentId: f.environment.id,
        profileId,
        expectedHostId: f.host.id,
      };
      const postRevoke = () =>
        f.app.request(
          "/api/v1/system/providers/codex/account-profiles/revoke",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          },
        );
      expect((await postRevoke()).status).toBe(409);
      expect((await postRevoke()).status).toBe(200);
      expect(f.rpc.requests.map((request) => request.command.type)).toEqual([
        "provider.profile.signin.context",
        "provider.profile.signin.start",
        "provider.profile.signin.cancel",
        "provider.profile.signin.retirement_ack",
        "provider.account.profiles.revoke",
        "provider.account.profiles.revoke",
      ]);
      expect(
        getProviderAccountProfileAuthRun(harness.db, started.runId),
      ).toMatchObject({
        phase: "cancelled",
        releasedAt: expect.any(Number),
      });
    });
  });
  it("retains denial and the writer lock when exact cancel cannot prove quiescence", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness, (request) =>
        answer(
          request,
          request.command.type === "provider.profile.signin.cancel"
            ? "interrupted"
            : "waiting",
        ),
      );
      const started = await f.api.start(f.args);
      const response = await f.app.request(
        "/api/v1/system/providers/codex/account-profiles/revoke",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            environmentId: f.environment.id,
            profileId,
            expectedHostId: f.host.id,
          }),
        },
      );
      expect(response.status).toBe(409);
      expect(
        f.rpc.requests.some(
          (request) =>
            request.command.type === "provider.account.profiles.revoke",
        ),
      ).toBe(false);
      expect(
        getProviderAccountProfileAuthRun(harness.db, started.runId)?.releasedAt,
      ).toBeNull();
      expect(
        getProviderAccountProfileRevocation(harness.db, {
          hostId: f.host.id,
          providerId: "codex",
          profileId,
        })?.appliedAt,
      ).toBeNull();
    });
  });
  it("uses verified owner cookie and rejects machine/plugin credentials before validation despite forged gate headers", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-signin-owner-"));
    try {
      await setLocalServerOwnerPassword({
        dataDir,
        username: "owner",
        password: "profile sign-in owner password",
      });
      const harness = await createTestAppHarness({
        dataDir,
        ownerAuthEnabled: true,
      });
      try {
        const f = fixture(harness);
        const key = await harness.deps.machineAuth.issueDaemonHostKey({
          hostId: f.host.id,
        });
        const plugin = f.callers.issue("untrusted-plugin");
        const deniedManagementHeaders: Record<string, string>[] = [
          { [HOST_API_AUTH_HEADER]: key, "x-bb-gate-auth": "session" },
          {
            [PLUGIN_RPC_CALLER_HEADER]: plugin.token,
            "x-bb-gate-auth": "session",
          },
        ];
        for (const headers of deniedManagementHeaders) {
          for (const operation of [
            "start",
            "continue",
            "status",
            "cancel",
            "capture",
          ]) {
            const response = await f.post(
              operation,
              { [canary]: true },
              headers,
            );
            expect(response.status).toBe(403);
            expect(response.headers.get("cache-control")).toBe("no-store");
            expect(await response.text()).not.toContain(canary);
          }
        }
        for (const headers of deniedManagementHeaders) {
          const management = "/api/v1/system/providers/codex/";
          const denied = [
            await f.app.request(
              management + "account-profiles?environmentId=" + canary,
              {
                headers,
              },
            ),
            await f.app.request(management + "account-profiles", {
              method: "POST",
              headers: { "content-type": "application/json", ...headers },
              body: JSON.stringify({ [canary]: true }),
            }),
            await f.app.request(management + "account-profiles/revoke", {
              method: "POST",
              headers: { "content-type": "application/json", ...headers },
              body: JSON.stringify({ [canary]: true }),
            }),
            await f.app.request(management + "account-profiles/logout", {
              method: "POST",
              headers: { "content-type": "application/json", ...headers },
              body: JSON.stringify({ [canary]: true }),
            }),
            await f.app.request(management + "account-bindings/capture", {
              method: "POST",
              headers: { "content-type": "application/json", ...headers },
              body: JSON.stringify({
                accountProfile: { kind: "registered", profileId },
                [canary]: true,
              }),
            }),
          ];
          for (const response of denied) {
            expect(response.status).toBe(403);
            expect(response.headers.get("cache-control")).toBe("no-store");
            expect(await response.text()).not.toContain(canary);
          }
        }
        expect(f.rpc.requests).toHaveLength(0);
        expect(
          getProviderAccountProfileRevocation(harness.db, {
            hostId: f.host.id,
            providerId: "codex",
            profileId,
          }),
        ).toBeNull();
        const forged = await harness.app.request(path + "start", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-bb-gate-auth": "session",
          },
          body: JSON.stringify(f.args),
        });
        expect(forged.status).toBe(401);
        expect(forged.headers.get("cache-control")).toBe("no-store");
        const login = await f.app.request("/api/v1/owner-auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            username: "owner",
            password: "profile sign-in owner password",
          }),
        });
        const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
        if (cookie === undefined) throw new Error("Missing owner cookie");
        const ownerStart = await f.post("start", f.args, { cookie });
        expect(ownerStart.status).toBe(200);
        const started = await ownerStart.json();
        const expiredSession = createServerOwnerSession(
          readLocalServerOwnerCredentials(dataDir),
          Date.now() - (SERVER_OWNER_SESSION_SECONDS + 1) * 1000,
        );
        for (const invalid of ["invalid", expiredSession]) {
          for (const operation of ["continue", "status", "cancel", "capture"]) {
            const response = await f.post(
              operation,
              { runId: started.runId },
              { cookie: cookie.split("=", 1)[0] + "=" + invalid },
            );
            expect(response.status).toBe(401);
            expect(response.headers.get("cache-control")).toBe("no-store");
            expect(await response.text()).not.toContain(canary);
          }
          const response = await f.app.request(
            "/api/v1/system/providers/codex/account-profiles/logout",
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                cookie: cookie.split("=", 1)[0] + "=" + invalid,
              },
              body: JSON.stringify({ [canary]: true }),
            },
          );
          expect(response.status).toBe(401);
          expect(response.headers.get("cache-control")).toBe("no-store");
        }
        const deniedCredentials: Record<string, string>[] = [
          { [PLUGIN_RPC_CALLER_HEADER]: plugin.token },
          { [HOST_API_AUTH_HEADER]: key, "x-bb-gate-auth": "session" },
        ];
        for (const credential of deniedCredentials) {
          for (const operation of ["continue", "status", "cancel", "capture"]) {
            const rejected = await f.post(
              operation,
              { runId: started.runId },
              { cookie, ...credential },
            );
            expect(rejected.status).toBe(403);
            expect(rejected.headers.get("cache-control")).toBe("no-store");
            expect(await rejected.text()).not.toContain(canary);
          }
          const denied = await f.app.request(
            "/api/v1/system/providers/codex/account-profiles/revoke",
            {
              method: "POST",
              headers: { "content-type": "application/json", ...credential },
              body: JSON.stringify({
                environmentId: f.environment.id,
                expectedHostId: f.host.id,
                profileId,
              }),
            },
          );
          expect(denied.status).toBe(403);
          expect(f.rpc.requests).toHaveLength(2);
          expect(
            getProviderAccountProfileRevocation(harness.db, {
              hostId: f.host.id,
              providerId: "codex",
              profileId,
            }),
          ).toBeNull();
          const run = harness.db.$client
            .prepare(
              "SELECT phase FROM provider_account_profile_auth_runs WHERE host_id = ? AND provider_id = ? AND profile_id = ?",
            )
            .get(f.host.id, "codex", profileId);
          expect(run).toEqual({ phase: "waiting" });
        }
        const knownAgent = await f.post(
          "status",
          { runId: "unknown" },
          { cookie, "x-bb-caller-thread": f.thread.id },
        );
        expect(knownAgent.status).toBe(403);
        expect(f.rpc.requests).toHaveLength(2);
      } finally {
        await harness.cleanup();
      }
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
  it("recovers readiness after a real SQLite startup quarantine failure and later successful bounded pass", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const started = await f.api.start(f.args);
      const deps = { ...harness.deps, hub: new NotificationHub() };
      harness.db.$client.pragma("query_only = ON");
      let lifetime: ReturnType<typeof getProviderProfileSignInLifetime>;
      try {
        lifetime = getProviderProfileSignInLifetime(deps);
        await expect(lifetime.ready()).rejects.toMatchObject({
          body: { code: "provider_profile_signin_unavailable" },
        });
        expect(
          getProviderAccountProfileAuthRun(harness.db, started.runId)?.phase,
        ).toBe("waiting");
      } finally {
        harness.db.$client.pragma("query_only = OFF");
      }
      await lifetime.quarantine();
      await expect(lifetime.ready()).resolves.toBeUndefined();
      expect(
        getProviderAccountProfileAuthRun(harness.db, started.runId)?.phase,
      ).toBe("uncertain");
      expect(f.rpc.requests).toHaveLength(2);
      lifetime.dispose();
    });
  });
  it("does not recreate a disposed runtime lifetime or use it for status/native effects", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const started = await f.api.start(f.args);
      const lifetime = getProviderProfileSignInLifetime(harness.deps);
      await lifetime.quarantine();
      const recovered = await lifetime.service.status({ runId: started.runId });
      expect(recovered).toMatchObject({
        runId: started.runId,
        generation: started.generation,
        state: "failed",
        quiescent: true,
      });
      expect(recovered).not.toHaveProperty("prompt");
      const count = f.rpc.requests.length;
      lifetime.dispose();
      expect(getProviderProfileSignInLifetime(harness.deps)).toBe(lifetime);
      await expect(
        lifetime.service.status({ runId: started.runId }),
      ).rejects.toMatchObject({
        body: { code: "provider_profile_signin_unavailable" },
      });
      await lifetime.quarantine();
      expect(f.rpc.requests).toHaveLength(count);
    });
  });
});
