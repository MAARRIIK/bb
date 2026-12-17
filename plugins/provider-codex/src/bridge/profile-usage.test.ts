import { it, expect } from "vitest";
import { profileUsageWindows } from "./profile-usage.js";
it("preserves separate user quotas and identifies windows by duration", () => {
  const weekly = {
    windowDurationMins: 10080,
    usedPercent: 88,
    resetsAt: 1800000000,
  };
  expect(
    profileUsageWindows({
      primary: weekly,
      secondary: { windowDurationMins: 300, usedPercent: 9 },
    }),
  ).toMatchObject([
    { kind: "weekly", usedPercent: 88 },
    { kind: "five-hour", usedPercent: 9 },
  ]);
  expect(
    profileUsageWindows({ primary: { ...weekly, usedPercent: 12 } }),
  ).toMatchObject([{ usedPercent: 12 }]);
  expect(() =>
    profileUsageWindows({ primary: weekly, secondary: weekly }),
  ).toThrow();
  expect(() =>
    profileUsageWindows({ primary: { ...weekly, usedPercent: 101 } }),
  ).toThrow();
});
