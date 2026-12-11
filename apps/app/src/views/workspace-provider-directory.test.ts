import { describe, expect, it } from "vitest";
import { workspaceProviderDirectory } from "./workspace-provider-directory";
describe("workspace provider directory", () => {
  it("uses the registered DeepSeek Web entry once in WEB and preserves its provider object", () => {
    const deepseek = {
      id: "deepseek-web",
      displayName: "DeepSeek Web (experimental)",
    };
    const codex = { id: "codex", displayName: "Codex" };
    const result = workspaceProviderDirectory([codex, deepseek]);
    expect(result.connections).toEqual([codex]);
    const entry = result.web.find(
      (entry) => entry.catalog.id === "deepseek-web",
    );
    expect(entry?.provider).toBe(deepseek);
    expect(
      result.web.filter((entry) => entry.catalog.id === "deepseek-web"),
    ).toHaveLength(1);
    expect(
      result.web.find((entry) => entry.catalog.id === "claude-web")?.provider,
    ).toBeUndefined();
  });
  it("matches stable provider IDs without merging distinct providers with the same display name", () => {
    const custom = { id: "custom-deepseek", displayName: "DeepSeek Web" };
    const result = workspaceProviderDirectory([custom]);
    expect(result.connections[0]).toBe(custom);
    expect(
      result.web.find((entry) => entry.catalog.id === "deepseek-web")?.provider,
    ).toBeUndefined();
  });
});
