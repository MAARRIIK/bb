import { describe, expect, it } from "vitest";
import { quotaFromUsage } from "./usage.js";
import { quotaFromHeaders } from "./quota.js";
import { createCodexAdapter } from "./codex-adapter.js";
import { accountSummarySchema } from "./contracts.js";
import {
  usageObservationInputSchema,
  usageObservationSchema,
  usageObservationWindowSchema,
} from "./quota-observation-contract.js";
import { projectQuotaObservation } from "./quota-observation.js";

function account() {
  return accountSummarySchema.parse({
    id: "11111111-1111-4111-8111-111111111111",
    provider: "codex",
    kind: "oauth",
    label: "Selected account",
    email: "visible@example.invalid",
    codexAccountId: "issuer-account",
    subscriptionType: "plus",
    rateLimitTier: null,
    enabled: true,
    priority: 0,
    createdAt: 0,
    lastUsedHostName: null,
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
    inFlight: 0,
    status: "ready",
  });
}

const window = {
  id: "primary",
  model: null,
  kind: "custom",
  durationSeconds: 18001,
  legacyDisplayMinutes: 300,
  state: "known",
  usedPercent: 123.456,
  utilizationPrecision: "exact-provider",
  resetsAt: "2100-01-01T00:00:00.000Z",
  observedAt: 1000,
  measurementSource: "usage",
  utilizationObservedAt: 1000,
  utilizationSource: "usage",
  reportedStatus: "rejected",
};

describe("strict cached usage observation v2", () => {
  it("retains fractional overage, exact custom duration, and explicitly approximate legacy display metadata", () => {
    expect(usageObservationWindowSchema.parse(window)).toEqual(window);
    expect(
      usageObservationWindowSchema.parse({
        ...window,
        durationSeconds: null,
        kind: "unknown",
        usedPercent: 100,
        utilizationPrecision: "approximate",
        utilizationObservedAt: null,
        utilizationSource: null,
      }),
    ).toMatchObject({
      legacyDisplayMinutes: 300,
      durationSeconds: null,
      kind: "unknown",
      utilizationPrecision: "approximate",
      utilizationObservedAt: null,
      utilizationSource: null,
    });
  });

  it("distinguishes known zero from unknown with retained reset and observation provenance", () => {
    expect(
      usageObservationWindowSchema.safeParse({ ...window, usedPercent: 0 })
        .success,
    ).toBe(true);
    expect(
      usageObservationWindowSchema.parse({
        ...window,
        state: "unknown",
        usedPercent: null,
        utilizationPrecision: "unknown",
        utilizationObservedAt: null,
        utilizationSource: null,
      }),
    ).toMatchObject({
      resetsAt: window.resetsAt,
      observedAt: 1000,
      measurementSource: "usage",
    });
    expect(
      usageObservationWindowSchema.safeParse({
        ...window,
        state: "unknown",
        usedPercent: 0,
      }).success,
    ).toBe(false);
    expect(
      usageObservationWindowSchema.safeParse({
        ...window,
        utilizationPrecision: "unknown",
      }).success,
    ).toBe(false);
  });

  it("rejects unsafe timestamps, invalid resets, mismatched duration labels, and extra fields", () => {
    for (const change of [
      { observedAt: Number.MAX_SAFE_INTEGER + 1 },
      { observedAt: -1 },
      { resetsAt: "tomorrow" },
      { kind: "five-hour" },
      { secret: "not-allowed" },
    ])
      expect(
        usageObservationWindowSchema.safeParse({ ...window, ...change })
          .success,
      ).toBe(false);
    expect(
      usageObservationInputSchema.safeParse({
        resourceId: "selected",
        refresh: false,
      }).success,
    ).toBe(false);
  });

  it("requires unsupported windows to contain no measurements", () => {
    const unsupported = {
      ...window,
      kind: "unknown",
      durationSeconds: null,
      legacyDisplayMinutes: null,
      state: "unsupported",
      usedPercent: null,
      utilizationPrecision: "unknown",
      utilizationObservedAt: null,
      utilizationSource: null,
      resetsAt: null,
      observedAt: null,
      measurementSource: null,
      reportedStatus: null,
    };
    expect(usageObservationWindowSchema.safeParse(unsupported).success).toBe(
      true,
    );
    expect(
      usageObservationWindowSchema.safeParse({
        ...unsupported,
        observedAt: 1000,
      }).success,
    ).toBe(false);
  });
});

describe("one cached account observation projection", () => {
  it("retains independent source times and partial unknown windows through a sanitized refresh failure", () => {
    const selected = account();
    selected.observedAt = 2000;
    selected.error = "credential-like-provider-error";
    selected.limitWindows = [
      {
        slot: "primary",
        windowMinutes: 300,
        utilization: null,
        resetAt: 4102444800000,
        status: "allowed",
        observedAt: 1000,
        source: "header",
      },
      {
        slot: "secondary",
        windowMinutes: 10080,
        utilization: 0.125,
        resetAt: null,
        status: null,
        observedAt: 2000,
        source: "usage",
      },
    ];
    const snapshot = structuredClone(selected);
    const observation = projectQuotaObservation(selected);
    expect(usageObservationSchema.parse(observation)).toEqual(observation);
    expect(observation).toMatchObject({
      observedAt: 2000,
      availability: "observed",
      refreshError:
        "Usage could not be collected for this account. Try refreshing usage.",
      windows: [
        {
          state: "unknown",
          usedPercent: null,
          resetsAt: "2100-01-01T00:00:00.000Z",
          observedAt: 1000,
          measurementSource: "header",
          durationSeconds: null,
          legacyDisplayMinutes: 300,
          kind: "unknown",
        },
        {
          state: "known",
          usedPercent: 12.5,
          utilizationPrecision: "approximate",
          utilizationObservedAt: null,
          utilizationSource: null,
          observedAt: 2000,
          measurementSource: "usage",
        },
      ],
    });
    expect(JSON.stringify(observation)).not.toContain(selected.error);
    expect(selected).toEqual(snapshot);
  });

  it("binds resource scope and issuer identity to the selected account without merging email identities", () => {
    const selected = account();
    expect(projectQuotaObservation(selected).resource).toEqual({
      id: selected.id,
      providerId: "codex",
      accountKey: "openai:chatgpt:issuer-account",
      label: selected.label,
      scope: { kind: "shared" },
    });
    delete selected.codexAccountId;
    expect(projectQuotaObservation(selected).resource.accountKey).toBeNull();
    expect(projectQuotaObservation(selected).windows).toEqual([]);
    expect(projectQuotaObservation(selected).availability).toBe(
      "never-observed",
    );
  });

  it("projects actual raw overage and duration instead of the compatibility clamp and rounded minutes", () => {
    const selected = account();
    selected.limitWindows = [
      {
        slot: "primary",
        windowMinutes: 300,
        durationSeconds: 18001,
        rawUsedPercent: 123.456,
        rawUsedPercentObservedAt: 1000,
        rawUsedPercentSource: "usage",
        utilization: 1,
        resetAt: null,
        status: "rejected",
        observedAt: 1000,
        source: "usage",
      },
    ];
    selected.observedAt = 1000;
    expect(projectQuotaObservation(selected).windows).toMatchObject([
      {
        durationSeconds: 18001,
        legacyDisplayMinutes: 300,
        kind: "custom",
        usedPercent: 123.456,
        utilizationPrecision: "exact-provider",
        utilizationObservedAt: 1000,
        utilizationSource: "usage",
      },
    ]);
  });
});

describe("independent amount provenance", () => {
  it("projects a newer reset observation without making the earlier exact amount look newly collected", () => {
    const selected = account();
    selected.observedAt = 1000;
    selected.limitWindows = [
      {
        slot: "primary",
        windowMinutes: 300,
        durationSeconds: 18001,
        rawUsedPercent: 123.456,
        rawUsedPercentObservedAt: 1000,
        rawUsedPercentSource: "usage",
        utilization: 1,
        resetAt: 100000,
        status: "rejected",
        observedAt: 1000,
        source: "usage",
      },
    ];
    const adapter = createCodexAdapter({
      refreshUrl: "https://auth.example.invalid/token",
      usageUrl: "https://usage.example.invalid/usage",
    });
    const updated = adapter.quotaFromHeaders(
      selected.id,
      new Headers({ "x-codex-primary-reset-at": "100" }),
      { ...selected, accountId: selected.id },
      "other",
      2000,
    );
    expect(
      projectQuotaObservation({ ...selected, ...updated }).windows,
    ).toMatchObject([
      {
        usedPercent: 123.456,
        utilizationPrecision: "exact-provider",
        observedAt: 2000,
        measurementSource: "header",
        utilizationObservedAt: 1000,
        utilizationSource: "usage",
      },
    ]);
    const expired = adapter.quotaFromHeaders(
      selected.id,
      new Headers({ "x-codex-primary-reset-at": "200" }),
      { ...selected, accountId: selected.id },
      "other",
      101000,
    );
    expect(
      projectQuotaObservation({ ...selected, ...expired }).windows,
    ).toMatchObject([
      {
        state: "unknown",
        usedPercent: null,
        utilizationPrecision: "unknown",
        utilizationObservedAt: null,
        utilizationSource: null,
      },
    ]);
  });

  it("rejects promotion of a legacy approximate amount to collection freshness", () => {
    expect(
      usageObservationWindowSchema.safeParse({
        ...window,
        utilizationPrecision: "approximate",
      }).success,
    ).toBe(false);
    expect(
      usageObservationWindowSchema.safeParse({
        ...window,
        utilizationObservedAt: Number.MAX_SAFE_INTEGER + 1,
      }).success,
    ).toBe(false);
  });
});

describe("partial persisted provenance and explicit weekly source semantics", () => {
  it("keeps valid sibling/reset metadata when independently optional raw amount provenance is incomplete", () => {
    for (const omitted of ["time", "source", "both"]) {
      const selected = account();
      selected.observedAt = 2000;
      selected.limitWindows = [
        {
          slot: "primary",
          windowMinutes: 300,
          rawUsedPercent: 123.456,
          rawUsedPercentObservedAt:
            omitted === "time" || omitted === "both" ? undefined : 1000,
          rawUsedPercentSource:
            omitted === "source" || omitted === "both" ? undefined : "usage",
          utilization: 1,
          resetAt: 4102444800000,
          status: "rejected",
          observedAt: 1000,
          source: "usage",
        },
        {
          slot: "secondary",
          windowMinutes: 10080,
          utilization: 0.25,
          resetAt: null,
          status: null,
          observedAt: 2000,
          source: "header",
        },
      ];
      const observation = projectQuotaObservation(selected);
      expect(observation.windows).toMatchObject([
        {
          state: "unknown",
          usedPercent: null,
          utilizationPrecision: "unknown",
          utilizationObservedAt: null,
          utilizationSource: null,
          resetsAt: "2100-01-01T00:00:00.000Z",
          observedAt: 1000,
          measurementSource: "usage",
        },
        {
          state: "known",
          usedPercent: 25,
          utilizationPrecision: "approximate",
          observedAt: 2000,
        },
      ]);
    }
  });

  it("preserves weekly semantics from actual structured seven-day and weekly-scoped producers", () => {
    const selected = account();
    selected.provider = "claude";
    const usages = [
      { seven_day_opus: { utilization: 20, resets_at: null } },
      {
        limits: [
          {
            kind: "weekly_scoped",
            percent: 30,
            scope: { model: { display_name: "Opus" } },
          },
        ],
      },
    ];
    for (const payload of usages) {
      const quota = quotaFromUsage(
        selected.id,
        payload,
        { ...selected, accountId: selected.id },
        1000,
      );
      if (quota === null) throw new Error("Expected structured weekly usage");
      expect(
        projectQuotaObservation({ ...selected, ...quota }).windows,
      ).toMatchObject([
        {
          id: "weekly:opus",
          model: "opus",
          kind: "weekly",
          durationSeconds: 604800,
          utilizationPrecision: "approximate",
          utilizationObservedAt: null,
          utilizationSource: null,
        },
      ]);
    }
    const headers = quotaFromHeaders(
      selected.id,
      new Headers({ "anthropic-ratelimit-unified-7d_opus-utilization": "0.4" }),
      { ...selected, accountId: selected.id },
      "opus",
      2000,
    );
    expect(
      projectQuotaObservation({ ...selected, ...headers }).windows,
    ).toMatchObject([
      {
        id: "weekly:opus",
        kind: "weekly",
        durationSeconds: 604800,
        measurementSource: "header",
        observedAt: 2000,
      },
    ]);
    expect(projectQuotaObservation(selected).windows).toEqual([]);
  });
});

it("retains observed availability for migrated window facts with no account-level collection time", () => {
  const selected = account();
  selected.observedAt = null;
  selected.limitWindows = [
    {
      slot: "secondary",
      windowMinutes: 10080,
      utilization: 0.5,
      resetAt: null,
      status: null,
      observedAt: 0,
      source: "header",
    },
  ];
  expect(projectQuotaObservation(selected)).toMatchObject({
    availability: "observed",
    observedAt: null,
    windows: [
      {
        usedPercent: 50,
        utilizationPrecision: "approximate",
        observedAt: 0,
        utilizationObservedAt: null,
        utilizationSource: null,
      },
    ],
  });
});
