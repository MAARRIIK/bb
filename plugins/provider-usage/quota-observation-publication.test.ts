import { afterEach, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";
import { usageSnapshotSchema } from "./usage-schema.js";
import {
  usageListMethod,
  usageFetchMethod,
  usageSourceRpcContract,
  type UsageMeasurement,
  type UsageResourceList,
} from "./usage-source-contract.js";
import {
  usageObservationMethod,
  usageObservationInputSchema,
  usageObservationSchema,
  type UsageObservation,
} from "./quota-observation-contract.js";

const dispose: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (dispose.length > 0) await dispose.pop()?.();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

type Phase = "A" | "B" | "removed";
type Descriptor = { pluginId: string; displayName: string; method: string };

function observed(phase: Phase, pluginId = "pool"): UsageObservation {
  const id = pluginId === "pool" ? "account" : "other-account";
  const issuer = pluginId === "pool" ? phase : "other";
  return usageObservationSchema.parse({
    resource: {
      id,
      providerId: "codex",
      accountKey: `openai:chatgpt:issuer-${issuer}`,
      label: `Account ${issuer}`,
      scope: { kind: "shared" },
    },
    observedAt: 2000,
    availability: "observed",
    refreshError: null,
    windows: [
      {
        id: "primary",
        model: null,
        kind: "five-hour",
        durationSeconds: 18000,
        legacyDisplayMinutes: 300,
        state: "known",
        usedPercent: 7,
        utilizationPrecision: "exact-provider",
        resetsAt: null,
        observedAt: 2000,
        measurementSource: "usage",
        utilizationObservedAt: 2000,
        utilizationSource: "usage",
        reportedStatus: "allowed",
      },
    ],
  });
}

function legacy(phase: Phase, error = false): UsageMeasurement {
  return usageSourceRpcContract[usageFetchMethod].output.parse({
    accountKey: observed(phase).resource.accountKey,
    observedAt: 1000,
    usage: error
      ? {
          status: "error",
          message: "old-A-provider-status-error",
          accountEmail: null,
          planLabel: null,
        }
      : {
          status: "ok",
          accountEmail: null,
          planLabel: null,
          windows: [
            {
              id: "legacy",
              label: "Legacy",
              kind: "custom",
              usedPercent: 44,
              resetsAt: null,
              model: null,
              cost: null,
            },
          ],
        },
  });
}

async function fixture(
  pause: "inventory" | "discovery" | "legacy",
  includeOther = false,
) {
  vi.spyOn(Date, "now").mockReturnValue(3000);
  let phase: Phase = "A";
  let paused = false;
  let failB = false;
  const started = deferred<void>();
  const inventory = deferred<UsageResourceList>();
  const discovery = deferred<Descriptor[]>();
  const oldLegacy = deferred<UsageMeasurement>();
  const effects: Array<{ pluginId: string; method: string; phase: Phase }> = [];
  const ids = (current: Phase) =>
    current === "removed"
      ? []
      : current === "B" && includeOther
        ? ["pool", "other"]
        : ["pool"];
  const list = (current: Phase, pluginId = "pool"): UsageResourceList => ({
    label: pluginId,
    resources: [observed(current, pluginId).resource],
  });
  const host = createFakePluginHost({
    pluginId: "provider-usage",
    sdk: {
      system: { config: async () => ({ primaryHostId: null }) },
      hosts: { list: async () => [] },
      providers: {
        list: async () => [
          { id: "codex", displayName: "Codex", logoUrl: null },
        ],
      },
      plugins: {
        experimental_discoverRpc: async ({
          method,
        }: { method?: string } = {}) => {
          const captured = phase;
          if (
            method === usageObservationMethod &&
            pause === "discovery" &&
            !paused
          ) {
            paused = true;
            started.resolve(undefined);
            return discovery.promise;
          }
          if (
            method === usageListMethod ||
            method === usageFetchMethod ||
            (method === usageObservationMethod && captured === "B")
          )
            return ids(captured).map((pluginId) => ({
              pluginId,
              displayName: pluginId,
              method,
            }));
          return [];
        },
        callRpc: async (args: {
          pluginId: string;
          method: string;
          input?: unknown;
        }) => {
          const captured = phase;
          if (args.method === usageListMethod) {
            if (args.pluginId === "pool" && pause === "inventory" && !paused) {
              paused = true;
              started.resolve(undefined);
              return inventory.promise;
            }
            if (captured === "removed") throw new Error("Source removed");
            return list(captured, args.pluginId);
          }
          if (args.method === usageFetchMethod) {
            effects.push({
              pluginId: args.pluginId,
              method: args.method,
              phase: captured,
            });
            if (pause === "legacy" && !paused) {
              paused = true;
              started.resolve(undefined);
              return oldLegacy.promise;
            }
            if (captured === "removed") throw new Error("Source removed");
            return legacy(captured);
          }
          if (args.method === usageObservationMethod) {
            usageObservationInputSchema.parse(args.input);
            effects.push({
              pluginId: args.pluginId,
              method: args.method,
              phase: captured,
            });
            if (failB && args.pluginId === "pool")
              throw new Error("current-B-read-failed");
            return observed(captured, args.pluginId);
          }
          throw new Error("Unexpected source method");
        },
      },
    },
  });
  plugin(host.bb);
  const inFlight: Promise<unknown>[] = [];
  dispose.push(async () => {
    inventory.resolve(list("A"));
    discovery.resolve([]);
    oldLegacy.resolve(legacy("A"));
    await Promise.allSettled(inFlight);
    await host.harness.lifecycle.dispose();
  });
  const read = (providerIds: string[] = ["codex"], maxAgeMs = 60000) => {
    const request = host.harness.behavior.callRpc("getUsage", {
      force: false,
      machineIds: null,
      providerIds,
      maxAgeMs,
    });
    inFlight.push(request);
    void request.catch(() => undefined);
    return request;
  };
  return {
    read,
    started: started.promise,
    inventory,
    discovery,
    oldLegacy,
    effects,
    phase: (value: Phase) => {
      phase = value;
    },
    failB: (value: boolean) => {
      failB = value;
    },
    list,
  };
}

function provider(result: unknown, pluginId = "pool") {
  return usageSnapshotSchema
    .parse(result)
    .machines.flatMap((machine) => machine.providers)
    .find((value) => value.source.pluginId === pluginId);
}

function expectB(result: unknown, error?: string) {
  const value = provider(result);
  expect(value?.quotaObservation).toEqual(observed("B"));
  expect(value?.refreshError).toBe(error);
}

it.each(["success", "reject"])(
  "does not publish an older inventory %s over newer B inventory/capability/data",
  async (outcome) => {
    const f = await fixture("inventory");
    const old = f.read();
    await f.started;
    f.phase("B");
    expectB(await f.read());
    if (outcome === "success") f.inventory.resolve(f.list("A"));
    else f.inventory.reject(new Error("old-A-inventory-failed"));
    expectB(await old);
    expectB(await f.read());
    expect(
      f.effects.filter((effect) => effect.method === usageFetchMethod),
    ).toEqual([]);
    expect(
      f.effects.filter((effect) => effect.method === usageObservationMethod),
    ).toHaveLength(1);
  },
);

it("does not regress newer discovery flags or prune a newly discovered source when old discovery completes", async () => {
  const f = await fixture("discovery", true);
  const old = f.read();
  await f.started;
  f.phase("B");
  const current = await f.read();
  expectB(current);
  expect(provider(current, "other")?.quotaObservation).toEqual(
    observed("B", "other"),
  );
  f.discovery.resolve([]);
  const completedOld = await old;
  expectB(completedOld);
  expect(provider(completedOld, "other")?.quotaObservation).toEqual(
    observed("B", "other"),
  );
  expect(
    f.effects.filter((effect) => effect.method === usageFetchMethod),
  ).toEqual([]);
  expect(
    f.effects.filter((effect) => effect.method === usageObservationMethod),
  ).toHaveLength(2);
});

it("does not resurrect a removed source through a late inventory response", async () => {
  const f = await fixture("inventory");
  const old = f.read();
  await f.started;
  f.phase("removed");
  expect(usageSnapshotSchema.parse(await f.read([])).machines).toEqual([]);
  f.inventory.resolve(f.list("A"));
  expect(provider(await old)).toBeUndefined();
  expect(f.effects).toEqual([]);
});

it.each(["success", "provider-error", "reject", "success-keeps-newer-error"])(
  "does not let a pending legacy %s clobber newer v2 B values or error ownership",
  async (outcome) => {
    const f = await fixture("legacy");
    const old = f.read();
    await f.started;
    f.phase("B");
    expectB(await f.read());
    let expectedError: string | undefined;
    if (outcome === "success-keeps-newer-error") {
      f.failB(true);
      expectedError = "Usage observation could not be read.";
      expectB(await f.read(["codex"], 0), expectedError);
      f.failB(false);
    }
    if (outcome === "reject")
      f.oldLegacy.reject(new Error("old-A-transport-failed"));
    else f.oldLegacy.resolve(legacy("A", outcome === "provider-error"));
    expectB(await old, expectedError);
    expectB(await f.read(), expectedError);
    expect(
      f.effects.filter((effect) => effect.method === usageFetchMethod),
    ).toHaveLength(1);
    expect(
      f.effects.filter((effect) => effect.method === usageObservationMethod),
    ).toHaveLength(outcome === "success-keeps-newer-error" ? 2 : 1);
  },
);

it("keeps unchanged legacy identity/mode usable across newer inventory publications and pending reuse", async () => {
  const f = await fixture("legacy");
  const old = f.read();
  await f.started;
  const joined = f.read();
  await f.read([]);
  f.oldLegacy.resolve(legacy("A"));
  for (const result of await Promise.all([old, joined, f.read()])) {
    expect(provider(result)?.usage).toMatchObject({
      status: "ok",
      windows: [{ usedPercent: 44 }],
    });
    expect(provider(result)?.refreshError).toBeUndefined();
  }
  expect(
    f.effects.filter((effect) => effect.method === usageFetchMethod),
  ).toHaveLength(1);
});
