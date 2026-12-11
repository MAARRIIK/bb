// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useContext, useLayoutEffect, useRef } from "react";
import { RootComposeHome } from "./RootComposeHome";
import { ComposerMaxHeightContext } from "@/components/promptbox/composer-max-height";
import { TaskContextTarget } from "@/components/promptbox/task-context-target";
import { createPortal } from "react-dom";
import { registerPaneComposerFocus } from "@/lib/pane-composer-focus";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function ComposerRootProbe() {
  const rootRef = useRef<HTMLDivElement>(null);
  const maxHeight = useContext(ComposerMaxHeightContext);
  useLayoutEffect(
    () => registerPaneComposerFocus(rootRef.current!, () => false),
    [],
  );
  return (
    <div
      ref={rootRef}
      data-testid="composer-root"
      data-max-height={maxHeight}
    />
  );
}

function ContextComposerProbe() {
  const target = useContext(TaskContextTarget);
  const context = <button type="button">Choose project</button>;
  return (
    <>
      <input aria-label="Draft" defaultValue="" />
      {target ? createPortal(context, target) : context}
    </>
  );
}

function renderCompactHome() {
  return render(
    <RootComposeHome
      isCompact
      composer={<div data-testid="composer" />}
      compactScrollContent={<div data-testid="recents" />}
      homepageSections={null}
    />,
  );
}

describe("RootComposeHome", () => {
  it("moves tall task context into the compact scroller while preserving the mounted draft", () => {
    const home = (isCompact: boolean) => (
      <RootComposeHome
        isCompact={isCompact}
        composer={<ContextComposerProbe />}
        compactScrollContent={<div />}
        homepageSections={null}
      />
    );
    const view = render(home(false));
    const draft = screen.getByRole("textbox", { name: "Draft" });
    fireEvent.change(draft, { target: { value: "Unsaved task" } });
    view.rerender(home(true));
    expect(screen.getByRole("textbox", { name: "Draft" })).toBe(draft);
    expect((draft as HTMLInputElement).value).toBe("Unsaved task");
    expect(
      screen
        .getByTestId("root-compose-compact-scroll-viewport")
        .contains(screen.getByRole("button", { name: "Choose project" })),
    ).toBe(true);
    expect(
      screen
        .getByTestId("root-compose-compact-composer")
        .contains(screen.getByRole("button", { name: "Choose project" })),
    ).toBe(false);
    view.rerender(home(false));
    expect(screen.getByRole("textbox", { name: "Draft" })).toBe(draft);
    expect(
      screen
        .getByTestId("root-compose-compact-composer")
        .contains(screen.getByRole("button", { name: "Choose project" })),
    ).toBe(true);
  });
  it("keeps the composer above a scroll viewport that runs behind it", () => {
    renderCompactHome();

    const viewport = screen.getByTestId("root-compose-compact-scroll-viewport");
    const composer = screen.getByTestId("root-compose-compact-composer");

    expect(viewport.className).toContain("bottom-0");
    expect(viewport.className).toContain("overflow-y-auto");
    expect(composer.className).toContain("absolute");
    expect(composer.className).toContain("bottom-0");
    expect(composer.className).toContain("z-10");
    expect(composer.contains(screen.getByTestId("composer"))).toBe(true);
    expect(viewport.contains(screen.getByTestId("recents"))).toBe(true);
  });

  it("writes measured geometry directly before the compact home paints", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.dataset.testid === "root-compose-compact-home") return 852;
        if (this.dataset.testid === "root-compose-compact-composer") {
          return 188;
        }
        return 0;
      },
    );

    renderCompactHome();

    const leadingSpacer = screen.getByTestId(
      "root-compose-compact-leading-spacer",
    );
    const bottomSpacer = screen.getByTestId(
      "root-compose-compact-bottom-spacer",
    );
    expect(leadingSpacer.style.height).toBe("314px");
    expect(bottomSpacer.style.height).toBe("188px");
  });

  it("caps the composer so a tall draft keeps it below the app chrome row", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.dataset.testid === "root-compose-compact-home") return 480;
        if (this.dataset.testid === "root-compose-compact-composer") {
          return 682;
        }
        if (this.dataset.testid === "composer-root") return 600;
        return 0;
      },
    );

    render(
      <RootComposeHome
        isCompact
        composer={<ComposerRootProbe />}
        compactScrollContent={<div />}
        homepageSections={null}
      />,
    );

    expect(screen.getByTestId("composer-root").dataset.maxHeight).toBe(
      `${480 - 56 - (682 - 600)}`,
    );
  });

  it("starts the scroll viewport at the app chrome row so rows scroll up through the band", () => {
    renderCompactHome();

    const viewport = screen.getByTestId("root-compose-compact-scroll-viewport");
    const content = screen.getByTestId("root-compose-compact-scroll-content");
    expect(viewport.style.top).toBe("56px");
    expect(content.firstElementChild).toBe(
      screen.getByTestId("root-compose-compact-leading-spacer"),
    );
  });

  it("rests a list that fits on the composer instead of the band top", () => {
    renderCompactHome();

    const content = screen.getByTestId("root-compose-compact-scroll-content");
    expect(content.className).toContain("min-h-full");
    expect(content.className).toContain("justify-end");
    expect(content.lastElementChild).toBe(
      screen.getByTestId("root-compose-compact-bottom-spacer"),
    );
  });

  it("drops the composer fade when nothing scrolls behind it", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(534);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(534);

    renderCompactHome();

    expect(screen.getByTestId("root-compose-compact-fade").hidden).toBe(true);
  });

  it("keeps the composer fade while rows overflow behind it", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(873);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(534);

    renderCompactHome();

    expect(screen.getByTestId("root-compose-compact-fade").hidden).toBe(false);
  });
});
