import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { internal_DO_NOT_USE_RuntimeAuthProviderProcessManager as AuthManager } from "@bb/agent-runtime";
import {
  hostDaemonOnlineRpcCommandSchema,
  type HostDaemonBridgeLaunch,
  type HostDaemonOnlineRpcCommand,
} from "@bb/host-daemon-contract";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperProofFactHashInput,
} from "@bb/domain/internal-provider-auth-keeper";
import { RuntimeAuthKeeperPrivateRecoveryClient } from "@bb/agent-runtime/internal-auth-keeper-recovery";
import { ProviderProfileSignIn } from "./provider-profile-sign-in.js";
import { resolveProviderProfileSignInSocketRoot } from "./provider-profile-sign-in-socket-root.js";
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

async function fixture(
  mode = "normal",
  unknownCleanup = false,
  longDataDir = false,
) {
  const baseRoot = await mkdtemp("/tmp/bb-host-signin-");
  const root = longDataDir
    ? join(baseRoot, "private-installation-data-" + "x".repeat(60))
    : baseRoot;
  if (longDataDir) await mkdir(root, { recursive: true, mode: 0o700 });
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
  const daemonIncarnation = randomUUID();
  const credentialEnrollmentId = "actual-fixture-key-issuance";
  const currentAuthority = {
    hostId,
    currentEnrollmentId: credentialEnrollmentId,
    currentHostSessionId: hostSessionId,
    currentDaemonIncarnation: daemonIncarnation,
  };
  const managers: AuthManager[] = [];
  const acknowledgedLeases = new Set<string>();
  const helper = new ProviderProfileSignIn({
    hostId,
    daemonIncarnation,
    dataDir: root,
    resolveBridgeLaunch: (launch) => resolveRuntimeBridgeLaunch(launch, base),
    createManager: (options) => {
      managerOptions.push(options);
      const Manager = unknownCleanup ? UnknownCleanupManager : AuthManager;
      const manager = new Manager({
        ...options,
        bridgeNodeEnv: {
          HOME: root,
          USERPROFILE: root,
          BB_PROVIDER_BRIDGE_RECORD_DIR: join(root, "record"),
        },
      });
      managers.push(manager);
      return manager;
    },
  });
  helper.setSession({ sessionId: hostSessionId, credentialEnrollmentId });
  const router = new CommandRouter({ ...base, providerProfileSignIn: helper });
  onTestFinished(async () => {
    try {
      try {
        await helper.shutdown();
      } catch (error) {
        if (!unknownCleanup) throw error;
        expect(error).toMatchObject({
          code: "provider_profile_signin_quiescence_unknown",
        });
      }
      for (const manager of managers) {
        const metadata = manager.retirementEvidenceForAttempt(attemptPinHash);
        const evidence = metadata?.retirementEvidence;
        if (metadata !== null && evidence !== null && evidence !== undefined) {
          if (acknowledgedLeases.has(metadata.leasePinHash)) continue;
          const client = await RuntimeAuthKeeperPrivateRecoveryClient.open({
            inventoryRoot: join(root, "provider-auth-keepers"),
            socketRoot: await resolveProviderProfileSignInSocketRoot(
              () => undefined,
            ),
            attemptPin,
            attemptPinHash,
            leasePin: metadata.leasePin,
            leasePinHash: metadata.leasePinHash,
            currentAuthority,
          });
          const fixtureResourceCas = {
            retirementCasId: randomUUID(),
            attemptPinHash,
            leasePinHash: metadata.leasePinHash,
            proofRef:
              evidence.kind === "native-retired"
                ? { kind: evidence.kind, id: evidence.terminalProofId }
                : {
                    kind: evidence.kind,
                    id: evidence.decision.fenceDecisionId,
                  },
            evidenceDigest: createHash("sha256")
              .update(internalProviderAuthKeeperProofFactHashInput(evidence))
              .digest("hex"),
            cleanupClaimId: null,
            appliedAt: Date.now(),
          };
          expect(
            await client.acknowledgeRetirement(fixtureResourceCas),
          ).toMatchObject({ acknowledged: true });
        }
      }
      await runtimeManager.shutdownAll();
    } finally {
      await writeFile(
        join(baseRoot, "test-resource-retention.json"),
        JSON.stringify(
          {
            baseRoot,
            dataDir: root,
            observedAt: Date.now(),
            testWorkerPid: process.pid,
            reason:
              "Native child handles belong to actual keeper; preserve private inventory until scoped external child-exit verification. NOTnativeproof",
            managerCount: managers.length,
            attemptPin,
            attemptPinHash,
            currentAuthority,
          },
          null,
          2,
        ) + "\n",
        { mode: 0o600 },
      );
      console.info("Retained host test-only inventory", baseRoot);
    }
  });
  const common = {
    hostId,
    hostSessionId,
    providerId: "codex" as const,
    profileId,
    bridgeLaunch: launch,
  };
  const attemptPin = {
    version: 1 as const,
    hostId,
    providerId: "codex" as const,
    profileId,
    runId: "run-a",
    generation: 1,
    originalOwnerServerEpoch: randomUUID(),
    originalHostSessionId: hostSessionId,
    originalEnrollmentId: credentialEnrollmentId,
    originalDaemonIncarnation: daemonIncarnation,
    deadlineAt: Date.now() + 60_000,
    launchDigest: createHash("sha256")
      .update(internalProviderAuthKeeperCanonicalJson(launch))
      .digest("hex"),
  };
  const attemptPinHash = createHash("sha256")
    .update(
      internalProviderAuthKeeperHashInput(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
        attemptPin,
      ),
    )
    .digest("hex");
  const contextCommand = {
    ...common,
    attemptPin,
    attemptPinHash,
    renewalAuthority: null,
    timing: { contextMs: 20000, maxNativeMs: 900000, cleanupMs: 10000 },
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
      ...contextCommand,
      ...overrides,
    });
    if (!result.ok || result.commandType !== "provider.profile.signin.context")
      throw new Error("Expected fake context");
    return {
      ...result.result.context,
      attemptPinHash: result.result.keeper.attemptPinHash,
      leasePinHash: result.result.keeper.leasePinHash,
    };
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
      runId: attemptPin.runId,
      generation: attemptPin.generation,
      deadlineAt: attemptPin.deadlineAt,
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
    contextCommand,
    attemptPin,
    attemptPinHash,
    currentAuthority,
    credentialEnrollmentId,
    managerOptions,
    managers,
    acknowledgedLeases,
  };
}

it.each(["session", "enrollment"] as const)(
  "accepts only exact remote retirement CAS after %s rollover of the actual manager",
  async (rollover) => {
    const f = await fixture("normal", true);
    const command = await f.operation("provider.profile.signin.start");
    expect(await f.request(command)).toMatchObject({ ok: true });
    const oldFence = f.helper.captureSessionFence();
    const currentAuthority = {
      ...f.currentAuthority,
      ...(rollover === "session"
        ? { currentHostSessionId: "replacement-session" }
        : { currentEnrollmentId: "replacement-key-issuance" }),
    };
    f.helper.setSession({
      sessionId: currentAuthority.currentHostSessionId,
      credentialEnrollmentId: currentAuthority.currentEnrollmentId,
    });
    expect(oldFence()).toBe(false);
    await expect.poll(() => f.helper.captureSessionFence()()).toBe(false);
    const manager = f.managers[0];
    const metadata = manager?.retirementEvidenceForAttempt(f.attemptPinHash);
    if (!metadata?.retirementEvidence) throw new Error("Missing actual native retirement evidence");
    const evidence = metadata.retirementEvidence;
    const retirementCas = {
      retirementCasId: randomUUID(), attemptPinHash: f.attemptPinHash, leasePinHash: metadata.leasePinHash,
      proofRef: evidence.kind === "native-retired"
        ? { kind: evidence.kind, id: evidence.terminalProofId }
        : { kind: evidence.kind, id: evidence.decision.fenceDecisionId },
      evidenceDigest: createHash("sha256").update(internalProviderAuthKeeperProofFactHashInput(evidence)).digest("hex"),
      cleanupClaimId: null, appliedAt: Date.now(),
    };
    const ack = {
      type: "provider.profile.signin.retirement_ack" as const,
      attemptPin: f.attemptPin, attemptPinHash: f.attemptPinHash,
      leasePin: metadata.leasePin, leasePinHash: metadata.leasePinHash,
      currentAuthority, retirementCas,
    };
    expect(await f.request({ ...ack, currentAuthority: f.currentAuthority }))
      .toMatchObject({ ok: false, errorCode: "provider_profile_signin_scope_changed" });
    for (const retirementCas of [
      { ...ack.retirementCas, evidenceDigest: "0".repeat(64) },
      { ...ack.retirementCas, attemptPinHash: "0".repeat(64) },
      { ...ack.retirementCas, leasePinHash: "0".repeat(64) },
      { ...ack.retirementCas, proofRef: { ...ack.retirementCas.proofRef, id: randomUUID() } },
    ]) {
      expect(await f.request({ ...ack, retirementCas })).toMatchObject({
        ok: false, errorCode: "provider_profile_signin_conflict",
      });
      expect(f.helper.captureSessionFence()()).toBe(false);
    }
    expect(await f.request(ack)).toMatchObject({
      ok: true, result: { acknowledged: true, retirementCasId: retirementCas.retirementCasId },
    });
    f.acknowledgedLeases.add(metadata.leasePinHash);
    expect(f.helper.captureSessionFence()()).toBe(true);
    expect(oldFence()).toBe(false);
    expect(await f.request({ ...command, hostSessionId: currentAuthority.currentHostSessionId, generation: 2 }))
      .toMatchObject({ ok: false });
    expect(f.managers).toHaveLength(1);
    expect((await readFile(join(f.root, "imports"), "utf8")).trim().split("\n")).toHaveLength(1);
  },
);

it("runs four online RPCs through one trusted enrolled auth handle without event or recorder prompt data", async () => {
  const f = await fixture();
  const command = await f.operation("provider.profile.signin.start");
  const start = await f.request(command);
  expect(start).toMatchObject({
    ok: true,
    result: {
      kind: "view",
      view: { state: "waiting", prompt: { userCode: f.code } },
    },
  });
  const status = await f.request({
    ...command,
    type: "provider.profile.signin.status",
  });
  expect(status).toMatchObject({
    ok: true,
    result: {
      kind: "view",
      view: {
        state: "waiting",
        prompt: { verificationUrl: "https://auth.openai.com/codex/device" },
      },
    },
  });
  expect(
    await f.request({ ...command, type: "provider.profile.signin.cancel" }),
  ).toMatchObject({
    ok: true,
    result: { kind: "view", view: { state: "cancelled", quiescent: true } },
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
        ...f.contextCommand,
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
  expect(
    await f.request({ ...command, type: "provider.profile.signin.status" }),
  ).toMatchObject({ ok: false, errorCode: "provider_profile_signin_conflict" });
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
      discover: f.helper.discover.bind(f.helper),
      cleanup: f.helper.cleanup.bind(f.helper),
      retirementAck: f.helper.retirementAck.bind(f.helper),
      prepareCleanup: f.helper.prepareCleanup.bind(f.helper),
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
    ...f.contextCommand,
  });
  await vi.waitFor(() =>
    expect(f.fetchPluginHostArtifact).toHaveBeenCalledTimes(1),
  );
  f.helper.setSession({
    sessionId: "replacement-session",
    credentialEnrollmentId: f.credentialEnrollmentId,
  });
  release();
  expect(await pending).toMatchObject({ ok: false });
  expect(f.managerOptions).toEqual([]);
  expect(existsSync(join(f.root, "imports"))).toBe(false);
});

it.each(["session", "enrollment"] as const)("drops a delayed prompt after %s rollover and denies replacement without explicit renewal", async (rollover) => {
  const f = await fixture("delayed");
  const replacement = {
    sessionId: rollover === "session" ? "replacement-session" : hostSessionId,
    credentialEnrollmentId: rollover === "enrollment" ? "replacement-key-issuance" : f.credentialEnrollmentId,
  };
  const command = await f.operation("provider.profile.signin.start");
  const fence = f.helper.captureSessionFence();
  const pending = f.request(command);
  await vi.waitFor(() =>
    expect(existsSync(join(f.root, "entered"))).toBe(true),
  );
  f.helper.setSession(replacement);
  expect(fence()).toBe(false);
  expect(await pending).toMatchObject({ ok: false });
  await expect(
    f.context({ hostSessionId: replacement.sessionId }),
  ).rejects.toThrow();
  expect(
    (await readFile(join(f.root, "imports"), "utf8")).trim().split("\n"),
  ).toHaveLength(1);
  expect(
    f.managerOptions.map((options) => options.authScope?.hostSessionId),
  ).toEqual([hostSessionId]);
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

it("rejects every changed generation while retaining the original exact cancellation handle", async () => {
  const f = await fixture();
  const command = await f.operation("provider.profile.signin.start");
  expect(await f.request(command)).toMatchObject({ ok: true });
  for (let generation = 2; generation <= 256; generation++)
    expect(
      await f.request(
        hostDaemonOnlineRpcCommandSchema.parse({ ...command, generation }),
      ),
    ).toMatchObject({
      ok: false,
      errorCode: "provider_profile_signin_conflict",
    });
  expect(
    await f.request(
      hostDaemonOnlineRpcCommandSchema.parse({ ...command, generation: 257 }),
    ),
  ).toMatchObject({ ok: false, errorCode: "provider_profile_signin_conflict" });
  expect(
    await f.request({ ...command, type: "provider.profile.signin.cancel" }),
  ).toMatchObject({
    ok: true,
    result: { kind: "view", view: { state: "cancelled", generation: 1 } },
  });
});

it("retains a global retirement fence when old-session cleanup cannot be confirmed", async () => {
  const f = await fixture("normal", true);
  await f.context();
  f.helper.setSession({
    sessionId: "replacement-session",
    credentialEnrollmentId: f.credentialEnrollmentId,
  });
  await expect
    .poll(() => f.helper.captureSessionFence()(), { timeout: 10000 })
    .toBe(false);
  expect(f.helper.captureSessionFence({ recovery: true })()).toBe(true);
  expect(
    await f.request({
      type: "provider.profile.signin.context",
      ...f.contextCommand,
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

it("prepares only cleanup metadata for a dropped first context and proves no-created in the separate exact-grant phase", async () => {
  const f = await fixture();
  const prepared = await f.request({
    type: "provider.profile.signin.prepare_cleanup",
    attemptPin: f.attemptPin,
    attemptPinHash: f.attemptPinHash,
    renewalAuthority: null,
    currentAuthority: f.currentAuthority,
  });
  expect(prepared).toMatchObject({
    ok: true,
    commandType: "provider.profile.signin.prepare_cleanup",
    result: {
      kind: "prepared-cleanup",
      attemptPinHash: f.attemptPinHash,
      bindingObservation: { kind: "observed", binding: null },
    },
  });
  if (
    !prepared.ok ||
    prepared.commandType !== "provider.profile.signin.prepare_cleanup" ||
    prepared.result.kind !== "prepared-cleanup"
  )
    throw new Error("Expected actual cleanup allocation metadata");
  expect(f.fetchPluginHostArtifact).not.toHaveBeenCalled();
  expect(f.managerOptions).toEqual([]);
  expect(existsSync(join(f.root, "imports"))).toBe(false);
  const pins = prepared.result;
  const fixtureCleanupGrant = {
    grantId: randomUUID(),
    hostId,
    leaseId: pins.leasePin.leaseId,
    leasePinHash: pins.leasePinHash,
    originalEnrollmentId: f.attemptPin.originalEnrollmentId,
    currentEnrollmentId: f.currentAuthority.currentEnrollmentId,
    currentHostSessionId: f.currentAuthority.currentHostSessionId,
    currentDaemonIncarnation: f.currentAuthority.currentDaemonIncarnation,
    attemptPinHash: f.attemptPinHash,
    binding: null,
    expiresAt: Date.now() + 10000,
  };
  const retired = await f.request({
    type: "provider.profile.signin.cleanup",
    attemptPin: f.attemptPin,
    attemptPinHash: f.attemptPinHash,
    leasePin: pins.leasePin,
    leasePinHash: pins.leasePinHash,
    currentAuthority: f.currentAuthority,
    cleanupGrant: fixtureCleanupGrant,
  });
  expect(retired).toMatchObject({
    ok: true,
    result: {
      kind: "retirement",
      view: null,
      keeper: { retirementEvidence: { kind: "no-created" } },
    },
  });
  expect(f.fetchPluginHostArtifact).not.toHaveBeenCalled();
  expect(f.managerOptions).toEqual([]);
  expect(existsSync(join(f.root, "imports"))).toBe(false);
});

it("rejects prepare-cleanup body authority mismatches before creating inventory or provider work", async () => {
  const f = await fixture();
  for (const mismatch of [
    { currentEnrollmentId: "foreign-key" },
    { currentHostSessionId: "foreign-session" },
    { currentDaemonIncarnation: randomUUID() },
    { hostId: "foreign-host" },
  ]) {
    const response = await f.request({
      type: "provider.profile.signin.prepare_cleanup",
      attemptPin: f.attemptPin,
      attemptPinHash: f.attemptPinHash,
      renewalAuthority: null,
      currentAuthority: { ...f.currentAuthority, ...mismatch },
    });
    expect(response).toMatchObject({ ok: false });
  }
  expect(existsSync(join(f.root, "provider-auth-keepers"))).toBe(false);
  expect(f.fetchPluginHostArtifact).not.toHaveBeenCalled();
  expect(f.managerOptions).toEqual([]);
});

it("admits the first real profile context for a long installation dataDir through the fixed owned UID socket parent", async () => {
  const f = await fixture("normal", false, true);
  expect(
    Buffer.byteLength(
      join(
        f.root,
        "provider-auth-keeper-sockets",
        "00000000-0000-4000-8000-000000000000.sock",
      ),
    ),
  ).toBeGreaterThanOrEqual(100);
  const context = await f.context();
  expect(context).toMatchObject({
    profileFingerprint: "a".repeat(64),
    attemptPinHash: f.attemptPinHash,
  });
  const root = await resolveProviderProfileSignInSocketRoot(() => undefined);
  expect(f.managerOptions[0]?.persistentOwner?.socketRoot).toBe(root);
  expect(
    Buffer.byteLength(join(root, "00000000-0000-4000-8000-000000000000.sock")),
  ).toBeLessThan(100);
  expect(f.managerOptions[0]?.persistentOwner?.inventoryRoot).toBe(
    join(f.root, "provider-auth-keepers"),
  );
  const discovery = await f.request({
    type: "provider.profile.signin.discover",
    attemptPin: f.attemptPin,
    attemptPinHash: f.attemptPinHash,
    currentAuthority: f.currentAuthority,
  });
  expect(discovery).toMatchObject({
    ok: true,
    result: {
      kind: "found",
      keeper: {
        attemptPinHash: f.attemptPinHash,
        bindingObservation: { kind: "observed", binding: null },
      },
    },
  });
  const start = await f.operation("provider.profile.signin.start");
  expect(await f.request(start)).toMatchObject({
    ok: true,
    result: { kind: "view", view: { state: "waiting" } },
  });
  expect(
    await f.request({ ...start, type: "provider.profile.signin.cancel" }),
  ).toMatchObject({
    ok: true,
    result: {
      kind: "view",
      view: { state: "cancelled", quiescent: true },
      keeper: { retirementEvidence: { kind: "native-retired" } },
    },
  });
});
