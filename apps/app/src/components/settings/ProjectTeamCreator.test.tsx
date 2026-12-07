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
import { agentTeamDefinitionSchema } from "@bb/domain";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { ProjectTeamCreator } from "./ProjectTeamCreator";

const state = vi.hoisted(() => ({
  hosts: {
    data: [{ id: "host", name: "My machine", status: "connected" }],
    isPending: false,
    isError: false,
  },
  providers: {
    data: [
      {
        id: "codex",
        displayName: "Codex",
        available: true,
        capabilities: { permissionModes: ["accept-edits", "full"] },
      },
      {
        id: "other",
        displayName: "Other",
        available: true,
        capabilities: { permissionModes: ["accept-edits"] },
      },
    ],
    isPending: false,
    isError: false,
    isSuccess: true,
    isPlaceholderData: false,
    isFetching: false,
  },
  catalog: {
    data: {
      providers: [
        { id: "codex", available: true },
        { id: "other", available: true },
      ],
      models: [
        {
          id: "model-id",
          model: "model-wire",
          displayName: "Real model",
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { reasoningEffort: "medium", label: "Medium" },
          ],
        },
      ],
      permissionCeiling: "accept-edits",
      modelLoadError: null as null | { code: string },
    },
    isPending: false,
    isError: false,
    isFetching: false,
    isPlaceholderData: false,
  },
  useProviders: vi.fn(),
  useCatalog: vi.fn(),
}));
vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({ ...state.hosts }),
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: (args: unknown) => {
    state.useProviders(args);
    return { ...state.providers };
  },
  useSystemExecutionOptions: (args: unknown) => {
    state.useCatalog(args);
    return { ...state.catalog };
  },
}));
vi.mock("@/lib/sdk", () => ({
  sdk: { experimental_agentTeams: { save: vi.fn() } },
}));
beforeEach(() => {
  state.hosts.isPending = false;
  state.hosts.isError = false;
  state.providers.isError = false;
  state.providers.isPlaceholderData = false;
  state.catalog.isError = false;
  state.catalog.isFetching = false;
  state.catalog.isPlaceholderData = false;
  state.catalog.data.modelLoadError = null;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
function show() {
  const { wrapper, queryClient } = createQueryClientTestHarness();
  const onClose = vi.fn();
  const view = render(
    <ProjectTeamCreator
      projectId="project"
      open
      session={1}
      onClose={onClose}
    />,
    { wrapper },
  );
  return { onClose, queryClient, ...view };
}
async function pick(label: string, value: string) {
  fireEvent.pointerDown(screen.getByRole("button", { name: label }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: (name) => name.startsWith(value),
    }),
  );
}
async function fill() {
  await screen.findByLabelText("Name");
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: " New team " },
  });
  await pick("Model catalog machine", "My machine");
  await pick("Provider", "Codex");
  await pick("Model", "Real model");
  await pick("Reasoning", "Medium");
  await pick("Permissions", "Accept Edits");
}
it("creates a schema-valid unbound single-role team through shared SDK and refreshes the list", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockImplementation(
    async ({ definition }) => definition,
  );
  const { onClose, queryClient } = show();
  const invalidation = vi.spyOn(queryClient, "invalidateQueries");
  await fill();
  expect(state.useProviders).toHaveBeenLastCalledWith({
    hostId: "host",
    enabled: true,
  });
  expect(state.useCatalog).toHaveBeenLastCalledWith({
    hostId: "host",
    providerId: "codex",
    projectId: "project",
    enabled: true,
  });
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const request = vi.mocked(sdk.experimental_agentTeams.save).mock.calls[0]![0];
  expect(request.expectedRevision).toBeNull();
  expect(request.projectId).toBe("project");
  const definition = agentTeamDefinitionSchema.parse(request.definition);
  expect(definition).toMatchObject({
    name: "New team",
    revision: 1,
    entryRoleId: "orchestrator",
    edges: [],
    limits: { maxConcurrentExecutions: 1, maxTasks: 1, maxDepth: 0 },
  });
  expect(definition.roles).toHaveLength(1);
  expect(definition.roles[0]).toMatchObject({
    kind: "orchestrator",
    providerId: "codex",
    model: "model-wire",
    reasoningLevel: "medium",
    permissionMode: "accept-edits",
    accountBindingId: null,
    delegation: { enabled: false },
  });
  expect(invalidation).toHaveBeenCalledWith({
    queryKey: ["projectAgentTeams", "project"],
  });
});
it("requires explicit routing and clears the model when provider changes", async () => {
  show();
  await screen.findByLabelText("Name");
  expect(
    screen.getByRole("button", { name: "Create" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen.getByRole("button", { name: "Provider" }).hasAttribute("disabled"),
  ).toBe(true);
  await fill();
  expect(
    screen.getByRole("button", { name: "Create" }).hasAttribute("disabled"),
  ).toBe(false);
  await pick("Provider", "Other");
  expect(screen.getByRole("button", { name: "Model" }).textContent).toContain(
    "Choose",
  );
  expect(
    screen.getByRole("button", { name: "Create" }).hasAttribute("disabled"),
  ).toBe(true);
});
it("preserves draft and shows a save conflict", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockRejectedValue(
    new Error("Team already exists"),
  );
  const { onClose } = show();
  await fill();
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Team already exists",
  );
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
    " New team ",
  );
  expect(onClose).not.toHaveBeenCalled();
});
it("prevents closing and editing during save", async () => {
  vi.mocked(sdk.experimental_agentTeams.save).mockImplementation(
    () => new Promise(() => {}),
  );
  const { onClose } = show();
  await fill();
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Name").matches(":disabled")).toBe(true),
  );
  fireEvent.keyDown(document, { key: "Escape" });
  expect(onClose).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
  ).toBe(true);
});
it.each(["loading", "placeholder", "error"])(
  "blocks a %s catalog",
  async (kind) => {
    state.catalog.isFetching = kind === "loading";
    state.catalog.isPlaceholderData = kind === "placeholder";
    state.catalog.isError = kind === "error";
    show();
    await screen.findByLabelText("Name");
    await pick("Model catalog machine", "My machine");
    await pick("Provider", "Codex");
    expect(
      screen.getByRole("button", { name: "Create" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "Model" }).hasAttribute("disabled"),
    ).toBe(true);
    if (kind === "loading")
      expect(screen.getByRole("status").textContent).toContain(
        "Loading catalog",
      );
    if (kind === "error")
      expect(screen.getByRole("alert").textContent).toContain(
        "Could not load the catalog",
      );
  },
);
it("explains an empty machine list", async () => {
  const original = state.hosts.data;
  state.hosts.data = [];
  try {
    show();
    expect((await screen.findByRole("status")).textContent).toContain(
      "No connected machines",
    );
    expect(
      screen.getByRole("button", { name: "Create" }).hasAttribute("disabled"),
    ).toBe(true);
  } finally {
    state.hosts.data = original;
  }
});
it("explains an empty provider list", async () => {
  const original = state.providers.data;
  state.providers.data = [];
  try {
    show();
    await screen.findByLabelText("Name");
    await pick("Model catalog machine", "My machine");
    expect(screen.getByRole("status").textContent).toContain(
      "No available providers",
    );
  } finally {
    state.providers.data = original;
  }
});
it("explains an empty model list", async () => {
  const original = state.catalog.data.models;
  state.catalog.data.models = [];
  try {
    show();
    await screen.findByLabelText("Name");
    await pick("Model catalog machine", "My machine");
    await pick("Provider", "Codex");
    expect(screen.getByRole("status").textContent).toContain(
      "No available models",
    );
    expect(
      screen.getByRole("button", { name: "Create" }).hasAttribute("disabled"),
    ).toBe(true);
  } finally {
    state.catalog.data.models = original;
  }
});
it("disables creation if the selected machine disconnects", async () => {
  const view = show();
  await fill();
  const original = state.hosts.data;
  state.hosts.data = [{ ...original[0]!, status: "disconnected" }];
  try {
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Disconnected" },
    });
    expect(
      screen.getByRole("button", { name: "Create" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByRole("status").textContent).toContain(
      "No connected machines",
    );
    expect(view.onClose).not.toHaveBeenCalled();
  } finally {
    state.hosts.data = original;
  }
});
it("closes with Escape and returns focus to its opener", async () => {
  const opener = document.createElement("button");
  document.body.appendChild(opener);
  opener.focus();
  try {
    const view = show();
    await screen.findByLabelText("Name");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(view.onClose).toHaveBeenCalledOnce();
    view.rerender(
      <ProjectTeamCreator
        projectId="project"
        open={false}
        session={1}
        onClose={view.onClose}
      />,
    );
    await waitFor(() => expect(document.activeElement).toBe(opener));
  } finally {
    opener.remove();
  }
});
it("defers realization and leaves the application accessible", () => {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  const app = document.createElement("main");
  document.body.appendChild(app);
  try {
    show();
    expect(screen.queryByLabelText("Name")).toBeNull();
    act(() => frames.shift()?.(0));
    expect(screen.queryByLabelText("Name")).toBeNull();
    act(() => frames.shift()?.(16));
    expect(screen.getByLabelText("Name")).toBeTruthy();
    expect(app.hasAttribute("inert")).toBe(false);
    expect(app.getAttribute("aria-hidden")).toBeNull();
  } finally {
    app.remove();
  }
});

it("creates with the exact nested subscription model from a Pi catalog", async () => {
  const originalProviders = state.providers.data;
  const originalCatalogProviders = state.catalog.data.providers;
  const originalModels = state.catalog.data.models;
  state.providers.data = [
    { ...originalProviders[0]!, id: "pi", displayName: "Pi" },
  ];
  state.catalog.data.providers = [{ id: "pi", available: true }];
  state.catalog.data.models = originalModels.map((item) => ({
    ...item,
    model: "openai-codex/model-wire",
    routeProviderId: "openai-codex",
    displayName: "Subscription model",
  }));
  vi.mocked(sdk.experimental_agentTeams.save).mockImplementation(
    async ({ definition }) => definition,
  );
  try {
    const { onClose } = show();
    await screen.findByLabelText("Name");
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Pi team" },
    });
    await pick("Model catalog machine", "My machine");
    await pick("Provider", "Pi");
    await pick("Model", "Subscription model");
    await pick("Reasoning", "Medium");
    await pick("Permissions", "Accept Edits");
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    const request = vi.mocked(sdk.experimental_agentTeams.save).mock
      .calls[0]![0];
    expect(request.definition.roles[0]).toMatchObject({
      providerId: "pi",
      model: "openai-codex/model-wire",
      accountBindingId: null,
    });
  } finally {
    state.providers.data = originalProviders;
    state.catalog.data.providers = originalCatalogProviders;
    state.catalog.data.models = originalModels;
  }
});
