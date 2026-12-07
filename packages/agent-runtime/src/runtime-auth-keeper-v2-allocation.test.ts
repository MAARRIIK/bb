import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import {
  RuntimeAuthKeeperInventory,
  RuntimeAuthKeeperLeaseWriter,
} from "./runtime-auth-keeper-inventory.js";
import { createRuntimeAuthKeeperCleanupPreparationAuthority } from "./runtime-auth-keeper-cleanup-authority.js";
import { keeperV2Lease } from "./test/runtime-auth-keeper-v2-fixture.js";
function authority(lease: ReturnType<typeof keeperV2Lease>) {
  const currentAuthority = {
    hostId: lease.attemptPin.hostId,
    currentEnrollmentId: "rotated:credential",
    currentHostSessionId: "new_session",
    currentDaemonIncarnation: randomUUID(),
  };
  return createRuntimeAuthKeeperCleanupPreparationAuthority({
    request: {
      attemptPin: lease.attemptPin,
      attemptPinHash: lease.attemptPinHash,
      renewalAuthority: null,
      currentAuthority,
    },
    currentAuthority,
    signal: new AbortController().signal,
    isCurrent: () => true,
  });
}
it("returns installed original identities after a competing cleanup preparation and fences only the captured owner", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-keeper-v2-allocation-"));
  const inventory = join(root, "inventory");
  try {
    const lease = keeperV2Lease();
    let current = true;
    const writer = await RuntimeAuthKeeperLeaseWriter.reserve(inventory, lease, {
      renewalAuthority: null,
      isCurrent: () => current,
    });
    const result = await RuntimeAuthKeeperInventory.prepareCleanup(inventory, authority(lease));
    expect(result.kind).toBe("prepared-cleanup");
    if (result.kind !== "prepared-cleanup") throw new Error("Missing actual committed head");
    expect(result.leasePin).toEqual(lease.leasePin);
    expect(result.bindingObservation).toEqual({ kind: "uncertain" });
    expect(
      await (await RuntimeAuthKeeperInventory.open(inventory)).discoverAttempt(lease.attemptPin),
    ).toEqual([writer.snapshot()]);
    await writer.assertCurrent();
    current = false;
    expect(() => writer.assertOriginalOwnerEligibility()).toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("cleanup allocation has no owner writer and exact retries preserve one installed lease and slot", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-keeper-v2-cleanup-"));
  const inventory = join(root, "inventory");
  try {
    const lease = keeperV2Lease();
    const first = await RuntimeAuthKeeperInventory.prepareCleanup(inventory, authority(lease));
    if (first.kind !== "prepared-cleanup") throw new Error("Missing actual cleanup allocation");
    expect(first.bindingObservation).toEqual({ kind: "observed", binding: null });
    const replay = await RuntimeAuthKeeperInventory.prepareCleanup(inventory, authority(lease));
    if (replay.kind !== "prepared-cleanup") throw new Error("Missing exact replay metadata");
    expect(replay.leasePin).toEqual(first.leasePin);
    expect(replay.bindingObservation).toEqual({ kind: "uncertain" });
    await expect(
      RuntimeAuthKeeperLeaseWriter.reserve(inventory, lease, {
        renewalAuthority: null,
        isCurrent: () => true,
      }),
    ).rejects.toThrow();
    expect((await readdir(inventory)).filter((name) => name.startsWith("slot-"))).toHaveLength(1);
    expect("capability" in first).toBe(false);
    expect("writer" in first).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("original-owner deadline expiry cannot block cleanup-only registration under current independent closure", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-keeper-v2-expired-"));
  const inventory = join(root, "inventory");
  try {
    const lease = keeperV2Lease();
    lease.attemptPin.deadlineAt = 1;
    const { internalProviderAuthKeeperHashInput, INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS } =
      await import("@bb/domain/internal-provider-auth-keeper");
    lease.attemptPinHash = createHash("sha256")
      .update(
        internalProviderAuthKeeperHashInput(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
          lease.attemptPin,
        ),
      )
      .digest("hex");
    lease.leasePin.attemptPinHash = lease.attemptPinHash;
    lease.leasePinHash = createHash("sha256")
      .update(
        internalProviderAuthKeeperHashInput(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
          lease.leasePin,
        ),
      )
      .digest("hex");
    await expect(
      RuntimeAuthKeeperLeaseWriter.reserve(inventory, lease, {
        renewalAuthority: null,
        isCurrent: () => true,
      }),
    ).rejects.toThrow();
    const result = await RuntimeAuthKeeperInventory.prepareCleanup(inventory, authority(lease));
    expect(result.kind).toBe("prepared-cleanup");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("legacy profile inventory stays excluded instead of becoming a new owner or no-create proof", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-keeper-v2-legacy-"));
  const inventory = join(root, "inventory");
  try {
    const lease = keeperV2Lease();
    await mkdir(inventory, { mode: 0o700 });
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          lease.identity.hostId,
          lease.identity.providerId,
          lease.identity.profileId,
        ]),
      )
      .digest("hex");
    await mkdir(join(inventory, key), { mode: 0o700 });
    await writeFile(join(inventory, key, "lease.json"), "legacy exclusion\n", { mode: 0o600 });
    await expect(
      RuntimeAuthKeeperLeaseWriter.reserve(inventory, lease, {
        renewalAuthority: null,
        isCurrent: () => true,
      }),
    ).rejects.toThrow();
    await expect(
      RuntimeAuthKeeperInventory.prepareCleanup(inventory, authority(lease)),
    ).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
