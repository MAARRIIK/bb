// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  advanceAgentTeamRegion,
  createAgentTeamRegionState,
  agentTeamDefinitionSchema,
  availableModelSchema,
  compileAgentTeamControllerRegions,
  supportsTeamChatDefinition,
} from "@bb/domain";
import {
  makeEnvironment,
  makeHost,
  makeProviderInfo,
} from "@bb/test-helpers/domain-fixtures";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { ProjectTeamCreator } from "./ProjectTeamCreator";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    hosts: { list: vi.fn() },
    environments: { list: vi.fn(), get: vi.fn() },
    providers: { list: vi.fn(), accountBindings: vi.fn(), models: vi.fn() },
    experimental_agentTeams: { save: vi.fn(), bind: vi.fn() },
  },
}));
vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

const workspace = makeEnvironment({
  id: "env",
  projectId: "project",
  hostId: "host",
  name: "Checkout",
});
const provider = makeProviderInfo({
  id: "pi",
  displayName: "Pi",
  available: true,
  maintenance: { experimental_currentAccount: true },
  capabilities: { permissionModes: ["accept-edits", "full"] },
});
const binding = {
  bindingId: "account-a",
  hostId: "host",
  providerId: "pi",
  revision: 1,
  profileKind: "current" as const,
  profileId: null,
  createdAt: 1,
  revokedAt: null,
};

beforeEach(() => {
  vi.mocked(sdk.hosts.list).mockResolvedValue([
    makeHost({ id: "host", name: "Machine" }),
  ]);
  vi.mocked(sdk.environments.list).mockResolvedValue([workspace]);
  vi.mocked(sdk.environments.get).mockResolvedValue(workspace);
  vi.mocked(sdk.providers.list).mockResolvedValue([provider]);
  vi.mocked(sdk.providers.accountBindings).mockResolvedValue([binding]);
  vi.mocked(sdk.providers.models).mockResolvedValue({
    providers: [provider],
    permissionCeiling: "accept-edits",
    models: [
      availableModelSchema.parse({
        id: "catalog-id",
        model: "openai-codex/model-wire",
        displayName: "Subscription model",
        description: "",
        supportedReasoningEfforts: [
          { reasoningEffort: "medium", label: "Medium", description: "" },
        ],
        defaultReasoningEffort: "medium",
        isDefault: true,
      }),
    ],
    selectedOnlyModels: [],
    modelLoadError: null,
  });
  vi.mocked(sdk.experimental_agentTeams.save).mockImplementation(
    async ({ definition }) => definition,
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

async function show() {
  const { wrapper, queryClient } = createQueryClientTestHarness();
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(
    <ProjectTeamCreator
      projectId="project"
      projectName="Demo"
      open
      session={1}
      onClose={onClose}
      onCreated={onCreated}
    />,
    { wrapper },
  );
  await screen.findByLabelText("Name");
  return {
    onClose,
    onCreated,
    invalidate: vi.spyOn(queryClient, "invalidateQueries"),
  };
}
const button = (name: string) => screen.getByRole("button", { name });
async function pick(label: string, value: string) {
  await waitFor(() => expect(button(label).matches(":disabled")).toBe(false));
  fireEvent.keyDown(button(label), { key: "Enter" });
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: (name) => name.startsWith(value),
    }),
  );
}
async function details(full: boolean) {
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: " Delivery " },
  });
  fireEvent.change(screen.getByLabelText("Shared team rules"), {
    target: { value: "Check changes.\nKeep logs." },
  });
  if (full) await pick("Starting team", "Development");
  fireEvent.click(button("Create team"));
}
async function chooseRouting(bound: boolean) {
  await pick("Role provider", "Pi");
  await pick(
    "Account binding",
    bound ? "Current CLI" : "No account binding",
  );
  await pick("Role model", "Subscription model");
  await pick("Role reasoning", "Medium");
  await pick("Role permissions", "Accept Edits");
}
it.each([
  { full: false, names: ["Orchestrator", "Developer", "Reviewer"] },
  {
    full: true,
    names: [
      "Orchestrator",
      "Developer",
      "Researcher",
      "Tester",
      "DevOps",
      "Reviewer",
    ],
  },
])(
  "saves a runnable controller graph for $names with an explicit shared account",
  async ({ full, names }) => {
    const { onClose, onCreated, invalidate } = await show();
    expect(screen.getByLabelText("Project").getAttribute("value")).toBe("Demo");
    expect(button("Starting team").textContent).toContain("Compact · 3 roles");
    expect(sdk.providers.models).not.toHaveBeenCalled();
    await details(full);
    expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
    await chooseRouting(true);
    fireEvent.click(button("Create team"));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(onClose).toHaveBeenCalledOnce();
    expect(sdk.experimental_agentTeams.bind).not.toHaveBeenCalled();
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledOnce();
    const request = vi.mocked(sdk.experimental_agentTeams.save).mock
      .calls[0]![0];
    expect(request).toMatchObject({
      projectId: "project",
      expectedRevision: null,
    });
    const team = agentTeamDefinitionSchema.parse(request.definition);
    expect(team).toMatchObject({
      projectId: "project",
      name: "Delivery",
      revision: 1,
      instructions: { rules: "Check changes.\nKeep logs.", revision: 0 },
      limits: { maxTasks: names.length, maxDepth: 1 },
    });
    expect(team.roles.map((role) => role.name)).toEqual(names);
    for (const role of team.roles) {
      expect(role).toMatchObject({
        providerId: "pi",
        model: "openai-codex/model-wire",
        accountBindingId: "account-a",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
      });
    }
    expect(supportsTeamChatDefinition(team)).toBe(true);
    const compiled = compileAgentTeamControllerRegions({
      definition: team,
      requestPermissionCeiling: "accept-edits",
    });
    let state = createAgentTeamRegionState(
      "start",
      compiled.dispatch.targetNodeId,
      compiled.dispatch.edgeId,
    );
    for (const role of team.roles.slice(1)) {
      const current = state.visits.at(-1)!;
      expect(
        compiled.stages.find((stage) => stage.nodeId === current.nodeId)
          ?.roleId,
      ).toBe(role.id);
      const transition = {
        state,
        compiled,
        visitId: current.id,
        resultId: "result-" + role.id,
        reviewInputId: "review-" + role.id,
        sourceHash: "a".repeat(64),
        createVisitId: () => "after-" + role.id,
      };
      expect(
        advanceAgentTeamRegion({ ...transition, outcome: "failure" }).state
          .phase,
      ).toBe("complete");
      state = advanceAgentTeamRegion({
        ...transition,
        outcome: "success",
      }).state;
    }
    expect(state.phase).toBe("complete");
    expect(state.visits).toHaveLength(names.length - 1);
    expect(onCreated).toHaveBeenCalledWith(team);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["projectAgentTeams", "project"],
    });
  },
);

it("warns before saving an unbound draft, which compiles but needs bindings before launch", async () => {
  const { onCreated } = await show();
  await details(false);
  expect(screen.getByText(/before running the team/)).toBeTruthy();
  await chooseRouting(false);
  fireEvent.click(button("Create team"));
  await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
  const team = vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0]
    .definition;
  expect(team.roles.every((role) => role.accountBindingId === null)).toBe(true);
  expect(supportsTeamChatDefinition(team)).toBe(false);
  expect(
    compileAgentTeamControllerRegions({
      definition: team,
      requestPermissionCeiling: "accept-edits",
    }).stages,
  ).toHaveLength(2);
  expect(sdk.experimental_agentTeams.bind).not.toHaveBeenCalled();
});

it("preserves details on back, and rejects an account revision change during final validation", async () => {
  const { onCreated, onClose } = await show();
  await details(true);
  fireEvent.click(button("Back"));
  expect(button("Starting team").textContent).toContain("Development");
  expect(screen.getByLabelText("Name").getAttribute("value")).toBe(
    " Delivery ",
  );
  expect(screen.getByLabelText("Shared team rules").textContent).toContain(
    "Keep logs.",
  );
  fireEvent.click(button("Create team"));
  await chooseRouting(true);
  vi.mocked(sdk.providers.accountBindings).mockResolvedValue([
    { ...binding, revision: 2 },
  ]);
  fireEvent.click(button("Create team"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "binding is unavailable",
  );
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
  expect(onCreated).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});
