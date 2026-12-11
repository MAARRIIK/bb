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
import { QueryClient } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { AutomationCreateDialog } from "../workspace-create";
installTestPluginRuntime();

it("withholds save when the selected team is detached, without silently attaching another team", async () => {
  const f = mount();
  await fill();
  await act(async () => {
    f.queryClient.setQueryData(["automation-create-teams", "project-a"], {
      teams: [team],
      binding: null,
    });
  });
  await screen.findByText("Attach a team in project settings first.");
  expect(
    (screen.getByRole("option", { name: "Review" }) as HTMLOptionElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(f.onCreate).not.toHaveBeenCalled();
});
it("keeps the app root accessible and prevents dismissal while saving", async () => {
  let finish: (() => void) | undefined;
  const onCreate = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const f = mount({ onCreate });
  await fill();
  expect(f.container.hasAttribute("inert")).toBe(false);
  expect(f.container.getAttribute("aria-hidden")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
  fireEvent.keyDown(document, { key: "Escape" });
  expect(f.onClose).not.toHaveBeenCalled();
  await act(async () => {
    finish?.();
  });
  await waitFor(() => expect(f.onClose).toHaveBeenCalledOnce());
});
type Teams = Awaited<
  ReturnType<ComponentProps<typeof AutomationCreateDialog>["loadTeams"]>
>["teams"];
const team: Teams[number] = {
  id: "team-a",
  projectId: "project-a",
  name: "Review",
  revision: 3,
  entryRoleId: "lead",
  instructions: { rules: "", revision: 0 },
  limits: { maxConcurrentExecutions: 1, maxTasks: 2, maxDepth: 1 },
  roles: [
    {
      id: "lead",
      name: "Lead",
      kind: "orchestrator",
      providerId: "codex",
      model: "fixture-model",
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
};
const clients: QueryClient[] = [];
const binding = {
  projectId: "project-a",
  teamId: "team-a",
  revision: 1,
  updatedAt: 1,
};
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});
function mount(
  overrides: Partial<ComponentProps<typeof AutomationCreateDialog>> = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(queryClient);
  const props = {
    open: true,
    onClose: vi.fn(),
    projects: [{ id: "project-a", name: "A" }],
    loadTeams: vi.fn(async () => ({ teams: [team], binding })),
    onCreate: vi.fn(async () => {}),
    queryClient,
    ru: false,
    ...overrides,
  };
  const view = render(<AutomationCreateDialog {...props} />);
  view.container.setAttribute("data-app-shell", "");
  return { ...view, ...props };
}
async function fill() {
  fireEvent.change(await screen.findByLabelText("Name"), {
    target: { value: "  Review changes  " },
  });
  await screen.findByRole("option", { name: "Review" });
  fireEvent.change(screen.getByLabelText("Team"), {
    target: { value: "team-a" },
  });
}
it("saves a paused schedule pinned to the selected team's revision and entry routing, without running it", async () => {
  const f = mount();
  await fill();
  fireEvent.change(screen.getByLabelText("Task text"), {
    target: { value: "  Review the diff  " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(f.onClose).toHaveBeenCalledOnce());
  expect(f.onCreate).toHaveBeenCalledExactlyOnceWith({
    projectId: "project-a",
    name: "Review changes",
    enabled: false,
    origin: "app",
    trigger: {
      triggerType: "schedule",
      cron: "0 10 * * 1-5",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    },
    execution: {
      mode: "agent",
      team: { teamId: "team-a", revision: 3 },
      prompt: "Review the diff",
      providerId: "codex",
      model: "fixture-model",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      environment: { type: "project-default" },
    },
  });
});
it("requires explicit reselection after a team revision changes and preserves the draft on save failure", async () => {
  const onCreate = vi.fn<
    ComponentProps<typeof AutomationCreateDialog>["onCreate"]
  >(async () => {
    throw new Error("Revision conflict");
  });
  const f = mount({ onCreate });
  await fill();
  await act(async () => {
    f.queryClient.setQueryData(["automation-create-teams", "project-a"], {
      teams: [{ ...team, revision: 4 }],
      binding,
    });
  });
  await screen.findByText(
    "The team changed or is unavailable. Select it again.",
  );
  expect(
    (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("Team"), {
    target: { value: "team-a" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Revision conflict");
  expect(onCreate.mock.calls[0]?.[0]).toEqual(
    expect.objectContaining({
      execution: expect.objectContaining({
        team: { teamId: "team-a", revision: 4 },
        prompt: "Review changes",
      }),
    }),
  );
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "  Review changes  ",
  );
  expect(f.onClose).not.toHaveBeenCalled();
});
it("clears the selection on project change and excludes foreign and graph teams", async () => {
  const foreign = {
    ...team,
    id: "foreign",
    projectId: "project-b",
    name: "Foreign",
  };
  const graph = {
    ...team,
    id: "graph",
    name: "Graph",
    edges: [
      {
        id: "edge",
        fromRoleId: "lead",
        toRoleId: "worker",
        trigger: "success" as const,
      },
    ],
  };
  const f = mount({
    projects: [
      { id: "project-a", name: "A" },
      { id: "project-b", name: "B" },
    ],
    loadTeams: vi.fn(async () => ({ teams: [team, foreign, graph], binding })),
  });
  fireEvent.change(await screen.findByLabelText("Project"), {
    target: { value: "project-a" },
  });
  await fill();
  expect(
    (screen.getByRole("option", { name: "Foreign" }) as HTMLOptionElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByRole("option", { name: "Graph" }) as HTMLOptionElement)
      .disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("Project"), {
    target: { value: "project-b" },
  });
  await waitFor(() =>
    expect((screen.getByLabelText("Team") as HTMLSelectElement).disabled).toBe(
      false,
    ),
  );
  expect((screen.getByLabelText("Team") as HTMLSelectElement).value).toBe("");
  expect(
    (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(f.onCreate).not.toHaveBeenCalled();
});

it("explains why a project with only a graph cannot be scheduled", async () => {
  const graph = {
    ...team,
    edges: [
      {
        id: "edge",
        fromRoleId: "lead",
        toRoleId: "worker",
        trigger: "success" as const,
      },
    ],
  };
  const f = mount({
    loadTeams: async () => ({ teams: [graph], binding: null }),
  });
  await screen.findByText(/Graph teams cannot run/);
  expect(
    screen.getByRole("option", { name: "Review" }).getAttribute("title"),
  ).toBe("Graph execution unavailable");
  expect(
    screen.getByRole("button", { name: "Save" }).matches(":disabled"),
  ).toBe(true);
  expect(f.onCreate).not.toHaveBeenCalled();
});
it("retries a failed team list without submitting", async () => {
  const loadTeams = vi
    .fn(async () => ({ teams: [team], binding }))
    .mockRejectedValueOnce(new Error("offline"));
  const f = mount({ loadTeams });
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByRole("option", { name: "Review" });
  expect(loadTeams).toHaveBeenCalledTimes(2);
  expect(f.onCreate).not.toHaveBeenCalled();
});
