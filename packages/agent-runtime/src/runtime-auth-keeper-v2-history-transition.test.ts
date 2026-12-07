import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperNoCreateFencePayloadSchema,
  internalProviderAuthKeeperRenewalAuthoritySchema,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  RuntimeAuthKeeperInventory,
  RuntimeAuthKeeperLeaseWriter,
  internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord,
  internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate,
} from "./runtime-auth-keeper-inventory.js";
import { RuntimeAuthKeeperPrivateRecoveryClient } from "./runtime-auth-keeper-endpoint.js";
import { keeperV2Lease } from "./test/runtime-auth-keeper-v2-fixture.js";
import { keeperFixtureCas } from "./test/runtime-auth-keeper-v2-session-fixture.js";
const control = vi.hoisted<{
  stagePath: string;
  slotPath: string;
  headPath: string;
  stageEnter(): void;
  stageWait: Promise<void>;
  slotEnter(): void;
  slotWait: Promise<void>;
  headEnter(): void;
  headWait: Promise<void>;
}>(() => ({
  stagePath: "",
  slotPath: "",
  headPath: "",
  stageEnter: () => undefined,
  stageWait: Promise.resolve(),
  slotEnter: () => undefined,
  slotWait: Promise.resolve(),
  headEnter: () => undefined,
  headWait: Promise.resolve(),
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
      try {
        return await actual.open(...args);
      } catch (error) {
        if (
          args[0] === control.headPath &&
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          control.headPath = "";
          control.headEnter();
          await control.headWait;
        }
        throw error;
      }
    },
    link: async (...args: Parameters<typeof actual.link>) => {
      const result = await actual.link(...args);
      if (args[1] === control.slotPath) {
        control.slotPath = "";
        control.slotEnter();
        await control.slotWait;
      }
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
function repin(lease: ReturnType<typeof keeperV2Lease>) {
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
function currentAuthority(lease: ReturnType<typeof keeperV2Lease>) {
  return {
    hostId: lease.attemptPin.hostId,
    currentEnrollmentId: "fixture:renewal",
    currentHostSessionId: "fixture_cleanup_session",
    currentDaemonIncarnation: randomUUID(),
  };
}
function cleanupGrant(
  lease: ReturnType<typeof keeperV2Lease>,
  current: ReturnType<typeof currentAuthority>,
) {
  return {
    grantId: randomUUID(),
    hostId: lease.identity.hostId,
    leaseId: lease.leaseId,
    leasePinHash: lease.leasePinHash,
    attemptPinHash: lease.attemptPinHash,
    originalEnrollmentId: lease.identity.originalEnrollmentId,
    currentEnrollmentId: current.currentEnrollmentId,
    currentHostSessionId: current.currentHostSessionId,
    currentDaemonIncarnation: current.currentDaemonIncarnation,
    binding: null,
    expiresAt: Date.now() + 30_000,
  };
}
it("accepts an exact committed ancestor after actual no-create retirement and verified successor allocation while its earlier head observation is suspended", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "bb-keeper-history-renewal-")),
  );
  const inventory = join(root, "inventory");
  const first = keeperV2Lease();
  const directory = join(inventory, profileKey(first));
  const slotEntered = latch(),
    slotReleased = latch();
  const headEntered = latch(),
    headReleased = latch();
  let owner: Promise<RuntimeAuthKeeperLeaseWriter> | null = null;
  let observed: Promise<RuntimeAuthKeeperInventory | null> | null = null;
  try {
    control.slotPath = join(directory, "slot");
    control.slotEnter = slotEntered.resolve;
    control.slotWait = slotReleased.promise;
    owner = RuntimeAuthKeeperLeaseWriter.reserve(inventory, first, {
      renewalAuthority: null,
      isCurrent: () => true,
    });
    await slotEntered.promise;
    control.headPath = join(directory, "head");
    control.headEnter = headEntered.resolve;
    control.headWait = headReleased.promise;
    observed = RuntimeAuthKeeperInventory.open(inventory).catch(() => null);
    await headEntered.promise;
    slotReleased.resolve();
    expect((await owner).snapshot().leaseId).toBe(first.leaseId);
    const current = currentAuthority(first);
    const recovery = await RuntimeAuthKeeperPrivateRecoveryClient.open({
      inventoryRoot: inventory,
      socketRoot: join(root, "sockets"),
      attemptPin: first.attemptPin,
      attemptPinHash: first.attemptPinHash,
      leasePin: first.leasePin,
      leasePinHash: first.leasePinHash,
      currentAuthority: current,
    });
    const retired = await recovery.retire(cleanupGrant(first, current));
    expect(retired.kind).toBe("confirmed");
    if (retired.kind !== "confirmed" || retired.evidence.kind !== "no-created")
      throw new Error("Actual no-create fixed membership was not confirmed");
    const next = keeperV2Lease();
    next.attemptPin = {
      ...first.attemptPin,
      generation: first.attemptPin.generation + 1,
      runId: "run_successor",
      originalOwnerServerEpoch: randomUUID(),
      originalEnrollmentId: current.currentEnrollmentId,
      originalHostSessionId: current.currentHostSessionId,
      originalDaemonIncarnation: current.currentDaemonIncarnation,
    };
    next.identity = {
      ...first.identity,
      originalEnrollmentId: current.currentEnrollmentId,
      originalHostSessionId: current.currentHostSessionId,
    };
    repin(next);
    const retirementCas = keeperFixtureCas(
      retired.evidence,
      first.leasePin,
      first.leasePinHash,
    );
    const renewal = internalProviderAuthKeeperRenewalAuthoritySchema.parse({
      previousProof: retired.evidence,
      retirementCas,
      grant: {
        version: 1,
        renewalId: randomUUID(),
        hostId: first.identity.hostId,
        providerId: first.identity.providerId,
        profileId: first.identity.profileId,
        previousAttemptPinHash: first.attemptPinHash,
        previousLeaseId: first.leaseId,
        previousProof: {
          kind: "no-created",
          id: retired.evidence.decision.fenceDecisionId,
          retirementCasId: retirementCas.retirementCasId,
        },
        nextAttemptPinHash: next.attemptPinHash,
        currentEnrollmentId: current.currentEnrollmentId,
        currentHostSessionId: current.currentHostSessionId,
        currentDaemonIncarnation: current.currentDaemonIncarnation,
        expiresAt: Date.now() + 30_000,
      },
    });
    const successor = await RuntimeAuthKeeperLeaseWriter.reserve(
      inventory,
      next,
      {
        renewalAuthority: renewal,
        isCurrent: () => true,
      },
    );
    expect(successor.snapshot().leaseId).toBe(next.leaseId);
    headReleased.resolve();
    const opened = await observed;
    expect(opened).not.toBeNull();
    expect(await opened?.inspect()).toEqual([successor.snapshot()]);
    expect(await opened?.discoverAttempt(first.attemptPin)).toHaveLength(1);
    expect(first.attemptPin.deadlineAt).toBe(next.attemptPin.deadlineAt);
  } finally {
    slotReleased.resolve();
    headReleased.resolve();
    control.slotPath = "";
    control.headPath = "";
    await owner?.catch(() => undefined);
    await observed;
    await rm(root, { recursive: true, force: true });
  }
});
it("rejects an effectful unselected candidate instead of treating a valid different winner as that candidate's committed retirement", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "bb-keeper-history-unselected-")),
  );
  const inventory = join(root, "inventory");
  const first = keeperV2Lease();
  const other = keeperV2Lease();
  other.attemptPin = structuredClone(first.attemptPin);
  other.identity = structuredClone(first.identity);
  repin(other);
  const directory = join(inventory, profileKey(first));
  const stageEntered = latch(),
    stageReleased = latch();
  const slotEntered = latch(),
    slotReleased = latch();
  const headEntered = latch(),
    headReleased = latch();
  let loser: Promise<RuntimeAuthKeeperLeaseWriter | null> | null = null;
  let winner: Promise<RuntimeAuthKeeperLeaseWriter | null> | null = null;
  let observed: Promise<RuntimeAuthKeeperInventory | null> | null = null;
  try {
    control.stagePath = join(inventory, ".lease-candidate-" + other.leaseId);
    control.stageEnter = stageEntered.resolve;
    control.stageWait = stageReleased.promise;
    winner = RuntimeAuthKeeperLeaseWriter.reserve(inventory, other, {
      renewalAuthority: null,
      isCurrent: () => true,
    }).catch(() => null);
    await stageEntered.promise;
    control.slotPath = join(directory, "slot");
    control.slotEnter = slotEntered.resolve;
    control.slotWait = slotReleased.promise;
    loser = RuntimeAuthKeeperLeaseWriter.reserve(inventory, first, {
      renewalAuthority: null,
      isCurrent: () => true,
    }).catch(() => null);
    await slotEntered.promise;
    control.headPath = join(directory, "head");
    control.headEnter = headEntered.resolve;
    control.headWait = headReleased.promise;
    observed = RuntimeAuthKeeperInventory.open(inventory).catch(() => null);
    await headEntered.promise;
    stageReleased.resolve();
    expect((await winner)?.snapshot().leaseId).toBe(other.leaseId);
    slotReleased.resolve();
    expect(await loser).toBeNull();
    const payload = internalProviderAuthKeeperNoCreateFencePayloadSchema.parse({
      version: 2,
      kind: "no-create",
      attemptPinHash: first.attemptPinHash,
      leasePinHash: first.leasePinHash,
      fenceDecisionId: randomUUID(),
      winnerGrant: cleanupGrant(first, currentAuthority(first)),
      operationAdmittedAt: Date.now(),
    });
    const sealed = internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate(
      payload,
      first.capability,
    );
    const installed =
      await internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord({
        directory: join(directory, first.leaseId),
        record: sealed,
        capability: first.capability,
        stopAt: performance.now() + 5000,
      });
    expect(installed.record).toEqual(sealed);
    headReleased.resolve();
    expect(await observed).toBeNull();
  } finally {
    stageReleased.resolve();
    slotReleased.resolve();
    headReleased.resolve();
    control.stagePath = "";
    control.slotPath = "";
    control.headPath = "";
    await loser;
    await winner;
    await observed;
    await rm(root, { recursive: true, force: true });
  }
});
