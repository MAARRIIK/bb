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
  return showWith(wrapper, { ...target, enabled });
}
function showWith(
  wrapper: ReturnType<typeof createQueryClientTestHarness>["wrapper"],
  team: { projectId: string; teamId: string; enabled?: boolean },
) {
  return render(
    <WorkspaceTeamMemory
      team={{ id: team.teamId, projectId: team.projectId }}
      projectName="Active project"
      ru={false}
      enabled={team.enabled ?? true}
    />,
    { wrapper },
  );
}
it("does not read until selected and saves only an explicit edit with its identity and version", async () => {
  const get = vi.mocked(sdk.plugins.callRpc).mockResolvedValue({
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
  const rpc = vi.mocked(sdk.plugins.callRpc).mockResolvedValue({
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

it("discards an unsaved draft on reload and keeps empty memory editable", async () => {
  const rpc = vi.mocked(sdk.plugins.callRpc);
  rpc.mockResolvedValue({ ...target, memory: null });
  show();
  const textbox = await screen.findByRole("textbox");
  expect((textbox as HTMLTextAreaElement).value).toBe("");
  fireEvent.change(textbox, { target: { value: "Temporary draft" } });
  rpc.mockResolvedValue({
    ...target,
    memory: { id: "memory-a", version: 1, details: "Saved context" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Reload saved version" }));
  await screen.findByDisplayValue("Saved context");
  expect(screen.queryByDisplayValue("Temporary draft")).toBeNull();
  expect(rpc).toHaveBeenCalledTimes(2);
});

it("scopes loaded memory to the selected team and reloads that team's value after switching back", async () => {
  const rpc = vi.mocked(sdk.plugins.callRpc);
  rpc.mockImplementation(async (input) => {
    const request = input as {
      input?: { projectId?: string; teamId?: string };
    };
    const teamId = request.input?.teamId;
    return {
      projectId: request.input?.projectId,
      teamId,
      memory:
        teamId === "team-a"
          ? { id: "memory-a", version: 2, details: "Team A context" }
          : { id: "memory-b", version: 5, details: "Team B context" },
    };
  });
  const { wrapper } = createQueryClientTestHarness();
  const view = showWith(wrapper, { ...target });
  await screen.findByDisplayValue("Team A context");
  view.rerender(
    <WorkspaceTeamMemory
      team={{ id: "team-b", projectId: "project-b" }}
      projectName="Other project"
      ru={false}
      enabled
    />,
  );
  await screen.findByDisplayValue("Team B context");
  expect(screen.queryByDisplayValue("Team A context")).toBeNull();
  view.rerender(
    <WorkspaceTeamMemory
      team={{ id: "team-a", projectId: "project-a" }}
      projectName="Active project"
      ru={false}
      enabled
    />,
  );
  await screen.findByDisplayValue("Team A context");
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      input: { projectId: "project-a", teamId: "team-a" },
    }),
  );
  expect(rpc).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      input: { projectId: "project-b", teamId: "team-b" },
    }),
  );
});

it("shows a load error without making the editor writable", async () => {
  vi.mocked(sdk.plugins.callRpc).mockRejectedValue(new Error("Offline"));
  show();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not load memory: Offline",
  );
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(
    true,
  );
  expect(
    (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

it("reopens the saved version after unmounting and keeps server errors visible", async () => {
  const rpc = vi.mocked(sdk.plugins.callRpc);
  rpc
    .mockResolvedValueOnce({ ...target, memory: null })
    .mockResolvedValueOnce({
      ...target,
      memory: { id: "memory-a", version: 1, details: "Saved once" },
    })
    .mockRejectedValueOnce(new Error("Write rejected"));
  const harness = createQueryClientTestHarness();
  const firstView = showWith(harness.wrapper, { ...target });
  await screen.findByRole("textbox");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Saved once" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Saved");
  firstView.unmount();
  showWith(harness.wrapper, { ...target });
  await screen.findByDisplayValue("Saved once");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Retry this edit" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Write rejected",
  );
  expect(screen.getByDisplayValue("Retry this edit")).toBeTruthy();
});

it("keeps local edits if loading the saved version fails", async () => {
  const rpc = vi.mocked(sdk.plugins.callRpc);
  rpc.mockResolvedValue({ ...target, memory: null });
  show();
  const field = await screen.findByRole("textbox");
  fireEvent.change(field, { target: { value: "Local copy" } });
  rpc.mockRejectedValue(new Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "Reload saved version" }));
  await screen.findByRole("alert");
  expect(screen.getByDisplayValue("Local copy")).toBeTruthy();
});
