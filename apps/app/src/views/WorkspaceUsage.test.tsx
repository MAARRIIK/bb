// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  fireEvent,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { quotaSnapshotSchema } from "@bb/domain";
import { sdk } from "@/lib/sdk";
import { downloadJson } from "@/lib/download-json";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { WorkspaceUsage } from "./WorkspaceUsage";
vi.mock("@/lib/download-json", () => ({ downloadJson: vi.fn() }));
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
  useSystemProviders: () => ({
    data: [
      { id: "codex", displayName: "Codex" },
      { id: "acp-agy-isolated-work", displayName: "Antigravity work" },
    ],
  }),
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
function snapshotFor(age: number) {
  const observedAt = Date.now() - age;
  return quotaSnapshotSchema.parse({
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
}
function show(...snapshots: ReturnType<typeof snapshotFor>[]) {
  vi.mocked(sdk.experimental_quota.inventory).mockResolvedValue({
    availability: "ready",
    snapshots,
  });
  const { wrapper } = createQueryClientTestHarness();
  render(<WorkspaceUsage ru />, { wrapper });
}
it("shows a fresh machine quota as machine-scoped without creating an account attribution or triggering refresh/reset", async () => {
  show(snapshotFor(1000));
  await screen.findByText("75%");
  expect(sdk.experimental_quota.inventory).toHaveBeenCalledWith({
    live: true,
  });
  expect(screen.getByText("Квота машины · профиль не установлен")).toBeTruthy();
  expect(sdk.experimental_quota.read).not.toHaveBeenCalled();
  expect(sdk.experimental_quota.resetManual).not.toHaveBeenCalled();
  expect(sdk.experimental_quota.resetPolicy).not.toHaveBeenCalled();
});
it("opens only the row snapshot without selecting a reset session", async () => {
  show(snapshotFor(1000));
  fireEvent.click(await screen.findByRole("button", { name: "Открыть" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Лимиты источника" }),
  );
  expect(dialog.getByText("75%")).toBeTruthy();
  expect(dialog.getByText("Квота машины")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Закрыть" }));
  expect(sdk.experimental_quota.resetPolicy).not.toHaveBeenCalled();
});
it("reads machine limits without requesting an account refresh", async () => {
  const machine = snapshotFor(1000);
  vi.mocked(sdk.experimental_quota.read).mockResolvedValueOnce(machine);
  show(machine);
  fireEvent.click(await screen.findByRole("button", { name: "Открыть" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Прочитать лимиты машины" }),
  );
  await waitFor(() =>
    expect(sdk.experimental_quota.read).toHaveBeenCalledExactlyOnceWith({
      target: machine.target,
      refresh: false,
    }),
  );
  await waitFor(() =>
    expect(sdk.experimental_quota.inventory).toHaveBeenCalledTimes(2),
  );
});

it.each([true, false])(
  "reads only the selected account with refresh=%s on demand",
  async (refreshSupported) => {
    const machine = snapshotFor(1000);
    const profile = {
      ...machine,
      refreshSupported,
      target: { ...machine.target, accountKey: "issuer:B" },
    };
    vi.mocked(sdk.experimental_quota.read).mockResolvedValueOnce(machine);
    show(profile);
    fireEvent.click(await screen.findByRole("button", { name: "Открыть" }));
    expect(sdk.experimental_quota.read).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", {
        name: refreshSupported
          ? "Обновить лимиты аккаунта"
          : "Прочитать данные источника",
      }),
    );
    expect(await screen.findByText(/Новых данных нет/)).toBeTruthy();
    expect(sdk.experimental_quota.read).toHaveBeenCalledExactlyOnceWith({
      target: profile.target,
      refresh: refreshSupported,
    });
  },
);

it("withholds the amount when its saved observation is stale", async () => {
  show(snapshotFor(400000));
  await screen.findByText("Данные устарели");
  expect(screen.queryByText("75%")).toBeNull();
});

it("treats a failed source as stale in both the table and details", async () => {
  show({ ...snapshotFor(1000), refreshError: "Disconnected" });
  fireEvent.click(await screen.findByRole("button", { name: "Открыть" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Данные устарели")).toBeTruthy();
  expect(screen.queryByText("75%")).toBeNull();
});

it("reloads inventory only and never substitutes machine or model data for a profile", async () => {
  const machine = snapshotFor(1000);
  const profile = {
    ...machine,
    snapshotId: "b".repeat(64),
    target: { ...machine.target, accountKey: "issuer:B" },
    label: "Profile B",
    sourceLabel: "Pool B",
    windows: machine.windows.map((w) => ({
      ...w,
      model: "model-B",
      usedPercent: 80,
    })),
  };
  show(machine, profile);
  const row = (await screen.findByText("Profile B")).closest("tr");
  if (!row) throw new Error("Missing profile row");
  expect(within(row).getByText("По моделям")).toBeTruthy();
  expect(within(row).getByText("Период не указан")).toBeTruthy();
  expect(within(row).queryByText("75%")).toBeNull();
  fireEvent.click(within(row).getByRole("button", { name: "Открыть" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("20%")).toBeTruthy();
  expect(dialog.getByText(/Pool B/)).toBeTruthy();
  expect(dialog.queryByText("75%")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Закрыть" }));
  vi.mocked(sdk.experimental_quota.inventory).mockResolvedValueOnce({
    availability: "ready",
    snapshots: [machine],
  });
  fireEvent.click(screen.getByRole("button", { name: "Обновить" }));
  await waitFor(() => expect(screen.queryByText("Profile B")).toBeNull());
  expect(sdk.experimental_quota.inventory).toHaveBeenCalledTimes(2);
  expect(sdk.experimental_quota.read).not.toHaveBeenCalled();
  expect(sdk.experimental_quota.resetManual).not.toHaveBeenCalled();
  expect(sdk.experimental_quota.resetPolicy).not.toHaveBeenCalled();
});

it("dates each amount independently of a newer snapshot and other periods", async () => {
  const snapshot = snapshotFor(1000);
  const fiveHour = snapshot.windows[0];
  if (!fiveHour) throw new Error("Missing five-hour limit");
  const old = Date.now() - 400000;
  show({
    ...snapshot,
    windows: [
      { ...fiveHour, utilizationObservedAt: old },
      {
        ...fiveHour,
        kind: "weekly",
        id: "weekly",
        durationSeconds: 604800,
        usedPercent: 30,
      },
    ],
  });
  fireEvent.click(await screen.findByRole("button", { name: "Открыть" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Данные устарели")).toBeTruthy();
  expect(dialog.getByText("70%")).toBeTruthy();
  expect(dialog.queryByText("75%")).toBeNull();
  expect(dialog.getByText(new Date(old).toLocaleString("ru-RU"))).toBeTruthy();
});

it("exports retained measurements with a failure flag and no profile identity", async () => {
  const snapshot = snapshotFor(1000);
  show({
    ...snapshot,
    target: { ...snapshot.target, accountKey: "issuer:private" },
    label: "Private account",
    refreshError: "Sensitive source failure",
  });
  await screen.findByText("Private account");
  expect(
    screen
      .getByRole("button", { name: "Сброс лимита" })
      .hasAttribute("disabled"),
  ).toBe(true);
  const button = screen.getByRole("button", { name: "Экспортировать" });
  fireEvent.click(button);
  expect(downloadJson).toHaveBeenCalledWith("ide-usage-v1.json", {
    schemaVersion: 1,
    availability: "ready",
    snapshots: [
      {
        providerId: "codex",
        machineId: "host-a",
        observedAt: snapshot.observedAt,
        status: "observed",
        refreshFailed: true,
        windows: snapshot.windows,
      },
    ],
  });
  vi.mocked(sdk.experimental_quota.inventory).mockResolvedValueOnce({
    availability: "unavailable",
    snapshots: [],
  });
  fireEvent.click(screen.getByRole("button", { name: "Обновить" }));
  await screen.findByRole("alert");
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(sdk.experimental_quota.read).not.toHaveBeenCalled();
});

it("displays linked account names and leaves an isolated profile without a reading empty", async () => {
  const source = snapshotFor(1000);
  vi.mocked(sdk.experimental_quota.inventory).mockResolvedValueOnce({
    availability: "ready",
    snapshots: [
      { ...source, target: { ...source.target, accountKey: "account-a" } },
    ],
    profileLinks: [
      {
        snapshotId: source.snapshotId,
        accountRef: "binding",
        revision: 1,
        label: "Personal",
      },
    ],
  });
  const { wrapper } = createQueryClientTestHarness();
  render(<WorkspaceUsage ru />, { wrapper });
  expect(
    (await screen.findByText("Personal")).closest("tr")?.textContent,
  ).toContain("75%");
  expect(screen.getByText("work").closest("tr")?.textContent).toContain(
    "Нет замера",
  );
  expect(screen.getByText("work").closest("tr")?.textContent).not.toContain(
    "75%",
  );
});

it("follows newer cached measurements in the drawer only for the same account", async () => {
  const initial = snapshotFor(1000);
  const updated = {
    ...initial,
    snapshotId: "b".repeat(64),
    windows: initial.windows.map((w) => ({ ...w, usedPercent: 42 })),
  };
  show(initial);
  fireEvent.click(await screen.findByRole("button", { name: "Открыть" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("75%")).toBeTruthy();
  const inventory = vi.mocked(sdk.experimental_quota.inventory);
  inventory.mockResolvedValueOnce({
    availability: "ready",
    snapshots: [updated],
  });
  fireEvent.click(document.querySelector(".workspace-heading-actions button")!);
  expect(await dialog.findByText("58%")).toBeTruthy();
  inventory.mockResolvedValueOnce({
    availability: "ready",
    snapshots: [
      {
        ...updated,
        target: { ...updated.target, accountKey: "different-account" },
      },
    ],
  });
  fireEvent.click(document.querySelector(".workspace-heading-actions button")!);
  expect(await dialog.findByText(/Данные изменились/)).toBeTruthy();
  expect(dialog.queryByText("58%")).toBeNull();
});
