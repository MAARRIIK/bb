// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("./app"));
afterEach(cleanup);
const profileId = "33333333-3333-4333-8333-333333333330";
const manualTarget = {
  hostId: "host_1",
  instanceId: "desktop_1",
  generation: "generation_1",
};
const binding = {
  version: 3,
  profile: {
    profileId,
    storageGeneration: "33333333-3333-4333-8333-333333333331",
    sessionGeneration: 1,
    sessionId: "33333333-3333-4333-8333-333333333332",
  },
  providerId: "deepseek-web",
  routeBindingId: "33333333-3333-4333-8333-333333333333",
  conversationUrl: null,
  sessionId: "22222222-2222-4222-8222-222222222222",
  hostId: "host_1",
  instanceId: "desktop_1",
  tabId: "tab_1",
  generation: "generation_1",
};

describe("DeepSeek browser setup", () => {
  it("only forgets a moved connection after explicit confirmation for the exact route", async () => {
    const disconnect = vi.fn(() => null);
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_test", environment: null, params: null },
      {
        interfaceLanguage: "ru",
        rpc: {
          profiles: () => [],
          desktops: () => [],
          status: () => ({
            binding: null,
            inspection: null,
            recovery: {
              target: null,
              reason: "host_changed",
              routeBindingId: binding.routeBindingId,
            },
          }),
          disconnect,
        },
      },
    );
    const forget = await slot.findByRole("button", {
      name: "Отвязать прежнее окно",
    });
    expect(disconnect).not.toHaveBeenCalled();
    fireEvent.click(forget);
    await waitFor(() =>
      expect(disconnect).toHaveBeenCalledExactlyOnceWith({
        threadId: "thr_test",
        expectedRouteBindingId: binding.routeBindingId,
        forgetMovedHost: true,
      }),
    );
  });

  it("does not reconnect to a replacement window with the same id", async () => {
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_test", environment: null, params: null },
      {
        interfaceLanguage: "ru",
        rpc: {
          profiles: () => [{ id: profileId, label: "Private A", ready: true }],
          desktops: () => [
            {
              target: { ...manualTarget, generation: "generation_2" },
              label: "Laptop",
            },
          ],
          status: () => ({ binding, inspection: null, recovery: null }),
        },
      },
    );
    await slot.findByText(/Прежнее окно недоступно/);
    expect(
      slot
        .getByRole("button", { name: "Подключить снова" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
  it("requires a fresh window and profile after releasing the prior site", async () => {
    const submit = vi.fn(async () => undefined);
    const disconnect = vi.fn(() => null);
    const connect = vi.fn(() => ({ ...binding, providerId: "claude-web" }));
    const slot = renderSlot(
      app.pendingInteractions[1]!,
      {
        interaction: {
          id: "wait_2",
          threadId: "thr_test",
          title: "Claude Web",
          createdAt: 0,
          expiresAt: null,
          payload: { providerId: "claude-web" },
        },
        submit,
        cancel: vi.fn(async () => undefined),
      },
      {
        interfaceLanguage: "ru",
        rpc: {
          website: () => "claude-web",
          profiles: () => [{ id: profileId, label: "Private A", ready: true }],
          desktops: () => [{ target: manualTarget, label: "Laptop" }],
          status: () => ({
            binding: null,
            inspection: null,
            recovery: {
              target: manualTarget,
              reason: "provider_changed",
              routeBindingId: binding.routeBindingId,
            },
          }),
          disconnect,
          connect,
        },
      },
    );
    await slot.findByText(/Вы сменили сайт/);
    fireEvent.click(
      slot.getByRole("button", { name: "Освободить подключение браузера" }),
    );
    await waitFor(() => expect(slot.queryByText(/Вы сменили сайт/)).toBeNull());
    expect(disconnect).toHaveBeenCalledExactlyOnceWith({
      threadId: "thr_test",
      expectedRouteBindingId: binding.routeBindingId,
    });
    const send = slot.getByRole("button", { name: "Подключить и отправить" });
    expect(send.hasAttribute("disabled")).toBe(true);
    fireEvent.change(slot.getByLabelText("Окно AI IDE"), {
      target: { value: JSON.stringify(manualTarget) },
    });
    fireEvent.change(slot.getByLabelText("Приватный WEB-профиль"), {
      target: { value: profileId },
    });
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(send);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  });
  it("connects the explicitly selected window and profile before releasing the waiting turn", async () => {
    const submit = vi.fn(async () => undefined);
    const connect = vi.fn(() => binding);
    const slot = renderSlot(
      app.pendingInteractions[1]!,
      {
        interaction: {
          id: "wait_1",
          threadId: "thr_test",
          title: "DeepSeek Web",
          createdAt: 0,
          expiresAt: null,
          payload: { providerId: "deepseek-web" },
        },
        submit,
        cancel: vi.fn(async () => undefined),
      },
      {
        interfaceLanguage: "ru",
        rpc: {
          website: () => "deepseek-web",
          profiles: () => [{ id: profileId, label: "Private A", ready: true }],
          desktops: () => [{ target: manualTarget, label: "Laptop" }],
          status: () => ({ binding: null, inspection: null, recovery: null }),
          connect,
        },
      },
    );
    const send = await slot.findByRole("button", {
      name: "Подключить и отправить",
    });
    expect(send.hasAttribute("disabled")).toBe(true);
    fireEvent.change(slot.getByLabelText("Окно AI IDE"), {
      target: { value: JSON.stringify(manualTarget) },
    });
    fireEvent.change(slot.getByLabelText("Приватный WEB-профиль"), {
      target: { value: profileId },
    });
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(send);
    await waitFor(() =>
      expect(submit).toHaveBeenCalledExactlyOnceWith({
        routeBindingId: binding.routeBindingId,
      }),
    );
    expect(connect).toHaveBeenCalledExactlyOnceWith({
      threadId: "thr_test",
      profileId,
      target: manualTarget,
    });
  });
  it("refreshes private profile readiness after manual sign-in and never connects automatically", async () => {
    let ready = false;
    const profiles = vi.fn(() => [
      { id: profileId, label: "Private A", ready },
    ]);
    const connect = vi.fn(() => binding);
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_refresh", environment: null, params: null },
      {
        interfaceLanguage: "ru",
        rpc: {
          website: () => "kimi-web",
          profiles,
          desktops: () => [{ target: manualTarget, label: "Laptop window" }],
          status: () => ({ binding: null, inspection: null, recovery: null }),
          connect,
          disconnect: () => null,
        },
      },
    );
    const profile = await slot.findByRole("option", { name: "Private A" });
    expect(profile.hasAttribute("disabled")).toBe(true);
    expect(
      (
        await slot.findByRole("link", { name: "Вход в аккаунт Kimi Web" })
      ).getAttribute("href"),
    ).toBe(
      "/workspace/models?provider=kimi-web&connect=web&webProvider=kimi-web",
    );
    ready = true;
    fireEvent.click(slot.getByRole("button", { name: "Обновить статус" }));
    await waitFor(() => expect(profile.hasAttribute("disabled")).toBe(false));
    expect(profiles).toHaveBeenCalledTimes(2);
    expect(connect).not.toHaveBeenCalled();
  });
  it("keeps reconnect available after inspection fails without disconnecting the existing conversation", async () => {
    let inspectionFails = false;
    const connect = vi.fn(() => binding);
    const disconnect = vi.fn(() => null);
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_test", environment: null, params: null },
      {
        interfaceLanguage: "ru",
        rpc: {
          profiles: () => [{ id: profileId, label: "Private A", ready: true }],
          desktops: () => [{ target: manualTarget, label: "Laptop window" }],
          status: () => {
            if (inspectionFails) throw new Error("Browser control expired.");
            return { binding, inspection: null, recovery: null };
          },
          connect,
          disconnect,
        },
      },
    );
    const reconnect = await slot.findByRole("button", {
      name: "Подключить снова",
    });
    expect(reconnect.hasAttribute("disabled")).toBe(false);
    expect(slot.getByLabelText("Окно AI IDE").hasAttribute("disabled")).toBe(
      true,
    );
    inspectionFails = true;
    fireEvent.click(slot.getByRole("button", { name: "Обновить статус" }));
    await slot.findByText("Browser control expired.");
    expect(reconnect.hasAttribute("disabled")).toBe(false);
    inspectionFails = false;
    fireEvent.click(reconnect);
    await waitFor(() =>
      expect(connect).toHaveBeenCalledExactlyOnceWith({
        threadId: "thr_test",
        target: manualTarget,
        profileId,
      }),
    );
    await waitFor(() => expect(slot.queryByRole("alert")).toBeNull());
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("connects only on an explicit action for the current thread and distinguishes page readiness from authentication", async () => {
    let connected = false;
    const connect = vi.fn(() => {
      connected = true;
      return binding;
    });
    const disconnect = vi.fn(() => {
      connected = false;
      return null;
    });
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_test", environment: null, params: null },
      {
        interfaceLanguage: "ru",
        rpc: {
          profiles: () => [{ id: profileId, label: "Private A", ready: true }],
          desktops: () => [{ target: manualTarget, label: "Laptop window" }],
          status: () => ({
            binding: connected ? binding : null,
            recovery: null,
            inspection: connected
              ? {
                  status: "ready",
                  hint: "Website detected",
                  url: "https://chat.deepseek.com/",
                }
              : null,
          }),
          connect,
          disconnect,
        },
      },
    );
    await slot.findByRole("option", { name: "Laptop window" });
    expect(connect).not.toHaveBeenCalled();
    const open = slot.getByRole("button", {
      name: "Открыть браузер и подключить",
    });
    expect(open.hasAttribute("disabled")).toBe(true);
    fireEvent.change(slot.getByLabelText("Окно AI IDE"), {
      target: { value: JSON.stringify(manualTarget) },
    });
    fireEvent.change(slot.getByLabelText("Приватный WEB-профиль"), {
      target: { value: profileId },
    });
    fireEvent.click(open);
    await slot.findByText("Website detected");
    expect(connect).toHaveBeenCalledExactlyOnceWith({
      threadId: "thr_test",
      target: manualTarget,
      profileId,
    });
    expect(slot.getByRole("status").textContent).toContain(
      "Это ещё не подтверждает авторизацию.",
    );
    expect(
      slot.getByText(/Это не проверка авторизации, активной модели или квоты/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        slot
          .getByRole("button", { name: "Освободить подключение браузера" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(
      slot.getByRole("button", { name: "Освободить подключение браузера" }),
    );
    await waitFor(() =>
      expect(slot.getByRole("status").textContent).toContain(
        "Модели и аккаунты",
      ),
    );
    expect(disconnect).toHaveBeenCalledExactlyOnceWith({
      expectedRouteBindingId: binding.routeBindingId,
      threadId: "thr_test",
    });
  });
});

describe("workspace action approval", () => {
  it.each([true, false])(
    "requires an explicit decision and submits approved=%s",
    async (approved) => {
      const submit = vi.fn(async (_value: unknown) => undefined);
      const slot = renderSlot(app.pendingInteractions[0]!, {
        interaction: {
          id: "request_1",
          threadId: "thr_test",
          title: "Approve",
          createdAt: 0,
          expiresAt: null,
          payload: {
            actions: [
              { id: "run_1", kind: "command", command: "git status --short" },
              {
                id: "write_1",
                kind: "write",
                path: "notes.txt",
                content: `${"x".repeat(4_000)}visible after 4000`,
              },
            ],
          },
        },
        submit,
        cancel: async () => undefined,
      });
      expect(submit).not.toHaveBeenCalled();
      expect(
        slot.getByText(
          /local account permissions, without an additional sandbox/,
        ),
      ).toBeTruthy();
      expect(slot.getByText(/git status --short/).textContent).toContain(
        "git status --short",
      );
      fireEvent.click(slot.getByText("File contents"));
      expect(slot.getByText(/visible after 4000/).textContent).toContain(
        "visible after 4000",
      );
      fireEvent.click(
        slot.getByRole("button", {
          name: approved ? "Approve actions" : "Deny",
        }),
      );
      await waitFor(() =>
        expect(submit).toHaveBeenCalledExactlyOnceWith({ approved }),
      );
    },
  );
  it("offers only cancellation when an approval payload is invalid", async () => {
    const cancel = vi.fn(async () => undefined);
    const submit = vi.fn(async (_value: unknown) => undefined);
    const slot = renderSlot(
      app.pendingInteractions[0]!,
      {
        interaction: {
          id: "request_invalid",
          threadId: "thr_test",
          title: "Approve",
          createdAt: 0,
          expiresAt: null,
          payload: { actions: [{ kind: "command", command: "echo unsafe" }] },
        },
        submit,
        cancel,
      },
      { interfaceLanguage: "ru" },
    );
    expect(
      slot.queryByRole("button", { name: "Подтвердить действия" }),
    ).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    expect(submit).not.toHaveBeenCalled();
  });
});

describe("explicit frozen manual route recovery", () => {
  it("does not silently retarget a selected window when refreshing returns a newer generation", async () => {
    let generation = manualTarget.generation;
    let connected = false;
    const connect = vi.fn(() => {
      connected = true;
      return { ...binding, generation };
    });
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_test", environment: null, params: null },
      {
        interfaceLanguage: "ru",
        rpc: {
          profiles: () => [{ id: profileId, label: "Private A", ready: true }],
          desktops: () => [
            {
              target: { ...manualTarget, generation },
              label: "Selected window",
            },
          ],
          status: () => ({
            binding: connected ? { ...binding, generation } : null,
            inspection: null,
            recovery: null,
          }),
          connect,
          disconnect: vi.fn(() => null),
        },
      },
    );
    await slot.findByRole("option", { name: "Selected window" });
    fireEvent.change(slot.getByLabelText("Окно AI IDE"), {
      target: { value: JSON.stringify(manualTarget) },
    });
    fireEvent.change(slot.getByLabelText("Приватный WEB-профиль"), {
      target: { value: profileId },
    });
    const open = slot.getByRole("button", {
      name: "Открыть браузер и подключить",
    });
    expect(open.hasAttribute("disabled")).toBe(false);
    generation = "new-generation";
    fireEvent.click(slot.getByRole("button", { name: "Обновить статус" }));
    await waitFor(() => expect(open.hasAttribute("disabled")).toBe(true));
    fireEvent.click(open);
    expect(connect).not.toHaveBeenCalled();
    const nextTarget = { ...manualTarget, generation };
    fireEvent.change(slot.getByLabelText("Окно AI IDE"), {
      target: { value: JSON.stringify(nextTarget) },
    });
    fireEvent.change(slot.getByLabelText("Приватный WEB-профиль"), {
      target: { value: profileId },
    });
    fireEvent.click(open);
    await waitFor(() =>
      expect(connect).toHaveBeenCalledExactlyOnceWith({
        threadId: "thr_test",
        target: nextTarget,
        profileId,
      }),
    );
  });
  it("preserves shared-session recovery and requires explicit disconnection before a private route", async () => {
    const connect = vi.fn(),
      disconnect = vi.fn(() => null);
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_test", environment: null, params: null },
      {
        interfaceLanguage: "ru",
        rpc: {
          profiles: () => [{ id: profileId, label: "Private A", ready: true }],
          desktops: () => [{ target: manualTarget, label: "Original window" }],
          status: () => ({
            binding: null,
            inspection: null,
            recovery: {
              target: manualTarget,
              reason: "legacy_manual_reconnect",
            },
          }),
          connect,
          disconnect,
        },
      },
    );
    await slot.findByText(/Прежнее подключение с общей сессией сохранено/);
    expect(
      slot
        .getByRole("button", { name: "Подключить снова" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(connect).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    fireEvent.click(
      slot.getByRole("button", { name: "Освободить подключение браузера" }),
    );
    await waitFor(() =>
      expect(disconnect).toHaveBeenCalledExactlyOnceWith({
        threadId: "thr_test",
      }),
    );
  });
  it("does not choose or delete a target for an unsupported saved binding", async () => {
    const connect = vi.fn();
    const disconnect = vi.fn();
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_test", environment: null, params: null },
      {
        interfaceLanguage: "ru",
        rpc: {
          profiles: () => [{ id: profileId, label: "Private A", ready: true }],
          desktops: () => [{ target: manualTarget, label: "Available window" }],
          status: () => ({
            binding: null,
            inspection: null,
            recovery: { target: null, reason: "unsupported_binding" },
          }),
          connect,
          disconnect,
        },
      },
    );
    await slot.findByText(/неподдерживаемый формат/);
    expect(slot.getByLabelText("Окно AI IDE").hasAttribute("disabled")).toBe(
      true,
    );
    expect(
      slot
        .getByRole("button", { name: "Подключить снова" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      slot
        .getByRole("button", { name: "Освободить подключение браузера" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(connect).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
  });
});
