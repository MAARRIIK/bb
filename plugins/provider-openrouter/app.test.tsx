// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { makeHostResponse } from "@get-bb/plugin-sdk/testing";

const app = await loadPluginApp(() => import("./app.js"));
afterEach(cleanup);
const key = "sk-or-v1-" + "1".repeat(64);
it("saves through the core secret settings API without machine environment writes or inference", async () => {
  const save = vi.fn(async (_input: unknown) => ({
    ok: true as const,
    schema: {},
    values: { openrouterApiKey: { set: true } },
  }));
  const env = vi.fn();
  const models = vi.fn();
  let configured = false;
  const view = renderSlot(
    app.settingsSections[0]!,
    {},
    {
      interfaceLanguage: "ru",
      sdk: {
        hosts: {
          list: async () => [
            makeHostResponse({ id: "machine", name: "Laptop" }),
          ],
        },
        plugins: {
          updateSettings: async (input) => {
            configured = true;
            return save(input);
          },
        },
        system: { setMachineEnvironmentVariable: env },
        providers: { models },
      },
      rpc: {
        "openrouter.status": () => ({
          configured,
          hostId: configured ? "machine" : "",
        }),
      },
    },
  );
  await view.findByRole("option", { name: "Laptop" });
  fireEvent.change(view.getByLabelText("Машина выполнения"), {
    target: { value: "machine" },
  });
  fireEvent.change(view.getByLabelText("Ключ API"), { target: { value: key } });
  fireEvent.click(view.getByRole("button", { name: "Сохранить подключение" }));
  await view.findByText(/Подключение сохранено/);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      values: { openrouterApiKey: key, openrouterHostId: "machine" },
    }),
  );
  expect((view.getByLabelText("Ключ API") as HTMLInputElement).value).toBe("");
  expect(env).not.toHaveBeenCalled();
  expect(models).not.toHaveBeenCalled();
  fireEvent.click(
    view.getByRole("button", { name: "Обновить каталог моделей" }),
  );
  await waitFor(() =>
    expect(models).toHaveBeenCalledWith({
      providerId: "openrouter",
      hostId: "machine",
      preferCached: false,
    }),
  );
});
