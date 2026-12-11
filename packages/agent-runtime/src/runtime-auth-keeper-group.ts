// oxlint-disable-next-line no-restricted-imports, bb/no-raw-child-process -- Durable anchor owns its process group and retirement; host launch helpers reintroduce shell PATH/proxy into its exact admitted environment.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import {
  internalProviderAuthKeeperPrivateWorkerPermitSchema,
  internalProviderAuthKeeperPrivateWorkerReadySchema,
  type InternalProviderAuthKeeperPrivateWorkerPermit,
  type InternalProviderAuthKeeperPrivateWorkerReady,
  type InternalProviderAuthKeeperBindingAck,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  parseAuthObject,
  readBoundedLines,
} from "@bb/provider-bridge-protocol/bridge-kit";

import { RuntimeAuthKeeperLeaseWriter } from "./runtime-auth-keeper-inventory.js";
import { providerProfileSignInAdmissionSchema } from "@bb/provider-bridge-protocol";

const spawnedWriters = new WeakSet<RuntimeAuthKeeperLeaseWriter>();
import {
  hashRuntimeAuthKeeperAdmission,
  hashRuntimeAuthKeeperSpawnPermit,
  runtimeAuthKeeperAnchorBindSchema,
  runtimeAuthKeeperAnchorConfigSchema,
  runtimeAuthKeeperAnchorMessageSchema,
} from "./runtime-auth-keeper-anchor-policy.js";
import {
  RuntimeAuthKeeperDeadline,
  runtimeAuthKeeperTimingSchema,
} from "./runtime-auth-keeper-deadline.js";
import {
  runtimeAuthKeeperRunBindingSchema,
  type RuntimeAuthKeeperRunBinding,
} from "./runtime-auth-keeper-protocol.js";
export class RuntimeAuthKeeperGroupError extends Error {
  constructor() {
    super("Auth keeper group is unavailable");
    this.name = "RuntimeAuthKeeperGroupError";
  }
}
export type RuntimeAuthKeeperGroupRetirement =
  | {
      kind: "confirmed";
      leaseId: string;
      proofId: string;
      anchorIncarnation: string;
      workerIncarnation: string;
    }
  | { kind: "uncertain" };
function groupAbsent(child: ChildProcess): boolean {
  if (child.pid === undefined) return false;
  try {
    process.kill(-child.pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
}
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
export class RuntimeAuthKeeperGroup {
  private startup: Promise<void> = Promise.resolve();
  private readiness: {
    workerReady: InternalProviderAuthKeeperPrivateWorkerReady;
    contextDeadlineAt: number;
  } | null = null;
  private permitted = false;
  private permitAttempted = false;
  private pendingPermit: { resolve(): void; reject(): void } | null = null;
  private fenced = false;
  private anchorExited = false;
  private workerExited = false;
  private anchorRetiring = false;
  private initialized = false;
  private started = false;
  private anchorReady = false;
  private binding: z.infer<typeof runtimeAuthKeeperAnchorBindSchema> | null =
    null;
  private bindAcknowledged = false;
  private deadline: RuntimeAuthKeeperDeadline | null = null;
  private pendingBind: { resolve(): void; reject(): void } | null = null;
  private retirement: Promise<RuntimeAuthKeeperGroupRetirement> | null = null;
  private constructor(
    private readonly child: ReturnType<typeof spawn>,
    private readonly writer: RuntimeAuthKeeperLeaseWriter,
    readonly anchorIncarnation: string,
    readonly workerIncarnation: string,
    private readonly timing: z.infer<typeof runtimeAuthKeeperTimingSchema>,
  ) {}
  static create(options: {
    writer: RuntimeAuthKeeperLeaseWriter;
    anchorEntryArgs: readonly string[];
    workerArgs: readonly string[];
    workspacePath: string;
    env: Readonly<NodeJS.ProcessEnv>;
    timing: z.infer<typeof runtimeAuthKeeperTimingSchema>;
    workerArtifactDigest: string;
    onFrame(line: string): void;
  }): RuntimeAuthKeeperGroup {
    if (process.platform === "win32") throw new RuntimeAuthKeeperGroupError();
    options.writer.assertOriginalOwnerEligibility();
    const lease = options.writer.snapshot();
    if (
      lease.phase !== "prepared" ||
      lease.binding !== null ||
      spawnedWriters.has(options.writer)
    )
      throw new RuntimeAuthKeeperGroupError();
    const config = runtimeAuthKeeperAnchorConfigSchema.parse({
      kind: "initialize",
      leaseId: lease.leaseId,
      identity: lease.identity,
      anchorIncarnation: lease.anchorIncarnation,
      workerIncarnation: lease.workerIncarnation,
      workerArgs: [...options.workerArgs],
      workspacePath: options.workspacePath,
      timing: options.timing,
      attemptPin: lease.attemptPin,
      leasePin: lease.leasePin,
      leasePinHash: lease.leasePinHash,
      artifactDigest: options.workerArtifactDigest,
    });
    if (
      Buffer.byteLength(JSON.stringify(config)) > 16_384 ||
      options.anchorEntryArgs.length === 0 ||
      options.anchorEntryArgs.length > 64
    )
      throw new RuntimeAuthKeeperGroupError();
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(options.env))
      if (
        ![
          "NODE_OPTIONS",
          "NODE_CHANNEL_FD",
          "NODE_CHANNEL_SERIALIZATION_MODE",
        ].includes(key.toUpperCase())
      )
        env[key] = value;
    env.NODE_OPTIONS = "";
    spawnedWriters.add(options.writer);
    const child = spawn(process.execPath, [...options.anchorEntryArgs], {
      cwd: options.workspacePath,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe", "ipc"],
    });
    const group = new RuntimeAuthKeeperGroup(
      child,
      options.writer,
      config.anchorIncarnation,
      config.workerIncarnation,
      config.timing,
    );
    child.once("exit", () => {
      group.anchorExited = true;
      group.fence();
    });
    child.once("disconnect", () => group.fence());
    child.once("error", () => group.fence());
    child.stdin?.on("error", () => {
      group.fence();
    });
    child.stderr?.on("data", () => undefined);
    if (child.stdout === null) {
      group.startup = Promise.reject(new RuntimeAuthKeeperGroupError());
      child.on("error", () => {
        group.fence();
      });
      return group;
    }
    readBoundedLines({
      input: child.stdout,
      maxLineBytes: 16_384,
      onLine: (line) => {
        if (Buffer.byteLength(line) > 16_384) {
          group.fence();
          void group.retire();
          return;
        }
        if (group.fenced) return;
        if (!group.permitted) {
          group.fence();
          void group.retire();
          return;
        }
        try {
          options.onFrame(line);
        } catch {
          group.fence();
        }
      },
      onOverflow: () => {
        group.fence();
        void group.retire();
      },
    });
    let failStartup: (error: RuntimeAuthKeeperGroupError) => void = () =>
      undefined;
    const ready = new Promise<void>((resolve, reject) => {
      failStartup = reject;
      const timer = setTimeout(
        () => reject(new RuntimeAuthKeeperGroupError()),
        5_000,
      );
      child.on("message", (input: unknown) => {
        const parsed = runtimeAuthKeeperAnchorMessageSchema.safeParse(input);
        if (!parsed.success || parsed.data.kind === "failed") {
          group.fence();
          void group.retire();
          clearTimeout(timer);
          reject(new RuntimeAuthKeeperGroupError());
          return;
        }
        if (
          parsed.data.leaseId !== config.leaseId ||
          parsed.data.anchorIncarnation !== config.anchorIncarnation ||
          parsed.data.workerIncarnation !== config.workerIncarnation
        ) {
          group.fence();
          void group.retire();
          clearTimeout(timer);
          reject(new RuntimeAuthKeeperGroupError());
          return;
        }
        if (parsed.data.kind === "effects-permitted") {
          if (
            group.pendingPermit === null ||
            group.readiness === null ||
            parsed.data.nonce !== group.readiness.workerReady.nonce ||
            group.fenced
          ) {
            group.fence();
            void group.retire();
            return;
          }
          group.permitted = true;
          group.pendingPermit.resolve();
          return;
        }
        if (parsed.data.kind === "bound-deadline") {
          group.receiveBindAcknowledgement(parsed.data);
          return;
        }
        if (parsed.data.kind === "retirement-started") {
          group.anchorRetiring = true;
          group.fence();
          clearTimeout(timer);
          reject(new RuntimeAuthKeeperGroupError());
          return;
        }
        if (parsed.data.kind === "worker-exited") {
          group.workerExited = true;
          group.fence();
          clearTimeout(timer);
          reject(new RuntimeAuthKeeperGroupError());
          return;
        }
        if (group.fenced || parsed.data.kind !== "ready") return;
        const workerReady =
          internalProviderAuthKeeperPrivateWorkerReadySchema.parse(
            parsed.data.workerReady,
          );
        if (
          group.anchorReady ||
          workerReady.leaseId !== lease.leaseId ||
          workerReady.keeperIncarnation !== lease.keeperIncarnation ||
          workerReady.anchorIncarnation !== lease.anchorIncarnation ||
          workerReady.workerIncarnation !== lease.workerIncarnation ||
          workerReady.leasePinHash !== lease.leasePinHash ||
          workerReady.attemptPinHash !== lease.attemptPinHash ||
          parsed.data.contextDeadlineAt <= Date.now()
        ) {
          group.fence();
          void group.retire();
          reject(new RuntimeAuthKeeperGroupError());
          return;
        }
        group.readiness = Object.freeze({
          workerReady: Object.freeze(workerReady),
          contextDeadlineAt: parsed.data.contextDeadlineAt,
        });
        group.anchorReady = true;
        clearTimeout(timer);
        resolve();
      });
      child.once("error", () => {
        clearTimeout(timer);
        reject(new RuntimeAuthKeeperGroupError());
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new RuntimeAuthKeeperGroupError());
      });
    });
    group.startup = ready;
    void ready.catch(() => {
      group.fence();
      void group.retire();
    });
    try {
      child.send(config, (error) => {
        if (error !== null) failStartup(new RuntimeAuthKeeperGroupError());
      });
    } catch {
      failStartup(new RuntimeAuthKeeperGroupError());
    }
    return group;
  }
  async ready(): Promise<{
    workerReady: InternalProviderAuthKeeperPrivateWorkerReady;
    contextDeadlineAt: number;
  }> {
    await this.startup;
    if (
      this.fenced ||
      this.anchorExited ||
      this.workerExited ||
      this.readiness === null ||
      Date.now() >= this.readiness.contextDeadlineAt
    )
      throw new RuntimeAuthKeeperGroupError();
    return this.readiness;
  }
  static async spawn(
    options: Parameters<typeof RuntimeAuthKeeperGroup.create>[0],
  ): Promise<RuntimeAuthKeeperGroup> {
    const group = RuntimeAuthKeeperGroup.create(options);
    try {
      await group.ready();
      return group;
    } catch {
      await group.retire();
      throw new RuntimeAuthKeeperGroupError();
    }
  }
  fence(): void {
    this.fenced = true;
    this.bindAcknowledged = false;
    this.pendingBind?.reject();
    this.pendingPermit?.reject();
  }
  private receiveBindAcknowledgement(
    message: Extract<
      z.infer<typeof runtimeAuthKeeperAnchorMessageSchema>,
      { kind: "bound-deadline" }
    >,
  ): void {
    const pending = this.pendingBind;
    const binding = this.binding;
    if (pending === null || binding === null || this.fenced) return;
    if (
      message.digest !== binding.digest ||
      message.deadlineAt !== binding.binding.deadlineAt
    ) {
      this.fence();
      void this.retire();
      return;
    }
    try {
      if (this.deadline === null) throw new RuntimeAuthKeeperGroupError();
      this.deadline.assertStartAllowed();
      this.bindAcknowledged = true;
      pending.resolve();
    } catch {
      this.fence();
      void this.retire();
    }
  }
  bindDeadline(
    input: RuntimeAuthKeeperRunBinding,
    nativeAdmission: z.infer<typeof providerProfileSignInAdmissionSchema>,
  ): Promise<InternalProviderAuthKeeperBindingAck["ack"]> {
    try {
      if (
        this.fenced ||
        !this.anchorReady ||
        !this.permitted ||
        this.anchorExited ||
        this.workerExited ||
        this.pendingBind !== null
      )
        throw new RuntimeAuthKeeperGroupError();
      const binding = runtimeAuthKeeperRunBindingSchema.parse(input);
      const lease = this.writer.snapshot();
      if (
        lease.phase !== "bound" ||
        lease.binding === null ||
        lease.identity.profileFingerprint === null
      )
        throw new RuntimeAuthKeeperGroupError();
      const admission =
        providerProfileSignInAdmissionSchema.parse(nativeAdmission);
      if (
        admission.hostId !== lease.identity.hostId ||
        admission.hostSessionId !== lease.identity.originalHostSessionId ||
        admission.providerId !== lease.identity.providerId ||
        admission.profileId !== lease.identity.profileId ||
        admission.operation !== lease.attemptPin.operation ||
        admission.profileFingerprint !== lease.identity.profileFingerprint ||
        binding.ownerServerEpoch !==
          lease.attemptPin.originalOwnerServerEpoch ||
        binding.runId !== lease.attemptPin.runId ||
        binding.generation !== lease.attemptPin.generation ||
        binding.deadlineAt !== lease.attemptPin.deadlineAt
      )
        throw new RuntimeAuthKeeperGroupError();
      const message = runtimeAuthKeeperAnchorBindSchema.parse({
        kind: "bind-deadline",
        leaseId: lease.leaseId,
        anchorIncarnation: this.anchorIncarnation,
        workerIncarnation: this.workerIncarnation,
        binding,
        admission,
        digest: hashRuntimeAuthKeeperAdmission(binding, admission),
      });
      if (
        JSON.stringify(binding) !==
          JSON.stringify(
            runtimeAuthKeeperRunBindingSchema.parse(lease.binding),
          ) ||
        Buffer.byteLength(JSON.stringify(message)) > 16_384
      )
        throw new RuntimeAuthKeeperGroupError();
      if (this.binding === null) {
        const deadline = new RuntimeAuthKeeperDeadline(this.timing);
        deadline.bind(message.digest, binding.deadlineAt);
        this.binding = message;
        this.deadline = deadline;
      } else if (!isDeepStrictEqual(message, this.binding))
        throw new RuntimeAuthKeeperGroupError();
      if (this.deadline === null) throw new RuntimeAuthKeeperGroupError();
      this.deadline.assertStartAllowed();
      this.bindAcknowledged = false;
      return new Promise<InternalProviderAuthKeeperBindingAck["ack"]>(
        (resolve, reject) => {
          const finish = (accepted: boolean) => {
            if (this.pendingBind !== pending) return;
            clearTimeout(timer);
            this.pendingBind = null;
            if (accepted)
              resolve(
                Object.freeze({
                  kind: "bound-deadline",
                  leaseId: message.leaseId,
                  anchorIncarnation: message.anchorIncarnation,
                  workerIncarnation: message.workerIncarnation,
                  digest: message.digest,
                  deadlineAt: message.binding.deadlineAt,
                }),
              );
            else {
              this.bindAcknowledged = false;
              this.fence();
              void this.retire();
              reject(new RuntimeAuthKeeperGroupError());
            }
          };
          const pending = {
            resolve: () => finish(true),
            reject: () => finish(false),
          };
          const timer = setTimeout(pending.reject, 5_000);
          this.pendingBind = pending;
          try {
            this.child.send(message, (error) => {
              if (error !== null) pending.reject();
            });
          } catch {
            pending.reject();
          }
        },
      );
    } catch {
      this.fence();
      void this.retire();
      return Promise.reject(new RuntimeAuthKeeperGroupError());
    }
  }
  async permitEffects(
    input: InternalProviderAuthKeeperPrivateWorkerPermit,
  ): Promise<void> {
    try {
      this.writer.assertOriginalOwnerEligibility();
      if (
        this.fenced ||
        this.permitAttempted ||
        this.anchorExited ||
        this.workerExited ||
        this.readiness === null
      )
        throw new RuntimeAuthKeeperGroupError();
      const permit =
        internalProviderAuthKeeperPrivateWorkerPermitSchema.parse(input);
      const lease = this.writer.snapshot();
      const { workerReady, contextDeadlineAt } = this.readiness;
      if (
        lease.phase !== "prepared" ||
        lease.binding !== null ||
        !isDeepStrictEqual(permit.leasePin, lease.leasePin) ||
        permit.attemptPinHash !== lease.attemptPinHash ||
        permit.leasePinHash !== lease.leasePinHash ||
        permit.nonce !== workerReady.nonce ||
        !isDeepStrictEqual(permit.timing, this.timing) ||
        permit.contextDeadlineAt !== contextDeadlineAt ||
        permit.deadlineAt !== lease.attemptPin.deadlineAt ||
        permit.winnerCommitDigest !==
          hashRuntimeAuthKeeperSpawnPermit(workerReady) ||
        Date.now() >= contextDeadlineAt
      )
        throw new RuntimeAuthKeeperGroupError();
      this.permitAttempted = true;
      await new Promise<void>((resolve, reject) => {
        const finish = (accepted: boolean) => {
          if (this.pendingPermit !== pending) return;
          this.pendingPermit = null;
          clearTimeout(timer);
          if (accepted) resolve();
          else reject(new RuntimeAuthKeeperGroupError());
        };
        const pending = {
          resolve: () => finish(true),
          reject: () => finish(false),
        };
        const timer = setTimeout(
          pending.reject,
          Math.max(1, Math.min(5000, contextDeadlineAt - Date.now())),
        );
        this.pendingPermit = pending;
        try {
          this.child.send(
            {
              kind: "permit-worker",
              leaseId: lease.leaseId,
              anchorIncarnation: this.anchorIncarnation,
              workerIncarnation: this.workerIncarnation,
              permit,
            },
            (error) => {
              if (error !== null) pending.reject();
            },
          );
        } catch {
          pending.reject();
        }
      });
      if (this.fenced || !this.permitted)
        throw new RuntimeAuthKeeperGroupError();
    } catch {
      this.fence();
      void this.retire();
      throw new RuntimeAuthKeeperGroupError();
    }
  }
  send(line: string): void {
    this.writeLine(line);
  }

  writeLine(line: string): void {
    if (
      this.fenced ||
      !this.permitted ||
      this.anchorExited ||
      this.workerExited ||
      Buffer.byteLength(line) > 16_384 ||
      line.includes("\n") ||
      this.child.stdin === null
    )
      throw new RuntimeAuthKeeperGroupError();
    const frame = parseAuthObject(line);
    if (
      frame === null ||
      frame.jsonrpc !== "2.0" ||
      !Number.isSafeInteger(frame.id) ||
      typeof frame.id !== "number" ||
      frame.id <= 0
    )
      throw new RuntimeAuthKeeperGroupError();
    const lease = this.writer.snapshot();
    if (frame.method === "initialize") {
      if (this.initialized) throw new RuntimeAuthKeeperGroupError();
      this.initialized = true;
    } else {
      if (!this.initialized || typeof frame.method !== "string")
        throw new RuntimeAuthKeeperGroupError();
      if (frame.method === "provider/account/profiles/sign-in/context") {
        const params = z
          .strictObject({
            providerId: z.literal("codex"),
            profileId: z.literal(lease.identity.profileId),
            operation: lease.attemptPin.operation
              ? z.literal(lease.attemptPin.operation)
              : z.undefined().optional(),
          })
          .safeParse(frame.params);
        if (!params.success || this.started || lease.phase !== "prepared")
          throw new RuntimeAuthKeeperGroupError();
      } else {
        if (
          ![
            "provider/account/profiles/sign-in/start",
            "provider/account/profiles/sign-in/status",
            "provider/account/profiles/sign-in/cancel",
          ].includes(frame.method)
        )
          throw new RuntimeAuthKeeperGroupError();
        const parsed = providerProfileSignInAdmissionSchema.safeParse(
          frame.params,
        );
        const binding = lease.binding;
        if (
          !parsed.success ||
          binding === null ||
          lease.phase !== "bound" ||
          parsed.data.hostId !== lease.identity.hostId ||
          parsed.data.hostSessionId !== lease.identity.originalHostSessionId ||
          parsed.data.profileId !== lease.identity.profileId ||
          parsed.data.operation !== lease.attemptPin.operation ||
          parsed.data.profileFingerprint !==
            lease.identity.profileFingerprint ||
          parsed.data.runId !== binding.runId ||
          parsed.data.generation !== binding.generation ||
          parsed.data.bridgeEpoch !== binding.bridgeEpoch ||
          parsed.data.deadlineAt !== binding.deadlineAt
        )
          throw new RuntimeAuthKeeperGroupError();
        if (frame.method.endsWith("/start")) {
          if (
            this.started ||
            !this.bindAcknowledged ||
            this.binding === null ||
            this.deadline === null ||
            this.binding.digest !==
              hashRuntimeAuthKeeperAdmission(binding, parsed.data)
          )
            throw new RuntimeAuthKeeperGroupError();
          this.deadline.assertStartAllowed();
          this.started = true;
        } else if (!this.started) throw new RuntimeAuthKeeperGroupError();
      }
    }
    this.child.stdin.write(line + "\n");
  }
  retire(): Promise<RuntimeAuthKeeperGroupRetirement> {
    if (this.retirement !== null) return this.retirement;
    this.fence();
    const pending = this.retireOwnedGroup();
    this.retirement = pending;
    void pending.then((result) => {
      if (result.kind === "uncertain" && this.retirement === pending)
        this.retirement = null;
    });
    return pending;
  }
  private async retireOwnedGroup(): Promise<RuntimeAuthKeeperGroupRetirement> {
    if (this.child.connected) {
      try {
        this.child.send({ kind: "retire-owned-group" }, () => undefined);
      } catch {}
    }
    const stopAt = performance.now() + this.timing.cleanupMs + 2_000;
    while (performance.now() < stopAt) {
      if (this.anchorRetiring && this.anchorExited && groupAbsent(this.child))
        return Object.freeze({
          kind: "confirmed",
          leaseId: this.writer.snapshot().leaseId,
          proofId: randomUUID(),
          anchorIncarnation: this.anchorIncarnation,
          workerIncarnation: this.workerIncarnation,
        });
      await delay(50);
    }
    return { kind: "uncertain" };
  }
}
