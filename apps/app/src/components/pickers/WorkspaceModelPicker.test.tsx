// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { ModelReasoningPicker } from "./ModelReasoningPicker";
import { ModelReasoningMenu } from "./ModelReasoningMenuSplit";
import { WorkspaceModelControl } from "./WorkspaceModelControl";
import { OptionPicker } from "./OptionPicker";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    system: {
      executionOptions: vi.fn(() => new Promise<never>(() => undefined)),
    },
  },
}));
vi.mock("@/components/sidebar/sidebarNavigationProvider", () => ({
  useResolvedSidebarNavigation: () => ({ kind: "missing" }),
}));
vi.mock("@/lib/interface-language", async (original) => ({
  ...(await original<typeof import("@/lib/interface-language")>()),
  useInterfaceTranslation: () => ({ language: "ru", t: (v: string) => v }),
}));
afterEach(cleanup);
await ModelReasoningMenu.preload();

function show(locked = false, compact = false) {
  const changeModel = vi.fn(),
    changeProvider = vi.fn(),
    changeReasoning = vi.fn(),
    changeAccount = vi.fn();
  const { wrapper } = createQueryClientTestHarness();
  render(
    <MemoryRouter>
      <CompactViewportOverrideProvider isCompactViewport={compact}>
        <WorkspaceModelControl
          accountControl={
            <OptionPicker
              label="Account"
              value="binding:work"
              options={[
                { value: "binding:work", label: "Рабочий аккаунт" },
                { value: "binding:backup", label: "Резервный аккаунт" },
              ]}
              onChange={changeAccount}
            />
          }
        >
          <ModelReasoningPicker
            providerOptions={[
              { value: "codex", label: "Codex", brandPrefix: "GPT-" },
              { value: "deepseek-web", label: "DeepSeek Web (experimental)" },
            ]}
            selectedProviderId="codex"
            onSelectedProviderChange={locked ? undefined : changeProvider}
            hasMultipleProviders
            modelValue="gpt-6.1-sol"
            modelOptions={[
              { value: "gpt-6.1-sol", label: "GPT-6.1-Sol" },
              { value: "gpt-6.2-sol", label: "GPT-6.2-Sol" },
            ]}
            onModelChange={changeModel}
            reasoningValue="high"
            reasoningOptions={[
              { value: "medium", label: "Medium" },
              { value: "high", label: "High" },
              { value: "ultra", label: "Ultra" },
            ]}
            reasoningIsLoading={false}
            onReasoningChange={changeReasoning}
            serviceTierValue={undefined}
            serviceTierOptions={[]}
            onServiceTierChange={() => {}}
          />
        </WorkspaceModelControl>
      </CompactViewportOverrideProvider>
    </MemoryRouter>,
    { wrapper },
  );
  return { changeModel, changeProvider, changeReasoning, changeAccount };
}
const open = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "Provider, model and reasoning" }),
  );

it("returns focus to the workspace model trigger after dismissing the compact drawer", async () => {
  show(false, true);
  const trigger = screen.getByRole("button", { name: "Provider, model and reasoning" });
  fireEvent.click(trigger);
  const search = await screen.findByRole("combobox", { name: "Найти модель" });
  search.focus();
  fireEvent.keyDown(search, { key: "Escape" });
  await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

it("retains one native account control and keyboard model selection through the workspace popover", async () => {
  const { changeModel, changeReasoning, changeAccount } = show();
  expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
  open();
  const account = await screen.findByRole("button", { name: "Account" });
  const search = await screen.findByRole("combobox", { name: "Найти модель" });
  await waitFor(() =>
    expect(account.closest("[data-workspace-picker-account]")).not.toBeNull(),
  );
  expect(screen.getAllByRole("button", { name: "Account" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "DeepSeek Web" })).toHaveLength(
    1,
  );
  for (const [label, id] of [
    ["Claude Web", "claude-web"],
    ["Kimi Web", "kimi-web"],
    ["Qwen Web", "qwen-web"],
  ]) {
    expect(
      screen
        .getByRole("link", { name: label + " — настройки подключения" })
        .getAttribute("href"),
    ).toBe(`/workspace/models?provider=${id}&connect=web&webProvider=${id}`);
  }
  fireEvent.change(search, { target: { value: "6.2" } });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(changeModel).toHaveBeenLastCalledWith("gpt-6.2-sol");
  fireEvent.click(screen.getByRole("radio", { name: "Средняя" }));
  expect(changeReasoning).toHaveBeenLastCalledWith("medium");
  expect(screen.getByRole("radio", { name: "Ультра" })).toBeDefined();
  fireEvent.keyDown(search, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Account" })).toBeNull(),
  );
  expect(account.isConnected).toBe(false);
  open();
  expect(await screen.findByRole("button", { name: "Account" })).toBe(account);
  expect(changeAccount).not.toHaveBeenCalled();
});
it("keeps unavailable provider changes disabled in the redesigned tabs", async () => {
  const { changeProvider } = show(true);
  open();
  const provider = await screen.findByRole<HTMLButtonElement>("button", {
    name: "DeepSeek Web",
  });
  expect(provider.disabled).toBe(true);
  fireEvent.click(provider);
  expect(changeProvider).not.toHaveBeenCalled();
});
it("returns the current account to its owner while previewing another provider", async () => {
  const { changeProvider, changeAccount } = show();
  expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
  open();
  const account = await screen.findByRole("button", { name: "Account" });
  await waitFor(() =>
    expect(account.closest("[data-workspace-picker-account]")).not.toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "DeepSeek Web" }));
  expect(changeProvider).toHaveBeenLastCalledWith("deepseek-web");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Account" })).toBeNull(),
  );
  expect(document.querySelector("[data-workspace-picker-account]")).toBeNull();
  expect(account.isConnected).toBe(false);
  expect(changeAccount).not.toHaveBeenCalled();
});
it("keeps the native account menu usable inside the model picker", async () => {
  const { changeAccount } = show();
  open();
  const account = await screen.findByRole("button", { name: "Account" });
  await waitFor(() =>
    expect(account.closest("[data-workspace-picker-account]")).not.toBeNull(),
  );
  fireEvent.pointerDown(account, {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  const option = await screen.findByRole("menuitem", {
    name: "Резервный аккаунт",
  });
  expect(
    document.querySelector("[data-workspace-model-picker]"),
  ).not.toBeNull();
  fireEvent.click(option);
  expect(changeAccount).toHaveBeenLastCalledWith("binding:backup");
  expect(screen.getAllByRole("button", { name: "Account" })).toHaveLength(1);
});
