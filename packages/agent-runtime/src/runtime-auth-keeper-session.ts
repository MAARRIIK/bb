import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperLeasePinSchema,
  internalProviderAuthKeeperSpawnFenceSchema,
  type InternalProviderAuthKeeperSpawnFence,
  internalProviderAuthKeeperRenewalAuthoritySchema,
  internalProviderAuthKeeperNativeRetirementEvidenceSchema,
  internalProviderAuthKeeperServerRetirementCasSchema,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperProofFactHashInput,
  type InternalProviderAuthKeeperRetirementEvidence,
  type InternalProviderAuthKeeperBindingAck,
  type InternalProviderAuthKeeperServerRetirementCas,
} from "@bb/domain/internal-provider-auth-keeper";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  initializeResultSchema,
  providerProfileSignInContextResultSchema,
  providerProfileSignInViewSchema,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
} from "@bb/provider-bridge-protocol";
import { parseAuthObject } from "@bb/provider-bridge-protocol/bridge-kit";
import {
  RuntimeAuthKeeperLiveAuthentication,
  internal_DO_NOT_USE_runtimeAuthKeeperMac,
} from "./runtime-auth-keeper-auth.js";
import {
  RuntimeAuthKeeperGroup,
  type RuntimeAuthKeeperGroupRetirement,
} from "./runtime-auth-keeper-group.js";
import {
  RuntimeAuthKeeperInventory,
  internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord,
  internal_DO_NOT_USE_runtimeAuthKeeperReadOwnedSpawnFence,
  internal_DO_NOT_USE_runtimeAuthKeeperReadNoCreateDecision,
  RuntimeAuthKeeperLeaseWriter,
  RuntimeAuthKeeperOwnerIneligibleError,
  type RuntimeAuthKeeperDiscovery,
} from "./runtime-auth-keeper-inventory.js";
import { listenRuntimeAuthKeeperControl } from "./runtime-auth-keeper-endpoint.js";
import {
  runtimeAuthKeeperIdentitySchema,
  runtimeAuthKeeperLeaseSchema,
  runtimeAuthKeeperRunBindingSchema,
  type RuntimeAuthKeeperControlRequest,
  type RuntimeAuthKeeperControlResponse,
  type RuntimeAuthKeeperLease,
  type RuntimeAuthKeeperRunBinding,
} from "./runtime-auth-keeper-protocol.js";

import { runtimeAuthKeeperTimingSchema } from "./runtime-auth-keeper-deadline.js";

export const runtimeAuthKeeperStartupSchema = z.strictObject({
  inventoryRoot: z.string().min(1).max(4096),
  socketRoot: z.string().min(1).max(4096),
  workspacePath: z.string().min(1).max(4096),
  anchorEntryArgs: z.array(z.string().max(4096)).min(1).max(64),
  workerArgs: z.array(z.string().max(4096)).min(1).max(64),
  identity: runtimeAuthKeeperIdentitySchema,
  timing: runtimeAuthKeeperTimingSchema,
  attemptPin: internalProviderAuthKeeperAttemptPinSchema,
  attemptPinHash: z.string().regex(/^[a-f0-9]{64}$/u),
  renewalAuthority: internalProviderAuthKeeperRenewalAuthoritySchema.nullable(),
  workerArtifactDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  env: z.record(z.string().min(1).max(256), z.string().max(4096)),
});
export type RuntimeAuthKeeperStartup = z.infer<
  typeof runtimeAuthKeeperStartupSchema
>;
const bootstrapSchema = z.strictObject({
  version: z.literal(1),
  inventoryRoot: z.string(),
  state: z.enum(["initializing", "ready"]),
});
export class RuntimeAuthKeeperSessionError extends Error {
  constructor() {
    super("Auth keeper session is unavailable");
    this.name = "RuntimeAuthKeeperSessionError";
  }
}
async function fsyncDir(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function durableBootstrap(input: string): Promise<string> {
  if (!isAbsolute(input) || process.platform === "win32")
    throw new RuntimeAuthKeeperSessionError();
  const parent = await realpath(dirname(input));
  const parentStat = await lstat(parent);
  if (
    process.getuid === undefined ||
    parentStat.uid !== process.getuid() ||
    (parentStat.mode & 0o022) !== 0 ||
    !parentStat.isDirectory()
  )
    throw new RuntimeAuthKeeperSessionError();
  const root = join(parent, basename(input));
  const marker = join(
    parent,
    ".bb-auth-keeper-bootstrap-" +
      createHash("sha256").update(root).digest("hex") +
      ".json",
  );
  let created = false;
  try {
    const handle = await open(
      marker,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    created = true;
    try {
      await handle.writeFile(
        JSON.stringify({
          version: 1,
          inventoryRoot: root,
          state: "initializing",
        }),
      );
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fsyncDir(parent);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
      throw new RuntimeAuthKeeperSessionError();
  }
  if (!created) {
    const handle = await open(
      marker,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await handle.stat();
      if (
        stat.uid !== process.getuid() ||
        (stat.mode & 0o077) !== 0 ||
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > 4096
      )
        throw new RuntimeAuthKeeperSessionError();
      const buffer = Buffer.alloc(4097);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > 4096) throw new RuntimeAuthKeeperSessionError();
      const raw: unknown = JSON.parse(
        buffer.subarray(0, bytesRead).toString("utf8"),
      );
      const markerValue = bootstrapSchema.parse(raw);
      if (markerValue.state !== "ready" || markerValue.inventoryRoot !== root)
        throw new RuntimeAuthKeeperSessionError();
    } finally {
      await handle.close();
    }
    await RuntimeAuthKeeperInventory.open(root);
    return root;
  }
  await mkdir(root, { mode: 0o700 });
  await fsyncDir(root);
  await fsyncDir(parent);
  await RuntimeAuthKeeperInventory.open(root);
  const temporary = marker + ".pending-" + randomUUID();
  const handle = await open(
    temporary,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(
      JSON.stringify({ version: 1, inventoryRoot: root, state: "ready" }),
    );
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, marker);
  await fsyncDir(parent);
  return root;
}
function sha(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}
type NativeEvidence = z.infer<
  typeof internalProviderAuthKeeperNativeRetirementEvidenceSchema
>;
type Retirement =
  | {
      kind: "confirmed";
      evidence: InternalProviderAuthKeeperRetirementEvidence;
    }
  | { kind: "uncertain" };
export class RuntimeAuthKeeperSession {
  #lease: RuntimeAuthKeeperLease;
  #auth: RuntimeAuthKeeperLiveAuthentication;
  #clockFloor = 0;
  #ownerConnected = true;
  #retirementRequested = false;
  #readySpawnFence: InternalProviderAuthKeeperSpawnFence | null = null;
  #released = false;
  #releaseAuthorized = false;
  #group: RuntimeAuthKeeperGroup | null = null;
  #control: { close(): Promise<void> } | null = null;
  #context: z.infer<typeof providerProfileSignInContextResultSchema> | null =
    null;
  #terminal: z.infer<typeof providerProfileSignInViewSchema> | null = null;
  #evidence: NativeEvidence | null = null;
  #retiring: Promise<Retirement> | null = null;
  #bindingAck: InternalProviderAuthKeeperBindingAck | null = null;
  #nextId = 1;
  #journalFailed = false;
  #pending = new Map<
    number,
    {
      method: string;
      resolve(value: unknown): void;
      reject(): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private constructor(
    lease: RuntimeAuthKeeperLease,
    private readonly writer: RuntimeAuthKeeperLeaseWriter,
    private readonly ownerIsLive: () => boolean,
    private readonly startupTransportStopAt: number,
    private readonly onReleased: () => void,
  ) {
    this.#lease = lease;
    this.#clockFloor = lease.createdAt;
    this.#auth = new RuntimeAuthKeeperLiveAuthentication(lease, () =>
      this.clock(),
    );
  }
  private ownerOkay(): boolean {
    return (
      this.#ownerConnected && !this.#retirementRequested && this.ownerIsLive()
    );
  }
  private clock(): number {
    const now = Date.now();
    if (!Number.isSafeInteger(now) || now < this.#clockFloor)
      throw new RuntimeAuthKeeperSessionError();
    this.#clockFloor = now;
    return now;
  }
  private reserveLogical(next: RuntimeAuthKeeperLease): void {
    this.#auth.updateLeaseSnapshot(next);
    this.#lease = next;
  }
  private async persist(next: RuntimeAuthKeeperLease): Promise<void> {
    try {
      await this.writer.update(next);
    } catch {
      this.#journalFailed = true;
      throw new RuntimeAuthKeeperSessionError();
    }
  }
  static async create(
    input: RuntimeAuthKeeperStartup,
    ownerIsLive: () => boolean,
    capture: (session: RuntimeAuthKeeperSession) => void,
    onReleased: () => void = () => {},
  ): Promise<RuntimeAuthKeeperSession> {
    const options = runtimeAuthKeeperStartupSchema.parse(input);
    const startupTransportStopAt =
      performance.now() + options.timing.contextMs + 10_000;
    const active = () => {
      if (
        !ownerIsLive() ||
        !Number.isFinite(performance.now()) ||
        performance.now() >= startupTransportStopAt
      )
        throw new RuntimeAuthKeeperSessionError();
    };
    if (
      Buffer.byteLength(JSON.stringify(options)) > 16_384 ||
      !isAbsolute(options.workspacePath) ||
      options.identity.profileFingerprint !== null
    )
      throw new RuntimeAuthKeeperSessionError();
    const now = Date.now();
    const leasePin = internalProviderAuthKeeperLeasePinSchema.parse({
      version: 1,
      attemptPinHash: options.attemptPinHash,
      leaseId: randomUUID(),
      keeperIncarnation: randomUUID(),
      anchorIncarnation: randomUUID(),
      workerIncarnation: randomUUID(),
    });
    const lease = runtimeAuthKeeperLeaseSchema.parse({
      protocolVersion: 2,
      leaseId: leasePin.leaseId,
      keeperIncarnation: leasePin.keeperIncarnation,
      anchorIncarnation: leasePin.anchorIncarnation,
      workerIncarnation: leasePin.workerIncarnation,
      identity: options.identity,
      attemptPin: options.attemptPin,
      attemptPinHash: options.attemptPinHash,
      leasePin,
      leasePinHash: sha(
        internalProviderAuthKeeperHashInput(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
          leasePin,
        ),
      ),
      binding: null,
      endpointId: randomUUID(),
      capability: randomBytes(32).toString("hex"),
      phase: "prepared",
      terminalProofId: null,
      createdAt: now,
      updatedAt: now,
    });
    if (
      options.attemptPinHash !==
      sha(
        internalProviderAuthKeeperHashInput(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
          options.attemptPin,
        ),
      )
    )
      throw new RuntimeAuthKeeperSessionError();
    active();
    const root = await durableBootstrap(options.inventoryRoot);
    active();
    let session: RuntimeAuthKeeperSession | null = null;
    const writer = await RuntimeAuthKeeperLeaseWriter.reserve(root, lease, {
      renewalAuthority: options.renewalAuthority,
      isCurrent: () =>
        ownerIsLive() && (session === null || session.ownerOkay()),
    });
    session = new RuntimeAuthKeeperSession(
      lease,
      writer,
      ownerIsLive,
      startupTransportStopAt,
      onReleased,
    );
    const current = session;
    capture(current);
    current.#control = await listenRuntimeAuthKeeperControl({
      socketRoot: options.socketRoot,
      endpointId: lease.endpointId,
      handle: (request) => current.handleControl(request),
      onResourceAckFlushed: () => {
        void current.releaseResources();
      },
    });
    try {
      active();
      current.startupTransportRemaining();
      if (!current.ownerOkay()) throw new RuntimeAuthKeeperSessionError();
      await writer.assertCurrent();
      current.#group = RuntimeAuthKeeperGroup.create({
        writer,
        anchorEntryArgs: options.anchorEntryArgs,
        workerArgs: options.workerArgs,
        workspacePath: options.workspacePath,
        env: options.env,
        timing: options.timing,
        workerArtifactDigest: options.workerArtifactDigest,
        onFrame: (line) => {
          void current.receive(line);
        },
      });
      const ready = await current.#group.ready();
      const contextStopAt =
        performance.now() + Math.max(0, ready.contextDeadlineAt - Date.now());
      const contextRemaining = () => {
        const remaining = Math.min(
          current.startupTransportRemaining(),
          contextStopAt - performance.now(),
          ready.contextDeadlineAt - Date.now(),
        );
        if (!Number.isFinite(remaining) || remaining <= 0)
          throw new RuntimeAuthKeeperSessionError();
        return remaining;
      };
      current.startupTransportRemaining();
      if (!current.ownerOkay() || current.#control === null)
        throw new RuntimeAuthKeeperSessionError();
      await writer.assertCurrent();
      const spawnFence = internalProviderAuthKeeperSpawnFenceSchema.parse({
        version: 2,
        kind: "spawn-admitted",
        attemptPinHash: lease.attemptPinHash,
        leasePinHash: lease.leasePinHash,
        keeperIncarnation: lease.keeperIncarnation,
        anchorIncarnation: lease.anchorIncarnation,
        workerIncarnation: lease.workerIncarnation,
        workerReadyAdmissionNonceDigest: sha(ready.workerReady.nonce),
      });
      current.#readySpawnFence = spawnFence;
      const fixed =
        await internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord({
          directory: writer.effectDirectory(),
          record: spawnFence,
          capability: lease.capability,
          stopAt:
            performance.now() +
            Math.min(5000, current.startupTransportRemaining()),
        });
      if (
        !fixed.installed ||
        "payload" in fixed.record ||
        !isDeepStrictEqual(fixed.record, spawnFence)
      )
        throw new RuntimeAuthKeeperSessionError();
      current.startupTransportRemaining();
      await writer.assertCurrent();
      if (!current.ownerOkay()) throw new RuntimeAuthKeeperSessionError();
      await current.#group.permitEffects({
        protocolVersion: 2,
        kind: "permit-effects",
        leasePin,
        leasePinHash: lease.leasePinHash,
        attemptPinHash: lease.attemptPinHash,
        nonce: ready.workerReady.nonce,
        winnerCommitDigest: sha(
          internalProviderAuthKeeperHashInput(
            INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.spawnFence,
            fixed.record,
          ),
        ),
        timing: options.timing,
        contextDeadlineAt: ready.contextDeadlineAt,
        deadlineAt: options.attemptPin.deadlineAt,
      });
      const initialized = initializeResultSchema.parse(
        await current.request(
          "initialize",
          {
            protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
            client: { name: "bb-auth-keeper", version: "2" },
          },
          contextRemaining(),
        ),
      );
      if (
        !current.ownerOkay() ||
        initialized.protocolVersion !== PROVIDER_BRIDGE_PROTOCOL_VERSION
      )
        throw new RuntimeAuthKeeperSessionError();
      const context = providerProfileSignInContextResultSchema.parse(
        await current.request(
          "provider/account/profiles/sign-in/context",
          {
            providerId: "codex",
            profileId: options.identity.profileId,
            ...(options.attemptPin.operation
              ? { operation: options.attemptPin.operation }
              : {}),
          },
          contextRemaining(),
        ),
      );
      if (!current.ownerOkay()) throw new RuntimeAuthKeeperSessionError();
      const next = runtimeAuthKeeperLeaseSchema.parse({
        ...current.#lease,
        identity: {
          ...current.#lease.identity,
          profileFingerprint: context.profileFingerprint,
        },
        updatedAt: Math.max(current.clock(), current.#lease.updatedAt),
      });
      current.reserveLogical(next);
      await current.persist(next);
      if (!current.ownerOkay()) throw new RuntimeAuthKeeperSessionError();
      current.#context = context;
    } catch {
      await current.retirePhysical();
    }
    return current;
  }
  discovery(): RuntimeAuthKeeperDiscovery {
    return this.writer.snapshot();
  }
  context(): z.infer<typeof providerProfileSignInContextResultSchema> {
    if (
      !this.ownerOkay() ||
      this.#context === null ||
      this.#lease.phase !== "prepared"
    )
      throw new RuntimeAuthKeeperSessionError();
    return { ...this.#context };
  }
  async bind(input: RuntimeAuthKeeperRunBinding): Promise<{
    bound: true;
    bindingAck: InternalProviderAuthKeeperBindingAck;
  }> {
    const binding = runtimeAuthKeeperRunBindingSchema.parse(input);
    const context = this.#context;
    const group = this.#group;
    const attempt = this.#lease.attemptPin;
    if (
      !this.ownerOkay() ||
      group === null ||
      context === null ||
      binding.bridgeEpoch !== context.bridgeEpoch ||
      binding.deadlineAt <= this.clock() ||
      binding.ownerServerEpoch !== attempt.originalOwnerServerEpoch ||
      binding.runId !== attempt.runId ||
      binding.generation !== attempt.generation ||
      binding.deadlineAt !== attempt.deadlineAt
    )
      throw new RuntimeAuthKeeperSessionError();
    if (this.#lease.binding !== null) {
      if (!isDeepStrictEqual(binding, this.#lease.binding))
        throw new RuntimeAuthKeeperSessionError();
    } else {
      if (this.#lease.phase !== "prepared")
        throw new RuntimeAuthKeeperSessionError();
      const next = runtimeAuthKeeperLeaseSchema.parse({
        ...this.#lease,
        binding,
        phase: "bound",
        updatedAt: Math.max(this.clock(), this.#lease.updatedAt),
      });
      this.reserveLogical(next);
      await this.persist(next);
    }
    if (!this.ownerOkay() || this.#lease.phase !== "bound")
      throw new RuntimeAuthKeeperSessionError();
    const ack = await group.bindDeadline(binding, this.admission());
    if (!this.ownerOkay() || this.#lease.phase !== "bound")
      throw new RuntimeAuthKeeperSessionError();
    this.#bindingAck = {
      attemptPinHash: this.#lease.attemptPinHash,
      leasePinHash: this.#lease.leasePinHash,
      ack,
    };
    return { bound: true, bindingAck: this.#bindingAck };
  }
  private admission() {
    const binding = this.#lease.binding;
    const fp = this.#lease.identity.profileFingerprint;
    if (binding === null || fp === null)
      throw new RuntimeAuthKeeperSessionError();
    return {
      ...(this.#lease.attemptPin.operation
        ? { operation: this.#lease.attemptPin.operation }
        : {}),
      hostId: this.#lease.identity.hostId,
      hostSessionId: this.#lease.identity.originalHostSessionId,
      providerId: "codex" as const,
      profileId: this.#lease.identity.profileId,
      profileFingerprint: fp,
      runId: binding.runId,
      generation: binding.generation,
      bridgeEpoch: binding.bridgeEpoch,
      deadlineAt: binding.deadlineAt,
    };
  }
  async operate(operation: "start" | "status" | "cancel"): Promise<{
    view: z.infer<typeof providerProfileSignInViewSchema>;
    retirementEvidence: NativeEvidence | null;
  }> {
    if (!this.#ownerConnected || !this.ownerIsLive())
      throw new RuntimeAuthKeeperSessionError();
    if (this.#terminal !== null && this.#evidence !== null)
      return {
        view: { ...this.#terminal },
        retirementEvidence: { ...this.#evidence },
      };
    if (!this.ownerOkay() || this.#bindingAck === null)
      throw new RuntimeAuthKeeperSessionError();
    const view = providerProfileSignInViewSchema.parse(
      await this.request(
        "provider/account/profiles/sign-in/" + operation,
        this.admission(),
        operation === "cancel" ? 10000 : 5000,
      ),
    );
    if (!this.#ownerConnected || !this.ownerIsLive())
      throw new RuntimeAuthKeeperSessionError();
    return { view, retirementEvidence: this.#evidence };
  }
  ownerDisconnected(): void {
    this.#ownerConnected = false;
    this.#group?.fence();
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject();
    }
    this.#pending.clear();
    void this.retirePhysical();
  }
  private startupTransportRemaining(): number {
    const remaining = this.startupTransportStopAt - performance.now();
    if (!Number.isFinite(remaining) || remaining <= 0 || !this.ownerOkay())
      throw new RuntimeAuthKeeperSessionError();
    return remaining;
  }
  private request(
    method: string,
    params: object,
    timeoutMs = 5000,
  ): Promise<unknown> {
    if (
      !this.ownerOkay() ||
      this.#group === null ||
      this.#pending.size >= 256 ||
      !Number.isSafeInteger(this.#nextId)
    )
      return Promise.reject(new RuntimeAuthKeeperSessionError());
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const fail = () => {
        const held = this.#pending.get(id);
        if (held !== undefined) clearTimeout(held.timer);
        this.#pending.delete(id);
        reject(new RuntimeAuthKeeperSessionError());
      };
      const timer = setTimeout(fail, timeoutMs);
      this.#pending.set(id, { method, resolve, reject: fail, timer });
      try {
        this.#group?.writeLine(
          JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        );
      } catch {
        fail();
      }
    });
  }
  private async receive(line: string): Promise<void> {
    const frame = parseAuthObject(line);
    if (frame === null || typeof frame.id !== "number") return;
    const pending = this.#pending.get(frame.id);
    if (pending === undefined) return;
    this.#pending.delete(frame.id);
    clearTimeout(pending.timer);
    if (
      !this.ownerOkay() ||
      !Object.hasOwn(frame, "result") ||
      Object.hasOwn(frame, "error")
    ) {
      pending.reject();
      return;
    }
    if (
      pending.method === "initialize" ||
      pending.method.endsWith("/context")
    ) {
      pending.resolve(frame.result);
      return;
    }
    try {
      const result = providerProfileSignInViewSchema.parse(frame.result);
      const binding = this.#lease.binding;
      if (
        binding === null ||
        result.runId !== binding.runId ||
        result.generation !== binding.generation ||
        result.bridgeEpoch !== binding.bridgeEpoch ||
        result.deadlineAt !== binding.deadlineAt ||
        result.profileId !== this.#lease.identity.profileId ||
        result.operation !== this.#lease.attemptPin.operation ||
        (result.state === "logged_out" &&
          this.#lease.attemptPin.operation !== "logout")
      )
        throw new RuntimeAuthKeeperSessionError();
      if (result.quiescent) {
        const proof = await this.retirePhysical();
        if (proof.kind !== "confirmed")
          throw new RuntimeAuthKeeperSessionError();
        this.#terminal = result;
      }
      if (!this.#ownerConnected || !this.ownerIsLive())
        throw new RuntimeAuthKeeperSessionError();
      pending.resolve(result);
    } catch {
      pending.reject();
    }
  }
  private retirePhysical(): Promise<Retirement> {
    this.#retirementRequested = true;
    this.#group?.fence();
    if (this.#retiring !== null) return this.#retiring;
    const pending = this.doRetire();
    this.#retiring = pending;
    void pending.then((result) => {
      if (result.kind === "uncertain" && this.#retiring === pending)
        this.#retiring = null;
    });
    return pending;
  }
  private async doRetire(): Promise<Retirement> {
    if (this.#evidence !== null)
      return { kind: "confirmed", evidence: this.#evidence };
    const group = this.#group;
    if (group === null) return { kind: "uncertain" };
    const physical = group.retire();
    const next = runtimeAuthKeeperLeaseSchema.parse({
      ...this.#lease,
      phase: "retiring",
      updatedAt: Math.max(Date.now(), this.#lease.updatedAt),
    });
    this.reserveLogical(next);
    const journal = this.persist(next).catch(() => {
      this.#journalFailed = true;
    });
    let proof: RuntimeAuthKeeperGroupRetirement;
    try {
      proof = await physical;
    } catch {
      return { kind: "uncertain" };
    }
    await journal;
    if (
      proof.kind !== "confirmed" ||
      this.#readySpawnFence === null ||
      this.#journalFailed ||
      proof.leaseId !== this.#lease.leaseId ||
      proof.anchorIncarnation !== this.#lease.anchorIncarnation ||
      proof.workerIncarnation !== this.#lease.workerIncarnation
    )
      return { kind: "uncertain" };
    try {
      await internal_DO_NOT_USE_runtimeAuthKeeperReadOwnedSpawnFence({
        directory: this.writer.effectDirectory(),
        expected: this.#readySpawnFence,
        capability: this.#lease.capability,
        stopAt: performance.now() + 5000,
      });
      const evidence =
        internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse({
          kind: "native-retired",
          leaseId: this.#lease.leaseId,
          keeperIncarnation: this.#lease.keeperIncarnation,
          anchorIncarnation: this.#lease.anchorIncarnation,
          workerIncarnation: this.#lease.workerIncarnation,
          attemptPinHash: this.#lease.attemptPinHash,
          binding: this.#lease.binding,
          terminalProofId: proof.proofId,
          retiredAt: this.clock(),
          source: "owner-ipc",
          cleanupGrantId: null,
          cleanupAuthorityDigest: null,
        });
      await this.writer.persistNativeRetirementEvidence(evidence);
      const retired = runtimeAuthKeeperLeaseSchema.parse({
        ...this.#lease,
        phase: "retired",
        terminalProofId: evidence.terminalProofId,
        updatedAt: Math.max(evidence.retiredAt, this.#lease.updatedAt),
      });
      this.reserveLogical(retired);
      await this.persist(retired);
      this.#evidence = evidence;
      return { kind: "confirmed", evidence };
    } catch {
      return { kind: "uncertain" };
    }
  }
  private async handleControl(
    request: RuntimeAuthKeeperControlRequest,
  ): Promise<RuntimeAuthKeeperControlResponse> {
    if (request.op === "challenge") return this.#auth.challenge(request);
    if (request.op === "ack-retirement-cas") {
      const cas = this.#auth.authenticateResourceAcknowledgement(request);
      await this.acknowledgeRetirement(cas);
      return {
        protocolVersion: 2,
        op: "ack-retirement-cas",
        acknowledged: true,
      };
    }
    const grant = this.#auth.authenticateRetirementRequest(request);
    this.ownerDisconnected();
    const proof = await this.retirePhysical();
    if (proof.kind !== "confirmed" || proof.evidence.kind !== "native-retired")
      return { protocolVersion: 2, op: "retire", outcome: "uncertain" };
    const evidence =
      internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse({
        ...proof.evidence,
        source: "cleanup-uds",
        cleanupGrantId: grant.grantId,
        cleanupAuthorityDigest: sha(
          internalProviderAuthKeeperHashInput(
            INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.cleanupAuthority,
            grant,
          ),
        ),
      });
    const payload = {
      protocolVersion: 2 as const,
      evidence,
      challengeNonce: request.authorization.nonce,
    };
    return {
      protocolVersion: 2,
      op: "retire",
      outcome: "confirmed",
      receipt: {
        ...payload,
        mac: internal_DO_NOT_USE_runtimeAuthKeeperMac(
          this.#lease.capability,
          "server-retirement-receipt",
          { receipt: payload, grant },
        ),
      },
    };
  }
  retireOwner(): Promise<Retirement> {
    if (!this.ownerIsLive()) return Promise.resolve({ kind: "uncertain" });
    this.ownerDisconnected();
    return this.retirePhysical();
  }
  async acknowledgeRetirement(
    input: InternalProviderAuthKeeperServerRetirementCas,
  ): Promise<{ acknowledged: true }> {
    const cas =
      internalProviderAuthKeeperServerRetirementCasSchema.parse(input);
    if (
      cas.attemptPinHash !== this.#lease.attemptPinHash ||
      cas.leasePinHash !== this.#lease.leasePinHash
    )
      throw new RuntimeAuthKeeperSessionError();
    if (cas.proofRef.kind === "native-retired") {
      if (
        this.#evidence === null ||
        cas.proofRef.id !== this.#evidence.terminalProofId ||
        cas.evidenceDigest !==
          sha(internalProviderAuthKeeperProofFactHashInput(this.#evidence))
      )
        throw new RuntimeAuthKeeperSessionError();
    } else {
      const decision =
        await internal_DO_NOT_USE_runtimeAuthKeeperReadNoCreateDecision({
          directory: this.writer.effectDirectory(),
          capability: this.#lease.capability,
          attemptPinHash: this.#lease.attemptPinHash,
          leasePinHash: this.#lease.leasePinHash,
          stopAt: performance.now() + 5000,
        });
      if (
        cas.proofRef.id !== decision.fenceDecisionId ||
        cas.evidenceDigest !==
          sha(
            internalProviderAuthKeeperHashInput(
              INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.proofFact,
              { kind: "no-created", decision },
            ),
          )
      )
        throw new RuntimeAuthKeeperSessionError();
    }
    this.#releaseAuthorized = true;
    return { acknowledged: true };
  }
  async releaseResources(): Promise<void> {
    if (!this.#releaseAuthorized || this.#released) return;
    this.#released = true;
    this.ownerDisconnected();
    await this.retirePhysical();
    await this.#control?.close();
    this.onReleased();
  }
  async assertDurable(): Promise<void> {
    if (!this.ownerOkay()) return;
    try {
      await this.writer.assertCurrent();
    } catch (error) {
      if (error instanceof RuntimeAuthKeeperOwnerIneligibleError) return;
      this.#journalFailed = true;
      this.ownerDisconnected();
      await this.retirePhysical();
      throw new RuntimeAuthKeeperSessionError();
    }
  }
  async close(): Promise<void> {
    this.ownerDisconnected();
    await this.retirePhysical();
    await this.#control?.close();
  }
}
