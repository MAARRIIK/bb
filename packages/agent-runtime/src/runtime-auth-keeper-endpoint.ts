import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperLeasePinSchema,
  internalProviderAuthKeeperCurrentAuthoritySchema,
  internalProviderAuthKeeperNoCreatedEvidenceSchema,
  internalProviderAuthKeeperNoCreateFencePayloadSchema,
  internalProviderAuthKeeperHashInput,
  type InternalProviderAuthKeeperAttemptPin,
  type InternalProviderAuthKeeperLeasePin,
  type InternalProviderAuthKeeperCurrentAuthority,
  type InternalProviderAuthKeeperServerRetirementCas,
  type InternalProviderAuthKeeperRetirementEvidence,
  type InternalProviderAuthKeeperBindingObservation,
} from "@bb/domain/internal-provider-auth-keeper";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, realpath } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import { readBoundedLines } from "@bb/provider-bridge-protocol/bridge-kit";
import { RuntimeAuthKeeperCleanupChallenge } from "./runtime-auth-keeper-auth.js";
import {
  internal_DO_NOT_USE_runtimeAuthKeeperReadLeaseByPins,
  internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate,
  internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord,
  internal_DO_NOT_USE_runtimeAuthKeeperReadNoCreateDecision,
  type RuntimeAuthKeeperDiscovery,
} from "./runtime-auth-keeper-inventory.js";
import {
  RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES,
  runtimeAuthKeeperControlRequestSchema,
  runtimeAuthKeeperControlResponseSchema,
  runtimeAuthKeeperLeaseSchema,
  runtimeAuthKeeperCleanupGrantSchema,
  type RuntimeAuthKeeperCleanupGrant,
  type RuntimeAuthKeeperControlRequest,
  type RuntimeAuthKeeperControlResponse,
  type RuntimeAuthKeeperLease,
} from "./runtime-auth-keeper-protocol.js";

const CONTROL_TIMEOUT_MS = 15_000;

export class RuntimeAuthKeeperEndpointError extends Error {
  constructor() {
    super("Auth keeper control is unavailable");
    this.name = "RuntimeAuthKeeperEndpointError";
  }
}
function owned(stat: { uid: number; mode: number; isSymbolicLink(): boolean }): boolean {
  return (
    process.getuid !== undefined &&
    stat.uid === process.getuid() &&
    (stat.mode & 0o077) === 0 &&
    !stat.isSymbolicLink()
  );
}
async function socketPath(root: string, endpointId: string, create: boolean): Promise<string> {
  if (!isAbsolute(root) || process.platform === "win32" || !/^[a-f0-9-]{36}$/u.test(endpointId))
    throw new RuntimeAuthKeeperEndpointError();
  if (create) {
    try {
      await mkdir(root, { mode: 0o700 });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
  }
  const stat = await lstat(root);
  if (!owned(stat) || !stat.isDirectory()) throw new RuntimeAuthKeeperEndpointError();
  const path = join(await realpath(root), endpointId + ".sock");
  if (Buffer.byteLength(path) >= 100) throw new RuntimeAuthKeeperEndpointError();
  return path;
}
function writeControl(
  socket: Socket,
  value: RuntimeAuthKeeperControlResponse | RuntimeAuthKeeperControlRequest,
): void {
  const line = JSON.stringify(value);
  if (Buffer.byteLength(line) > RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES)
    throw new RuntimeAuthKeeperEndpointError();
  socket.write(line + "\n");
}
export async function listenRuntimeAuthKeeperControl(options: {
  socketRoot: string;
  endpointId: string;
  onResourceAckFlushed?(): void;
  handle(request: RuntimeAuthKeeperControlRequest): Promise<RuntimeAuthKeeperControlResponse>;
}): Promise<{ close(): Promise<void> }> {
  const path = await socketPath(options.socketRoot, options.endpointId, true);
  const sockets = new Set<Socket>();
  let inFlight = 0;
  const server = createServer((socket) => {
    if (sockets.size >= 32) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    const lifetime = setTimeout(() => socket.destroy(), CONTROL_TIMEOUT_MS);
    socket.setTimeout(CONTROL_TIMEOUT_MS, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      clearTimeout(lifetime);
      sockets.delete(socket);
    });
    let nonce: string | null = null;
    let finished = false;
    let receivedFrames = 0;
    let queued: Promise<void> = Promise.resolve();
    readBoundedLines({
      input: socket,
      maxLineBytes: RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES,
      onOverflow: () => socket.destroy(),
      onLine: (line) => {
        receivedFrames += 1;
        if (receivedFrames > 2 || Buffer.byteLength(line) > RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES) {
          socket.destroy();
          return;
        }
        queued = queued
          .then(async () => {
            if (finished || socket.destroyed) throw new RuntimeAuthKeeperEndpointError();
            const raw: unknown = JSON.parse(line);
            const request = runtimeAuthKeeperControlRequestSchema.parse(raw);
            if (request.op === "challenge") {
              if (nonce !== null) throw new RuntimeAuthKeeperEndpointError();
              nonce = request.nonce;
            } else {
              if (nonce === null || request.authorization.nonce !== nonce)
                throw new RuntimeAuthKeeperEndpointError();
              finished = true;
            }
            if (inFlight >= 32) throw new RuntimeAuthKeeperEndpointError();
            inFlight += 1;
            let response: RuntimeAuthKeeperControlResponse;
            try {
              response = runtimeAuthKeeperControlResponseSchema.parse(
                await options.handle(request),
              );
            } finally {
              inFlight -= 1;
            }
            if (
              request.op === "ack-retirement-cas" &&
              response.op === "ack-retirement-cas" &&
              response.acknowledged
            ) {
              socket.end(JSON.stringify(response) + "\n", () => options.onResourceAckFlushed?.());
            } else {
              writeControl(socket, response);
              if (finished) socket.end();
            }
          })
          .catch(() => {
            finished = true;
            socket.destroy();
          });
      },
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", () => {
      for (const socket of sockets) socket.destroy();
    });
    await chmod(path, 0o600);
  } catch {
    server.close();
    throw new RuntimeAuthKeeperEndpointError();
  }
  return {
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
function sha(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}
type OpenOptions = {
  inventoryRoot: string;
  socketRoot: string;
  attemptPin: InternalProviderAuthKeeperAttemptPin;
  attemptPinHash: string;
  leasePin: InternalProviderAuthKeeperLeasePin;
  leasePinHash: string;
  currentAuthority: InternalProviderAuthKeeperCurrentAuthority;
};
export class RuntimeAuthKeeperPrivateRecoveryClient {
  private constructor(
    private readonly lease: RuntimeAuthKeeperLease,
    private readonly options: OpenOptions,
  ) {}
  static async open(input: OpenOptions): Promise<RuntimeAuthKeeperPrivateRecoveryClient> {
    const options = {
      ...input,
      attemptPin: internalProviderAuthKeeperAttemptPinSchema.parse(input.attemptPin),
      leasePin: internalProviderAuthKeeperLeasePinSchema.parse(input.leasePin),
      currentAuthority: internalProviderAuthKeeperCurrentAuthoritySchema.parse(
        input.currentAuthority,
      ),
    };
    if (options.currentAuthority.hostId !== options.attemptPin.hostId)
      throw new RuntimeAuthKeeperEndpointError();
    const lease = runtimeAuthKeeperLeaseSchema.parse(
      await internal_DO_NOT_USE_runtimeAuthKeeperReadLeaseByPins(options),
    );
    return new RuntimeAuthKeeperPrivateRecoveryClient(lease, structuredClone(options));
  }
  discovery(): RuntimeAuthKeeperDiscovery {
    const { capability, ...value } = structuredClone(this.lease);
    void capability;
    return value;
  }
  private directory(): string {
    const attempt = this.options.attemptPin;
    const key = sha(JSON.stringify([attempt.hostId, attempt.providerId, attempt.profileId]));
    return join(this.options.inventoryRoot, key, this.lease.leaseId);
  }
  private async exchange<T>(
    work: (
      live: RuntimeAuthKeeperCleanupChallenge,
      next: () => Promise<unknown>,
      write: (value: RuntimeAuthKeeperControlRequest) => void,
    ) => Promise<T>,
    limit = CONTROL_TIMEOUT_MS,
    suppliedStopAt?: number,
  ): Promise<T> {
    const stopAt = suppliedStopAt ?? performance.now() + limit;
    let floor = performance.now();
    const remaining = () => {
      const now = performance.now();
      if (!Number.isFinite(now) || now < floor || now >= stopAt)
        throw new RuntimeAuthKeeperEndpointError();
      floor = now;
      return stopAt - now;
    };
    let socket: Socket | null = null;
    let lifetime: ReturnType<typeof setTimeout> | null = null;
    try {
      remaining();
      const path = await socketPath(this.options.socketRoot, this.lease.endpointId, false);
      remaining();
      const stat = await lstat(path);
      if (!owned(stat) || !stat.isSocket()) throw new RuntimeAuthKeeperEndpointError();
      remaining();
      const live = new RuntimeAuthKeeperCleanupChallenge(
        this.lease,
        this.options.currentAuthority,
        () => Date.now(),
      );
      const connected = createConnection(path);
      socket = connected;
      const messages: unknown[] = [];
      let pending: { resolve(value: unknown): void; reject(): void } | null = null;
      let ended = false;
      const end = () => {
        ended = true;
        pending?.reject();
        pending = null;
      };
      lifetime = setTimeout(() => {
        end();
        connected.destroy();
      }, remaining());
      connected.on("error", end);
      connected.on("close", end);
      readBoundedLines({
        input: connected,
        maxLineBytes: RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES,
        onOverflow: () => {
          end();
          connected.destroy();
        },
        onLine: (line) => {
          try {
            remaining();
            const raw: unknown = JSON.parse(line);
            if (pending !== null) {
              const current = pending;
              pending = null;
              current.resolve(raw);
            } else if (messages.length < 2) messages.push(raw);
            else {
              end();
              connected.destroy();
            }
          } catch {
            end();
            connected.destroy();
          }
        },
      });
      const next = (): Promise<unknown> => {
        remaining();
        if (messages.length > 0) return Promise.resolve(messages.shift());
        if (ended || pending !== null) return Promise.reject(new RuntimeAuthKeeperEndpointError());
        return new Promise((resolve, reject) => {
          pending = { resolve, reject: () => reject(new RuntimeAuthKeeperEndpointError()) };
        });
      };
      await new Promise<void>((resolve, reject) => {
        connected.once("connect", resolve);
        connected.once("error", () => reject(new RuntimeAuthKeeperEndpointError()));
        connected.once("close", () => reject(new RuntimeAuthKeeperEndpointError()));
      });
      remaining();
      writeControl(connected, live.request());
      live.accept(await next());
      const result = await work(live, next, (value) => {
        remaining();
        writeControl(connected, value);
      });
      remaining();
      return result;
    } finally {
      if (lifetime !== null) clearTimeout(lifetime);
      socket?.destroy();
    }
  }
  async readMetadata(): Promise<InternalProviderAuthKeeperBindingObservation> {
    try {
      return await this.exchange(async (live) => live.bindingObservation(), 10_000);
    } catch {
      return { kind: "uncertain" };
    }
  }
  async retire(
    input: RuntimeAuthKeeperCleanupGrant,
  ): Promise<
    | { kind: "confirmed"; evidence: InternalProviderAuthKeeperRetirementEvidence }
    | { kind: "uncertain" }
  > {
    const operationAdmittedAt = Date.now();
    const transportStopAt = performance.now() + CONTROL_TIMEOUT_MS;
    const stopAt = Math.min(transportStopAt, performance.now() + 10_000);
    let floor = performance.now();
    const active = () => {
      const now = performance.now();
      if (!Number.isFinite(now) || now < floor || now >= stopAt)
        throw new RuntimeAuthKeeperEndpointError();
      floor = now;
    };
    try {
      active();
      const grant = runtimeAuthKeeperCleanupGrantSchema.parse(input);
      const current = this.options.currentAuthority;
      if (
        !Number.isSafeInteger(operationAdmittedAt) ||
        operationAdmittedAt < 0 ||
        grant.expiresAt <= operationAdmittedAt ||
        grant.expiresAt > operationAdmittedAt + 30_000 ||
        grant.leaseId !== this.lease.leaseId ||
        grant.leasePinHash !== this.lease.leasePinHash ||
        grant.attemptPinHash !== this.lease.attemptPinHash ||
        grant.hostId !== current.hostId ||
        grant.currentEnrollmentId !== current.currentEnrollmentId ||
        grant.currentHostSessionId !== current.currentHostSessionId ||
        grant.currentDaemonIncarnation !== current.currentDaemonIncarnation ||
        grant.originalEnrollmentId !== this.lease.identity.originalEnrollmentId
      )
        throw new RuntimeAuthKeeperEndpointError();
      if (grant.binding === null) {
        const payload = internalProviderAuthKeeperNoCreateFencePayloadSchema.parse({
          version: 2,
          kind: "no-create",
          attemptPinHash: this.lease.attemptPinHash,
          leasePinHash: this.lease.leasePinHash,
          fenceDecisionId: randomUUID(),
          winnerGrant: grant,
          operationAdmittedAt,
        });
        const record = internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate(
          payload,
          this.lease.capability,
        );
        active();
        const fixed = await internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord({
          directory: this.directory(),
          record,
          capability: this.lease.capability,
          stopAt,
        });
        active();
        if ("payload" in fixed.record) {
          const decision = await internal_DO_NOT_USE_runtimeAuthKeeperReadNoCreateDecision({
            directory: this.directory(),
            capability: this.lease.capability,
            attemptPinHash: this.lease.attemptPinHash,
            leasePinHash: this.lease.leasePinHash,
            stopAt,
          });
          active();
          const authorityDigest = sha(
            internalProviderAuthKeeperHashInput(
              INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.cleanupAuthority,
              grant,
            ),
          );
          const proof = {
            version: 2,
            kind: "no-created",
            decision,
            grantId: grant.grantId,
            currentEnrollmentId: current.currentEnrollmentId,
            currentHostSessionId: current.currentHostSessionId,
            currentDaemonIncarnation: current.currentDaemonIncarnation,
            cleanupAuthorityDigest: authorityDigest,
            attestedAt: Date.now(),
            operationAdmittedAt,
          };
          const mac = createHmac("sha256", Buffer.from(this.lease.capability, "hex"))
            .update(
              internalProviderAuthKeeperHashInput(
                INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.noCreateAttestation,
                proof,
              ),
            )
            .digest("hex");
          const evidence = internalProviderAuthKeeperNoCreatedEvidenceSchema.parse({
            ...proof,
            mac,
          });
          active();
          return { kind: "confirmed", evidence };
        }
      }
      return await this.exchange(
        async (live, next, write) => {
          write(live.retirement(grant));
          const response = runtimeAuthKeeperControlResponseSchema.parse(await next());
          if (response.op !== "retire" || response.outcome !== "confirmed")
            return { kind: "uncertain" };
          return {
            kind: "confirmed",
            evidence: live.verifyRetirementReceipt(response.receipt).evidence,
          };
        },
        CONTROL_TIMEOUT_MS,
        transportStopAt,
      );
    } catch {
      return { kind: "uncertain" };
    }
  }
  async acknowledgeRetirement(
    retirementCas: InternalProviderAuthKeeperServerRetirementCas,
  ): Promise<{ acknowledged: true } | { kind: "uncertain" }> {
    try {
      return await this.exchange(async (live, next, write) => {
        write(live.resourceAcknowledgement(retirementCas));
        const response = runtimeAuthKeeperControlResponseSchema.parse(await next());
        if (response.op !== "ack-retirement-cas") throw new RuntimeAuthKeeperEndpointError();
        return { acknowledged: true };
      });
    } catch {
      return { kind: "uncertain" };
    }
  }
}
