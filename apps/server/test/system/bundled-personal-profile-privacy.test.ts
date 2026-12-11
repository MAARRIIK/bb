import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { BUNDLED_PERSONAL_PROFILE_VERSION } from "@bb/domain";

it("ships generic custom instructions without personal machine data or credentials", () => {
  const profile = JSON.parse(
    readFileSync(
      new URL("../../src/assets/personal-profile.json", import.meta.url),
      "utf8",
    ),
  );
  const text = profile.plugins.find(
    (plugin: { id: string }) => plugin.id === "custom-instructions",
  )?.settings.instructions;
  expect(typeof text).toBe("string");
  expect(text).toBe(
    readFileSync(
      new URL(
        "../../../../distribution/personal-profile/agent-routing.md",
        import.meta.url,
      ),
      "utf8",
    ).trimEnd(),
  );
  expect(text.length).toBeLessThanOrEqual(32_768);
  expect(profile.version).toBe(BUNDLED_PERSONAL_PROFILE_VERSION);
  const inventory = JSON.parse(
    readFileSync(
      new URL(
        "../../../../distribution/personal-profile/inventory.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  expect(inventory.source_snapshot).toBe(`personal-profile/${profile.version}`);
  const forbidden = [
    /\/(?:Users|home)\/[^\s/]+\//i,
    /[A-Z]:\\Users\\[^\\\s]+\\/i,
    /\b(?:host|thr)_[a-z0-9]+\b/i,
    /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/,
    /\b(?:192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)\b/,
    /\bsk-[A-Za-z0-9_-]{20,}\b/,
  ];
  for (const [index, pattern] of forbidden.entries())
    expect(
      pattern.test(text),
      `Private data pattern ${index} in bundled instructions`,
    ).toBe(false);
});

it("keeps every distributed profile setting free of populated credential keys and personal runtime references", () => {
  const snapshot: unknown = JSON.parse(
    readFileSync(
      new URL("../../src/assets/personal-profile.json", import.meta.url),
      "utf8",
    ),
  );
  const credentialKey =
    /^(?:apiKey|api_key|accessToken|refreshToken|authToken|password|secret|authorization|credential)$/iu;
  const privateValue =
    /\/(?:Users|home)\/[^\s/]+\/|\b(?:host|thr)_[a-z0-9]+\b|\bsk-[A-Za-z0-9_-]{20,}\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bAIza[A-Za-z0-9_-]{30,}\b/iu;
  const inspect = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      expect(
        privateValue.test(value),
        `Private runtime reference at ${path}`,
      ).toBe(false);
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => inspect(item, `${path}[${index}]`));
    } else if (value !== null && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (credentialKey.test(key))
          expect(
            typeof item === "string" && item.length > 0,
            `Populated credential at ${path}.${key}`,
          ).toBe(false);
        inspect(item, `${path}.${key}`);
      }
    }
  };
  inspect(snapshot, "profile");
});
