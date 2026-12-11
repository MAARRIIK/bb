import { expect, it } from "vitest";
import { evaluateQuotaWindow, quotaWindowSchema } from "../src/quota.js";
const NOW = 1_800_000_000_000;
const window = () =>
  quotaWindowSchema.parse({
    id: "primary",
    model: null,
    kind: "five-hour",
    durationSeconds: 18_000,
    state: "known",
    usedPercent: 100,
    utilizationPrecision: "exact-provider",
    observedAt: NOW,
    utilizationObservedAt: NOW,
    measurementSource: "usage",
    utilizationSource: "usage",
    resetsAt: new Date(NOW + 60_000).toISOString(),
  });
it("keeps independent windows exhausted after their timers and never invents replenishment", () => {
  const five = window(),
    week = {
      ...window(),
      id: "weekly",
      kind: "weekly" as const,
      durationSeconds: 604800,
      usedPercent: 37,
      resetsAt: new Date(NOW + 604800000).toISOString(),
    };
  expect(evaluateQuotaWindow(five, NOW)).toMatchObject({
    remainingPercent: 0,
    freshness: "fresh",
    authoritative: true,
  });
  expect(evaluateQuotaWindow(five, NOW + 60_000)).toMatchObject({
    remainingPercent: 0,
    freshness: "reset-due",
    authoritative: false,
  });
  expect(evaluateQuotaWindow(week, NOW + 60_000)).toMatchObject({
    remainingPercent: 63,
    freshness: "fresh",
    authoritative: true,
  });
  expect(evaluateQuotaWindow(five, NOW + 300_000)).toMatchObject({
    remainingPercent: 0,
    freshness: "stale",
    authoritative: false,
  });
});
it("uses the amount timestamp independently of newer headers and rejects skew, unsupported and approximate authority", () => {
  const value = window();
  expect(
    evaluateQuotaWindow({ ...value, utilizationObservedAt: NOW - 300000 }, NOW)
      .freshness,
  ).toBe("stale");
  expect(evaluateQuotaWindow(value, NOW - 1).freshness).toBe("clock-skew");
  expect(
    evaluateQuotaWindow({ ...value, utilizationObservedAt: null }, NOW)
      .freshness,
  ).toBe("unknown");
  expect(
    evaluateQuotaWindow({ ...value, state: "unsupported" }, NOW),
  ).toMatchObject({
    freshness: "unsupported",
    remainingPercent: null,
    authoritative: false,
  });
  expect(
    evaluateQuotaWindow({ ...value, utilizationPrecision: "approximate" }, NOW)
      .authoritative,
  ).toBe(false);
  expect(evaluateQuotaWindow(value, NOW, false).freshness).toBe("stale");
  expect(
    evaluateQuotaWindow({ ...value, usedPercent: 123.456 }, NOW)
      .remainingPercent,
  ).toBe(0);
});
