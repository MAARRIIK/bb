// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QuotaResetSettings } from "./QuotaResetSettings";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import type { ReactElement } from "react";
import { PluginSettingsSections } from "../plugin/PluginSettingsSections";
vi.mock("@/lib/plugin-slots", () => ({ usePluginSlotKind: () => [] }));
let harness = createQueryClientTestHarness();
const render = (view: ReactElement) =>
  renderView(view, { wrapper: harness.wrapper });
const api = vi.hoisted(() => ({
  resetTargets: vi.fn(),
  resetState: vi.fn(),
  resetManual: vi.fn(),
  resetReconcile: vi.fn(),
  resetPolicy: vi.fn(),
}));
vi.mock("@/lib/sdk", () => ({ sdk: { experimental_quota: api } }));
const target = { threadId: "thread-a", accountRef: "binding-a" };
beforeEach(() => {
  harness = createQueryClientTestHarness();
  sessionStorage.clear();
  for (const method of Object.values(api)) method.mockReset();
  api.resetTargets.mockResolvedValue({
    targets: [
      { ...target, title: "Account A conversation", accountLabel: "Account A" },
    ],
  });
  api.resetState.mockResolvedValue({
    target,
    supported: true,
    reason: null,
    availableCount: 3,
    observation: {
      observedAt: Date.now(),
      windows: [
        {
          usedPercent: 100,
          durationMins: 300,
          resetsAt: Math.floor(Date.now() / 1000) + 3600,
        },
        {
          usedPercent: 25,
          durationMins: 10080,
          resetsAt: Math.floor(Date.now() / 1000) + 604800,
        },
      ],
      credits: [
        {
          coverage: "codexRateLimits",
          status: "available",
          grantedAt: 1,
          expiry: { kind: "none" },
        },
      ],
    },
    canReset: true,
    policy: null,
    operation: null,
  });
});
afterEach(() => {
  cleanup();
  harness.queryClient.clear();
  vi.restoreAllMocks();
});
async function select(count = "3") {
  render(<QuotaResetSettings />);
  await screen.findByText("Account A conversation · Account A");
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: target.threadId },
  });
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Обновить состояние",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Обновить состояние" }));
  await screen.findByText("Доступно кредитов: " + count);
}
it("does not enable auto or spend on mount; confirmation and timeout retries pin the exact target and client request", async () => {
  await select();
  expect(api.resetManual).not.toHaveBeenCalled();
  expect(api.resetPolicy).not.toHaveBeenCalled();
  const button = screen.getByRole("button", {
    name: "Запросить сброс / повторить",
  }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText(/Подтверждаю расходование/));
  api.resetManual
    .mockRejectedValueOnce(new Error("Synthetic timeout"))
    .mockResolvedValueOnce({ state: "confirmed" });
  fireEvent.click(button);
  await screen.findByRole("alert");
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await waitFor(() => expect(api.resetManual).toHaveBeenCalledTimes(2));
  const first = api.resetManual.mock.calls[0][0];
  expect(first.target).toEqual(target);
  expect(first.confirmed).toBe(true);
  expect(api.resetManual.mock.calls[1][0]).toEqual(first);
  await waitFor(() => expect(button.disabled).toBe(true));
});
it("shows unknown count as a dash and enables auto only after an explicit account-specific action", async () => {
  await select();
  fireEvent.click(screen.getByLabelText(/Автосброс только/));
  await waitFor(() =>
    expect(api.resetPolicy).toHaveBeenCalledExactlyOnceWith({
      target,
      enabled: true,
      expectedRevision: 0,
    }),
  );
  cleanup();
  harness.queryClient.clear();
  api.resetState.mockResolvedValue({
    target,
    supported: false,
    reason: "unsupported_contract",
    availableCount: null,
    observation: null,
    canReset: false,
    policy: null,
    operation: null,
  });
  await select("—");
  expect(
    (
      screen.getByRole("button", {
        name: "Запросить сброс / повторить",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

it("both settings surfaces share exact selection, windows, policy and the in-flight action fence", async () => {
  render(
    <>
      <PluginSettingsSections pluginId="bb--provider-usage" />
      <PluginSettingsSections pluginId="bb--provider-usage" />
    </>,
  );
  await screen.findAllByText("Account A conversation · Account A");
  fireEvent.change(screen.getAllByRole("combobox")[0], {
    target: { value: target.threadId },
  });
  await waitFor(() =>
    expect(
      (screen.getAllByRole("combobox")[1] as HTMLSelectElement).value,
    ).toBe(target.threadId),
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Обновить состояние" })[0],
  );
  await waitFor(() =>
    expect(screen.getAllByText("Доступно кредитов: 3")).toHaveLength(2),
  );
  expect(screen.getAllByText("5 часов · Осталось: 0%")).toHaveLength(2);
  expect(screen.getAllByText("7 дней · Осталось: 75%")).toHaveLength(2);
  expect(api.resetTargets).toHaveBeenCalledTimes(1);
  let finish: (value: unknown) => void = () => {};
  api.resetManual.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  for (const check of screen.getAllByLabelText(/Подтверждаю расходование/))
    fireEvent.click(check);
  const buttons = screen.getAllByRole("button", {
    name: "Запросить сброс / повторить",
  });
  fireEvent.click(buttons[0]);
  fireEvent.click(buttons[1]);
  await waitFor(() => expect(api.resetManual).toHaveBeenCalledTimes(1));
  finish({ state: "confirmed" });
  await waitFor(() =>
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true),
  );
  const previous = api.resetState.mock.results[0].value;
  api.resetPolicy.mockResolvedValue({});
  api.resetState.mockResolvedValue({
    ...(await previous),
    policy: { enabled: true, revision: 1 },
  });
  fireEvent.click(screen.getAllByLabelText(/Автосброс только/)[0]);
  await waitFor(() =>
    expect(
      screen
        .getAllByLabelText(/Автосброс только/)
        .every((el) => (el as HTMLInputElement).checked),
    ).toBe(true),
  );
  expect(api.resetPolicy).toHaveBeenCalledExactlyOnceWith({
    target,
    enabled: true,
    expectedRevision: 0,
  });
});
it.each(["stale", "expiry", "reset-due"] as const)(
  "a cached %s state cannot authorize consume or replenish windows",
  async (kind) => {
    const value = await api.resetState();
    if (kind === "stale") value.observation.observedAt = Date.now() - 60_001;
    if (kind === "expiry")
      value.observation.credits[0].expiry = { kind: "at", unixSeconds: 1 };
    if (kind === "reset-due") value.observation.windows[0].resetsAt = 1;
    api.resetState.mockResolvedValue(value);
    api.resetState.mockClear();
    await select();
    expect(
      (
        screen.getByRole("button", {
          name: "Запросить сброс / повторить",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(screen.getByText("5 часов · Осталось: 0%")).toBeTruthy();
    expect(screen.getByText("7 дней · Осталось: 75%")).toBeTruthy();
    expect(api.resetManual).not.toHaveBeenCalled();
  },
);
it("storage failure prevents sending an unrepeatable reset intent", async () => {
  await select();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("Storage denied");
  });
  fireEvent.click(screen.getByLabelText(/Подтверждаю расходование/));
  fireEvent.click(
    screen.getByRole("button", { name: "Запросить сброс / повторить" }),
  );
  await screen.findByText(
    "Не удалось сохранить ключ операции. Сброс не отправлен.",
  );
  expect(api.resetManual).not.toHaveBeenCalled();
});

it("a newly received observation updates the UI clock immediately",async()=>{
 const value=await api.resetState();
 api.resetState.mockImplementation(async()=>({...value,observation:{...value.observation,observedAt:Date.now()}}));api.resetState.mockClear();
 await select();
 await screen.findByText(/Свежие данные/);
 expect((screen.getByLabelText(/Подтверждаю расходование/) as HTMLInputElement).disabled).toBe(false);
});
