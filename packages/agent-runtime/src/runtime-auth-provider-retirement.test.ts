import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { PROVIDER_BRIDGE_PROTOCOL_VERSION } from "@bb/provider-bridge-protocol";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

const control = vi.hoisted(() => ({
  hold: false,
  uncertain: false,
  calls: 0,
  waiting: 0,
  releases: new Array<() => void>(),
}));
vi.mock("@bb/process-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@bb/process-utils")>();
  return {
    ...actual,
    spawnManagedProcess(
      args: Parameters<typeof actual.spawnManagedProcess>[0],
    ) {
      const managed = actual.spawnManagedProcess(args);
      return {
        ...managed,
        async stop(options: Parameters<typeof managed.stop>[0]) {
          control.calls += 1;
          const result = await managed.stop(options);
          if (control.hold) {
            control.waiting += 1;
            await new Promise<void>((resolve) =>
              control.releases.push(resolve),
            );
          }
          return control.uncertain
            ? { treeTermination: "unverified" as const }
            : result;
        },
      };
    },
  };
});
import { RuntimeAuthProviderProcessManager } from "./runtime-auth-provider-process.js";

function release(): void {
  control.hold = false;
  for (const resolve of control.releases.splice(0)) resolve();
}
beforeEach(() => {
  release();
  control.uncertain = false;
  control.calls = 0;
  control.waiting = 0;
});
afterEach(release);
async function fixture(
  exits = false,
  onDiagnostic?: ConstructorParameters<
    typeof RuntimeAuthProviderProcessManager
  >[0]["onDiagnostic"],
) {
  const root = await mkdtemp(join(tmpdir(), "bb-auth-retiring-"));
  const artifact = join(root, "bridge.mjs");
  await writeFile(
    artifact,
    `export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:r.method==='initialize'?{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}:{pid:process.pid}})+'\\n');${exits ? "if(r.method!=='initialize')setTimeout(()=>process.exit(2),20);" : ""}}};`,
  );
  const bridgeLaunch: AgentRuntimeBridgeLaunch = {
    pluginId: "auth-test",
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
      fork: "none",
    },
  };
  const scope = { providerId: "codex", bridgeLaunch };
  const manager = new RuntimeAuthProviderProcessManager({
    workspacePath: root,
    authScope: { hostId: randomUUID(), hostSessionId: randomUUID() },
    bridgeNodeExecutablePath: process.execPath,
    onDiagnostic,
  });
  onTestFinished(async () => {
    release();
    try {
      await manager.shutdown();
    } catch (error) {
      expect(error).toMatchObject({ code: "quiescence_unknown" });
    }
    await rm(root, { recursive: true, force: true });
  });
  await manager.ensureProvider(scope);
  const context = () =>
    manager.request({
      ...scope,
      method: "provider/account/profiles/sign-in/context",
      params: {},
      resultSchema: z.object({ pid: z.number() }),
    });
  return { manager, scope, context };
}

it("fences requests and replacement through the complete stop and child-group confirmation boundary", async () => {
  const f = await fixture();
  const original = await f.context();
  control.hold = true;
  const stopped = f.manager.shutdownProvider(f.scope);
  await expect(f.context()).rejects.toMatchObject({ code: "not_running" });
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
  await expect.poll(() => control.waiting).toBe(1);
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
  expect(control.calls).toBe(1);
  release();
  await stopped;
  await f.manager.ensureProvider(f.scope);
  expect((await f.context()).pid).not.toBe(original.pid);
});

it("starts group cleanup on spontaneous leader exit and retains the retirement fence until confirmation", async () => {
  const f = await fixture(true);
  control.hold = true;
  await f.context();
  await expect.poll(() => control.waiting).toBe(1);
  expect(control.calls).toBe(1);
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "process_stopped",
  });
  await expect(f.context()).rejects.toMatchObject({ code: "not_running" });
  release();
});

it("permanently fences uncertain cleanup instead of reporting stop success or reusing its process key", async () => {
  const f = await fixture();
  control.uncertain = true;
  await expect(f.manager.shutdownProvider(f.scope)).rejects.toMatchObject({
    code: "quiescence_unknown",
  });
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "quiescence_unknown",
  });
  await expect(f.manager.shutdown()).rejects.toMatchObject({
    code: "quiescence_unknown",
  });
  await expect(f.context()).rejects.toMatchObject({ code: "not_running" });
});

it("establishes retirement before invoking a reentrant exit diagnostic callback", async () => {
  let retry: (() => Promise<void>) | undefined;
  let reentry: Promise<unknown> | undefined;
  const f = await fixture(true, (category) => {
    if (category === "exit" && retry !== undefined)
      reentry = retry().then(
        () => ({ reused: true }),
        (error) => error,
      );
  });
  retry = () => f.manager.ensureProvider(f.scope);
  control.hold = true;
  await f.context();
  await expect.poll(() => reentry !== undefined).toBe(true);
  expect(await reentry).toMatchObject({ code: "process_stopped" });
  expect(control.calls).toBe(1);
  release();
});

it("does not mint a process handle during retirement or after unknown child-group quiescence", async () => {
  const f = await fixture();
  expect(f.manager.captureProviderHandle(f.scope)).not.toBeNull();
  control.hold = true;
  control.uncertain = true;
  const stopped = f.manager.shutdownProvider(f.scope);
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  await expect.poll(() => control.waiting).toBe(1);
  release();
  await expect(stopped).rejects.toMatchObject({ code: "quiescence_unknown" });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
  await expect(f.manager.ensureProvider(f.scope)).rejects.toMatchObject({
    code: "quiescence_unknown",
  });
  expect(f.manager.captureProviderHandle(f.scope)).toBeNull();
});

it("rejects an exited worker lease after a same-key replacement and accepts only its fresh lease", async () => {
  const f = await fixture(true);
  const original = f.manager.captureProviderHandle(f.scope);
  if (original === null) throw new Error("Expected worker lease");
  const first = await f.context();
  await expect.poll(() => f.manager.captureProviderHandle(f.scope)).toBeNull();
  await expect
    .poll(async () => {
      try {
        await f.manager.ensureProvider(f.scope);
        return true;
      } catch {
        return false;
      }
    })
    .toBe(true);
  const fresh = f.manager.captureProviderHandle(f.scope);
  if (fresh === null) throw new Error("Expected replacement lease");
  expect(fresh).not.toBe(original);
  const request = (expectedHandle: Readonly<object>) =>
    f.manager.request({
      ...f.scope,
      expectedHandle,
      method: "provider/account/profiles/sign-in/status",
      params: {},
      resultSchema: z.object({ pid: z.number() }),
    });
  await expect(request(original)).rejects.toMatchObject({
    code: "not_running",
  });
  await expect(
    f.manager.shutdownProvider({ ...f.scope, expectedHandle: original }),
  ).rejects.toMatchObject({ code: "not_running" });
  expect((await request(fresh)).pid).not.toBe(first.pid);
});
