// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceModels } from "./WorkspaceModels";
const state = vi.hoisted(() => ({ refreshFailed: false }));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({
    isError: state.refreshFailed,
    isRefetchError: state.refreshFailed,
    data: [
      { id: "codex", displayName: "Codex" },
      { id: "acp-antigravity-acp", displayName: "Google Antigravity" },
      {
        id: "acp-agy-isolated-personal",
        displayName: "Antigravity · personal",
      },
      { id: "acp-agy-isolated-work", displayName: "Antigravity · work" },
      { id: "claude-code", displayName: "Claude Code" },
    ],
  }),
  useSystemProviderCatalog: () => ({
    data: [
      {
        id: "claude-code",
        pluginId: "provider-claude-code",
        pluginEnabled: true,
        enabled: true,
      },
    ],
  }),
  useSystemConfig: () => ({}),
}));
vi.mock("@/hooks/mutations/settings-mutations", () => ({
  useUpdateGeneralSettings: () => ({}),
}));
vi.mock("@/hooks/queries/provider-account-queries", () => ({
  useProviderAccountRegistry: () => ({}),
}));
vi.mock("@/components/settings/ProviderAccountsSettings", () => ({
  ProviderAccountsSettings: () => null,
}));
vi.mock("@/components/settings/ProvidersSettingsSection", () => ({
  ProvidersSettingsSection: () => null,
}));
vi.mock("@/components/settings/WebConnectionsSettings", () => ({
  WebConnectionsSettings: () => null,
}));
vi.mock("./WorkspaceProviderIcon", () => ({
  WorkspaceProviderIcon: () => null,
}));
afterEach(() => {
  cleanup();
  state.refreshFailed = false;
  sessionStorage.clear();
});
it("remembers a provider on return but respects an explicit destination", () => {
  const show = (url = "/workspace/models") =>
    render(
      <MemoryRouter initialEntries={[url]}>
        <WorkspaceModels ru />
      </MemoryRouter>,
    );
  const first = show();
  fireEvent.click(screen.getByText("Claude Code"));
  first.unmount();
  const second = show();
  expect(screen.getByRole("heading", { name: "Claude Code" })).toBeTruthy();
  second.unmount();
  show("/workspace/models?provider=codex");
  expect(screen.getByRole("heading", { name: "Codex" })).toBeTruthy();
});

it("links the selected connection to its own plugin settings", () => {
  render(
    <MemoryRouter initialEntries={["/workspace/models?provider=claude-code"]}>
      <WorkspaceModels ru />
    </MemoryRouter>,
  );
  expect(
    screen
      .getByRole("link", { name: "Настройки плагина" })
      .getAttribute("href"),
  ).toBe("/settings/plugins/provider-claude-code");
  fireEvent.click(screen.getByText("Codex"));
  expect(screen.queryByRole("link", { name: "Настройки плагина" })).toBeNull();
});

it("keeps one Antigravity connection and reopens its selected profile", () => {
  const show = () =>
    render(
      <MemoryRouter initialEntries={["/workspace/models"]}>
        <WorkspaceModels ru />
      </MemoryRouter>,
    );
  const first = show();
  fireEvent.click(screen.getByText("Antigravity"));
  fireEvent.click(screen.getByRole("button", { name: "work" }));
  expect(
    screen.getByRole("heading", { name: "Antigravity · work" }),
  ).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Antigravity/ })).toHaveLength(
    1,
  );
  first.unmount();
  show();
  expect(
    screen.getByRole("button", { name: "work" }).getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "personal" }));
  expect(
    screen.getByRole("heading", { name: "Antigravity · personal" }),
  ).toBeTruthy();
});

it("keeps the selected provider visible on a background error", () => {
  state.refreshFailed = true;
  render(
    <MemoryRouter initialEntries={["/workspace/models?provider=claude-code"]}>
      <WorkspaceModels ru />
    </MemoryRouter>,
  );
  expect(screen.getByRole("alert").textContent).toContain(
    "Показаны последние данные",
  );
  expect(screen.getByRole("heading", { name: "Claude Code" })).toBeTruthy();
});

it("remembers a family's last account after browsing another provider, without overriding a direct link", () => {
  const show = (url = "/workspace/models") =>
    render(
      <MemoryRouter initialEntries={[url]}>
        <WorkspaceModels ru />
      </MemoryRouter>,
    );
  const first = show();
  fireEvent.click(screen.getByText("Antigravity"));
  fireEvent.click(screen.getByRole("button", { name: "work" }));
  fireEvent.click(screen.getByText("Codex"));
  fireEvent.click(screen.getByText("Antigravity"));
  expect(
    screen.getByRole("button", { name: "work" }).getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(screen.getByText("Codex"));
  first.unmount();
  const second = show();
  expect(screen.getByRole("heading", { name: "Codex" })).toBeTruthy();
  fireEvent.click(screen.getByText("Antigravity"));
  expect(
    screen.getByRole("heading", { name: "Antigravity · work" }),
  ).toBeTruthy();
  second.unmount();
  show("/workspace/models?provider=acp-antigravity-acp");
  expect(
    screen
      .getByRole("button", { name: "Текущий CLI" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(screen.getByText("Codex"));
  fireEvent.click(screen.getByText("Antigravity"));
  expect(
    screen
      .getByRole("button", { name: "Текущий CLI" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
});
