import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { RuntimeAuthKeeperLeaseWriter } from "./runtime-auth-keeper-inventory.js";
import { RuntimeAuthKeeperSession } from "./runtime-auth-keeper-session.js";
import { keeperV2SessionFixture } from "./test/runtime-auth-keeper-v2-session-fixture.js";

const hooks = vi.hoisted(() => ({
  rename: null as null | ((path: string) => Promise<void>),
  read: null as null | ((read: () => Promise<unknown>) => Promise<unknown>),
  leasePath: "",
  children: [] as { child: ChildProcess; cwd: string }[],
}));
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      const child = actual.spawn(...args);
      hooks.children.push({ child, cwd: String(args[2]?.cwd ?? "") });
      return child;
    },
  };
});
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    mkdtemp: async (...args: Parameters<typeof actual.mkdtemp>) => {
      if (typeof args[0] === "string" && basename(args[0]).startsWith("bb-keeper-v2-session-"))
        return actual.realpath(await actual.mkdtemp(join("/tmp", basename(args[0]))));
      return actual.mkdtemp(...args);
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      await actual.rename(...args);
      if (typeof args[1] === "string" && basename(args[1]) === "lease.json")
        await hooks.rename?.(args[1]);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (args[0] === hooks.leasePath && hooks.read !== null) {
        const hook = hooks.read;
        hooks.read = null;
        const read = handle.read.bind(handle);
        handle.read = ((...input: Parameters<typeof read>) =>
          hook(() => read(...input))) as typeof handle.read;
      }
      return handle;
    },
  };
});
function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => { resolve = ready; });
  return { promise, resolve };
}
function observe<T>(promise: Promise<T>) {
  return promise.then(
    (value) => ({ kind: "resolved" as const, value }),
    () => ({ kind: "rejected" as const }),
  );
}
function leasePath(f: Awaited<ReturnType<typeof keeperV2SessionFixture>>, session: RuntimeAuthKeeperSession) {
  const lease = session.discovery();
  const key = createHash("sha256")
    .update(JSON.stringify([lease.identity.hostId, lease.identity.providerId, lease.identity.profileId]))
    .digest("hex");
  return join(f.root, "inventory", key, lease.leaseId, "lease.json");
}
function binding(f: Awaited<ReturnType<typeof keeperV2SessionFixture>>) {
  return {
    ownerServerEpoch: f.startup.attemptPin.originalOwnerServerEpoch,
    runId: f.startup.attemptPin.runId,
    generation: f.startup.attemptPin.generation,
    bridgeEpoch: f.epoch,
    deadlineAt: f.startup.attemptPin.deadlineAt,
  };
}
function resetHooks() {
  hooks.rename = null;
  hooks.read = null;
  hooks.leasePath = "";
}


async function cleanup(f: Awaited<ReturnType<typeof keeperV2SessionFixture>>, session: RuntimeAuthKeeperSession | null, preserveInventory = false) {
  const retirement = await session?.retireOwner();
  await session?.close();
  const children = hooks.children.filter((entry) => entry.cwd === f.root);
  const stillRunning = children.filter(({ child }) => child.exitCode === null && child.signalCode === null);
  if (stillRunning.length !== 0) {
    await writeFile(join(f.root, "watchdog-cleanup-preserved.json"), JSON.stringify({
      kind: "owned-child-exit-unobserved",
      root: f.root,
      socketRoot: f.socketRoot,
      pids: stillRunning.map(({ child }) => child.pid ?? null),
    }) + "\n", { mode: 0o600 });
    throw new Error("Actual owned child exit unobserved; synthetic fixture inventory preserved");
  }
  hooks.children = hooks.children.filter((entry) => entry.cwd !== f.root);
  if (preserveInventory || retirement?.kind !== "confirmed") {
    await writeFile(join(f.root, "watchdog-cleanup-preserved.json"), JSON.stringify({
      kind: "uncertain-inventory-preserved",
      root: f.root,
      socketRoot: f.socketRoot,
      directChildExitsObserved: children.length,
    }) + "\n", { mode: 0o600 });
    return;
  }
  await f.cleanup();
}

it("keeps a clean actual session durable and preserves actual owned-group retirement proof", async () => {
  const f = await keeperV2SessionFixture();
  let held: RuntimeAuthKeeperSession | null = null;
  try {
    const session = await RuntimeAuthKeeperSession.create(f.startup, () => true, (value) => { held = value; });
    await session.assertDurable();
    await session.bind(binding(f));
    await session.assertDurable();
    expect((await session.retireOwner()).kind).toBe("confirmed");
  } finally {
    resetHooks();
    await cleanup(f, held);
  }
});

it("does not classify a real lease rename awaiting directory sync as corrupt during an actual session update", async () => {
  const f = await keeperV2SessionFixture();
  let held: RuntimeAuthKeeperSession | null = null;
  const renamed = latch();
  const release = latch();
  const verified = latch();
  let spy: { mockRestore(): void } | null = null;
  let schedulingTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    const session = await RuntimeAuthKeeperSession.create(f.startup, () => true, (value) => { held = value; });
    hooks.leasePath = leasePath(f, session);
    hooks.rename = async (path) => {
      if (path !== hooks.leasePath) return;
      hooks.rename = null;
      renamed.resolve();
      await release.promise;
    };
    const update = observe(session.bind(binding(f)));
    await renamed.promise;
    const original = RuntimeAuthKeeperLeaseWriter.prototype.assertCurrent;
    spy = vi.spyOn(RuntimeAuthKeeperLeaseWriter.prototype, "assertCurrent")
      .mockImplementation(function (this: RuntimeAuthKeeperLeaseWriter) {
        return original.call(this).then(
          () => { verified.resolve(); },
          (error: unknown) => { verified.resolve(); throw error; },
        );
      });
    const checked = observe(session.assertDurable());
    await Promise.race([verified.promise, new Promise<void>((ready) => {
      schedulingTimer = setTimeout(ready, 100);
    })]);
    if (schedulingTimer !== null) clearTimeout(schedulingTimer);
    release.resolve();
    expect((await checked).kind).toBe("resolved");
    expect((await update).kind).toBe("resolved");
    expect((await session.retireOwner()).kind).toBe("confirmed");
  } finally {
    if (schedulingTimer !== null) clearTimeout(schedulingTimer);
    release.resolve();
    spy?.mockRestore();
    resetHooks();
    await cleanup(f, held);
  }
});

it("does not poison verified storage when the actual owner retires during a real lease read", async () => {
  const f = await keeperV2SessionFixture();
  let held: RuntimeAuthKeeperSession | null = null;
  const captured = latch();
  const release = latch();
  try {
    const session = await RuntimeAuthKeeperSession.create(f.startup, () => true, (value) => { held = value; });
    hooks.leasePath = leasePath(f, session);
    hooks.read = async (read) => {
      const result = await read();
      captured.resolve();
      await release.promise;
      return result;
    };
    const checked = observe(session.assertDurable());
    await captured.promise;
    const retired = session.retireOwner();
    release.resolve();
    expect((await checked).kind).toBe("resolved");
    expect((await retired).kind).toBe("confirmed");
  } finally {
    release.resolve();
    resetHooks();
    await cleanup(f, held);
  }
});

it("still rejects a real mismatched lease captured before owner revocation", async () => {
  const f = await keeperV2SessionFixture();
  let held: RuntimeAuthKeeperSession | null = null;
  const opened = latch();
  const allowRead = latch();
  const captured = latch();
  const release = latch();
  try {
    const session = await RuntimeAuthKeeperSession.create(f.startup, () => true, (value) => { held = value; });
    hooks.leasePath = leasePath(f, session);
    const original: unknown = JSON.parse(await readFile(hooks.leasePath, "utf8"));
    if (typeof original !== "object" || original === null || !("updatedAt" in original) || typeof original.updatedAt !== "number")
      throw new Error("Synthetic fixture lease shape mismatch");
    hooks.read = async (read) => {
      opened.resolve();
      await allowRead.promise;
      const result = await read();
      captured.resolve();
      await release.promise;
      return result;
    };
    const checked = observe(session.assertDurable());
    await opened.promise;
    await writeFile(hooks.leasePath, JSON.stringify({ ...original, updatedAt: original.updatedAt + 1 }) + "\n", { mode: 0o600 });
    allowRead.resolve();
    await captured.promise;
    const retired = session.retireOwner();
    release.resolve();
    expect((await checked).kind).toBe("rejected");
    expect((await retired).kind).toBe("uncertain");
  } finally {
    allowRead.resolve();
    release.resolve();
    resetHooks();
    await cleanup(f, held, true);
  }
});
