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
import {
  makeEnvironment,
  makeHost,
  makeProviderInfo,
} from "@bb/test-helpers/domain-fixtures";
import { agentTeamDefinitionSchema, availableModelSchema } from "@bb/domain";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { ProjectTeamEditor } from "./ProjectTeamEditor";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_agentTeams: { save: vi.fn() },
    hosts: { list: vi.fn() },
    environments: { list: vi.fn(), get: vi.fn() },
    providers: { list: vi.fn(), models: vi.fn(), accountBindings: vi.fn() },
  },
}));
vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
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
  expect(sdk.environments.list).not.toHaveBeenCalled();
  expect(sdk.providers.models).not.toHaveBeenCalled();
  expect(sdk.providers.accountBindings).not.toHaveBeenCalled();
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

function routingFixture() {
  const environment = makeEnvironment({
    id: "env",
    hostId: "host",
    projectId: "project",
    name: "Project checkout",
    branchName: "main",
  });
  const provider = makeProviderInfo({
    id: "codex",
    displayName: "Codex",
    available: true,
    maintenance: { experimental_currentAccount: true },
    capabilities: { permissionModes: ["accept-edits"] },
  });
  vi.mocked(sdk.hosts.list).mockResolvedValue([
    makeHost({ id: "host", name: "My machine" }),
  ]);
  vi.mocked(sdk.environments.list).mockResolvedValue([environment]);
  vi.mocked(sdk.environments.get).mockResolvedValue(environment);
  vi.mocked(sdk.providers.list).mockResolvedValue([provider]);
  vi.mocked(sdk.providers.accountBindings).mockResolvedValue([
    {
      bindingId: "account",
      hostId: "host",
      providerId: "codex",
      revision: 1,
      profileKind: "current",
      profileId: null,
      createdAt: 0,
      revokedAt: null,
    },
  ]);
  vi.mocked(sdk.providers.models).mockResolvedValue({
    providers: [provider],
    permissionCeiling: "accept-edits",
    models: [
      availableModelSchema.parse({
        id: "replacement",
        model: "replacement",
        displayName: "Replacement",
        description: "",
        supportedReasoningEfforts: [
          { reasoningEffort: "high", label: "High", description: "" },
        ],
        defaultReasoningEffort: "high",
        isDefault: true,
      }),
    ],
    selectedOnlyModels: [],
    modelLoadError: null,
  });
}
async function selectRouting(label: string, value: string) {
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: label }).hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.keyDown(screen.getByRole("button", { name: label }), {
    key: "Enter",
  });
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: (name) => name.startsWith(value),
    }),
  );
}
async function applyRouting() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Edit role routing: Lead" }),
  );
  expect(
    screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
  ).toBe(true);
  await selectRouting(
    "Workspace for verification",
    "My machine · Project checkout",
  );
  await selectRouting("Role model", "Replacement");
  await selectRouting("Role reasoning", "High");
  await selectRouting("Role permissions", "Accept Edits");
  fireEvent.click(screen.getByRole("button", { name: "Apply to draft" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(false),
  );
}
it("saves edited routing with CAS while preserving other roles and instruction revisions", async () => {
  routingFixture();
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  const { onClose } = show();
  await applyRouting();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(sdk.experimental_agentTeams.save).toHaveBeenCalledWith({
    projectId: "project",
    expectedRevision: 3,
    definition: {
      ...team,
      revision: 4,
      roles: [
        { ...team.roles[0], model: "replacement", reasoningLevel: "high" },
        team.roles[1],
      ],
    },
  });
  expect(sdk.providers.models).toHaveBeenLastCalledWith({
    environmentId: "env",
    providerId: "codex",
    accountBindingId: "account",
    selectedModel: "replacement",
    preferCached: false,
  });
});
it("rechecks an applied binding on save and preserves the draft after revocation", async () => {
  routingFixture();
  const { onClose } = show();
  await applyRouting();
  vi.mocked(sdk.providers.accountBindings).mockResolvedValue([]);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "selected account binding is unavailable",
  );
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
  expect(screen.getByText(/codex · replacement/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

it("rejects changing two bound roles to different known machines", async () => {
  routingFixture();
  const first = makeEnvironment({
    id: "env",
    hostId: "host",
    projectId: "project",
    name: "Project checkout",
    branchName: "main",
  });
  const second = makeEnvironment({
    id: "env-2",
    hostId: "host-2",
    projectId: "project",
    name: "Other checkout",
    branchName: "main",
  });
  vi.mocked(sdk.hosts.list).mockResolvedValue([
    makeHost({ id: "host", name: "My machine" }),
    makeHost({ id: "host-2", name: "Other machine" }),
  ]);
  vi.mocked(sdk.environments.list).mockResolvedValue([first, second]);
  vi.mocked(sdk.environments.get).mockImplementation(
    async ({ environmentId }) => (environmentId === "env" ? first : second),
  );
  vi.mocked(sdk.providers.accountBindings).mockImplementation(
    async ({ environmentId }) => [
      {
        bindingId: environmentId === "env" ? "account" : "account-2",
        hostId: environmentId === "env" ? "host" : "host-2",
        providerId: "codex",
        revision: 1,
        profileKind: "current",
        profileId: null,
        createdAt: 0,
        revokedAt: null,
      },
    ],
  );
  show();
  await applyRouting();
  fireEvent.click(
    screen.getByRole("button", { name: "Edit role routing: Worker" }),
  );
  await selectRouting(
    "Workspace for verification",
    "Other machine · Other checkout",
  );
  await selectRouting("Account binding", "Captured binding · account-2");
  await selectRouting("Role model", "Replacement");
  await selectRouting("Role reasoning", "High");
  await selectRouting("Role permissions", "Accept Edits");
  fireEvent.click(screen.getByRole("button", { name: "Apply to draft" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "All bound roles must use the same machine",
  );
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Account binding" }).textContent,
  ).toContain("account-2");
});
