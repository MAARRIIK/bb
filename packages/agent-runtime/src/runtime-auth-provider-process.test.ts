import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { PROVIDER_BRIDGE_PROTOCOL_VERSION } from "@bb/provider-bridge-protocol";
import { spawnManagedProcess } from "@bb/process-utils";
import {
  internal_DO_NOT_USE_authProviderProcessKey,
  RuntimeAuthProviderProcessManager,
} from "./runtime-auth-provider-process.js";
import { bridgeLaunchProcessKey } from "./bridge-launch-process-key.js";
import { createProviderForId } from "./provider-registry.js";
import {
  resolveAuthBridgeWorkerProcessArgs,
  resolveBridgeWorkerProcessArgs,
} from "./shared/bridge-path.js";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

async function allFiles(path: string): Promise<string> {
  const entries = await readdir(path, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map((entry) =>
        entry.isDirectory()
          ? allFiles(join(path, entry.name))
          : readFile(join(path, entry.name), "utf8"),
      ),
    )
  ).join("");
}
async function fixture(source: string) {
  const root = await mkdtemp(join(tmpdir(), "bb-auth-process-"));
  const artifact = join(root, "bridge.mjs");
  await writeFile(artifact, source);
  const launch: AgentRuntimeBridgeLaunch = {
    pluginId: "auth-test",
    dataDir: root,
    source: {
      kind: "artifact",
      digest: "a".repeat(64),
      artifactPath: artifact,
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
  const diagnostics: string[] = [];
  const manager = new RuntimeAuthProviderProcessManager({
    workspacePath: root,
    authScope: { hostId: randomUUID(), hostSessionId: randomUUID() },
    bridgeNodeExecutablePath: process.execPath,
    bridgeNodeEnv: { BB_PROVIDER_BRIDGE_RECORD_DIR: join(root, "record") },
    onDiagnostic: (category) => diagnostics.push(category),
  });
  onTestFinished(async () => {
    try {
      await manager.shutdown();
    } catch (error) {
      expect(error).toMatchObject({ code: "quiescence_unknown" });
    }
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    artifact,
    launch,
    manager,
    diagnostics,
    scope: { providerId: "codex", bridgeLaunch: launch },
  };
}

it("uses a dedicated fixed entry and process namespace with one auth child across concurrent ensure calls", async () => {
  const source = `import {appendFileSync} from 'node:fs'; import {join} from 'node:path'; let root; export const experimental_providerBridge={experimental_apiVersion:1,start(c){root=c.dataDir;appendFileSync(join(root,'starts'),process.pid+'\\n');},handleLine(line){const r=JSON.parse(line);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:r.method==='initialize'?{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}:{pid:process.pid}})+'\\n');}};`;
  const f = await fixture(source);
  await Promise.all([
    f.manager.ensureProvider(f.scope),
    f.manager.ensureProvider(f.scope),
  ]);
  const result = await f.manager.request({
    ...f.scope,
    method: "provider/account/profiles/sign-in/context",
    params: {},
    resultSchema: z.object({ pid: z.number() }),
  });
  expect(
    (await readFile(join(f.root, "starts"), "utf8")).trim().split("\n"),
  ).toEqual([String(result.pid)]);
  const normal = createProviderForId("codex", {
    bridgeLaunch: f.launch,
    bridgeNodeExecutablePath: process.execPath,
  });
  expect(normal.process.args).toContainEqual(
    expect.stringMatching(/bridge-worker-entry\.ts$/u),
  );
  expect(normal.process.args).not.toContainEqual(
    expect.stringMatching(/auth-bridge-worker-entry\.ts$/u),
  );
  expect(internal_DO_NOT_USE_authProviderProcessKey(f.scope)).not.toBe(
    bridgeLaunchProcessKey(f.launch),
  );
  expect(
    resolveAuthBridgeWorkerProcessArgs({ bridgeBundleDir: f.root }),
  ).toEqual([join(f.root, "bb-provider-auth-bridge-worker.mjs")]);
  expect(resolveAuthBridgeWorkerProcessArgs({})).not.toEqual(
    resolveBridgeWorkerProcessArgs({}),
  );
  const ordinary = spawnManagedProcess({
    command: normal.process.command,
    args: normal.process.args,
    cwd: f.root,
    env: {
      ...process.env,
      ...normal.process.env,
      BB_PROVIDER_BRIDGE_RECORD_DIR: "",
    },
  });
  onTestFinished(async () => {
    await ordinary.stop();
  });
  const ordinaryResult = await new Promise<{ pid: number }>((resolve) => {
    ordinary.child.stdout.once("data", (chunk) =>
      resolve(JSON.parse(String(chunk)).result),
    );
    ordinary.child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "provider/account/profiles/sign-in/context",
        params: {},
      }) + "\n",
    );
  });
  expect(ordinaryResult.pid).not.toBe(result.pid);
});

it("keeps correlated auth results functional while stderr/errors/unknown/late frames and recorder output stay private", async () => {
  const sentinel = randomUUID();
  const f = await fixture(
    `const secret=${JSON.stringify(sentinel)};process.stdout.write(secret+'\\n');process.stderr.write(secret);export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);process.stderr.write(secret);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:secret,result:secret})+'\\n');process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:r.method==='initialize'?{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}:{prompt:{userCode:secret,verificationUrl:'https://example.invalid/'+secret}}})+'\\n');process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{message:secret}})+'\\n');}};`,
  );
  await f.manager.ensureProvider(f.scope);
  expect(
    await f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/status",
      params: {},
      resultSchema: z.object({
        prompt: z.object({ userCode: z.string(), verificationUrl: z.string() }),
      }),
    }),
  ).toEqual({
    prompt: {
      userCode: sentinel,
      verificationUrl: `https://example.invalid/${sentinel}`,
    },
  });
  await f.manager.shutdownProvider(f.scope);
  expect(f.diagnostics.length).toBeGreaterThan(0);
  expect(
    f.diagnostics.every((value) =>
      ["stderr", "invalid_frame", "exit"].includes(value),
    ),
  ).toBe(true);
  expect(await allFiles(join(f.root, "record"))).not.toContain(sentinel);
});

it.each(["rpc", "schema", "exit", "import"] as const)(
  "returns only fixed auth error metadata after %s failure",
  async (kind) => {
    const sentinel = randomUUID();
    const source =
      kind === "import"
        ? `throw new Error(${JSON.stringify(sentinel)});`
        : `const secret=${JSON.stringify(sentinel)};export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);if(r.method==='initialize'){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}})+'\\n');return;} ${kind === "exit" ? "process.stderr.write(secret);process.exit(2);" : `process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,${kind === "rpc" ? "error:{message:secret,data:secret}" : "result:{[secret]:secret}"}})+'\\n');`}}};`;
    const f = await fixture(source);
    let failure: unknown;
    try {
      await f.manager.ensureProvider(f.scope);
      await f.manager.request({
        ...f.scope,
        method: "provider/account/profiles/sign-in/start",
        params: {},
        resultSchema: z.object({ required: z.string() }),
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).not.toContain(sentinel);
    expect(String(failure)).toMatch(
      /Provider auth process: (startup_failed|request_failed)/u,
    );
    expect(JSON.stringify(f.diagnostics)).not.toContain(sentinel);
    expect(await allFiles(join(f.root, "record"))).not.toContain(sentinel);
  },
);

it("does not run inherited Node preloads before the auth bootstrap", async () => {
  const sentinel = randomUUID();
  const f = await fixture(
    `export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}})+'\\n');}};`,
  );
  const effect = join(f.root, "preloaded");
  const preload = join(f.root, "preload.cjs");
  await writeFile(
    preload,
    `require('node:fs').writeFileSync(${JSON.stringify(effect)},${JSON.stringify(sentinel)});`,
  );
  const manager = new RuntimeAuthProviderProcessManager({
    workspacePath: f.root,
    authScope: { hostId: randomUUID(), hostSessionId: randomUUID() },
    bridgeNodeExecutablePath: process.execPath,
    bridgeNodeEnv: { NODE_OPTIONS: `--require=${preload}` },
  });
  onTestFinished(async () => {
    try {
      await manager.shutdown();
    } catch (error) {
      expect(error).toMatchObject({ code: "quiescence_unknown" });
    }
  });
  await manager.ensureProvider(f.scope);
  expect(existsSync(effect)).toBe(false);
});

it("retires an uncertain timed-out worker instead of accumulating leaked request IDs", async () => {
  const f = await fixture(
    `export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);if(r.method==='initialize')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}})+'\\n');}};`,
  );
  await f.manager.ensureProvider(f.scope);
  await expect(
    f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/start",
      params: {},
      resultSchema: z.unknown(),
      timeoutMs: 20,
    }),
  ).rejects.toMatchObject({ code: "request_failed" });
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
  await expect(
    f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/cancel",
      params: {},
      resultSchema: z.unknown(),
    }),
  ).rejects.toMatchObject({ code: "not_running" });
});

it("preserves a cancellation slot when auth request admission is saturated", async () => {
  const f = await fixture(
    `let seen=0;export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);if(r.method==='initialize')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}})+'\\n');else if(r.method==='provider/account/profiles/sign-in/cancel')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{seen}})+'\\n');else seen++;}};`,
  );
  await f.manager.ensureProvider(f.scope);
  const pending = Array.from({ length: 256 }, () =>
    f.manager
      .request({
        ...f.scope,
        method: "provider/account/profiles/sign-in/status",
        params: {},
        resultSchema: z.unknown(),
      })
      .catch(() => undefined),
  );
  expect(
    await f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/cancel",
      params: {},
      resultSchema: z.object({ seen: z.number() }),
    }),
  ).toEqual({ seen: 256 });
  await f.manager.shutdownProvider(f.scope);
  await Promise.all(pending);
});

it("snapshots trusted enrollment at construction and ignores request-supplied host fields", async () => {
  const source = `let context;export const experimental_providerBridge={experimental_apiVersion:1,start(c){context=c;},handleLine(line){const r=JSON.parse(line);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:r.method==='initialize'?{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}:context.internal_DO_NOT_USE_authHost})+'\\n');}};`;
  const f = await fixture(source);
  const authScope = { hostId: randomUUID(), hostSessionId: randomUUID() };
  const captured = { ...authScope };
  const options = {
    workspacePath: f.root,
    bridgeNodeExecutablePath: process.execPath,
    authScope,
  };
  const manager = new RuntimeAuthProviderProcessManager(options);
  onTestFinished(() => manager.shutdown());
  authScope.hostId = randomUUID();
  options.authScope = { hostId: randomUUID(), hostSessionId: randomUUID() };
  await manager.ensureProvider(f.scope);
  expect(
    await manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/context",
      params: { authScope: options.authScope },
      resultSchema: z.object({ hostId: z.string(), hostSessionId: z.string() }),
    }),
  ).toEqual(captured);
  expect(
    internal_DO_NOT_USE_authProviderProcessKey(f.scope, captured),
  ).not.toBe(
    internal_DO_NOT_USE_authProviderProcessKey(f.scope, options.authScope),
  );
});

it("does not start a provider without trusted constructor enrollment", async () => {
  const marker = randomUUID();
  const f = await fixture(
    `import {writeFileSync} from 'node:fs';import {join} from 'node:path';writeFileSync(join(process.argv[4],${JSON.stringify(marker)}),'effect');export const experimental_providerBridge={experimental_apiVersion:1,handleLine(){}};`,
  );
  const manager = new RuntimeAuthProviderProcessManager({
    workspacePath: f.root,
    bridgeNodeExecutablePath: process.execPath,
  });
  onTestFinished(() => manager.shutdown());
  await expect(manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "startup_failed",
  });
  expect(existsSync(join(f.root, marker))).toBe(false);
});

it("binds opaque auth handles to the exact process object across worker retirement and replacement", async () => {
  const f = await fixture(
    `import {appendFileSync} from 'node:fs'; import {join} from 'node:path';let root; export const experimental_providerBridge={experimental_apiVersion:1,start(c){root=c.dataDir;},handleLine(line){const r=JSON.parse(line);appendFileSync(join(root,'lease-calls'),r.method+'\\n');process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:r.method==='initialize'?{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}:{pid:process.pid}})+'\\n');}};`,
  );
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  await expect(
    f.manager.shutdownProvider({
      ...f.scope,
      expectedHandle: Object.freeze({}),
    }),
  ).rejects.toMatchObject({ code: "not_running" });
  await f.manager.ensureProvider(f.scope);
  const original = f.manager.captureProviderHandle(f.scope);
  if (original === null) throw new Error("Expected process handle");
  expect(Object.isFrozen(original)).toBe(true);
  expect(Reflect.ownKeys(original)).toEqual([]);
  const request = (expectedHandle: Readonly<object>) =>
    f.manager.request({
      ...f.scope,
      expectedHandle,
      method: "provider/account/profiles/sign-in/status",
      params: {},
      resultSchema: z.object({ pid: z.number() }),
    });
  const first = await request(original);
  await f.manager.shutdownProvider(f.scope);
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  await f.manager.ensureProvider(f.scope);
  const replacement = f.manager.captureProviderHandle(f.scope);
  if (replacement === null) throw new Error("Expected replacement handle");
  expect(replacement).not.toBe(original);
  const calls = await readFile(join(f.root, "lease-calls"), "utf8");
  await expect(request(original)).rejects.toMatchObject({
    code: "not_running",
  });
  await expect(request(Object.freeze({}))).rejects.toMatchObject({
    code: "not_running",
  });
  await expect(
    f.manager.shutdownProvider({ ...f.scope, expectedHandle: original }),
  ).rejects.toMatchObject({ code: "not_running" });
  expect(await readFile(join(f.root, "lease-calls"), "utf8")).toBe(calls);
  expect((await request(replacement)).pid).not.toBe(first.pid);
});
