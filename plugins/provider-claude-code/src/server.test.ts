import { describe, expect, it } from "vitest";
import type { PluginProviderOptionsContext } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import claudeCodePlugin from "../server.js";

function loadClaudeCodePlugin() {
  const host = createFakePluginHost({ pluginId: "provider-claude-code" });
  claudeCodePlugin(host.bb);
  const declaration = host.harness.registrations.providerRegistrations.find(
    (entry) => entry.id === "claude-code",
  );
  if (declaration === undefined) {
    throw new Error("expected Claude Code to be registered");
  }
  return { declaration, host };
}

function providerOptions(
  declaration: ReturnType<typeof loadClaudeCodePlugin>["declaration"],
  settings: PluginProviderOptionsContext["settings"],
) {
  const deriveProviderOptions = declaration.deriveProviderOptions;
  if (deriveProviderOptions === undefined) {
    throw new Error("expected Claude Code provider options");
  }
  return deriveProviderOptions({
    threadId: "thread-1",
    projectId: "project-1",
    model: "claude-sonnet-5",
    permissionMode: "accept-edits",
    settings,
  });
}

describe("the Claude Code provider settings", () => {
  it.each([
    "chromeEnabled",
    "disable1MContext",
    "artifactsEnabled",
    "fullAccessApprovalsEnabled",
    "commandDescriptionsEnabled",
  ])("keeps %s off by default and derives an explicit opt-in", (key) => {
    const { declaration, host } = loadClaudeCodePlugin();

    expect(host.harness.registrations.settingsDescriptors[key]).toMatchObject({
      type: "boolean",
      default: false,
    });
    expect(providerOptions(declaration, {})[key]).toBe(false);
    expect(providerOptions(declaration, { [key]: true })[key]).toBe(true);
  });

  it("defaults native subagent concurrency to 64 even when delegation is disabled", () => {
    const { declaration, host } = loadClaudeCodePlugin();
    expect(
      host.harness.registrations.settingsDescriptors.maxConcurrentSubagents,
    ).toMatchObject({
      type: "number",
      default: 64,
    });
    expect(providerOptions(declaration, {}).maxConcurrentSubagents).toBe(64);
    expect(
      providerOptions(declaration, {
        subagentsDisabled: true,
        maxConcurrentSubagents: 256,
      }),
    ).toMatchObject({
      providerSubagentsEnabled: false,
      maxConcurrentSubagents: 256,
    });
  });

  it.each([1, 64, 256])(
    "accepts native subagent concurrency %s",
    async (limit) => {
      const { declaration, host } = loadClaudeCodePlugin();
      await host.harness.behavior.setSettings({
        maxConcurrentSubagents: limit,
      });
      expect(
        providerOptions(declaration, { maxConcurrentSubagents: limit })
          .maxConcurrentSubagents,
      ).toBe(limit);
    },
  );

  it.each([0, -1, 257, 1.5])(
    "rejects native subagent concurrency %s",
    async (limit) => {
      const { host } = loadClaudeCodePlugin();
      await expect(
        host.harness.behavior.setSettings({ maxConcurrentSubagents: limit }),
      ).rejects.toThrow();
    },
  );

  it("keeps the Claude Code sandbox on by default and derives an explicit opt-out", () => {
    const { declaration, host } = loadClaudeCodePlugin();

    expect(
      host.harness.registrations.settingsDescriptors.sandboxEnabled,
    ).toMatchObject({ type: "boolean", default: true });
    expect(providerOptions(declaration, {}).sandboxEnabled).toBe(true);
    expect(
      providerOptions(declaration, { sandboxEnabled: false }).sandboxEnabled,
    ).toBe(false);
  });
});
