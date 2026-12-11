// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { WorkspaceTeamMemory } from "./WorkspaceTeamMemory";
vi.mock("@/lib/sdk", () => ({ sdk: { plugins: { callRpc: vi.fn() } } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const target = { projectId: "project-a", teamId: "team-a" };
function show(enabled = true) {
  const { wrapper } = createQueryClientTestHarness();
  return render(
    <WorkspaceTeamMemory
      team={{ id: target.teamId, projectId: target.projectId }}
      projectName="Active project"
      ru={false}
      enabled={enabled}
    />,
    { wrapper },
  );
}
it("does not read until selected and saves only an explicit edit with its identity and version", async () => {
  const get = vi
    .mocked(sdk.plugins.callRpc)
    .mockResolvedValue({
      ...target,
      memory: { id: "memory-a", version: 3, details: "Verified context" },
    });
  const view = show(false);
  expect(get).not.toHaveBeenCalled();
  view.rerender(
    <WorkspaceTeamMemory
      team={{ id: target.teamId, projectId: target.projectId }}
      projectName="Active project"
      ru={false}
      enabled
    />,
  );
  await screen.findByDisplayValue("Verified context");
  expect(get).toHaveBeenCalledTimes(1);
  get.mockResolvedValue({
    ...target,
    memory: { id: "memory-a", version: 4, details: "Reviewed edit" },
  });
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Reviewed edit" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Saved");
  expect(get).toHaveBeenLastCalledWith(
    expect.objectContaining({
      method: "experimental_teamMemorySave",
      input: {
        ...target,
        expectedMemoryId: "memory-a",
        expectedVersion: 3,
        details: "Reviewed edit",
        reason: "Saved verified context in the team memory editor",
      },
    }),
  );
});
it("retains an unsaved edit after a version conflict and withholds a foreign response", async () => {
  const rpc = vi
    .mocked(sdk.plugins.callRpc)
    .mockResolvedValue({
      ...target,
      memory: { id: "memory-a", version: 1, details: "Original" },
    });
  const view = show();
  await screen.findByDisplayValue("Original");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "My unsaved edit" },
  });
  rpc.mockRejectedValue(
    new Error("Team memory changed. Reload the saved version before writing."),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByRole("alert");
  expect(screen.getByDisplayValue("My unsaved edit")).toBeTruthy();
  rpc.mockResolvedValue({
    ...target,
    projectId: "project-b",
    memory: { id: "foreign", version: 1, details: "FOREIGN" },
  });
  view.rerender(
    <WorkspaceTeamMemory
      team={{ id: "team-b", projectId: "project-b" }}
      projectName="Other"
      ru={false}
      enabled
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("another team"),
  );
  expect(screen.queryByDisplayValue("FOREIGN")).toBeNull();
  expect(screen.queryByDisplayValue("My unsaved edit")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
  ).toBe(true);
});
