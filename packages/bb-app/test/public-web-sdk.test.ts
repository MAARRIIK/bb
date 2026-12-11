import { expect, it } from "vitest";
import { BBSdk } from "../src/public-sdk.js";
it("routes the public SDK WEB profile and IDE preference areas through the common typed HTTP contracts", async () => {
  const requests: Array<{ path: string; body: unknown }> = [];
  const values = {
    "threadContextCard.pinned": true,
    "sidebar.updates.providerCli": false,
  };
  const revisions = {
    "threadContextCard.pinned": 2,
    "sidebar.updates.providerCli": 3,
  };
  const sdk = new BBSdk({
    baseUrl: "http://controlled-sdk.invalid",
    fetch: async (input, init) => {
      const request = new Request(input, init),
        path = new URL(request.url).pathname;
      requests.push({
        path,
        body: request.method === "POST" ? await request.json() : null,
      });
      if (path === "/api/v1/web-connections/list")
        return Response.json({ profiles: [] });
      if (
        path === "/api/v1/ide-tools/preferences/export" ||
        path === "/api/v1/ide-tools/preferences/apply"
      )
        return Response.json({
          document: { schemaVersion: 1, values },
          revisions,
        });
      throw Error("Unexpected SDK path " + path);
    },
  });
  expect(
    await sdk.experimental_webConnections.list({ hostId: "chosen-host" }),
  ).toEqual({ profiles: [] });
  const snapshot = await sdk.experimental_ideTools.preferencesExport();
  await sdk.experimental_ideTools.preferencesApply({
    document: snapshot.document,
    expectedRevisions: snapshot.revisions,
  });
  expect(requests).toEqual([
    { path: "/api/v1/web-connections/list", body: { hostId: "chosen-host" } },
    { path: "/api/v1/ide-tools/preferences/export", body: {} },
    {
      path: "/api/v1/ide-tools/preferences/apply",
      body: {
        document: { schemaVersion: 1, values },
        expectedRevisions: revisions,
      },
    },
  ]);
});

it("exposes quota inventory/read/ledger on the public runtime facade with the exact selected target", async () => {
  const target = {
    machineId: "source:pool",
    pluginId: "pool",
    resourceId: "opaque",
    providerId: "codex",
    accountKey: "openai:chatgpt:a",
  };
  const requests: Array<{ path: string; body: unknown }> = [];
  const sdk = new BBSdk({
    baseUrl: "http://controlled-sdk.invalid",
    fetch: async (input, init) => {
      const request = new Request(input, init),
        path = new URL(request.url).pathname;
      requests.push({ path, body: await request.json() });
      if (path === "/api/v1/quota/inventory")
        return Response.json({ snapshots: [], availability: "unavailable" });
      if (path === "/api/v1/quota/read") return Response.json({ target });
      if (path === "/api/v1/quota/ledger")
        return Response.json({ operations: [] });
      throw new Error("Unexpected quota facade path");
    },
  });
  expect(await sdk.experimental_quota.inventory()).toEqual({
    snapshots: [],
    availability: "unavailable",
  });
  await sdk.experimental_quota.read({ target, refresh: false });
  expect(
    await sdk.experimental_quota.ledger({
      accountRef: target.accountKey,
      limit: 10,
    }),
  ).toEqual({ operations: [] });
  expect(requests).toEqual([
    { path: "/api/v1/quota/inventory", body: {} },
    { path: "/api/v1/quota/read", body: { target, refresh: false } },
    {
      path: "/api/v1/quota/ledger",
      body: { accountRef: target.accountKey, limit: 10 },
    },
  ]);
});
