import { describe, expect, it } from "vitest";
import { codexQuotaFromUsage, createCodexAdapter } from "./codex-adapter.js";
import { isQuotaExhausted } from "./quota.js";
import { quotaSchema } from "./contracts.js";

const accountId = "11111111-1111-4111-8111-111111111111";
const previous = quotaSchema.parse({
  accountId,
  usageRestriction: null,
  extraUsage: null,
  representativeClaim: null,
  familyWeekly: {
    fable: null,
    sonnet: null,
    opus: null,
    haiku: null,
    other: null,
  },
  limitWindows: [],
  observedAt: null,
  heldUntil: null,
  error: null,
});

const adapter = createCodexAdapter({
  refreshUrl: "https://auth.example.invalid/token",
  usageUrl: "https://usage.example.invalid/usage",
});

describe("cached provider quota precision", () => {
  it("retains exact provider seconds and fractional overage from the same usage observation", () => {
    const quota = codexQuotaFromUsage(
      accountId,
      {
        rate_limit: {
          primary_window: {
            used_percent: 123.456,
            limit_window_seconds: 18_001,
            reset_at: 4_102_444_800,
          },
          secondary_window: { used_percent: 0, limit_window_seconds: 604_800 },
        },
      },
      previous,
      1000,
    );
    expect(quota?.limitWindows).toMatchObject([
      {
        slot: "primary",
        durationSeconds: 18_001,
        rawUsedPercent: 123.456,
        utilization: 1,
        source: "usage",
        observedAt: 1000,
      },
      {
        slot: "secondary",
        durationSeconds: 604_800,
        rawUsedPercent: 0,
        utilization: 0,
        source: "usage",
        observedAt: 1000,
      },
    ]);
  });

  it("retains reported header duration without rounding and overage without changing routing utilization", () => {
    const quota = adapter.quotaFromHeaders(
      accountId,
      new Headers({
        "x-codex-primary-used-percent": "105.125",
        "x-codex-primary-window-minutes": "300.5",
        "x-codex-primary-reset-at": "4102444800",
      }),
      previous,
      "other",
      2000,
    );
    expect(quota.limitWindows).toMatchObject([
      {
        slot: "primary",
        durationSeconds: 18_030,
        rawUsedPercent: 105.125,
        utilization: 1,
        source: "header",
        observedAt: 2000,
      },
    ]);
  });

  it("keeps missing provider duration unknown instead of manufacturing a five-hour window", () => {
    const quota = codexQuotaFromUsage(
      accountId,
      { rate_limit: { primary_window: { used_percent: 0 } } },
      previous,
      1000,
    );
    expect(quota?.limitWindows).toMatchObject([
      { durationSeconds: null, rawUsedPercent: 0, windowMinutes: null },
    ]);
  });

  it("parses an existing rounded cache without inventing exact provider metadata", () => {
    const legacy = quotaSchema.parse({
      ...previous,
      limitWindows: [
        {
          slot: "primary",
          windowMinutes: 300,
          utilization: 1,
          resetAt: null,
          status: "rejected",
          observedAt: 1,
          source: "usage",
        },
      ],
    });
    expect(legacy.limitWindows[0]).toEqual({
      slot: "primary",
      windowMinutes: 300,
      utilization: 1,
      resetAt: null,
      status: "rejected",
      observedAt: 1,
      source: "usage",
    });
  });
});

describe("partial quota amount provenance", () => {
  function observed(resetAt: number): typeof previous {
    return {
      ...previous,
      limitWindows: [
        {
          slot: "primary",
          windowMinutes: 300,
          durationSeconds: 18001,
          rawUsedPercent: 123.456,
          rawUsedPercentObservedAt: 1000,
          rawUsedPercentSource: "usage",
          utilization: 1,
          resetAt,
          status: "rejected",
          observedAt: 1000,
          source: "usage",
        },
      ],
    };
  }

  it("keeps exact amount time/source unchanged on a same-period reset-only observation", () => {
    const quota = adapter.quotaFromHeaders(
      accountId,
      new Headers({ "x-codex-primary-reset-at": "100" }),
      observed(100000),
      "other",
      2000,
    );
    expect(quota.limitWindows).toMatchObject([
      {
        rawUsedPercent: 123.456,
        rawUsedPercentObservedAt: 1000,
        rawUsedPercentSource: "usage",
        utilization: 1,
        observedAt: 2000,
        source: "header",
      },
    ]);
  });

  it("does not refresh the earlier exact amount when a same-period duration-only observation arrives", () => {
    const before = observed(100000);
    const after = adapter.quotaFromHeaders(
      accountId,
      new Headers({ "x-codex-primary-window-minutes": "600" }),
      before,
      "other",
      2000,
    );
    expect(after.limitWindows).toMatchObject([
      {
        durationSeconds: 36000,
        rawUsedPercent: 123.456,
        rawUsedPercentObservedAt: 1000,
        rawUsedPercentSource: "usage",
        utilization: 1,
        resetAt: 100000,
        status: "rejected",
      },
    ]);
    expect(isQuotaExhausted(after, null, 2000)).toBe(
      isQuotaExhausted(before, null, 2000),
    );
  });

  it("clears exact amount provenance after the old period expires while preserving existing routing utilization", () => {
    const quota = adapter.quotaFromHeaders(
      accountId,
      new Headers({ "x-codex-primary-reset-at": "100" }),
      observed(1500),
      "other",
      2000,
    );
    expect(quota.limitWindows).toMatchObject([
      {
        rawUsedPercent: null,
        rawUsedPercentObservedAt: null,
        rawUsedPercentSource: null,
        utilization: 1,
      },
    ]);
  });

  it("does not attach an old exact amount to a newly reported reset period", () => {
    const quota = adapter.quotaFromHeaders(
      accountId,
      new Headers({ "x-codex-primary-reset-at": "200" }),
      observed(100000),
      "other",
      2000,
    );
    expect(quota.limitWindows).toMatchObject([
      {
        rawUsedPercent: null,
        rawUsedPercentObservedAt: null,
        rawUsedPercentSource: null,
        utilization: 1,
      },
    ]);
  });
});

it("preserves a reported cold zero quantity without changing exhaustion or inventing a window length", () => {
  const quota = adapter.quotaFromHeaders(
    accountId,
    new Headers({ "x-codex-primary-used-percent": "0" }),
    previous,
    "other",
    3000,
  );
  expect(quota.limitWindows).toMatchObject([
    {
      rawUsedPercent: 0,
      rawUsedPercentObservedAt: 3000,
      rawUsedPercentSource: "header",
      durationSeconds: null,
      windowMinutes: null,
      resetAt: null,
      utilization: 0,
      status: null,
    },
  ]);
  expect(isQuotaExhausted(quota, null, 3000)).toBe(false);
  expect(isQuotaExhausted(previous, null, 3000)).toBe(false);
});

it.each([
  "absent",
  "reset-at",
  "reset-after-seconds",
  "invalid-reset-at",
  "invalid-reset-after-seconds",
])(
  "keeps bare reported zero distinct from existing explicit-zero-reset compatibility: %s",
  (resetHeader) => {
    const stale: typeof previous = {
      ...previous,
      limitWindows: [
        {
          slot: "primary",
          windowMinutes: null,
          durationSeconds: null,
          rawUsedPercent: 123.456,
          rawUsedPercentObservedAt: 1000,
          rawUsedPercentSource: "usage",
          utilization: 1,
          resetAt: 1500,
          status: "rejected",
          observedAt: 1000,
          source: "usage",
        },
      ],
    };
    const headers = new Headers({ "x-codex-primary-used-percent": "0" });
    if (resetHeader.startsWith("invalid-"))
      headers.set(
        `x-codex-primary-${resetHeader.slice("invalid-".length)}`,
        "garbage",
      );
    else if (resetHeader !== "absent")
      headers.set(`x-codex-primary-${resetHeader}`, "0");
    const quota = adapter.quotaFromHeaders(
      accountId,
      headers,
      stale,
      "other",
      3000,
    );
    if (resetHeader === "absent" || resetHeader.startsWith("invalid-"))
      expect(quota.limitWindows).toMatchObject([
        {
          rawUsedPercent: 0,
          rawUsedPercentObservedAt: 3000,
          rawUsedPercentSource: "header",
          utilization: 0,
          durationSeconds: null,
          resetAt: null,
        },
      ]);
    else expect(quota.limitWindows).toEqual([]);
    expect(isQuotaExhausted(quota, null, 3000)).toBe(false);
    expect(JSON.stringify(quota.limitWindows)).not.toContain("123.456");
  },
);
