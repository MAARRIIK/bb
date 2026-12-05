// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { makeHostResponse } from "@get-bb/plugin-sdk/testing";

const app = await loadPluginApp(() => import("../app.js"));
afterEach(cleanup);

it("opens the native terminal without registering a provider or sending a model request", async () => {
  const login = vi.fn(async () => ({ terminalId: "term" }));
  const models = vi.fn();
  const view = renderSlot(
    app.settingsSections.find((section) => section.id === "opencode")!,
    {},
    {
      interfaceLanguage: "ru",
      sdk: {
        hosts: {
          list: async () => [
            makeHostResponse({
              id: "machine",
              name: "Laptop",
              status: "connected",
            }),
          ],
        },
        providers: { models },
      },
      rpc: {
        "opencode.setup": () => ({ nativeLaunch: true }),
        "opencode.login": login,
      },
    },
  );
  await view.findByRole("option", { name: "Laptop" });
  fireEvent.change(view.getByLabelText("Машина OpenCode"), {
    target: { value: "machine" },
  });
  fireEvent.click(view.getByRole("button", { name: "Войти в OpenCode" }));
  await view.findByText(/Открыт терминал входа/);
  expect(login).toHaveBeenCalledWith({ hostId: "machine" });
  await waitFor(() =>
    expect(view.inspection.navigateCalls).toContainEqual({
      method: "experimental_openTerminal",
      options: { terminalId: "term" },
    }),
  );
  expect(models).not.toHaveBeenCalled();
});
