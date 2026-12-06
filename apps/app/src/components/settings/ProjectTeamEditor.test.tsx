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
import { ProjectTeamEditor } from "./ProjectTeamEditor";

vi.mock("@/lib/sdk", () => ({
  sdk: { experimental_agentTeams: { save: vi.fn() } },
}));
const team = agentTeamDefinitionSchema.parse({
  id: "team",
  projectId: "project",
  name: "Review",
  revision: 3,
  entryRoleId: "lead",
  instructions: { rules: "team rules", revision: 2 },
  limits: { maxConcurrentExecutions: 1, maxTasks: 2, maxDepth: 1 },
  roles: [
    {
      id: "lead",
      name: "Lead",
      kind: "orchestrator",
      providerId: "codex",
      model: "model",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      accountBindingId: "account",
      instructions: {
        systemPrompt: "lead prompt",
        rules: "lead rules",
        revision: 4,
      },
      delegation: {
        enabled: false,
        allowedRoleIds: [],
        maxChildren: 0,
        maxConcurrentChildren: 0,
      },
    },
    {
      id: "worker",
      name: "Worker",
      kind: "worker",
      providerId: "codex",
      model: "other",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      accountBindingId: null,
      instructions: {
        systemPrompt: "worker prompt",
        rules: "worker rules",
        revision: 7,
      },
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
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
function show() {
  const { wrapper } = createQueryClientTestHarness();
  const onClose = vi.fn();
  render(<ProjectTeamEditor team={team} open session={1} onClose={onClose} />, {
    wrapper,
  });
  return { onClose };
}
it("saves with CAS and changes only the edited instruction revisions", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  const { onClose } = show();
  await screen.findByLabelText("Team rules");
  fireEvent.change(screen.getByLabelText("Team rules"), {
    target: { value: "new team rules" },
  });
  fireEvent.change(screen.getAllByLabelText("System prompt")[0]!, {
    target: { value: "new lead prompt" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledOnce(),
  );
  const request = vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0];
  expect(request).toEqual({
    projectId: "project",
    expectedRevision: 3,
    definition: {
      ...team,
      revision: 4,
      instructions: { rules: "new team rules", revision: 3 },
      roles: [
        {
          ...team.roles[0],
          instructions: {
            ...team.roles[0]!.instructions,
            systemPrompt: "new lead prompt",
            revision: 5,
          },
        },
        team.roles[1],
      ],
    },
  });
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
});
it("shows the server conflict and preserves the draft", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockRejectedValue(
    new Error("Team revision changed"),
  );
  const { onClose } = show();
  const rules = await screen.findByLabelText("Team rules");
  fireEvent.change(rules, { target: { value: "unsaved text" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Team revision changed",
  );
  expect((rules as HTMLTextAreaElement).value).toBe("unsaved text");
  expect(onClose).not.toHaveBeenCalled();
});

it("disables draft controls while saving", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockImplementation(
    () => new Promise(() => {}),
  );
  show();
  const rules = await screen.findByLabelText("Team rules");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(rules.matches(":disabled")).toBe(true));
});

it("realizes the editor after two frames without hiding the application", () => {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  const app = document.createElement("main");
  document.body.appendChild(app);
  try {
    show();
    expect(screen.queryByLabelText("Team rules")).toBeNull();
    expect(app.hasAttribute("inert")).toBe(false);
    expect(app.getAttribute("aria-hidden")).toBeNull();
    act(() => frames.shift()?.(0));
    expect(screen.queryByLabelText("Team rules")).toBeNull();
    act(() => frames.shift()?.(16));
    expect(screen.getByLabelText("Team rules")).toBeTruthy();
  } finally {
    app.remove();
  }
});
