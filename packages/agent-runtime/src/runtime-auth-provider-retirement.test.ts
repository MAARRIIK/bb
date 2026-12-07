import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperBindingHashInput,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperProofFactHashInput,
  type InternalProviderAuthKeeperRunBinding,
  type InternalProviderAuthKeeperNativeRetirementEvidence,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  providerProfileSignInViewSchema,
  type ProviderProfileSignInView,
} from "@bb/provider-bridge-protocol";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

const control = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("./runtime-auth-keeper.js", () => ({
  RuntimeAuthKeeperOwnerConnection: class {
    static launch = control.launch;
  },
}));
import { RuntimeAuthProviderProcessManager } from "./runtime-auth-provider-process.js";

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
async function fixture(
  onDiagnostic?: ConstructorParameters<
    typeof RuntimeAuthProviderProcessManager
  >[0]["onDiagnostic"],
) {
  control.launch.mockReset();
  const root = await mkdtemp(join(tmpdir(), "bb-auth-keeper-unit-"));
  const bytes = Buffer.from(
    "export const experimental_providerBridge={experimental_apiVersion:1};",
  );
  const artifactPath = join(root, "bridge.mjs");
  await writeFile(artifactPath, bytes);
  const bridgeLaunch: AgentRuntimeBridgeLaunch = {
    pluginId: "auth-test",
    dataDir: root,
    source: {
      kind: "artifact",
      digest: createHash("sha256").update(bytes).digest("hex"),
      artifactPath,
    },
    providerOptions: {},
    envPassthrough: [],
    privateEnvNames: ["AUTH_PRIVATE"],
    capabilities: {
      providerInstallation: false,
      supportsServiceTier: false,
      permissionModes: ["full"],
      supportsThreadArchive: false,
      supportsThreadRename: false,
      fork: "none",
    },
  };
  const { dataDir: _dataDir, source, ...rest } = bridgeLaunch;
  const admittedLaunch = {
    ...rest,
    source: {
      kind: "artifact" as const,
      digest: source.digest,
      byteLength: bytes.length,
    },
  };
  const attemptPin = {
    version: 1 as const,
    hostId: "host-unit",
    providerId: "codex" as const,
    profileId: `profile_${randomUUID()}`,
    runId: "unit-run",
    generation: 1,
    originalOwnerServerEpoch: randomUUID(),
    originalHostSessionId: "session-unit",
    originalEnrollmentId: "actual-test-credential-issuance",
    originalDaemonIncarnation: randomUUID(),
    deadlineAt: Date.now() + 60_000,
    launchDigest: sha(internalProviderAuthKeeperCanonicalJson(admittedLaunch)),
  };
  const attemptPinHash = sha(
    internalProviderAuthKeeperHashInput(
      INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
      attemptPin,
    ),
  );
  const leasePin = {
    version: 1 as const,
    attemptPinHash,
    leaseId: randomUUID(),
    keeperIncarnation: randomUUID(),
    anchorIncarnation: randomUUID(),
    workerIncarnation: randomUUID(),
  };
  const leasePinHash = sha(
    internalProviderAuthKeeperHashInput(
      INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
      leasePin,
    ),
  );
  const context = {
    bridgeEpoch: randomUUID(),
    profileFingerprint: "a".repeat(64),
  };
  const admission = {
    hostId: attemptPin.hostId,
    hostSessionId: attemptPin.originalHostSessionId,
    providerId: attemptPin.providerId,
    profileId: attemptPin.profileId,
    ...context,
    runId: attemptPin.runId,
    generation: attemptPin.generation,
    deadlineAt: attemptPin.deadlineAt,
  };
  let binding: InternalProviderAuthKeeperRunBinding | null = null;
  const fact = (): InternalProviderAuthKeeperNativeRetirementEvidence => ({
    kind: "native-retired",
    leaseId: leasePin.leaseId,
    keeperIncarnation: leasePin.keeperIncarnation,
    anchorIncarnation: leasePin.anchorIncarnation,
    workerIncarnation: leasePin.workerIncarnation,
    attemptPinHash,
    binding,
    terminalProofId: proofId,
    retiredAt: 1234,
    source: "owner-ipc",
    cleanupGrantId: null,
    cleanupAuthorityDigest: null,
  });
  const proofId = randomUUID();
  const ack = () => ({
    attemptPinHash,
    leasePinHash,
    ack: {
      kind: "bound-deadline" as const,
      leaseId: leasePin.leaseId,
      anchorIncarnation: leasePin.anchorIncarnation,
      workerIncarnation: leasePin.workerIncarnation,
      deadlineAt: admission.deadlineAt,
      digest: sha(
        internalProviderAuthKeeperBindingHashInput(
          {
            ownerServerEpoch: attemptPin.originalOwnerServerEpoch,
            runId: admission.runId,
            generation: admission.generation,
            bridgeEpoch: admission.bridgeEpoch,
            deadlineAt: admission.deadlineAt,
          },
          admission,
        ),
      ),
    },
  });
  const waiting = {
    runId: attemptPin.runId,
    generation: attemptPin.generation,
    profileId: attemptPin.profileId,
    bridgeEpoch: context.bridgeEpoch,
    deadlineAt: attemptPin.deadlineAt,
    state: "waiting" as const,
    quiescent: false as const,
  };
  const owner = {
    bind: vi.fn(async (value: InternalProviderAuthKeeperRunBinding) => {
      binding = value;
      return { bound: true as const, bindingAck: ack() };
    }),
    operate: vi.fn(
      async (
        _operation: "start" | "status" | "cancel",
      ): Promise<{
        view: ProviderProfileSignInView;
        retirementEvidence: InternalProviderAuthKeeperNativeRetirementEvidence | null;
      }> => ({ view: waiting, retirementEvidence: null }),
    ),
    retire: vi.fn(
      async (): Promise<
        | {
            kind: "confirmed";
            evidence: InternalProviderAuthKeeperNativeRetirementEvidence;
          }
        | { kind: "uncertain" }
      > => ({
        kind: "confirmed",
        evidence: fact(),
      }),
    ),
    acknowledgeRetirement: vi.fn(async () => ({ acknowledged: true as const })),
    disconnect: vi.fn(),
  };
  const prepared = {
    lease: {
      ...leasePin,
      leasePin,
      leasePinHash,
      attemptPin,
      attemptPinHash,
      phase: "prepared",
      binding: null,
      identity: {
        hostId: attemptPin.hostId,
        originalEnrollmentId: attemptPin.originalEnrollmentId,
        originalHostSessionId: attemptPin.originalHostSessionId,
        providerId: "codex",
        profileId: attemptPin.profileId,
        profileFingerprint: context.profileFingerprint,
        launchDigest: attemptPin.launchDigest,
      },
    },
    context,
  };
  const ready = deferred<typeof prepared>();
  const child = new EventEmitter();
  control.launch.mockReturnValue({
    connection: owner,
    child,
    prepared: ready.promise,
  });
  const manager = new RuntimeAuthProviderProcessManager({
    workspacePath: root,
    onDiagnostic,
    authScope: {
      hostId: attemptPin.hostId,
      hostSessionId: attemptPin.originalHostSessionId,
    },
    persistentOwner: {
      inventoryRoot: join(root, "inventory"),
      socketRoot: join(root, "sockets"),
      currentAuthority: {
        hostId: attemptPin.hostId,
        currentEnrollmentId: attemptPin.originalEnrollmentId,
        currentHostSessionId: attemptPin.originalHostSessionId,
        currentDaemonIncarnation: attemptPin.originalDaemonIncarnation,
      },
    },
  });
  const scope = {
    providerId: "codex" as const,
    profileId: attemptPin.profileId,
    attemptPin,
    timing: { contextMs: 20000, maxNativeMs: 900000, cleanupMs: 10000 },
    renewalAuthority: null,
    admittedLaunch,
    bridgeLaunch,
  };
  const start = () =>
    manager.request({
      ...scope,
      method: "provider/account/profiles/sign-in/start",
      params: admission,
      resultSchema: providerProfileSignInViewSchema,
    });
  onTestFinished(async () => {
    ready.resolve(prepared);
    await manager.shutdown().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });
  return {
    manager,
    child,
    scope,
    owner,
    ready,
    prepared,
    admission,
    waiting,
    fact,
    ack,
    start,
    attemptPinHash,
    leasePinHash,
  };
}

it("coalesces exact concurrent preparation and rejects timing drift before any second launch", async () => {
  const f = await fixture();
  const first = f.manager.ensureProvider(f.scope);
  const same = f.manager.ensureProvider(structuredClone(f.scope));
  await expect(
    f.manager.ensureProvider({
      ...f.scope,
      timing: { ...f.scope.timing, contextMs: 21000 },
    }),
  ).rejects.toMatchObject({ code: "startup_failed" });
  expect(control.launch).toHaveBeenCalledTimes(1);
  f.ready.resolve(f.prepared);
  await Promise.all([first, same]);
  expect(f.manager.captureProviderHandle(f.scope)).not.toBeNull();
});

it("rejects full launch metadata and resolved artifact digest drift before launch", async () => {
  const f = await fixture();
  for (const scope of [
    {
      ...f.scope,
      admittedLaunch: {
        ...f.scope.admittedLaunch,
        source: {
          ...f.scope.admittedLaunch.source,
          byteLength: f.scope.admittedLaunch.source.byteLength + 1,
        },
      },
    },
    {
      ...f.scope,
      bridgeLaunch: {
        ...f.scope.bridgeLaunch,
        source: { ...f.scope.bridgeLaunch.source, digest: "b".repeat(64) },
      },
    },
    {
      ...f.scope,
      admittedLaunch: {
        ...f.scope.admittedLaunch,
        privateEnvNames: ["DIFFERENT_PRIVATE"],
      },
    },
  ])
    await expect(f.manager.ensureProvider(scope)).rejects.toMatchObject({
      code: "startup_failed",
    });
  expect(control.launch).not.toHaveBeenCalled();
});

it("awaits exact private binding ACK before operating and coalesces repeated start", async () => {
  const f = await fixture();
  f.ready.resolve(f.prepared);
  await f.manager.ensureProvider(f.scope);
  const bound = deferred<Awaited<ReturnType<typeof f.owner.bind>>>();
  const originalBind = f.owner.bind.getMockImplementation()!;
  f.owner.bind.mockImplementation(async (binding) => {
    await originalBind(binding);
    return bound.promise;
  });
  const first = f.start();
  const second = f.start();
  await expect.poll(() => f.owner.bind.mock.calls.length).toBe(1);
  expect(f.owner.operate).not.toHaveBeenCalled();
  const binding = {
    ownerServerEpoch: f.scope.attemptPin.originalOwnerServerEpoch,
    runId: f.admission.runId,
    generation: f.admission.generation,
    bridgeEpoch: f.admission.bridgeEpoch,
    deadlineAt: f.admission.deadlineAt,
  };
  bound.resolve({
    bound: true,
    bindingAck: {
      ...f.ack(),
      ack: {
        ...f.ack().ack,
        digest: sha(
          internalProviderAuthKeeperBindingHashInput(binding, f.admission),
        ),
      },
    },
  });
  await Promise.all([first, second]);
  expect(f.owner.operate).toHaveBeenCalledExactlyOnceWith("start");
});

it("never starts native work after an ACK for a different incarnation or deadline", async () => {
  const f = await fixture();
  f.ready.resolve(f.prepared);
  await f.manager.ensureProvider(f.scope);
  f.owner.bind.mockImplementation(async () => {
    const ack = f.ack();
    return {
      bound: true,
      bindingAck: {
        ...ack,
        ack: { ...ack.ack, deadlineAt: f.admission.deadlineAt + 1 },
      },
    };
  });
  await expect(f.start()).rejects.toMatchObject({ code: "request_failed" });
  expect(f.owner.operate).not.toHaveBeenCalled();
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
});

it("retains readonly retirement evidence after cancel before bind without a native terminal view", async () => {
  const f = await fixture();
  f.ready.resolve(f.prepared);
  await f.manager.ensureProvider(f.scope);
  const handle = f.manager.captureProviderHandle(f.scope)!;
  await expect(
    f.manager.request({
      ...f.scope,
      method: "provider/account/profiles/sign-in/cancel",
      params: f.admission,
      resultSchema: providerProfileSignInViewSchema,
    }),
  ).rejects.toMatchObject({ code: "process_stopped" });
  expect(f.owner.bind).not.toHaveBeenCalled();
  expect(f.owner.operate).not.toHaveBeenCalled();
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  expect(f.manager.capturedKeeperEvidence(handle)?.retirementEvidence).toEqual(
    f.fact(),
  );
  expect(
    f.manager.confirmProviderHandleResponse(f.scope, handle, f.admission, null),
  ).toBe(true);
  await expect(f.start()).rejects.toMatchObject({ code: "not_running" });
});

it("accepts terminal evidence only for the exact run and keeps the terminal handle readonly until resource ACK", async () => {
  const f = await fixture();
  f.ready.resolve(f.prepared);
  await f.manager.ensureProvider(f.scope);
  const handle = f.manager.captureProviderHandle(f.scope)!;
  await f.start();
  f.owner.operate.mockImplementation(async () => ({
    view: { ...f.waiting, state: "cancelled", quiescent: true },
    retirementEvidence: f.fact(),
  }));
  const terminal = await f.manager.request({
    ...f.scope,
    method: "provider/account/profiles/sign-in/cancel",
    params: f.admission,
    resultSchema: providerProfileSignInViewSchema,
  });
  const evidence =
    f.manager.capturedKeeperEvidence(handle)!.retirementEvidence!;
  expect(
    f.manager.confirmProviderHandleResponse(
      f.scope,
      handle,
      f.admission,
      terminal,
    ),
  ).toBe(true);
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  const cas = {
    retirementCasId: randomUUID(),
    attemptPinHash: f.attemptPinHash,
    leasePinHash: f.leasePinHash,
    proofRef: { kind: "native-retired" as const, id: f.fact().terminalProofId },
    evidenceDigest: sha(internalProviderAuthKeeperProofFactHashInput(evidence)),
    cleanupClaimId: null,
    appliedAt: Date.now(),
  };
  await expect(
    f.manager.acknowledgeProviderRetirement({
      ...f.scope,
      expectedHandle: handle,
      retirementCas: { ...cas, evidenceDigest: "0".repeat(64) },
    }),
  ).rejects.toMatchObject({ code: "request_failed" });
  expect(f.owner.acknowledgeRetirement).not.toHaveBeenCalled();
  await f.manager.acknowledgeProviderRetirement({
    ...f.scope,
    expectedHandle: handle,
    retirementCas: cas,
  });
  expect(f.owner.acknowledgeRetirement).toHaveBeenCalledExactlyOnceWith(cas);
  expect(f.owner.disconnect).toHaveBeenCalledTimes(1);
});

it("retains actual owner native retirement pins when context preparation later rejects", async () => {
  const f = await fixture();
  const pending = f.manager
    .ensureProvider(f.scope)
    .catch((error: unknown) => error);
  await f.manager.shutdown();
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  expect(
    f.manager.retirementEvidenceForAttempt(f.attemptPinHash)
      ?.retirementEvidence,
  ).toEqual(f.fact());
  f.ready.reject(new Error("fixture-only lost prepared context reply"));
  expect(await pending).toMatchObject({ code: "startup_failed" });
  expect(
    f.manager.retirementEvidenceForAttempt(f.attemptPinHash)
      ?.retirementEvidence,
  ).toEqual(f.fact());
  expect(f.owner.bind).not.toHaveBeenCalled();
  expect(f.owner.operate).not.toHaveBeenCalled();
});

it("does not project pins from foreign-attempt or cleanup-channel evidence before preparation", async () => {
  for (const foreign of ["attempt", "channel"] as const) {
    const f = await fixture();
    const pending = f.manager
      .ensureProvider(f.scope)
      .catch((error: unknown) => error);
    const actual = f.fact();
    f.owner.retire.mockImplementation(async () => ({
      kind: "confirmed",
      evidence:
        foreign === "attempt"
          ? { ...actual, attemptPinHash: "b".repeat(64) }
          : {
              ...actual,
              source: "cleanup-uds",
              cleanupGrantId: randomUUID(),
              cleanupAuthorityDigest: "c".repeat(64),
            },
    }));
    await expect(f.manager.shutdown()).rejects.toMatchObject({
      code: "quiescence_unknown",
    });
    expect(f.manager.retirementEvidenceForAttempt(f.attemptPinHash)).toBeNull();
    f.ready.reject(new Error("fixture-only context transport loss"));
    expect(await pending).toMatchObject({ code: "startup_failed" });
    expect(f.manager.retirementEvidenceForAttempt(f.attemptPinHash)).toBeNull();
  }
});

it("never replaces projected native proof pins with a late foreign prepared lease", async () => {
  const f = await fixture();
  const pending = f.manager
    .ensureProvider(f.scope)
    .catch((error: unknown) => error);
  await f.manager.shutdown();
  const foreignPin = {
    ...f.prepared.lease.leasePin,
    keeperIncarnation: randomUUID(),
  };
  f.ready.resolve({
    ...f.prepared,
    lease: {
      ...f.prepared.lease,
      keeperIncarnation: foreignPin.keeperIncarnation,
      leasePin: foreignPin,
      leasePinHash: sha(
        internalProviderAuthKeeperHashInput(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
          foreignPin,
        ),
      ),
    },
  });
  expect(await pending).toMatchObject({ code: "startup_failed" });
  expect(
    f.manager.retirementEvidenceForAttempt(f.attemptPinHash)?.leasePin,
  ).toEqual(f.prepared.lease.leasePin);
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
});

it("does not settle a prepared owner from evidence for a foreign native incarnation", async () => {
  const f = await fixture();
  f.ready.resolve(f.prepared);
  await f.manager.ensureProvider(f.scope);
  const actual = f.fact();
  f.owner.retire.mockImplementation(async () => ({
    kind: "confirmed",
    evidence: { ...actual, workerIncarnation: randomUUID() },
  }));
  await expect(f.manager.shutdown()).rejects.toMatchObject({
    code: "quiescence_unknown",
  });
  expect(f.manager.retirementEvidenceForAttempt(f.attemptPinHash)).toBeNull();
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
});

it("fences requests and coalesces owner retirement until the complete confirmed boundary", async () => {
  const f = await fixture();
  f.ready.resolve(f.prepared);
  await f.manager.ensureProvider(f.scope);
  const held = deferred<Awaited<ReturnType<typeof f.owner.retire>>>();
  f.owner.retire.mockImplementation(async () => held.promise);
  const handle = f.manager.captureProviderHandle(f.scope)!;
  const first = f.manager.shutdownProvider({
    ...f.scope,
    expectedHandle: handle,
  });
  const second = f.manager.shutdownProvider({
    ...f.scope,
    expectedHandle: handle,
  });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
  await expect.poll(() => f.owner.retire.mock.calls.length).toBe(1);
  expect(
    f.manager.capturedKeeperEvidence(handle)?.retirementEvidence,
  ).toBeNull();
  held.resolve({ kind: "confirmed", evidence: f.fact() });
  await Promise.all([first, second]);
  expect(f.manager.capturedKeeperEvidence(handle)?.retirementEvidence).toEqual(
    f.fact(),
  );
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
});

it("establishes an exit retirement fence before invoking a reentrant diagnostic callback", async () => {
  let reenter: (() => Promise<void>) | undefined;
  let reentry: Promise<unknown> | undefined;
  const f = await fixture((kind) => {
    if (kind === "exit" && reenter !== undefined)
      reentry = reenter().catch((error: unknown) => error);
  });
  f.ready.resolve(f.prepared);
  await f.manager.ensureProvider(f.scope);
  const held = deferred<Awaited<ReturnType<typeof f.owner.retire>>>();
  f.owner.retire.mockImplementation(async () => held.promise);
  reenter = () => f.manager.ensureProvider(f.scope);
  f.child.emit("exit", 2);
  expect(await reentry).toMatchObject({ code: "process_stopped" });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  held.resolve({ kind: "confirmed", evidence: f.fact() });
  await expect
    .poll(
      () =>
        f.manager.retirementEvidenceForAttempt(f.attemptPinHash)
          ?.retirementEvidence != null,
    )
    .toBe(true);
  expect(control.launch).toHaveBeenCalledTimes(1);
});

it("retains uncertainty without writable handle or same-profile replacement when owner cannot confirm retirement", async () => {
  const f = await fixture();
  f.ready.resolve(f.prepared);
  await f.manager.ensureProvider(f.scope);
  f.owner.retire.mockResolvedValue({ kind: "uncertain" });
  await expect(f.manager.shutdownProvider(f.scope)).rejects.toMatchObject({
    code: "quiescence_unknown",
  });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "quiescence_unknown",
  });
  expect(f.manager.retirementEvidenceForAttempt(f.attemptPinHash)).toBeNull();
});

it("limits no-handle startup shutdown to the exact pending immutable scope", async () => {
  const f = await fixture();
  const pending = f.manager
    .ensureProvider(f.scope)
    .catch((error: unknown) => error);
  await expect(
    f.manager.shutdownProvider({
      ...f.scope,
      timing: { ...f.scope.timing, contextMs: 21000 },
      startupOnly: true,
    }),
  ).rejects.toMatchObject({ code: "not_running" });
  expect(f.owner.retire).not.toHaveBeenCalled();
  await f.manager.shutdownProvider({ ...f.scope, startupOnly: true });
  expect(f.owner.retire).toHaveBeenCalledTimes(1);
  f.ready.reject(new Error("fixture-only late preparation after startup stop"));
  expect(await pending).toMatchObject({ code: "startup_failed" });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  expect(
    f.manager.retirementEvidenceForAttempt(f.attemptPinHash)
      ?.retirementEvidence,
  ).toEqual(f.fact());
});

it("does not stop an active opaque handle through the no-handle startup-only mode", async () => {
  const f = await fixture();
  f.ready.resolve(f.prepared);
  await f.manager.ensureProvider(f.scope);
  const handle = f.manager.captureProviderHandle(f.scope)!;
  await f.manager.shutdownProvider({ ...f.scope, startupOnly: true });
  expect(f.owner.retire).not.toHaveBeenCalled();
  expect(f.manager.captureProviderHandle(f.scope)).toBe(handle);
  await expect(
    f.manager.shutdownProvider({
      ...f.scope,
      startupOnly: true,
      expectedHandle: handle,
    }),
  ).rejects.toMatchObject({ code: "not_running" });
  expect(f.owner.retire).not.toHaveBeenCalled();
  await f.manager.shutdownProvider({ ...f.scope, expectedHandle: handle });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
});
