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

describe("coding suggestions", () => {
  it("appends an editable prompt while preserving text, mentions and attachments without sending", () => {
    const mention = {
      kind: "thread" as const,
      from: 0,
      to: 10,
      threadId: "t1",
      label: "Existing thread",
    };
    const attachment = {
      type: "localFile" as const,
      path: "uploads/example.txt",
      name: "example.txt",
      sourceProjectId: "p1",
    };
    const view = renderSlot(
      welcome!,
      { projectId: "p1" },
      {
        interfaceLanguage: "ru",
        sidebarThreads: { projects: [PROJECT] },
        composer: {
          scope: { kind: "new-thread", projectId: "p1" },
          text: "@thread:t1 Существующий текст",
          mentions: [mention],
          attachments: [attachment],
        },
      },
    );

    fireEvent.click(screen.getByRole("button", { name: "Сделать ревью" }));

    expect(view.inspection.composer.text).toMatch(
      /^@thread:t1 Существующий текст/,
    );
    expect(view.inspection.composer.text).toContain(
      "Проведи ревью текущих изменений",
    );
    expect(view.inspection.composer.draft.mentions).toEqual([mention]);
    expect(view.inspection.composer.draft.attachments).toEqual([attachment]);
    expect(view.inspection.composer.submits).toEqual([]);
    expect(view.inspection.composer.focusCount).toBe(1);
  });

  it("follows the interface language and selected project", () => {
    renderSlot(
      welcome!,
      { projectId: "p1" },
      {
        interfaceLanguage: "en",
        sidebarThreads: { projects: [PROJECT] },
        composer: { scope: { kind: "new-thread", projectId: "p1" } },
      },
    );
    expect(
      screen.getByRole("heading", { name: "What should we build?" }),
    ).toBeDefined();
    expect(screen.getByText("Project: App")).toBeDefined();
    expect(screen.getByRole("button", { name: "Write tests" })).toBeDefined();
  });

  it("does not modify a submitting draft or expose new-thread suggestions in a thread", () => {
    const view = renderSlot(
      welcome!,
      { projectId: "p1" },
      {
        composer: {
          scope: { kind: "new-thread", projectId: "p1" },
          isSubmitting: true,
          text: "Keep this",
        },
      },
    );
    const button = screen.getByRole("button", { name: "Explore code" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(view.inspection.composer.text).toBe("Keep this");
    view.lifecycle.unmount();
    renderSlot(
      welcome!,
      { projectId: "p1" },
      {
        composer: {
          scope: { kind: "thread", threadId: "t1" },
        },
      },
    );
    expect(screen.queryByRole("group", { name: "Start a task" })).toBeNull();
  });
});

describe("workspace navigation", () => {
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
