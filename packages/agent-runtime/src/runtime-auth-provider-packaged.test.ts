import type { ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  copyFile,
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
import { expect, it, onTestFinished, vi } from "vitest";
import { RuntimeAuthKeeperOwnerConnection } from "./runtime-auth-keeper.js";
import { z } from "zod";
import { INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS, internalProviderAuthKeeperCanonicalJson, internalProviderAuthKeeperHashInput, internalProviderAuthKeeperProofFactHashInput } from "@bb/domain/internal-provider-auth-keeper";
import { RuntimeAuthKeeperPrivateRecoveryClient } from "./runtime-auth-keeper-endpoint.js";
import { spawnManagedProcess } from "@bb/process-utils";
import { PROVIDER_BRIDGE_PROTOCOL_VERSION, providerProfileSignInViewSchema } from "@bb/provider-bridge-protocol";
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
  const root = await mkdtemp("/tmp/bbpa-");
  let mayRemove = true;
  onTestFinished(async () => {
    if (!mayRemove) throw new Error(`Keeper exit not observed; fixture preserved at ${root}`);
    await rm(root, { force: true, recursive: true });
  });
  const sentinel = randomUUID();
  const artifact = join(root, "fake-provider.mjs");
  await writeFile(
    artifact,
    `import {appendFileSync,readFileSync,writeFileSync} from 'node:fs'; import {createHash} from 'node:crypto'; import {join} from 'node:path';
const root=${JSON.stringify(root)}, secret=${JSON.stringify(sentinel)}; let context;const epoch=${JSON.stringify(randomUUID())};
appendFileSync(join(root,'imports'), 'imported');
process.stdout.write(secret+'\\n');process.stderr.write(secret);
export const experimental_providerBridge={experimental_apiVersion:1,start(c){context=c;writeFileSync(join(root,'worker-meta'),JSON.stringify({argv:process.argv,execArgv:process.execArgv,digest:createHash('sha256').update(readFileSync(process.argv[1])).digest('hex'),host:c.internal_DO_NOT_USE_authHost,frozen:Object.isFrozen(c)&&Object.isFrozen(c.internal_DO_NOT_USE_authHost),purpose:globalThis[Symbol.for('bb.providerAuthMetadataOnly')]}));},handleLine(line){
const r=JSON.parse(line);appendFileSync(join(root,'methods'),r.method+'\\n');
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:secret,result:secret})+'\\n');
const result=r.method==='initialize'?{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}:r.method.endsWith('/context')?{bridgeEpoch:epoch,profileFingerprint:'a'.repeat(64)}:r.method.endsWith('/start')?{runId:r.params.runId,generation:r.params.generation,profileId:r.params.profileId,bridgeEpoch:r.params.bridgeEpoch,deadlineAt:r.params.deadlineAt,state:'waiting',quiescent:false}:{execArgv:process.execArgv,host:context.internal_DO_NOT_USE_authHost??null,frozen:Object.isFrozen(context)&&Object.isFrozen(context.internal_DO_NOT_USE_authHost),purpose:globalThis[Symbol.for('bb.providerAuthMetadataOnly')],prompt:{userCode:secret,verificationUrl:'https://example.invalid/'+secret}};
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{message:secret}})+'\\n');}};`,
  );
  const bridgeLaunch: AgentRuntimeBridgeLaunch = {
    pluginId: "packaged-fake",
    dataDir: root,
    source: {
      kind: "artifact",
      digest: createHash("sha256").update(await readFile(artifact)).digest("hex"),
      artifactPath: artifact,
    },
    providerOptions: {},
    envPassthrough: [],
    privateEnvNames: [],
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
    bridgeLaunch,
    protectRoot: () => { mayRemove = false; },
    releaseRoot: () => { mayRemove = true; },
  };
}

function sha(value: string | Buffer): string { return createHash("sha256").update(value).digest("hex"); }
async function managerFixture(f: Awaited<ReturnType<typeof fixture>>, bundleDir: string, expectedUnknown = false) {
  const bytes = await readFile(f.artifact);
  const admittedLaunch = { pluginId: f.bridgeLaunch.pluginId, source: { kind: "artifact" as const, digest: sha(bytes), byteLength: bytes.length }, providerOptions: f.bridgeLaunch.providerOptions, envPassthrough: f.bridgeLaunch.envPassthrough, privateEnvNames: f.bridgeLaunch.privateEnvNames, capabilities: f.bridgeLaunch.capabilities };
  const authority = { hostId: host.hostId, currentHostSessionId: host.hostSessionId, currentEnrollmentId: "fixture-enrollment", currentDaemonIncarnation: randomUUID() };
  const attemptPin = { version: 1 as const, hostId: host.hostId, providerId: "codex" as const, profileId: `profile_${randomUUID()}`, runId: randomUUID(), generation: 1, originalOwnerServerEpoch: randomUUID(), originalHostSessionId: host.hostSessionId, originalEnrollmentId: authority.currentEnrollmentId, originalDaemonIncarnation: authority.currentDaemonIncarnation, deadlineAt: Date.now() + 60_000, launchDigest: sha(internalProviderAuthKeeperCanonicalJson(admittedLaunch)) };
  const attemptPinHash = sha(internalProviderAuthKeeperHashInput(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt, attemptPin));
  const diagnostics: string[] = [];
  const manager = new RuntimeAuthProviderProcessManager({ workspacePath: f.root, authScope: host, bridgeBundleDir: bundleDir, bridgeNodeExecutablePath: process.execPath, bridgeNodeEnv: { HOME: f.root, USERPROFILE: f.root, BB_PROVIDER_BRIDGE_RECORD_DIR: join(f.root, "record") }, persistentOwner: { inventoryRoot: join(f.root, "inventory"), socketRoot: join(f.root, "sockets"), currentAuthority: authority }, onDiagnostic: (category) => diagnostics.push(category) });
  const scope = { providerId: "codex" as const, profileId: attemptPin.profileId, attemptPin, admittedLaunch, bridgeLaunch: f.bridgeLaunch, timing: { contextMs: 2_000, maxNativeMs: 60_000, cleanupMs: 1_000 }, renewalAuthority: null };
  onTestFinished(async () => {
    if (expectedUnknown) await expect(manager.shutdown()).rejects.toMatchObject({ code: "quiescence_unknown" });
    else await manager.shutdown();
    const metadata = manager.retirementEvidenceForAttempt(attemptPinHash);
    const evidence = metadata?.retirementEvidence;
    if (metadata !== null && evidence !== null && evidence !== undefined) {
      const client = await RuntimeAuthKeeperPrivateRecoveryClient.open({ inventoryRoot: join(f.root, "inventory"), socketRoot: join(f.root, "sockets"), attemptPin, attemptPinHash, leasePin: metadata.leasePin, leasePinHash: metadata.leasePinHash, currentAuthority: authority });
      const fixtureResourceCas = { retirementCasId: randomUUID(), attemptPinHash, leasePinHash: metadata.leasePinHash, proofRef: evidence.kind === "native-retired" ? { kind: evidence.kind, id: evidence.terminalProofId } : { kind: evidence.kind, id: evidence.decision.fenceDecisionId }, evidenceDigest: sha(internalProviderAuthKeeperProofFactHashInput(evidence)), cleanupClaimId: null, appliedAt: Date.now() };
      expect(await client.acknowledgeRetirement(fixtureResourceCas)).toMatchObject({ acknowledged: true });
    }
  });
  return { manager, scope, diagnostics, attemptPinHash };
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
  expect(existsSync(join(bridgeBundleDir, "bb-runtime-auth-keeper.mjs"))).toBe(true);
  expect(existsSync(join(bridgeBundleDir, "bb-runtime-auth-keeper-anchor.mjs"))).toBe(true);
  const f2 = await managerFixture(f, bridgeBundleDir);
  await f2.manager.ensureProvider(f2.scope);
  const result = await f2.manager.request({ ...f2.scope, method: "provider/account/profiles/sign-in/context", params: { providerId: "codex", profileId: f2.scope.profileId }, resultSchema: z.object({ bridgeEpoch: z.string().uuid(), profileFingerprint: z.string() }) });
  expect(result.profileFingerprint).toBe("a".repeat(64));
  const handle = f2.manager.captureProviderHandle(f2.scope);
  expect(handle).not.toBeNull();
  const admission = { ...host, providerId: "codex" as const, profileId: f2.scope.profileId, ...result, runId: f2.scope.attemptPin.runId, generation: f2.scope.attemptPin.generation, deadlineAt: f2.scope.attemptPin.deadlineAt };
  expect(await f2.manager.request({ ...f2.scope, method: "provider/account/profiles/sign-in/start", params: admission, resultSchema: providerProfileSignInViewSchema })).toMatchObject({ runId: admission.runId, profileId: admission.profileId, state: "waiting" });
  if (handle === null) throw new Error("Missing keeper handle");
  expect(f2.manager.capturedKeeperEvidence(handle)?.bindingAck).not.toBeNull();

  const metadata = JSON.parse(await readFile(join(f.root, "worker-meta"), "utf8"));
  expect(metadata).toMatchObject({ execArgv: [], host, frozen: true, purpose: true, digest: sha(await readFile(args[0]!)) });
  expect(metadata.argv[1]).toBe(args[0]);
  const legacy = await runWorker([...args, f.artifact, "packaged-fake", f.root, JSON.stringify(host)], [{ jsonrpc: "2.0", id: 1, method: "provider/account/profiles/sign-in/status", params: { sentinel: f.sentinel } }], f.root);
  expect(legacy.code).toBe(0);
  const legacyResult = legacy.stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).find((frame) => frame.id === 1 && frame.result);
  expect(legacyResult.result).toMatchObject({ execArgv: [], host, frozen: true, purpose: true, prompt: { userCode: f.sentinel } });
  expect(legacy.stderr).toContain("Provider auth diagnostic: stderr");
  const recorded = await records(join(f.root, "record"));
  expect(recorded).toContain("provider/account/profiles/sign-in/context");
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
  for (const name of ["bb-runtime-auth-keeper.mjs", "bb-runtime-auth-keeper-anchor.mjs"]) await copyFile(join(bridgeBundleDir, name), join(incompleteBundle, name));
  const fallbackMarker = join(f.root, "ordinary-fallback");
  await writeFile(
    join(incompleteBundle, "bb-provider-bridge-worker.mjs"),
    `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(fallbackMarker)},'executed');`,
  );
  f.protectRoot();
  let keeperExited = false;
  let keeper: ChildProcess | null = null;
  const launch = RuntimeAuthKeeperOwnerConnection.launch.bind(RuntimeAuthKeeperOwnerConnection);
  const spy = vi.spyOn(RuntimeAuthKeeperOwnerConnection, "launch").mockImplementation((options) => {
    const actual = launch(options);
    keeper = actual.child;
    actual.child.once("exit", () => { keeperExited = true; });
    return actual;
  });
  onTestFinished(async () => {
    try {
      if (!keeperExited) {
        if (keeper === null) throw new Error("Missing owned keeper handle");
        expect(keeper.kill("SIGTERM")).toBe(true);
      }
      await expect.poll(() => keeperExited, { timeout: 12_000 }).toBe(true);
      f.releaseRoot();
    } finally { spy.mockRestore(); }
  });
  const { manager, scope, attemptPinHash } = await managerFixture(f, incompleteBundle, true);
  await expect(manager.ensureProvider(scope)).rejects.toMatchObject({ code: "startup_failed" });
  expect(manager.captureProviderHandle(scope)).toBeNull();
  expect(manager.retirementEvidenceForAttempt(attemptPinHash)).toBeNull();
  await expect(manager.ensureProvider(scope)).rejects.toMatchObject({ code: "quiescence_unknown" });
  await expect(manager.shutdown()).rejects.toMatchObject({ code: "quiescence_unknown" });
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
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const makeAdmission = () => ({ ...trustedHost, providerId: "codex", profileId: "profile_" + randomUUID(), profileFingerprint: "a".repeat(64), runId: randomUUID(), generation: 1, bridgeEpoch: randomUUID(), deadlineAt: Date.now() + 60_000 });
  const first = makeAdmission();
  const second = makeAdmission();
  expect(second.profileId).not.toBe(first.profileId);
  expect(second.runId).not.toBe(first.runId);
  const output = await runWorker([workerPath, artifact, "multi-profile-synthetic", root, JSON.stringify(trustedHost)], [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    ...[first, second, first].map((params, index) => ({ jsonrpc: "2.0", id: index + 2, method: "provider/account/profiles/sign-in/start", params })),
  ], root);
  expect(output.code).toBe(0);
  const frames = output.stdout.trim().split("\n").map((line) => JSON.parse(line));
  const results = frames.filter((frame) => [2, 3, 4].includes(frame.id)).map((frame) => frame.result);
  expect(results).toHaveLength(3);
  for (const [index, result] of results.entries()) {
    expect(result.argv[1]).toBe(workerPath);
    expect(result.digest).toBe(expectedDigest);
    expect(result.profileId).toBe([first, second, first][index]?.profileId);
    expect(result.runId).toBe([first, second, first][index]?.runId);
    expect(result.starts).toBe(index + 1);
  }
  expect(new Set(results.map((result) => result.pid)).size).toBe(1);
  expect((await readFile(join(root, "imports"), "utf8")).trim().split("\n")).toEqual([String(results[0]?.pid)]);
  expect((await readFile(join(root, "admissions"), "utf8")).trim().split("\n").map((line) => JSON.parse(line))).toEqual([first, second, first]);
});
