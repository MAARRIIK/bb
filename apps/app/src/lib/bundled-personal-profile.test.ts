import { describe, expect, it } from "vitest";
import { BUNDLED_PERSONAL_PROFILE_VERSION } from "@bb/domain";
import { seedBundledPersonalProfileColorMode } from "./bundled-personal-profile";

function storage(): Storage {
  const values = new Map<string, string>();
  return {
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  };
}

describe("bundled personal profile color mode", () => {
  it("sets dark once, backs up existing preferences and retains later manual changes", () => {
    const local = storage();
    local.setItem("bb.theme", "system");
    seedBundledPersonalProfileColorMode(local);
    expect(local.getItem("bb.theme")).toBe("dark");
    expect(
      JSON.parse(
        local.getItem(
          `bb.personalProfile.client.backup.${BUNDLED_PERSONAL_PROFILE_VERSION}`,
        ) ?? "null",
      ),
    ).toEqual({ theme: "system" });
    local.setItem("bb.theme", "light");
    seedBundledPersonalProfileColorMode(local);
    expect(local.getItem("bb.theme")).toBe("light");
  });

  it("preserves a manual color choice across profile upgrades", () => {
    const local = storage();
    local.setItem("bb.theme", "light");
    local.setItem(
      "bb.personalProfile.client",
      JSON.stringify({ version: "older", colorMode: "dark", preserved: false }),
    );
    seedBundledPersonalProfileColorMode(local);
    expect(local.getItem("bb.theme")).toBe("light");
    expect(
      JSON.parse(local.getItem("bb.personalProfile.client") ?? "null"),
    ).toMatchObject({
      preserved: true,
      version: BUNDLED_PERSONAL_PROFILE_VERSION,
    });
  });
});
