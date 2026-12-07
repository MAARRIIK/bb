import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { internal_DO_NOT_USE_RuntimeAuthProviderProcessManager as AuthManager } from "@bb/agent-runtime";
import {
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperHashInput,
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
} from "@bb/domain/internal-provider-auth-keeper";
import type { HostDaemonBridgeLaunch } from "@bb/host-daemon-contract";
import { ProviderProfileSignIn } from "./provider-profile-sign-in.js";

type Scope = Parameters<AuthManager["ensureProvider"]>[0];
type Stop = Parameters<AuthManager["shutdownProvider"]>[0];
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function sha(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bb-host-startup-abort-unit-"));
  const bytes = Buffer.from(
    "export const experimental_providerBridge={experimental_apiVersion:1};",
  );
  const artifactPath = join(root, "bridge.mjs");
  await writeFile(artifactPath, bytes);
  const launch: HostDaemonBridgeLaunch = {
    pluginId: "unit-auth",
    source: { kind: "artifact", digest: sha(bytes), byteLength: bytes.length },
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
  const daemonIncarnation = randomUUID();
  const currentAuthority = {
    hostId: "host-unit",
    currentHostSessionId: "session-unit",
    currentEnrollmentId: "fixture-key-issuance",
    currentDaemonIncarnation: daemonIncarnation,
  };
  const records = new Map<
    string,
    {
      scope: Scope;
      gate: ReturnType<typeof deferred>;
      stopped: boolean;
      ready: boolean;
      handle: Readonly<object>;
    }
  >();
  const ensure = vi.fn();
  const stops = vi.fn<(scope: Stop) => void>();
  class ControlledManager extends AuthManager {
    override async ensureProvider(scope: Scope): Promise<void> {
      const gate = deferred();
      const record = {
        scope: structuredClone(scope),
        gate,
        stopped: false,
        ready: false,
        handle: Object.freeze({}),
      };
      records.set(scope.attemptPin.runId, record);
      ensure(scope);
      await gate.promise;
      if (record.stopped)
        throw new Error("fixture-only starting record fenced");
      record.ready = true;
    }
    override captureProviderHandle(scope: Scope): Readonly<object> | null {
      const record = records.get(scope.attemptPin.runId);
      return record?.ready === true && !record.stopped ? record.handle : null;
    }
    override async shutdownProvider(scope: Stop): Promise<void> {
      stops(scope);
      const record = records.get(scope.attemptPin.runId);
      if (record === undefined) return;
      if (
        scope.expectedHandle !== undefined &&
        scope.expectedHandle !== record.handle
      )
        throw new Error("foreign fixture handle");
      record.stopped = true;
    }
    override async shutdown(): Promise<void> {
      for (const record of records.values()) {
        record.stopped = true;
        record.gate.resolve();
      }
    }
  }
  const resolveBridgeLaunch = vi.fn(async () => ({
    ...launch,
    dataDir: root,
    source: {
      kind: "artifact" as const,
      digest: launch.source.digest,
      artifactPath,
    },
  }));
  const createManager = vi.fn(
    (options: ConstructorParameters<typeof AuthManager>[0]) =>
      new ControlledManager(options),
  );
  const helper = new ProviderProfileSignIn({
    hostId: currentAuthority.hostId,
    daemonIncarnation,
    dataDir: root,
    resolveBridgeLaunch,
    createManager,
  });
  helper.setSession({
    sessionId: currentAuthority.currentHostSessionId,
    credentialEnrollmentId: currentAuthority.currentEnrollmentId,
  });
  onTestFinished(async () => {
    for (const record of records.values()) record.gate.resolve();
    await helper.shutdown();
    await rm(root, { recursive: true, force: true });
  });
  const context = (runId: string, signal: AbortSignal) => {
    const profileId = `profile_${randomUUID()}`;
    const attemptPin = {
      version: 1 as const,
      hostId: currentAuthority.hostId,
      providerId: "codex" as const,
      profileId,
      runId,
      generation: 1,
      originalOwnerServerEpoch: randomUUID(),
      originalHostSessionId: currentAuthority.currentHostSessionId,
      originalEnrollmentId: currentAuthority.currentEnrollmentId,
      originalDaemonIncarnation: daemonIncarnation,
      deadlineAt: Date.now() + 60000,
      launchDigest: sha(internalProviderAuthKeeperCanonicalJson(launch)),
    };
    const attemptPinHash = sha(
      internalProviderAuthKeeperHashInput(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
        attemptPin,
      ),
    );
    return helper.context(
      {
        type: "provider.profile.signin.context",
        hostId: currentAuthority.hostId,
        hostSessionId: currentAuthority.currentHostSessionId,
        providerId: "codex",
        profileId,
        bridgeLaunch: launch,
        attemptPin,
        attemptPinHash,
        renewalAuthority: null,
        timing: { contextMs: 20000, maxNativeMs: 900000, cleanupMs: 10000 },
      },
      signal,
    );
  };
  return {
    helper,
    records,
    ensure,
    stops,
    resolveBridgeLaunch,
    createManager,
    context,
  };
}

it("does not resolve artifacts or construct an owner manager for a pre-aborted context request", async () => {
  const f = await fixture();
  const abort = new AbortController();
  abort.abort();
  await expect(f.context("pre-aborted", abort.signal)).rejects.toMatchObject({
    code: "provider_profile_signin_scope_changed",
  });
  expect(f.resolveBridgeLaunch).not.toHaveBeenCalled();
  expect(f.createManager).not.toHaveBeenCalled();
  expect(f.ensure).not.toHaveBeenCalled();
  expect(f.stops).not.toHaveBeenCalled();
});

it("fences an exact pending startup before its first opaque handle and never activates its late preparation", async () => {
  const f = await fixture();
  const abort = new AbortController();
  const pending = f
    .context("pending-attempt", abort.signal)
    .catch((error: unknown) => error);
  await expect.poll(() => f.records.has("pending-attempt")).toBe(true);
  abort.abort();
  try {
    expect(f.stops).toHaveBeenCalledTimes(1);
    expect(f.stops.mock.calls[0]?.[0]).toMatchObject({
      attemptPin: { runId: "pending-attempt" },
    });
    expect(f.stops.mock.calls[0]?.[0].expectedHandle).toBeUndefined();
    expect(f.records.get("pending-attempt")?.stopped).toBe(true);
  } finally {
    f.records.get("pending-attempt")?.gate.resolve();
    await pending;
  }
  expect(await pending).toBeInstanceOf(Error);
  expect(f.records.get("pending-attempt")?.ready).toBe(false);
});

it("never redirects a pending startup abort to a different concurrently prepared immutable attempt", async () => {
  const f = await fixture();
  const a = new AbortController();
  const b = new AbortController();
  const first = f
    .context("attempt-a", a.signal)
    .catch((error: unknown) => error);
  const second = f
    .context("attempt-b", b.signal)
    .catch((error: unknown) => error);
  await expect.poll(() => f.records.size).toBe(2);
  a.abort();
  try {
    expect(f.stops.mock.calls.map(([scope]) => scope.attemptPin.runId)).toEqual(
      ["attempt-a"],
    );
    expect(f.records.get("attempt-a")?.stopped).toBe(true);
    expect(f.records.get("attempt-b")?.stopped).toBe(false);
  } finally {
    b.abort();
    for (const record of f.records.values()) record.gate.resolve();
    await Promise.all([first, second]);
  }
  expect(await first).toBeInstanceOf(Error);
  expect(await second).toBeInstanceOf(Error);
});
