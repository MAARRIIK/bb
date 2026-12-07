import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { accountPoolConfigSchema, accountSchema } from "./contracts.js";
import { createHub } from "./hub.js";
import { createCodexAdapter } from "./codex-adapter.js";
import {
  AccountStore,
  HubTokenStore,
  PoolAffinityStore,
  QUOTA_MIGRATIONS,
  QuotaStore,
} from "./store.js";
import { registerUsageSource } from "./usage-source.js";
import { usageListMethod, usageResourceListSchema } from "./usage-contract.js";
import {
  usageObservationMethod,
  usageObservationSchema,
} from "./quota-observation-contract.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function fixture() {
  const dataDir = await fs.mkdtemp(
    path.join(tmpdir(), "bb-cached-quota-reader-"),
  );
  const host = createFakePluginHost({ pluginId: "account-pool", dataDir });
  cleanups.push(async () => {
    await host.harness.lifecycle.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const database = host.bb.storage.database();
  host.bb.storage.migrate(database, QUOTA_MIGRATIONS);
  const records = [
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
  ].map((id, index) =>
    accountSchema.parse({
      id,
      provider: "codex",
      kind: "oauth",
      label: `Account ${index}`,
      email: null,
      codexAccountId: `issuer-${index}`,
      subscriptionType: "plus",
      rateLimitTier: null,
      enabled: true,
      priority: index,
      createdAt: 0,
    }),
  );
  await host.bb.storage.kv.set("accounts:v1", records);
  const accounts = new AccountStore(
    host.bb.storage.kv,
    path.join(dataDir, "secrets"),
  );
  const quotas = new QuotaStore(database);
  const first = records[0];
  const second = records[1];
  if (first === undefined || second === undefined)
    throw new Error("Expected two cached accounts");
  quotas.put({
    ...quotas.get(first.id),
    observedAt: 2000,
    limitWindows: [
      {
        slot: "primary",
        windowMinutes: 300,
        durationSeconds: 18001,
        rawUsedPercent: 123.456,
        rawUsedPercentObservedAt: 1000,
        rawUsedPercentSource: "usage",
        utilization: 1,
        resetAt: 4102444800000,
        status: "rejected",
        observedAt: 1000,
        source: "usage",
      },
      {
        slot: "secondary",
        windowMinutes: 10080,
        durationSeconds: 604800,
        rawUsedPercent: 0,
        rawUsedPercentObservedAt: 2000,
        rawUsedPercentSource: "header",
        utilization: 0,
        resetAt: null,
        status: "allowed",
        observedAt: 2000,
        source: "header",
      },
    ],
  });
  const deniedNetwork = vi.fn(async () => {
    throw new Error("Cached reads must not contact a provider");
  });
  const tokensDir = path.join(dataDir, "tokens");
  const hubTokens = new HubTokenStore(tokensDir, () => 3000);
  const hub = createHub({
    accounts,
    quotas,
    affinity: new PoolAffinityStore(database),
    hubTokens,
    getSettings: () => accountPoolConfigSchema.parse({}),
    now: () => 3000,
    fetch: deniedNetwork,
  });
  const secretRead = vi.spyOn(accounts, "readSecret");
  const secretWrite = vi.spyOn(accounts, "writeSecret");
  const refresh = vi.spyOn(hub, "refreshUsage");
  const writeQuota = vi.spyOn(quotas, "put");
  const status = vi.spyOn(hub, "status");
  registerUsageSource(host.bb, hub);
  const read = async (id: string) =>
    usageObservationSchema.parse(
      await host.harness.behavior.callRpc(usageObservationMethod, {
        resourceId: id,
      }),
    );
  const noEffects = () => {
    expect(deniedNetwork).not.toHaveBeenCalled();
    expect(secretRead).not.toHaveBeenCalled();
    expect(secretWrite).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(writeQuota).not.toHaveBeenCalled();
  };
  return {
    host,
    quotas,
    first,
    second,
    read,
    noEffects,
    status,
    writeQuota,
    tokensDir,
    hubTokens,
  };
}

it("reads exactly the selected account's retained observation through the registered cached v2 RPC", async () => {
  const f = await fixture();
  const siblingBefore = f.quotas.get(f.second.id);
  expect(await f.read(f.first.id)).toMatchObject({
    resource: {
      id: f.first.id,
      accountKey: "openai:chatgpt:issuer-0",
      scope: { kind: "shared" },
    },
    observedAt: 2000,
    availability: "observed",
    windows: [
      {
        usedPercent: 123.456,
        durationSeconds: 18001,
        utilizationObservedAt: 1000,
      },
      { usedPercent: 0, durationSeconds: 604800, utilizationObservedAt: 2000 },
    ],
  });
  expect(f.status).not.toHaveBeenCalled();
  expect(f.quotas.get(f.second.id)).toEqual(siblingBefore);
  f.noEffects();
});

it("returns a sanitized refresh failure alongside the last persisted windows on a cold reader", async () => {
  const f = await fixture();
  f.quotas.put({
    ...f.quotas.get(f.first.id),
    error: "raw-secret-looking-failure",
  });
  f.writeQuota.mockClear();
  const observation = await f.read(f.first.id);
  expect(observation).toMatchObject({
    refreshError:
      "Usage could not be collected for this account. Try refreshing usage.",
    windows: [{ usedPercent: 123.456 }, { usedPercent: 0 }],
  });
  expect(JSON.stringify(observation)).not.toContain(
    "raw-secret-looking-failure",
  );
  f.noEffects();
});

it("rejects refresh fields and missing resources without collecting any account", async () => {
  const f = await fixture();
  await expect(
    f.host.harness.behavior.callRpc(usageObservationMethod, {
      resourceId: f.first.id,
      refresh: false,
    }),
  ).rejects.toThrow();
  await expect(f.read("missing-resource")).rejects.toThrow(
    "Usage resource no longer exists",
  );
  f.noEffects();
});

it("keeps existing v1 inventory compatible and missing observations explicit", async () => {
  const f = await fixture();
  const listed = usageResourceListSchema.parse(
    await f.host.harness.behavior.callRpc(usageListMethod, {}),
  );
  expect(listed.resources.map((resource) => resource.id)).toEqual([
    f.first.id,
    f.second.id,
  ]);
  expect(await f.read(f.second.id)).toMatchObject({
    availability: "never-observed",
    observedAt: null,
    windows: [],
  });
  f.noEffects();
});

it("does not initialize or read a real cold stored hub-token inventory during cached quota RPC", async () => {
  const f = await fixture();
  const warmTokens = new HubTokenStore(f.tokensDir, () => 3000);
  await warmTokens.forHost("synthetic-existing-host");
  expect((await fs.readdir(f.tokensDir)).length).toBeGreaterThan(0);
  const list = vi.spyOn(f.hubTokens, "list");
  const initialize = vi.spyOn(f.hubTokens, "initialize");
  const mkdir = vi
    .spyOn(fs, "mkdir")
    .mockRejectedValue(
      new Error("Cached quota must not create token directories"),
    );
  const chmod = vi
    .spyOn(fs, "chmod")
    .mockRejectedValue(
      new Error("Cached quota must not change token permissions"),
    );
  const readdir = vi
    .spyOn(fs, "readdir")
    .mockRejectedValue(
      new Error("Cached quota must not enumerate token files"),
    );
  const readFile = vi
    .spyOn(fs, "readFile")
    .mockRejectedValue(new Error("Cached quota must not read token bytes"));
  const observation = await f.read(f.first.id);
  expect(observation.windows).toMatchObject([
    { usedPercent: 123.456 },
    { usedPercent: 0 },
  ]);
  expect(list).not.toHaveBeenCalled();
  expect(initialize).not.toHaveBeenCalled();
  expect(mkdir).not.toHaveBeenCalled();
  expect(chmod).not.toHaveBeenCalled();
  expect(readdir).not.toHaveBeenCalled();
  expect(readFile).not.toHaveBeenCalled();
  f.noEffects();
});

it("retains a cold explicit zero-percent header without inventing a duration or reset", async () => {
  const f = await fixture();
  const adapter = createCodexAdapter({
    refreshUrl: "https://auth.example.invalid/token",
    usageUrl: "https://usage.example.invalid/usage",
  });
  const observed = adapter.quotaFromHeaders(
    f.second.id,
    new Headers({ "x-codex-primary-used-percent": "0" }),
    f.quotas.get(f.second.id),
    "other",
    3000,
  );
  f.quotas.put(observed);
  f.writeQuota.mockClear();
  expect(await f.read(f.second.id)).toMatchObject({
    availability: "observed",
    observedAt: 3000,
    windows: [
      {
        state: "known",
        usedPercent: 0,
        utilizationPrecision: "exact-provider",
        utilizationObservedAt: 3000,
        utilizationSource: "header",
        durationSeconds: null,
        legacyDisplayMinutes: null,
        resetsAt: null,
      },
    ],
  });
  f.noEffects();
});

it("exposes a cached duration-only observation as unknown quantity without refresh", async () => {
  const f = await fixture();
  const adapter = createCodexAdapter({
    refreshUrl: "https://auth.example.invalid/token",
    usageUrl: "https://usage.example.invalid/usage",
  });
  const observed = adapter.quotaFromHeaders(
    f.second.id,
    new Headers({ "x-codex-primary-window-minutes": "300.5" }),
    f.quotas.get(f.second.id),
    "other",
    3000,
  );
  f.quotas.put(observed);
  f.writeQuota.mockClear();
  expect(await f.read(f.second.id)).toMatchObject({
    availability: "observed",
    observedAt: 3000,
    windows: [
      {
        durationSeconds: 18030,
        kind: "custom",
        state: "unknown",
        usedPercent: null,
        utilizationPrecision: "unknown",
        utilizationObservedAt: null,
        utilizationSource: null,
        resetsAt: null,
      },
    ],
  });
  f.noEffects();
});

it("lists exact legacy resource payloads and reads cached v2 data without loading a cold hub-token inventory", async () => {
  const f = await fixture();
  const warmTokens = new HubTokenStore(f.tokensDir, () => 3000);
  await warmTokens.forHost("synthetic-existing-host");
  expect((await fs.readdir(f.tokensDir)).length).toBeGreaterThan(0);
  const listTokens = vi.spyOn(f.hubTokens, "list");
  const initialize = vi.spyOn(f.hubTokens, "initialize");
  const mkdir = vi
    .spyOn(fs, "mkdir")
    .mockRejectedValue(
      new Error("Cached quota inventory must not create token directories"),
    );
  const chmod = vi
    .spyOn(fs, "chmod")
    .mockRejectedValue(
      new Error("Cached quota inventory must not change token permissions"),
    );
  const readdir = vi
    .spyOn(fs, "readdir")
    .mockRejectedValue(
      new Error("Cached quota inventory must not enumerate token files"),
    );
  const readFile = vi
    .spyOn(fs, "readFile")
    .mockRejectedValue(
      new Error("Cached quota inventory must not read token bytes"),
    );
  const listed = usageResourceListSchema.parse(
    await f.host.harness.behavior.callRpc(usageListMethod, {}),
  );
  expect(listed).toEqual({
    label: "Account Pooler",
    resources: [
      {
        id: f.first.id,
        accountKey: "openai:chatgpt:issuer-0",
        providerId: "codex",
        label: "Codex",
        scope: { kind: "shared" },
      },
      {
        id: f.second.id,
        accountKey: "openai:chatgpt:issuer-1",
        providerId: "codex",
        label: "Codex",
        scope: { kind: "shared" },
      },
    ],
  });
  expect(await f.read(f.first.id)).toMatchObject({
    resource: {
      id: f.first.id,
      accountKey: "openai:chatgpt:issuer-0",
      providerId: "codex",
      scope: { kind: "shared" },
    },
    windows: [{ usedPercent: 123.456 }, { usedPercent: 0 }],
  });
  expect(listTokens).not.toHaveBeenCalled();
  expect(initialize).not.toHaveBeenCalled();
  expect(mkdir).not.toHaveBeenCalled();
  expect(chmod).not.toHaveBeenCalled();
  expect(readdir).not.toHaveBeenCalled();
  expect(readFile).not.toHaveBeenCalled();
  f.noEffects();
});
