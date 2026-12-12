// @vitest-environment jsdom
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  agentTeamDefinitionSchema,
  supportsTeamChatDefinition,
} from "@bb/domain";
import { emptyPromptDraftState } from "@bb/client-core";

import { getPromptDraftAccessor } from "@/hooks/usePromptDraftStorage";
import { createControllerTeamGraph } from "@/components/settings/project-team-graph-draft";
import { WorkspaceTeamTaskDraft } from "./WorkspaceTeamTaskDraft";
import { sdk } from "@/lib/sdk";
import {
  changeOutcome,
  prepareControllerGraph,
  graphRunHint,
} from "./WorkspaceTeamLink";
import { MemoryRouter, useLocation } from "react-router-dom";
import { useRootComposeProjectId } from "@/lib/root-compose-selection";
import { getRootComposeRoutePath } from "@/lib/route-paths";
function RouteProbe() {
  const location = useLocation();
  const [project] = useRootComposeProjectId();
  return (
    <output data-testid="destination">
      {location.pathname === getRootComposeRoutePath() &&
      location.state?.focusPrompt
        ? project
        : location.pathname}
    </output>
  );
}
function WithRouter(
  props: React.ComponentProps<typeof WorkspaceTeamTaskDraft>,
) {
  return (
    <MemoryRouter initialEntries={["/workspace/teams"]}>
      <RouteProbe />
      <WorkspaceTeamTaskDraft {...props} />
    </MemoryRouter>
  );
}
vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_agentTeams: { save: vi.fn(), list: vi.fn(), bind: vi.fn() },
  },
}));
vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useProjectDetailRealtimeSubscription: vi.fn(),
}));
const roles = [
  {
    id: "chief",
    name: "Chief",
    kind: "orchestrator",
    providerId: "codex",
    model: "model",
    permissionMode: "accept-edits",
    accountBindingId: null,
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
    model: "model",
    permissionMode: "accept-edits",
    accountBindingId: null,
    delegation: {
      enabled: false,
      allowedRoleIds: [],
      maxChildren: 0,
      maxConcurrentChildren: 0,
    },
  },
];
const base = agentTeamDefinitionSchema.parse({
  id: "team",
  projectId: "project",
  name: "Delivery",
  revision: 7,
  entryRoleId: "chief",
  roles: roles.map((role) => ({
    ...role,
    reasoningLevel: "medium",
    instructions: { systemPrompt: "", rules: "", revision: 0 },
  })),
  instructions: { rules: "", revision: 0 },
  edges: [],
  limits: { maxConcurrentExecutions: 1, maxTasks: 3, maxDepth: 2 },
});
const team = agentTeamDefinitionSchema.parse({
  ...base,
  execution: createControllerTeamGraph(base),
});
afterEach(() => {
  cleanup();
  getPromptDraftAccessor({ kind: "new-thread" }).clear();
  vi.resetAllMocks();
});
it("opens only an unsent draft and requires an explicit merge before preserving an existing draft", async () => {
  const draft = getPromptDraftAccessor({ kind: "new-thread" });
  draft.setDraft({ ...emptyPromptDraftState(), text: "Existing unsent work" });
  render(<WithRouter team={team} ru={false} onClose={vi.fn()} />);
  await screen.findByRole("textbox", { name: "Task title" });
  fireEvent.change(screen.getByRole("textbox", { name: "Task title" }), {
    target: { value: "Review changes" },
  });
  const open = screen.getByRole("button", { name: "Open draft" });
  expect(open.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(open);
  await waitFor(() =>
    expect(screen.getByTestId("destination").textContent).toBe("project"),
  );
  expect(draft.getCurrent().text).toContain("Review changes");
  expect(draft.getCurrent().text).toContain("Existing unsent work");
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
});
it("cancels a task without changing the existing draft or navigating", async () => {
  const draft = getPromptDraftAccessor({ kind: "new-thread" });
  draft.setDraft({ ...emptyPromptDraftState(), text: "Keep me" });
  const close = vi.fn();
  render(<WithRouter team={team} ru={false} onClose={close} />);
  await screen.findByRole("textbox", { name: "Task title" });
  fireEvent.change(screen.getByRole("textbox", { name: "Task title" }), {
    target: { value: "Unsubmitted" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(close).toHaveBeenCalledOnce();
  expect(draft.getCurrent().text).toBe("Keep me");
  expect(screen.getByTestId("destination").textContent).toBe(
    "/workspace/teams",
  );
});
it("keeps delegation and limits across reverse edges, trigger edits and deletion", () => {
  const edit = {
    id: "e1",
    from: "worker",
    to: "chief",
    trigger: "success" as const,
  };
  const one = changeOutcome(base, edit);
  expect(one.revision).toBe(8);
  expect(one.edges[0]).toMatchObject({
    fromRoleId: "worker",
    toRoleId: "chief",
    trigger: "success",
  });
  const two = changeOutcome(one, {
    ...edit,
    id: "e2",
    from: "chief",
    to: "worker",
  });
  const changed = changeOutcome(two, { ...edit, trigger: "failure" });
  expect(changed.edges.find((e) => e.id === "e1")?.trigger).toBe("failure");
  expect(() => changeOutcome(one, { ...edit, id: "other" })).toThrow();
  expect(() => changeOutcome(one, { ...edit, to: "worker" })).toThrow();
  expect(changeOutcome(changed, { ...edit, remove: true })).toEqual({
    ...base,
    revision: 11,
    edges: [two.edges[1]],
  });
});
it("does not reinterpret controller dispatch as success", () => {
  expect(() =>
    changeOutcome(team, {
      id: "new",
      from: "chief",
      to: "worker",
      trigger: "success",
    }),
  ).toThrow();
});

it("waits for explicit project binding and revalidation before opening a manual team draft", async () => {
  const { wrapper } = createQueryClientTestHarness();
  const api = sdk.experimental_agentTeams;
  const binding = {
    projectId: "project",
    teamId: "other",
    revision: 4,
    updatedAt: 10,
  };
  vi.mocked(api.list)
    .mockResolvedValueOnce({ teams: [base], binding })
    .mockResolvedValue({
      teams: [base],
      binding: { ...binding, teamId: base.id, revision: 5 },
    });
  render(<WithRouter team={base} ru={false} onClose={vi.fn()} />, {
    wrapper,
  });
  const choose = await screen.findByText(
    "Set for the whole project · Delivery",
  );
  fireEvent.change(screen.getByLabelText("Task title"), {
    target: { value: "Investigate" },
  });
  const open = screen.getByText("Open draft");
  expect(open.hasAttribute("disabled")).toBe(true);
  expect(api.bind).not.toHaveBeenCalled();
  fireEvent.click(choose);
  await waitFor(() => expect(open.hasAttribute("disabled")).toBe(false));
  expect(api.bind).toHaveBeenCalledExactlyOnceWith({
    projectId: "project",
    teamId: base.id,
    expectedRevision: 4,
    expectedTeamRevision: 7,
  });
  fireEvent.click(open);
  await waitFor(() =>
    expect(screen.getByTestId("destination").textContent).toBe("project"),
  );
});
it("withholds the draft if a team revision changed", async () => {
  const { wrapper } = createQueryClientTestHarness();
  const api = sdk.experimental_agentTeams;
  vi.mocked(api.list).mockResolvedValue({
    teams: [{ ...base, revision: 8 }],
    binding: null,
  });
  render(<WithRouter team={base} ru={false} onClose={vi.fn()} />, {
    wrapper,
  });
  await screen.findByText("Team changed or unavailable. Reopen the builder.");
  fireEvent.change(screen.getByLabelText("Task title"), {
    target: { value: "Investigate" },
  });
  fireEvent.submit(screen.getByText("Open draft").closest("form")!);
  expect(screen.getByTestId("destination").textContent).toBe(
    "/workspace/teams",
  );
  expect(api.bind).not.toHaveBeenCalled();
});

it("preserves edge identity, fills missing outcomes and respects authority when preparing a graph", () => {
  const legacy = agentTeamDefinitionSchema.parse({
    ...base,
    roles: base.roles.map((role) => ({ ...role, accountBindingId: "account" })),
    edges: [
      {
        id: "start",
        fromRoleId: "chief",
        toRoleId: "worker",
        trigger: "success",
      },
      {
        id: "back",
        fromRoleId: "worker",
        toRoleId: "chief",
        trigger: "success",
      },
    ],
  });
  const plan = prepareControllerGraph(legacy);
  expect(plan?.added).toHaveLength(1);
  expect(plan?.definition).toMatchObject({
    revision: 8,
    roles: legacy.roles,
    limits: legacy.limits,
    edges: [],
    execution: {
      graph: {
        version: 2,
        edges: [
          { id: "start", producer: "controller-dispatch" },
          { id: "back", trigger: "success" },
          { trigger: "failure", to: { nodeId: "control" } },
        ],
      },
    },
  });
  expect(prepareControllerGraph({ ...legacy, roles: base.roles })).toBeNull();
  expect(
    prepareControllerGraph({
      ...legacy,
      limits: { ...base.limits, maxTasks: 1 },
    }),
  ).toBeNull();
  expect(
    prepareControllerGraph({ ...legacy, edges: legacy.edges.slice(1) }),
  ).toBeNull();
  expect(graphRunHint({ ...legacy, roles: base.roles }, false)).toBe(
    "Select an account for Chief",
  );
  expect(
    graphRunHint({ ...legacy, edges: legacy.edges.slice(1) }, true),
  ).toContain("один выход");
  expect(
    graphRunHint(
      {
        ...legacy,
        roles: [...legacy.roles, { ...legacy.roles[1]!, id: "qa", name: "QA" }],
      },
      true,
    ),
  ).toBe("Нет пути к роли «QA»");
  expect(legacy.revision).toBe(7);
});

it("creates one dispatch and a valid chain for multiple workers", () => {
  const roles = [
    ...base.roles,
    { ...base.roles[1]!, id: "reviewer", name: "Reviewer" },
  ].map((role) => ({ ...role, accountBindingId: "account" }));
  const execution = createControllerTeamGraph({ ...base, roles });
  const graph = agentTeamDefinitionSchema.parse({ ...base, roles, execution });
  expect(supportsTeamChatDefinition(graph)).toBe(true);
  expect(execution.graph.edges).toMatchObject([
    { id: "dispatch-1" },
    { id: "success-1", to: { nodeId: "stage-2" } },
    { id: "failure-1", to: { nodeId: "control" } },
    { id: "success-2", to: { nodeId: "control" } },
    { id: "failure-2", to: { nodeId: "control" } },
  ]);
});
