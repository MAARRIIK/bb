import { expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/browser";
import {
  withTestHarness,
  startTestServer,
  type TestAppHarness,
} from "./helpers/test-app.js";
const createClient = (h: TestAppHarness) =>
  createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (i, o) => h.app.fetch(new Request(i, o)),
    }),
  });
async function install(h: TestAppHarness, name: string) {
  const directory = join(h.config.dataDir, "quota-fixtures", name);
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      name: "bb-plugin-" + name,
      version: "0.1.0",
      bb: {
        name,
        description: "Synthetic quota source",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(
    join(directory, "server.ts"),
    "export default function plugin() {}\n",
  );
  const entry = await h.pluginService.installPath(directory);
  expect(entry.status).toBe("running");
  const api = h.pluginService.getApi(entry.id);
  if (!api) throw new Error("Missing quota fixture");
  return { api, id: entry.id };
}
it("rejects machine/foreign access and exposes an explicit unavailable source with no consume endpoint", async () =>
  withTestHarness(async (h) => {
    for (const path of ["inventory", "read", "ledger"]) {
      const response = await h.app.request("/api/v1/quota/" + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-bb-gate-auth": "machine",
        },
        body: "{}",
      });
      expect(response.status).toBe(403);
    }
    const foreign = await h.app.request("/api/v1/quota/inventory", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://foreign.example",
        "Sec-Fetch-Site": "cross-site",
      },
      body: "{}",
    });
    expect(foreign.status).toBe(403);
    const sdk = createClient(h);
    expect(await sdk.experimental_quota.inventory()).toEqual({
      availability: "unavailable",
      snapshots: [],
    });
    expect(
      await sdk.experimental_quota.ledger({
        accountRef: "openai:chatgpt:a",
        limit: 10,
      }),
    ).toEqual({ operations: [] });
    expect(
      (await h.app.request("/api/v1/quota/consume", { method: "POST" })).status,
    ).toBe(404);
  }));
it("uses the actual usage aggregator over HTTP SDK, pins account identity before refresh and shares its cached snapshot", async () => {
  const h = await startTestServer();
  try {
    h.pluginService.bindSdk({ baseUrl: h.baseUrl });
    const consumer = await h.pluginService.install("builtin:provider-usage", {
      kind: "root",
    });
    expect(consumer.status).toBe("running");
    expect(consumer.id).toBe("bb--provider-usage");
    const source = await install(h, "quota-pool");
    let key = "openai:chatgpt:account-a",
      reads = 0,
      refreshes = 0;
    const now = Date.now();
    const resource = () => ({
      id: "opaque:resource-a",
      providerId: "codex",
      accountKey: key,
      label: "Account A",
      scope: { kind: "shared" },
    });
    const window = {
      id: "five-hour",
      model: null,
      kind: "five-hour",
      durationSeconds: 18000,
      legacyDisplayMinutes: 300,
      state: "known",
      usedPercent: 100,
      utilizationPrecision: "exact-provider",
      resetsAt: new Date(now + 3600000).toISOString(),
      observedAt: now,
      measurementSource: "usage",
      utilizationObservedAt: now,
      utilizationSource: "usage",
      reportedStatus: null,
    };
    const method = (input: z.ZodType = z.unknown()) => ({
      input,
      output: z.unknown(),
      experimental_description: "Synthetic quota source contract",
    });
    source.api.rpc.register(
      defineRpcContract({
        "provider-usage.v1.listResources": method(),
        "provider-usage.v2.readObservation": method(),
        "provider-usage.v1.getResource": method(),
      }),
      {
        "provider-usage.v1.listResources": () => ({
          label: "Synthetic pool",
          resources: [resource()],
        }),
        "provider-usage.v2.readObservation": () => {
          reads++;
          return {
            resource: resource(),
            availability: "observed",
            observedAt: now,
            refreshError: null,
            windows: [window],
          };
        },
        "provider-usage.v1.getResource": () => {
          refreshes++;
          return {
            accountKey: key,
            observedAt: now,
            usage: {
              status: "ok",
              accountEmail: null,
              planLabel: null,
              windows: [],
            },
          };
        },
      },
      {
        experimental_discoverable: true,
        experimental_description: "Synthetic quota resource source",
      },
    );
    const sdk = createClient(h);
    const inventory = await sdk.experimental_quota.inventory();
    expect(reads).toBe(0);
    expect(refreshes).toBe(0);
    const warm = await sdk.experimental_quota.inventory({
      cachedObservations: true,
    });
    expect(warm.snapshots[0].windows[0]).toMatchObject({
      kind: "five-hour",
      usedPercent: 100,
      utilizationObservedAt: now,
    });
    expect(reads).toBe(1);
    expect(refreshes).toBe(0);
    const live = await sdk.experimental_quota.inventory({ live: true });
    expect(live.snapshots[0].windows[0].usedPercent).toBe(100);
    expect(reads).toBe(1);
    expect(refreshes).toBe(0);
    const target = inventory.snapshots[0].target;
    expect(target).toEqual({
      machineId: "source:" + source.id,
      pluginId: source.id,
      resourceId: "opaque:resource-a",
      providerId: "codex",
      accountKey: key,
    });
    const snapshot = await sdk.experimental_quota.read({
      target,
      refresh: true,
    });
    expect(refreshes).toBe(1);
    expect(reads).toBe(2);
    expect(snapshot.windows[0]).toMatchObject({
      kind: "five-hour",
      usedPercent: 100,
      utilizationPrecision: "exact-provider",
      utilizationObservedAt: now,
    });
    expect(
      (await sdk.experimental_quota.inventory()).snapshots[0].snapshotId,
    ).toBe(snapshot.snapshotId);
    key = "openai:chatgpt:account-b";
    await expect(
      sdk.experimental_quota.read({ target, refresh: true }),
    ).rejects.toThrow("unavailable or changed");
    expect(refreshes).toBe(1);
    const invalid = await h.app.request("/api/v1/quota/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: { ...target, accountKey: undefined },
        refresh: true,
      }),
    });
    expect(invalid.status).toBe(400);
  } finally {
    await h.close();
  }
});
