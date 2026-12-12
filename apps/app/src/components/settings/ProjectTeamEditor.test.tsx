// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
beforeEach(() => {
  vi.mocked(sdk.hosts.list).mockResolvedValue([]);
  vi.mocked(sdk.environments.list).mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
function show(
  definition = team,
  options: { initialRoleId?: string; createRoleId?: string } = {},
) {
  const { wrapper } = createQueryClientTestHarness();
  const onClose = vi.fn();
  render(
    <ProjectTeamEditor
      team={definition}
      open
      session={1}
      onClose={onClose}
      {...options}
    />,
    {
      wrapper,
    },
  );
  return { onClose };
}

it("keeps role edits across Settings/Instructions tabs and saves only the selected role with the observed team revision", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  const scroll = vi.fn();
  const prototype = HTMLElement.prototype;
  const previous = Object.getOwnPropertyDescriptor(prototype, "scrollIntoView");
  Object.defineProperty(prototype, "scrollIntoView", {
    value: scroll,
    configurable: true,
  });
  try {
    show(team, { initialRoleId: "worker" });
    const field = await screen.findByLabelText("Role name: Worker");
    expect(scroll.mock.contexts).not.toContain(
      field.closest("[data-team-role]"),
    );
  } finally {
    if (previous) Object.defineProperty(prototype, "scrollIntoView", previous);
    else Reflect.deleteProperty(prototype, "scrollIntoView");
  }
  expect(screen.queryByLabelText("Role name: Lead")).toBeNull();
  expect(screen.queryByLabelText("Team rules")).toBeNull();
  fireEvent.change(screen.getByLabelText("Role name: Worker"), {
    target: { value: "Updated worker" },
  });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Instructions" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.change(screen.getByLabelText("System prompt"), {
    target: { value: "Updated prompt" },
  });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Settings" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(
    screen.getByLabelText("Role name: Updated worker").getAttribute("value"),
  ).toBe("Updated worker");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledOnce(),
  );
  const request = vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0];
  expect(request.expectedRevision).toBe(3);
  expect(request.definition.instructions).toEqual(team.instructions);
  expect(request.definition.roles.find((role) => role.id === "lead")).toEqual(
    team.roles[0],
  );
  expect(
    request.definition.roles.find((role) => role.id === "worker"),
  ).toMatchObject({
    name: "Updated worker",
    instructions: {
      systemPrompt: "Updated prompt",
      rules: "worker rules",
      revision: 8,
    },
  });
});

it("keeps role removal explicit until the role dialog is saved", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  show(team, { initialRoleId: "worker" });
  fireEvent.click(
    await screen.findByRole("button", { name: "Remove role: Worker" }),
  );
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
  expect(screen.getByText("Remove role?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledOnce(),
  );
  expect(
    vi
      .mocked(sdk.experimental_agentTeams.save)
      .mock.calls[0]![0].definition.roles.map((role) => role.id),
  ).toEqual(["lead"]);
});

it("does not write a team when the selected immutable role is missing", async () => {
  show(team, { initialRoleId: "missing" });
  await screen.findByText(
    "This role is no longer available. Close this dialog and refresh the team.",
  );
  expect(
    screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
});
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
it("keeps inline routing across role tabs and revalidates the binding before saving", async () => {
  routingFixture();
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  const { onClose } = show(team, { initialRoleId: "lead" });
  await screen.findByLabelText("Role name: Lead");
  expect(screen.queryByRole("button", { name: "Apply to draft" })).toBeNull();
  await selectRouting(
    "Workspace for verification",
    "My machine · Project checkout",
  );
  await selectRouting("Role model", "Replacement");
  await selectRouting("Role reasoning", "High");
  await selectRouting("Role permissions", "Accept Edits");
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Instructions" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.change(screen.getByLabelText("System prompt"), {
    target: { value: "Inline prompt" },
  });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Settings" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(
    screen.getByRole("button", { name: "Role model" }).textContent,
  ).toContain("Replacement");
  vi.mocked(sdk.providers.accountBindings).mockResolvedValue([]);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "selected account binding is unavailable",
  );
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  routingFixture();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const request = vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0];
  expect(request.expectedRevision).toBe(3);
  expect(request.definition.roles[1]).toEqual(team.roles[1]);
  expect(request.definition.roles[0]).toMatchObject({
    id: "lead",
    model: "replacement",
    reasoningLevel: "high",
    accountBindingId: "account",
    instructions: {
      systemPrompt: "Inline prompt",
      rules: "lead rules",
      revision: 5,
    },
  });
});

it("creates a role from the inline executor fields with a single team save", async () => {
  routingFixture();
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  const { onClose } = show(team, {
    initialRoleId: "new-role",
    createRoleId: "new-role",
  });
  const newName = await screen.findByLabelText("Role name: New worker");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: /Remove role/ })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.blur(newName);
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(newName, { target: { value: "A" } });
  fireEvent.change(newName, { target: { value: "" } });
  expect(screen.getByRole("alert").textContent).toContain("New role");
  fireEvent.change(newName, {
    target: { value: "Reviewer" },
  });
  await selectRouting(
    "Workspace for verification",
    "My machine · Project checkout",
  );
  await selectRouting("Role provider", "Codex");
  await selectRouting("Account binding", "No account binding");
  await selectRouting("Role model", "Replacement");
  await selectRouting("Role reasoning", "High");
  await selectRouting("Role permissions", "Accept Edits");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const request = vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0];
  expect(request.expectedRevision).toBe(3);
  expect(request.definition.roles.slice(0, 2)).toEqual(team.roles);
  expect(request.definition.roles[2]).toMatchObject({
    id: "new-role",
    name: "Reviewer",
    providerId: "codex",
    model: "replacement",
    accountBindingId: null,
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
  await selectRouting("Account binding", "Current CLI");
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
  ).toContain("Current CLI");
  expect(sdk.providers.models).toHaveBeenCalledWith(
    expect.objectContaining({ accountBindingId: "account-2" }),
  );
});

it("adds a worker only after explicit routing, delegation and request limits", async () => {
  routingFixture();
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  const single = agentTeamDefinitionSchema.parse({
    ...team,
    roles: [team.roles[0]],
    limits: { maxTasks: 1, maxDepth: 0, maxConcurrentExecutions: 1 },
  });
  const { onClose } = show(single);
  fireEvent.click(await screen.findByRole("button", { name: "Add worker" }));
  const workerName = screen.getByLabelText("Role name: New worker");
  expect(document.activeElement).toBe(workerName);
  expect(
    screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.change(workerName, { target: { value: "Builder" } });
  fireEvent.click(
    screen.getByRole("button", { name: "Edit role routing: Builder" }),
  );
  await selectRouting(
    "Workspace for verification",
    "My machine · Project checkout",
  );
  await selectRouting("Role provider", "Codex");
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Account binding" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(
    screen.getByRole("button", { name: "Account binding" }).textContent,
  ).toContain("Choose");
  expect(sdk.providers.models).not.toHaveBeenCalled();
  await selectRouting("Account binding", "No account binding");
  await selectRouting("Role model", "Replacement");
  await selectRouting("Role reasoning", "High");
  await selectRouting("Role permissions", "Accept Edits");
  fireEvent.click(screen.getByRole("button", { name: "Apply to draft" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(
    (screen.getByLabelText("Max tasks per request") as HTMLInputElement).value,
  ).toBe("1");
  expect(
    (screen.getByLabelText("Max delegation depth") as HTMLInputElement).value,
  ).toBe("0");
  fireEvent.click(
    screen.getByRole("button", { name: "Configure delegation: Lead" }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Allow delegation to Builder" }),
  );
  fireEvent.change(screen.getByLabelText("Total child tasks: Lead"), {
    target: { value: "1" },
  });
  fireEvent.change(screen.getByLabelText("Concurrent child executions: Lead"), {
    target: { value: "1" },
  });
  expect(screen.getByRole("status").textContent).toContain(
    "Limits are not raised automatically",
  );
  fireEvent.change(screen.getByLabelText("Max tasks per request"), {
    target: { value: "2" },
  });
  fireEvent.change(screen.getByLabelText("Max delegation depth"), {
    target: { value: "1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const request = vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0];
  const definition = agentTeamDefinitionSchema.parse(request.definition);
  expect(request.expectedRevision).toBe(3);
  expect(definition.revision).toBe(4);
  expect(definition.entryRoleId).toBe("lead");
  expect(definition.roles).toHaveLength(2);
  const worker = definition.roles[1]!;
  expect(worker).toMatchObject({
    name: "Builder",
    kind: "worker",
    providerId: "codex",
    model: "replacement",
    reasoningLevel: "high",
    permissionMode: "accept-edits",
    accountBindingId: null,
    instructions: { systemPrompt: "", rules: "", revision: 0 },
    delegation: {
      enabled: false,
      allowedRoleIds: [],
      maxChildren: 0,
      maxConcurrentChildren: 0,
    },
  });
  expect(worker.id).not.toBe("lead");
  expect(definition.roles[0]).toEqual({
    ...single.roles[0],
    delegation: {
      enabled: true,
      allowedRoleIds: [worker.id],
      maxChildren: 1,
      maxConcurrentChildren: 1,
    },
  });
  expect(definition.limits).toEqual({
    maxTasks: 2,
    maxDepth: 1,
    maxConcurrentExecutions: 1,
  });
  expect(single.roles).toHaveLength(1);
  expect(single.limits.maxTasks).toBe(1);
});
it("renames a worker without changing its ID, instructions or routing", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  show();
  fireEvent.change(await screen.findByLabelText("Role name: Worker"), {
    target: { value: "Builder" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledOnce(),
  );
  expect(
    vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0].definition
      .roles,
  ).toEqual([team.roles[0], { ...team.roles[1], name: "Builder" }]);
  expect(sdk.providers.models).not.toHaveBeenCalled();
});
it("blocks referenced worker removal until the policy is explicitly cleared", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  const referenced = agentTeamDefinitionSchema.parse({
    ...team,
    roles: [
      {
        ...team.roles[0],
        delegation: {
          enabled: true,
          allowedRoleIds: ["worker"],
          maxChildren: 1,
          maxConcurrentChildren: 1,
        },
      },
      team.roles[1],
    ],
  });
  show(referenced);
  const remove = await screen.findByRole("button", {
    name: "Remove worker: Worker",
  });
  expect(remove.hasAttribute("disabled")).toBe(true);
  fireEvent.click(remove);
  expect(
    screen
      .getByRole("checkbox", { name: "Allow delegation to Worker" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  fireEvent.click(
    screen.getByRole("button", { name: "Disable and clear delegation: Lead" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Remove worker: Worker" }),
  );
  expect(screen.queryByLabelText("Role name: Worker")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Add worker" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledOnce(),
  );
  const saved = vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0]
    .definition;
  expect(saved.roles).toEqual([team.roles[0]]);
  expect(saved.limits).toEqual(team.limits);
  expect(saved.edges).toEqual([]);
});
it("allows policy changes but protects connected roles and preserves arrows", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  const graph = agentTeamDefinitionSchema.parse({
    ...team,
    edges: [
      {
        id: "edge",
        fromRoleId: "lead",
        toRoleId: "worker",
        trigger: "success",
      },
    ],
  });
  show(graph);
  await screen.findByLabelText("Team rules");
  expect(
    screen.getByRole("button", { name: "Add worker" }).hasAttribute("disabled"),
  ).toBe(false);
  expect(
    screen
      .getByRole("button", { name: "Remove worker: Worker" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen.getByLabelText("Max tasks per request").matches(":disabled"),
  ).toBe(false);
  fireEvent.change(screen.getByLabelText("Team rules"), {
    target: { value: "New graph rules" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledOnce(),
  );
  expect(
    vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0].definition
      .edges,
  ).toEqual(graph.edges);
});
it("rejects fractional limits without changing other values or saving", async () => {
  show();
  fireEvent.change(await screen.findByLabelText("Max tasks per request"), {
    target: { value: "2.5" },
  });
  expect(screen.getByRole("alert").textContent).toContain(
    "Max tasks per request must be an integer",
  );
  expect(
    screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(
    (screen.getByLabelText("Max concurrent executions") as HTMLInputElement)
      .value,
  ).toBe("1");
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
});

it("returns focus after deleting a worker at the 64-role limit", async () => {
  const many = agentTeamDefinitionSchema.parse({
    ...team,
    roles: [
      team.roles[0],
      ...Array.from({ length: 63 }, (_, index) => ({
        ...team.roles[1],
        id: `worker-${index}`,
        name: `Worker ${index}`,
      })),
    ],
  });
  show(many);
  const add = await screen.findByRole("button", { name: "Add worker" });
  expect(add.hasAttribute("disabled")).toBe(true);
  const remove = screen.getByRole("button", {
    name: "Remove worker: Worker 62",
  });
  remove.focus();
  fireEvent.click(remove);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add worker" }),
    ),
  );
  expect(
    screen.getByRole("button", { name: "Add worker" }).hasAttribute("disabled"),
  ).toBe(false);
});
it("distinguishes duplicate role names using immutable IDs", async () => {
  const duplicate = agentTeamDefinitionSchema.parse({
    ...team,
    roles: team.roles.map((role) => ({ ...role, name: "Same" })),
  });
  show(duplicate);
  await screen.findByLabelText("Team rules");
  expect(screen.getByLabelText("Role name: Same · lead")).toBeTruthy();
  expect(screen.getByLabelText("Role name: Same · worker")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Edit role routing: Same · lead" }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Configure delegation: Same · lead" }),
  );
  expect(
    screen.getByRole("checkbox", { name: "Allow delegation to Same · worker" }),
  ).toBeTruthy();
});

it("edits a controller graph through labeled controls and saves the exact revision without changing accepted settings", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockResolvedValue(team);
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Create graph" }));
  expect(screen.getByRole("img", { name: "Graph diagram" })).toBeTruthy();
  expect(screen.getByLabelText("Node role: control").textContent).toContain(
    "Lead",
  );
  expect(screen.getByText(/accepted requests keep their graph/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledOnce(),
  );
  const request = vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0];
  expect(request.expectedRevision).toBe(3);
  expect(request.definition).toMatchObject({
    revision: 4,
    entryRoleId: "lead",
    execution: {
      mode: "graph-v1",
      graph: {
        version: 2,
        entryNodeId: "control",
        nodes: [
          { id: "control", roleId: "lead", kind: "controller" },
          { id: "stage-1", roleId: "worker", kind: "stage" },
        ],
        edges: [
          { id: "dispatch-1", producer: "controller-dispatch" },
          { id: "success-1", trigger: "success" },
          { id: "failure-1", trigger: "failure" },
        ],
      },
    },
  });
  expect(request.definition.roles).toEqual(team.roles);
  expect(team).not.toHaveProperty("execution");
});
it("keeps an invalid graph local and requires removing references before a node", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Create graph" }));
  expect(
    screen
      .getByRole("button", { name: "Remove node · stage-1" })
      .matches(":disabled"),
  ).toBe(true);
  fireEvent.change(screen.getAllByLabelText("To node")[0]!, {
    target: { value: "control" },
  });
  expect(screen.getByRole("alert").textContent).toContain(
    "references must match",
  );
  expect(
    screen.getByRole("button", { name: "Save" }).matches(":disabled"),
  ).toBe(true);
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
});
