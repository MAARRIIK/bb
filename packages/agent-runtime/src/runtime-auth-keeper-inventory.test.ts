import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperHashInput,
} from "@bb/domain/internal-provider-auth-keeper";
import { runtimeAuthKeeperLeaseSchema } from "./runtime-auth-keeper-protocol.js";
import { keeperV2Lease } from "./test/runtime-auth-keeper-v2-fixture.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  RuntimeAuthKeeperInventory,
  RuntimeAuthKeeperLeaseWriter,
} from "./runtime-auth-keeper-inventory.js";
import type { RuntimeAuthKeeperLease } from "./runtime-auth-keeper-protocol.js";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bb-auth-inventory-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "keepers");
  await mkdir(directory, { mode: 0o700 });
  const inventory = await RuntimeAuthKeeperInventory.open(directory);
  const lease = keeperV2Lease();
  lease.identity.profileFingerprint = "a".repeat(64);
  lease.createdAt = 1;
  lease.updatedAt = 1;
  return { root, directory, inventory, lease };
}

async function reserve(directory: string, lease: RuntimeAuthKeeperLease) {
  return RuntimeAuthKeeperLeaseWriter.reserve(directory, lease, {
    renewalAuthority: null,
    isCurrent: () => true,
  });
}
function otherLease(
  lease: RuntimeAuthKeeperLease,
  profileId = lease.identity.profileId,
  leaseId: string = randomUUID(),
): RuntimeAuthKeeperLease {
  const fresh = keeperV2Lease();
  const attemptPin = { ...lease.attemptPin, profileId };
  const hash = (domain: string, value: unknown) =>
    createHash("sha256").update(internalProviderAuthKeeperHashInput(domain, value)).digest("hex");
  const attemptPinHash = hash(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt, attemptPin);
  const leasePin = { ...fresh.leasePin, attemptPinHash, leaseId };
  return runtimeAuthKeeperLeaseSchema.parse({
    ...fresh,
    leaseId,
    identity: { ...lease.identity, profileId },
    attemptPin,
    attemptPinHash,
    leasePin,
    leasePinHash: hash(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin, leasePin),
    createdAt: lease.createdAt,
    updatedAt: lease.updatedAt,
  });
}
function bindingFor(lease: RuntimeAuthKeeperLease) {
  return {
    ownerServerEpoch: lease.attemptPin.originalOwnerServerEpoch,
    runId: lease.attemptPin.runId,
    generation: lease.attemptPin.generation,
    bridgeEpoch: randomUUID(),
    deadlineAt: lease.attemptPin.deadlineAt,
  };
}

it("retains an exclusive profile reservation across fresh inventory instances without blocking another profile", async () => {
  const f = await fixture();
  await reserve(f.directory, f.lease);
  const recovered = await RuntimeAuthKeeperInventory.open(f.directory);
  await expect(reserve(f.directory, otherLease(f.lease))).rejects.toThrow();
  const other = otherLease(f.lease, "profile_00000000-0000-4000-8000-000000000002");
  await reserve(f.directory, other);
  expect(await recovered.inspect()).toHaveLength(2);
});

it("preserves original enrollment and immutable admission through retirement metadata transitions", async () => {
  const f = await fixture();
  const writer = await reserve(f.directory, f.lease);
  const binding = bindingFor(f.lease);
  const bound: RuntimeAuthKeeperLease = {
    ...f.lease,
    binding,
    phase: "bound",
    updatedAt: 2,
  };
  await writer.update(bound);
  await expect(
    writer.update({
      ...bound,
      identity: { ...bound.identity, originalEnrollmentId: "new-enrollment" },
      updatedAt: 3,
    }),
  ).rejects.toThrow();
  await expect(
    writer.update({
      ...bound,
      binding: { ...binding, generation: 2 },
      updatedAt: 3,
    }),
  ).rejects.toThrow();
  await expect(
    writer.update({
      ...bound,
      phase: "retired",
      terminalProofId: randomUUID(),
      updatedAt: 3,
    }),
  ).rejects.toThrow();
  expect(await f.inventory.inspect()).toEqual([writer.snapshot()]);
});

it("treats a terminal journal as discovery metadata and retains its reservation after reopening", async () => {
  const f = await fixture();
  const writer = await reserve(f.directory, f.lease);
  const binding = bindingFor(f.lease);
  const bound: RuntimeAuthKeeperLease = {
    ...f.lease,
    binding,
    phase: "bound",
    updatedAt: 2,
  };
  await writer.update(bound);
  await writer.update({ ...bound, phase: "retiring", updatedAt: 3 });
  const retired: RuntimeAuthKeeperLease = {
    ...bound,
    phase: "retired",
    terminalProofId: randomUUID(),
    updatedAt: 4,
  };
  await writer.update(retired);
  const recovered = await RuntimeAuthKeeperInventory.open(f.directory);
  expect(await recovered.inspect()).toEqual([writer.snapshot()]);
  await expect(reserve(f.directory, otherLease(f.lease))).rejects.toThrow();
});

it("denies the entire startup barrier for corrupt, incomplete or symlinked inventory instead of ignoring it", async () => {
  const f = await fixture();
  await reserve(f.directory, f.lease);
  const entry = (await readdir(f.directory)).find((name) => /^[a-f0-9]{64}$/u.test(name));
  if (entry === undefined) throw new Error("Missing fixture lease");
  const leasePath = join(f.directory, entry, f.lease.leaseId, "lease.json");
  await writeFile(leasePath, "{" + "x".repeat(17_000));
  await expect(RuntimeAuthKeeperInventory.open(f.directory)).rejects.toThrow();
  await rm(join(f.directory, entry), { recursive: true });
  await mkdir(join(f.directory, "c".repeat(64)), { mode: 0o700 });
  await expect(RuntimeAuthKeeperInventory.open(f.directory)).rejects.toThrow();
  await rm(join(f.directory, "c".repeat(64)), { recursive: true });
  await symlink(f.root, join(f.directory, "d".repeat(64)));
  await expect(RuntimeAuthKeeperInventory.open(f.directory)).rejects.toThrow();
});

it("never exposes writer authority or private capability through two independent discovery readers", async () => {
  const f = await fixture();
  await reserve(f.directory, f.lease);
  const [first, second] = await Promise.all([
    RuntimeAuthKeeperInventory.open(f.directory),
    RuntimeAuthKeeperInventory.open(f.directory),
  ]);
  for (const reader of [first, second]) {
    expect("update" in reader).toBe(false);
    expect("reserve" in reader).toBe(false);
    expect(JSON.stringify(await reader.inspect())).not.toContain(f.lease.capability);
    expect(await reader.inspect()).toEqual([
      expect.not.objectContaining({ capability: expect.anything() }),
    ]);
  }
});

it("serializes parallel conflicting bindings and rejects a stale bound update after retirement starts", async () => {
  const f = await fixture();
  const writer = await reserve(f.directory, f.lease);
  const binding = bindingFor(f.lease);
  const first: RuntimeAuthKeeperLease = {
    ...f.lease,
    phase: "bound",
    binding,
    updatedAt: 2,
  };
  const second: RuntimeAuthKeeperLease = {
    ...first,
    binding: { ...binding, bridgeEpoch: randomUUID() },
  };
  const results = await Promise.allSettled([writer.update(first), writer.update(second)]);
  expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
  const retiring: RuntimeAuthKeeperLease = {
    ...first,
    phase: "retiring",
    updatedAt: 3,
  };
  await writer.update(retiring);
  await expect(writer.update({ ...first, updatedAt: 4 })).rejects.toThrow();
  expect(await f.inventory.inspect()).toEqual([writer.snapshot()]);
  expect(writer.snapshot().phase).toBe("retiring");
});

it("prevents duplicate lease identity on distinct profiles without poisoning valid inventory", async () => {
  const f = await fixture();
  const other = otherLease(
    f.lease,
    "profile_00000000-0000-4000-8000-000000000002",
    f.lease.leaseId,
  );
  const results = await Promise.allSettled([
    reserve(f.directory, f.lease),
    reserve(f.directory, other),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  await expect(reserve(f.directory, other)).rejects.toThrow();
  expect(await f.inventory.inspect()).toHaveLength(1);
});

it("enforces 128 global reservations under parallel admission of distinct final profiles", async () => {
  const f = await fixture();
  const profile = (index: number): RuntimeAuthKeeperLease =>
    otherLease(f.lease, "profile_00000000-0000-4000-8000-" + String(index).padStart(12, "0"));
  for (let index = 1; index <= 127; index += 1) await reserve(f.directory, profile(index));
  const results = await Promise.allSettled([
    reserve(f.directory, profile(128)),
    reserve(f.directory, profile(129)),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(await f.inventory.inspect()).toHaveLength(128);
}, 30_000);

it("does not create missing inventory through readonly open but durably creates one final root for its sole writer", async () => {
  const f = await fixture();
  const missing = join(f.root, "missing");
  await expect(RuntimeAuthKeeperInventory.open(missing)).rejects.toThrow();
  expect(await readdir(f.root)).not.toContain("missing");
  const writer = await reserve(missing, f.lease);
  expect(await (await RuntimeAuthKeeperInventory.open(missing)).inspect()).toEqual([
    writer.snapshot(),
  ]);
  await expect(reserve(join(f.root, "absent", "nested"), otherLease(f.lease))).rejects.toThrow();
  expect(await readdir(f.root)).not.toContain("absent");
});

it.each([
  "bound-null-binding",
  "bound-null-fingerprint",
  "retired-null-proof",
  "prepared-with-binding",
  "backwards-time",
])("denies persisted crossfield corruption %s at the readonly startup barrier", async (mode) => {
  const f = await fixture();
  await reserve(f.directory, f.lease);
  const directory = (await readdir(f.directory)).find((name) => /^[a-f0-9]{64}$/u.test(name));
  if (directory === undefined) throw new Error("Missing fixture lease");
  const binding = bindingFor(f.lease);
  const invalid = { ...f.lease };
  if (mode === "bound-null-binding") invalid.phase = "bound";
  if (mode === "bound-null-fingerprint") {
    invalid.phase = "bound";
    invalid.binding = binding;
    invalid.identity = { ...invalid.identity, profileFingerprint: null };
  }
  if (mode === "retired-null-proof") invalid.phase = "retired";
  if (mode === "prepared-with-binding") invalid.binding = binding;
  if (mode === "backwards-time") invalid.updatedAt = 0;
  await writeFile(
    join(f.directory, directory, f.lease.leaseId, "lease.json"),
    JSON.stringify(invalid),
    { mode: 0o600 },
  );
  await expect(RuntimeAuthKeeperInventory.open(f.directory)).rejects.toThrow();
});

it("retains a context-only orphan lease before any run is bound and does not infer a native login from retirement metadata", async () => {
  const f = await fixture();
  const contextOnly: RuntimeAuthKeeperLease = {
    ...f.lease,
    identity: { ...f.lease.identity, profileFingerprint: null },
  };
  const writer = await reserve(f.directory, contextOnly);
  await writer.update({ ...contextOnly, phase: "retiring", updatedAt: 2 });
  await writer.update({
    ...contextOnly,
    phase: "retired",
    terminalProofId: randomUUID(),
    updatedAt: 3,
  });
  expect(writer.snapshot().binding).toBeNull();
  expect(writer.snapshot().identity.profileFingerprint).toBeNull();
  expect(await f.inventory.inspect()).toEqual([writer.snapshot()]);
  await expect(reserve(f.directory, otherLease(contextOnly))).rejects.toThrow();
});
