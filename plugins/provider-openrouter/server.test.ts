import { afterEach, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeHostResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";

const hosts: ReturnType<typeof createFakePluginHost>[] = [];
afterEach(async () => {
  await Promise.all(
    hosts.splice(0).map((host) => host.harness.lifecycle.dispose()),
  );
});
function setup() {
  const host = createFakePluginHost({
    pluginId: "provider-openrouter",
    sdk: {
      hosts: {
        get: async () =>
          makeHostResponse({ id: "machine", status: "connected" }),
      },
    },
  });
  hosts.push(host);
  plugin(host.bb);
  return host;
}
const key = "sk-or-v1-" + "1".repeat(64);
const context = { hostId: "machine", threadId: null, projectId: null };

it("registers a standalone identity and routes secrets only to its bound bridge and machine", async () => {
  const { harness } = setup();
  const status = await harness.behavior.runCli([
    "connect",
    "--machine",
    "machine",
    "--api-key",
    key,
  ]);
  expect(status.exitCode).toBe(0);
  expect(status.stdout).not.toContain(key);
  expect(JSON.parse(status.stdout)).toEqual({
    configured: true,
    hostId: "machine",
  });
  expect(
    harness.registrations.providerRegistrations[0]?.env?.experimental_private,
  ).toEqual(["OPENROUTER_API_KEY"]);
  expect(
    harness.registrations.providerRegistrations.map((provider) => provider.id),
  ).toEqual(["openrouter"]);
  expect(
    await harness.behavior.resolveProviderEnv("openrouter", context),
  ).toMatchObject([{ name: "OPENROUTER_API_KEY", value: key }]);
  expect(await harness.behavior.resolveProviderEnv("pi", context)).toEqual([]);
  expect(
    await harness.behavior.resolveProviderEnv("openrouter", {
      ...context,
      hostId: "another",
    }),
  ).toEqual([]);
  expect(await harness.behavior.callRpc("openrouter.status", {})).toEqual({
    configured: true,
    hostId: "machine",
  });
  expect(harness.inspection.logEntries).toEqual([]);
});

it("removes the key and binding without requests or changes to native credentials", async () => {
  const { harness } = setup();
  await harness.behavior.setSettings({
    openrouterApiKey: key,
    openrouterHostId: "machine",
  });
  await harness.behavior.runCli(["disconnect"]);
  expect(
    await harness.behavior.resolveProviderEnv("openrouter", context),
  ).toEqual([]);
  expect(await harness.behavior.callRpc("openrouter.status", {})).toEqual({
    configured: false,
    hostId: "",
  });
  expect(
    harness.registrations.settingsDescriptors.openrouterApiKey,
  ).toMatchObject({ secret: true });
});

it("validates key format without echoing a rejected value", async () => {
  const { harness } = setup();
  const value = "!do-not-execute-this";
  const result = await harness.behavior.runCli([
    "connect",
    "--machine",
    "machine",
    "--api-key",
    value,
  ]);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).not.toContain(value);
  expect(
    await harness.behavior.resolveProviderEnv("openrouter", context),
  ).toEqual([]);
});
