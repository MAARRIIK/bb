// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { ProviderUsageStatusContent } from "./app.js";
import { UsageSettingsContent } from "./settings.js";
import type { UsageProvider } from "./usage-schema.js";

installTestPluginRuntime();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each(["footer", "settings"] as const)(
  "%s distinguishes shared and model-family quotas, overage and unknown or stale measurements",
  (surface) => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-24T10:00:00Z"));
    const account: UsageProvider = {
      id: "source:account",
      providerId: "codex",
      accountLabel: "Account",
      displayName: "Codex",
      logoUrl: null,
      icon: null,
      strings: { iconTint: null },
      signInHint: "Sign in.",
      expiredHint: "Expired.",
      source: { pluginId: "provider-codex", displayName: "Codex provider" },
      observedAt: Date.parse("2026-11-24T09:59:00Z"),
      usage: {
        status: "ok",
        accountEmail: null,
        planLabel: "Pro",
        windows: [
          {
            id: "all",
            label: "Monthly limit",
            model: null,
            usedPercent: 104.5,
            resetsAt: "2026-12-01T10:00:00Z",
            cost: null,
          },
          {
            id: "family",
            label: "Monthly limit",
            model: "glm",
            usedPercent: 15.6,
            resetsAt: null,
            cost: null,
          },
        ],
      },
    };
    let unavailable = false;
    const view = () => {
      const machines = [
        {
          id: "source:pool",
          displayName: "Pool",
          status: "connected" as const,
          providers: [account],
          error: null,
        },
      ];
      return surface === "footer" ? (
        <ProviderUsageStatusContent
          pluginId="provider-usage"
          dismiss={() => {}}
          snapshot={{
            data: { machines },
            error: unavailable ? "Refresh failed" : null,
            isRefreshing: false,
          }}
          threadMachineId={null}
          refreshEnabled={false}
        />
      ) : (
        <UsageSettingsContent
          machines={machines}
          selectedId={null}
          loading={false}
          error={unavailable}
          onSelect={() => {}}
          onRefresh={() => {}}
        />
      );
    };
    const result = render(view());
    expect(result.getByText("Source: Codex provider")).toBeTruthy();
    expect(result.container.querySelector("time")?.dateTime).toBe(
      "2026-11-24T09:59:00.000Z",
    );
    expect(result.container.textContent).not.toContain("(stale)");
    expect(result.getByText(/84.4% remaining/u)).toBeTruthy();
    expect(result.getByText(/0% remaining/u)).toBeTruthy();
    if (surface === "footer") {
      fireEvent.click(
        result.getByRole("button", { name: /Monthly limit: 0% remaining/u }),
      );
      fireEvent.click(
        result.getByRole("button", { name: /Monthly limit: 84.4% remaining/u }),
      );
    }
    expect(
      result.getByText(/Shared by all models in this account/u),
    ).toBeTruthy();
    expect(result.getByText(/Model family: glm/u)).toBeTruthy();
    expect(result.container.textContent).toContain("104.5% used");
    expect(result.container.textContent).toContain("2026");
    account.refreshError = "Refresh failed.";
    result.rerender(view());
    expect(result.getByText(/Last measurement \(stale\)/u)).toBeTruthy();
    expect(result.getByText(/84.4% remaining/u)).toBeTruthy();
    delete account.refreshError;
    unavailable = true;
    result.rerender(view());
    expect(result.getByText(/Last measurement \(stale\)/u)).toBeTruthy();
    unavailable = false;
    account.observedAt = Date.parse("2026-11-24T09:54:00Z");
    result.rerender(view());
    expect(result.getByText(/Last measurement \(stale\)/u)).toBeTruthy();
    account.observedAt = null;
    result.rerender(view());
    expect(result.getByText("Measurement time not reported.")).toBeTruthy();
    expect(result.container.querySelector("time")).toBeNull();
  },
);

it.each(["footer", "settings"] as const)(
  "%s shows separately reported five-hour and weekly windows",
  (surface) => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-24T10:00:00Z"));
    const account: UsageProvider = {
      id: "source:account",
      providerId: "codex",
      accountLabel: "Account",
      displayName: "Codex",
      logoUrl: null,
      icon: null,
      strings: { iconTint: null },
      signInHint: "Sign in.",
      expiredHint: "Expired.",
      source: { pluginId: "provider-codex", displayName: "Codex provider" },
      observedAt: null,
      usage: {
        status: "ok",
        accountEmail: null,
        planLabel: null,
        windows: [
          {
            id: "five",
            kind: "five-hour",
            label: "Five-hour limit",
            model: null,
            usedPercent: 20,
            resetsAt: "2026-11-24T12:00:00Z",
            cost: null,
          },
          {
            id: "week",
            kind: "weekly",
            label: "Weekly limit",
            model: null,
            usedPercent: 70,
            resetsAt: "2026-11-27T10:00:00Z",
            cost: null,
          },
        ],
      },
    };
    const machines = [
      {
        id: "source:local",
        displayName: "Local",
        status: "connected" as const,
        providers: [account],
        error: null,
      },
    ];
    const result = render(
      surface === "footer" ? (
        <ProviderUsageStatusContent
          pluginId="provider-usage"
          dismiss={() => {}}
          snapshot={{ data: { machines }, error: null, isRefreshing: false }}
          threadMachineId={null}
          refreshEnabled={false}
        />
      ) : (
        <UsageSettingsContent
          machines={machines}
          selectedId={null}
          loading={false}
          error={false}
          onSelect={() => {}}
          onRefresh={() => {}}
        />
      ),
    );
    expect(result.container.textContent).toContain("80% remaining");
    expect(result.container.textContent).toContain("30% remaining");
    expect(result.container.textContent).toContain(
      surface === "footer" ? "5h" : "Five-hour",
    );
    expect(result.container.textContent).toContain(
      surface === "footer" ? "7d" : "Weekly",
    );
    if (surface === "footer") {
      fireEvent.click(
        result.getByRole("button", { name: /Five-hour limit: 80% remaining/u }),
      );
      fireEvent.click(
        result.getByRole("button", { name: /Weekly limit: 30% remaining/u }),
      );
    }
    expect(result.container.textContent).toContain("Resets in 2 hr");
    const weeklyTimestamp = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "long",
    }).format(Date.parse("2026-11-27T10:00:00Z"));
    expect(result.container.textContent).toContain(weeklyTimestamp);
  },
);

it.each(["footer", "settings"] as const)(
  "%s renders the same complete v2 observation without inventing or rounding amounts",
  (surface) => {
    const amountAt = Date.parse("2026-11-24T08:00:00Z");
    const headerAt = Date.parse("2026-11-24T09:00:00Z");
    const exact = {
      id: "custom",
      model: null,
      kind: "custom" as const,
      durationSeconds: 18001,
      legacyDisplayMinutes: 300,
      state: "known" as const,
      usedPercent: 123.456,
      utilizationPrecision: "exact-provider" as const,
      resetsAt: "2100-01-01T00:00:00.000Z",
      observedAt: headerAt,
      measurementSource: "header" as const,
      utilizationObservedAt: amountAt,
      utilizationSource: "usage" as const,
      reportedStatus: "rejected",
    };
    const account: UsageProvider = {
      id: "source:account",
      providerId: "codex",
      accountLabel: "Account",
      displayName: "Codex",
      logoUrl: null,
      icon: null,
      strings: { iconTint: null },
      signInHint: "Sign in.",
      expiredHint: "Expired.",
      source: { pluginId: "account-pool", displayName: "Pool" },
      observedAt: headerAt,
      refreshError: "Refresh failed.",
      quotaObservation: {
        resource: {
          id: "source:account",
          providerId: "codex",
          accountKey: "openai:chatgpt:account",
          label: "Account",
          scope: { kind: "shared" },
        },
        observedAt: headerAt,
        availability: "observed",
        refreshError:
          "Usage could not be collected for this account. Try refreshing usage.",
        windows: [
          exact,
          {
            ...exact,
            id: "zero",
            kind: "weekly",
            durationSeconds: 604800,
            usedPercent: 0,
            reportedStatus: null,
          },
          {
            ...exact,
            id: "unknown",
            kind: "five-hour",
            durationSeconds: 18000,
            state: "unknown",
            usedPercent: null,
            utilizationPrecision: "unknown",
            utilizationObservedAt: null,
            utilizationSource: null,
          },
          {
            ...exact,
            id: "approx",
            model: "sonnet",
            kind: "weekly",
            durationSeconds: 604800,
            usedPercent: 21.4,
            utilizationPrecision: "approximate",
            utilizationObservedAt: null,
            utilizationSource: null,
          },
        ],
      },
      usage: {
        status: "ok",
        accountEmail: null,
        planLabel: null,
        windows: [
          {
            id: "legacy",
            label: "legacy should not replace v2",
            model: null,
            usedPercent: 5,
            resetsAt: null,
            cost: null,
          },
        ],
      },
    };
    const machines = [
      {
        id: "source:pool",
        displayName: "Pool",
        status: "connected" as const,
        providers: [account],
        error: null,
      },
    ];
    const result = render(
      surface === "footer" ? (
        <ProviderUsageStatusContent
          pluginId="provider-usage"
          dismiss={() => {}}
          snapshot={{ data: { machines }, error: null, isRefreshing: false }}
          threadMachineId={null}
          refreshEnabled={false}
        />
      ) : (
        <UsageSettingsContent
          machines={machines}
          selectedId={null}
          loading={false}
          error={false}
          onSelect={() => {}}
          onRefresh={() => {}}
        />
      ),
    );
    expect(result.container.textContent).toMatch(
      /123[.,]456%.*used|used.*123[.,]456%/i,
    );
    expect(result.container.textContent).toMatch(/0%.*used|used.*0%/i);
    expect(result.container.textContent).toMatch(/approximate|≈/i);
    expect(result.container.textContent).toMatch(/18001\s*(s|sec|seconds)/i);
    expect(result.container.textContent).not.toContain(
      "legacy should not replace v2",
    );
    if (surface === "footer") {
      for (const button of result.getAllByRole("button", { expanded: false })) {
        if (
          /18001|5h|7d|weekly|five.hour/i.test(
            button.getAttribute("aria-label") ?? "",
          )
        )
          fireEvent.click(button);
      }
    }
    expect(result.container.textContent).toMatch(/unknown|—/i);
    expect(result.container.textContent).toMatch(/reset/i);
    expect(result.container.textContent).toMatch(/refresh|collect/i);
    const amountTime = result.container.querySelector(
      'time[datetime="2026-11-24T08:00:00.000Z"]',
    );
    expect(amountTime).toBeTruthy();
    expect(amountTime?.parentElement?.textContent).toMatch(/usage/i);
    expect(result.getAllByRole("progressbar")).toHaveLength(3);
    const zero = result
      .getAllByRole("progressbar")
      .find((bar) => bar.getAttribute("aria-valuenow") === "0");
    expect(zero?.querySelector('[style*="width: 0%"]')).toBeTruthy();
  },
);

it.each(["footer", "settings"] as const)(
  "%s handles provider amount timestamps outside the Date range",
  (surface) => {
    const normal = Date.parse("2026-11-24T08:00:00Z");
    const outOfRange = 8_640_000_000_000_001;
    const base = {
      id: "normal",
      model: null,
      kind: "five-hour" as const,
      durationSeconds: 18000,
      legacyDisplayMinutes: 300,
      state: "known" as const,
      usedPercent: 12.5,
      utilizationPrecision: "exact-provider" as const,
      resetsAt: null,
      observedAt: normal,
      measurementSource: "header" as const,
      utilizationObservedAt: normal,
      utilizationSource: "usage" as const,
      reportedStatus: null,
    };
    const account: UsageProvider = {
      id: "source:account",
      providerId: "codex",
      accountLabel: "Account",
      displayName: "Codex",
      logoUrl: null,
      icon: null,
      strings: { iconTint: null },
      signInHint: "Sign in.",
      expiredHint: "Expired.",
      source: { pluginId: "account-pool", displayName: "Pool" },
      observedAt: normal,
      quotaObservation: {
        resource: {
          id: "source:account",
          providerId: "codex",
          accountKey: "openai:chatgpt:account",
          label: "Account",
          scope: { kind: "shared" },
        },
        observedAt: normal,
        availability: "observed",
        refreshError: null,
        windows: [
          base,
          {
            ...base,
            id: "outside",
            kind: "weekly",
            durationSeconds: 604800,
            utilizationObservedAt: outOfRange,
          },
        ],
      },
      usage: null,
    };
    const machines = [
      {
        id: "source:pool",
        displayName: "Pool",
        status: "connected" as const,
        providers: [account],
        error: null,
      },
    ];
    const view = render(
      surface === "footer" ? (
        <ProviderUsageStatusContent
          pluginId="provider-usage"
          dismiss={() => {}}
          snapshot={{ data: { machines }, error: null, isRefreshing: false }}
          threadMachineId={null}
          refreshEnabled={false}
        />
      ) : (
        <UsageSettingsContent
          machines={machines}
          selectedId={null}
          loading={false}
          error={false}
          onSelect={() => {}}
          onRefresh={() => {}}
        />
      ),
    );
    if (surface === "footer") {
      fireEvent.click(
        view.getByRole("button", { name: /5 hour.*12[.,]5% used/i }),
      );
      fireEvent.click(
        view.getByRole("button", { name: /7 day.*12[.,]5% used/i }),
      );
    }
    expect(view.container.textContent).toMatch(
      /12[.,]5%.*used|used.*12[.,]5%/i,
    );
    expect(view.container.textContent).toMatch(/amount source: usage/i);
    expect(
      view.container.querySelector('time[datetime="2026-11-24T08:00:00.000Z"]'),
    ).toBeTruthy();
    expect(view.container.textContent).toMatch(
      /time.*(unavailable|unknown|not reported)/i,
    );
    account.observedAt = outOfRange;
    view.rerender(
      surface === "footer" ? (
        <ProviderUsageStatusContent
          pluginId="provider-usage"
          dismiss={() => {}}
          snapshot={{ data: { machines }, error: null, isRefreshing: false }}
          threadMachineId={null}
          refreshEnabled={false}
        />
      ) : (
        <UsageSettingsContent
          machines={machines}
          selectedId={null}
          loading={false}
          error={false}
          onSelect={() => {}}
          onRefresh={() => {}}
        />
      ),
    );
    expect(view.container.textContent).toMatch(
      /measurement time.*(unavailable|unknown|not reported)/i,
    );
    expect(view.container.textContent).toMatch(
      /12[.,]5%.*used|used.*12[.,]5%/i,
    );
  },
);


type WeeklyWindowVariant =
  | { mode: "known"; usedPercent: number }
  | { mode: "unknown" }
  | { mode: "unsupported" };

function formatLocaleTimestamp(iso: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "long",
  }).format(Date.parse(iso));
}

function makeWindowIndependenceAccount(
  fiveUsed: number,
  fiveResetsAt: string,
  fiveObservedAt: number,
  weekly: WeeklyWindowVariant,
): UsageProvider {
  const weeklyAt = Date.parse("2026-11-24T09:00:00Z");
  const weeklyWindow =
    weekly.mode === "known"
      ? {
          id: "week",
          model: null,
          kind: "weekly" as const,
          durationSeconds: 604800,
          legacyDisplayMinutes: 10080,
          state: "known" as const,
          usedPercent: weekly.usedPercent,
          utilizationPrecision: "exact-provider" as const,
          resetsAt: "2026-11-27T10:00:00.000Z",
          observedAt: weeklyAt,
          measurementSource: "usage" as const,
          utilizationObservedAt: weeklyAt,
          utilizationSource: "usage" as const,
          reportedStatus: null,
        }
      : weekly.mode === "unknown"
        ? {
            id: "week",
            model: null,
            kind: "weekly" as const,
            durationSeconds: 604800,
            legacyDisplayMinutes: 10080,
            state: "unknown" as const,
            usedPercent: null,
            utilizationPrecision: "unknown" as const,
            resetsAt: "2026-11-27T10:00:00.000Z",
            observedAt: weeklyAt,
            measurementSource: "usage" as const,
            utilizationObservedAt: null,
            utilizationSource: null,
            reportedStatus: null,
          }
        : {
            id: "week",
            model: null,
            kind: "unknown" as const,
            durationSeconds: null,
            legacyDisplayMinutes: null,
            state: "unsupported" as const,
            usedPercent: null,
            utilizationPrecision: "unknown" as const,
            resetsAt: null,
            observedAt: null,
            measurementSource: null,
            utilizationObservedAt: null,
            utilizationSource: null,
            reportedStatus: null,
          };
  return {
    id: "source:account",
    providerId: "codex",
    accountLabel: "Account",
    displayName: "Codex",
    logoUrl: null,
    icon: null,
    strings: { iconTint: null },
    signInHint: "Sign in.",
    expiredHint: "Expired.",
    source: { pluginId: "provider-codex", displayName: "Codex provider" },
    observedAt: fiveObservedAt,
    quotaObservation: {
      resource: {
        id: "source:account",
        providerId: "codex",
        accountKey: "openai:chatgpt:account",
        label: "Account",
        scope: { kind: "shared" },
      },
      observedAt: fiveObservedAt,
      availability: "observed",
      refreshError: null,
      windows: [
        {
          id: "five",
          model: null,
          kind: "five-hour",
          durationSeconds: 18000,
          legacyDisplayMinutes: 300,
          state: "known",
          usedPercent: fiveUsed,
          utilizationPrecision: "exact-provider",
          resetsAt: fiveResetsAt,
          observedAt: fiveObservedAt,
          measurementSource: "header",
          utilizationObservedAt: fiveObservedAt,
          utilizationSource: "header",
          reportedStatus: null,
        },
        weeklyWindow,
      ],
    },
    usage: null,
  };
}

function renderUsageSurface(
  surface: "footer" | "settings",
  account: UsageProvider,
) {
  const machines = [
    {
      id: "source:pool",
      displayName: "Pool",
      status: "connected" as const,
      providers: [account],
      error: null,
    },
  ];
  return surface === "footer" ? (
    <ProviderUsageStatusContent
      pluginId="provider-usage"
      dismiss={() => {}}
      snapshot={{ data: { machines }, error: null, isRefreshing: false }}
      threadMachineId={null}
      refreshEnabled={false}
    />
  ) : (
    <UsageSettingsContent
      machines={machines}
      selectedId={null}
      loading={false}
      error={false}
      onSelect={() => {}}
      onRefresh={() => {}}
    />
  );
}

function expandFooterWindows(result: ReturnType<typeof render>) {
  for (const button of result.getAllByRole("button", { expanded: false })) {
    if (
      /^(5 hour|7 day|Usage limit):/u.test(
        button.getAttribute("aria-label") ?? "",
      )
    ) {
      fireEvent.click(button);
    }
  }
}

function getUnknownWindowContainer(
  result: ReturnType<typeof render>,
  surface: "footer" | "settings",
  fullLabel: "7 day" | "Usage limit",
): HTMLElement | null {
  return surface === "footer"
    ? result.getByRole("button", { name: `${fullLabel}: Unknown` })
        .parentElement
    : result.getByText(fullLabel).parentElement?.parentElement ?? null;
}

it.each(["footer", "settings"] as const)(
  "%s updates five-hour window on rerender without changing weekly window",
  (surface) => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-24T10:00:00Z"));
    const fiveInitialAtIso = "2026-11-24T09:56:00.000Z";
    const fiveUpdatedAtIso = "2026-11-24T09:58:00.000Z";
    const weeklyAtIso = "2026-11-24T09:00:00.000Z";
    const fiveInitialResetIso = "2026-11-24T12:00:00.000Z";
    const fiveUpdatedResetIso = "2026-11-24T14:00:00.000Z";
    const weeklyResetIso = "2026-11-27T10:00:00.000Z";
    const fiveInitialResetTimestamp = formatLocaleTimestamp(fiveInitialResetIso);
    const fiveUpdatedResetTimestamp = formatLocaleTimestamp(fiveUpdatedResetIso);
    const weeklyTimestamp = formatLocaleTimestamp(weeklyResetIso);

    const result = render(
      renderUsageSurface(
        surface,
        makeWindowIndependenceAccount(
          20,
          fiveInitialResetIso,
          Date.parse(fiveInitialAtIso),
          { mode: "known", usedPercent: 70 },
        ),
      ),
    );
    if (surface === "footer") expandFooterWindows(result);

    const fiveBarInitial = result.getByRole("progressbar", {
      name: "5 hour usage",
    });
    const weeklyBarInitial = result.getByRole("progressbar", {
      name: "7 day usage",
    });
    const fiveContainer = fiveBarInitial.parentElement;
    const weeklyContainer = weeklyBarInitial.parentElement;

    expect(fiveBarInitial.getAttribute("aria-valuenow")).toBe("20");
    expect(fiveContainer?.textContent).toContain("20% used");
    expect(fiveContainer?.textContent).toContain(
      `Resets in 2 hr · ${fiveInitialResetTimestamp}`,
    );
    expect(
      fiveContainer?.querySelector(`time[datetime="${fiveInitialAtIso}"]`),
    ).toBeTruthy();

    expect(weeklyBarInitial.getAttribute("aria-valuenow")).toBe("70");
    expect(weeklyContainer?.textContent).toContain("70% used");
    expect(weeklyContainer?.textContent).toContain(weeklyTimestamp);
    expect(
      weeklyContainer?.querySelector(`time[datetime="${weeklyAtIso}"]`),
    ).toBeTruthy();

    result.rerender(
      renderUsageSurface(
        surface,
        makeWindowIndependenceAccount(
          45,
          fiveUpdatedResetIso,
          Date.parse(fiveUpdatedAtIso),
          { mode: "known", usedPercent: 70 },
        ),
      ),
    );

    const fiveBarUpdated = result.getByRole("progressbar", {
      name: "5 hour usage",
    });
    const weeklyBarAfter = result.getByRole("progressbar", {
      name: "7 day usage",
    });
    const fiveUpdatedContainer = fiveBarUpdated.parentElement;
    const weeklyAfterContainer = weeklyBarAfter.parentElement;

    expect(fiveBarUpdated.getAttribute("aria-valuenow")).toBe("45");
    expect(fiveUpdatedContainer?.textContent).toContain("45% used");
    expect(fiveUpdatedContainer?.textContent).toContain(
      `Resets in 4 hr · ${fiveUpdatedResetTimestamp}`,
    );
    expect(
      fiveUpdatedContainer?.querySelector(`time[datetime="${fiveUpdatedAtIso}"]`),
    ).toBeTruthy();
    expect(
      fiveUpdatedContainer?.querySelector(`time[datetime="${fiveInitialAtIso}"]`),
    ).toBeNull();

    expect(weeklyBarAfter.getAttribute("aria-valuenow")).toBe("70");
    expect(weeklyAfterContainer?.textContent).toContain("70% used");
    expect(weeklyAfterContainer?.textContent).toContain(weeklyTimestamp);
    expect(
      weeklyAfterContainer?.querySelector(`time[datetime="${weeklyAtIso}"]`),
    ).toBeTruthy();
  },
);

it.each(["footer", "settings"] as const)(
  "%s preserves measured five-hour data when weekly window becomes unknown or unsupported",
  (surface) => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-24T10:00:00Z"));
    const fiveAtIso = "2026-11-24T09:56:00.000Z";
    const fiveResetIso = "2026-11-24T12:00:00.000Z";
    const fiveResetTimestamp = formatLocaleTimestamp(fiveResetIso);
    const weeklyResetTimestamp = formatLocaleTimestamp(
      "2026-11-27T10:00:00.000Z",
    );

    const result = render(
      renderUsageSurface(
        surface,
        makeWindowIndependenceAccount(25, fiveResetIso, Date.parse(fiveAtIso), {
          mode: "known",
          usedPercent: 60,
        }),
      ),
    );
    if (surface === "footer") expandFooterWindows(result);

    expect(
      result
        .getByRole("progressbar", { name: "5 hour usage" })
        .getAttribute("aria-valuenow"),
    ).toBe("25");
    expect(
      result
        .getByRole("progressbar", { name: "7 day usage" })
        .getAttribute("aria-valuenow"),
    ).toBe("60");

    result.rerender(
      renderUsageSurface(
        surface,
        makeWindowIndependenceAccount(25, fiveResetIso, Date.parse(fiveAtIso), {
          mode: "unknown",
        }),
      ),
    );
    const fiveBarUnknown = result.getByRole("progressbar", {
      name: "5 hour usage",
    });
    const fiveUnknownContainer = fiveBarUnknown.parentElement;
    expect(fiveBarUnknown.getAttribute("aria-valuenow")).toBe("25");
    expect(fiveUnknownContainer?.textContent).toContain("25% used");
    expect(fiveUnknownContainer?.textContent).toContain(
      `Resets in 2 hr · ${fiveResetTimestamp}`,
    );
    expect(fiveUnknownContainer?.textContent).toContain("Amount source: header");
    expect(
      fiveUnknownContainer?.querySelector(`time[datetime="${fiveAtIso}"]`),
    ).toBeTruthy();

    const weeklyUnknownContainer = getUnknownWindowContainer(
      result,
      surface,
      "7 day",
    );
    expect(weeklyUnknownContainer?.textContent).toContain("Unknown");
    expect(weeklyUnknownContainer?.textContent).toContain(weeklyResetTimestamp);
    expect(
      weeklyUnknownContainer?.querySelector('[role="progressbar"]'),
    ).toBeNull();
    expect(weeklyUnknownContainer?.querySelector("time")).toBeNull();

    result.rerender(
      renderUsageSurface(
        surface,
        makeWindowIndependenceAccount(25, fiveResetIso, Date.parse(fiveAtIso), {
          mode: "unsupported",
        }),
      ),
    );
    const fiveBarUnsupported = result.getByRole("progressbar", {
      name: "5 hour usage",
    });
    const fiveUnsupportedContainer = fiveBarUnsupported.parentElement;
    expect(fiveBarUnsupported.getAttribute("aria-valuenow")).toBe("25");
    expect(fiveUnsupportedContainer?.textContent).toContain("25% used");
    expect(fiveUnsupportedContainer?.textContent).toContain(
      `Resets in 2 hr · ${fiveResetTimestamp}`,
    );
    expect(fiveUnsupportedContainer?.textContent).toContain(
      "Amount source: header",
    );
    expect(
      fiveUnsupportedContainer?.querySelector(`time[datetime="${fiveAtIso}"]`),
    ).toBeTruthy();

    const unsupportedContainer = getUnknownWindowContainer(
      result,
      surface,
      "Usage limit",
    );
    expect(unsupportedContainer?.textContent).toContain("Unknown");
    expect(unsupportedContainer?.textContent).toContain(
      "Reset time not reported.",
    );
    expect(
      unsupportedContainer?.querySelector('[role="progressbar"]'),
    ).toBeNull();
    expect(unsupportedContainer?.querySelector("time")).toBeNull();
    expect(
      result.queryByRole("progressbar", { name: "7 day usage" }),
    ).toBeNull();
  },
);
