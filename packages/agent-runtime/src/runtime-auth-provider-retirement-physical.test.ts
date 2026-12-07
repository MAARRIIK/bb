import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperProofFactHashInput,
  internalProviderAuthKeeperRenewalAuthoritySchema,
  internalProviderAuthKeeperServerRetirementCasSchema,
  type InternalProviderAuthKeeperNativeRetirementEvidence,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  providerProfileSignInViewSchema,
} from "@bb/provider-bridge-protocol";
import type { RuntimeAuthProviderProcessManager } from "./runtime-auth-provider-process.js";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

type Scope = Parameters<RuntimeAuthProviderProcessManager["ensureProvider"]>[0];
type Metadata = NonNullable<
  ReturnType<RuntimeAuthProviderProcessManager["capturedKeeperEvidence"]>
>;
function sha(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}
function actualNative(
  metadata: Metadata | null,
): InternalProviderAuthKeeperNativeRetirementEvidence {
  const evidence = metadata?.retirementEvidence;
  if (evidence?.kind !== "native-retired")
    throw new Error("Actual native group retirement evidence required");
  return evidence;
}
function fixtureServerCas(metadata: Metadata) {
  const evidence = actualNative(metadata);
  return internalProviderAuthKeeperServerRetirementCasSchema.parse({
    retirementCasId: randomUUID(),
    attemptPinHash: metadata.attemptPinHash,
    leasePinHash: metadata.leasePinHash,
    proofRef: { kind: evidence.kind, id: evidence.terminalProofId },
    evidenceDigest: sha(internalProviderAuthKeeperProofFactHashInput(evidence)),
    cleanupClaimId: null,
    appliedAt: Date.now(),
  });
}
async function physicalFixture(
  mode: "normal" | "worker-exit" | "reject-context" = "normal",
) {
  vi.resetModules();
  const { RuntimeAuthKeeperOwnerConnection } =
    await import("./runtime-auth-keeper.js");
  const { RuntimeAuthKeeperInventory } =
    await import("./runtime-auth-keeper-inventory.js");
  const { RuntimeAuthKeeperPrivateRecoveryClient } =
    await import("./runtime-auth-keeper-endpoint.js");
  const { RuntimeAuthProviderProcessManager: Manager } =
    await import("./runtime-auth-provider-process.js");
  const root = await mkdtemp("/tmp/bbmp-");
  const alive = join(root, "alive"),
    heartbeat = join(root, "heartbeat"),
    artifactPath = join(root, "bridge.mjs");
  await writeFile(alive, "fixture-cleanup-only");
  const writer = join(root, "writer.mjs");
  await writeFile(
    writer,
    `import {appendFileSync,existsSync} from 'node:fs';process.on('SIGTERM',()=>{});const pulse=()=>{if(!existsSync(${JSON.stringify(alive)}))process.exit(0);appendFileSync(${JSON.stringify(heartbeat)},'x');};pulse();setInterval(pulse,20);process.send?.({ready:true});`,
  );
  const source = `import {spawn} from 'node:child_process';import {appendFileSync,existsSync,writeFileSync} from 'node:fs';import {randomUUID} from 'node:crypto';
const epoch=randomUUID();let ready;
appendFileSync(${JSON.stringify(join(root, "imports"))},process.pid+'\\n');
setInterval(()=>{if(!existsSync(${JSON.stringify(alive)}))process.exit(0);},20);
export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line),reply=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');
if(r.method==='initialize'){reply({protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}});return;}
if(r.method.endsWith('/context')){ready??=new Promise(resolve=>{const child=spawn(process.execPath,[${JSON.stringify(writer)}],{stdio:['ignore','ignore','ignore','ipc']});child.once('message',()=>resolve());});ready.then(()=>reply(${mode === "reject-context" ? "{invalid:'actual-child-already-ready'}" : "{bridgeEpoch:epoch,profileFingerprint:'a'.repeat(64)}"}));return;}
const a=r.params,view=(state,quiescent)=>({runId:a.runId,generation:a.generation,profileId:a.profileId,bridgeEpoch:a.bridgeEpoch,deadlineAt:a.deadlineAt,state,quiescent});
if(r.method.endsWith('/start')){appendFileSync(${JSON.stringify(join(root, "native-starts"))},a.runId+'\\n');reply(view('waiting',false));${mode === "worker-exit" ? `const exitGate=setInterval(()=>{if(!existsSync(${JSON.stringify(join(root, "exit-worker"))}))return;clearInterval(exitGate);writeFileSync(${JSON.stringify(join(root, "worker-exit-requested"))},'fixture-native-worker-exit');process.exit(2);},20);` : ""}return;}
reply(view(r.method.endsWith('/cancel')?'cancelled':'awaiting_capture',true));}};`;
  const bytes = Buffer.from(source);
  await writeFile(artifactPath, bytes);
  const launch: AgentRuntimeBridgeLaunch = {
    pluginId: "physical-auth",
    dataDir: root,
    source: { kind: "artifact", digest: sha(bytes), artifactPath },
    providerOptions: {},
    envPassthrough: [],
    capabilities: {
      providerInstallation: false,
      supportsServiceTier: false,
      permissionModes: ["full"],
      supportsThreadArchive: false,
      supportsThreadRename: false,
      fork: "none",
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
  const currentAuthority = {
    hostId: "physical-fixture-host",
    currentHostSessionId: "physical-fixture-session",
    currentEnrollmentId: "trusted-fixture-credential-issuance",
    currentDaemonIncarnation: randomUUID(),
  };
  const attemptPin = {
    version: 1 as const,
    hostId: currentAuthority.hostId,
    providerId: "codex" as const,
    profileId: `profile_${randomUUID()}`,
    runId: randomUUID(),
    generation: 1,
    originalOwnerServerEpoch: randomUUID(),
    originalHostSessionId: currentAuthority.currentHostSessionId,
    originalEnrollmentId: currentAuthority.currentEnrollmentId,
    originalDaemonIncarnation: currentAuthority.currentDaemonIncarnation,
    deadlineAt: Date.now() + 60000,
    launchDigest: sha(internalProviderAuthKeeperCanonicalJson(admittedLaunch)),
  };
  const scope: Scope = {
    providerId: "codex",
    profileId: attemptPin.profileId,
    attemptPin,
    admittedLaunch,
    bridgeLaunch: launch,
    timing: { contextMs: 5000, maxNativeMs: 60000, cleanupMs: 3000 },
    renewalAuthority: null,
  };
  const launches: Array<
    ReturnType<typeof RuntimeAuthKeeperOwnerConnection.launch>
  > = [];
  const childrenByAttempt = new Map<
    string,
    ReturnType<typeof RuntimeAuthKeeperOwnerConnection.launch>["child"]
  >();
  const startupStages = new Map<
    string,
    { startupBytes: number; prepared: string; summary?: object }
  >();
  const lifecycle: Array<{
    attemptPinHash: string;
    pid: number | null;
    observedStartAt: number;
    observedExitAt: number | null;
    exitCode: number | null;
    signal: string | null;
    entryArgs: readonly string[];
  }> = [];
  const actualLaunch = RuntimeAuthKeeperOwnerConnection.launch;
  const launchSpy = vi
    .spyOn(RuntimeAuthKeeperOwnerConnection, "launch")
    .mockImplementation((options) => {
      const stage = {
        startupBytes: Buffer.byteLength(JSON.stringify(options.startup)),
        prepared: "launch-called",
      };
      startupStages.set(options.startup.attemptPinHash, stage);
      const launched = actualLaunch(options);
      const life: (typeof lifecycle)[number] = {
        attemptPinHash: options.startup.attemptPinHash,
        pid: launched.child.pid ?? null,
        observedStartAt: Date.now(),
        observedExitAt: null,
        exitCode: null,
        signal: null,
        entryArgs: options.keeperEntryArgs,
      };
      lifecycle.push(life);
      launched.child.once("exit", (code, signal) => {
        life.observedExitAt = Date.now();
        life.exitCode = code;
        life.signal = signal;
      });
      launched.prepared.then(
        (prepared) => {
          startupStages.set(options.startup.attemptPinHash, {
            startupBytes: stage.startupBytes,
            prepared: "resolved",
            summary: {
              phase: prepared.lease.phase,
              attemptPinHash: prepared.lease.attemptPinHash,
              leasePinHash: prepared.lease.leasePinHash,
              leasePin: prepared.lease.leasePin,
              identity: prepared.lease.identity,
              context: prepared.context,
            },
          });
        },
        () => {
          stage.prepared = "rejected";
        },
      );
      launches.push(launched);
      childrenByAttempt.set(options.startup.attemptPinHash, launched.child);
      return launched;
    });
  const inventoryRoot = join(root, "inventory"),
    socketRoot = join(root, "s");
  let actorLost = false;
  const acknowledged = new Set<string>();
  const reentries: Array<Promise<unknown>> = [];
  let reenterOnExit = false;
  const options = {
    workspacePath: root,
    authScope: {
      hostId: currentAuthority.hostId,
      hostSessionId: currentAuthority.currentHostSessionId,
    },
    persistentOwner: { inventoryRoot, socketRoot, currentAuthority },
    bridgeNodeEnv: {
      HOME: root,
      USERPROFILE: root,
      XDG_CONFIG_HOME: root,
      PATH: process.env.PATH ?? "",
      BB_PROVIDER_BRIDGE_RECORD_DIR: "",
    },
  };
  let manager!: RuntimeAuthProviderProcessManager;
  manager = new Manager({
    ...options,
    onDiagnostic: (kind) => {
      if (kind === "exit" && reenterOnExit)
        reentries.push(
          manager.ensureProvider(scope).then(
            () => ({ incorrectlyReused: true }),
            (error: unknown) => error,
          ),
        );
    },
  });
  const scopes: Scope[] = [scope];
  const extraManagers: RuntimeAuthProviderProcessManager[] = [];
  const scopeHash = (value: Scope) =>
    sha(
      internalProviderAuthKeeperHashInput(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
        value.attemptPin,
      ),
    );
  const pulses = async () => (await readFile(heartbeat, "utf8")).length;
  const metadata = (value: Scope) =>
    manager.retirementEvidenceForAttempt(scopeHash(value));
  const openClient = (value: Scope, pins: Metadata) =>
    RuntimeAuthKeeperPrivateRecoveryClient.open({
      inventoryRoot,
      socketRoot,
      attemptPin: value.attemptPin,
      attemptPinHash: pins.attemptPinHash,
      leasePin: pins.leasePin,
      leasePinHash: pins.leasePinHash,
      currentAuthority,
    });
  const waitClosed = async (attemptHash: string) => {
    const child = childrenByAttempt.get(attemptHash);
    if (child === undefined)
      throw new Error("Actual original owner child missing");
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve, reject) => {
      const closed = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        child.off("exit", closed);
        reject(new Error("Actual owner resource closure not observed"));
      }, 3000);
      child.once("exit", closed);
    });
  };
  onTestFinished(async () => {
    let cleanupConfirmed = false;
    try {
      await manager.shutdown().catch((error: unknown) => {
        if (!actorLost) throw error;
      });
      for (const other of extraManagers)
        await other.shutdown().catch((error: unknown) => {
          if (!actorLost) throw error;
        });
      for (const value of scopes) {
        const pins = metadata(value);
        if (
          pins?.retirementEvidence?.kind === "native-retired" &&
          !acknowledged.has(pins.leasePinHash)
        ) {
          const client = await openClient(value, pins);
          const result = await client.acknowledgeRetirement(
            fixtureServerCas(pins),
          );
          if (!("acknowledged" in result) && !actorLost)
            throw new Error("Actual fixture resource ACK uncertain");
          if ("acknowledged" in result) {
            acknowledged.add(pins.leasePinHash);
            await waitClosed(pins.attemptPinHash);
          }
        }
      }
      cleanupConfirmed =
        !actorLost && lifecycle.every((item) => item.observedExitAt !== null);
    } finally {
      try {
        await rm(alive, { force: true });
        await new Promise((resolve) => setTimeout(resolve, 200));
        const stopped = await readFile(heartbeat, "utf8").catch(() => "");
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(await readFile(heartbeat, "utf8").catch(() => "")).toBe(stopped);
      } catch (error) {
        cleanupConfirmed = false;
        throw error;
      } finally {
        launchSpy.mockRestore();
        if (cleanupConfirmed) await rm(root, { recursive: true, force: true });
        else {
          await writeFile(
            join(root, "test-resource-retention.json"),
            JSON.stringify(
              {
                root,
                observedAt: Date.now(),
                reason:
                  "uncertain native state or actual owned child exit not observed; NOTnativeproof",
                actorLost,
                attempts: scopes.map((value) => ({
                  attemptPin: value.attemptPin,
                  attemptPinHash: scopeHash(value),
                })),
                currentAuthority,
                lifecycle,
              },
              null,
              2,
            ) + "\n",
            { mode: 0o600 },
          );
          console.info("Retained physical test-only inventory", root);
        }
      }
    }
  });
  const admission = async (value: Scope) => {
    const context = await manager.request({
      ...value,
      method: "provider/account/profiles/sign-in/context",
      params: { providerId: value.providerId, profileId: value.profileId },
      resultSchema: (await import("@bb/provider-bridge-protocol"))
        .providerProfileSignInContextResultSchema,
    });
    return {
      hostId: value.attemptPin.hostId,
      hostSessionId: value.attemptPin.originalHostSessionId,
      providerId: value.providerId,
      profileId: value.profileId,
      ...context,
      runId: value.attemptPin.runId,
      generation: value.attemptPin.generation,
      deadlineAt: value.attemptPin.deadlineAt,
    };
  };
  const request = async (
    value: Scope,
    method: "start" | "status" | "cancel",
    expectedHandle?: Readonly<object>,
  ) =>
    manager.request({
      ...value,
      ...(expectedHandle === undefined ? {} : { expectedHandle }),
      method: `provider/account/profiles/sign-in/${method}`,
      params: await admission(value),
      resultSchema: providerProfileSignInViewSchema,
    });
  const start = async (value: Scope = scope) => {
    try {
      await manager.ensureProvider(value);
    } catch (error) {
      let discovery: object | string = "unavailable";
      try {
        const inventory = await RuntimeAuthKeeperInventory.open(inventoryRoot);
        discovery = (await inventory.discoverAttempt(value.attemptPin)).map(
          (item) => ({
            attemptPinHash: item.attemptPinHash,
            leasePinHash: item.leasePinHash,
            leasePin: item.leasePin,
            binding: item.binding,
          }),
        );
      } catch {}
      const imported = await readFile(join(root, "imports"), "utf8").then(
        (data) => data.trim().split("\n").length,
        () => null,
      );
      const heartbeatBytes = await readFile(heartbeat).then(
        (data) => data.length,
        () => null,
      );
      throw new Error(
        "Actual native startup boundary diagnostic: " +
          JSON.stringify({
            root,
            stage: startupStages.get(scopeHash(value)),
            discovery,
            imported,
            heartbeatBytes,
          }),
        { cause: error },
      );
    }
    const handle = manager.captureProviderHandle(value);
    if (handle === null) throw new Error("Actual writable handle expected");
    const params = await admission(value);
    const result = await manager.request({
      ...value,
      expectedHandle: handle,
      method: "provider/account/profiles/sign-in/start",
      params,
      resultSchema: providerProfileSignInViewSchema,
    });
    return { handle, params, result };
  };
  return {
    root,
    scope,
    manager,
    launches,
    launchSpy,
    reentries,
    scopes,
    acknowledged,
    waitClosed,
    currentAuthority,
    inventoryRoot,
    socketRoot,
    options,
    extraManagers,
    Manager,
    RuntimeAuthKeeperInventory,
    RuntimeAuthKeeperPrivateRecoveryClient,
    start,
    request,
    admission,
    pulses,
    metadata,
    scopeHash,
    openClient,
    markActorLost: () => {
      actorLost = true;
      reenterOnExit = true;
    },
  };
}

it("returns a terminal native view only after actual TERM-resistant descendants stop and keeps its handle readonly", async () => {
  const f = await physicalFixture();
  const first = await f.start();
  expect(first.result).toMatchObject({ state: "waiting", quiescent: false });
  const before = await f.pulses();
  await expect.poll(f.pulses).toBeGreaterThan(before);
  const terminal = await f.request(f.scope, "status", first.handle);
  expect(terminal).toMatchObject({
    state: "awaiting_capture",
    quiescent: true,
  });
  const pins = f.manager.capturedKeeperEvidence(first.handle);
  const evidence = actualNative(pins);
  expect(evidence.binding).toMatchObject({
    runId: f.scope.attemptPin.runId,
    generation: 1,
  });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  const stopped = await f.pulses();
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(await f.pulses()).toBe(stopped);
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
  expect(f.launches).toHaveLength(1);
}, 45000);

it("keeps actual native descendants owned after spontaneous worker exit until confirmed original-owner retirement", async () => {
  const f = await physicalFixture("worker-exit");
  const first = await f.start();
  await writeFile(
    join(f.root, "exit-worker"),
    "fixture-only actual worker exit request",
  );
  await expect
    .poll(async () =>
      readFile(join(f.root, "worker-exit-requested"), "utf8").catch(() => ""),
    )
    .toBe("fixture-native-worker-exit");
  const pending = f.manager.shutdownProvider({
    ...f.scope,
    expectedHandle: first.handle,
  });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  await pending;
  actualNative(f.manager.capturedKeeperEvidence(first.handle));
  const stopped = await f.pulses();
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(await f.pulses()).toBe(stopped);
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
  expect(f.launches).toHaveLength(1);
}, 45000);

it("fences an actual keeper SIGKILL before reentrant diagnostics and never releases its lost-proof profile", async () => {
  const f = await physicalFixture();
  const first = await f.start();
  const child = f.launches[0]?.child;
  if (child === undefined)
    throw new Error("Actual owned keeper child expected");
  const before = await f.pulses();
  await expect.poll(f.pulses).toBeGreaterThan(before);
  f.markActorLost();
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  await expect.poll(() => f.reentries.length).toBeGreaterThan(0);
  for (const entry of await Promise.all(f.reentries))
    expect(entry).toMatchObject({
      code: expect.stringMatching(/process_stopped|quiescence_unknown/u),
    });
  expect(f.launches).toHaveLength(1);
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  await expect
    .poll(async () =>
      f.manager.ensureProvider(f.scope).then(
        () => "incorrect-owner-reuse",
        (error: unknown) =>
          error instanceof Error && "code" in error
            ? error.code
            : "invalid-error",
      ),
    )
    .toBe("quiescence_unknown");
  await expect(f.manager.shutdown()).rejects.toMatchObject({
    code: "quiescence_unknown",
  });
  expect(f.metadata(f.scope)).toBeNull();
  const replacement = new f.Manager(f.options);
  f.extraManagers.push(replacement);
  const next = {
    ...f.scope,
    attemptPin: {
      ...f.scope.attemptPin,
      runId: randomUUID(),
      generation: 2,
      deadlineAt: Date.now() + 60000,
    },
  };
  await expect(replacement.ensureProvider(next)).rejects.toMatchObject({
    code: "startup_failed",
  });
  expect(
    (await readFile(join(f.root, "imports"), "utf8")).trim().split("\n"),
  ).toHaveLength(1);
  expect(
    f.manager.capturedKeeperEvidence(first.handle)?.retirementEvidence,
  ).toBeNull();
}, 45000);

it("requires actual predecessor native proof and trusted fixture ServerCAS before one explicit fresh renewal lease, rejecting old-handle ABA", async () => {
  const f = await physicalFixture();
  const first = await f.start();
  await f.request(f.scope, "cancel", first.handle);
  const old = f.manager.capturedKeeperEvidence(first.handle);
  if (old === null) throw new Error("Actual predecessor pins required");
  const proof = actualNative(old);
  const cas = fixtureServerCas(old);
  await f.manager.acknowledgeProviderRetirement({
    ...f.scope,
    expectedHandle: first.handle,
    retirementCas: cas,
  });
  f.acknowledged.add(old.leasePinHash);
  await f.waitClosed(old.attemptPinHash);
  const next: Scope = {
    ...f.scope,
    attemptPin: {
      ...f.scope.attemptPin,
      runId: randomUUID(),
      generation: 2,
      deadlineAt: Date.now() + 60000,
    },
  };
  next.renewalAuthority =
    internalProviderAuthKeeperRenewalAuthoritySchema.parse({
      grant: {
        version: 1,
        renewalId: randomUUID(),
        hostId: next.attemptPin.hostId,
        providerId: next.providerId,
        profileId: next.profileId,
        previousAttemptPinHash: old.attemptPinHash,
        previousLeaseId: old.leasePin.leaseId,
        previousProof: {
          kind: proof.kind,
          id: proof.terminalProofId,
          retirementCasId: cas.retirementCasId,
        },
        nextAttemptPinHash: f.scopeHash(next),
        currentEnrollmentId: f.currentAuthority.currentEnrollmentId,
        currentHostSessionId: f.currentAuthority.currentHostSessionId,
        currentDaemonIncarnation: f.currentAuthority.currentDaemonIncarnation,
        expiresAt: Date.now() + 10000,
      },
      previousProof: proof,
      retirementCas: cas,
    });
  f.scopes.push(next);
  const fresh = await f.start(next);
  const current = f.manager.capturedKeeperEvidence(fresh.handle);
  if (current === null) throw new Error("Actual successor lease required");
  expect(fresh.handle).not.toBe(first.handle);
  expect(current.leasePin.leaseId).not.toBe(old.leasePin.leaseId);
  expect(current.leasePin.workerIncarnation).not.toBe(
    old.leasePin.workerIncarnation,
  );
  const starts = await readFile(join(f.root, "native-starts"), "utf8");
  await expect(
    f.manager.request({
      ...next,
      expectedHandle: first.handle,
      method: "provider/account/profiles/sign-in/start",
      params: fresh.params,
      resultSchema: providerProfileSignInViewSchema,
    }),
  ).rejects.toMatchObject({ code: "not_running" });
  await expect(
    f.manager.shutdownProvider({ ...next, expectedHandle: first.handle }),
  ).rejects.toMatchObject({ code: "not_running" });
  await expect(
    f.manager.request({
      ...f.scope,
      expectedHandle: first.handle,
      method: "provider/account/profiles/sign-in/start",
      params: first.params,
      resultSchema: providerProfileSignInViewSchema,
    }),
  ).rejects.toMatchObject({ code: "not_running" });
  expect(await readFile(join(f.root, "native-starts"), "utf8")).toBe(starts);
  expect(f.manager.captureProviderHandle(next)).toBe(fresh.handle);
  await f.request(next, "cancel", fresh.handle);
  actualNative(f.manager.capturedKeeperEvidence(fresh.handle));
}, 45000);

it("never mints a writable handle after actual descendant creation followed by rejected startup context, accepting recovery only from exact authenticated native proof", async () => {
  const f = await physicalFixture("reject-context");
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "startup_failed",
  });
  expect(
    (await readFile(join(f.root, "heartbeat"), "utf8")).length,
  ).toBeGreaterThan(0);
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  const inventory = await f.RuntimeAuthKeeperInventory.open(f.inventoryRoot);
  const matches = await inventory.discoverAttempt(f.scope.attemptPin);
  expect(matches).toHaveLength(1);
  const found = matches[0];
  if (found === undefined)
    throw new Error("Actual exact startup lease metadata required");
  const client = await f.RuntimeAuthKeeperPrivateRecoveryClient.open({
    inventoryRoot: f.inventoryRoot,
    socketRoot: f.socketRoot,
    attemptPin: f.scope.attemptPin,
    attemptPinHash: found.attemptPinHash,
    leasePin: found.leasePin,
    leasePinHash: found.leasePinHash,
    currentAuthority: f.currentAuthority,
  });
  const grant = {
    grantId: randomUUID(),
    hostId: f.scope.attemptPin.hostId,
    leaseId: found.leasePin.leaseId,
    leasePinHash: found.leasePinHash,
    originalEnrollmentId: f.scope.attemptPin.originalEnrollmentId,
    currentEnrollmentId: f.currentAuthority.currentEnrollmentId,
    currentHostSessionId: f.currentAuthority.currentHostSessionId,
    currentDaemonIncarnation: f.currentAuthority.currentDaemonIncarnation,
    attemptPinHash: found.attemptPinHash,
    binding: null,
    expiresAt: Date.now() + 10000,
  };
  const retired = await client.retire(grant);
  expect(retired.kind).toBe("confirmed");
  if (retired.kind !== "confirmed")
    throw new Error("Actual startup group retirement proof required");
  const pins = {
    attemptPin: f.scope.attemptPin,
    attemptPinHash: found.attemptPinHash,
    leasePin: found.leasePin,
    leasePinHash: found.leasePinHash,
    bindingAck: null,
    retirementEvidence: retired.evidence,
  };
  actualNative(pins);
  const cas = fixtureServerCas(pins);
  f.manager.observeRecoveredRetirement({ ...pins, retirementCas: cas });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  actualNative(f.metadata(f.scope));
  expect(await client.acknowledgeRetirement(cas)).toMatchObject({
    acknowledged: true,
  });
  f.acknowledged.add(pins.leasePinHash);
  await f.waitClosed(pins.attemptPinHash);
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
}, 45000);
