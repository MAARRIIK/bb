import { afterEach, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";

type FakeHost = ReturnType<typeof createFakePluginHost>;
const hosts: FakeHost[] = [];
const threadId = "thread-web-generation";
const frozenTarget = {
  hostId: "workspace-host",
  instanceId: "selected-window",
  generation: "original-generation",
};

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.harness.dispose()));
});

function isPlugin(
  value: unknown,
): value is (api: FakeHost["bb"]) => void | Promise<void> {
  return typeof value === "function";
}

async function loadPlugin(relativePath: string) {
  const loaded: unknown = await import(
    new URL(relativePath, import.meta.url).href
  );
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    !("default" in loaded) ||
    !isPlugin(loaded.default)
  )
    throw new Error("Expected a server plugin entrypoint");
  return loaded.default;
}

it("refuses a generation rotation between DeepSeek outer validation and actual Browser Automation admission", async () => {
  const [deepSeekPlugin, browserPlugin] = await Promise.all([
    loadPlugin("../../../plugins/provider-deepseek-web/server.ts"),
    loadPlugin("../../../plugins/browser-automation/server.ts"),
  ]);
  let generation = frozenTarget.generation;
  const worker = vi.fn(async ({ method }: { method: string }) =>
    method === "prepare"
      ? { status: "ready", version: "test", source: "release" }
      : null,
  );
  const browser = createFakePluginHost({
    pluginId: "browser-automation",
    experimental_callHostRpc: worker,
    sdk: {
      threads: { get: async () => makeThreadResponse({ id: threadId }) },
      experimental_desktopBrowsers: {
        listInstances: async () => ({
          instances: [{ ...frozenTarget, generation, label: "Window" }],
        }),
        acquireControl: async () => ({
          leaseId: "synthetic-lease",
          expiresAt: Date.now() + 60_000,
        }),
        openConnection: async () => ({
          hostId: frozenTarget.hostId,
          expiresAt: Date.now() + 60_000,
          wsEndpoint: "ws://127.0.0.1:9999/synthetic",
        }),
        listTabs: async () => ({
          tabs: [
            {
              tabId: "dedicated-tab",
              threadId,
              control: { leaseId: "synthetic-lease" },
            },
          ],
        }),
        subscribe: () => ({ dispose() {} }),
        releaseControl: async () => ({ ok: true }),
      },
    },
  });
  hosts.push(browser);
  await browserPlugin(browser.bb);
  const deepSeek = createFakePluginHost({
    pluginId: "provider-deepseek-web",
    sdk: {
      experimental_webConnections: {
        list: async () => ({
          profiles: [
            {
              id: "55555555-5555-4555-8555-555555555551",
              hostId: frozenTarget.hostId,
              providerId: "deepseek-web",
              label: "Private",
              revision: 1,
              storageGeneration: "55555555-5555-4555-8555-555555555552",
              sessionGeneration: 1,
              sessionId: "55555555-5555-4555-8555-555555555553",
              state: "unverified",
              target: null,
              expiresAt: null,
              pendingStorageGeneration: null,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        }),
      },
      threads: {
        get: async () =>
          makeThreadResponse({
            id: threadId,
            providerId: "deepseek-web",
            environmentId: "workspace",
          }),
      },
      environments: {
        get: async () => ({
          id: "workspace",
          hostId: frozenTarget.hostId,
          path: "/workspace",
          status: "ready",
        }),
      },
      experimental_desktopBrowsers: {
        listInstances: async () => ({
          instances: [{ ...frozenTarget, label: "Window" }],
        }),
        createTab: async () => {
          generation = "rotated-after-outer-validation";
          return { tab: { tabId: "dedicated-tab" } };
        },
        closeTab: async () => ({ ok: true }),
      },
      plugins: {
        callRpc: async (input) =>
          browser.harness.callRpc(input.method, input.input, {
            signal: input.signal,
          }),
      },
    },
  });
  hosts.push(deepSeek);
  await deepSeekPlugin(deepSeek.bb);
  await expect(
    deepSeek.harness.callRpc("connect", {
      threadId,
      target: frozenTarget,
      profileId: "55555555-5555-4555-8555-555555555551",
    }),
  ).rejects.toThrow(/generation|target|window/i);
  expect(
    deepSeek.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
  ).toHaveLength(1);
  expect(
    await deepSeek.bb.storage.kv.get(
      `bindings/${encodeURIComponent(threadId)}`,
    ),
  ).toBeUndefined();
  expect(
    browser.harness.sdk.callsTo("experimental_desktopBrowsers.acquireControl"),
  ).toEqual([]);
  expect(
    browser.harness.sdk.callsTo("experimental_desktopBrowsers.openConnection"),
  ).toEqual([]);
  expect(worker).not.toHaveBeenCalled();
});
