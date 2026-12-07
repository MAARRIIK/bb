import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperHashInput,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  RuntimeAuthKeeperInventory,
  RuntimeAuthKeeperLeaseWriter,
} from "./runtime-auth-keeper-inventory.js";
import { keeperV2Lease } from "./test/runtime-auth-keeper-v2-fixture.js";
const control = vi.hoisted<{
  stagePath: string;
  indexPath: string;
  missingGeneration: string;
  stageEnter(): void;
  stageWait: Promise<void>;
  indexEnter(): void;
  indexWait: Promise<void>;
  readEnter(): void;
  readWait: Promise<void>;
  enumerateRoot: string;
  pauseAfter: number;
  observed: string[];
}>(() => ({
  stagePath: "",
  indexPath: "",
  missingGeneration: "",
  stageEnter: () => undefined,
  stageWait: Promise.resolve(),
  indexEnter: () => undefined,
  indexWait: Promise.resolve(),
  readEnter: () => undefined,
  readWait: Promise.resolve(),
  enumerateRoot: "",
  pauseAfter: 0,
  observed: [],
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (args[0] === control.stagePath) {
        control.stagePath = "";
        control.stageEnter();
        await control.stageWait;
      }
      return actual.open(...args);
    },
    link: async (...args: Parameters<typeof actual.link>) => {
      const result = await actual.link(...args);
      if (args[1] === control.indexPath) {
        control.indexPath = "";
        control.indexEnter();
        await control.indexWait;
      }
      return result;
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      try {
        return await actual.lstat(...args);
      } catch (error) {
        if (
          args[0] === control.missingGeneration &&
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          control.missingGeneration = "";
          control.readEnter();
          await control.readWait;
        }
        throw error;
      }
    },
    opendir: async (...args: Parameters<typeof actual.opendir>) => {
      if (args[0] !== control.enumerateRoot) return actual.opendir(...args);
      control.enumerateRoot = "";
      const directory = await actual.opendir(args[0], { bufferSize: 1 });
      const iterate = directory[Symbol.asyncIterator].bind(directory);
      const pauseAfter = control.pauseAfter;
      Object.defineProperty(directory, Symbol.asyncIterator, {
        value: async function* () {
          let count = 0;
          for await (const entry of iterate()) {
            control.observed.push(entry.name);
            yield entry;
            count += 1;
            if (count === pauseAfter) {
              control.readEnter();
              await control.readWait;
            }
          }
        },
      });
      return directory;
    },
  };
});
function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}
function hash(domain: string, value: unknown) {
  return createHash("sha256")
    .update(internalProviderAuthKeeperHashInput(domain, value))
    .digest("hex");
}
function profileKey(lease: ReturnType<typeof keeperV2Lease>) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        lease.identity.hostId,
        lease.identity.providerId,
        lease.identity.profileId,
      ]),
    )
    .digest("hex");
}
function contender(first: ReturnType<typeof keeperV2Lease>) {
  const second = keeperV2Lease();
  second.attemptPin = structuredClone(first.attemptPin);
  second.attemptPinHash = first.attemptPinHash;
  second.identity = structuredClone(first.identity);
  second.leasePin.attemptPinHash = first.attemptPinHash;
  second.leasePinHash = hash(
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
    second.leasePin,
  );
  return second;
}
function distinctProfile() {
  const lease = keeperV2Lease();
  lease.identity.profileId = "profile_22222222-2222-4222-8222-222222222222";
  lease.attemptPin.profileId = lease.identity.profileId;
  lease.attemptPinHash = hash(
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
    lease.attemptPin,
  );
  lease.leasePin.attemptPinHash = lease.attemptPinHash;
  lease.leasePinHash = hash(
    INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
    lease.leasePin,
  );
  return lease;
}
function reserve(root: string, lease: ReturnType<typeof keeperV2Lease>) {
  return RuntimeAuthKeeperLeaseWriter.reserve(root, lease, {
    renewalAuthority: null,
    isCurrent: () => true,
  });
}
it("accepts the actual competing fixed-head winner absent from an earlier positive index snapshot without giving its loser an owner writer", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "bb-keeper-enumeration-winner-")),
  );
  const inventory = join(root, "inventory");
  const first = keeperV2Lease();
  const second = contender(first);
  const stageEntered = latch(),
    stageReleased = latch();
  const indexEntered = latch(),
    indexReleased = latch();
  const readEntered = latch(),
    readReleased = latch();
  let firstOutcome: Promise<RuntimeAuthKeeperLeaseWriter | null> | null = null;
  let secondOutcome: Promise<RuntimeAuthKeeperLeaseWriter | null> | null = null;
  let observed: Promise<RuntimeAuthKeeperInventory | null> | null = null;
  try {
    control.stagePath = join(inventory, ".lease-candidate-" + second.leaseId);
    control.stageEnter = stageEntered.resolve;
    control.stageWait = stageReleased.promise;
    secondOutcome = reserve(inventory, second).catch(() => null);
    await stageEntered.promise;
    control.indexPath = join(inventory, "lease-" + first.leaseId);
    control.indexEnter = indexEntered.resolve;
    control.indexWait = indexReleased.promise;
    firstOutcome = reserve(inventory, first).catch(() => null);
    await indexEntered.promise;
    control.missingGeneration = join(
      inventory,
      profileKey(first),
      first.leaseId,
    );
    control.readEnter = readEntered.resolve;
    control.readWait = readReleased.promise;
    observed = RuntimeAuthKeeperInventory.open(inventory).catch(() => null);
    await readEntered.promise;
    stageReleased.resolve();
    const winner = await secondOutcome;
    expect(winner?.snapshot().leaseId).toBe(second.leaseId);
    readReleased.resolve();
    const opened = await observed;
    indexReleased.resolve();
    expect(await firstOutcome).toBeNull();
    expect(opened).not.toBeNull();
    expect(await opened?.inspect()).toEqual([winner?.snapshot()]);
    await reserve(inventory, distinctProfile());
    expect(
      await (await RuntimeAuthKeeperInventory.open(inventory)).inspect(),
    ).toHaveLength(2);
  } finally {
    stageReleased.resolve();
    indexReleased.resolve();
    readReleased.resolve();
    control.stagePath = "";
    control.indexPath = "";
    control.missingGeneration = "";
    await firstOutcome;
    await secondOutcome;
    await observed;
    await rm(root, { recursive: true, force: true });
  }
});
it.each([1, 2])(
  "keeps actual incremental directory observations valid while a new profile publishes after entry %s",
  async (pauseAfter) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "bb-keeper-enumeration-stream-")),
    );
    const inventory = join(root, "inventory");
    const first = keeperV2Lease();
    const second = distinctProfile();
    const entered = latch(),
      released = latch();
    let pending: Promise<RuntimeAuthKeeperInventory | null> | null = null;
    try {
      await reserve(inventory, first);
      control.enumerateRoot = inventory;
      control.pauseAfter = pauseAfter;
      control.observed = [];
      control.readEnter = entered.resolve;
      control.readWait = released.promise;
      pending = RuntimeAuthKeeperInventory.open(inventory).catch(() => null);
      await entered.promise;
      await reserve(inventory, second);
      released.resolve();
      const opened = await pending;
      const directorySeen = control.observed.includes(profileKey(second));
      const indexSeen = control.observed.includes("lease-" + second.leaseId);
      console.info("actual-root-enumeration", JSON.stringify({
        pauseAfter, directorySeen, indexSeen,
        newRootSlotSeen: control.observed.includes("slot-001"),
      }));
      expect(opened).not.toBeNull();
      expect(await opened?.inspect()).toHaveLength(2);
    } finally {
      released.resolve();
      control.enumerateRoot = "";
      await pending;
      await rm(root, { recursive: true, force: true });
    }
  },
);
