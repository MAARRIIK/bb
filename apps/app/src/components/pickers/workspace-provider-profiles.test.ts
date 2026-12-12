import { expect, it } from "vitest";
import { workspaceProviderProfiles } from "./workspace-provider-profiles";
import { modelMenuProviderId } from "@/lib/subscription-profiles";
const providers = [
  "acp-antigravity-acp",
  "acp-agy-isolated-work",
  "acp-kimi-code",
  "acp-kimi-isolated-work",
  "acp-qwen-code",
  "acp-qwen-isolated-work",
  "codex",
].map((value) => ({ value, label: value }));
it.each([
  ["agy", "acp-antigravity-acp"],
  ["kimi", "acp-kimi-code"],
  ["qwen", "acp-qwen-code"],
] as const)(
  "keeps %s provider preferences separate from account routing",
  (family, id) => {
    const work = "acp-" + family + "-isolated-work";
    const { tabs, accounts } = workspaceProviderProfiles(providers, work, true);
    expect(tabs).toHaveLength(4);
    expect(tabs.map((t) => t.value)).toContain(work);
    expect(accounts.map((a) => a.value)).toEqual([id, work]);
    expect(accounts.map((a) => a.label)).toEqual(["Текущий CLI", "work"]);
    expect(modelMenuProviderId(work)).toBe(id);
    expect(modelMenuProviderId(work + "!")).toBe(work + "!");
    expect(
      workspaceProviderProfiles(providers, "codex", true).accounts,
    ).toEqual([]);
  },
);

it("never restores a disabled, unknown or different provider account", () => {
  const agy = "acp-antigravity-acp";
  const kimi = "acp-kimi-code";
  const qwen = "acp-qwen-code";
  const options = providers.map((p) => ({
    ...p,
    disabled: p.value === "acp-agy-isolated-work",
  }));
  const result = workspaceProviderProfiles(
    options,
    "codex",
    true,
    "codex",
    new Map([
      [agy, "acp-agy-isolated-work"],
      [kimi, "acp-kimi-isolated-missing"],
      [qwen, "acp-kimi-isolated-work"],
    ]),
  );
  expect(result.tabs.map((t) => t.value)).toEqual([agy, kimi, qwen, "codex"]);
});
