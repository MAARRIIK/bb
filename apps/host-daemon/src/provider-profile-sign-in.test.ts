import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { internal_DO_NOT_USE_RuntimeAuthProviderProcessManager as AuthManager } from "@bb/agent-runtime";
import {
  hostDaemonOnlineRpcCommandSchema,
  type HostDaemonBridgeLaunch,
  type HostDaemonOnlineRpcCommand,
} from "@bb/host-daemon-contract";
import { ProviderProfileSignIn } from "./provider-profile-sign-in.js";
import { CommandRouter } from "./command-router.js";
import { resolveRuntimeBridgeLaunch } from "./command-dispatch-support.js";
import { RuntimeManager } from "./runtime-manager.js";
import { makeDispatchOptions } from "../test/command/dispatch-helpers.js";
import { PROVIDER_BRIDGE_PROTOCOL_VERSION } from "@bb/provider-bridge-protocol";

type Operation =
  | "provider.profile.signin.start"
  | "provider.profile.signin.status"
  | "provider.profile.signin.cancel";
const profileId = "profile_12345678-1234-4123-8123-123456789abc";
const hostId = "enrolled-host";
const hostSessionId = "enrolled-session";

async function allRecords(path: string): Promise<string> {
  if (!existsSync(path)) return "";
  return (
    await Promise.all(
      (await readdir(path, { withFileTypes: true })).map((entry) =>
        entry.isDirectory()
          ? allRecords(join(path, entry.name))
          : readFile(join(path, entry.name), "utf8"),
      ),
    )
  ).join("");
}

async function fixture(mode = "normal", unknownCleanup = false) {
  const root = await mkdtemp(join(tmpdir(), "bb-daemon-signin-"));
  const code = randomUUID(),
    loginId = randomUUID();
  const bytes =
    Buffer.from(`import {appendFileSync,existsSync} from 'node:fs'; import {join} from 'node:path'; import {randomUUID} from 'node:crypto';
const secret=${JSON.stringify(code)}, loginId=${JSON.stringify(loginId)}, root=${JSON.stringify(root)}, mode=${JSON.stringify(mode)}, epoch=randomUUID();
process.stdout.write(secret+'\\n');process.stderr.write(secret+loginId);let context;
export const experimental_providerBridge={experimental_apiVersion:1,start(c){context=c;appendFileSync(join(root,'imports'),process.pid+'\\n');},handleLine(line){const r=JSON.parse(line);appendFileSync(join(root,'calls'),r.method+'\\n');
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:secret,result:{loginId}})+'\\n');
if(r.method==='initialize'){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}})+'\\n');return;}
if(r.method.endsWith('/context')){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{bridgeEpoch:epoch,profileFingerprint:'a'.repeat(64)}})+'\\n');return;}
if(mode==='error'){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{code:-1,message:secret+loginId,data:{loginId}}})+'\\n');return;}
const a=r.params;const result={runId:a.runId,generation:a.generation,bridgeEpoch:a.bridgeEpoch,profileId:a.profileId,deadlineAt:a.deadlineAt,state:r.method.endsWith('/cancel')?'cancelled':'waiting',quiescent:r.method.endsWith('/cancel')};
if(result.state==='waiting')result.prompt={kind:'device-code',userCode:secret,verificationUrl:'https://auth.openai.com/codex/device'};
if(mode==='malformed')result.loginId=loginId;
if(mode==='wrongtuple')result.generation+=1;
if(mode==='delayed'&&r.method.endsWith('/start')){appendFileSync(join(root,'entered'),'entered');setTimeout(()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n'),10000);return;}
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');
if(mode==='exit'&&r.method.endsWith('/start'))setImmediate(()=>process.exit(0));}};`);
  const launch: HostDaemonBridgeLaunch = {
    pluginId: "provider-codex",
    source: {
      kind: "artifact",
      digest: createHash("sha256").update(bytes).digest("hex"),
      byteLength: bytes.length,
    },
    providerOptions: {},
    envPassthrough: [],
    capabilities: {
      providerInstallation: false,
      supportsServiceTier: false,
      permissionModes: ["full"],
      supportsThreadArchive: false,
      supportsThreadRename: false,
      fork: "tip",
    },
  };
  const logger = { debug: vi.fn(), warn: vi.fn() };
  const eventSink = { emit: vi.fn(), flush: vi.fn(async () => undefined) };
  const runtimeManager = new RuntimeManager();
  const fetchPluginHostArtifact = vi.fn(async () =>
    (async function* () {
      yield bytes;
    })(),
  );
  const base = makeDispatchOptions({
    dataDir: root,
    runtimeManager,
    logger,
    eventSink,
    fetchPluginHostArtifact,
  });
  const managerOptions: Array<ConstructorParameters<typeof AuthManager>[0]> =
    [];
  class UnknownCleanupManager extends AuthManager {
    override async shutdown(): Promise<void> {
      await super.shutdown();
      throw new Error(code);
    }
  }
  const helper = new ProviderProfileSignIn({
    hostId,
    dataDir: root,
    resolveBridgeLaunch: (launch) => resolveRuntimeBridgeLaunch(launch, base),
    createManager: (options) => {
      managerOptions.push(options);
      const Manager = unknownCleanup ? UnknownCleanupManager : AuthManager;
      return new Manager({
        ...options,
        bridgeNodeEnv: { BB_PROVIDER_BRIDGE_RECORD_DIR: join(root, "record") },
      });
    },
  });
  helper.setSession(hostSessionId);
  const router = new CommandRouter({ ...base, providerProfileSignIn: helper });
  onTestFinished(async () => {
    try {
      await helper.shutdown();
    } catch (error) {
      if (!unknownCleanup) throw error;
      expect(error).toMatchObject({
        code: "provider_profile_signin_quiescence_unknown",
      });
    }
    await runtimeManager.shutdownAll();
    await rm(root, { recursive: true, force: true });
  });
  const common = {
    hostId,
    hostSessionId,
    providerId: "codex" as const,
    profileId,
    bridgeLaunch: launch,
  };
  const request = (command: HostDaemonOnlineRpcCommand) =>
    router.handleOnlineRpcRequest({
      type: "host-rpc.request",
      requestId: randomUUID(),
      command,
    });
  const context = async (overrides: Partial<typeof common> = {}) => {
    const result = await request({
      type: "provider.profile.signin.context",
      ...common,
      ...overrides,
    });
    if (!result.ok || result.commandType !== "provider.profile.signin.context")
      throw new Error("Expected fake context");
    return result.result;
  };
  const operation = async (
    type: Operation,
    overrides: Record<string, unknown> = {},
  ) => {
    const scope = await context();
    const parsed = hostDaemonOnlineRpcCommandSchema.parse({
      type,
      ...common,
      ...scope,
      runId: "run-a",
      generation: 1,
      deadlineAt: Date.now() + 60_000,
      ...overrides,
    });
    if (
      parsed.type !== "provider.profile.signin.start" &&
      parsed.type !== "provider.profile.signin.status" &&
      parsed.type !== "provider.profile.signin.cancel"
    )
      throw new Error("Expected fake admission");
    return parsed;
  };
  return {
    root,
    code,
    loginId,
    launch,
    logger,
    eventSink,
    fetchPluginHostArtifact,
    helper,
    router,
    request,
    context,
    operation,
    common,
    managerOptions,
  };
}

it("runs four online RPCs through one trusted enrolled auth handle without event or recorder prompt data", async () => {
  const f = await fixture();
  const command = await f.operation("provider.profile.signin.start");
  const start = await f.request(command);
  expect(start).toMatchObject({
    ok: true,
    result: { state: "waiting", prompt: { userCode: f.code } },
  });
  const status = await f.request({
    ...command,
    type: "provider.profile.signin.status",
  });
  expect(status).toMatchObject({
    ok: true,
    result: {
      state: "waiting",
      prompt: { verificationUrl: "https://auth.openai.com/codex/device" },
    },
  });
  expect(
    await f.request({ ...command, type: "provider.profile.signin.cancel" }),
  ).toMatchObject({
    ok: true,
    result: { state: "cancelled", quiescent: true },
  });
  expect(f.fetchPluginHostArtifact).toHaveBeenCalledTimes(1);
  expect(f.managerOptions).toMatchObject([
    {
      authScope: { hostId, hostSessionId },
      workspacePath: join(f.root, "provider-maintenance-workspace"),
    },
  ]);
  expect(
    (await readFile(join(f.root, "imports"), "utf8")).trim().split("\n"),
  ).toHaveLength(1);
  await f.helper.shutdown();
  const metadata =
    JSON.stringify([
      f.logger.debug.mock.calls,
      f.logger.warn.mock.calls,
      f.eventSink.emit.mock.calls,
    ]) + (await allRecords(join(f.root, "record")));
  expect(metadata).not.toContain(f.code);
  expect(metadata).not.toContain(f.loginId);
  expect(metadata).not.toContain("auth.openai.com");
  expect(f.eventSink.emit).not.toHaveBeenCalled();
  expect(f.eventSink.flush).not.toHaveBeenCalled();
});

it.each([{ hostId: "other-host" }, { hostSessionId: "other-session" }])(
  "rejects wrong trusted scope %j before artifact work",
  async (override) => {
    const f = await fixture();
    expect(
      await f.request({
        type: "provider.profile.signin.context",
        ...f.common,
        ...override,
      }),
    ).toMatchObject({
      ok: false,
      errorCode: "provider_profile_signin_scope_changed",
    });
    expect(f.fetchPluginHostArtifact).not.toHaveBeenCalled();
    expect(f.managerOptions).toEqual([]);
  },
);

it("never resolves or respawns an auth worker for missing or changed admission handles", async () => {
  const f = await fixture();
  const command = await f.operation("provider.profile.signin.start");
  for (const type of [
    "provider.profile.signin.status",
    "provider.profile.signin.cancel",
  ] as const)
    expect(await f.request({ ...command, type })).toMatchObject({
      ok: false,
      errorCode: "provider_profile_signin_conflict",
    });
  expect(await f.request(command)).toMatchObject({ ok: true });
  const calls = await readFile(join(f.root, "calls"), "utf8");
  for (const override of [
    { generation: 2 },
    { runId: "other" },
    { deadlineAt: Date.now() + 90_000 },
    { bridgeEpoch: randomUUID() },
    { profileFingerprint: "b".repeat(64) },
    { bridgeLaunch: { ...f.launch, providerOptions: { changed: true } } },
  ]) {
    const altered = hostDaemonOnlineRpcCommandSchema.parse({
      ...command,
      type: "provider.profile.signin.cancel",
      ...override,
    });
    expect(await f.request(altered)).toMatchObject({ ok: false });
  }
  expect(await readFile(join(f.root, "calls"), "utf8")).toBe(calls);
  expect(f.fetchPluginHostArtifact).toHaveBeenCalledTimes(1);
  expect(f.managerOptions).toHaveLength(1);
});

it.each(["error", "malformed", "wrongtuple"])(
  "keeps %s provider failures out of actual router errors and logs",
  async (mode) => {
    const f = await fixture(mode);
    const command = await f.operation("provider.profile.signin.start");
    const response = await f.request(command);
    expect(response).toMatchObject({ ok: false });
    await f.helper.shutdown();
    const output =
      JSON.stringify([
        response,
        f.logger.debug.mock.calls,
        f.logger.warn.mock.calls,
        f.eventSink.emit.mock.calls,
      ]) + (await allRecords(join(f.root, "record")));
    expect(output).not.toContain(f.code);
    expect(output).not.toContain(f.loginId);
    expect(output).not.toContain("auth.openai.com");
    expect(f.logger.warn).not.toHaveBeenCalled();
  },
);

it("sanitizes final router schema failures even when a handler bypasses the native adapter", async () => {
  const f = await fixture();
  const malformed: unknown = {
    state: "waiting",
    prompt: {
      userCode: f.code,
      verificationUrl: "https://auth.openai.com/codex/device",
    },
    loginId: f.loginId,
  };
  const bypass: typeof f.helper.start = async () =>
    JSON.parse(JSON.stringify(malformed));
  const base = makeDispatchOptions({
    runtimeManager: new RuntimeManager(),
    logger: f.logger,
  });
  const router = new CommandRouter({
    ...base,
    providerProfileSignIn: {
      context: f.helper.context.bind(f.helper),
      start: bypass,
      status: f.helper.status.bind(f.helper),
      cancel: f.helper.cancel.bind(f.helper),
    },
  });
  onTestFinished(() => base.runtimeManager.shutdownAll());
  const response = await router.handleOnlineRpcRequest({
    type: "host-rpc.request",
    requestId: randomUUID(),
    command: await f.operation("provider.profile.signin.start"),
  });
  expect(response).toMatchObject({
    ok: false,
    errorCode: "provider_profile_signin_failed",
    errorMessage: "Profile sign-in failed",
  });
  expect(f.logger.warn).not.toHaveBeenCalled();
  expect(JSON.stringify(f.logger.debug.mock.calls)).not.toContain(f.code);
});

it("fences an artifact fetch that returns after the enrolled session changes", async () => {
  const f = await fixture();
  let release: () => void = () => undefined;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = f.fetchPluginHostArtifact.getMockImplementation()!;
  f.fetchPluginHostArtifact.mockImplementationOnce(async () => {
    await blocked;
    return original();
  });
  const pending = f.request({
    type: "provider.profile.signin.context",
    ...f.common,
  });
  await vi.waitFor(() =>
    expect(f.fetchPluginHostArtifact).toHaveBeenCalledTimes(1),
  );
  f.helper.setSession("replacement-session");
  release();
  expect(await pending).toMatchObject({ ok: false });
  expect(f.managerOptions).toEqual([]);
  expect(existsSync(join(f.root, "imports"))).toBe(false);
});

it("retires an old-session writer before new context and drops its delayed prompt", async () => {
  const f = await fixture("delayed");
  const command = await f.operation("provider.profile.signin.start");
  const fence = f.helper.captureSessionFence();
  const pending = f.request(command);
  await vi.waitFor(() =>
    expect(existsSync(join(f.root, "entered"))).toBe(true),
  );
  f.helper.setSession("replacement-session");
  expect(fence()).toBe(false);
  expect(await pending).toMatchObject({ ok: false });
  await f.context({ hostSessionId: "replacement-session" });
  expect(
    (await readFile(join(f.root, "imports"), "utf8")).trim().split("\n"),
  ).toHaveLength(2);
  expect(
    f.managerOptions.map((options) => options.authScope?.hostSessionId),
  ).toEqual([hostSessionId, "replacement-session"]);
  expect(
    await f.request({ ...command, type: "provider.profile.signin.cancel" }),
  ).toMatchObject({
    ok: false,
    errorCode: "provider_profile_signin_scope_changed",
  });
});

it("does not respawn a lost worker for status or cancellation", async () => {
  const f = await fixture("exit");
  const command = await f.operation("provider.profile.signin.start");
  await f.request(command);
  const pid = Number((await readFile(join(f.root, "imports"), "utf8")).trim());
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  for (const type of [
    "provider.profile.signin.status",
    "provider.profile.signin.cancel",
  ] as const)
    expect(await f.request({ ...command, type })).toMatchObject({ ok: false });
  expect(
    (await readFile(join(f.root, "imports"), "utf8")).trim().split("\n"),
  ).toHaveLength(1);
  expect(f.managerOptions).toHaveLength(1);
});

it("rejects admission overflow while retaining the earliest exact cancellation handle", async () => {
  const f = await fixture();
  const command = await f.operation("provider.profile.signin.start");
  for (let generation = 1; generation <= 256; generation++)
    expect(
      await f.request(
        hostDaemonOnlineRpcCommandSchema.parse({ ...command, generation }),
      ),
    ).toMatchObject({ ok: true });
  expect(
    await f.request(
      hostDaemonOnlineRpcCommandSchema.parse({ ...command, generation: 257 }),
    ),
  ).toMatchObject({ ok: false, errorCode: "provider_profile_signin_conflict" });
  expect(
    await f.request({ ...command, type: "provider.profile.signin.cancel" }),
  ).toMatchObject({ ok: true, result: { state: "cancelled", generation: 1 } });
});

it("retains a global retirement fence when old-session cleanup cannot be confirmed", async () => {
  const f = await fixture("normal", true);
  await f.context();
  f.helper.setSession("replacement-session");
  expect(
    await f.request({
      type: "provider.profile.signin.context",
      ...f.common,
      hostSessionId: "replacement-session",
    }),
  ).toMatchObject({
    ok: false,
    errorCode: "provider_profile_signin_quiescence_unknown",
  });
  expect(f.managerOptions).toHaveLength(1);
  expect(JSON.stringify(f.logger.warn.mock.calls)).not.toContain(f.code);
});

it("retires only the captured worker lease on online request cancellation without replay or respawn", async () => {
  const f = await fixture("delayed");
  const command = await f.operation("provider.profile.signin.start");
  const requestId = randomUUID();
  const pending = f.router.handleOnlineRpcRequest({
    type: "host-rpc.request",
    requestId,
    command,
  });
  await vi.waitFor(() =>
    expect(existsSync(join(f.root, "entered"))).toBe(true),
  );
  f.router.cancelOnlineRpcRequest({ type: "host-rpc.cancel", requestId });
  expect(await pending).toMatchObject({ ok: false });
  expect(
    await f.request({ ...command, type: "provider.profile.signin.status" }),
  ).toMatchObject({ ok: false });
  expect(
    (await readFile(join(f.root, "imports"), "utf8")).trim().split("\n"),
  ).toHaveLength(1);
  expect(JSON.stringify(f.logger.warn.mock.calls)).not.toContain(f.code);
  expect(f.eventSink.emit).not.toHaveBeenCalled();
});
