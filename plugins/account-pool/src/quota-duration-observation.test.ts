import { expect, it } from "vitest";
import { createCodexAdapter } from "./codex-adapter.js";
import { quotaSchema } from "./contracts.js";
import { isQuotaExhausted, isPastThreshold } from "./quota.js";

const accountId = "11111111-1111-4111-8111-111111111111";
const empty = quotaSchema.parse({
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

it.each([
  ["300", 18000, 300],
  ["300.5", 18030, 301],
  ["0.1", 6, null],
])(
  "retains cold reported duration %s with unknown quantity and unchanged routing",
  (minutes, seconds, legacyMinutes) => {
    const quota = adapter.quotaFromHeaders(
      accountId,
      new Headers({ "x-codex-primary-window-minutes": String(minutes) }),
      empty,
      "other",
      3000,
    );
    expect(quota.limitWindows).toMatchObject([
      {
        durationSeconds: seconds,
        windowMinutes: legacyMinutes,
        rawUsedPercent: null,
        rawUsedPercentObservedAt: null,
        rawUsedPercentSource: null,
        utilization: null,
        resetAt: null,
        status: null,
        observedAt: 3000,
        source: "header",
      },
    ]);
    expect(isQuotaExhausted(quota, null, 3000)).toBe(false);
    expect(isPastThreshold(quota, null, 0.98, 3000)).toBe(false);
  },
);

it.each(["garbage", "0", "-1", "Infinity", "0.001", "1e25"])(
  "does not manufacture an observation from invalid reported duration %s",
  (minutes) => {
    expect(
      adapter.quotaFromHeaders(
        accountId,
        new Headers({ "x-codex-primary-window-minutes": minutes }),
        empty,
        "other",
        3000,
      ),
    ).toEqual(empty);
  },
);

it.each([100000, 1500])(
  "duration-only metadata keeps old routing reset/status/hold and amount provenance for reset %s",
  (resetAt) => {
    const before: typeof empty = {
      ...empty,
      heldUntil: 50000,
      observedAt: 1000,
      limitWindows: [
        {
          slot: "primary",
          windowMinutes: 300,
          durationSeconds: 18001,
          rawUsedPercent: 20,
          rawUsedPercentObservedAt: 1000,
          rawUsedPercentSource: "usage",
          utilization: 0.2,
          resetAt,
          status: "rejected",
          observedAt: 1000,
          source: "usage",
        },
      ],
    };
    const after = adapter.quotaFromHeaders(
      accountId,
      new Headers({ "x-codex-primary-window-minutes": "600" }),
      before,
      "other",
      2000,
    );
    expect(after.heldUntil).toBe(before.heldUntil);
    expect(after.limitWindows).toMatchObject([
      {
        durationSeconds: 36000,
        windowMinutes: 600,
        utilization: 0.2,
        resetAt,
        status: "rejected",
        observedAt: 2000,
        source: "header",
        rawUsedPercent: resetAt > 2000 ? 20 : null,
        rawUsedPercentObservedAt: resetAt > 2000 ? 1000 : null,
        rawUsedPercentSource: resetAt > 2000 ? "usage" : null,
      },
    ]);
    expect(isQuotaExhausted(after, null, 2000)).toBe(
      isQuotaExhausted(before, null, 2000),
    );
    expect(isPastThreshold(after, null, 0.98, 2000)).toBe(
      isPastThreshold(before, null, 0.98, 2000),
    );
  },
);

it("does not clear a family routing restriction or retime credit state on a duration-only observation", () => {
  const before: typeof empty = {
    ...empty,
    observedAt: 1000,
    heldUntil: 50000,
    representativeClaim: "retained-claim",
    extraUsage: { status: "allowed", observedAt: 1000, source: "usage" },
    familyWeekly: {
      ...empty.familyWeekly,
      fable: {
        utilization: 1,
        resetAt: 100000,
        status: "rejected",
        observedAt: 1000,
        source: "usage",
      },
    },
  };
  const after = adapter.quotaFromHeaders(
    accountId,
    new Headers({ "x-codex-primary-window-minutes": "600" }),
    before,
    "fable",
    2000,
  );
  expect(isQuotaExhausted(before, "fable", 2000)).toBe(true);
  expect(isQuotaExhausted(after, "fable", 2000)).toBe(true);
  expect(after.extraUsage).toEqual(before.extraUsage);
  expect(after.representativeClaim).toBe(before.representativeClaim);
  expect(after.heldUntil).toBe(before.heldUntil);
});
