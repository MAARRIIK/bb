// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceModels } from "./WorkspaceModels";
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({
    data: [
      { id: "codex", displayName: "Codex" },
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
