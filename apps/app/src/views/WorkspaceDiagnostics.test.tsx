// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { downloadJson } from "@/lib/download-json";
import { WorkspaceDiagnostics } from "./WorkspaceDiagnostics";
const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  read: vi.fn(),
  connected: 1,
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => state.navigate }));
vi.mock("@/lib/download-json", () => ({ downloadJson: vi.fn() }));
vi.mock("@/components/settings/IdeToolsSettings", () => ({
  IdeDiagnostics: () => null,
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({
    isSuccess: true,
    data: [
      { id: "codex", displayName: "Codex", available: true },
      {
        id: "acp-agy-isolated-personal",
        displayName: "Private",
        available: true,
      },
      { id: "acp-agy-isolated-work", displayName: "Work", available: true },
      {
        id: "custom-private",
        displayName: "Private endpoint",
        available: false,
      },
    ],
  }),
}));
vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({
    isSuccess: true,
    data: Array.from({ length: state.connected }, (_, i) => ({
      id: "machine-" + i,
      status: "connected",
    })),
  }),
}));
vi.mock("@/hooks/queries/provider-account-queries", () => ({
  providerAccountRegistryOptions: ({ providerId }: { providerId: string }) => ({
    queryKey: ["registry", providerId],
    queryFn: state.read,
  }),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.connected = 1;
});
function show() {
  const { wrapper } = createQueryClientTestHarness();
  render(<WorkspaceDiagnostics ru />, { wrapper });
}
it("groups isolated profiles, excludes revoked and removed entries and exports only aggregate values", async () => {
  const entry = {
    displayName: "Sensitive name",
    revokedAt: null,
    removedAt: null,
    requiresSignIn: true,
  };
  state.read.mockResolvedValue({
    entries: [entry, { ...entry, removedAt: 1 }, { ...entry, revokedAt: 2 }],
  });
  show();
  await screen.findByText("Профилей в реестре 1 · Требуют входа 1");
  expect(screen.getAllByText("Antigravity")).toHaveLength(1);
  expect(screen.getByText("Изолированных профилей 2")).toBeTruthy();
  await waitFor(() =>
    expect(screen.getByText("Экспортировать").matches(":disabled")).toBe(false),
  );
  fireEvent.click(screen.getByText("Экспортировать"));
  expect(downloadJson).toHaveBeenCalledOnce();
  const report = JSON.stringify(vi.mocked(downloadJson).mock.calls);
  expect(report).not.toMatch(
    /private|Sensitive|machine-|personal|isolated-work/i,
  );
  expect(report).toContain('"registeredProfiles":1');
  expect(report).toContain('"isolatedProfiles":2');
  fireEvent.click(screen.getAllByText("Открыть")[0]!);
  expect(state.navigate).toHaveBeenCalledWith(
    "/workspace/models?provider=codex",
  );
});
it("does not choose a machine on an ambiguous host list", () => {
  state.connected = 2;
  show();
  expect(screen.getByText("Реестр недоступен")).toBeTruthy();
  expect(state.read).not.toHaveBeenCalled();
});
