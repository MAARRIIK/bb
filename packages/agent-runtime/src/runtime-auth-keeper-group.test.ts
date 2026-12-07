import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished, vi } from "vitest";
import { PROVIDER_BRIDGE_PROTOCOL_VERSION } from "@bb/provider-bridge-protocol";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperHashInput,
  type InternalProviderAuthKeeperPrivateWorkerPermit,
} from "@bb/domain/internal-provider-auth-keeper";
import { RuntimeAuthKeeperLeaseWriter } from "./runtime-auth-keeper-inventory.js";
import { runtimeAuthKeeperLeaseSchema } from "./runtime-auth-keeper-protocol.js";
import { hashRuntimeAuthKeeperSpawnPermit } from "./runtime-auth-keeper-anchor-policy.js";
import { RuntimeAuthKeeperGroup } from "./runtime-auth-keeper-group.js";

const digest = (domain: string, value: unknown) =>
  createHash("sha256")
    .update(internalProviderAuthKeeperHashInput(domain, value))
    .digest("hex");
async function fixture(
  mode:
    | "normal"
    | "unresponsive"
    | "exit-before-retire"
    | "late-retire" = "normal",
) {
  const root = await mkdtemp(join(tmpdir(), "bb-k3-owned-group-"));
  const artifact = join(root, "synthetic-provider.mjs");
  const imported = join(root, "imported");
  const heartbeat = join(root, "native-heartbeat");
  const alive = join(root, "owned-fixture-alive");
  await writeFile(alive, "owned");
  const native = join(root, "native-owned-writer.mjs");
  await writeFile(
    native,
    `import {appendFileSync,existsSync} from 'node:fs';process.on('SIGTERM',()=>{});setInterval(()=>{if(!existsSync(${JSON.stringify(alive)}))process.exit(0);appendFileSync(${JSON.stringify(heartbeat)},'x');},15);`,
  );
  const leader = join(root, "native-owned-leader.mjs");
  const leaderExited = join(root, "native-leader-exited");
  const starts = join(root, "starts");
  const canary = randomUUID();
  await writeFile(
    leader,
    `import {spawn} from 'node:child_process';import {existsSync} from 'node:fs';const child=spawn(process.execPath,[${JSON.stringify(native)}],{stdio:'ignore'});const wait=setInterval(()=>{if(!existsSync(${JSON.stringify(heartbeat)}))return;clearInterval(wait);process.send?.({ready:true},()=>process.exit(0));},10);`,
  );
  const source = `import {appendFileSync} from 'node:fs';import {spawn} from 'node:child_process';appendFileSync(${JSON.stringify(imported)},'import');export const experimental_providerBridge={experimental_apiVersion:1,onSigterm(){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:900,result:${JSON.stringify(canary)}})+'\\n');},handleLine(line){const r=JSON.parse(line);const reply=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');if(r.method==='initialize'){reply({protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}});return;}if(r.method.endsWith('/context')){reply({bridgeEpoch:${JSON.stringify(randomUUID())},profileFingerprint:'a'.repeat(64)});return;}if(r.method.endsWith('/start')){appendFileSync(${JSON.stringify(starts)},'start\\n');const child=spawn(process.execPath,[${JSON.stringify(leader)}],{stdio:['ignore','ignore','ignore','ipc']});child.once('message',()=>child.once('exit',()=>{appendFileSync(${JSON.stringify(leaderExited)},'exited');reply({state:'awaiting_capture',quiescent:true});}));return;}reply({state:'awaiting_capture',quiescent:false});}};`;
  await writeFile(artifact, source);
  const now = Date.now();
  const attemptPin = {
    version: 1 as const,
    hostId: "fixture-host",
    providerId: "codex" as const,
    profileId: "profile_" + randomUUID(),
    runId: randomUUID(),
    generation: 1,
    originalOwnerServerEpoch: randomUUID(),
    originalHostSessionId: "fixture-session",
    originalEnrollmentId: "fixture-enrollment",
    originalDaemonIncarnation: randomUUID(),
    deadlineAt: now + 15_000,
    launchDigest: "b".repeat(64),
  };
  const attemptPinHash = digest(
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
    attemptPin,
  );
  const leasePin = {
    version: 1 as const,
    attemptPinHash,
    leaseId: randomUUID(),
    keeperIncarnation: randomUUID(),
    anchorIncarnation: randomUUID(),
    workerIncarnation: randomUUID(),
  };
  const leasePinHash = digest(
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
    leasePin,
  );
  const lease = runtimeAuthKeeperLeaseSchema.parse({
    protocolVersion: 2,
    leaseId: leasePin.leaseId,
    keeperIncarnation: leasePin.keeperIncarnation,
    anchorIncarnation: leasePin.anchorIncarnation,
    workerIncarnation: leasePin.workerIncarnation,
    identity: {
      hostId: attemptPin.hostId,
      providerId: attemptPin.providerId,
      profileId: attemptPin.profileId,
      profileFingerprint: null,
      launchDigest: attemptPin.launchDigest,
      originalEnrollmentId: attemptPin.originalEnrollmentId,
      originalHostSessionId: attemptPin.originalHostSessionId,
    },
    attemptPin,
    attemptPinHash,
    leasePin,
    leasePinHash,
    phase: "prepared",
    binding: null,
    endpointId: randomUUID(),
    capability: randomBytes(32).toString("hex"),
    terminalProofId: null,
    createdAt: now,
    updatedAt: now,
  });
  let current = true;
  const writer = await RuntimeAuthKeeperLeaseWriter.reserve(
    join(root, "inventory"),
    lease,
    {
      renewalAuthority: null,
      isCurrent: () => current,
    },
  );
  const frames: string[] = [];
  const timing = { contextMs: 5_000, maxNativeMs: 20_000, cleanupMs: 300 };
  await writer.assertCurrent();
  const actualAnchor = fileURLToPath(
    new URL("./runtime-auth-keeper-anchor-entry.ts", import.meta.url),
  );
  const substitute = join(root, "actual-anchor-fault-control.mjs");
  const anchorStopped = join(root, "anchor-stopped");
  if (mode !== "normal")
    await writeFile(
      substitute,
      `
import {existsSync,writeFileSync} from 'node:fs';
const emit=process.emit.bind(process),pending=[];let loaded=false,wanted=false;
process.on('exit',()=>writeFileSync(${JSON.stringify(anchorStopped)},'stopped'));
process.emit=(event,...args)=>{if(event==='message'){const m=args[0];if(!loaded){pending.push(args);return true;}if(m?.kind==='retire-owned-group'&&!existsSync(${JSON.stringify(join(root, "release-retirement"))})){wanted=true;return true;}}return emit(event,...args);};
await import(${JSON.stringify(new URL("./runtime-auth-keeper-anchor-entry.ts", import.meta.url).href)});
loaded=true;for(const args of pending)emit('message',...args);
setInterval(()=>{if(existsSync(${JSON.stringify(join(root, "exit-anchor"))}))process.exit(0);if(!existsSync(${JSON.stringify(alive)})||(wanted&&existsSync(${JSON.stringify(join(root, "release-retirement"))}))){emit('message',{kind:'retire-owned-group'});}},10);
`,
    );
  const options = {
    writer,
    timing,
    workerArtifactDigest: createHash("sha256").update(source).digest("hex"),
    anchorEntryArgs: [
      "--conditions=source",
      "--import",
      import.meta.resolve("tsx"),
      mode === "normal" ? actualAnchor : substitute,
    ],
    workerArgs: [
      "--conditions=source",
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(
        new URL(
          "../../provider-bridge-protocol/src/auth-bridge-worker-entry.ts",
          import.meta.url,
        ),
      ),
      artifact,
      "fixture-provider",
      root,
      JSON.stringify({
        hostId: attemptPin.hostId,
        hostSessionId: attemptPin.originalHostSessionId,
      }),
    ],
    workspacePath: root,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      USERPROFILE: root,
      XDG_CONFIG_HOME: root,
      NODE_OPTIONS: "",
      BB_PROVIDER_BRIDGE_RECORD_DIR: "",
    },
    onFrame: (line: string) => frames.push(line),
  };
  const group = RuntimeAuthKeeperGroup.create(options);
  onTestFinished(async () => {
    await rm(alive, { force: true });
    await group.retire();
    await rm(root, { force: true, recursive: true });
  });
  const ready = await group.ready();
  const permit: InternalProviderAuthKeeperPrivateWorkerPermit = {
    protocolVersion: 2,
    kind: "permit-effects",
    leasePin,
    leasePinHash,
    attemptPinHash,
    nonce: ready.workerReady.nonce,
    winnerCommitDigest: hashRuntimeAuthKeeperSpawnPermit(ready.workerReady),
    timing,
    contextDeadlineAt: ready.contextDeadlineAt,
    deadlineAt: attemptPin.deadlineAt,
  };
  async function response(id: number) {
    await expect
      .poll(() => frames.some((line) => JSON.parse(line).id === id))
      .toBe(true);
    return JSON.parse(frames.find((line) => JSON.parse(line).id === id)!)
      .result;
  }
  const send = (id: number, method: string, params: unknown) =>
    group.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  return {
    root,
    imported,
    heartbeat,
    writer,
    group,
    options,
    ready,
    permit,
    starts,
    canary,
    frames,
    leaderExited,
    anchorStopped,
    attemptPin,
    lease,
    response,
    send,
    revoke: () => {
      current = false;
    },
  };
}

it("reports actual blocked worker nonce before any artifact import and forwards one explicit permit", async () => {
  const f = await fixture();
  expect(existsSync(f.imported)).toBe(false);
  expect(f.ready.workerReady).toMatchObject({
    kind: "worker-ready",
    leaseId: f.lease.leaseId,
    leasePinHash: f.lease.leasePinHash,
    attemptPinHash: f.lease.attemptPinHash,
  });
  expect(f.ready.workerReady.nonce).toMatch(/^[a-f0-9]{64}$/);
  expect(await f.group.ready()).toEqual(f.ready);
  expect(() => f.send(1, "initialize", {})).toThrow();
  await f.writer.assertCurrent();
  await f.group.permitEffects(f.permit);
  f.send(1, "initialize", {
    protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
  });
  await f.response(1);
  expect(await readFile(f.imported, "utf8")).toBe("import");
  expect(() => RuntimeAuthKeeperGroup.create(f.options)).toThrow();
});

it.each(["nonce", "deadline", "schedule"] as const)(
  "rejects changed %s permit before import",
  async (kind) => {
    const f = await fixture();
    const permit = {
      ...f.permit,
      ...(kind === "nonce" ? { nonce: "0".repeat(64) } : {}),
      ...(kind === "deadline" ? { deadlineAt: f.permit.deadlineAt + 1 } : {}),
      ...(kind === "schedule"
        ? { contextDeadlineAt: f.permit.contextDeadlineAt + 1 }
        : {}),
    };
    await expect(f.group.permitEffects(permit)).rejects.toThrow();
    expect(existsSync(f.imported)).toBe(false);
  },
);

it("checks original owner eligibility again after readiness and fences synchronously before retirement IO", async () => {
  const f = await fixture();
  f.revoke();
  await expect(f.group.permitEffects(f.permit)).rejects.toThrow();
  expect(() => f.send(1, "initialize", {})).toThrow();
  expect(existsSync(f.imported)).toBe(false);
});

it("returns the actual exact anchor deadline ACK and kills its owned TERM-ignoring descendant before confirmation", async () => {
  const f = await fixture();
  await f.writer.assertCurrent();
  await f.group.permitEffects(f.permit);
  f.send(1, "initialize", {
    protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
  });
  await f.response(1);
  f.send(2, "provider/account/profiles/sign-in/context", {
    providerId: "codex",
    profileId: f.attemptPin.profileId,
  });
  const context = await f.response(2);
  const binding = {
    ownerServerEpoch: f.attemptPin.originalOwnerServerEpoch,
    runId: f.attemptPin.runId,
    generation: f.attemptPin.generation,
    bridgeEpoch: context.bridgeEpoch,
    deadlineAt: f.attemptPin.deadlineAt,
  };
  const admission = {
    hostId: f.attemptPin.hostId,
    hostSessionId: f.attemptPin.originalHostSessionId,
    providerId: "codex" as const,
    profileId: f.attemptPin.profileId,
    profileFingerprint: "a".repeat(64),
    runId: binding.runId,
    generation: binding.generation,
    bridgeEpoch: binding.bridgeEpoch,
    deadlineAt: binding.deadlineAt,
  };
  await f.writer.update({
    ...f.lease,
    identity: {
      ...f.lease.identity,
      profileFingerprint: admission.profileFingerprint,
    },
    binding,
    phase: "bound",
    updatedAt: Date.now(),
  });
  const ack = await f.group.bindDeadline(binding, admission);
  expect(ack).toMatchObject({
    kind: "bound-deadline",
    leaseId: f.lease.leaseId,
    anchorIncarnation: f.lease.anchorIncarnation,
    workerIncarnation: f.lease.workerIncarnation,
    deadlineAt: binding.deadlineAt,
  });
  f.send(3, "provider/account/profiles/sign-in/start", admission);
  await f.response(3);
  await expect.poll(() => existsSync(f.heartbeat)).toBe(true);
  const retirement = f.group.retire();
  expect(() =>
    f.send(4, "provider/account/profiles/sign-in/status", admission),
  ).toThrow();
  expect(await retirement).toMatchObject({
    kind: "confirmed",
    leaseId: f.lease.leaseId,
  });
  const stopped = await readFile(f.heartbeat, "utf8");
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(await readFile(f.heartbeat, "utf8")).toBe(stopped);
});

it("denies the first start at the original parent bind-SEND monotonic cutoff despite a future wall deadline", async () => {
  const f = await fixture();
  await f.writer.assertCurrent();
  await f.group.permitEffects(f.permit);
  f.send(1, "initialize", {
    protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
  });
  await f.response(1);
  f.send(2, "provider/account/profiles/sign-in/context", {
    providerId: "codex",
    profileId: f.attemptPin.profileId,
  });
  const context = await f.response(2);
  const binding = {
    ownerServerEpoch: f.attemptPin.originalOwnerServerEpoch,
    runId: f.attemptPin.runId,
    generation: f.attemptPin.generation,
    bridgeEpoch: context.bridgeEpoch,
    deadlineAt: f.attemptPin.deadlineAt,
  };
  const admission = {
    hostId: f.attemptPin.hostId,
    hostSessionId: f.attemptPin.originalHostSessionId,
    providerId: "codex" as const,
    profileId: f.attemptPin.profileId,
    profileFingerprint: "a".repeat(64),
    runId: binding.runId,
    generation: binding.generation,
    bridgeEpoch: binding.bridgeEpoch,
    deadlineAt: binding.deadlineAt,
  };
  await f.writer.update({
    ...f.lease,
    identity: {
      ...f.lease.identity,
      profileFingerprint: admission.profileFingerprint,
    },
    binding,
    phase: "bound",
    updatedAt: Date.now(),
  });
  const firstBindSendAt = performance.now();
  const firstBindWallAt = Date.now();
  const ack = await f.group.bindDeadline(binding, admission);
  expect(ack).toMatchObject({
    kind: "bound-deadline",
    deadlineAt: binding.deadlineAt,
  });
  expect(Date.now()).toBeLessThan(binding.deadlineAt);
  const elapsed =
    firstBindSendAt + binding.deadlineAt - firstBindWallAt + 1_000;
  vi.stubGlobal(
    "performance",
    new Proxy(performance, {
      get(target, key) {
        if (key === "now") return () => elapsed;
        return Reflect.get(target, key, target);
      },
    }),
  );
  try {
    expect(() =>
      f.send(3, "provider/account/profiles/sign-in/start", admission),
    ).toThrow();
    expect(existsSync(f.heartbeat)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

async function bindOriginalFixture(f: Awaited<ReturnType<typeof fixture>>) {
  await f.writer.assertCurrent();
  await f.group.permitEffects(f.permit);
  f.send(1, "initialize", {
    protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
  });
  await f.response(1);
  f.send(2, "provider/account/profiles/sign-in/context", {
    providerId: "codex",
    profileId: f.attemptPin.profileId,
  });
  const context = await f.response(2);
  const binding = {
    ownerServerEpoch: f.attemptPin.originalOwnerServerEpoch,
    runId: f.attemptPin.runId,
    generation: f.attemptPin.generation,
    bridgeEpoch: context.bridgeEpoch,
    deadlineAt: f.attemptPin.deadlineAt,
  };
  const admission = {
    hostId: f.attemptPin.hostId,
    hostSessionId: f.attemptPin.originalHostSessionId,
    providerId: "codex" as const,
    profileId: f.attemptPin.profileId,
    profileFingerprint: "a".repeat(64),
    runId: binding.runId,
    generation: binding.generation,
    bridgeEpoch: binding.bridgeEpoch,
    deadlineAt: binding.deadlineAt,
  };
  await f.writer.update({
    ...f.lease,
    identity: {
      ...f.lease.identity,
      profileFingerprint: admission.profileFingerprint,
    },
    binding,
    phase: "bound",
    updatedAt: Date.now(),
  });
  const ack = await f.group.bindDeadline(binding, admission);
  expect(ack).toMatchObject({
    kind: "bound-deadline",
    leaseId: f.lease.leaseId,
    deadlineAt: binding.deadlineAt,
  });
  return { binding, admission };
}
function observeParentSignals(reusedIdentifier = false) {
  const actual = process.kill.bind(process);
  return vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid < 0 && signal !== 0)
      throw new Error("Parent fatal group signal is forbidden");
    if (reusedIdentifier && pid < 0 && signal === 0) return true;
    return actual(pid, signal);
  });
}

it("retains the core anchor after native leader exit and confirms the TERM-resistant worker and writer group only after whole-group retirement", async () => {
  const f = await fixture();
  const { admission } = await bindOriginalFixture(f);
  f.send(3, "provider/account/profiles/sign-in/start", admission);
  expect(await f.response(3)).toEqual({
    state: "awaiting_capture",
    quiescent: true,
  });
  expect(await readFile(f.leaderExited, "utf8")).toBe("exited");
  const before = (await readFile(f.heartbeat, "utf8")).length;
  await expect
    .poll(async () => (await readFile(f.heartbeat, "utf8")).length)
    .toBeGreaterThan(before);
  const retirement = await f.group.retire();
  expect(retirement).toMatchObject({
    kind: "confirmed",
    leaseId: f.writer.snapshot().leaseId,
  });
  const stopped = await readFile(f.heartbeat, "utf8");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(await readFile(f.heartbeat, "utf8")).toBe(stopped);
  expect(f.frames.join("")).not.toContain(f.canary);
  expect(await f.group.retire()).toBe(retirement);
});
it("requires the exclusive prepared profile writer before import and never reuses it for another group", async () => {
  const f = await fixture();
  expect(existsSync(f.imported)).toBe(false);
  await expect(RuntimeAuthKeeperGroup.spawn(f.options)).rejects.toThrow();
  expect(existsSync(f.imported)).toBe(false);
  const { admission } = await bindOriginalFixture(f);
  expect(() =>
    f.send(3, "provider/account/profiles/sign-in/start", {
      ...admission,
      profileId: "profile_" + randomUUID(),
    }),
  ).toThrow();
  expect(existsSync(f.starts)).toBe(false);
});
it("fences an exact native start after its first dispatch and rejects all frames after retirement", async () => {
  const f = await fixture();
  const { admission } = await bindOriginalFixture(f);
  f.send(3, "provider/account/profiles/sign-in/start", admission);
  await f.response(3);
  expect(() =>
    f.send(4, "provider/account/profiles/sign-in/start", admission),
  ).toThrow();
  await f.group.retire();
  expect(() =>
    f.send(5, "provider/account/profiles/sign-in/start", admission),
  ).toThrow();
  expect((await readFile(f.starts, "utf8")).trim().split("\n")).toHaveLength(1);
});
it("uses only inherited IPC for retirement and never a parent fatal numeric group signal", async () => {
  const f = await fixture();
  const { admission } = await bindOriginalFixture(f);
  const signals = observeParentSignals();
  try {
    f.send(3, "provider/account/profiles/sign-in/start", admission);
    await f.response(3);
    expect(await f.group.retire()).toMatchObject({ kind: "confirmed" });
    expect(
      signals.mock.calls.every(([pid, signal]) => pid >= 0 || signal === 0),
    ).toBe(true);
  } finally {
    signals.mockRestore();
  }
});
it("retains uncertainty and the profile reservation when the actual anchor ignores retirement IPC", async () => {
  const f = await fixture("unresponsive");
  const signals = observeParentSignals();
  try {
    const before = f.writer.snapshot();
    const began = performance.now();
    expect(await f.group.retire()).toEqual({ kind: "uncertain" });
    expect(performance.now() - began).toBeLessThan(3_000);
    expect(f.writer.snapshot()).toEqual(before);
    const leasePin = {
      ...f.lease.leasePin,
      leaseId: randomUUID(),
      keeperIncarnation: randomUUID(),
      anchorIncarnation: randomUUID(),
      workerIncarnation: randomUUID(),
    };
    const next = runtimeAuthKeeperLeaseSchema.parse({
      ...f.lease,
      leaseId: leasePin.leaseId,
      keeperIncarnation: leasePin.keeperIncarnation,
      anchorIncarnation: leasePin.anchorIncarnation,
      workerIncarnation: leasePin.workerIncarnation,
      leasePin,
      leasePinHash: digest(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
        leasePin,
      ),
      capability: randomBytes(32).toString("hex"),
    });
    await expect(
      RuntimeAuthKeeperLeaseWriter.reserve(join(f.root, "inventory"), next, {
        renewalAuthority: null,
        isCurrent: () => true,
      }),
    ).rejects.toThrow();
    expect(
      signals.mock.calls.every(([pid, signal]) => pid >= 0 || signal === 0),
    ).toBe(true);
  } finally {
    signals.mockRestore();
  }
});
it("does not signal or infer proof after unexpected anchor loss even if its numeric group identifier looks reused", async () => {
  const f = await fixture("exit-before-retire");
  await writeFile(join(f.root, "exit-anchor"), "exit");
  await expect
    .poll(async () => readFile(f.anchorStopped, "utf8").catch(() => ""))
    .toBe("stopped");
  const signals = observeParentSignals(true);
  try {
    expect(await f.group.retire()).toEqual({ kind: "uncertain" });
    expect(
      signals.mock.calls.every(([pid, signal]) => pid >= 0 || signal === 0),
    ).toBe(true);
  } finally {
    signals.mockRestore();
  }
});
it("treats a reused-looking identifier as unknown and never escalates from a probe to a parent fatal signal", async () => {
  const f = await fixture();
  const signals = observeParentSignals(true);
  try {
    expect(await f.group.retire()).toEqual({ kind: "uncertain" });
    expect(
      signals.mock.calls.some(([pid, signal]) => pid < 0 && signal === 0),
    ).toBe(true);
    expect(
      signals.mock.calls.every(([pid, signal]) => pid >= 0 || signal === 0),
    ).toBe(true);
  } finally {
    signals.mockRestore();
  }
});
it("can confirm a late exact anchor acknowledgement and exit on explicit cleanup retry after an uncertain observation", async () => {
  const f = await fixture("late-retire");
  const signals = observeParentSignals();
  try {
    const before = f.writer.snapshot();
    expect(await f.group.retire()).toEqual({ kind: "uncertain" });
    await writeFile(join(f.root, "release-retirement"), "release");
    const proof = await f.group.retire();
    expect(proof).toMatchObject({
      kind: "confirmed",
      leaseId: before.leaseId,
      anchorIncarnation: before.anchorIncarnation,
      workerIncarnation: before.workerIncarnation,
    });
    expect(await f.group.retire()).toBe(proof);
    expect(f.writer.snapshot()).toEqual(before);
    expect(existsSync(f.starts)).toBe(false);
    expect(
      signals.mock.calls.every(([pid, signal]) => pid >= 0 || signal === 0),
    ).toBe(true);
  } finally {
    signals.mockRestore();
  }
});
it("denies the first native start for an already expired exact binding before the plugin can create a writer", async () => {
  const f = await fixture();
  const { binding, admission } = await bindOriginalFixture(f);
  const OriginalDate = Date;
  vi.stubGlobal(
    "Date",
    class extends OriginalDate {
      static now() {
        return binding.deadlineAt + 1;
      }
    },
  );
  try {
    expect(() =>
      f.send(3, "provider/account/profiles/sign-in/start", admission),
    ).toThrow();
    expect(existsSync(f.starts)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
