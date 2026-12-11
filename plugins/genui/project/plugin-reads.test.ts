import { describe, expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { readFiles, readPatches, readPullRequest, readWorkspaceStatus } from "./plugin-reads";

function transport(reply: unknown) {
  const callRpc = vi.fn(async ({ outputSchema }: { outputSchema: { parse(value: unknown): unknown } }) => outputSchema.parse(reply));
  return { sdk: { plugins: { callRpc } } as unknown as BbPluginApi["sdk"], callRpc };
}

describe("current plugin read contracts", () => {
  it("uses exact environment and target keys and preserves patch order", async () => {
    const target = { type: "all" as const, mergeBaseBranch: "main" };
    const paths = ["a space.ts", "nested/file.ts"];
    const keys = paths.map(path => JSON.stringify(["env_a", target, false, path, "current"]));
    const { sdk, callRpc } = transport(Object.fromEntries(keys.map((key, index) => [key, { outcome: "available", patch: { path: paths[index], patch: "diff-" + index, truncated: false } }])));
    expect(await readPatches(sdk, { environmentId: "env_a", target, paths })).toEqual({ outcome: "available", patches: paths.map((path, index) => ({ path, patch: "diff-" + index, truncated: false })) });
    expect(callRpc).toHaveBeenCalledWith(expect.objectContaining({ pluginId: "bb--git", method: "patches", input: { keys } }));
  });
  it("rejects a missing key and a patch for another path", async () => {
    const input = { environmentId: "env_a", target: { type: "uncommitted" as const }, paths: ["file.ts"] };
    await expect(readPatches(transport({}).sdk, input)).rejects.toThrow("no result");
    const key = JSON.stringify(["env_a", input.target, false, "file.ts", "current"]);
    await expect(readPatches(transport({ [key]: { outcome: "available", patch: { path: "other.ts", patch: "wrong", truncated: false } } }).sdk, input)).rejects.toThrow("another path");
  });
  it("keeps unavailable results and rejects malformed status without rendering it", async () => {
    const unavailable = { outcome: "unavailable", failure: { code: "offline", message: "Host unavailable", workspacePath: "/checkout" } };
    expect(await readFiles(transport(unavailable).sdk, { environmentId: "env_a", target: { type: "uncommitted" } })).toEqual(unavailable);
    await expect(readWorkspaceStatus(transport({ outcome: "available", workspace: {} }).sdk, { environmentId: "env_a" })).rejects.toThrow();
  });
  it("cannot substitute another environment's pull request", async () => {
    const { sdk, callRpc } = transport({ env_b: { outcome: "absent" } });
    await expect(readPullRequest(sdk, "env_a")).rejects.toThrow("no result");
    expect(callRpc).toHaveBeenCalledWith(expect.objectContaining({ pluginId: "bb--github-pr-status", input: { keys: ["env_a"] } }));
    expect(await readPullRequest(transport({ env_a: { outcome: "absent" } }).sdk, "env_a")).toEqual({ outcome: "absent" });
  });
});

