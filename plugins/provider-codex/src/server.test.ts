import { describe, expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import codexPlugin from "../server.js";

function loadCodex() {
  const host = createFakePluginHost({
    pluginId: "provider-codex",
    experimental_declaredIconNames: ["ultrafast"],
  });
  codexPlugin(host.bb);
  const declaration = host.harness.registrations.providerRegistrations.find(
    (entry) => entry.id === "codex",
  );
  if (!declaration?.deriveProviderOptions)
    throw new Error("Missing Codex provider options");
  return { host, derive: declaration.deriveProviderOptions };
}

describe("Codex native subagent limits", () => {
  it("defaults to 64 and preserves disabled native subagents", () => {
    const { derive } = loadCodex();
    const context = {
      threadId: "thread-1",
      projectId: "project-1",
      model: "gpt-6.1-sol",
      permissionMode: "accept-edits" as const,
      settings: { subagentsDisabled: true },
    };
    expect(derive(context)).toMatchObject({
      maxConcurrentSubagents: 64,
      providerSubagentsEnabled: false,
    });
  });

  it.each([1, 64, 256])("accepts a limit of %s", async (limit) => {
    const { host } = loadCodex();
    await expect(
      host.harness.behavior.setSettings({ maxConcurrentSubagents: limit }),
    ).resolves.toBeUndefined();
  });

  it.each([0, -1, 1.5, 257])("rejects a limit of %s", async (limit) => {
    const { host } = loadCodex();
    await expect(
      host.harness.behavior.setSettings({ maxConcurrentSubagents: limit }),
    ).rejects.toThrow();
  });
});
