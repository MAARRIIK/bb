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
import { WorkspaceHelperButton } from "./WorkspaceHelperButton";
const prepare = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sdk", () => ({ sdk: { experimental_ideTools: { prepare } } }));
vi.mock("@/lib/interface-language", () => ({
  useInterfaceTranslation: () => ({
    language: "ru",
    t: (value: string) => (value === "Close" ? "Закрыть" : value),
  }),
}));
afterEach(() => {
  cleanup();
  prepare.mockClear();
});
it("opens the native helper without preparing or sending and retains the unsent draft when reopened", async () => {
  render(
    <MemoryRouter>
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <main data-testid="workspace">
          <input aria-label="Task draft" defaultValue="Keep task" />
          <WorkspaceHelperButton />
        </main>
      </CompactViewportOverrideProvider>
    </MemoryRouter>,
  );
  const trigger = screen.getByRole("button", { name: "Помощник IDE" });
  expect(screen.queryByLabelText("Helper question")).toBeNull();
  fireEvent.click(trigger);
  const question = await screen.findByLabelText("Helper question");
  fireEvent.change(question, { target: { value: "Как сменить аккаунт?" } });
  expect(prepare).not.toHaveBeenCalled();
  expect(
    screen.getByTestId("workspace").closest("[inert],[aria-hidden=true]"),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  await waitFor(() =>
    expect(trigger.getAttribute("aria-expanded")).toBe("false"),
  );
  fireEvent.click(trigger);
  expect(await screen.findByLabelText("Helper question")).toBe(question);
  expect(question).toHaveProperty("value", "Как сменить аккаунт?");
  expect(screen.getByLabelText("Task draft")).toHaveProperty(
    "value",
    "Keep task",
  );
  expect(prepare).not.toHaveBeenCalled();
});
