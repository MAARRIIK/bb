// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  fireEvent,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { quotaSnapshotSchema } from "@bb/domain";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { WorkspaceUsage } from "./WorkspaceUsage";
vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_quota: {
      inventory: vi.fn(),
      read: vi.fn(),
      resetManual: vi.fn(),
      resetPolicy: vi.fn(),
    },
  },
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({ data: [{ id: "codex", displayName: "Codex" }] }),
}));
vi.mock("@/components/plugin/ProviderIcon", () => ({
  ProviderIcon: () => <span aria-hidden />,
}));
vi.mock("@/components/plugin/PluginSettingsSections", () => ({
  PluginSettingsSections: () => null,
}));
vi.mock("@/components/settings/QuotaResetSettings", () => ({
  QuotaResetSettings: () => null,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
function show(age: number) {
  const observedAt = Date.now() - age;
  const snapshot = quotaSnapshotSchema.parse({
    schemaVersion: 1,
    snapshotId: "a".repeat(64),
    target: {
      machineId: "host-a",
      pluginId: "usage",
      resourceId: "codex",
      providerId: "codex",
      accountKey: null,
    },
    label: "Machine A",
    sourceLabel: "Codex",
    quotaOwnerKey: null,
    observedAt,
    status: "observed",
    refreshSupported: true,
    refreshError: null,
    windows: [
      {
        id: "five-hour",
        model: null,
        kind: "five-hour",
        durationSeconds: 18000,
        state: "known",
        usedPercent: 25,
        utilizationPrecision: "exact-provider",
        observedAt,
        utilizationObservedAt: observedAt,
        utilizationSource: "header",
        measurementSource: "header",
        resetsAt: new Date(Date.now() + 3600000).toISOString(),
      },
    ],
  });
  vi.mocked(sdk.experimental_quota.inventory).mockResolvedValue({
    availability: "ready",
    snapshots: [snapshot],
  });
  const { wrapper } = createQueryClientTestHarness();
  render(<WorkspaceUsage ru />, { wrapper });
}
it("shows a fresh machine quota as machine-scoped without creating an account attribution or triggering refresh/reset", async () => {
  show(1000);
  await screen.findByText("75%");
  expect(screen.getByText("Квота машины · профиль не установлен")).toBeTruthy();
  expect(sdk.experimental_quota.read).not.toHaveBeenCalled();
  expect(sdk.experimental_quota.resetManual).not.toHaveBeenCalled();
  expect(sdk.experimental_quota.resetPolicy).not.toHaveBeenCalled();
});
it("opens only the row snapshot without selecting a reset session", async () => {
  show(1000);
  fireEvent.click(await screen.findByRole("button", { name: "Открыть" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Лимиты источника" }),
  );
  expect(dialog.getByText("75%")).toBeTruthy();
  expect(dialog.getByText("Квота машины")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Закрыть" }));
  expect(sdk.experimental_quota.resetPolicy).not.toHaveBeenCalled();
});
it("withholds the amount when its saved observation is stale", async () => {
  show(400000);
  await screen.findByText("Данные устарели");
  expect(screen.queryByText("75%")).toBeNull();
});
