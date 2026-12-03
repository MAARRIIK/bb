import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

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
