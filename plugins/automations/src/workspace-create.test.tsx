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
import {
  installTestPluginRuntime,
  loadPluginApp,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import { AutomationCreateDialog } from "../workspace-create";
installTestPluginRuntime();
HTMLElement.prototype.scrollIntoView ??= vi.fn();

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
  await openChoices("Team");
  expect(
    screen
      .getByRole("option", { name: "Review" })
      .getAttribute("aria-disabled") === "true",
  ).toBe(true);
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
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
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(onCreate).toHaveBeenCalledOnce();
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
async function openChoices(name: string) {
  const trigger = await screen.findByRole("combobox", { name });
  await waitFor(() => expect(trigger.matches(":disabled")).toBe(false));
  fireEvent.keyDown(trigger, { key: "Enter" });
  await screen.findByRole("listbox");
}
async function choose(name: string, option: string) {
  await openChoices(name);
  fireEvent.click(await screen.findByRole("option", { name: option }));
}
async function fill() {
  fireEvent.change(await screen.findByLabelText("Name"), {
    target: { value: "  Review changes  " },
  });
  await choose("Team", "Review");
}
it("saves a paused schedule pinned to the selected team's revision and entry routing, without running it", async () => {
  const f = mount();
  await fill();
  await choose("Schedule", "Weekdays · 10:00");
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
  await choose("Team", "Review");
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
  await choose("Project", "A");
  await fill();
  await openChoices("Team");
  expect(
    screen
      .getByRole("option", { name: "Foreign" })
      .getAttribute("aria-disabled") === "true",
  ).toBe(true);
  expect(
    screen
      .getByRole("option", { name: "Graph" })
      .getAttribute("aria-disabled") === "true",
  ).toBe(true);
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  await choose("Project", "B");
  await waitFor(() =>
    expect((screen.getByLabelText("Team") as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  expect(screen.getByLabelText("Team").textContent).toContain("Select team");
  expect(
    (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(f.onCreate).not.toHaveBeenCalled();
});

it("allows only the controller revision confirmed by the server", async () => {
  const graph = { ...team, execution: { mode: "graph-v1" } } as Teams[number];
  const f = mount({
    loadTeams: async () => ({
      teams: [graph],
      binding,
      controllerRoute: { teamId: team.id, revision: team.revision },
    }),
  });
  await fill();
  fireEvent.change(screen.getByLabelText("Task text"), {
    target: { value: "Review" },
  });
  const save = screen.getByRole("button", {
    name: "Save",
  }) as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  await act(async () => {
    f.queryClient.setQueryData(["automation-create-teams", team.projectId], {
      teams: [graph],
      binding,
      controllerRoute: { teamId: team.id, revision: 2 },
    });
  });
  await waitFor(() => expect(save.disabled).toBe(true));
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
  await screen.findByText(/Attach a supported controller graph/);
  await openChoices("Team");
  expect(
    screen.getByRole("option", { name: "Review" }).getAttribute("title"),
  ).toBe("Graph execution unavailable");
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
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
  await openChoices("Team");
  await screen.findByRole("option", { name: "Review" });
  expect(loadTeams).toHaveBeenCalledTimes(2);
  expect(f.onCreate).not.toHaveBeenCalled();
});

it("retries an offline workspace, cancels and reopens a fresh draft without writes", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const overview = vi
    .fn(async () => ({ automations: [] }))
    .mockRejectedValueOnce(new Error("Offline"));
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      rpc: { automations_overview: overview },
      sdk: {
        experimental_agentTeams: {
          list: async () => ({ teams: [team], binding }),
        },
      },
      sidebarThreads: {
        projects: [
          {
            id: team.projectId,
            name: "Project A",
            isPersonal: false,
            href: "/projects/project-a",
            settingsHref: "/settings/projects/project-a",
          },
        ],
      },
      interfaceLanguage: "ru",
    },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Повторить" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Создать автоматизацию" }),
  );
  fireEvent.change(await screen.findByLabelText("Название"), {
    target: { value: "Черновик" },
  });
  await choose("Расписание", "Каждый день · 18:00");
  fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
  fireEvent.click(screen.getByRole("button", { name: "＋ Создать" }));
  expect(
    ((await screen.findByLabelText("Название")) as HTMLInputElement).value,
  ).toBe("");
  expect(screen.getByLabelText("Расписание").textContent).toContain(
    "Только вручную",
  );
  fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(slot.inspection.rpcCalls.map(({ method }) => method)).toEqual([
    "automations_overview",
    "automations_overview",
  ]);
});

it("defaults to manual only and sends no cron or timezone", async () => {
  const f = mount();
  await fill();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(f.onClose).toHaveBeenCalledOnce());
  expect(f.onCreate).toHaveBeenCalledWith(
    expect.objectContaining({
      enabled: false,
      trigger: { triggerType: "manual" },
    }),
  );
});

it("restores the team revision, custom schedule, timezone and prompt in edit mode", async () => {
  const onDelete = vi.fn();
  const f = mount({
    editing: {
      id: "saved",
      projectId: "project-a",
      name: "Night",
      enabled: false,
      origin: "app",
      trigger: {
        triggerType: "schedule",
        cron: "10 4 * * 2",
        timezone: "Asia/Tokyo",
      },
      execution: {
        mode: "agent",
        team: { teamId: team.id, revision: team.revision },
        prompt: "Keep this prompt",
        providerId: "codex",
        model: "fixture-model",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        environment: { type: "project-default" },
      },
      createdByThreadId: null,
      nextRunAt: null,
      lastRunAt: null,
      runCount: 0,
      lastRunStatus: null,
      lastRunThreadId: null,
      lastError: null,
      createdAt: 1,
      updatedAt: 2,
    },
    onDelete,
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Team").textContent).toContain("Review"),
  );
  expect(screen.getByLabelText("Schedule").textContent).toContain("Asia/Tokyo");
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Edited" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(f.onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Edited",
        trigger: f.editing?.trigger,
        execution: expect.objectContaining({
          prompt: "Keep this prompt",
          team: { teamId: team.id, revision: team.revision },
        }),
      }),
    ),
  );
  expect(onDelete).not.toHaveBeenCalled();
});
