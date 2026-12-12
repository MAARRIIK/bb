// @vitest-environment jsdom
import {
  act,
  renderHook,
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
import {
  codexAutoUiEnabled,
  useCodexAuto,
  saveChatAuto,
} from "./codex-auto-control";
import { AutoDecisionDetails } from "./AutoDecisionDetails";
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

function show(
  locked = false,
  compact = false,
  profile = "",
  existingThread = false,
  autoControl?: import("./codex-auto-control").CodexAutoControl,
) {
  const changeModel = vi.fn(),
    changeProvider = vi.fn(),
    changeReasoning = vi.fn(),
    changeAgentOption = vi.fn(),
    changeAccount = vi.fn();
  const { wrapper } = createQueryClientTestHarness();
  render(
    <MemoryRouter>
      <CompactViewportOverrideProvider isCompactViewport={compact}>
        <WorkspaceModelControl
          existingThread={existingThread}
          accountControl={
            profile === "claude-code" || existingThread ? null : (
              <OptionPicker
                label="Account"
                value="binding:work"
                options={[
                  { value: "binding:work", label: "Рабочий аккаунт" },
                  { value: "binding:backup", label: "Резервный аккаунт" },
                ]}
                onChange={changeAccount}
              />
            )
          }
        >
          <ModelReasoningPicker
            autoControl={autoControl}
            providerOptions={[
              { value: "codex", label: "Codex", brandPrefix: "GPT-" },
              { value: "claude-code", label: "Claude Code" },
              ...(profile
                ? [
                    {
                      value: "acp-antigravity-acp",
                      label: "Google Antigravity",
                    },
                    {
                      value: "acp-agy-isolated-personal",
                      label: "Antigravity · personal",
                    },
                    {
                      value: "acp-agy-isolated-work",
                      label: "Antigravity · work",
                    },
                  ]
                : []),
              { value: "deepseek-web", label: "DeepSeek Web (experimental)" },
            ]}
            agentSections={
              profile === "claude-code"
                ? [
                    {
                      id: "claudeLocalProfile",
                      label: "Claude Code · CLI",
                      category: null,
                      description: null,
                      appliesOnNextTurn: false,
                      selectedLabel: "work",
                      items: ["default", "work", "second"].map((value) => ({
                        value,
                        label: value,
                        key: value,
                        description: null,
                        selected: value === "work",
                      })),
                    },
                  ]
                : []
            }
            onAgentOptionChange={changeAgentOption}
            selectedProviderId={profile || "codex"}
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
  return {
    changeModel,
    changeProvider,
    changeReasoning,
    changeAccount,
    changeAgentOption,
  };
}
const open = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "Provider, model and reasoning" }),
  );

it("pauses saved Auto choices without deleting them", () => {
  saveChatAuto("paused", "quality");
  const view = renderHook(() =>
    useCodexAuto("project", "paused", codexAutoUiEnabled),
  );
  expect(view.result.current).toBeUndefined();
  view.unmount();
  expect(localStorage.getItem("bb.auto.v1.chat.paused")).toBe("quality");
  saveChatAuto("paused", undefined);
});

it("keeps project defaults separate from chat and manual choices", () => {
  const draft = renderHook(() => useCodexAuto("project-test", undefined, true));
  act(() => draft.result.current!.setProject("balanced"));
  expect(draft.result.current?.strategy).toBe("balanced");
  act(() => draft.result.current!.choose());
  expect(draft.result.current?.strategy).toBeUndefined();
  act(() => draft.result.current!.resetDraft());
  expect(draft.result.current?.strategy).toBe("balanced");
  const useChat = () => useCodexAuto("project-test", "chat-test", true);
  const active = renderHook(useChat);
  expect(active.result.current?.strategy).toBeUndefined();
  act(() => active.result.current!.choose("quality"));
  active.unmount();
  const reopened = renderHook(useChat);
  expect(reopened.result.current?.strategy).toBe("quality");
  act(() => {
    saveChatAuto("chat-test", undefined);
    draft.result.current!.setProject();
  });
  expect(reopened.result.current?.strategy).toBeUndefined();
});
it("explains the dispatched model and fallback", () => {
  render(
    <AutoDecisionDetails
      threadId="test"
      decision={{
        strategy: "balanced",
        taskClass: "feature",
        policyVersion: 1,
        model: "gpt-6.1-sol",
        reasoningLevel: "medium",
        fallback: true,
      }}
    />,
  );
  fireEvent.click(screen.getByText(/Auto → 6.1 Sol/));
  expect(screen.getByText(/Основная модель или глубина/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "На один запрос" })).toBeTruthy();
});
it("selects Auto and offers three strategies without changing the account", async () => {
  const choose = vi.fn();
  const { changeModel, changeAccount } = show(false, false, "", false, {
    choose,
    resetDraft: vi.fn(),
    project: undefined,
    strategy: undefined,
    setProject: vi.fn(),
  });
  open();
  fireEvent.click(
    await screen.findByRole("button", { name: /Auto Основной агент/ }),
  );
  expect(choose).toHaveBeenCalledWith("balanced");
  fireEvent.click(screen.getByRole("button", { name: "Настройки Auto" }));
  fireEvent.click(
    screen.getByRole("button", { name: /Максимальное качество/ }),
  );
  expect(choose).toHaveBeenCalledWith("quality");
  expect(changeModel).not.toHaveBeenCalled();
  expect(changeAccount).not.toHaveBeenCalled();
});
it("returns focus to the workspace model trigger after dismissing the compact drawer", async () => {
  show(false, true);
  const trigger = screen.getByRole("button", {
    name: "Provider, model and reasoning",
  });
  fireEvent.click(trigger);
  const search = await screen.findByRole("combobox", { name: "Найти модель" });
  search.focus();
  fireEvent.keyDown(search, { key: "Escape" });
  await waitFor(() =>
    expect(trigger.getAttribute("aria-expanded")).toBe("false"),
  );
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

it("keeps a single Antigravity tab and routes the chosen profile to its own provider", async () => {
  const { changeProvider, changeAccount } = show(
    false,
    false,
    "acp-agy-isolated-personal",
  );
  open();
  const tab = await screen.findByRole("button", { name: "Antigravity" });
  expect(tab.getAttribute("aria-pressed")).toBe("true");
  expect(
    screen.queryByRole("button", { name: "Antigravity · work" }),
  ).toBeNull();
  const account = screen.getByRole("button", { name: "Аккаунт" });
  expect(account.textContent).toContain("personal");
  fireEvent.pointerDown(account, {
    button: 0,
    pointerType: "mouse",
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByText("work"));
  expect(changeProvider).toHaveBeenCalledWith("acp-agy-isolated-work");
  expect(changeAccount).not.toHaveBeenCalled();
});
it("does not bypass provider locks through the profile selector", async () => {
  show(true, false, "acp-agy-isolated-work");
  open();
  expect(
    (
      (await screen.findByRole("button", {
        name: "Аккаунт",
      })) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

it("returns to the native Google account without switching another provider", async () => {
  const { changeProvider } = show(false, false, "acp-agy-isolated-work");
  open();
  const trigger = await screen.findByRole("button", { name: "Аккаунт" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  const cli = await screen.findByRole("menuitem", { name: "Текущий CLI" });
  fireEvent.click(cli);
  expect(changeProvider).toHaveBeenCalledExactlyOnceWith("acp-antigravity-acp");
});

it("routes the Claude account through session options without changing provider", async () => {
  const { changeProvider, changeAgentOption } = show(
    false,
    false,
    "claude-code",
  );
  open();
  const trigger = await screen.findByRole("button", { name: "Аккаунт" });
  expect(trigger.textContent).toContain("work");
  expect(screen.queryByText("Claude Code · CLI")).toBeNull();
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "second" }));
  expect(changeAgentOption).toHaveBeenCalledExactlyOnceWith(
    "claudeLocalProfile",
    "second",
  );
  expect(changeProvider).not.toHaveBeenCalled();
});
it("locks the Claude profile during follow-up turns", async () => {
  show(false, false, "claude-code", true);
  open();
  const trigger = await screen.findByRole("button", { name: "Аккаунт" });
  expect(trigger.textContent).toContain("work");
  expect((trigger as HTMLButtonElement).disabled).toBe(true);
});

it("explains the existing chat account restriction and localizes an empty search", async () => {
  const { changeModel, changeAccount } = show(false, false, "", true);
  open();
  const search = await screen.findByRole("combobox", { name: "Найти модель" });
  expect(
    (
      await screen.findByRole("button", { name: "Смена в новом диалоге" })
    ).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.change(search, { target: { value: "zznotamodel" } });
  expect(
    await screen.findByText("Нет моделей. Проверьте фильтр и настройки."),
  ).toBeTruthy();
  expect(changeAccount).not.toHaveBeenCalled();
  expect(changeModel).not.toHaveBeenCalled();
});
