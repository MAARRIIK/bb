// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { agentTeamDefinitionSchema } from "@bb/domain";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { projectAgentTeamsQueryKey } from "@/hooks/queries/query-keys";
import { WorkspaceTeams } from "./WorkspaceTeams";
vi.mock("@/lib/sdk", () => ({
  sdk: { experimental_agentTeams: { list: vi.fn(), save: vi.fn() } },
}));
vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock("@/lib/plugin-sidebar-hooks", () => ({
  useSidebarThreads: () => ({
    status: "ready",
    threads: [],
    projects: [],
    sections: [],
    experimental_archived: null,
  }),
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({ data: [] }),
}));
vi.mock("@/components/plugin/ProviderIcon", () => ({
  ProviderIcon: () => <span aria-hidden />,
}));
vi.mock("@/components/settings/ProjectTeamCreator", () => ({
  ProjectTeamCreator: () => null,
}));
vi.mock("@/components/settings/ProjectTeamEditor", () => ({
  ProjectTeamEditor: ({
    team,
    initialRoleId,
  }: {
    team: { name: string };
    initialRoleId?: string;
  }) => (
    <div role="dialog">
      {team.name} / {initialRoleId}
    </div>
  ),
}));
const team = agentTeamDefinitionSchema.parse({
  id: "team",
  projectId: "project",
  name: "Review team",
  revision: 3,
  entryRoleId: "lead",
  instructions: { rules: "", revision: 0 },
  limits: { maxConcurrentExecutions: 1, maxTasks: 1, maxDepth: 0 },
  roles: [
    {
      id: "lead",
      name: "Lead",
      kind: "orchestrator",
      providerId: "codex",
      model: "model",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      accountBindingId: null,
      instructions: { systemPrompt: "", rules: "", revision: 0 },
      delegation: {
        enabled: false,
        allowedRoleIds: [],
        maxChildren: 0,
        maxConcurrentChildren: 0,
      },
    },
  ],
  edges: [],
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
function show() {
  const { wrapper } = createQueryClientTestHarness();
  return render(
    <WorkspaceTeams
      projects={[{ id: "project", name: "Project" }]}
      ru={false}
    />,
    { wrapper },
  );
}
it("duplicates through the public save API with a new identity while preserving role and account policy", async () => {
  vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
    teams: [team],
    binding: null,
  });
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue({
    ...team,
    id: "copy",
  });
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Duplicate team" }),
  );
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledOnce(),
  );
  const request = vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0];
  expect(request.expectedRevision).toBeNull();
  expect(request.projectId).toBe("project");
  expect(request.definition.id).not.toBe(team.id);
  expect(request.definition.revision).toBe(1);
  expect(request.definition.roles).toEqual(team.roles);
  expect(request.definition.instructions).toEqual(team.instructions);
});
it("opens the selected builder and targets the actual immutable role when editing its model", async () => {
  vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
    teams: [team],
    binding: null,
  });
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Open builder →" }),
  );
  expect(
    screen
      .getByRole("button", { name: "Prepare run" })
      .hasAttribute("disabled"),
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "model" }));
  expect(screen.getByRole("dialog").textContent).toContain(
    "Review team / lead",
  );
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
});

it("keeps the final pointer position across a remount when pointer events arrive before React renders", async () => {
  vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
    teams: [team],
    binding: null,
  });
  const view = show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Open builder →" }),
  );
  const heading = screen.getByLabelText("Move role Lead");
  heading.setPointerCapture = vi.fn();
  heading.releasePointerCapture = vi.fn();
  const scale = Number(
    heading
      .closest(".workspace-graph-plane")
      ?.getAttribute("style")
      ?.match(/scale\(([^)]+)\)/u)?.[1],
  );
  const pointer = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      clientX: x,
      clientY: y,
      button: 0,
    });
    Object.defineProperty(event, "pointerId", { value: 1 });
    heading.dispatchEvent(event);
  };
  act(() => {
    pointer("pointerdown", 100, 100);
    pointer("pointermove", 125, 115);
    pointer("pointerup", 125, 115);
  });
  expect(Number.parseFloat(heading.closest("article")!.style.left)).toBeCloseTo(
    359 + 25 / scale,
  );
  expect(Number.parseFloat(heading.closest("article")!.style.top)).toBeCloseTo(
    44 + 15 / scale,
  );
  fireEvent.keyDown(heading, { key: "ArrowRight", shiftKey: true });
  const savedLeft = heading.closest("article")!.style.left;
  expect(Number.parseFloat(savedLeft)).toBeCloseTo(379 + 25 / scale);
  view.rerender(
    <WorkspaceTeams
      key="remount"
      projects={[{ id: "project", name: "Project" }]}
      ru={false}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Open builder →" }),
  );
  expect(
    screen.getByLabelText("Move role Lead").closest("article")?.style.left,
  ).toBe(savedLeft);
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
});

it.each([
  { summaries: undefined, total: "—", done: "—", label: "unavailable" },
  { summaries: [], total: "0", done: "0", label: "not started" },
  {
    summaries: [
      { teamId: "other", status: "failed" as const, total: 33, completed: 0 },
      { teamId: team.id, status: "running" as const, total: 5, completed: 3 },
    ],
    total: "5",
    done: "3",
    label: "running",
  },
])(
  "renders scoped counts for $label",
  async ({ summaries, total, done, label }) => {
    vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
      teams: [team],
      binding: null,
      summaries,
    });
    show();
    expect(await screen.findByText("Tasks: " + total)).toBeTruthy();
    expect(screen.getByText("Done: " + done)).toBeTruthy();
    expect(screen.getByText(label)).toBeTruthy();
    expect(sdk.experimental_agentTeams.list).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project", summaries: true }),
    );
  },
);

it("retains the open team tab through a failed reload without enabling edits on stale data", async () => {
  const list = vi.mocked(sdk.experimental_agentTeams.list);
  const loaded = { teams: [team], binding: null };
  list.mockResolvedValue(loaded);
  const { queryClient, wrapper } = createQueryClientTestHarness();
  render(
    <WorkspaceTeams
      projects={[{ id: "project", name: "Project" }]}
      ru={false}
    />,
    { wrapper },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Open builder →" }),
  );
  const key = projectAgentTeamsQueryKey(team.projectId);
  await waitFor(() => expect(queryClient.getQueryData(key)).toEqual(loaded));
  fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
  list.mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: key, exact: true });
  });
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.queryByRole("button", { name: "Builder" })).toBeNull();
  fireEvent.click(retry);
  expect(
    (await screen.findByRole("button", { name: "Tasks" })).getAttribute(
      "aria-current",
    ),
  ).toBe("page");
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
  list.mockResolvedValueOnce({ teams: [], binding: null });
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: key, exact: true });
  });
  expect(
    await screen.findByRole("button", { name: "Back to teams" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

it("saves settings and explicit assignment with both revisions while preserving roles", async () => {
  vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
    teams: [team],
    binding: null,
  });
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Team settings" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), {
    target: { value: "Second" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Team rules" }), {
    target: { value: "Review first" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Handle project conversations" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledWith({
      projectId: "project",
      expectedRevision: team.revision,
      assignment: { attached: true, expectedRevision: null },
      definition: {
        ...team,
        name: "Second",
        revision: team.revision + 1,
        instructions: { rules: "Review first", revision: 1 },
      },
    }),
  );
});
it("distinguishes existing copies without changing the original", async () => {
  vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
    teams: [team, { ...team, id: "second", name: team.name + " · copy" }],
    binding: null,
  });
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  show();
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Duplicate team" }))[0]!,
  );
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledOnce(),
  );
  expect(
    vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0].definition
      .name,
  ).toBe(team.name + " · copy 2");
});
