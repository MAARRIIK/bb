import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { spawnManagedProcess } from "@bb/process-utils";
import { PROVIDER_BRIDGE_PROTOCOL_VERSION } from "@bb/provider-bridge-protocol";
import { RuntimeAuthProviderProcessManager } from "./runtime-auth-provider-process.js";
import {
  resolveAuthBridgeWorkerProcessArgs,
  resolveBridgeWorkerProcessArgs,
} from "./shared/bridge-path.js";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

const bridgeBundleDir =
  process.env.BB_TEST_AUTH_BUNDLE_DIR ??
  fileURLToPath(new URL("../dist/test-bridges", import.meta.url));
const host = { hostId: "packaged-host", hostSessionId: "packaged-session" };

async function records(directory: string): Promise<string> {
  const entries = await readdir(directory, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map((entry) =>
        entry.isDirectory()
          ? records(join(directory, entry.name))
          : readFile(join(directory, entry.name), "utf8"),
      ),
    )
  ).join("");
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bb-packaged-auth-"));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const sentinel = randomUUID();
  const artifact = join(root, "fake-provider.mjs");
  await writeFile(
    artifact,
    `import {appendFileSync} from 'node:fs'; import {join} from 'node:path';
const root=${JSON.stringify(root)}, secret=${JSON.stringify(sentinel)}; let context;
appendFileSync(join(root,'imports'), 'imported');
process.stdout.write(secret+'\\n');process.stderr.write(secret);
export const experimental_providerBridge={experimental_apiVersion:1,start(c){context=c;},handleLine(line){
const r=JSON.parse(line);appendFileSync(join(root,'methods'),r.method+'\\n');
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:secret,result:secret})+'\\n');
const result=r.method==='initialize'?{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}:{execArgv:process.execArgv,host:context.internal_DO_NOT_USE_authHost??null,frozen:Object.isFrozen(context)&&Object.isFrozen(context.internal_DO_NOT_USE_authHost),purpose:globalThis[Symbol.for('bb.providerAuthMetadataOnly')],prompt:{userCode:secret,verificationUrl:'https://example.invalid/'+secret}};
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{message:secret}})+'\\n');}};`,
  );
  const bridgeLaunch: AgentRuntimeBridgeLaunch = {
    pluginId: "packaged-fake",
    dataDir: root,
    source: {
      kind: "artifact",
      digest: "b".repeat(64),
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
  return {
    root,
    sentinel,
    artifact,
    scope: { providerId: "codex", bridgeLaunch },
  };
}

async function runWorker(args: string[], input: object[], root: string) {
  const managed = spawnManagedProcess({
    command: process.execPath,
    args,
    cwd: root,
    env: {
      ...process.env,
      NODE_OPTIONS: "",
      BB_PROVIDER_BRIDGE_RECORD_DIR: join(root, "record"),
    },
  });
  onTestFinished(() => managed.stop().then(() => undefined));
  let stdout = "",
    stderr = "";
  managed.child.stdout.on("data", (chunk) => {
    stdout += String(chunk);
  });
  managed.child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const closed = new Promise<number | null>((resolve, reject) => {
    managed.child.once("close", resolve);
    managed.child.once("error", reject);
  });
  managed.child.stdin.end(
    input.map((value) => JSON.stringify(value) + "\n").join(""),
  );
  return { code: await closed, stdout, stderr };
}

it("runs the produced fixed auth mjs without a TypeScript loader and records only metadata", async () => {
  const f = await fixture();
  const args = resolveAuthBridgeWorkerProcessArgs({ bridgeBundleDir });
  expect(args).toEqual([
    join(bridgeBundleDir, "bb-provider-auth-bridge-worker.mjs"),
  ]);
  expect(existsSync(args[0]!)).toBe(true);
  const diagnostics: string[] = [];
  const manager = new RuntimeAuthProviderProcessManager({
    workspacePath: f.root,
    authScope: host,
    bridgeBundleDir,
    bridgeNodeExecutablePath: process.execPath,
    bridgeNodeEnv: { BB_PROVIDER_BRIDGE_RECORD_DIR: join(f.root, "record") },
    onDiagnostic: (category) => diagnostics.push(category),
  });
  onTestFinished(() => manager.shutdown());
  await manager.ensureProvider(f.scope);
  const result = await manager.request({
    ...f.scope,
    method: "provider/account/profiles/sign-in/status",
    params: { sentinel: f.sentinel },
    resultSchema: z.object({
      execArgv: z.array(z.string()),
      host: z.object({ hostId: z.string(), hostSessionId: z.string() }),
      frozen: z.boolean(),
      purpose: z.boolean(),
      prompt: z.object({ userCode: z.string(), verificationUrl: z.string() }),
    }),
  });
  expect(result).toMatchObject({
    execArgv: [],
    host,
    frozen: true,
    purpose: true,
    prompt: { userCode: f.sentinel },
  });
  await manager.shutdown();
  expect(diagnostics).toContain("stderr");
  const recorded = await records(join(f.root, "record"));
  expect(recorded).toContain("provider/account/profiles/sign-in/status");
  expect(recorded).not.toContain(f.sentinel);
  expect(recorded).not.toContain("example.invalid");
  expect(recorded).not.toContain(host.hostSessionId);
});

it("rejects thread and turn operations in the produced auth worker before the artifact handles them", async () => {
  const f = await fixture();
  const output = await runWorker(
    [
      ...resolveAuthBridgeWorkerProcessArgs({ bridgeBundleDir }),
      f.artifact,
      "packaged-fake",
      f.root,
      JSON.stringify(host),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "thread/start",
        params: { sentinel: f.sentinel },
      },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "turn/start",
        params: { sentinel: f.sentinel },
      },
    ],
    f.root,
  );
  expect(output.code).toBe(0);
  expect(
    output.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual([
    {
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32601, message: "Provider auth request rejected" },
    },
    {
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32601, message: "Provider auth request rejected" },
    },
  ]);
  expect(output.stdout + output.stderr).not.toContain(f.sentinel);
  expect(existsSync(join(f.root, "methods"))).toBe(false);
  expect(await records(join(f.root, "record"))).not.toContain(f.sentinel);
});

it.each([{ scope: [] }, { scope: ["{}"] }, { scope: ["malformed"] }])(
  "rejects missing or invalid startup scope %j before importing the fake provider",
  async ({ scope }) => {
    const f = await fixture();
    const output = await runWorker(
      [
        ...resolveAuthBridgeWorkerProcessArgs({ bridgeBundleDir }),
        f.artifact,
        "packaged-fake",
        f.root,
        ...scope,
      ],
      [],
      f.root,
    );
    expect(output.code).toBe(1);
    expect(output.stdout).toBe("");
    expect(output.stderr).toBe("Provider auth diagnostic: stderr\n");
    expect(existsSync(join(f.root, "imports"))).toBe(false);
  },
);

it("keeps the ordinary produced worker recording payloads and ignores auth startup scope", async () => {
  const f = await fixture();
  const output = await runWorker(
    [
      ...resolveBridgeWorkerProcessArgs({ bridgeBundleDir }),
      f.artifact,
      "packaged-fake",
      f.root,
      JSON.stringify(host),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "provider/account/profiles/sign-in/status",
        params: {},
      },
    ],
    f.root,
  );
  expect(output.code).toBe(0);
  const response = output.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .find((frame) => frame.id === 1 && frame.result);
  expect(response.result).toMatchObject({
    execArgv: [],
    host: null,
    purpose: false,
  });
  expect(await records(join(f.root, "record"))).toContain(f.sentinel);
});

it("fails with a missing auth bundle without importing the ordinary worker or provider", async () => {
  const f = await fixture();
  const incompleteBundle = join(f.root, "incomplete");
  await mkdir(incompleteBundle);
  const fallbackMarker = join(f.root, "ordinary-fallback");
  await writeFile(
    join(incompleteBundle, "bb-provider-bridge-worker.mjs"),
    `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(fallbackMarker)},'executed');`,
  );
  const manager = new RuntimeAuthProviderProcessManager({
    workspacePath: f.root,
    authScope: host,
    bridgeBundleDir: incompleteBundle,
    bridgeNodeExecutablePath: process.execPath,
  });
  onTestFinished(() => manager.shutdown());
  await expect(manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "startup_failed",
  });
  await manager.shutdown();
  expect(existsSync(fallbackMarker)).toBe(false);
  expect(existsSync(join(f.root, "imports"))).toBe(false);
});

it("reuses the exact compiled auth worker for two valid profiles and an exact admission replay", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-auth-worker-multi-profile-"));
  const workerPath = join(
    bridgeBundleDir,
    "bb-provider-auth-bridge-worker.mjs",
  );
  const expectedDigest = createHash("sha256")
    .update(await readFile(workerPath))
    .digest("hex");
  const artifact = join(root, "multi-profile-provider.mjs");
  await mkdir(join(root, "home"));
  await writeFile(
    artifact,
    `
import {appendFileSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
let root;
let starts=0;
export const experimental_providerBridge={
experimental_apiVersion:1,
start(context){root=context.dataDir;appendFileSync(join(root,'imports'),String(process.pid)+'\\n');},
handleLine(line){
const request=JSON.parse(line);
let result;
if(request.method==='initialize')result={protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}};
else {
starts++;
const params=request.params;
appendFileSync(join(root,'admissions'),JSON.stringify(params)+'\\n');
result={pid:process.pid,argv:process.argv,digest:createHash('sha256').update(readFileSync(process.argv[1])).digest('hex'),profileId:params.profileId,runId:params.runId,starts};
}
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n');
},
};
`,
  );
  const trustedHost = { hostId: randomUUID(), hostSessionId: randomUUID() };
  const launch: AgentRuntimeBridgeLaunch = {
    pluginId: "multi-profile-synthetic",
    dataDir: root,
    source: {
      kind: "artifact",
      artifactPath: artifact,
      digest: createHash("sha256")
        .update(await readFile(artifact))
        .digest("hex"),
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
  const manager = new RuntimeAuthProviderProcessManager({
    workspacePath: root,
    authScope: trustedHost,
    bridgeBundleDir,
    bridgeNodeExecutablePath: process.execPath,
    bridgeNodeEnv: {
      HOME: join(root, "home"),
      USERPROFILE: join(root, "home"),
      XDG_CONFIG_HOME: join(root, "home"),
      BB_PROVIDER_BRIDGE_RECORD_DIR: "",
    },
  });
  onTestFinished(async () => {
    try {
      await manager.shutdown();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  const scope = { providerId: "codex", bridgeLaunch: launch };
  await manager.ensureProvider(scope);
  const makeAdmission = () => ({
    ...trustedHost,
    providerId: "codex",
    profileId: "profile_" + randomUUID(),
    profileFingerprint: "a".repeat(64),
    runId: randomUUID(),
    generation: 1,
    bridgeEpoch: randomUUID(),
    deadlineAt: Date.now() + 60_000,
  });
  const first = makeAdmission();
  const second = makeAdmission();
  expect(second.profileId).not.toBe(first.profileId);
  expect(second.runId).not.toBe(first.runId);
  const responseSchema = z.object({
    pid: z.number().int().positive(),
    argv: z.array(z.string()),
    digest: z.string(),
    profileId: z.string(),
    runId: z.string(),
    starts: z.number(),
  });
  const handle = manager.captureProviderHandle(scope);
  const results = [];
  for (const [index, params] of [first, second, first].entries()) {
    await manager.ensureProvider(scope);
    expect(manager.captureProviderHandle(scope)).toBe(handle);
    const result = await manager.request({
      ...scope,
      method: "provider/account/profiles/sign-in/start",
      params,
      resultSchema: responseSchema,
    });
    expect(result.argv[1]).toBe(workerPath);
    expect(result.digest).toBe(expectedDigest);
    expect(result.profileId).toBe(params.profileId);
    expect(result.runId).toBe(params.runId);
    expect(result.starts).toBe(index + 1);
    results.push(result);
  }
  expect(new Set(results.map((result) => result.pid)).size).toBe(1);
  expect(
    (await readFile(join(root, "imports"), "utf8")).trim().split("\n"),
  ).toEqual([String(results[0]?.pid)]);
  expect(
    (await readFile(join(root, "admissions"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual([first, second, first]);
});
