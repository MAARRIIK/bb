// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FreeLlmApiInstallOffer } from "./FreeLlmApiInstallOffer";
import { useCustomInstructionsReview } from "./use-custom-instructions-review";
import { CustomInstructionsWelcome } from "./CustomInstructionsWelcome";

const mocks = vi.hoisted(() => ({
  profileReady: true,
  profileStatus: vi.fn(),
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
vi.mock("@/lib/sdk", () => ({
  BbHttpError: class extends Error {},
  sdk: {
    system: { personalProfileStatus: mocks.profileStatus },
    plugins: { callRpc: mocks.rpc },
  },
}));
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
  mocks.profileReady = true;
  mocks.profileStatus.mockImplementation(async () => ({
    version: "profile-1",
    instructionsReady: mocks.profileReady,
  }));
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
afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
});
function QueuedGatewayOffer() {
  const { blocksOtherOffers } = useCustomInstructionsReview();
  return (
    <FreeLlmApiInstallOffer
      open={!blocksOtherOffers}
      onLater={() => {}}
      onNever={() => {}}
      onSetup={() => {}}
    />
  );
}
function mount(withGateway = false) {
  const client = new QueryClient();
  const element = (
    <QueryClientProvider client={client}>
      <CustomInstructionsWelcome />
      {withGateway ? <QueuedGatewayOffer /> : null}
    </QueryClientProvider>
  );
  const view = render(element);
  return {
    ...view,
    client,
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

it("waits for bundled instructions to apply before fetching and showing the review", async () => {
  mocks.profileReady = false;
  mocks.state.instructions = "";
  const view = mount();
  await waitFor(() => expect(mocks.profileStatus).toHaveBeenCalled());
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  mocks.state.instructions = "New bundled instructions.";
  mocks.profileReady = true;
  await view.client.invalidateQueries({
    queryKey: ["personal-profile-instructions-status"],
  });
  expect(await screen.findByText("New bundled instructions.")).toBeTruthy();
});

it("opens the queued gateway dialog only after the instructions dialog closes", async () => {
  mount(true);
  expect(
    await screen.findByRole("heading", { name: "Custom instructions" }),
  ).toBeTruthy();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.queryByRole("heading", { name: /FreeLLMAPI/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Got it" }));
  expect(
    await screen.findByRole("heading", { name: /FreeLLMAPI/ }),
  ).toBeTruthy();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(
    screen.queryByRole("heading", { name: "Custom instructions" }),
  ).toBeNull();
});

it("finishes profile readiness while the application window is inactive", async () => {
  focusManager.setFocused(false);
  mocks.profileStatus.mockClear();
  mocks.profileReady = false;
  mount();
  await waitFor(() => expect(mocks.profileStatus).toHaveBeenCalledTimes(1));
  mocks.profileReady = true;
  expect(await screen.findByRole("dialog", {}, { timeout: 2500 })).toBeTruthy();
});

it("waits for a fresh quiet period when readiness returns at the same version", async () => {
  mocks.state.reviewedVersion = mocks.version;
  const client = new QueryClient();
  const { result } = renderHook(() => useCustomInstructionsReview(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.blocksOtherOffers).toBe(false));
  mocks.profileReady = false;
  await act(async () => {
    client.setQueryData(["personal-profile-instructions-status"], {
      version: "profile-1",
      instructionsReady: false,
    });
  });
  await waitFor(() => expect(result.current.blocksOtherOffers).toBe(true));
  mocks.profileReady = true;
  await act(async () => {
    client.setQueryData(["personal-profile-instructions-status"], {
      version: "profile-1",
      instructionsReady: true,
    });
  });
  expect(result.current.blocksOtherOffers).toBe(true);
  await waitFor(() => expect(result.current.blocksOtherOffers).toBe(false));
});
