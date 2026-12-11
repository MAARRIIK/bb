// oxlint-disable-next-line no-restricted-imports, bb/no-raw-child-process -- Anchor owns this worker inside its fenced group; host launch helpers reintroduce shell PATH/proxy into its exact admitted environment.
import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  parseAuthObject,
  readBoundedLines,
} from "@bb/provider-bridge-protocol/bridge-kit";
import { providerProfileSignInAdmissionSchema } from "@bb/provider-bridge-protocol";
import {
  runtimeAuthKeeperAnchorConfigSchema,
  runtimeAuthKeeperAnchorBindSchema,
  runtimeAuthKeeperAnchorPermitSchema,
  hashRuntimeAuthKeeperSpawnPermit,
} from "./runtime-auth-keeper-anchor-policy.js";
import {
  internalProviderAuthKeeperPrivateWorkerConfigSchema,
  internalProviderAuthKeeperPrivateWorkerReadySchema,
  internalProviderAuthKeeperHashInput,
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  INTERNAL_PROVIDER_AUTH_KEEPER_WORKER_MODE_ENV,
  type InternalProviderAuthKeeperPrivateWorkerReady,
} from "@bb/domain/internal-provider-auth-keeper";
import { RuntimeAuthKeeperDeadline } from "./runtime-auth-keeper-deadline.js";

type Config = z.infer<typeof runtimeAuthKeeperAnchorConfigSchema>;
type Binding = z.infer<typeof runtimeAuthKeeperAnchorBindSchema>;
const anchorT0 = { monotonic: performance.now(), wall: Date.now() };
let initialized = false;
let permitted = false;
let privateInput: Writable | null = null;
let workerReady: InternalProviderAuthKeeperPrivateWorkerReady | null = null;
let contextDeadlineAt = 0;
let retiring = false;
let config: Config | null = null;
let binding: Binding | null = null;
let deadline: RuntimeAuthKeeperDeadline | null = null;
let worker: ReturnType<typeof spawn> | null = null;
let workerInitialized = false;
let started = false;
let workerExited = false;
let retirementAcknowledged = false;
let logicalTimer: ReturnType<typeof setTimeout> | null = null;

function terminateOwnedGroup(): never {
  if (process.platform !== "win32") {
    try {
      process.kill(-process.pid, "SIGKILL");
    } catch {}
  }
  process.exit(1);
}

function beginRetirement(): void {
  if (retiring) return;
  retiring = true;
  const current = config;
  const clock = deadline;
  if (current === null || clock === null) return terminateOwnedGroup();
  if (logicalTimer !== null) clearTimeout(logicalTimer);
  const scope = {
    leaseId: current.leaseId,
    anchorIncarnation: current.anchorIncarnation,
    workerIncarnation: current.workerIncarnation,
  };
  const now = performance.now();
  const physicalStopAt = Math.min(
    now + clock.timing.cleanupMs,
    clock.schedule().physicalStopAt,
    clock.absoluteStopAt,
  );
  const remaining = Math.max(0, physicalStopAt - now);
  setTimeout(terminateOwnedGroup, remaining);
  setTimeout(
    () => {
      try {
        process.kill(-process.pid, "SIGTERM");
      } catch {
        terminateOwnedGroup();
      }
    },
    Math.max(0, remaining - Math.min(1_000, remaining / 10)),
  );
  if (worker?.stdin !== null && worker?.stdin !== undefined) worker.stdin.end();
  try {
    process.send?.({ kind: "retirement-started", ...scope }, (error) => {
      if (error !== null) terminateOwnedGroup();
      retirementAcknowledged = true;
      if (workerExited) terminateOwnedGroup();
    });
  } catch {
    terminateOwnedGroup();
  }
}

function armLogicalExpiry(at: number): void {
  if (logicalTimer !== null) clearTimeout(logicalTimer);
  logicalTimer = setTimeout(
    beginRetirement,
    Math.max(0, at - performance.now()),
  );
}

function initialize(input: unknown): void {
  initialized = true;
  const parsed = runtimeAuthKeeperAnchorConfigSchema.safeParse(input);
  if (
    !parsed.success ||
    !isAbsolute(parsed.data.workspacePath) ||
    parsed.data.identity.providerId !== "codex" ||
    Buffer.byteLength(JSON.stringify(input)) > 16_384
  )
    return terminateOwnedGroup();
  const current = parsed.data;
  config = current;
  const sha = (domain: string, value: unknown) =>
    createHash("sha256")
      .update(internalProviderAuthKeeperHashInput(domain, value))
      .digest("hex");
  if (
    current.leaseId !== current.leasePin.leaseId ||
    current.anchorIncarnation !== current.leasePin.anchorIncarnation ||
    current.workerIncarnation !== current.leasePin.workerIncarnation ||
    current.attemptPin.hostId !== current.identity.hostId ||
    current.attemptPin.profileId !== current.identity.profileId ||
    current.attemptPin.originalHostSessionId !==
      current.identity.originalHostSessionId ||
    current.attemptPin.originalEnrollmentId !==
      current.identity.originalEnrollmentId ||
    current.attemptPin.launchDigest !== current.identity.launchDigest ||
    current.leasePin.attemptPinHash !==
      sha(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
        current.attemptPin,
      ) ||
    current.leasePinHash !==
      sha(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin, current.leasePin)
  )
    return terminateOwnedGroup();
  let firstClock = true;
  deadline = new RuntimeAuthKeeperDeadline(current.timing, () => {
    if (firstClock) {
      firstClock = false;
      return anchorT0;
    }
    return { monotonic: performance.now(), wall: Date.now() };
  });
  contextDeadlineAt = anchorT0.wall + current.timing.contextMs;
  deadline.assertContextAllowed();
  armLogicalExpiry(deadline.contextStopAt);
  setTimeout(
    () => {
      beginRetirement();
      terminateOwnedGroup();
    },
    Math.max(0, deadline.absoluteStopAt - performance.now()),
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_OPTIONS: "",
    [INTERNAL_PROVIDER_AUTH_KEEPER_WORKER_MODE_ENV]: "2",
  };
  delete env.NODE_CHANNEL_FD;
  delete env.NODE_CHANNEL_SERIALIZATION_MODE;
  const child = spawn(process.execPath, current.workerArgs, {
    cwd: current.workspacePath,
    env,
    detached: false,
    stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"],
  });
  worker = child;
  const scope = {
    leaseId: current.leaseId,
    anchorIncarnation: current.anchorIncarnation,
    workerIncarnation: current.workerIncarnation,
  };
  const configPipe = child.stdio[3];
  const readyPipe = child.stdio[4];
  if (!(configPipe instanceof Writable) || !(readyPipe instanceof Readable))
    return terminateOwnedGroup();
  privateInput = configPipe;
  configPipe.on("error", beginRetirement);
  readyPipe.on("error", beginRetirement);
  readBoundedLines({
    input: readyPipe,
    maxLineBytes: 16_384,
    onOverflow: beginRetirement,
    onClose: () => {
      if (!permitted) beginRetirement();
    },
    onLine: (line) => {
      try {
        if (retiring || workerReady !== null || deadline === null)
          return beginRetirement();
        deadline.assertContextAllowed();
        const ready = internalProviderAuthKeeperPrivateWorkerReadySchema.parse(
          JSON.parse(line),
        );
        if (
          ready.leasePinHash !== current.leasePinHash ||
          ready.attemptPinHash !== current.leasePin.attemptPinHash ||
          ready.leaseId !== current.leaseId ||
          ready.keeperIncarnation !== current.leasePin.keeperIncarnation ||
          ready.anchorIncarnation !== current.anchorIncarnation ||
          ready.workerIncarnation !== current.workerIncarnation
        )
          return beginRetirement();
        workerReady = ready;
        process.send?.({
          kind: "ready",
          ...scope,
          contextDeadlineAt,
          workerReady: ready,
        });
      } catch {
        beginRetirement();
      }
    },
  });
  const workerConfig =
    internalProviderAuthKeeperPrivateWorkerConfigSchema.parse({
      protocolVersion: 2,
      kind: "prepare-worker",
      attemptPin: current.attemptPin,
      leasePin: current.leasePin,
      leasePinHash: current.leasePinHash,
      artifactDigest: current.artifactDigest,
      timing: current.timing,
      contextDeadlineAt,
    });
  configPipe.write(JSON.stringify(workerConfig) + "\n");
  child.once("error", () => {
    process.send?.({ kind: "failed" });
    beginRetirement();
  });
  child.once("exit", () => {
    workerExited = true;
    process.send?.({ kind: "worker-exited", ...scope }, () => {
      if (retirementAcknowledged) terminateOwnedGroup();
    });
    if (!retiring) beginRetirement();
  });
  if (child.stdin === null || child.stdout === null || child.stderr === null)
    return terminateOwnedGroup();
  child.stdin.on("error", beginRetirement);
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
}

function bindDeadline(input: unknown): void {
  const current = config;
  const clock = deadline;
  if (retiring || current === null || clock === null) return beginRetirement();
  const parsed = runtimeAuthKeeperAnchorBindSchema.parse(input);
  const admission = parsed.admission;
  if (
    parsed.leaseId !== current.leaseId ||
    parsed.anchorIncarnation !== current.anchorIncarnation ||
    parsed.workerIncarnation !== current.workerIncarnation ||
    !permitted ||
    parsed.binding.ownerServerEpoch !==
      current.attemptPin.originalOwnerServerEpoch ||
    parsed.binding.runId !== current.attemptPin.runId ||
    parsed.binding.generation !== current.attemptPin.generation ||
    parsed.binding.deadlineAt !== current.attemptPin.deadlineAt ||
    admission.hostId !== current.identity.hostId ||
    admission.hostSessionId !== current.identity.originalHostSessionId ||
    admission.providerId !== current.identity.providerId ||
    admission.profileId !== current.identity.profileId ||
    admission.operation !== current.attemptPin.operation ||
    (current.identity.profileFingerprint !== null &&
      admission.profileFingerprint !== current.identity.profileFingerprint)
  )
    return beginRetirement();
  const scheduled = clock.bind(parsed.digest, parsed.binding.deadlineAt);
  if (binding === null) {
    binding = parsed;
    armLogicalExpiry(scheduled.logicalStopAt);
  } else if (!isDeepStrictEqual(binding, parsed)) {
    return beginRetirement();
  }
  process.send?.({
    kind: "bound-deadline",
    leaseId: current.leaseId,
    anchorIncarnation: current.anchorIncarnation,
    workerIncarnation: current.workerIncarnation,
    digest: parsed.digest,
    deadlineAt: parsed.binding.deadlineAt,
  });
}

function permitEffects(input: unknown): void {
  const current = config;
  const ready = workerReady;
  const pipe = privateInput;
  if (
    retiring ||
    permitted ||
    current === null ||
    ready === null ||
    pipe === null ||
    deadline === null
  )
    return beginRetirement();
  const message = runtimeAuthKeeperAnchorPermitSchema.parse(input);
  const permit = message.permit;
  deadline.assertContextAllowed();
  if (
    message.leaseId !== current.leaseId ||
    message.anchorIncarnation !== current.anchorIncarnation ||
    message.workerIncarnation !== current.workerIncarnation ||
    !isDeepStrictEqual(permit.leasePin, current.leasePin) ||
    permit.leasePinHash !== current.leasePinHash ||
    permit.attemptPinHash !== current.leasePin.attemptPinHash ||
    permit.nonce !== ready.nonce ||
    !isDeepStrictEqual(permit.timing, current.timing) ||
    permit.contextDeadlineAt !== contextDeadlineAt ||
    permit.deadlineAt !== current.attemptPin.deadlineAt ||
    permit.winnerCommitDigest !== hashRuntimeAuthKeeperSpawnPermit(ready)
  )
    return beginRetirement();
  permitted = true;
  pipe.write(JSON.stringify(permit) + "\n", (error) => {
    if (error !== null && error !== undefined) return beginRetirement();
    if (retiring) return;
    process.send?.({
      kind: "effects-permitted",
      leaseId: current.leaseId,
      anchorIncarnation: current.anchorIncarnation,
      workerIncarnation: current.workerIncarnation,
      nonce: ready.nonce,
    });
  });
}

function forward(line: string): void {
  if (retiring) return;
  if (!permitted) return beginRetirement();
  const current = config;
  const clock = deadline;
  const output = worker?.stdin;
  if (current === null || clock === null || !output) return beginRetirement();
  try {
    const frame = parseAuthObject(line);
    if (
      frame === null ||
      frame.jsonrpc !== "2.0" ||
      typeof frame.id !== "number" ||
      !Number.isSafeInteger(frame.id) ||
      frame.id <= 0 ||
      typeof frame.method !== "string"
    )
      return beginRetirement();
    if (frame.method === "initialize") {
      clock.assertContextAllowed();
      if (workerInitialized) return beginRetirement();
      workerInitialized = true;
    } else {
      if (!workerInitialized) return beginRetirement();
      if (frame.method === "provider/account/profiles/sign-in/context") {
        clock.assertContextAllowed();
        z.strictObject({
          providerId: z.literal("codex"),
          profileId: z.literal(current.identity.profileId),
          operation: current.attemptPin.operation
            ? z.literal(current.attemptPin.operation)
            : z.undefined().optional(),
        }).parse(frame.params);
      } else {
        if (
          binding === null ||
          ![
            "provider/account/profiles/sign-in/start",
            "provider/account/profiles/sign-in/status",
            "provider/account/profiles/sign-in/cancel",
          ].includes(frame.method) ||
          !isDeepStrictEqual(
            providerProfileSignInAdmissionSchema.parse(frame.params),
            binding.admission,
          )
        )
          return beginRetirement();
        if (frame.method.endsWith("/start")) {
          clock.assertStartAllowed();
          if (started) return beginRetirement();
          started = true;
        } else if (!started) return beginRetirement();
      }
    }
    output.write(line + "\n", (error) => {
      if (error !== null && error !== undefined) beginRetirement();
    });
  } catch {
    beginRetirement();
  }
}

if (
  process.platform === "win32" ||
  process.send === undefined ||
  !process.connected
)
  process.exit(1);
try {
  process.kill(-process.pid, 0);
} catch {
  process.exit(1);
}
process.on("SIGTERM", () => undefined);
process.on("SIGINT", () => undefined);
process.on("uncaughtException", terminateOwnedGroup);
process.on("unhandledRejection", terminateOwnedGroup);
process.on("disconnect", terminateOwnedGroup);
process.stdin.on("error", beginRetirement);
process.stdin.on("end", beginRetirement);
readBoundedLines({
  input: process.stdin,
  maxLineBytes: 16_384,
  onLine: forward,
  onOverflow: beginRetirement,
});
process.on("message", (input: unknown) => {
  try {
    if (!initialized) return initialize(input);
    if (typeof input !== "object" || input === null || !("kind" in input))
      return beginRetirement();
    if (input.kind === "permit-worker") return permitEffects(input);
    if (input.kind === "bind-deadline") return bindDeadline(input);
    if (input.kind === "retire-owned-group" && Object.keys(input).length === 1)
      return beginRetirement();
    beginRetirement();
  } catch {
    beginRetirement();
  }
});
setTimeout(() => {
  if (!initialized) terminateOwnedGroup();
}, 5_000).unref();
