// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginInstallJob } from "@bb/server-contract";
import { makeInstalledPlugin } from "@/test/fixtures/plugins";
import { PluginInstallJobsHost } from "./PluginInstallJobsHost";

const mocks = vi.hoisted(() => ({
  jobs: [] as PluginInstallJob[],
  setupComplete: true,
  reviewBlocked: false,
  navigate: vi.fn(),
  cancel: vi.fn(),
  action: () => ({ label: "Details", onClick: () => {} }),
}));
vi.mock("./use-custom-instructions-review", () => ({
  useCustomInstructionsReview: () => ({
    blocksOtherOffers: mocks.reviewBlocked,
  }),
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: {
        onboardingCompletedAt: mocks.setupComplete ? "done" : null,
      },
    },
  }),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/lib/interface-language", () => ({
  useResolvedInterfaceLanguage: () => "ru",
}));
vi.mock("@/components/plugin/PluginNotificationDescription", () => ({
  usePluginNotificationAction: () => mocks.action,
}));
vi.mock("@/hooks/queries/plugin-install-job-queries", async (original) => ({
  ...(await original<
    typeof import("@/hooks/queries/plugin-install-job-queries")
  >()),
  usePluginInstallJobs: () => ({ data: mocks.jobs }),
  useCancelPluginInstallJob: () => ({ mutate: mocks.cancel }),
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
vi.mock("@/components/ui/app-toast", () => ({
  appToast: {
    loading: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
  },
}));
const plugin = makeInstalledPlugin({ id: "notes", name: "Notes" });
const base = {
  id: "job-1",
  target: { kind: "catalog", entryId: "notes", marketplace: "bb" },
  displayName: "Notes",
} as const;

beforeEach(() => {
  localStorage.clear();
  mocks.setupComplete = true;
  mocks.reviewBlocked = false;
  mocks.jobs = [];
  mocks.navigate.mockClear();
});
afterEach(cleanup);

function mount() {
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <PluginInstallJobsHost />
    </QueryClientProvider>,
  );
  return {
    ...view,
    publish(jobs: PluginInstallJob[]) {
      mocks.jobs = jobs;
      view.rerender(
        <QueryClientProvider client={client}>
          <PluginInstallJobsHost />
        </QueryClientProvider>,
      );
    },
  };
}

it("offers setup after a watched successful installation and only prepares a draft", () => {
  mocks.jobs = [{ ...base, state: "running" }];
  const view = mount();
  expect(screen.queryByRole("dialog")).toBeNull();
  view.publish([{ ...base, state: "succeeded", plugin }]);
  expect(screen.getByRole("dialog").textContent).toContain("провайдеру");
  expect(mocks.navigate).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Настроить с помощником" }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mocks.navigate).toHaveBeenCalledWith(expect.any(String), {
    state: {
      focusPrompt: true,
      initialPrompt: expect.stringContaining("Секреты не запрашивай в чате"),
    },
  });
});

it("does not offer setup for historical successes or failed installs", () => {
  mocks.jobs = [{ ...base, state: "succeeded", plugin }];
  const view = mount();
  view.publish([{ ...base, id: "job-2", state: "running" }]);
  view.publish([{ ...base, id: "job-2", state: "failed", error: "failed" }]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("can defer until another install without reopening for the same result", () => {
  mocks.jobs = [{ ...base, state: "running" }];
  const view = mount();
  const done: PluginInstallJob = { ...base, state: "succeeded", plugin };
  view.publish([done]);
  fireEvent.click(screen.getByRole("button", { name: "Не сейчас" }));
  view.publish([{ ...done }]);
  expect(screen.queryByRole("dialog")).toBeNull();
  view.publish([{ ...base, id: "job-2", state: "running" }]);
  view.publish([{ ...done, id: "job-2" }]);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});

it("remembers don't offer again across mounts", () => {
  mocks.jobs = [{ ...base, state: "running" }];
  const view = mount();
  view.publish([{ ...base, state: "succeeded", plugin }]);
  fireEvent.click(screen.getByRole("button", { name: "Больше не предлагать" }));
  view.unmount();
  mocks.jobs = [{ ...base, id: "job-2", state: "running" }];
  const next = mount();
  next.publish([{ ...base, id: "job-2", state: "succeeded", plugin }]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("defers the installation offer until onboarding finishes", () => {
  mocks.setupComplete = false;
  mocks.jobs = [{ ...base, state: "running" }];
  const view = mount();
  const done: PluginInstallJob = { ...base, state: "succeeded", plugin };
  view.publish([done]);
  expect(screen.queryByRole("dialog")).toBeNull();
  mocks.setupComplete = true;
  view.publish([done]);
  expect(screen.getByRole("dialog")).toBeTruthy();
});

it("queues the gateway offer while the instructions review is pending or open", () => {
  mocks.reviewBlocked = true;
  mocks.jobs = [{ ...base, state: "running" }];
  const view = mount();
  const done: PluginInstallJob = { ...base, state: "succeeded", plugin };
  view.publish([done]);
  expect(screen.queryByRole("dialog")).toBeNull();
  mocks.reviewBlocked = false;
  view.publish([done]);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});

it("waits for the installation batch before showing one offer", () => {
  mocks.jobs = [
    { ...base, state: "running" },
    { ...base, id: "job-2", state: "running" },
  ];
  const view = mount();
  const done: PluginInstallJob = { ...base, state: "succeeded", plugin };
  view.publish([done, { ...base, id: "job-2", state: "running" }]);
  expect(screen.queryByRole("dialog")).toBeNull();
  view.publish([done, { ...done, id: "job-2" }]);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});
