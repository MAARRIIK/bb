import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createPiProviderBridge } from "./bridge.js";
import {
  startFakePiBridge,
  FULL_PERMISSION_OPTIONS,
  type FakePiBridgeHarness,
} from "./test-support.js";

let harness: FakePiBridgeHarness | undefined;
afterEach(async () => {
  await harness?.teardown();
  harness = undefined;
  createPiProviderBridge();
});

async function setup() {
  createPiProviderBridge("openrouter");
  harness = await startFakePiBridge({
    prefix: "bb-openrouter-route-",
    initialize: true,
  });
  vi.stubEnv("OPENROUTER_API_KEY", "ambient-untrusted-key");
  const file = join(harness.workspaceDir, "models.json");
  writeFileSync(
    file,
    JSON.stringify([
      {
        id: "fake-model",
        name: "Other",
        provider: "fake-provider",
        reasoning: false,
      },
      {
        id: "openrouter/fake-provider/fake-model",
        name: "Collision",
        provider: "other-family",
        reasoning: false,
      },
      {
        id: "vendor/model",
        name: "Routed",
        provider: "openrouter",
        reasoning: false,
        input: ["text"],
        contextWindow: 12345,
      },
    ]),
  );
  vi.stubEnv("FAKE_PI_MODELS_FILE", file);
  return harness;
}

it("advertises only the OpenRouter catalog with native IDs and a valid default", async () => {
  const bridge = await setup();
  const keyEnv = { OPENROUTER_API_KEY: "sk-or-v1-" + "1".repeat(64) };
  const result = await bridge.request(1, "model/list", {
    cwd: bridge.workspaceDir,
    envVars: keyEnv,
  });
  expect(result.error).toBeUndefined();
  expect(result.result).toMatchObject({
    models: [
      {
        id: "vendor/model",
        model: "vendor/model",
        isDefault: true,
        experimental_contextWindowTokens: 12345,
      },
    ],
    selectedOnlyModels: [],
  });
  expect(JSON.stringify(result.result)).not.toContain("fake-provider");
});

it("refuses an omitted model and models outside the OpenRouter route", async () => {
  const bridge = await setup();
  const keyEnv = { OPENROUTER_API_KEY: "sk-or-v1-" + "1".repeat(64) };
  const omitted = await bridge.startThread("thr_no_model");
  expect(omitted.error).toMatchObject({
    message: expect.stringContaining("Save an OpenRouter API key"),
  });
  const cross = await bridge.startThread("thr_cross", {
    options: {
      ...FULL_PERMISSION_OPTIONS,
      model: "fake-provider/fake-model",
      envVars: keyEnv,
    },
  });
  expect(cross.error).toMatchObject({
    message: expect.stringContaining("Failed to resolve openrouter model"),
  });
});

it("rejects ambient shell keys without a bound connection", async () => {
  const bridge = await setup();
  const models = await bridge.request(1, "model/list", {
    cwd: bridge.workspaceDir,
  });
  expect(models.error).toMatchObject({
    message: expect.stringContaining("Save an OpenRouter API key"),
  });
  const health = await bridge.request(2, "provider/health", {
    providerId: "openrouter",
  });
  expect(health.result).toMatchObject({
    health: { status: "unauthenticated" },
  });
});

it("starts an OpenRouter session using its exact native model route", async () => {
  const bridge = await setup();
  const keyEnv = { OPENROUTER_API_KEY: "sk-or-v1-" + "1".repeat(64) };
  const started = await bridge.startThread("thr_routed", {
    options: {
      ...FULL_PERMISSION_OPTIONS,
      model: "vendor/model",
      envVars: keyEnv,
    },
  });
  expect(started.error, JSON.stringify(started)).toBeUndefined();
  expect(started.result).toMatchObject({
    providerThreadId: expect.stringMatching(/^openrouter_/),
  });
});
