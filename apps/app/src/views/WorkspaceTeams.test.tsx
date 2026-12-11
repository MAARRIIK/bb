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
