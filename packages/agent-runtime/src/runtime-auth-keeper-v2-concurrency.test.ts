import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperHashInput,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  RuntimeAuthKeeperInventory,
  RuntimeAuthKeeperLeaseWriter,
} from "./runtime-auth-keeper-inventory.js";
import { createRuntimeAuthKeeperCleanupPreparationAuthority } from "./runtime-auth-keeper-cleanup-authority.js";
import { keeperV2Lease } from "./test/runtime-auth-keeper-v2-fixture.js";
const control = vi.hoisted<{
  mode: "idle" | "profile" | "root-slot" | "profile-slot";
  profile: string;
  root: string;
  enter(): void;
  wait: Promise<void>;
}>(() => ({
  mode: "idle",
  profile: "",
  root: "",
  enter: () => undefined,
  wait: Promise.resolve(),
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const hold = async () => {
    control.mode = "idle";
    control.enter();
    await control.wait;
  };
  return {
    ...actual,
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      const result = await actual.mkdir(...args);
      if (control.mode === "profile" && args[0] === control.profile) await hold();
      return result;
    },
    link: async (...args: Parameters<typeof actual.link>) => {
      const result = await actual.link(...args);
      const target = args[1];
      if (
        typeof target === "string" &&
        ((control.mode === "root-slot" &&
          dirname(target) === control.root &&
          /^slot-\d{3}$/u.test(target.slice(control.root.length + 1))) ||
          (control.mode === "profile-slot" && target === join(control.profile, "slot")))
      )
        await hold();
      return result;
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
function otherProfile() {
  const lease = keeperV2Lease();
  lease.identity.profileId = "profile_22222222-2222-4222-8222-222222222222";
  lease.attemptPin.profileId = lease.identity.profileId;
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
  return lease;
}
it.each(["profile", "root-slot", "profile-slot"] as const)(
  "keeps a distinct original profile admissible while another valid allocation is paused after %s publication",
  async (mode) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "bb-keeper-parallel-")));
    const inventory = join(root, "inventory");
    const first = keeperV2Lease();
    const second = otherProfile();
    const entered = latch();
    const released = latch();
    let pending: Promise<RuntimeAuthKeeperLeaseWriter> | null = null;
    try {
      const key = createHash("sha256")
        .update(
          JSON.stringify([
            first.identity.hostId,
            first.identity.providerId,
            first.identity.profileId,
          ]),
        )
        .digest("hex");
      control.mode = mode;
      control.profile = join(inventory, key);
      control.root = inventory;
      control.enter = entered.resolve;
      control.wait = released.promise;
      pending = RuntimeAuthKeeperLeaseWriter.reserve(inventory, first, {
        renewalAuthority: null,
        isCurrent: () => true,
      });
      const firstOutcome = pending.then(
        (writer) => ({ ok: true, writer }),
        () => ({ ok: false, writer: null }),
      );
      await entered.promise;
      const secondOutcome = await RuntimeAuthKeeperLeaseWriter.reserve(inventory, second, {
        renewalAuthority: null,
        isCurrent: () => true,
      }).then(
        (writer) => ({ ok: true, writer }),
        () => ({ ok: false, writer: null }),
      );
      released.resolve();
      expect((await firstOutcome).ok).toBe(true);
      expect(secondOutcome.ok).toBe(true);
      expect(await (await RuntimeAuthKeeperInventory.open(inventory)).inspect()).toHaveLength(2);
    } finally {
      released.resolve();
      control.mode = "idle";
      if (pending !== null) await pending.catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  },
);
it("rejects an installed UUID index whose required private profile data disappeared instead of returning empty or registering a fresh lease", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-keeper-index-only-"));
  const inventory = join(root, "inventory");
  const lease = keeperV2Lease();
  try {
    await RuntimeAuthKeeperLeaseWriter.reserve(inventory, lease, {
      renewalAuthority: null,
      isCurrent: () => true,
    });
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          lease.identity.hostId,
          lease.identity.providerId,
          lease.identity.profileId,
        ]),
      )
      .digest("hex");
    await rm(join(inventory, key), { recursive: true });
    for (const name of await readdir(inventory))
      if (name.startsWith("slot-")) await rm(join(inventory, name));
    await expect.soft(RuntimeAuthKeeperInventory.open(inventory)).rejects.toThrow();
    const currentAuthority = {
      hostId: lease.identity.hostId,
      currentEnrollmentId: "rotated:credential",
      currentHostSessionId: "cleanup_session",
      currentDaemonIncarnation: randomUUID(),
    };
    const authority = createRuntimeAuthKeeperCleanupPreparationAuthority({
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
    const result = await RuntimeAuthKeeperInventory.prepareCleanup(inventory, authority).catch(
      () => ({ kind: "uncertain" }),
    );
    expect(result.kind).toBe("uncertain");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
