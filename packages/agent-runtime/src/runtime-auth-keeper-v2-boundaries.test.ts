import { fileURLToPath } from "node:url";
import { RuntimeAuthKeeperOwnerConnection } from "./runtime-auth-keeper.js";
import { basename, join } from "node:path";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { RuntimeAuthKeeperSession } from "./runtime-auth-keeper-session.js";
import { RuntimeAuthKeeperLiveAuthentication } from "./runtime-auth-keeper-auth.js";
import { RuntimeAuthKeeperGroup } from "./runtime-auth-keeper-group.js";
import { RuntimeAuthKeeperPrivateRecoveryClient } from "./runtime-auth-keeper-endpoint.js";
import {
  keeperV2SessionFixture,
  keeperFixtureCas,
} from "./test/runtime-auth-keeper-v2-session-fixture.js";
const fault = vi.hoisted(() => ({ afterSpawnCleanup: false }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      await actual.rm(...args);
      if (
        fault.afterSpawnCleanup &&
        typeof args[0] === "string" &&
        basename(args[0]).startsWith(".effect-candidate-")
      ) {
        fault.afterSpawnCleanup = false;
        throw new Error("Synthetic final cleanup IO failure after actual fixed link");
      }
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
it("recovers genuine owned-group retirement from installed exact SPAWN when installer final cleanup fails, without importing artifact", async () => {
  const f = await keeperV2SessionFixture();
  const held: { session: RuntimeAuthKeeperSession | null } = { session: null };
  try {
    fault.afterSpawnCleanup = true;
    const current = await RuntimeAuthKeeperSession.create(
      f.startup,
      () => true,
      (value) => {
        held.session = value;
      },
    );
    const lease = current.discovery();
    const key = (await import("node:crypto"))
      .createHash("sha256")
      .update(
        JSON.stringify([
          lease.identity.hostId,
          lease.identity.providerId,
          lease.identity.profileId,
        ]),
      )
      .digest("hex");
    const fixed: unknown = JSON.parse(
      await readFile(join(f.root, "inventory", key, lease.leaseId, "effect-fence"), "utf8"),
    );
    expect(fixed).toMatchObject({
      kind: "spawn-admitted",
      attemptPinHash: lease.attemptPinHash,
      leasePinHash: lease.leasePinHash,
    });
    expect(existsSync(join(f.root, "artifact-imported"))).toBe(false);
    const retired = await current.retireOwner();
    expect(retired.kind).toBe("confirmed");
    if (retired.kind !== "confirmed")
      throw new Error("Installed SPAWN lost actual held group proof");
    expect(retired.evidence).toMatchObject({
      kind: "native-retired",
      binding: null,
      leaseId: lease.leaseId,
      attemptPinHash: lease.attemptPinHash,
    });
    await current.acknowledgeRetirement(
      keeperFixtureCas(retired.evidence, lease.leasePin, lease.leasePinHash),
    );
    await current.releaseResources();
  } finally {
    fault.afterSpawnCleanup = false;
    if (held.session !== null) await held.session.close();
    await f.cleanup();
  }
});
it("denies the removed pending terminal response and cached terminal read after authenticated cleanup revokes the original owner", async () => {
  const f = await keeperV2SessionFixture();
  const held: { session: RuntimeAuthKeeperSession | null } = { session: null };
  const physical = latch();
  const released = latch();
  let spy: { mockRestore(): void } | null = null;
  let grantSpy: { mockRestore(): void } | null = null;
  try {
    const current = await RuntimeAuthKeeperSession.create(
      f.startup,
      () => true,
      (value) => {
        held.session = value;
      },
    );
    const lease = current.discovery();
    expect(await readFile(join(f.root, "artifact-imported"), "utf8")).toBe("spawn-admitted");
    const binding = {
      ownerServerEpoch: f.startup.attemptPin.originalOwnerServerEpoch,
      runId: f.startup.attemptPin.runId,
      generation: f.startup.attemptPin.generation,
      bridgeEpoch: f.epoch,
      deadlineAt: f.startup.attemptPin.deadlineAt,
    };
    await current.bind(binding);
    expect((await current.operate("start")).view.state).toBe("waiting");
    const original = RuntimeAuthKeeperGroup.prototype.retire;
    spy = vi
      .spyOn(RuntimeAuthKeeperGroup.prototype, "retire")
      .mockImplementation(function (this: RuntimeAuthKeeperGroup) {
        return original.call(this).then(async (result) => {
          physical.resolve();
          await released.promise;
          return result;
        });
      });
    const terminal = current.operate("cancel");
    const observed = terminal.then(
      (value) => ({ kind: "resolved", value }),
      () => ({ kind: "rejected" }),
    );
    await physical.promise;
    const currentAuthority = {
      hostId: lease.identity.hostId,
      currentEnrollmentId: "rotated:credential",
      currentHostSessionId: "cleanup_session",
      currentDaemonIncarnation: randomUUID(),
    };
    const client = await RuntimeAuthKeeperPrivateRecoveryClient.open({
      inventoryRoot: f.startup.inventoryRoot,
      socketRoot: f.socketRoot,
      attemptPin: lease.attemptPin,
      attemptPinHash: lease.attemptPinHash,
      leasePin: lease.leasePin,
      leasePinHash: lease.leasePinHash,
      currentAuthority,
    });
    const grant = {
      grantId: randomUUID(),
      leaseId: lease.leaseId,
      leasePinHash: lease.leasePinHash,
      originalEnrollmentId: lease.identity.originalEnrollmentId,
      ...currentAuthority,
      attemptPinHash: lease.attemptPinHash,
      binding,
      expiresAt: Date.now() + 20_000,
    };
    const cleanupAccepted = latch();
    const authenticate =
      RuntimeAuthKeeperLiveAuthentication.prototype.authenticateRetirementRequest;
    grantSpy = vi
      .spyOn(RuntimeAuthKeeperLiveAuthentication.prototype, "authenticateRetirementRequest")
      .mockImplementation(function (this: RuntimeAuthKeeperLiveAuthentication, input: unknown) {
        const result = authenticate.call(this, input);
        cleanupAccepted.resolve();
        return result;
      });
    const cleanup = client.retire(grant);
    await cleanupAccepted.promise;
    released.resolve();
    const proof = await cleanup;
    expect(proof.kind).toBe("confirmed");
    expect.soft((await observed).kind).toBe("rejected");
    await expect.soft(current.operate("status")).rejects.toThrow();
    if (proof.kind === "confirmed") {
      await client.acknowledgeRetirement(
        keeperFixtureCas(proof.evidence, lease.leasePin, lease.leasePinHash),
      );
    }
  } finally {
    released.resolve();
    spy?.mockRestore();
    grantSpy?.mockRestore();
    if (held.session !== null) await held.session.close();
    await f.cleanup();
  }
});
it("preserves an authorized self-terminal result and readonly cached view after genuine group retirement", async () => {
  const f = await keeperV2SessionFixture();
  const held: { session: RuntimeAuthKeeperSession | null } = { session: null };
  try {
    const current = await RuntimeAuthKeeperSession.create(
      f.startup,
      () => true,
      (value) => {
        held.session = value;
      },
    );
    const lease = current.discovery();
    const binding = {
      ownerServerEpoch: lease.attemptPin.originalOwnerServerEpoch,
      runId: lease.attemptPin.runId,
      generation: lease.attemptPin.generation,
      bridgeEpoch: f.epoch,
      deadlineAt: lease.attemptPin.deadlineAt,
    };
    const bound = await current.bind(binding);
    expect(bound.bindingAck.leasePinHash).toBe(lease.leasePinHash);
    expect((await current.operate("start")).view.state).toBe("waiting");
    const terminal = await current.operate("cancel");
    expect(terminal.view).toMatchObject({ state: "cancelled", quiescent: true });
    expect(terminal.retirementEvidence?.kind).toBe("native-retired");
    expect(await current.operate("status")).toEqual(terminal);
    expect(existsSync(join(f.root, "native-status"))).toBe(false);
    if (terminal.retirementEvidence === null) throw new Error("Missing actual self-terminal proof");
    await current.acknowledgeRetirement(
      keeperFixtureCas(terminal.retirementEvidence, lease.leasePin, lease.leasePinHash),
    );
    await current.releaseResources();
  } finally {
    if (held.session !== null) await held.session.close();
    await f.cleanup();
  }
});
it("runs the actual Owner IPC initialize-bind-start-retire and closes the retained core only after exact resource CAS acknowledgement", async () => {
  const f = await keeperV2SessionFixture();
  let launched: ReturnType<typeof RuntimeAuthKeeperOwnerConnection.launch> | null = null;
  try {
    launched = RuntimeAuthKeeperOwnerConnection.launch({
      keeperEntryArgs: [
        "--conditions=source",
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(new URL("./runtime-auth-keeper-entry.ts", import.meta.url)),
      ],
      startup: f.startup,
    });
    const prepared = await launched.prepared;
    const lease = prepared.lease;
    if (prepared.context === null) throw new Error("Missing actual native context");
    expect(await readFile(join(f.root, "artifact-imported"), "utf8")).toBe("spawn-admitted");
    const binding = {
      ownerServerEpoch: lease.attemptPin.originalOwnerServerEpoch,
      runId: lease.attemptPin.runId,
      generation: lease.attemptPin.generation,
      bridgeEpoch: prepared.context.bridgeEpoch,
      deadlineAt: lease.attemptPin.deadlineAt,
    };
    const bound = await launched.connection.bind(binding);
    expect(bound.bindingAck.ack).toMatchObject({
      kind: "bound-deadline",
      leaseId: lease.leaseId,
      deadlineAt: binding.deadlineAt,
    });
    expect((await launched.connection.operate("start")).view.state).toBe("waiting");
    const proof = await launched.connection.retire();
    if (proof.kind !== "confirmed") throw new Error("Missing actual Owner IPC retirement proof");
    expect(proof.evidence).toMatchObject({
      kind: "native-retired",
      source: "owner-ipc",
      leaseId: lease.leaseId,
      attemptPinHash: lease.attemptPinHash,
      binding,
    });
    expect(launched.child.exitCode).toBe(null);
    const closed = new Promise<number | null>((resolve) => {
      launched?.child.once("exit", (code) => resolve(code));
    });
    expect(
      await launched.connection.acknowledgeRetirement(
        keeperFixtureCas(proof.evidence, lease.leasePin, lease.leasePinHash),
      ),
    ).toEqual({ acknowledged: true });
    expect(await closed).toBe(0);
  } finally {
    if (launched !== null) {
      launched.connection.disconnect();
      if (launched.child.exitCode === null && launched.child.signalCode === null) {
        const closed = new Promise<void>((resolve) => {
          launched?.child.once("exit", () => resolve());
        });
        launched.child.kill("SIGTERM");
        await closed;
      }
    }
    await f.cleanup();
  }
});
