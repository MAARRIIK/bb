import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperNoCreateFencePayloadSchema,
  internalProviderAuthKeeperNoCreateDecisionSchema,
  internalProviderAuthKeeperSpawnFenceSchema,
  internalProviderAuthKeeperRenewalAuthoritySchema,
  internalProviderAuthKeeperNativeRetirementEvidenceSchema,
  internalProviderAuthKeeperProofFactHashInput,
  internalProviderAuthKeeperLeasePinSchema,
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperCleanupPreparationResultSchema,
  type InternalProviderAuthKeeperAttemptPin,
  type InternalProviderAuthKeeperRenewalAuthority,
  type InternalProviderAuthKeeperNativeRetirementEvidence,
  type InternalProviderAuthKeeperCleanupPreparationResult,
  type InternalProviderAuthKeeperSpawnFence,
  type InternalProviderAuthKeeperNoCreateFencePayload,
  type InternalProviderAuthKeeperNoCreateDecision,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  opendir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES,
  RUNTIME_AUTH_KEEPER_MAX_LEASES,
  runtimeAuthKeeperLeaseSchema,
  type RuntimeAuthKeeperLease,
} from "./runtime-auth-keeper-protocol.js";

import {
  internal_DO_NOT_USE_runtimeAuthKeeperReadCleanupPreparationAuthority,
  type RuntimeAuthKeeperCleanupPreparationAuthority,
} from "./runtime-auth-keeper-cleanup-authority.js";
export type RuntimeAuthKeeperDiscovery = Omit<
  RuntimeAuthKeeperLease,
  "capability"
>;
export class RuntimeAuthKeeperInventoryError extends Error {
  constructor() {
    super("Auth keeper inventory is uncertain");
    this.name = "RuntimeAuthKeeperInventoryError";
  }
}
export class RuntimeAuthKeeperOwnerIneligibleError extends RuntimeAuthKeeperInventoryError {
  constructor() {
    super();
    this.name = "RuntimeAuthKeeperOwnerIneligibleError";
  }
}

function verifyOwner(stat: {
  uid: number;
  mode: number;
  isSymbolicLink(): boolean;
}): void {
  if (
    process.getuid === undefined ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o077) !== 0 ||
    stat.isSymbolicLink()
  )
    throw new RuntimeAuthKeeperInventoryError();
}
async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function privateRoot(path: string, create: boolean): Promise<string> {
  if (!isAbsolute(path) || process.platform === "win32")
    throw new RuntimeAuthKeeperInventoryError();
  if (create) {
    const parent = await realpath(dirname(path));
    const stat = await lstat(parent);
    if (
      process.getuid === undefined ||
      !stat.isDirectory() ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o022) !== 0
    )
      throw new RuntimeAuthKeeperInventoryError();
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "EEXIST"
      ))
        throw error;
    }
    await syncDirectory(parent);
  }
  const stat = await lstat(path);
  verifyOwner(stat);
  if (!stat.isDirectory()) throw new RuntimeAuthKeeperInventoryError();
  return realpath(path);
}
async function boundedPrivateFile(
  path: string,
  limit: number,
): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    verifyOwner(stat);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit)
      throw new RuntimeAuthKeeperInventoryError();
    const bytes = Buffer.alloc(limit + 1);
    const result = await handle.read(bytes, 0, bytes.length, 0);
    if (result.bytesRead > limit) throw new RuntimeAuthKeeperInventoryError();
    return bytes.subarray(0, result.bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}
function discovery(lease: RuntimeAuthKeeperLease): RuntimeAuthKeeperDiscovery {
  const { capability, ...result } = lease;
  void capability;
  return result;
}
async function writeLease(
  directory: string,
  lease: RuntimeAuthKeeperLease,
): Promise<void> {
  const temporary = join(directory, ".pending-" + randomUUID());
  const handle = await open(
    temporary,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(JSON.stringify(lease) + "\n", "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, join(directory, "lease.json"));
  await syncDirectory(directory);
}
function validTransition(
  current: RuntimeAuthKeeperLease,
  next: RuntimeAuthKeeperLease,
): boolean {
  return (
    current.phase === next.phase ||
    (current.phase === "prepared" &&
      ["bound", "retiring", "uncertain"].includes(next.phase)) ||
    (current.phase === "bound" &&
      ["retiring", "uncertain"].includes(next.phase)) ||
    (current.phase === "retiring" &&
      ["retired", "uncertain"].includes(next.phase)) ||
    (current.phase === "uncertain" && next.phase === "retiring")
  );
}

const runtimeAuthKeeperNoCreateSealSchema = z.strictObject({
  payload: internalProviderAuthKeeperNoCreateFencePayloadSchema,
  decision: z.strictObject({
    winnerCommitDigest:
      internalProviderAuthKeeperNoCreateDecisionSchema.shape.winnerCommitDigest,
    mac: internalProviderAuthKeeperNoCreateDecisionSchema.shape.mac,
  }),
});
const runtimeAuthKeeperEffectRecordSchema = z.union([
  internalProviderAuthKeeperSpawnFenceSchema,
  runtimeAuthKeeperNoCreateSealSchema,
]);
export type RuntimeAuthKeeperEffectRecord = z.infer<
  typeof runtimeAuthKeeperEffectRecordSchema
>;
function effectBudget(stopAt: number): () => void {
  let floor = performance.now();
  if (
    !Number.isFinite(stopAt) ||
    !Number.isFinite(floor) ||
    floor < 0 ||
    floor >= stopAt ||
    stopAt - floor > 15_000
  )
    throw new RuntimeAuthKeeperInventoryError();
  return () => {
    const now = performance.now();
    if (!Number.isFinite(now) || now < floor || now >= stopAt)
      throw new RuntimeAuthKeeperInventoryError();
    floor = now;
  };
}
function effectCapability(value: string): void {
  if (!/^[a-f0-9]{64}$/u.test(value))
    throw new RuntimeAuthKeeperInventoryError();
}
function effectHash(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(internalProviderAuthKeeperHashInput(domain, value), "utf8")
    .digest("hex");
}
function effectSeal(
  capability: string,
  payload: InternalProviderAuthKeeperNoCreateFencePayload,
  winnerCommitDigest: string,
): string {
  effectCapability(capability);
  return createHmac("sha256", Buffer.from(capability, "hex"))
    .update(
      internalProviderAuthKeeperHashInput(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.noCreateDecision,
        { payload, winnerCommitDigest },
      ),
      "utf8",
    )
    .digest("hex");
}
function verifyEffectRecord(
  record: RuntimeAuthKeeperEffectRecord,
  capability: string,
): void {
  effectCapability(capability);
  if (!("payload" in record)) return;
  const expectedDigest = effectHash(
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.noCreateFence,
    record.payload,
  );
  const expectedMac = effectSeal(capability, record.payload, expectedDigest);
  if (
    record.decision.winnerCommitDigest !== expectedDigest ||
    !timingSafeEqual(
      Buffer.from(record.decision.mac, "hex"),
      Buffer.from(expectedMac, "hex"),
    )
  )
    throw new RuntimeAuthKeeperInventoryError();
}
function effectPins(record: RuntimeAuthKeeperEffectRecord) {
  return "payload" in record
    ? {
        attemptPinHash: record.payload.attemptPinHash,
        leasePinHash: record.payload.leasePinHash,
      }
    : {
        attemptPinHash: record.attemptPinHash,
        leasePinHash: record.leasePinHash,
      };
}
async function effectDirectory(input: string): Promise<string> {
  if (!isAbsolute(input)) throw new RuntimeAuthKeeperInventoryError();
  const stat = await lstat(input);
  verifyOwner(stat);
  if (!stat.isDirectory()) throw new RuntimeAuthKeeperInventoryError();
  return realpath(input);
}
async function readEffectRecord(
  directory: string,
): Promise<RuntimeAuthKeeperEffectRecord> {
  const handle = await open(
    join(directory, "effect-fence"),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const stat = await handle.stat();
    verifyOwner(stat);
    if (
      !stat.isFile() ||
      stat.nlink < 1 ||
      stat.nlink > 2 ||
      stat.size > RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES
    )
      throw new RuntimeAuthKeeperInventoryError();
    const bytes = Buffer.alloc(RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES)
      throw new RuntimeAuthKeeperInventoryError();
    const value: unknown = JSON.parse(
      bytes.subarray(0, bytesRead).toString("utf8"),
    );
    return runtimeAuthKeeperEffectRecordSchema.parse(value);
  } finally {
    await handle.close();
  }
}
export function internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate(
  payload: InternalProviderAuthKeeperNoCreateFencePayload,
  capability: string,
): RuntimeAuthKeeperEffectRecord {
  const parsed =
    internalProviderAuthKeeperNoCreateFencePayloadSchema.parse(payload);
  const winnerCommitDigest = effectHash(
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.noCreateFence,
    parsed,
  );
  return runtimeAuthKeeperNoCreateSealSchema.parse({
    payload: parsed,
    decision: {
      winnerCommitDigest,
      mac: effectSeal(capability, parsed, winnerCommitDigest),
    },
  });
}
export async function internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord(options: {
  directory: string;
  record: RuntimeAuthKeeperEffectRecord;
  capability: string;
  stopAt: number;
}): Promise<{ installed: boolean; record: RuntimeAuthKeeperEffectRecord }> {
  const active = effectBudget(options.stopAt);
  const record = runtimeAuthKeeperEffectRecordSchema.parse(options.record);
  verifyEffectRecord(record, options.capability);
  const bytes = internalProviderAuthKeeperCanonicalJson(record) + "\n";
  if (Buffer.byteLength(bytes) > RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES)
    throw new RuntimeAuthKeeperInventoryError();
  active();
  const directory = await effectDirectory(options.directory);
  const stage = join(directory, ".effect-candidate-" + randomUUID());
  const fixed = join(directory, "effect-fence");
  active();
  const handle = await open(
    stage,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    try {
      await handle.writeFile(bytes, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    active();
    let installed = false;
    try {
      await link(stage, fixed);
      installed = true;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "EEXIST"
      ))
        throw error;
    }
    await syncDirectory(directory);
    active();
    const winner = await readEffectRecord(directory);
    verifyEffectRecord(winner, options.capability);
    if (!isDeepStrictEqual(effectPins(winner), effectPins(record)))
      throw new RuntimeAuthKeeperInventoryError();
    active();
    return { installed, record: winner };
  } finally {
    await rm(stage, { force: true });
    await syncDirectory(directory);
    active();
  }
}
export async function internal_DO_NOT_USE_runtimeAuthKeeperReadNoCreateDecision(options: {
  directory: string;
  capability: string;
  attemptPinHash: string;
  leasePinHash: string;
  stopAt: number;
}): Promise<InternalProviderAuthKeeperNoCreateDecision> {
  const active = effectBudget(options.stopAt);
  active();
  const directory = await effectDirectory(options.directory);
  const record = await readEffectRecord(directory);
  verifyEffectRecord(record, options.capability);
  if (
    !("payload" in record) ||
    record.payload.attemptPinHash !== options.attemptPinHash ||
    record.payload.leasePinHash !== options.leasePinHash
  )
    throw new RuntimeAuthKeeperInventoryError();
  await syncDirectory(directory);
  active();
  return internalProviderAuthKeeperNoCreateDecisionSchema.parse({
    ...record.payload,
    kind: "no-create-decision",
    winnerCommitDigest: record.decision.winnerCommitDigest,
    mac: record.decision.mac,
  });
}

const allocationSchema = z.strictObject({
  version: z.literal(2),
  attemptPin: internalProviderAuthKeeperAttemptPinSchema,
  attemptPinHash: z.string().regex(/^[a-f0-9]{64}$/u),
  leasePin: internalProviderAuthKeeperLeasePinSchema,
  leasePinHash: z.string().regex(/^[a-f0-9]{64}$/u),
  renewalAuthority: internalProviderAuthKeeperRenewalAuthoritySchema.nullable(),
  role: z.enum(["owner", "cleanup"]),
});
type Allocation = z.infer<typeof allocationSchema>;
const leaseIndexSchema = z.strictObject({
  version: z.literal(2),
  profileKey: z.string().regex(/^[a-f0-9]{64}$/u),
  allocation: allocationSchema,
});
function indexRecord(record: Allocation): z.infer<typeof leaseIndexSchema> {
  return {
    version: 2,
    profileKey: attemptProfileKey(record.attemptPin),
    allocation: record,
  };
}
async function profileStageDirectory(
  root: string,
  attempt: InternalProviderAuthKeeperAttemptPin,
  create: boolean,
  active: () => void,
): Promise<string> {
  active();
  const directory = join(root, attemptProfileKey(attempt));
  if (create) {
    try {
      await mkdir(directory, { mode: 0o700 });
      await syncDirectory(root);
    } catch (error) {
      if (!isCode(error, "EEXIST")) throw error;
    }
  }
  const stat = await lstat(directory);
  verifyOwner(stat);
  if (!stat.isDirectory()) throw new RuntimeAuthKeeperInventoryError();
  try {
    await lstat(join(directory, "lease.json"));
    throw new RuntimeAuthKeeperInventoryError();
  } catch (error) {
    if (!isCode(error, "ENOENT")) throw error;
  }
  active();
  return directory;
}
async function indexedCandidates(
  root: string,
  attempt: InternalProviderAuthKeeperAttemptPin,
  active: () => void,
): Promise<Allocation[]> {
  const matches: Allocation[] = [];
  const hash = effectHash(
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
    attempt,
  );
  const entries = await opendir(root);
  for await (const entry of entries) {
    active();
    if (!entry.isFile() || !/^lease-[a-f0-9-]{36}$/u.test(entry.name)) continue;
    const index = leaseIndexSchema.parse(
      await readPointer(join(root, entry.name)),
    );
    verifyAllocation(index.allocation);
    if (index.profileKey !== attemptProfileKey(attempt)) continue;
    if (index.allocation.leasePin.leaseId !== entry.name.slice(6))
      throw new RuntimeAuthKeeperInventoryError();
    if (index.allocation.attemptPinHash === hash) {
      if (!isDeepStrictEqual(index.allocation.attemptPin, attempt))
        throw new RuntimeAuthKeeperInventoryError();
      matches.push(index.allocation);
      if (matches.length === 2) break;
    }
  }
  active();
  return matches;
}
async function freshProfileRecords(
  root: string,
  key: string,
  active: () => void,
): Promise<Allocation[]> {
  const records: Allocation[] = [];
  const entries = await opendir(root);
  for await (const entry of entries) {
    active();
    if (!entry.isFile() || !/^lease-[a-f0-9-]{36}$/u.test(entry.name)) continue;
    const index = leaseIndexSchema.parse(
      await readPointer(join(root, entry.name)),
    );
    verifyAllocation(index.allocation);
    if (
      index.allocation.leasePin.leaseId !== entry.name.slice(6) ||
      index.profileKey !== attemptProfileKey(index.allocation.attemptPin)
    )
      throw new RuntimeAuthKeeperInventoryError();
    if (index.profileKey === key) records.push(index.allocation);
  }
  active();
  return records;
}
async function readProfileSlot(
  root: string,
  key: string,
  observedSlots: readonly z.infer<typeof slotSchema>[],
  active: () => void,
): Promise<z.infer<typeof slotSchema> | undefined> {
  let selected: z.infer<typeof slotSchema>;
  try {
    selected = slotSchema.parse(await readPointer(join(root, key, "slot")));
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    throw error;
  }
  const registered = slotSchema.parse(
    await readPointer(
      join(root, "slot-" + String(selected.slot).padStart(3, "0")),
    ),
  );
  if (
    selected.profileKey !== key ||
    !isDeepStrictEqual(registered, selected) ||
    observedSlots.some((slot) => !isDeepStrictEqual(slot, selected))
  )
    throw new RuntimeAuthKeeperInventoryError();
  active();
  return selected;
}
async function publishedProfile(
  root: string,
  key: string,
  observedSlots: readonly z.infer<typeof slotSchema>[],
  active: () => void,
  requiredAllocation: Allocation | null,
): Promise<RuntimeAuthKeeperLease | undefined> {
  const directory = join(root, key);
  let first: Allocation;
  try {
    const stat = await lstat(directory);
    verifyOwner(stat);
    if (!stat.isDirectory()) throw new RuntimeAuthKeeperInventoryError();
    first = allocationSchema.parse(await readPointer(join(directory, "head")));
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    throw error;
  }
  verifyAllocation(first);
  if (attemptProfileKey(first.attemptPin) !== key)
    throw new RuntimeAuthKeeperInventoryError();
  await verifyLeaseIndex(directory, first);
  if ((await readProfileSlot(root, key, observedSlots, active)) === undefined)
    throw new RuntimeAuthKeeperInventoryError();
  const { head, matches } = await committedHistory(
    directory,
    requiredAllocation?.attemptPin ?? first.attemptPin,
    active,
  );
  if (
    requiredAllocation !== null &&
    !matches.some((record) => isDeepStrictEqual(record, requiredAllocation))
  )
    throw new RuntimeAuthKeeperInventoryError();
  if (head === undefined || attemptProfileKey(head.attemptPin) !== key)
    throw new RuntimeAuthKeeperInventoryError();
  if (!isDeepStrictEqual(first, head))
    await privateGeneration(directory, first);
  const lease = await privateGeneration(directory, head);
  active();
  return lease;
}
async function resolveProfile(
  root: string,
  key: string,
  knownRecords: Allocation[] | undefined,
  observedDirectory: boolean,
  observedSlots: readonly z.infer<typeof slotSchema>[],
  active: () => void,
): Promise<RuntimeAuthKeeperLease | undefined> {
  const directory = join(root, key);
  try {
    const stat = await lstat(directory);
    verifyOwner(stat);
    if (!stat.isDirectory()) throw new RuntimeAuthKeeperInventoryError();
  } catch (error) {
    if (
      !isCode(error, "ENOENT") ||
      observedDirectory ||
      observedSlots.length > 0
    )
      throw error;
  }
  const published = await publishedProfile(root, key, observedSlots, active, null);
  if (published !== undefined) return published;
  const records =
    knownRecords !== undefined && knownRecords.length > 0
      ? knownRecords
      : await freshProfileRecords(root, key, active);
  if (records.length === 0) {
    const completed = await publishedProfile(root, key, observedSlots, active, null);
    if (completed !== undefined) return completed;
    throw new RuntimeAuthKeeperInventoryError();
  }
  await readProfileSlot(root, key, observedSlots, active);
  for (const record of records) {
    active();
    const lease = await readPreparedGeneration(directory, record);
    if (lease.phase !== "prepared" || lease.binding !== null) {
      const completed = await publishedProfile(
        root,
        key,
        observedSlots,
        active,
        record,
      );
      if (completed !== undefined) return completed;
      throw new RuntimeAuthKeeperInventoryError();
    }
    let hasEffects = false;
    try {
      await lstat(join(directory, record.leasePin.leaseId, "effect-fence"));
      hasEffects = true;
    } catch (error) {
      if (!isCode(error, "ENOENT")) throw error;
    }
    if (hasEffects) {
      const completed = await publishedProfile(
        root,
        key,
        observedSlots,
        active,
        record,
      );
      if (completed !== undefined) return completed;
      throw new RuntimeAuthKeeperInventoryError();
    }
  }
  active();
  return publishedProfile(root, key, observedSlots, active, null);
}
async function validateInventoryRoot(
  root: string,
  active: () => void,
): Promise<RuntimeAuthKeeperLease[]> {
  const slots = new Map<number, z.infer<typeof slotSchema>>();
  const directories: string[] = [];
  const indices = new Map<string, Allocation[]>();
  const entries = await opendir(root);
  for await (const entry of entries) {
    active();
    const path = join(root, entry.name);
    let stat;
    try {
      stat = await lstat(path);
    } catch (error) {
      if (
        isCode(error, "ENOENT") &&
        entry.isFile() &&
        /^\.(?:allocation|lease)-candidate-[a-f0-9-]{36}$/u.test(entry.name)
      )
        continue;
      throw error;
    }
    verifyOwner(stat);
    if (
      entry.isFile() &&
      /^slot-(?:00[0-9]|0[1-9][0-9]|1[01][0-9]|12[0-7])$/u.test(entry.name)
    ) {
      const slot = slotSchema.parse(await readPointer(path));
      if (slot.slot !== Number(entry.name.slice(5)))
        throw new RuntimeAuthKeeperInventoryError();
      slots.set(slot.slot, slot);
    } else if (entry.isFile() && /^lease-[a-f0-9-]{36}$/u.test(entry.name)) {
      const index = leaseIndexSchema.parse(await readPointer(path));
      verifyAllocation(index.allocation);
      if (
        index.allocation.leasePin.leaseId !== entry.name.slice(6) ||
        index.profileKey !== attemptProfileKey(index.allocation.attemptPin)
      )
        throw new RuntimeAuthKeeperInventoryError();
      const known = indices.get(index.profileKey) ?? [];
      known.push(index.allocation);
      indices.set(index.profileKey, known);
    } else if (entry.isDirectory() && /^[a-f0-9]{64}$/u.test(entry.name))
      directories.push(entry.name);
    else if (
      entry.isFile() &&
      /^\.allocation-candidate-[a-f0-9-]{36}$/u.test(entry.name) &&
      stat.size <= RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES &&
      stat.nlink <= 2
    )
      continue;
    else if (
      entry.isFile() &&
      /^\.lease-candidate-[a-f0-9-]{36}$/u.test(entry.name) &&
      stat.size <= RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES &&
      stat.nlink === 1
    )
      continue;
    else throw new RuntimeAuthKeeperInventoryError();
  }
  for (const [key, records] of indices) {
    for (const record of records) {
      await readPreparedGeneration(join(root, key), record);
      active();
    }
  }
  const keys = new Set([
    ...directories,
    ...indices.keys(),
    ...Array.from(slots.values(), (slot) => slot.profileKey),
  ]);
  const current: RuntimeAuthKeeperLease[] = [];
  for (const key of keys) {
    const completed = await resolveProfile(
      root,
      key,
      indices.get(key),
      directories.includes(key),
      Array.from(slots.values()).filter((slot) => slot.profileKey === key),
      active,
    );
    if (completed !== undefined) current.push(completed);
    active();
  }
  active();
  return current;
}
const slotSchema = z.strictObject({
  version: z.literal(2),
  profileKey: z.string().regex(/^[a-f0-9]{64}$/u),
  slot: z.number().int().min(0).max(127),
});
const originalWriters = new WeakMap<object, () => boolean>();
function isCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
function attemptProfileKey(
  attempt: InternalProviderAuthKeeperAttemptPin,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([attempt.hostId, attempt.providerId, attempt.profileId]),
    )
    .digest("hex");
}
function verifyAllocation(record: Allocation): void {
  if (
    record.attemptPinHash !==
      effectHash(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
        record.attemptPin,
      ) ||
    record.leasePin.attemptPinHash !== record.attemptPinHash ||
    record.leasePinHash !==
      effectHash(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
        record.leasePin,
      )
  )
    throw new RuntimeAuthKeeperInventoryError();
}
async function immutablePointer(
  directory: string,
  name: string,
  value: unknown,
  active: () => void,
): Promise<boolean> {
  active();
  const stage = join(directory, ".allocation-candidate-" + randomUUID());
  const bytes = internalProviderAuthKeeperCanonicalJson(value) + "\n";
  if (Buffer.byteLength(bytes) > RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES)
    throw new RuntimeAuthKeeperInventoryError();
  const handle = await open(
    stage,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  let installed = false;
  try {
    try {
      await handle.writeFile(bytes, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    active();
    try {
      await link(stage, join(directory, name));
      installed = true;
    } catch (error) {
      if (!isCode(error, "EEXIST")) throw error;
    }
    await syncDirectory(directory);
    active();
  } finally {
    await rm(stage, { force: true });
    await syncDirectory(directory);
    active();
  }
  return installed;
}
async function readPointer(path: string): Promise<unknown> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    verifyOwner(stat);
    if (
      !stat.isFile() ||
      stat.nlink < 1 ||
      stat.nlink > 2 ||
      stat.size > RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES
    )
      throw new RuntimeAuthKeeperInventoryError();
    const bytes = Buffer.alloc(RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES)
      throw new RuntimeAuthKeeperInventoryError();
    const raw: unknown = JSON.parse(
      bytes.subarray(0, bytesRead).toString("utf8"),
    );
    return raw;
  } finally {
    await handle.close();
  }
}
async function profileDirectory(
  root: string,
  attempt: InternalProviderAuthKeeperAttemptPin,
  create: boolean,
  active: () => void,
): Promise<string> {
  active();
  const directory = await profileStageDirectory(root, attempt, create, active);
  const key = attemptProfileKey(attempt);
  let selected: z.infer<typeof slotSchema> | null = null;
  try {
    selected = slotSchema.parse(await readPointer(join(directory, "slot")));
  } catch (error) {
    if (!create || !isCode(error, "ENOENT")) throw error;
  }
  if (selected === null) {
    for (let slot = 0; slot < RUNTIME_AUTH_KEEPER_MAX_LEASES; slot += 1) {
      active();
      const value = slotSchema.parse({ version: 2, profileKey: key, slot });
      const slotPath = "slot-" + String(slot).padStart(3, "0");
      let prior: unknown;
      try {
        prior = await readPointer(join(root, slotPath));
      } catch (error) {
        if (!isCode(error, "ENOENT")) throw error;
      }
      active();
      let claimed = false;
      if (prior === undefined) {
        claimed = await immutablePointer(root, slotPath, value, active);
        if (!claimed) prior = await readPointer(join(root, slotPath));
      }
      if (!claimed) {
        const parsed = slotSchema.safeParse(prior);
        if (!parsed.success || !isDeepStrictEqual(parsed.data, value)) continue;
      }
      try {
        await immutablePointer(directory, "slot", value, active);
        selected = slotSchema.parse(await readPointer(join(directory, "slot")));
      } finally {
        if (claimed && selected !== null && selected.slot !== slot) {
          await rm(join(root, "slot-" + String(slot).padStart(3, "0")));
          await syncDirectory(root);
        }
      }
      break;
    }
  }
  if (
    selected === null ||
    selected.profileKey !== key ||
    !isDeepStrictEqual(
      selected,
      slotSchema.parse(
        await readPointer(
          join(root, "slot-" + String(selected.slot).padStart(3, "0")),
        ),
      ),
    )
  )
    throw new RuntimeAuthKeeperInventoryError();
  active();
  return directory;
}
async function committedHistory(
  directory: string,
  attempt: InternalProviderAuthKeeperAttemptPin,
  active: () => void,
): Promise<{ head: Allocation | undefined; matches: Allocation[] }> {
  let head: Allocation | undefined;
  const matches: Allocation[] = [];
  const requestedHash = effectHash(
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
    attempt,
  );
  const seen = new Set<string>();
  let name = "head";
  while (true) {
    active();
    let raw: unknown;
    try {
      raw = await readPointer(join(directory, name));
    } catch (error) {
      if (isCode(error, "ENOENT")) return { head, matches };
      throw error;
    }
    const record = allocationSchema.parse(raw);
    verifyAllocation(record);
    if (
      attemptProfileKey(record.attemptPin) !== attemptProfileKey(attempt) ||
      seen.has(record.leasePin.leaseId)
    )
      throw new RuntimeAuthKeeperInventoryError();
    const previous = head;
    if (previous === undefined) {
      if (record.renewalAuthority !== null)
        throw new RuntimeAuthKeeperInventoryError();
    } else if (
      record.renewalAuthority === null ||
      record.renewalAuthority.grant.previousLeaseId !==
        previous.leasePin.leaseId ||
      record.renewalAuthority.grant.previousAttemptPinHash !==
        previous.attemptPinHash ||
      record.attemptPin.generation !== previous.attemptPin.generation + 1
    )
      throw new RuntimeAuthKeeperInventoryError();
    seen.add(record.leasePin.leaseId);
    head = record;
    if (record.attemptPinHash === requestedHash) {
      matches.push(record);
      if (matches.length > 2) throw new RuntimeAuthKeeperInventoryError();
    }
    name = "successor-of-" + record.leasePin.leaseId;
  }
}
function privateCandidatePath(root: string, leaseId: string): string {
  return join(root, ".lease-candidate-" + leaseId);
}
async function validateLeaseData(
  path: string,
  record: Allocation,
): Promise<RuntimeAuthKeeperLease> {
  const lease = runtimeAuthKeeperLeaseSchema.parse(
    JSON.parse(
      await boundedPrivateFile(path, RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES),
    ),
  );
  if (
    !isDeepStrictEqual(lease.attemptPin, record.attemptPin) ||
    lease.attemptPinHash !== record.attemptPinHash ||
    !isDeepStrictEqual(lease.leasePin, record.leasePin) ||
    lease.leasePinHash !== record.leasePinHash
  )
    throw new RuntimeAuthKeeperInventoryError();
  return lease;
}
async function verifyLeaseIndex(
  directory: string,
  record: Allocation,
): Promise<void> {
  const index = leaseIndexSchema.parse(
    await readPointer(
      join(dirname(directory), "lease-" + record.leasePin.leaseId),
    ),
  );
  if (!isDeepStrictEqual(index, indexRecord(record)))
    throw new RuntimeAuthKeeperInventoryError();
}
async function readPreparedGeneration(
  directory: string,
  record: Allocation,
): Promise<RuntimeAuthKeeperLease> {
  await verifyLeaseIndex(directory, record);
  try {
    return await privateGeneration(directory, record);
  } catch (error) {
    if (!isCode(error, "ENOENT")) throw error;
  }
  try {
    return await validateLeaseData(
      privateCandidatePath(dirname(directory), record.leasePin.leaseId),
      record,
    );
  } catch (error) {
    if (!isCode(error, "ENOENT")) throw error;
  }
  return privateGeneration(directory, record);
}
async function placeGeneration(
  directory: string,
  record: Allocation,
  active: () => void,
): Promise<void> {
  const prepared = await readPreparedGeneration(directory, record);
  active();
  try {
    await privateGeneration(directory, record);
    return;
  } catch (error) {
    if (!isCode(error, "ENOENT")) throw error;
  }
  const generation = join(directory, record.leasePin.leaseId);
  try {
    await mkdir(generation, { mode: 0o700 });
  } catch (error) {
    if (!isCode(error, "EEXIST")) throw error;
  }
  const stat = await lstat(generation);
  verifyOwner(stat);
  if (!stat.isDirectory()) throw new RuntimeAuthKeeperInventoryError();
  await syncDirectory(directory);
  active();
  try {
    await rename(
      privateCandidatePath(dirname(directory), record.leasePin.leaseId),
      join(generation, "lease.json"),
    );
  } catch (error) {
    if (!isCode(error, "ENOENT")) throw error;
    await privateGeneration(directory, record);
  }
  await syncDirectory(generation);
  await syncDirectory(dirname(directory));
  active();
  const installed = await privateGeneration(directory, record);
  if (!isDeepStrictEqual(installed, prepared))
    throw new RuntimeAuthKeeperInventoryError();
  active();
}
async function stagePrivateLease(
  root: string,
  lease: RuntimeAuthKeeperLease,
  active: () => void,
): Promise<void> {
  active();
  const bytes = internalProviderAuthKeeperCanonicalJson(lease) + "\n";
  if (Buffer.byteLength(bytes) > RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES)
    throw new RuntimeAuthKeeperInventoryError();
  const handle = await open(
    privateCandidatePath(root, lease.leaseId),
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(bytes, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await syncDirectory(root);
  active();
}
async function privateGeneration(
  directory: string,
  record: Allocation,
): Promise<RuntimeAuthKeeperLease> {
  const generationStat = await lstat(join(directory, record.leasePin.leaseId));
  verifyOwner(generationStat);
  if (!generationStat.isDirectory())
    throw new RuntimeAuthKeeperInventoryError();
  const index = leaseIndexSchema.parse(
    await readPointer(
      join(dirname(directory), "lease-" + record.leasePin.leaseId),
    ),
  );
  if (!isDeepStrictEqual(index, indexRecord(record)))
    throw new RuntimeAuthKeeperInventoryError();
  const lease = runtimeAuthKeeperLeaseSchema.parse(
    JSON.parse(
      await boundedPrivateFile(
        join(directory, record.leasePin.leaseId, "lease.json"),
        RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES,
      ),
    ),
  );
  if (
    !isDeepStrictEqual(lease.attemptPin, record.attemptPin) ||
    lease.attemptPinHash !== record.attemptPinHash ||
    !isDeepStrictEqual(lease.leasePin, record.leasePin) ||
    lease.leasePinHash !== record.leasePinHash
  )
    throw new RuntimeAuthKeeperInventoryError();
  return lease;
}
function validateOriginalRenewal(record: Allocation, now: number): void {
  const { attemptPin: attempt, renewalAuthority: renewal } = record;
  if (renewal === null) return;
  const grant = renewal.grant;
  if (
    grant.expiresAt <= now ||
    grant.nextAttemptPinHash !== record.attemptPinHash ||
    grant.hostId !== attempt.hostId ||
    grant.providerId !== attempt.providerId ||
    grant.profileId !== attempt.profileId ||
    grant.currentEnrollmentId !== attempt.originalEnrollmentId ||
    grant.currentHostSessionId !== attempt.originalHostSessionId ||
    grant.currentDaemonIncarnation !== attempt.originalDaemonIncarnation
  )
    throw new RuntimeAuthKeeperInventoryError();
}
async function verifyPredecessor(
  directory: string,
  previous: Allocation,
  renewal: InternalProviderAuthKeeperRenewalAuthority,
  active: () => void,
): Promise<void> {
  const { previousProof, retirementCas, grant } = renewal;
  if (
    grant.previousLeaseId !== previous.leasePin.leaseId ||
    grant.previousAttemptPinHash !== previous.attemptPinHash ||
    retirementCas.leasePinHash !== previous.leasePinHash ||
    retirementCas.evidenceDigest !==
      createHash("sha256")
        .update(internalProviderAuthKeeperProofFactHashInput(previousProof))
        .digest("hex")
  )
    throw new RuntimeAuthKeeperInventoryError();
  const lease = await privateGeneration(directory, previous);
  active();
  if (previousProof.kind === "no-created") {
    const decision =
      await internal_DO_NOT_USE_runtimeAuthKeeperReadNoCreateDecision({
        directory: join(directory, previous.leasePin.leaseId),
        capability: lease.capability,
        attemptPinHash: previous.attemptPinHash,
        leasePinHash: previous.leasePinHash,
        stopAt: performance.now() + 5000,
      });
    if (!isDeepStrictEqual(decision, previousProof.decision))
      throw new RuntimeAuthKeeperInventoryError();
  } else {
    const sealed = z
      .strictObject({
        evidence: internalProviderAuthKeeperNativeRetirementEvidenceSchema,
        mac: z.string().regex(/^[a-f0-9]{64}$/u),
      })
      .parse(
        JSON.parse(
          await boundedPrivateFile(
            join(directory, previous.leasePin.leaseId, "retirement-fact"),
            RUNTIME_AUTH_KEEPER_MAX_FRAME_BYTES,
          ),
        ),
      );
    const expected = createHmac("sha256", Buffer.from(lease.capability, "hex"))
      .update(internalProviderAuthKeeperProofFactHashInput(sealed.evidence))
      .digest("hex");
    if (
      !timingSafeEqual(
        Buffer.from(expected, "hex"),
        Buffer.from(sealed.mac, "hex"),
      ) ||
      internalProviderAuthKeeperProofFactHashInput(sealed.evidence) !==
        internalProviderAuthKeeperProofFactHashInput(previousProof)
    )
      throw new RuntimeAuthKeeperInventoryError();
  }
  active();
}
async function allocateGeneration(
  root: string,
  lease: RuntimeAuthKeeperLease,
  renewalAuthority: InternalProviderAuthKeeperRenewalAuthority | null,
  role: "owner" | "cleanup",
  active: () => void,
): Promise<{ record: Allocation; installed: boolean; directory: string }> {
  const directory = join(root, attemptProfileKey(lease.attemptPin));
  let history: Awaited<ReturnType<typeof committedHistory>>;
  try {
    await profileStageDirectory(root, lease.attemptPin, false, active);
    history = await committedHistory(directory, lease.attemptPin, active);
  } catch (error) {
    if (!isCode(error, "ENOENT")) throw error;
    history = { head: undefined, matches: [] };
  }
  const current = history.head;
  const existing = history.matches[0];
  if (existing !== undefined) {
    if (!isDeepStrictEqual(existing.attemptPin, lease.attemptPin))
      throw new RuntimeAuthKeeperInventoryError();
    return { record: existing, installed: false, directory };
  }
  if ((current === undefined) !== (renewalAuthority === null))
    throw new RuntimeAuthKeeperInventoryError();
  if (current !== undefined) {
    if (
      renewalAuthority === null ||
      lease.attemptPin.generation !== current.attemptPin.generation + 1
    )
      throw new RuntimeAuthKeeperInventoryError();
    await verifyPredecessor(directory, current, renewalAuthority, active);
  }
  const indexed = await indexedCandidates(root, lease.attemptPin, active);
  if (indexed.length > 0) {
    if (role !== "cleanup" || indexed.length !== 1)
      throw new RuntimeAuthKeeperInventoryError();
    const recovered = indexed[0];
    if (
      recovered === undefined ||
      !isDeepStrictEqual(recovered.renewalAuthority, renewalAuthority)
    )
      throw new RuntimeAuthKeeperInventoryError();
    await readPreparedGeneration(directory, recovered);
    active();
    await profileStageDirectory(root, lease.attemptPin, true, active);
    await placeGeneration(directory, recovered, active);
    await profileDirectory(root, lease.attemptPin, true, active);
    const destination =
      current === undefined
        ? "head"
        : "successor-of-" + current.leasePin.leaseId;
    await immutablePointer(directory, destination, recovered, active);
    const winner = allocationSchema.parse(
      await readPointer(join(directory, destination)),
    );
    verifyAllocation(winner);
    if (
      winner.attemptPinHash !== lease.attemptPinHash ||
      !isDeepStrictEqual(winner.attemptPin, lease.attemptPin)
    )
      throw new RuntimeAuthKeeperInventoryError();
    active();
    return { record: winner, installed: false, directory };
  }
  const record = allocationSchema.parse({
    version: 2,
    attemptPin: lease.attemptPin,
    attemptPinHash: lease.attemptPinHash,
    leasePin: lease.leasePin,
    leasePinHash: lease.leasePinHash,
    renewalAuthority,
    role,
  });
  verifyAllocation(record);
  await stagePrivateLease(root, lease, active);
  const indexedHere = await immutablePointer(
    root,
    "lease-" + lease.leaseId,
    indexRecord(record),
    active,
  );
  if (!indexedHere) {
    const collision = leaseIndexSchema.parse(
      await readPointer(join(root, "lease-" + lease.leaseId)),
    );
    if (!isDeepStrictEqual(collision, indexRecord(record))) {
      await rm(privateCandidatePath(root, lease.leaseId));
      await syncDirectory(root);
    }
    throw new RuntimeAuthKeeperInventoryError();
  }
  await profileStageDirectory(root, lease.attemptPin, true, active);
  await placeGeneration(directory, record, active);
  await profileDirectory(root, lease.attemptPin, true, active);
  const name =
    current === undefined ? "head" : "successor-of-" + current.leasePin.leaseId;
  const installed = await immutablePointer(directory, name, record, active);
  const winner = allocationSchema.parse(
    await readPointer(join(directory, name)),
  );
  verifyAllocation(winner);
  if (
    winner.attemptPinHash !== lease.attemptPinHash ||
    !isDeepStrictEqual(winner.attemptPin, lease.attemptPin)
  )
    throw new RuntimeAuthKeeperInventoryError();
  active();
  return { record: winner, installed, directory };
}
export class RuntimeAuthKeeperInventory {
  private constructor(private readonly root: string) {}
  static async open(path: string): Promise<RuntimeAuthKeeperInventory> {
    const root = await privateRoot(path, false);
    const active = effectBudget(performance.now() + 10_000);
    await validateInventoryRoot(root, active);
    return new RuntimeAuthKeeperInventory(root);
  }
  async discoverAttempt(
    input: InternalProviderAuthKeeperAttemptPin,
  ): Promise<readonly RuntimeAuthKeeperDiscovery[]> {
    const active = effectBudget(performance.now() + 10_000);
    const attempt = internalProviderAuthKeeperAttemptPinSchema.parse(input);
    let directory: string;
    try {
      directory = await profileDirectory(this.root, attempt, false, active);
    } catch (error) {
      if (isCode(error, "ENOENT")) return [];
      throw error;
    }
    const history = await committedHistory(directory, attempt, active);
    const hash = effectHash(
      INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
      attempt,
    );
    const matches = history.matches.filter(
      (record) => record.attemptPinHash === hash,
    );
    if (
      matches.some((record) => !isDeepStrictEqual(record.attemptPin, attempt))
    )
      throw new RuntimeAuthKeeperInventoryError();
    const results = [];
    for (const record of matches.slice(0, 2)) {
      results.push(discovery(await privateGeneration(directory, record)));
      active();
    }
    return results;
  }
  async inspect(): Promise<readonly RuntimeAuthKeeperDiscovery[]> {
    const active = effectBudget(performance.now() + 10_000);
    return (await validateInventoryRoot(this.root, active)).map(discovery);
  }
  static async prepareCleanup(
    path: string,
    authority: RuntimeAuthKeeperCleanupPreparationAuthority,
  ): Promise<InternalProviderAuthKeeperCleanupPreparationResult> {
    const active = () => {
      internal_DO_NOT_USE_runtimeAuthKeeperReadCleanupPreparationAuthority(
        authority,
      );
    };
    const request =
      internal_DO_NOT_USE_runtimeAuthKeeperReadCleanupPreparationAuthority(
        authority,
      );
    const attempt = request.attemptPin;
    const leaseId = randomUUID();
    const leasePin = internalProviderAuthKeeperLeasePinSchema.parse({
      version: 1,
      attemptPinHash: request.attemptPinHash,
      leaseId,
      keeperIncarnation: randomUUID(),
      anchorIncarnation: randomUUID(),
      workerIncarnation: randomUUID(),
    });
    const now = Date.now();
    const lease = runtimeAuthKeeperLeaseSchema.parse({
      protocolVersion: 2,
      leaseId: leasePin.leaseId,
      keeperIncarnation: leasePin.keeperIncarnation,
      anchorIncarnation: leasePin.anchorIncarnation,
      workerIncarnation: leasePin.workerIncarnation,
      identity: {
        hostId: attempt.hostId,
        originalEnrollmentId: attempt.originalEnrollmentId,
        originalHostSessionId: attempt.originalHostSessionId,
        profileId: attempt.profileId,
        profileFingerprint: null,
        providerId: attempt.providerId,
        launchDigest: attempt.launchDigest,
      },
      attemptPin: attempt,
      attemptPinHash: request.attemptPinHash,
      leasePin,
      leasePinHash: effectHash(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
        leasePin,
      ),
      binding: null,
      endpointId: randomUUID(),
      capability:
        randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", ""),
      phase: "prepared",
      terminalProofId: null,
      createdAt: now,
      updatedAt: now,
    });
    active();
    const root = await privateRoot(path, true);
    active();
    const result = await allocateGeneration(
      root,
      lease,
      request.renewalAuthority,
      "cleanup",
      active,
    );
    active();
    return internalProviderAuthKeeperCleanupPreparationResultSchema.parse({
      kind: "prepared-cleanup",
      attemptPinHash: result.record.attemptPinHash,
      leasePin: result.record.leasePin,
      leasePinHash: result.record.leasePinHash,
      bindingObservation: result.installed
        ? { kind: "observed", binding: null }
        : { kind: "uncertain" },
    });
  }
}
export class RuntimeAuthKeeperLeaseWriter {
  private tail: Promise<void> = Promise.resolve();
  private poisoned = false;
  private constructor(
    private readonly root: string,
    private readonly directory: string,
    private current: RuntimeAuthKeeperLease,
  ) {}
  static async reserve(
    path: string,
    input: RuntimeAuthKeeperLease,
    options: {
      renewalAuthority: InternalProviderAuthKeeperRenewalAuthority | null;
      isCurrent: () => boolean;
    },
  ): Promise<RuntimeAuthKeeperLeaseWriter> {
    const budget = effectBudget(performance.now() + 10_000);
    const active = () => {
      budget();
      if (!options.isCurrent()) throw new RuntimeAuthKeeperInventoryError();
    };
    active();
    const lease = runtimeAuthKeeperLeaseSchema.parse(input);
    const renewal =
      options.renewalAuthority === null
        ? null
        : internalProviderAuthKeeperRenewalAuthoritySchema.parse(
            options.renewalAuthority,
          );
    const record = allocationSchema.parse({
      version: 2,
      attemptPin: lease.attemptPin,
      attemptPinHash: lease.attemptPinHash,
      leasePin: lease.leasePin,
      leasePinHash: lease.leasePinHash,
      renewalAuthority: renewal,
      role: "owner",
    });
    verifyAllocation(record);
    validateOriginalRenewal(record, Date.now());
    if (
      lease.phase !== "prepared" ||
      lease.binding !== null ||
      lease.terminalProofId !== null ||
      lease.attemptPin.deadlineAt <= Date.now()
    )
      throw new RuntimeAuthKeeperInventoryError();
    const root = await privateRoot(path, true);
    active();
    await validateInventoryRoot(root, active);
    const result = await allocateGeneration(
      root,
      lease,
      renewal,
      "owner",
      active,
    );
    active();
    if (
      !result.installed ||
      result.record.role !== "owner" ||
      !isDeepStrictEqual(result.record.leasePin, lease.leasePin)
    )
      throw new RuntimeAuthKeeperInventoryError();
    const writer = new RuntimeAuthKeeperLeaseWriter(
      root,
      join(result.directory, lease.leaseId),
      lease,
    );
    originalWriters.set(writer, options.isCurrent);
    return writer;
  }
  assertOriginalOwnerEligibility(): void {
    const current = originalWriters.get(this);
    if (current === undefined || !current() || this.poisoned)
      throw new RuntimeAuthKeeperInventoryError();
  }
  assertCurrent(): Promise<void> {
    const operation = this.tail.then(async () => {
      const owner = originalWriters.get(this);
      if (owner === undefined || this.poisoned)
        throw new RuntimeAuthKeeperInventoryError();
      const eligible = owner();
      const active = effectBudget(performance.now() + 5000);
      const profile = await profileDirectory(
        this.root,
        this.current.attemptPin,
        false,
        active,
      );
      const head = (
        await committedHistory(profile, this.current.attemptPin, active)
      ).head;
      if (
        head?.leasePin.leaseId !== this.current.leaseId ||
        !isDeepStrictEqual(await privateGeneration(profile, head), this.current)
      )
        throw new RuntimeAuthKeeperInventoryError();
      active();
      if (originalWriters.get(this) !== owner || this.poisoned)
        throw new RuntimeAuthKeeperInventoryError();
      if (!eligible || !owner())
        throw new RuntimeAuthKeeperOwnerIneligibleError();
    });
    this.tail = operation.catch(() => undefined);
    return operation;
  }
  snapshot(): RuntimeAuthKeeperDiscovery {
    return discovery(structuredClone(this.current));
  }
  privateSnapshot(): RuntimeAuthKeeperLease {
    this.assertOriginalOwnerEligibility();
    return structuredClone(this.current);
  }
  effectDirectory(): string {
    if (!originalWriters.has(this)) throw new RuntimeAuthKeeperInventoryError();
    return this.directory;
  }
  update(input: RuntimeAuthKeeperLease): Promise<void> {
    let next: RuntimeAuthKeeperLease;
    try {
      next = runtimeAuthKeeperLeaseSchema.parse(input);
    } catch {
      return Promise.reject(new RuntimeAuthKeeperInventoryError());
    }
    const operation = this.tail.then(async () => {
      if (!originalWriters.has(this) || this.poisoned)
        throw new RuntimeAuthKeeperInventoryError();
      if (next.phase === "prepared" || next.phase === "bound")
        this.assertOriginalOwnerEligibility();
      if (
        !isDeepStrictEqual(this.current.leasePin, next.leasePin) ||
        !isDeepStrictEqual(this.current.attemptPin, next.attemptPin) ||
        this.current.leasePinHash !== next.leasePinHash ||
        this.current.attemptPinHash !== next.attemptPinHash ||
        this.current.capability !== next.capability ||
        this.current.endpointId !== next.endpointId ||
        this.current.createdAt !== next.createdAt ||
        next.updatedAt < this.current.updatedAt ||
        !validTransition(this.current, next) ||
        (this.current.binding !== null &&
          !isDeepStrictEqual(this.current.binding, next.binding)) ||
        (this.current.identity.profileFingerprint !== null &&
          this.current.identity.profileFingerprint !==
            next.identity.profileFingerprint)
      )
        throw new RuntimeAuthKeeperInventoryError();
      try {
        await writeLease(this.directory, next);
        this.current = next;
      } catch {
        this.poisoned = true;
        throw new RuntimeAuthKeeperInventoryError();
      }
    });
    this.tail = operation.catch(() => undefined);
    return operation;
  }
  async persistNativeRetirementEvidence(
    input: InternalProviderAuthKeeperNativeRetirementEvidence,
  ): Promise<void> {
    if (!originalWriters.has(this)) throw new RuntimeAuthKeeperInventoryError();
    const evidence =
      internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse(input);
    if (
      evidence.attemptPinHash !== this.current.attemptPinHash ||
      evidence.leaseId !== this.current.leaseId ||
      evidence.keeperIncarnation !== this.current.keeperIncarnation ||
      evidence.anchorIncarnation !== this.current.anchorIncarnation ||
      evidence.workerIncarnation !== this.current.workerIncarnation ||
      !isDeepStrictEqual(evidence.binding, this.current.binding)
    )
      throw new RuntimeAuthKeeperInventoryError();
    const sealed = {
      evidence,
      mac: createHmac("sha256", Buffer.from(this.current.capability, "hex"))
        .update(internalProviderAuthKeeperProofFactHashInput(evidence))
        .digest("hex"),
    };
    const handle = await open(
      join(this.directory, "retirement-fact"),
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(internalProviderAuthKeeperCanonicalJson(sealed));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await syncDirectory(this.directory);
  }
}

export async function internal_DO_NOT_USE_runtimeAuthKeeperReadLeaseByPins(options: {
  inventoryRoot: string;
  attemptPin: InternalProviderAuthKeeperAttemptPin;
  attemptPinHash: string;
  leasePin: z.infer<typeof internalProviderAuthKeeperLeasePinSchema>;
  leasePinHash: string;
}): Promise<RuntimeAuthKeeperLease> {
  const active = effectBudget(performance.now() + 10_000);
  const root = await privateRoot(options.inventoryRoot, false);
  const attempt = internalProviderAuthKeeperAttemptPinSchema.parse(
    options.attemptPin,
  );
  const pin = internalProviderAuthKeeperLeasePinSchema.parse(options.leasePin);
  if (
    options.attemptPinHash !==
      effectHash(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt, attempt) ||
    pin.attemptPinHash !== options.attemptPinHash ||
    options.leasePinHash !==
      effectHash(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin, pin)
  )
    throw new RuntimeAuthKeeperInventoryError();
  const directory = await profileDirectory(root, attempt, false, active);
  const { matches } = await committedHistory(directory, attempt, active);
  const record = matches.find(
    (value) =>
      value.leasePinHash === options.leasePinHash &&
      isDeepStrictEqual(value.leasePin, pin) &&
      isDeepStrictEqual(value.attemptPin, attempt),
  );
  if (record === undefined) throw new RuntimeAuthKeeperInventoryError();
  const lease = await privateGeneration(directory, record);
  active();
  return lease;
}

export async function internal_DO_NOT_USE_runtimeAuthKeeperReadOwnedSpawnFence(options: {
  directory: string;
  expected: InternalProviderAuthKeeperSpawnFence;
  capability: string;
  stopAt: number;
}): Promise<InternalProviderAuthKeeperSpawnFence> {
  const active = effectBudget(options.stopAt);
  const expected = internalProviderAuthKeeperSpawnFenceSchema.parse(
    options.expected,
  );
  active();
  const directory = await effectDirectory(options.directory);
  active();
  const record = await readEffectRecord(directory);
  verifyEffectRecord(record, options.capability);
  if ("payload" in record || !isDeepStrictEqual(record, expected))
    throw new RuntimeAuthKeeperInventoryError();
  active();
  return record;
}
