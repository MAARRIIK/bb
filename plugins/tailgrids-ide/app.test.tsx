// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type {
  ExperimentalSidebarNavigationItem,
  ExperimentalSidebarNavigationProps,
  PluginSidebarProject,
} from "@get-bb/plugin-sdk/app";

const app = await loadPluginApp(() => import("./app"));
const welcome = app.homepageSections[0];
const navigation = app.experimentalSidebarNavigations[0];
if (!welcome || !navigation) throw new Error("Workspace slots are missing");

const PROJECT: PluginSidebarProject = {
  id: "p1",
  name: "App",
  isPersonal: false,
  href: "/projects/p1",
  settingsHref: "/settings/projects/p1",
};

function item(
  id: string,
  action: ExperimentalSidebarNavigationItem["action"],
  overrides: Partial<ExperimentalSidebarNavigationItem> = {},
): ExperimentalSidebarNavigationItem {
  return {
    id,
    label: id,
    action,
    icon: { kind: "host", name: "extensions" },
    isDisabled: false,
    isVisible: true,
    isLoading: false,
    pluginId: null,
    shortcut: null,
    badge: null,
    ...overrides,
  };
}

const NAV_PROPS: ExperimentalSidebarNavigationProps = {
  isCompactViewport: false,
  placement: "list",
  experimental_Original: () => null,
};

afterEach(cleanup);

describe("workspace welcome", () => {
  it("uses the selected project and interface language without changing an existing draft", () => {
    const view = renderSlot(
      welcome!,
      { projectId: "p1" },
      {
        interfaceLanguage: "ru",
        sidebarThreads: { projects: [PROJECT] },
        composer: {
          scope: { kind: "new-thread", projectId: "p1" },
          text: "Keep the active draft",
        },
      },
    );
    expect(
      screen.getByRole("heading", { name: "Что будем создавать?" }),
    ).toBeDefined();
    expect(screen.getByText("App / рабочее пространство")).toBeDefined();
    expect(view.inspection.composer.text).toBe("Keep the active draft");
    expect(view.inspection.composer.submits).toEqual([]);
  });
  it("does not render a new-thread welcome inside an active conversation", () => {
    renderSlot(
      welcome!,
      { projectId: "p1" },
      { composer: { scope: { kind: "thread", threadId: "t1" } } },
    );
    expect(screen.queryByRole("heading")).toBeNull();
  });
});

describe("workspace navigation", () => {
  it("keeps Browser on the shared host navigation path", () => {
    const view = renderSlot(navigation!, NAV_PROPS, {
      interfaceLanguage: "ru",
      sidebarNavigation: {
        items: [
          item("__bb__/browser", {
            kind: "experimental_open-workspace",
            page: "browser",
          }),
        ],
      },
    });
    const workspace =
      view.container.querySelector<HTMLDetailsElement>(".tg-workspace");
    if (!workspace) throw new Error("Workspace disclosure is missing");
    expect(workspace.open).toBe(false);
    workspace.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Браузер" }));
    expect(view.inspection.sidebarNavigationCalls).toEqual([
      { method: "activate", itemId: "__bb__/browser", target: "current" },
    ]);
  });

  it("keeps hidden destinations and their warning badges reachable through Tools", () => {
    const view = renderSlot(navigation!, NAV_PROPS, {
      sidebarNavigation: {
        items: [
          item("new", { kind: "new-thread" }),
          item(
            "hidden-search",
            { kind: "search-threads" },
            { isVisible: false },
          ),
          item(
            "Tasks",
            { kind: "open-skills" },
            {
              badge: { count: 3, label: "3 tasks need input", tone: "warning" },
            },
          ),
        ],
      },
    });
    expect(screen.getByRole("button", { name: "New thread" })).toBeDefined();
    const details = view.container.querySelector("details");
    if (!details) throw new Error("Tools disclosure is missing");
    details.open = true;
    expect(
      screen.getByRole("button", { name: "Tasks, 3 tasks need input" }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Search" }), {
      ctrlKey: true,
    });
    expect(view.inspection.sidebarNavigationCalls).toEqual([
      { method: "activate", itemId: "hidden-search", target: "split" },
    ]);
    expect(details.open).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Tasks, 3 tasks need input" }),
    );
    expect(details.open).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Customize navigation" }),
    );
    expect(details.open).toBe(true);
    expect(view.inspection.sidebarNavigationCalls).toEqual([
      { method: "activate", itemId: "hidden-search", target: "split" },
      { method: "activate", itemId: "Tasks", target: "current" },
      { method: "openCustomize" },
    ]);
  });

  it("does not activate disabled or loading destinations", () => {
    const view = renderSlot(navigation!, NAV_PROPS, {
      sidebarNavigation: {
        items: [item("new", { kind: "new-thread" }, { isLoading: true })],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "New thread" }));
    expect(view.inspection.sidebarNavigationCalls).toEqual([]);
  });
});
