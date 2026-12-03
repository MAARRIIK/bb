// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CustomInstructionsWelcome } from "./CustomInstructionsWelcome";

const mocks = vi.hoisted(() => ({
  version: "0.51.5",
  completed: true,
  state: {
    instructions: "Use focused tests.",
    reviewedVersion: null as string | null,
    remindOnUpdate: false,
  },
  rpc: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("@/lib/sdk", () => ({ sdk: { plugins: { callRpc: mocks.rpc } } }));
vi.mock("react-router-dom", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/lib/interface-language", () => ({
  useResolvedInterfaceLanguage: () => "en",
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: {
        onboardingCompletedAt: mocks.completed ? "done" : null,
      },
    },
  }),
  useSystemVersion: () => ({ data: { currentVersion: mocks.version } }),
}));
vi.mock("@/hooks/useDesktopUpdateInfo", () => ({
  useDesktopUpdateInfo: () => ({ desktopInfo: null }),
}));
vi.mock("@bb/shared-ui/responsive-overlay", () => ({
  PersistentResponsiveDrawerShell: ({
    open,
    children,
  }: {
    open: boolean;
    children: React.ReactNode;
  }) => (open ? <section role="dialog">{children}</section> : null),
}));
beforeEach(() => {
  mocks.version = "0.51.5";
  mocks.completed = true;
  mocks.state = {
    instructions: "Use focused tests.",
    reviewedVersion: null,
    remindOnUpdate: false,
  };
  mocks.navigate.mockClear();
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async ({ method, input }) => {
    if (method === "review.get") return { ...mocks.state };
    mocks.state = {
      ...mocks.state,
      reviewedVersion: input.version,
      remindOnUpdate: input.remindOnUpdate,
    };
    return { ...mocks.state };
  });
});
afterEach(cleanup);
function mount() {
  const client = new QueryClient();
  const element = (
    <QueryClientProvider client={client}>
      <CustomInstructionsWelcome />
    </QueryClientProvider>
  );
  const view = render(element);
  return {
    ...view,
    refresh: () =>
      view.rerender(
        <QueryClientProvider client={client}>
          <CustomInstructionsWelcome />
        </QueryClientProvider>,
      ),
  };
}
it("shows the full current instructions once and saves an opt-in update reminder", async () => {
  const view = mount();
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(screen.getByText("Use focused tests.")).toBeTruthy();
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
    false,
  );
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Got it" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(mocks.state).toMatchObject({
    reviewedVersion: "0.51.5",
    remindOnUpdate: true,
  });
  mocks.version = "0.51.6";
  view.refresh();
  expect(await screen.findByRole("dialog")).toBeTruthy();
});
it("does not remind after updates when the user opted out", async () => {
  mocks.state.reviewedVersion = "0.51.4";
  mount();
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalled());
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("does not show again for the same version even with reminders enabled", async () => {
  mocks.state = {
    ...mocks.state,
    reviewedVersion: "0.51.5",
    remindOnUpdate: true,
  };
  mount();
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalled());
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("waits until initial setup completes before fetching instructions", async () => {
  mocks.completed = false;
  const view = mount();
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.completed = true;
  view.refresh();
  expect(await screen.findByRole("dialog")).toBeTruthy();
});
it("keeps the window open if saving the review fails", async () => {
  mocks.rpc.mockImplementation(async ({ method }) => {
    if (method === "review.get") return { ...mocks.state };
    throw new Error("offline");
  });
  mount();
  await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Got it" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("dialog")).toBeTruthy();
});
