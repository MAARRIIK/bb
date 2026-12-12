// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Link, MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { WorkspaceSettingsFrame } from "./WorkspaceSettingsFrame";

const state = vi.hoisted(() => ({
  workspace: true,
  expanded: false,
  settingsMount: vi.fn(),
}));
vi.mock("@/components/ui/sidebar.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/sidebar.js")>()),
  useSidebar: () => ({ open: state.expanded, isCompactViewport: false }),
}));
vi.mock("@/components/sidebar/sidebarNavigationProvider", () => ({
  useResolvedSidebarNavigation: () =>
    state.workspace
      ? { kind: "plugin", slot: { pluginId: "tailgrids-ide" } }
      : { kind: "missing" },
}));
vi.mock("@/components/settings/settings-nav", () => ({
  useSettingsNavState: () => ({
    activePluginId: null,
    activeSection: "general",
    pluginEntries: [],
    sections: [{ id: "general", label: "General" }],
  }),
}));
vi.mock("@/components/settings/SettingsSidebar", () => ({
  SettingsSidebar: () => {
    state.settingsMount();
    return <Link to="/settings/appearance">Appearance section</Link>;
  },
}));
afterEach(() => {
  cleanup();
  state.workspace = true;
  state.expanded = false;
  state.settingsMount.mockClear();
});
function Probe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="route">{location.pathname}</span>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
    </>
  );
}

it.each(["/settings", "/settings/appearance"])(
  "retains the native setting and closes navigation across same-section/history changes from %s",
  async (initial) => {
    const change = vi.fn();
    render(
      <MemoryRouter initialEntries={[initial]}>
        <Probe />
        <WorkspaceSettingsFrame>
          <button type="button" onClick={change}>
            Native setting
          </button>
        </WorkspaceSettingsFrame>
      </MemoryRouter>,
    );
    const setting = screen.getByRole("button", { name: "Native setting" });
    expect(state.settingsMount).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", {
        name: /Sections and search|Разделы и поиск/,
      }),
    );
    const section = await screen.findByRole("link", {
      name: "Appearance section",
    });
    expect(
      document
        .querySelector("[data-workspace-settings]")
        ?.closest("[inert],[aria-hidden=true]"),
    ).toBeNull();
    fireEvent.click(section);
    await waitFor(() =>
      expect(screen.getByTestId("route").textContent).toBe(
        "/settings/appearance",
      ),
    );
    expect(
      document.querySelector('[role="dialog"][data-state="open"]'),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Native setting" })).toBe(
      setting,
    );
    fireEvent.click(setting);
    expect(change).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect(screen.getByTestId("route").textContent).toBe(initial),
    );
    expect(
      document.querySelector('[role="dialog"][data-state="open"]'),
    ).toBeNull();
  },
);
it("preserves the regular settings shell when workspace navigation is not selected", () => {
  state.workspace = false;
  render(
    <MemoryRouter>
      <WorkspaceSettingsFrame>
        <button type="button">Native setting</button>
      </WorkspaceSettingsFrame>
    </MemoryRouter>,
  );
  expect(document.querySelector("[data-workspace-settings]")).toBeNull();
  expect(
    screen.queryByRole("button", {
      name: /Sections and search|Разделы и поиск/,
    }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Native setting" })).toBeTruthy();
  expect(state.settingsMount).not.toHaveBeenCalled();
});

it("does not duplicate the desktop settings navigation in the page", () => {
  state.expanded = true;
  render(
    <MemoryRouter>
      <WorkspaceSettingsFrame>Settings content</WorkspaceSettingsFrame>
    </MemoryRouter>,
  );
  expect(screen.getByText("Settings content")).toBeTruthy();
  expect(
    screen.queryByRole("button", {
      name: /Sections and search|Разделы и поиск/,
    }),
  ).toBeNull();
  expect(state.settingsMount).not.toHaveBeenCalled();
});
