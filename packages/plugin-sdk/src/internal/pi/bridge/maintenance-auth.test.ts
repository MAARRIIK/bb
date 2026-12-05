import { afterEach, expect, it, vi } from "vitest";
import { experimental_createBridgeJsonRpcTestHarness as createHarness } from "../../../provider-bridge-testing.js";

const calls = vi.hoisted(() => [] as NodeJS.ProcessEnv[]);
vi.mock("./provider-maintenance.js", () => ({
  getPiInstallGate: async (env: NodeJS.ProcessEnv) => {
    calls.push(env);
    return { ok: true, installedVersion: "0.84.4" };
  },
  getPiProviderInstallationStatus: async (env: NodeJS.ProcessEnv) => {
    calls.push(env);
    return { supported: false };
  },
  getPiProviderInstallationRun: async (env: NodeJS.ProcessEnv) => {
    calls.push(env);
    return { supported: false };
  },
  piHealthResult: (status: string) => ({ supported: true, health: { status } }),
  resetPiInstallGateForTests: () => {},
}));
vi.mock("./catalog.js", () => ({
  getPiCatalog: async () => ({
    rawModels: async () => [],
    listModels: async () => ({ models: [], selectedOnlyModels: [] }),
    probe: async () => ({}),
  }),
  closeAllPiCatalogs: async () => {},
  createLiveContextWindowResolver: () => ({
    resolve: () => null,
    learn: () => {},
  }),
}));
import {
  createPiProviderBridge,
  experimental_closeAllForTests,
} from "./bridge.js";

afterEach(async () => {
  calls.length = 0;
  await experimental_closeAllForTests();
  createPiProviderBridge();
});

it("keeps the connection key away from every version/install maintenance boundary", async () => {
  const bridge = createPiProviderBridge("openrouter");
  const harness = createHarness(bridge.handleLine);
  const envVars = { OPENROUTER_API_KEY: "sk-or-v1-" + "1".repeat(64) };
  try {
    for (const [index, method, params] of [
      [1, "model/list", { envVars }],
      [2, "provider/health", { providerId: "openrouter", envVars }],
      [
        3,
        "provider/installation/status",
        { providerId: "openrouter", envVars, checkUpdates: false },
      ],
      [
        4,
        "provider/installation/run",
        { providerId: "openrouter", envVars, action: "update" },
      ],
    ] as const) {
      harness.sendRequest(index, method, params);
      await vi.waitFor(() =>
        expect(harness.messages.some((message) => message.id === index)).toBe(
          true,
        ),
      );
    }
    expect(calls).toHaveLength(4);
    for (const env of calls) expect(env.OPENROUTER_API_KEY).toBeUndefined();
  } finally {
    harness.restore();
  }
});
