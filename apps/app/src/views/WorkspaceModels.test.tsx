// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { WorkspaceModels } from "./WorkspaceModels";
const state = vi.hoisted(() => ({
  refreshFailed: false,
  codex: false,
  listed: false,
  hostId: "host-a",
  connected: true,
}));
vi.mock("@/lib/sdk", () => ({ sdk: { system: { providerStates: vi.fn() } } }));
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
  useProviderAccountRegistry: () =>
    state.codex
      ? {
          isSuccess: true,
          data: {
            providerId: "codex",
            hostId: state.hostId,
            policy: { host: { connected: state.connected, compatible: true } },
            entries: [
              {
                profileKind: "registered",
                removedAt: null,
                revokedAt: null,
                requiresSignIn: false,
              },
              {
                profileKind: "registered",
                removedAt: 1,
                revokedAt: null,
                requiresSignIn: false,
              },
              {
                profileKind: "registered",
                removedAt: null,
                revokedAt: 1,
                requiresSignIn: false,
              },
              {
                profileKind: "registered",
                removedAt: null,
                revokedAt: null,
                requiresSignIn: true,
              },
              ...(state.listed
                ? [
                    {
                      profileKind: "current",
                      removedAt: null,
                      revokedAt: null,
                      requiresSignIn: false,
                    },
                  ]
                : []),
            ],
          },
        }
      : {},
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
  state.codex = false;
  state.listed = false;
  state.hostId = "host-a";
  state.connected = true;
  sessionStorage.clear();
  localStorage.clear();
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

it.each([
  { status: "ready", listed: false, label: "2 профиля" },
  { status: "unknown", listed: false, label: "2 профиля" },
  { status: "ready", listed: true, label: "2 профиля" },
  { status: "unauthenticated", listed: false, label: "1 профиль" },
])(
  "counts the Codex CLI once ($status, listed=$listed) and excludes disconnected profiles",
  ({ status, listed, label }) => {
    state.codex = true;
    state.listed = listed;
    const client = new QueryClient();
    client.setQueryData(["workspace-current-cli", "host-a", "codex"], {
      providers: [{ providerId: "codex", status }],
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/workspace/models?provider=codex"]}>
          <WorkspaceModels ru />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(
      screen.getByRole("button", { name: /^Codex/ }).textContent,
    ).toContain(label);
    client.clear();
  },
);

it("keeps the previous native profile count across launches and scopes sign-out to the selected host", () => {
  state.codex = true;
  function start(hostId: string, status: string, connected = true) {
    state.hostId = hostId;
    state.connected = connected;
    const client = new QueryClient();
    client.setQueryData(["workspace-current-cli", hostId, "codex"], {
      providers: [{ providerId: "codex", status }],
    });
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/workspace/models?provider=codex"]}>
          <WorkspaceModels ru />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const text = screen.getByRole("button", { name: /^Codex/ }).textContent;
    view.unmount();
    client.clear();
    return text;
  }
  expect(start("host-a", "ready")).toContain("2 профиля");
  expect(start("host-b", "unauthenticated")).toContain("1 профиль");
  expect(start("host-a", "unknown", false)).toContain("2 профиля");
  expect(start("host-a", "unknown")).toContain("2 профиля");
  expect(start("host-b", "unknown")).toContain("1 профиль");
  expect(start("host-a", "unauthenticated")).toContain("1 профиль");
  expect(start("host-a", "unknown")).toContain("1 профиль");
});

it("shows both profiles on the first render and checks again after an unknown startup response", async () => {
  state.codex = true;
  const client = new QueryClient();
  const status = vi.mocked(sdk.system.providerStates);
  status.mockReset();
  const response = (value: "unknown" | "ready") => ({
    providers: [
      {
        providerId: "codex",
        displayName: "Codex",
        status: value,
        statusMessage: null,
        accountEmail: null,
        planLabel: null,
        installedVersion: null,
        minimumSupportedVersion: null,
        canInstall: false,
        canUpdate: false,
        loginCommand: null,
        localLoginCommand: null,
        internal_DO_NOT_USE_guidedSignIn: false,
        internal_DO_NOT_USE_setupGuidePlanLabel: null,
      },
    ],
  });
  status
    .mockResolvedValueOnce(response("unknown"))
    .mockResolvedValue(response("ready"));
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/workspace/models?provider=codex"]}>
        <WorkspaceModels ru />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const button = screen.getByRole("button", { name: /^Codex/ });
  expect(button.textContent).toContain("2 профиля");
  await waitFor(() =>
    expect(
      client.getQueryData(["workspace-current-cli", "host-a", "codex"]),
    ).toEqual(response("unknown")),
  );
  expect(button.textContent).toContain("2 профиля");
  await waitFor(
    () =>
      expect(
        client.getQueryData(["workspace-current-cli", "host-a", "codex"]),
      ).toEqual(response("ready")),
    { timeout: 3500 },
  );
  expect(button.textContent).toContain("2 профиля");
  expect(status).toHaveBeenCalledTimes(2);
  view.unmount();
  client.clear();
});
