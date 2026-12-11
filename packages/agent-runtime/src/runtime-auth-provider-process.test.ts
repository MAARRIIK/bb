import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperProofFactHashInput,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  providerProfileSignInContextResultSchema,
  providerProfileSignInViewSchema,
} from "@bb/provider-bridge-protocol";
import { spawnManagedProcess } from "@bb/process-utils";
import { RuntimeAuthKeeperPrivateRecoveryClient } from "./runtime-auth-keeper-endpoint.js";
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

function sha(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
async function allFiles(path: string): Promise<string> {
  if (!existsSync(path)) return "";
  return (
    await Promise.all(
      (await readdir(path, { withFileTypes: true })).map((entry) =>
        entry.isDirectory()
          ? allFiles(join(path, entry.name))
          : readFile(join(path, entry.name), "utf8"),
      ),
    )
  ).join("");
}
async function fixture(
  options: {
    prefix?: string;
    operation?: string;
    env?: Record<string, string>;
    context?: string;
    purpose?: "logout";
  } = {},
) {
  const root = await mkdtemp("/tmp/bb-auth-v2-");
  const artifact = join(root, "bridge.mjs");
  const source = `import {appendFileSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
${options.prefix ?? ""}
const epoch=randomUUID();let host;
export const experimental_providerBridge={experimental_apiVersion:1,start(c){host=c.internal_DO_NOT_USE_authHost;appendFileSync(join(c.dataDir,'starts'),process.pid+'\\n');writeFileSync(join(c.dataDir,'trusted-host'),JSON.stringify(host??null));},handleLine(line){const r=JSON.parse(line);const reply=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');appendFileSync(${JSON.stringify(join(root, "calls"))},r.method+'\\n');
if(r.method==='initialize'){reply({protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}});return;}
if(r.method.endsWith('/context')){${options.context ?? "reply({bridgeEpoch:epoch,profileFingerprint:'a'.repeat(64)});"}return;}
const a=r.params;const view=(state,quiescent)=>({runId:a.runId,generation:a.generation,profileId:a.profileId,bridgeEpoch:a.bridgeEpoch,deadlineAt:a.deadlineAt,state,quiescent});
${options.operation ?? "reply(view(r.method.endsWith('/cancel')?'cancelled':'waiting',r.method.endsWith('/cancel')));"}}};`;
  const bytes = Buffer.from(source);
  await writeFile(artifact, bytes);
  const launch: AgentRuntimeBridgeLaunch = {
    pluginId: "auth-test",
    dataDir: root,
    source: { kind: "artifact", digest: sha(bytes), artifactPath: artifact },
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
  const admittedLaunch = {
    pluginId: launch.pluginId,
    source: {
      kind: "artifact" as const,
      digest: launch.source.digest,
      byteLength: bytes.length,
    },
    providerOptions: launch.providerOptions,
    envPassthrough: launch.envPassthrough,
    capabilities: launch.capabilities,
  };
  const authority = {
    hostId: "fixture-host",
    currentHostSessionId: "fixture-session",
    currentEnrollmentId: "actual-fixture-key-issuance",
    currentDaemonIncarnation: randomUUID(),
  };
  const capturedAuthority = { ...authority };
  const attemptPin = {
    version: 1 as const,
    ...(options.purpose ? { operation: options.purpose } : {}),
    hostId: authority.hostId,
    providerId: "codex" as const,
    profileId: `profile_${randomUUID()}`,
    runId: randomUUID(),
    generation: 1,
    originalOwnerServerEpoch: randomUUID(),
    originalHostSessionId: authority.currentHostSessionId,
    originalEnrollmentId: authority.currentEnrollmentId,
    originalDaemonIncarnation: authority.currentDaemonIncarnation,
    deadlineAt: Date.now() + 60_000,
    launchDigest: sha(internalProviderAuthKeeperCanonicalJson(admittedLaunch)),
  };
  const attemptPinHash = sha(
    internalProviderAuthKeeperHashInput(
      INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
      attemptPin,
    ),
  );
  const diagnostics: string[] = [];
  const manager = new RuntimeAuthProviderProcessManager({
    workspacePath: root,
    authScope: {
      hostId: authority.hostId,
      hostSessionId: authority.currentHostSessionId,
    },
    persistentOwner: {
      inventoryRoot: join(root, "inventory"),
      socketRoot: join(root, "sockets"),
      currentAuthority: authority,
    },
    bridgeNodeExecutablePath: process.execPath,
    bridgeBundleDir: process.env.BB_TEST_AUTH_BUNDLE_DIR,
    bridgeNodeEnv: {
      HOME: root,
      USERPROFILE: root,
      BB_PROVIDER_BRIDGE_RECORD_DIR: join(root, "record"),
      ...options.env,
    },
    onDiagnostic: (value) => diagnostics.push(value),
  });
  const scope = {
    providerId: "codex" as const,
    profileId: attemptPin.profileId,
    attemptPin,
    admittedLaunch,
    bridgeLaunch: launch,
    timing: { contextMs: 2000, maxNativeMs: 60000, cleanupMs: 1000 },
    renewalAuthority: null,
  };
  const context = () =>
    manager.request({
      ...scope,
      method: "provider/account/profiles/sign-in/context",
      params: {
        providerId: scope.providerId,
        profileId: scope.profileId,
        ...(options.purpose ? { operation: options.purpose } : {}),
      },
      resultSchema: providerProfileSignInContextResultSchema,
    });
  const admission = async () => ({
    ...(options.purpose ? { operation: options.purpose } : {}),
    hostId: attemptPin.hostId,
    hostSessionId: attemptPin.originalHostSessionId,
    providerId: scope.providerId,
    profileId: scope.profileId,
    ...(await context()),
    runId: attemptPin.runId,
    generation: attemptPin.generation,
    deadlineAt: attemptPin.deadlineAt,
  });
  onTestFinished(async () => {
    try {
      await manager.shutdown();
      const metadata = manager.retirementEvidenceForAttempt(attemptPinHash);
      const evidence = metadata?.retirementEvidence;
      if (metadata !== null && evidence !== null && evidence !== undefined) {
        const client = await RuntimeAuthKeeperPrivateRecoveryClient.open({
          inventoryRoot: join(root, "inventory"),
          socketRoot: join(root, "sockets"),
          attemptPin,
          attemptPinHash,
          leasePin: metadata.leasePin,
          leasePinHash: metadata.leasePinHash,
          currentAuthority: capturedAuthority,
        });
        const fixtureResourceCas = {
          retirementCasId: randomUUID(),
          attemptPinHash,
          leasePinHash: metadata.leasePinHash,
          proofRef:
            evidence.kind === "native-retired"
              ? { kind: evidence.kind, id: evidence.terminalProofId }
              : { kind: evidence.kind, id: evidence.decision.fenceDecisionId },
          evidenceDigest: sha(
            internalProviderAuthKeeperProofFactHashInput(evidence),
          ),
          cleanupClaimId: null,
          appliedAt: Date.now(),
        };
        expect(
          await client.acknowledgeRetirement(fixtureResourceCas),
        ).toMatchObject({ acknowledged: true });
      }
    } finally {
      await writeFile(
        join(root, "test-resource-retention.json"),
        JSON.stringify(
          {
            root,
            observedAt: Date.now(),
            testWorkerPid: process.pid,
            attemptPin,
            attemptPinHash,
            currentAuthority: capturedAuthority,
            reason:
              "Native child handles belong to actual keeper; preserve private inventory until scoped actual child-exit verification. NOTnativeproof",
          },
          null,
          2,
        ) + "\n",
        { mode: 0o600 },
      );
      console.info("Retained runtime test-only inventory", root);
    }
  });
  return {
    root,
    artifact,
    launch,
    manager,
    scope,
    authority,
    capturedAuthority,
    diagnostics,
    context,
    admission,
  };
}

it("uses one fixed private auth bootstrap for exact concurrent preparation and a distinct ordinary worker", async () => {
  const f = await fixture();
  await Promise.all([
    f.manager.ensureProvider(f.scope),
    f.manager.ensureProvider(structuredClone(f.scope)),
  ]);
  expect(await f.context()).toMatchObject({
    profileFingerprint: "a".repeat(64),
  });
  expect(
    (await readFile(join(f.root, "starts"), "utf8")).trim().split("\n"),
  ).toHaveLength(1);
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
      HOME: f.root,
      USERPROFILE: f.root,
      BB_PROVIDER_BRIDGE_RECORD_DIR: "",
    },
  });
  onTestFinished(async () => {
    await ordinary.stop();
  });
  await new Promise<void>((resolve, reject) => {
    ordinary.child.stdout.once("data", () => resolve());
    ordinary.child.once("error", reject);
    ordinary.child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
          client: { name: "fixture", version: "1" },
        },
      }) + "\n",
    );
  });
  expect(
    new Set((await readFile(join(f.root, "starts"), "utf8")).trim().split("\n"))
      .size,
  ).toBe(2);
});

it("pins logout before worker creation and rejects a sign-in substitution before native IO", async () => {
  const f = await fixture({
    purpose: "logout",
    operation: "reply({...view('logged_out',true),operation:'logout'});",
  });
  await f.manager.ensureProvider(f.scope).catch((error) => {
    throw new Error(
      JSON.stringify({
        message: String(error),
        root: f.root,
        diagnostics: f.diagnostics,
        calls: existsSync(join(f.root, "calls"))
          ? undefined
          : "worker-not-imported",
      }),
    );
  });
  const handle = f.manager.captureProviderHandle(f.scope);
  if (handle === null) throw new Error("Missing logout worker handle");
  const params = await f.admission();
  const { operation: _operation, ...signInSubstitution } = params;
  await expect(
    f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/start",
      params: signInSubstitution,
      resultSchema: providerProfileSignInViewSchema,
    }),
  ).rejects.toMatchObject({ code: "request_failed" });
  expect(await readFile(join(f.root, "calls"), "utf8")).not.toContain(
    "sign-in/start",
  );
  const result = await f.manager.request({
    ...f.scope,
    method: "provider/account/profiles/sign-in/start",
    params,
    resultSchema: providerProfileSignInViewSchema,
  });
  expect(result).toMatchObject({
    operation: "logout",
    state: "logged_out",
    quiescent: true,
  });
  expect(
    f.manager.capturedKeeperEvidence(handle)?.retirementEvidence,
  ).toMatchObject({ kind: "native-retired" });
  expect(
    await f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/status",
      params,
      resultSchema: providerProfileSignInViewSchema,
    }),
  ).toEqual(result);
  expect(
    (await readFile(join(f.root, "calls"), "utf8"))
      .split("\n")
      .filter((method) => method.endsWith("sign-in/start")),
  ).toHaveLength(1);
});

it("returns a correlated native prompt while raw stderr, duplicate frames and recorder output stay private", async () => {
  const secret = randomUUID();
  const f = await fixture({
    prefix: `process.stderr.write(${JSON.stringify(secret)});process.stdout.write(${JSON.stringify(secret)}+'\\n');`,
    operation: `process.stderr.write(${JSON.stringify(secret)});process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:${JSON.stringify(secret)},result:'raw'})+'\\n');reply({...view('waiting',false),prompt:{kind:'device-code',userCode:${JSON.stringify(secret)},verificationUrl:'https://auth.openai.com/codex/device'}});process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{message:${JSON.stringify(secret)}}})+'\\n');`,
  });
  await f.manager.ensureProvider(f.scope);
  const result = await f.manager.request({
    ...f.scope,
    method: "provider/account/profiles/sign-in/start",
    params: await f.admission(),
    resultSchema: providerProfileSignInViewSchema,
  });
  expect(result).toMatchObject({
    state: "waiting",
    prompt: { userCode: secret },
  });
  expect(JSON.stringify(f.diagnostics)).not.toContain(secret);
  expect(
    f.diagnostics.every((value) =>
      ["stderr", "invalid_frame", "exit"].includes(value),
    ),
  ).toBe(true);
  expect(await allFiles(join(f.root, "record"))).not.toContain(secret);
});

it.each(["rpc", "schema", "exit", "import"] as const)(
  "returns fixed metadata after actual %s provider failure",
  async (kind) => {
    const secret = randomUUID();
    const f = await fixture(
      kind === "import"
        ? { prefix: `throw new Error(${JSON.stringify(secret)});` }
        : {
            operation:
              kind === "exit"
                ? `process.stderr.write(${JSON.stringify(secret)});process.exit(2);`
                : kind === "rpc"
                  ? `process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{message:${JSON.stringify(secret)}}})+'\\n');`
                  : `reply({[${JSON.stringify(secret)}]:${JSON.stringify(secret)}});`,
          },
    );
    let failure: unknown;
    try {
      await f.manager.ensureProvider(f.scope);
      await f.manager.request({
        ...f.scope,
        method: "provider/account/profiles/sign-in/start",
        params: await f.admission(),
        resultSchema: providerProfileSignInViewSchema,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).toMatch(
      /Provider auth process: (startup_failed|request_failed)/u,
    );
    expect(String(failure)).not.toContain(secret);
    expect(JSON.stringify(f.diagnostics)).not.toContain(secret);
    expect(await allFiles(join(f.root, "record"))).not.toContain(secret);
    if (kind === "import") {
      const hash = sha(
        internalProviderAuthKeeperHashInput(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
          f.scope.attemptPin,
        ),
      );
      expect(
        f.manager.retirementEvidenceForAttempt(hash)?.retirementEvidence,
      ).toMatchObject({
        kind: "native-retired",
        source: "owner-ipc",
        binding: null,
        attemptPinHash: hash,
      });
      expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
      await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
        code: "process_stopped",
      });
    }
  },
);

it("does not execute inherited NODE_OPTIONS preloads before private auth bootstrap", async () => {
  const marker = join(tmpdir(), `bb-auth-preload-${randomUUID()}`);
  const preload = join(tmpdir(), `bb-auth-preload-${randomUUID()}.cjs`);
  await writeFile(
    preload,
    `require('node:fs').writeFileSync(${JSON.stringify(marker)},'effect');`,
  );
  onTestFinished(async () => {
    await rm(preload, { force: true });
    await rm(marker, { force: true });
  });
  const f = await fixture({ env: { NODE_OPTIONS: `--require=${preload}` } });
  await f.manager.ensureProvider(f.scope);
  expect(existsSync(marker)).toBe(false);
});

it("retires a bounded timed-out original request and refuses same-attempt restart", async () => {
  const f = await fixture({
    operation: `if(r.method.endsWith('/start'))return;reply(view('cancelled',true));`,
  });
  await f.manager.ensureProvider(f.scope);
  const params = await f.admission();
  await expect(
    f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/start",
      params,
      resultSchema: providerProfileSignInViewSchema,
      timeoutMs: 20,
    }),
  ).rejects.toMatchObject({ code: "request_failed" });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
  await expect(
    f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/status",
      params,
      resultSchema: providerProfileSignInViewSchema,
    }),
  ).rejects.toMatchObject({ code: "not_running" });
});

it("retains exact pre-bind cancellation after rejecting 256 unfrozen native generations", async () => {
  const f = await fixture();
  await f.manager.ensureProvider(f.scope);
  const params = await f.admission();
  const handle = f.manager.captureProviderHandle(f.scope)!;
  await Promise.all(
    Array.from({ length: 256 }, (_, index) =>
      expect(
        f.manager.request({
          ...f.scope,
          method: "provider/account/profiles/sign-in/start",
          params: { ...params, generation: index + 2 },
          resultSchema: providerProfileSignInViewSchema,
        }),
      ).rejects.toMatchObject({ code: "request_failed" }),
    ),
  );
  await expect(
    f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/cancel",
      params,
      resultSchema: providerProfileSignInViewSchema,
    }),
  ).rejects.toMatchObject({ code: "process_stopped" });
  expect(
    f.manager.capturedKeeperEvidence(handle)?.retirementEvidence,
  ).toMatchObject({ kind: "native-retired", binding: null });
  expect(await readFile(join(f.root, "calls"), "utf8")).not.toContain("/start");
});

it("snapshots constructor enrollment and rejects request supplied replacement scope before provider IO", async () => {
  const f = await fixture();
  f.authority.currentEnrollmentId = "different-key";
  f.authority.currentHostSessionId = "different-session";
  await f.manager.ensureProvider(f.scope);
  expect(
    JSON.parse(await readFile(join(f.root, "trusted-host"), "utf8")),
  ).toEqual({
    hostId: f.capturedAuthority.hostId,
    hostSessionId: f.capturedAuthority.currentHostSessionId,
  });
  const calls = await readFile(join(f.root, "calls"), "utf8");
  await expect(
    f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/context",
      params: {
        providerId: "codex",
        profileId: f.scope.profileId,
        authScope: { hostId: "alien", hostSessionId: "alien" },
      },
      resultSchema: providerProfileSignInContextResultSchema,
    }),
  ).rejects.toMatchObject({ code: "not_running" });
  expect(await readFile(join(f.root, "calls"), "utf8")).toBe(calls);
});

it("does not import a provider without trusted persistent owner configuration", async () => {
  const f = await fixture();
  const manager = new RuntimeAuthProviderProcessManager({
    workspacePath: f.root,
    authScope: {
      hostId: f.scope.attemptPin.hostId,
      hostSessionId: f.scope.attemptPin.originalHostSessionId,
    },
  });
  await expect(manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "startup_failed",
  });
  expect(existsSync(join(f.root, "starts"))).toBe(false);
  await manager.shutdown();
});

it("keeps opaque retired handles readonly and refuses silent same-key replacement", async () => {
  const f = await fixture();
  await f.manager.ensureProvider(f.scope);
  const original = f.manager.captureProviderHandle(f.scope)!;
  expect(Object.isFrozen(original)).toBe(true);
  expect(Reflect.ownKeys(original)).toEqual([]);
  const params = await f.admission();
  await expect(
    f.manager.request({
      ...f.scope,
      expectedHandle: Object.freeze({}),
      method: "provider/account/profiles/sign-in/start",
      params,
      resultSchema: providerProfileSignInViewSchema,
    }),
  ).rejects.toMatchObject({ code: "not_running" });
  await f.manager.shutdownProvider({ ...f.scope, expectedHandle: original });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  expect(
    f.manager.capturedKeeperEvidence(original)?.retirementEvidence,
  ).toMatchObject({ kind: "native-retired" });
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
  await expect(
    f.manager.request({
      ...f.scope,
      expectedHandle: original,
      method: "provider/account/profiles/sign-in/start",
      params,
      resultSchema: providerProfileSignInViewSchema,
    }),
  ).rejects.toMatchObject({ code: "not_running" });
});
