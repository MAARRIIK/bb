// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { UsageSettingsContent } from "./settings.js";
import type { UsageProvider } from "./usage-schema.js";
installTestPluginRuntime();
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it("two settings mounts keep five-hour and weekly remaining values independent when only one timer expires", async () => {
  const now = 1_800_000_000_000;
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const base = {
    model: null,
    state: "known" as const,
    utilizationPrecision: "exact-provider" as const,
    observedAt: now,
    measurementSource: "usage" as const,
    utilizationObservedAt: now,
    utilizationSource: "usage" as const,
    reportedStatus: null,
  };
  const account: UsageProvider = {
    id: "pool:a",
    providerId: "codex",
    accountLabel: "Account A",
    displayName: "Codex",
    logoUrl: null,
    icon: null,
    strings: { iconTint: null },
    signInHint: "Sign in",
    expiredHint: "Expired",
    source: { pluginId: "pool", displayName: "Pool" },
    observedAt: now,
    refreshSupported: true,
    usage: null,
    quotaObservation: {
      resource: {
        id: "a",
        providerId: "codex",
        accountKey: "openai:chatgpt:a",
        label: "Account A",
        scope: { kind: "shared" },
      },
      availability: "observed",
      observedAt: now,
      refreshError: null,
      windows: [
        {
          ...base,
          id: "primary",
          kind: "five-hour",
          durationSeconds: 18000,
          legacyDisplayMinutes: 300,
          usedPercent: 100,
          resetsAt: new Date(now + 60000).toISOString(),
        },
        {
          ...base,
          id: "secondary",
          kind: "weekly",
          durationSeconds: 604800,
          legacyDisplayMinutes: 10080,
          usedPercent: 37,
          resetsAt: new Date(now + 604800000).toISOString(),
        },
      ],
    },
  };
  const props = {
    machines: [
      {
        id: "source:pool",
        displayName: "Pool",
        status: "connected" as const,
        providers: [account],
        error: null,
      },
    ],
    selectedId: "source:pool",
    loading: false,
    error: false,
    onSelect: () => {},
    onRefresh: () => {},
  };
  const view = render(
    <>
      <UsageSettingsContent {...props} />
      <UsageSettingsContent {...props} />
    </>,
  );
  expect(view.getAllByText("0% remaining · fresh")).toHaveLength(2);
  expect(view.getAllByText("63% remaining · fresh")).toHaveLength(2);
  await act(async () => {
    vi.advanceTimersByTime(60000);
  });
  expect(view.getAllByText("0% remaining · reset-due")).toHaveLength(2);
  expect(view.getAllByText("63% remaining · fresh")).toHaveLength(2);
  expect(view.getAllByText(/Reset time passed; refresh required/)).toHaveLength(
    2,
  );
  await act(async () => {
    vi.advanceTimersByTime(240000);
  });
  expect(view.getAllByText("0% remaining · stale")).toHaveLength(2);
  expect(view.getAllByText("63% remaining · stale")).toHaveLength(2);
});
