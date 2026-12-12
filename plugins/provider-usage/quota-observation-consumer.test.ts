import type { UsageRequest } from "./server.js";
import { afterEach, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeHostResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";
import { usageSnapshotSchema } from "./usage-schema.js";
import {
  usageListMethod,
  usageFetchMethod,
  usageSourceRpcContract,
} from "./usage-source-contract.js";
import {
  usageObservationInputSchema,
  usageObservationMethod,
  usageObservationSchema,
  type UsageObservation,
} from "./quota-observation-contract.js";

const dispose: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (dispose.length > 0) await dispose.pop()?.();
});

function observation() {
  return usageObservationSchema.parse({
    resource: {
      id: "account-A",
      providerId: "codex",
      accountKey: "openai:chatgpt:issuer-A",
      label: "Account A",
      scope: { kind: "shared" },
    },
    observedAt: 2000,
    availability: "observed",
    refreshError: null,
    windows: [
      {
        id: "primary",
        model: null,
        kind: "custom",
        durationSeconds: 18001,
        legacyDisplayMinutes: 300,
        state: "known",
        usedPercent: 123.456,
        utilizationPrecision: "exact-provider",
        resetsAt: null,
        observedAt: 2000,
        measurementSource: "header",
        utilizationObservedAt: 1000,
        utilizationSource: "usage",
        reportedStatus: "rejected",
      },
      {
        id: "secondary",
        model: null,
        kind: "weekly",
        durationSeconds: 604800,
        legacyDisplayMinutes: 10080,
        state: "unknown",
        usedPercent: null,
        utilizationPrecision: "unknown",
        resetsAt: "2100-01-01T00:00:00.000Z",
        observedAt: 2000,
        measurementSource: "usage",
        utilizationObservedAt: null,
        utilizationSource: null,
        reportedStatus: null,
      },
    ],
  });
}

async function fixture() {
  let value = observation();
  const calls: Array<{ pluginId: string; method: string; input?: unknown }> =
    [];
  const rpc = vi.fn(
    async (args: { pluginId: string; method: string; input?: unknown }) => {
      calls.push(args);
      if (args.method === usageListMethod)
        return {
          label: "Pool",
          resources: [
            {
              id: "account-A",
              accountKey: "openai:chatgpt:issuer-A",
              providerId: "codex",
              label: "Inventory display label",
              scope: { kind: "shared" },
            },
          ],
        };
      if (args.method === usageObservationMethod) {
        expect(usageObservationInputSchema.parse(args.input)).toEqual({
          resourceId: "account-A",
        });
        return structuredClone(value);
      }
      if (args.method === usageFetchMethod)
        throw new Error(
          "Background cache reads must not invoke legacy collection",
        );
      throw new Error("Unexpected source method");
    },
  );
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
          if (
            method === usageListMethod ||
            method === usageObservationMethod ||
            method === usageFetchMethod
          )
            return [{ pluginId: "pool", displayName: "Pool", method }];
          return [];
        },
        callRpc: rpc,
      },
    },
  });
  plugin(host.bb);
  dispose.push(() => host.harness.lifecycle.dispose());
  const read = (force = false) =>
    host.harness.behavior.callRpc("getUsage", {
      force,
      machineIds: ["source:pool"],
      providerIds: ["codex"],
      maxAgeMs: 0,
    });
  return {
    read,
    readRequest:(input:Record<string,unknown>)=>host.harness.behavior.callRpc("getUsage",{force:false,machineIds:["source:pool"],providerIds:["codex"],maxAgeMs:0,...input}),
    calls,
    set: (next: typeof value) => {
      value = next;
    },
  };
}

it("uses advertised v2 for background cache reads and retains unknown windows and independent amount provenance", async () => {
  const f = await fixture();
  expect(await f.read()).toMatchObject({
    machines: [
      { id: "source:pool", providers: [{ quotaObservation: observation() }] },
    ],
  });
  expect(f.calls.some((call) => call.method === usageObservationMethod)).toBe(
    true,
  );
  expect(f.calls.some((call) => call.method === usageFetchMethod)).toBe(false);
});

it("keeps persisted windows with a sanitized collection failure on a cold consumer", async () => {
  const f = await fixture();
  f.set({
    ...observation(),
    refreshError:
      "Usage could not be collected for this account. Try refreshing usage.",
  });
  expect(await f.read()).toMatchObject({
    machines: [
      {
        providers: [
          {
            quotaObservation: {
              refreshError:
                "Usage could not be collected for this account. Try refreshing usage.",
              windows: [
                { usedPercent: 123.456 },
                { state: "unknown", usedPercent: null },
              ],
            },
          },
        ],
      },
    ],
  });
  expect(f.calls.some((call) => call.method === usageFetchMethod)).toBe(false);
});

it("rejects incoming issuer identity drift and retains only the previous exact matching whole observation", async () => {
  const f = await fixture();
  const before = observation();
  expect(await f.read()).toMatchObject({
    machines: [{ providers: [{ quotaObservation: before }] }],
  });
  const first = before.windows[0];
  if (first === undefined) throw new Error("Expected a captured window");
  f.set({
    ...before,
    resource: { ...before.resource, accountKey: "openai:chatgpt:other" },
    windows: [{ ...first, usedPercent: 1 }],
  });
  const after = await f.read();
  expect(after).toMatchObject({
    machines: [
      {
        providers: [
          {
            quotaObservation: before,
            refreshError:
              "Usage observation identity did not match the listed account.",
          },
        ],
      },
    ],
  });
  expect(JSON.stringify(after)).not.toContain("openai:chatgpt:other");
});

it("does not collect a v2 account when force has no exact account reference", async () => {
  const f = await fixture();
  const result = await f.read(true);
  expect(f.calls.some((call) => call.method === usageFetchMethod)).toBe(false);
  expect(result).toMatchObject({
    machines: [
      {
        providers: [
          {
            quotaObservation: observation(),
            refreshError: "Choose an account to refresh quota.",
          },
        ],
      },
    ],
  });
});

type ExactRef = { pluginId: string; resourceId: string };

async function targetFixture(
  options: {
    v2?: boolean;
    legacyAccountKey?: string;
    unattributed?: boolean;
    refreshSupported?: boolean;
    refreshFails?: boolean;
  } = {},
) {
  const resources = new Map<string, UsageObservation["resource"][]>([
    [
      "pool",
      [
        {
          ...observation().resource,
          id: "account-A",
          accountKey: options.unattributed ? null : "openai:chatgpt:issuer-A",
        },
        {
          ...observation().resource,
          id: "account-B",
          accountKey: "openai:chatgpt:issuer-B",
        },
      ],
    ],
    [
      "other",
      [
        {
          ...observation().resource,
          id: "other-account",
          accountKey: "openai:chatgpt:other",
        },
      ],
    ],
    [
      "native",
      [
        {
          ...observation().resource,
          id: "native-account",
          accountKey: "openai:chatgpt:native",
          scope: { kind: "host", hostId: "host-one", hostName: "Machine" },
        },
      ],
    ],
  ]);
  let inventoryFails = false;
  let connected = true;
  let paused:
    | {
        resourceId: string;
        gate: ReturnType<typeof deferred<void>>;
        started: ReturnType<typeof deferred<void>>;
      }
    | undefined;
  const inFlight: Promise<unknown>[] = [];
  const effects: Array<{
    pluginId: string;
    method: string;
    resourceId: string;
    refresh?: boolean;
  }> = [];
  const supportsV2 = (pluginId: string) =>
    pluginId !== "pool" || options.v2 !== false;
  const supportsRefresh = (pluginId: string) =>
    pluginId !== "pool" || options.refreshSupported !== false;
  const rpc = vi.fn(
    async (args: { pluginId: string; method: string; input?: unknown }) => {
      const listed = resources.get(args.pluginId);
      if (listed === undefined) throw new Error("Unknown source");
      if (args.method === usageListMethod) {
        if (inventoryFails && args.pluginId === "pool")
          throw new Error("Current inventory unavailable");
        return { label: args.pluginId, resources: listed };
      }
      if (args.method === usageObservationMethod) {
        const input = usageObservationInputSchema.parse(args.input);
        effects.push({
          pluginId: args.pluginId,
          method: args.method,
          resourceId: input.resourceId,
        });
        if (paused?.resourceId === input.resourceId) {
          paused.started.resolve(undefined);
          await paused.gate.promise;
        }
        const selected = listed.find(
          (resource) => resource.id === input.resourceId,
        );
        if (selected === undefined) throw new Error("Unknown source resource");
        return { ...observation(), resource: selected };
      }
      if (args.method === usageFetchMethod) {
        const input = usageSourceRpcContract[usageFetchMethod].input.parse(
          args.input,
        );
        effects.push({
          pluginId: args.pluginId,
          method: args.method,
          resourceId: input.resourceId,
          refresh: input.refresh,
        });
        if (options.refreshFails && args.pluginId === "pool")
          throw new Error("raw-sensitive-source-error");
        return {
          accountKey:
            options.legacyAccountKey ??
            listed.find((resource) => resource.id === input.resourceId)
              ?.accountKey ?? null,
          observedAt: 3000,
          usage: {
            status: "ok",
            accountEmail: null,
            planLabel: null,
            windows: [
              {
                id: "legacy",
                label: "Legacy",
                kind: "custom",
                usedPercent: 88,
                resetsAt: null,
                model: null,
                cost: null,
              },
            ],
          },
        };
      }
      throw new Error("Unexpected source method");
    },
  );
  const host = createFakePluginHost({
    pluginId: "provider-usage",
    sdk: {
      system: { config: async () => ({ primaryHostId: null }) },
      hosts: {
        list: async () => [
          makeHostResponse({
            id: "host-one",
            name: "Machine",
            status: connected ? "connected" : "disconnected",
          }),
        ],
      },
      providers: {
        list: async () => [
          { id: "codex", displayName: "Codex", logoUrl: null },
        ],
      },
      plugins: {
        experimental_discoverRpc: async ({
          method,
        }: { method?: string } = {}) => {
          if (
            method !== usageListMethod &&
            method !== usageObservationMethod &&
            method !== usageFetchMethod
          )
            return [];
          return [...resources.keys()]
            .filter(
              (pluginId) =>
                method === usageListMethod ||
                (method === usageObservationMethod
                  ? supportsV2(pluginId)
                  : supportsRefresh(pluginId)),
            )
            .map((pluginId) => ({ pluginId, displayName: pluginId, method }));
        },
        callRpc: rpc,
      },
    },
  });
  plugin(host.bb);
  dispose.push(async () => {
    paused?.gate.resolve(undefined);
    await Promise.allSettled(inFlight);
    await host.harness.lifecycle.dispose();
  });
  const read = (
    input: {
      force?: boolean;
      machineIds?: string[] | null;
      providerIds?: string[];
      resourceRefs?: ExactRef[];
      expectedTargets?: UsageRequest["expectedTargets"];
      maxAgeMs?: number;
    } = {},
  ) => {
    const request = host.harness.behavior.callRpc("getUsage", {
      force: false,
      machineIds: ["source:pool"],
      providerIds: ["codex"],
      maxAgeMs: 0,
      ...input,
    });
    inFlight.push(request);
    void request.catch(() => undefined);
    return request;
  };
  return {
    read,
    effects,
    failInventory: () => {
      inventoryFails = true;
    },
    disconnectHost: () => {
      connected = false;
    },
    pauseResource: (resourceId: string) => {
      paused = {
        resourceId,
        gate: deferred<void>(),
        started: deferred<void>(),
      };
      return paused;
    },
  };
}

function selectedProvider(result: unknown, resourceId = "account-A") {
  const selected = usageSnapshotSchema
    .parse(result)
    .machines.flatMap((machine) => machine.providers)
    .find((provider) => provider.id === `pool:${resourceId}`);
  if (selected === undefined)
    throw new Error("Expected selected resource provider");
  return selected;
}

it("uses exact resourceRefs as a real cached-read filter, excluding sibling and foreign source fetches", async () => {
  const f = await targetFixture();
  const result = await f.read({
    machineIds: null,
    resourceRefs: [{ pluginId: "pool", resourceId: "account-A" }],
  });
  expect(f.effects).toEqual([
    {
      pluginId: "pool",
      method: usageObservationMethod,
      resourceId: "account-A",
    },
  ]);
  expect(selectedProvider(result)).toMatchObject({
    quotaObservation: { resource: { id: "account-A" } },
  });
});

it("forces only the exact advertised source/account, then returns its full v2 observation instead of legacy refresh output", async () => {
  const f = await targetFixture();
  const result = await f.read({
    force: true,
    resourceRefs: [{ pluginId: "pool", resourceId: "account-A" }],
  });
  expect(f.effects).toEqual([
    {
      pluginId: "pool",
      method: usageFetchMethod,
      resourceId: "account-A",
      refresh: true,
    },
    {
      pluginId: "pool",
      method: usageObservationMethod,
      resourceId: "account-A",
    },
  ]);
  expect(selectedProvider(result)).toMatchObject({
    refreshSupported: true,
    quotaObservation: {
      resource: { id: "account-A" },
      windows: [{ usedPercent: 123.456 }, { usedPercent: null }],
    },
  });
});

it.each([
  "empty",
  "duplicate",
  "unknown",
  "unknown-source",
  "excluded-machine",
  "excluded-provider",
  "mixed-valid-unknown",
  "other-source-excluded",
])(
  "rejects all invalid/excluded refs before any resource effect: %s",
  async (kind) => {
    const f = await targetFixture();
    const selected = { pluginId: "pool", resourceId: "account-A" };
    const refs =
      kind === "empty"
        ? []
        : kind === "duplicate"
          ? [selected, selected]
          : kind === "unknown"
            ? [{ ...selected, resourceId: "missing" }]
            : kind === "unknown-source"
              ? [{ pluginId: "missing-source", resourceId: "account-A" }]
              : kind === "mixed-valid-unknown"
                ? [selected, { ...selected, resourceId: "missing" }]
                : kind === "other-source-excluded"
                  ? [{ pluginId: "other", resourceId: "other-account" }]
                  : [selected];
    for (const force of [false, true]) {
      await expect(
        f.read({
          force,
          resourceRefs: refs,
          ...(kind === "excluded-machine"
            ? { machineIds: ["source:other"] }
            : {}),
          ...(kind === "excluded-provider"
            ? { providerIds: ["claude-code"] }
            : {}),
        }),
      ).rejects.toThrow();
      expect(f.effects).toEqual([]);
    }
  },
);

it("does not collect any v2 account when force lacks exact refs", async () => {
  const f = await targetFixture();
  const result = await f.read({ force: true });
  expect(f.effects.some((effect) => effect.method === usageFetchMethod)).toBe(
    false,
  );
  expect(selectedProvider(result, "account-A")).toMatchObject({
    quotaObservation: { resource: { id: "account-A" } },
    refreshError: "Choose an account to refresh quota.",
  });
  expect(selectedProvider(result, "account-B")).toMatchObject({
    quotaObservation: { resource: { id: "account-B" } },
    refreshError: "Choose an account to refresh quota.",
  });
});

it("makes pure-v2 unsupported refresh explicit without guessing a collection command", async () => {
  const f = await targetFixture({ refreshSupported: false });
  const result = await f.read({
    force: true,
    resourceRefs: [{ pluginId: "pool", resourceId: "account-A" }],
  });
  expect(f.effects).toEqual([
    {
      pluginId: "pool",
      method: usageObservationMethod,
      resourceId: "account-A",
    },
  ]);
  expect(selectedProvider(result)).toMatchObject({
    refreshSupported: false,
    refreshError: "This source does not support refreshing quota.",
    quotaObservation: { resource: { id: "account-A" } },
  });
});

it("retains source v2 data with a sanitized forced-action error even on a cold consumer", async () => {
  const f = await targetFixture({ refreshFails: true });
  const result = await f.read({
    force: true,
    resourceRefs: [{ pluginId: "pool", resourceId: "account-A" }],
  });
  expect(f.effects).toEqual([
    {
      pluginId: "pool",
      method: usageFetchMethod,
      resourceId: "account-A",
      refresh: true,
    },
    {
      pluginId: "pool",
      method: usageObservationMethod,
      resourceId: "account-A",
    },
  ]);
  expect(selectedProvider(result)).toMatchObject({
    refreshError: "Usage could not be refreshed.",
    quotaObservation: {
      resource: { id: "account-A" },
      windows: [{ usedPercent: 123.456 }, { usedPercent: null }],
    },
  });
  expect(JSON.stringify(result)).not.toContain("raw-sensitive-source-error");
});

it.each([false, true])(
  "filters legacy-v1 reads and force to the exact ref without changing its old output: force=%s",
  async (force) => {
    const f = await targetFixture({ v2: false });
    const result = await f.read({
      force,
      resourceRefs: [{ pluginId: "pool", resourceId: "account-A" }],
    });
    expect(f.effects).toEqual([
      {
        pluginId: "pool",
        method: usageFetchMethod,
        resourceId: "account-A",
        refresh: force,
      },
    ]);
    expect(selectedProvider(result)).toMatchObject({
      usage: { status: "ok", windows: [{ usedPercent: 88 }] },
    });
  },
);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

it.each(["reject", "wrong-result"])(
  "does not let a late old-identity %s taint the newer matching cached observation",
  async (outcome) => {
    vi.spyOn(Date, "now").mockReturnValue(3000);
    const old = deferred<UsageObservation>();
    const started = deferred<void>();
    const base = observation();
    const primary = base.windows[0];
    if (primary === undefined) throw new Error("Expected a captured window");
    const valueB: UsageObservation = {
      ...base,
      resource: {
        ...base.resource,
        accountKey: "openai:chatgpt:issuer-B",
        label: "Account B",
      },
      windows: [{ ...primary, usedPercent: 7 }],
    };
    let inventoryKey = base.resource.accountKey;
    let reads = 0;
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
            if (
              method === usageListMethod ||
              method === usageObservationMethod ||
              method === usageFetchMethod
            )
              return [{ pluginId: "pool", displayName: "Pool", method }];
            return [];
          },
          callRpc: async (args: {
            pluginId: string;
            method: string;
            input?: unknown;
          }) => {
            if (args.method === usageListMethod)
              return {
                label: "Pool",
                resources: [{ ...base.resource, accountKey: inventoryKey }],
              };
            if (args.method === usageObservationMethod) {
              expect(usageObservationInputSchema.parse(args.input)).toEqual({
                resourceId: "account-A",
              });
              reads += 1;
              if (reads === 1) {
                started.resolve(undefined);
                return old.promise;
              }
              return structuredClone(valueB);
            }
            throw new Error("Unexpected collection in cached read");
          },
        },
      },
    });
    plugin(host.bb);
    dispose.push(() => host.harness.lifecycle.dispose());
    const read = (maxAgeMs: number) =>
      host.harness.behavior.callRpc("getUsage", {
        force: false,
        machineIds: ["source:pool"],
        providerIds: ["codex"],
        maxAgeMs,
      });
    const first = read(0);
    await started.promise;
    inventoryKey = valueB.resource.accountKey;
    expect(await read(0)).toMatchObject({
      machines: [{ providers: [{ quotaObservation: valueB }] }],
    });
    if (outcome === "reject")
      old.reject(new Error("old-A-sensitive-source-failure"));
    else
      old.resolve({
        ...base,
        resource: {
          ...base.resource,
          accountKey: "openai:chatgpt:wrong-old-result",
        },
      });
    await first;
    const final = usageSnapshotSchema.parse(await read(60000));
    const selected = final.machines[0]?.providers[0];
    if (selected === undefined)
      throw new Error("Expected retained matching provider");
    expect(selected.quotaObservation).toEqual(valueB);
    expect(selected.refreshError).toBeUndefined();
    expect(reads).toBe(2);
  },
);

it.each([false, true])(
  "rejects refs after current inventory fails despite warm retained inventory/cache: force=%s",
  async (force) => {
    vi.spyOn(Date, "now").mockReturnValue(3000);
    const f = await targetFixture();
    const refs = [{ pluginId: "pool", resourceId: "account-A" }];
    expect(
      selectedProvider(await f.read({ resourceRefs: refs })),
    ).toMatchObject({ quotaObservation: { resource: { id: "account-A" } } });
    f.effects.length = 0;
    f.failInventory();
    await expect(
      f.read({
        force,
        maxAgeMs: 60000,
        resourceRefs: [...refs, { pluginId: "pool", resourceId: "account-B" }],
      }),
    ).rejects.toThrow();
    expect(f.effects).toEqual([]);
  },
);

it.each([false, true])(
  "rejects a mixed shared/disconnected-host ref list before any partial resource effect: force=%s",
  async (force) => {
    const f = await targetFixture();
    f.disconnectHost();
    await expect(
      f.read({
        force,
        machineIds: null,
        resourceRefs: [
          { pluginId: "pool", resourceId: "account-A" },
          { pluginId: "native", resourceId: "native-account" },
        ],
      }),
    ).rejects.toThrow();
    expect(f.effects).toEqual([]);
  },
);

it.each([false, true])(
  "validates invalid mixed refs before warm cache reuse and preserves the exact cached account: force=%s",
  async (force) => {
    vi.spyOn(Date, "now").mockReturnValue(3000);
    const f = await targetFixture();
    const selected = { pluginId: "pool", resourceId: "account-A" };
    const before = selectedProvider(await f.read({ resourceRefs: [selected] }));
    f.effects.length = 0;
    await expect(
      f.read({
        force,
        maxAgeMs: 60000,
        resourceRefs: [selected, { ...selected, resourceId: "missing" }],
      }),
    ).rejects.toThrow();
    expect(f.effects).toEqual([]);
    expect(
      selectedProvider(
        await f.read({ maxAgeMs: 60000, resourceRefs: [selected] }),
      ),
    ).toEqual(before);
    expect(f.effects).toEqual([]);
  },
);

it.each([false, true])(
  "validates invalid mixed refs before reusing a matching pending resource read: force=%s",
  async (force) => {
    vi.spyOn(Date, "now").mockReturnValue(3000);
    const f = await targetFixture();
    const selected = { pluginId: "pool", resourceId: "account-A" };
    const paused = f.pauseResource(selected.resourceId);
    const pending = f.read({ resourceRefs: [selected] });
    try {
      await Promise.race([
        paused.started.promise,
        pending.then(() => {
          throw new Error("Read completed before the pending RPC started");
        }),
      ]);
      const dispatched = structuredClone(f.effects);
      await expect(
        f.read({
          force,
          maxAgeMs: 60000,
          resourceRefs: [selected, { ...selected, resourceId: "missing" }],
        }),
      ).rejects.toThrow();
      expect(f.effects).toEqual(dispatched);
    } finally {
      paused.gate.resolve(undefined);
      await pending;
    }
    expect(
      selectedProvider(
        await f.read({ maxAgeMs: 60000, resourceRefs: [selected] }),
      ),
    ).toMatchObject({ quotaObservation: { resource: { id: "account-A" } } });
    expect(f.effects).toEqual([
      {
        pluginId: "pool",
        method: usageObservationMethod,
        resourceId: "account-A",
      },
    ]);
  },
);

it.each(["provider-flip", "scope-flip", "unchanged"])(
  "keeps scoped response ownership after deferred source publication: %s",
  async (change) => {
    vi.spyOn(Date, "now").mockReturnValue(3000);
    const valueA = observation();
    const primary = valueA.windows[0];
    if (primary === undefined)
      throw new Error("Expected captured quota window");
    const valueB: UsageObservation = {
      ...valueA,
      resource: {
        ...valueA.resource,
        ...(change === "provider-flip" ? { providerId: "claude-code" } : {}),
        ...(change === "scope-flip"
          ? {
              scope: {
                kind: "host",
                hostId: "foreign-host",
                hostName: "Foreign machine",
              },
            }
          : {}),
      },
      windows: [{ ...primary, usedPercent: 7 }],
    };
    let current = valueA;
    const old = deferred<UsageObservation>();
    const started = deferred<void>();
    const effects: Array<UsageObservation["resource"]> = [];
    const inFlight: Promise<unknown>[] = [];
    const host = createFakePluginHost({
      pluginId: "provider-usage",
      sdk: {
        system: { config: async () => ({ primaryHostId: null }) },
        hosts: {
          list: async () => [
            makeHostResponse({
              id: "foreign-host",
              name: "Foreign machine",
              status: "connected",
            }),
          ],
        },
        providers: {
          list: async () => [
            { id: "codex", displayName: "Codex", logoUrl: null },
            { id: "claude-code", displayName: "Claude", logoUrl: null },
          ],
        },
        plugins: {
          experimental_discoverRpc: async ({
            method,
          }: { method?: string } = {}) =>
            method === usageListMethod || method === usageObservationMethod
              ? [{ pluginId: "pool", displayName: "Pool", method }]
              : [],
          callRpc: async (args: {
            pluginId: string;
            method: string;
            input?: unknown;
          }) => {
            if (args.method === usageListMethod)
              return { label: "Pool", resources: [current.resource] };
            if (args.method !== usageObservationMethod)
              throw new Error("Unexpected scoped collection");
            expect(usageObservationInputSchema.parse(args.input)).toEqual({
              resourceId: valueA.resource.id,
            });
            effects.push(structuredClone(current.resource));
            if (effects.length === 1) {
              started.resolve(undefined);
              return old.promise;
            }
            return structuredClone(current);
          },
        },
      },
    });
    plugin(host.bb);
    dispose.push(async () => {
      old.resolve(valueA);
      await Promise.allSettled(inFlight);
      await host.harness.lifecycle.dispose();
    });
    const read = (
      providerIds: string[],
      machineIds: string[],
      scoped = true,
    ) => {
      const request = host.harness.behavior.callRpc("getUsage", {
        force: false,
        providerIds,
        machineIds,
        maxAgeMs: 60000,
        ...(scoped
          ? {
              resourceRefs: [
                { pluginId: "pool", resourceId: valueA.resource.id },
              ],
            }
          : {}),
      });
      inFlight.push(request);
      void request.catch(() => undefined);
      return request;
    };
    const first = read(["codex"], ["source:pool"]);
    try {
      await Promise.race([
        started.promise,
        first.then(() => {
          throw new Error(
            "Scoped read completed before the pending RPC started",
          );
        }),
      ]);
      if (change === "unchanged") {
        await read([], ["source:pool"], false);
        old.resolve(valueA);
        expect(selectedProvider(await first).quotaObservation).toEqual(valueA);
        expect(
          selectedProvider(await read(["codex"], ["source:pool"]))
            .quotaObservation,
        ).toEqual(valueA);
        expect(effects).toEqual([valueA.resource]);
      } else {
        current = valueB;
        const providersB = [valueB.resource.providerId];
        const machinesB =
          change === "scope-flip" ? ["foreign-host"] : ["source:pool"];
        expect(
          selectedProvider(await read(providersB, machinesB)).quotaObservation,
        ).toEqual(valueB);
        old.resolve(valueA);
        await expect(first).rejects.toThrow(
          "Requested usage resources changed while reading usage.",
        );
        expect(
          selectedProvider(await read(providersB, machinesB)).quotaObservation,
        ).toEqual(valueB);
        expect(effects).toEqual([valueA.resource, valueB.resource]);
      }
    } finally {
      old.resolve(valueA);
      await Promise.allSettled([first]);
    }
  },
);

it("lists without collecting and rejects a changed pinned account before quota refresh",async()=>{
 const f=await fixture();
 const inventory=await f.readRequest({inventoryOnly:true});
 expect(inventory).toMatchObject({machines:[{providers:[{resourceIdentity:{resourceId:"account-A",accountKey:"openai:chatgpt:issuer-A",scope:"shared"},usage:null}]}]});
 expect(f.calls.every(c=>c.method===usageListMethod)).toBe(true);
 const target={machineId:"source:pool",pluginId:"pool",resourceId:"account-A",providerId:"codex",accountKey:"openai:chatgpt:wrong-account"};
 await expect(f.readRequest({force:true,resourceRefs:[{pluginId:"pool",resourceId:"account-A"}],expectedTargets:[target]})).rejects.toThrow("changed before refresh");
 expect(f.calls.every(c=>c.method===usageListMethod)).toBe(true);
});

it("rejects a partial pinned selection before reading either account", async () => {
  const f = await targetFixture();
  const target = {
    machineId: "source:pool",
    pluginId: "pool",
    resourceId: "account-A",
    providerId: "codex",
    accountKey: "openai:chatgpt:issuer-A",
  };
  await expect(
    f.read({
      resourceRefs: [
        { pluginId: "pool", resourceId: "account-A" },
        { pluginId: "pool", resourceId: "account-B" },
      ],
      expectedTargets: [target],
    }),
  ).rejects.toThrow("changed before refresh");
  expect(f.effects).toEqual([]);
});

it("never displays a legacy measurement for a different listed account", async () => {
  const f = await targetFixture({ v2: false, legacyAccountKey: "issuer:other" });
  const result = await f.read({
    resourceRefs: [{ pluginId: "pool", resourceId: "account-A" }],
  });
  expect(selectedProvider(result)).toMatchObject({
    resourceIdentity: { accountKey: "openai:chatgpt:issuer-A" },
    usage: { status: "error" },
  });
  expect(JSON.stringify(result)).not.toContain("issuer:other");
});

it("keeps unattributed observations readable without offering account refresh", async () => {
  const f = await targetFixture({ unattributed: true });
  const result = await f.read({
    force: true,
    resourceRefs: [{ pluginId: "pool", resourceId: "account-A" }],
  });
  expect(f.effects.map((effect) => effect.method)).toEqual([
    usageObservationMethod,
  ]);
  expect(selectedProvider(result)).toMatchObject({
    refreshSupported: false,
    quotaObservation: { resource: { accountKey: null } },
  });
});

it("reads cached v2 observations without legacy collection even with an explicit target and force", async () => {
  const f = await fixture();
  const result = await f.readRequest({
    cachedObservations: true,
    providerIds: [],
    force: true,
    resourceRefs: [{ pluginId: "pool", resourceId: "account-A" }],
  });
  expect(result).toMatchObject({
    machines: [{ providers: [{ quotaObservation: observation() }] }],
  });
  expect(f.calls.some((call) => call.method === usageFetchMethod)).toBe(false);
});
