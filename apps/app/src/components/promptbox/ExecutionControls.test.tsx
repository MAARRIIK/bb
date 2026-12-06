// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  ExecutionControls,
  type ExecutionControlsProps,
} from "./ExecutionControls";
import { ModelReasoningMenu } from "@/components/pickers/ModelReasoningMenuSplit";
import { InterfaceLanguageProvider } from "@/lib/interface-language";

function makeExecutionControlsProps(
  providerOnChange?: (value: string) => void,
): ExecutionControlsProps {
  return {
    provider: {
      options: [
        { value: "codex", label: "Codex" },
        { value: "claude", label: "Claude Code" },
      ],
      selectedId: "codex",
      onChange: providerOnChange,
      hasMultiple: true,
    },
    model: {
      active: null,
      selected: "gpt-5",
      options: [{ value: "gpt-5", label: "GPT-5" }],
      moreOptions: [],
      isLoading: false,
      loadFailed: false,
      loadError: null,
      onChange: vi.fn(),
    },
    reasoning: {
      value: "medium",
      options: [{ value: "medium", label: "Medium" }],
      isLoading: false,
      onChange: vi.fn(),
    },
  };
}

function renderExecutionControls(props: ExecutionControlsProps) {
  const { wrapper } = createQueryClientTestHarness();
  return render(<ExecutionControls {...props} />, { wrapper });
}

await ModelReasoningMenu.preload();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ExecutionControls", () => {
  it("translates the team controls while preserving the configured team name", () => {
    render(
      <InterfaceLanguageProvider preference="ru">
        <ExecutionControls
          {...makeExecutionControlsProps()}
          teamDestination="Review team"
          teamStop={{ onStop: vi.fn(), disabled: false }}
        />
      </InterfaceLanguageProvider>,
    );
    expect(screen.getByText("Команда · Review team")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Остановить запрос команды" })
        .textContent,
    ).toContain("Остановить");
  });
  it("shows the assigned team while omitting native model controls", () => {
    renderExecutionControls({
      ...makeExecutionControlsProps(vi.fn()),
      teamDestination: "Review team",
    });
    expect(screen.getByText("Team · Review team")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Provider, model and reasoning" }),
    ).toBeNull();
  });
  it("stops the team from its destination control while hiding native controls", () => {
    const onStop = vi.fn();
    renderExecutionControls({
      ...makeExecutionControlsProps(vi.fn()),
      teamDestination: "Review team",
      teamStop: { onStop, disabled: false },
    });
    fireEvent.click(screen.getByRole("button", { name: "Stop team request" }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("button", { name: "Provider, model and reasoning" }),
    ).toBeNull();
  });
  it("hides provider tabs when the provider is locked", () => {
    renderExecutionControls(makeExecutionControlsProps());

    fireEvent.click(
      screen.getByRole("button", {
        name: "Provider, model and reasoning",
      }),
    );

    expect(screen.queryByText("Model")).not.toBeNull();
    expect(screen.queryByTitle("Claude Code")).toBeNull();
  });

  it("shows provider tabs when provider changes are allowed", () => {
    renderExecutionControls(makeExecutionControlsProps(vi.fn()));

    fireEvent.click(
      screen.getByRole("button", {
        name: "Provider, model and reasoning",
      }),
    );

    expect(screen.queryByTitle("Claude Code")).not.toBeNull();
  });

  it("keeps showing the known model when model options fail to load", () => {
    const props = makeExecutionControlsProps();
    renderExecutionControls({
      ...props,
      model: {
        ...props.model,
        active: { model: "o4-mini" },
        options: [],
        loadFailed: true,
        loadError: { providerId: "codex", code: "failed", detail: null },
      },
    });

    const trigger = screen.getByRole("button", {
      name: "Provider, model and reasoning",
    });

    expect(trigger.textContent).toContain("o4-mini");
    expect(trigger.textContent).not.toContain("Failed to load models");
  });
});
