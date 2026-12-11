// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentTeamDefinitionSchema } from "@bb/domain";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { ProjectTeamSettings } from "./ProjectTeamSettings";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_agentTeams: { list: vi.fn(), bind: vi.fn(), archive: vi.fn() },
  },
}));
vi.mock("./ProjectTeamCreator", () => ({
  ProjectTeamCreator: ({
    open,
    onClose,
  }: {
    open: boolean;
    onClose: () => void;
  }) =>
    open ? (
      <div role="dialog" aria-label="Create team">
        <button onClick={onClose}>Cancel creation</button>
      </div>
    ) : null,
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

function show() {
  const { wrapper } = createQueryClientTestHarness();
  render(<ProjectTeamSettings projectId="project" />, { wrapper });
}

describe("project team settings", () => {
  it("opens the creation drawer from the empty state and closes it", async () => {
    vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
      teams: [],
      binding: null,
    });
    show();
    const create = await screen.findByRole("button", { name: "Create team" });
    await waitFor(() => expect(create.hasAttribute("disabled")).toBe(false));
    expect(
      screen.getByText(
        "Create a team to attach it here. You can also use bb project team save.",
      ),
    ).toBeTruthy();
    fireEvent.click(create);
    expect(screen.getByRole("dialog", { name: "Create team" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel creation" }));
    expect(screen.queryByRole("dialog", { name: "Create team" })).toBeNull();
  });
  it("attaches using the observed tombstone and selected definition revision", async () => {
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
      teamId: team.id,
      revision: 8,
      updatedAt: 124,
    });
    show();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Project team" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Project team" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Review team" }),
    );
    await waitFor(() =>
      expect(sdk.experimental_agentTeams.bind).toHaveBeenCalledWith({
        projectId: "project",
        teamId: "team",
        expectedRevision: 7,
        expectedTeamRevision: 3,
      }),
    );
  });
  it("detaches through the same shared API with the observed binding revision", async () => {
    vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
      teams: [team],
      binding: {
        projectId: "project",
        teamId: team.id,
        revision: 7,
        updatedAt: 123,
      },
    });
    vi.mocked(sdk.experimental_agentTeams.bind).mockResolvedValue({
      projectId: "project",
      teamId: null,
      revision: 8,
      updatedAt: 124,
    });
    show();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Project team" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Project team" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "No team" }));
    await waitFor(() =>
      expect(sdk.experimental_agentTeams.bind).toHaveBeenCalledWith({
        projectId: "project",
        teamId: null,
        expectedRevision: 7,
        expectedTeamRevision: null,
      }),
    );
  });
});

it("archives an unbound team only after confirmation with its current revision", async () => {
  vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
    teams: [team],
    binding: null,
  });
  vi.mocked(sdk.experimental_agentTeams.archive).mockResolvedValue({
    teamId: team.id,
    revision: team.revision,
    archived: true,
  });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Archive" }));
  expect(sdk.experimental_agentTeams.archive).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.archive).toHaveBeenCalledWith({
      projectId: "project",
      teamId: team.id,
      expectedRevision: team.revision,
    }),
  );
});
it("keeps the confirmation revision when another client updates the team", async () => {
  vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
    teams: [team],
    binding: null,
  });
  vi.mocked(sdk.experimental_agentTeams.archive).mockRejectedValue(
    new Error("Team revision changed"),
  );
  const { wrapper, queryClient } = createQueryClientTestHarness();
  render(<ProjectTeamSettings projectId="project" />, { wrapper });
  fireEvent.click(await screen.findByRole("button", { name: "Archive" }));
  await act(async () => {
    queryClient.setQueryData(["projectAgentTeams", "project"], {
      teams: [{ ...team, revision: 4, name: "Updated by another client" }],
      binding: null,
    });
  });
  await screen.findByText("Updated by another client");
  fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.archive).toHaveBeenCalledWith({
      projectId: "project",
      teamId: team.id,
      expectedRevision: 3,
    }),
  );
  expect(await screen.findByRole("alert")).toBeTruthy();
});
