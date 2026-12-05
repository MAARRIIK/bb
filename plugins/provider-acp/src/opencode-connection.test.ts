import { afterEach, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeHostResponse,
} from "@get-bb/plugin-sdk/testing";
import { registerOpenCodeConnection } from "./opencode-connection.js";

const hosts: ReturnType<typeof createFakePluginHost>[] = [];
afterEach(async () => {
  await Promise.all(
    hosts.splice(0).map((host) => host.harness.lifecycle.dispose()),
  );
});
function setup(custom = "", connected = true) {
  const host = createFakePluginHost({
    pluginId: "provider-acp",
    sdk: {
      hosts: {
        get: async () =>
          makeHostResponse({
            id: "machine",
            status: connected ? "connected" : "disconnected",
          }),
      },
      terminals: { list: async () => ({ sessions: [] }) },
    },
  });
  hosts.push(host);
  registerOpenCodeConnection(host.bb, {
    read: async () => custom,
    update: async () => {},
  });
  return host;
}

it("keeps the existing native provider and does not create an alternate agent", async () => {
  const { harness } = setup();
  expect(await harness.behavior.callRpc("opencode.setup", {})).toEqual({
    nativeLaunch: true,
  });
  expect(harness.registrations.providerRegistrations).toEqual([]);
  expect(harness.sdk.callsTo("terminals.create")).toEqual([]);
});

it("blocks native sign-in for a custom command or environment", async () => {
  const { harness } = setup(
    JSON.stringify([
      {
        id: "opencode",
        displayName: "Custom",
        command: "wrapper",
        args: ["acp"],
      },
    ]),
  );
  expect(await harness.behavior.callRpc("opencode.setup", {})).toEqual({
    nativeLaunch: false,
  });
  await expect(
    harness.behavior.callRpc("opencode.login", { hostId: "machine" }),
  ).rejects.toThrow("custom OpenCode");
  expect(harness.sdk.callsTo("terminals.create")).toEqual([]);
});

it("does not start a sign-in terminal on an offline machine", async () => {
  const { harness } = setup("", false);
  await expect(
    harness.behavior.callRpc("opencode.login", { hostId: "machine" }),
  ).rejects.toThrow("connected");
  expect(harness.sdk.callsTo("terminals.create")).toEqual([]);
});

it("reuses a running native sign-in terminal", async () => {
  const { harness } = setup();
  harness.sdk.stub("terminals.list", async () => ({
    sessions: [
      {
        id: "term",
        title: "BB sign-in: OpenCode",
        status: "running",
        threadId: null,
        environmentId: null,
        hostId: "machine",
        initialCwd: "/tmp",
        cols: 100,
        rows: 28,
        exitCode: null,
        closeReason: null,
        createdAt: 0,
        updatedAt: 0,
        lastUserInputAt: null,
      },
    ],
  }));
  const results = await Promise.all([
    harness.behavior.callRpc("opencode.login", { hostId: "machine" }),
    harness.behavior.callRpc("opencode.login", { hostId: "machine" }),
  ]);
  expect(results).toEqual([{ terminalId: "term" }, { terminalId: "term" }]);
  expect(harness.sdk.callsTo("terminals.list")).toHaveLength(1);
  expect(harness.sdk.callsTo("terminals.create")).toEqual([]);
});
