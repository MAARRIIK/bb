// @vitest-environment jsdom
import {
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
import { TaskDestination } from "./TaskContext";
vi.mock("@/lib/sdk", () => ({
  sdk: { experimental_agentTeams: { list: vi.fn(), bind: vi.fn() } },
}));
vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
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
it("selects a team from task context with the observed binding and team revisions", async () => {
  vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
    teams: [team],
    binding: {
      projectId: "project",
      teamId: null,
      revision: 7,
      updatedAt: 123,
    },
  });
  vi.mocked(sdk.experimental_agentTeams.bind).mockResolvedValue({
    projectId: "project",
    teamId: "team",
    revision: 8,
    updatedAt: 124,
  });
  const { wrapper } = createQueryClientTestHarness();
  render(
    <TaskDestination
      projectId="project"
      name={undefined}
      disabled={false}
      ru={false}
    />,
    { wrapper },
  );
  await waitFor(() => expect(screen.getByRole("button", { name: "Choose project team" }).hasAttribute("disabled")).toBe(false));
  fireEvent.pointerDown(screen.getByRole("button", { name: "Choose project team" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Review team" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.bind).toHaveBeenCalledWith({
      projectId: "project",
      teamId: "team",
      expectedRevision: 7,
      expectedTeamRevision: 3,
    }),
  );
});
it("does not offer an actionable destination before a project is selected", () => {
  const { wrapper } = createQueryClientTestHarness();
  render(
    <TaskDestination
      projectId={null}
      name={undefined}
      disabled={false}
      ru={false}
    />,
    { wrapper },
  );
  expect(
    screen
      .getByRole("button", { name: "Choose project team" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(sdk.experimental_agentTeams.list).not.toHaveBeenCalled();
  expect(sdk.experimental_agentTeams.bind).not.toHaveBeenCalled();
});
