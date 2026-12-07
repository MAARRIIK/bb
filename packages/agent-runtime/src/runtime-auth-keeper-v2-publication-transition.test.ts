import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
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
import { keeperV2Lease } from "./test/runtime-auth-keeper-v2-fixture.js";
const control = vi.hoisted<{
  publication: "idle" | "profile" | "profile-slot" | "helper";
  observation: "idle" | "slot" | "slot-before" | "head" | "helper";
  root: string;
  profile: string;
  publishEntered(): void;
  publishWait: Promise<void>;
  readEntered(): void;
  readWait: Promise<void>;
}>(() => ({
  publication: "idle",
  observation: "idle",
  root: "",
  profile: "",
  publishEntered: () => undefined,
  publishWait: Promise.resolve(),
  readEntered: () => undefined,
  readWait: Promise.resolve(),
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const holdPublication = async () => {
    control.publication = "idle";
    control.publishEntered();
    await control.publishWait;
  };
  const holdRead = async () => {
    control.observation = "idle";
    control.readEntered();
    await control.readWait;
  };
  return {
    ...actual,
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      const result = await actual.mkdir(...args);
      if (control.publication === "profile" && args[0] === control.profile)
        await holdPublication();
      return result;
    },
    link: async (...args: Parameters<typeof actual.link>) => {
      const result = await actual.link(...args);
      const target = args[1];
      if (
        typeof target === "string" &&
        ((control.publication === "profile-slot" &&
          target === join(control.profile, "slot")) ||
          (control.publication === "helper" &&
            dirname(target) === control.root &&
            /^lease-[a-f0-9-]{36}$/u.test(
              target.slice(control.root.length + 1),
            )))
      )
        await holdPublication();
      return result;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      if (control.observation === "slot-before" && args[0] === join(control.profile, "slot"))
        await holdRead();
      try {
        return await actual.open(...args);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT" &&
          ((control.observation === "slot" &&
            args[0] === join(control.profile, "slot")) ||
            (control.observation === "head" &&
              args[0] === join(control.profile, "head")))
        )
          await holdRead();
        throw error;
      }
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const path = args[0];
      if (
        control.observation === "helper" &&
        typeof path === "string" &&
        dirname(path) === control.root &&
        /^\.allocation-candidate-[a-f0-9-]{36}$/u.test(
          path.slice(control.root.length + 1),
        )
      )
        await holdRead();
      return actual.lstat(...args);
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
it.each([
  { publication: "profile", observation: "slot" },
  { publication: "profile", observation: "slot-before" },
  { publication: "profile-slot", observation: "head" },
  { publication: "helper", observation: "helper" },
] as const)(
  "keeps distinct admission valid when $observation observation races completed authoritative publication",
  async ({ publication, observation }) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "bb-keeper-transition-")),
    );
    const inventory = join(root, "inventory");
    const first = keeperV2Lease();
    const second = otherProfile();
    const publishEntered = latch();
    const publishReleased = latch();
    const readEntered = latch();
    const readReleased = latch();
    let firstOutcome: Promise<boolean> | null = null;
    let secondOutcome: Promise<boolean> | null = null;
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
      Object.assign(control, {
        publication,
        observation: "idle",
        root: inventory,
        profile: join(inventory, key),
        publishEntered: publishEntered.resolve,
        publishWait: publishReleased.promise,
        readEntered: readEntered.resolve,
        readWait: readReleased.promise,
      });
      firstOutcome = RuntimeAuthKeeperLeaseWriter.reserve(inventory, first, {
        renewalAuthority: null,
        isCurrent: () => true,
      }).then(
        () => true,
        () => false,
      );
      await publishEntered.promise;
      control.observation = observation;
      secondOutcome = RuntimeAuthKeeperLeaseWriter.reserve(inventory, second, {
        renewalAuthority: null,
        isCurrent: () => true,
      }).then(
        () => true,
        () => false,
      );
      await readEntered.promise;
      publishReleased.resolve();
      expect(await firstOutcome).toBe(true);
      readReleased.resolve();
      expect(await secondOutcome).toBe(true);
      expect(
        await (await RuntimeAuthKeeperInventory.open(inventory)).inspect(),
      ).toHaveLength(2);
    } finally {
      publishReleased.resolve();
      readReleased.resolve();
      control.publication = "idle";
      control.observation = "idle";
      await firstOutcome;
      await secondOutcome;
      await rm(root, { recursive: true, force: true });
    }
  },
);
