// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WebConnectionsSettings } from "./WebConnectionsSettings";
const state = vi.hoisted(() => ({
  data: [] as { id: string; status: string }[],
}));
vi.mock("@/hooks/queries/host-queries", () => ({ useHosts: () => state }));
vi.mock("@/lib/interface-language", () => ({
  useResolvedInterfaceLanguage: () => "ru",
}));
vi.mock("@/components/pickers/OptionPicker", () => ({
  OptionPicker: () => null,
}));
vi.mock("@/components/onboarding/WebProviderSetup", () => ({
  WebProviderSetup: ({ hostId }: { hostId: string | null }) => (
    <div>{hostId ?? "none"}</div>
  ),
}));
afterEach(cleanup);
const a = { id: "A", status: "connected" },
  b = { id: "B", status: "connected" };
it("preselects only the single connected machine and never switches during the form", () => {
  state.data = [a, { ...b, status: "offline" }];
  const view = render(<WebConnectionsSettings providerId="kimi-web" />);
  expect(screen.getByText("A")).toBeTruthy();
  state.data = [b];
  view.rerender(<WebConnectionsSettings providerId="kimi-web" />);
  expect(screen.getByText("none")).toBeTruthy();
});
it("keeps a choice explicit with two machines", () => {
  state.data = [a, b];
  render(<WebConnectionsSettings providerId="kimi-web" />);
  expect(screen.getByText("none")).toBeTruthy();
});
it("does not override an explicit destination", () => {
  state.data = [a, { ...b, status: "offline" }];
  render(<WebConnectionsSettings providerId="kimi-web" initialHostId="B" />);
  expect(screen.getByText("B")).toBeTruthy();
});
