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
import { agentTeamDefinitionSchema, availableModelSchema } from "@bb/domain";
import {
  makeEnvironment,
  makeHost,
  makeProviderInfo,
} from "@bb/test-helpers/domain-fixtures";
import type { SystemExecutionOptionsResponse } from "@bb/server-contract";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  ProjectTeamRoleRouting,
  validateTeamRoleRoutingChange,
  getTeamRoleRoutingErrorMessage,
  type TeamRoleRoutingChange,
} from "./ProjectTeamRoleRouting";
vi.mock("@/lib/sdk", () => ({
  sdk: {
    hosts: { list: vi.fn() },
    environments: { list: vi.fn(), get: vi.fn() },
    providers: {
      experimental_accountRegistry: { list: vi.fn() },
      list: vi.fn(),
      accountBindings: vi.fn(),
      models: vi.fn(),
    },
  },
}));
vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
const environment = makeEnvironment({
  id: "env",
  projectId: "project",
  hostId: "host",
  name: "Project checkout",
  branchName: "main",
});
const provider = makeProviderInfo({
  id: "codex",
  displayName: "Codex",
  available: true,
  maintenance: { experimental_currentAccount: true },
  capabilities: { permissionModes: ["accept-edits", "full"] },
});
const role = agentTeamDefinitionSchema.parse({
  id: "team",
  projectId: "project",
  name: "Team",
  revision: 1,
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
}).roles[0]!;
const binding = (bindingId: string, hostId = "host", providerId = "codex") => ({
  bindingId,
  hostId,
  providerId,
  revision: 1,
  profileKind: "current" as const,
  profileId: null,
  createdAt: 1,
  revokedAt: null,
});
function catalog(
  label = "Model",
  model = "model",
): SystemExecutionOptionsResponse {
  return {
    providers: [provider],
    permissionCeiling: "accept-edits",
    models: [
      availableModelSchema.parse({
        id: model,
        model,
        displayName: label,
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
  };
}
beforeEach(() => {
  vi.mocked(sdk.hosts.list).mockResolvedValue([
    makeHost({ id: "host", name: "My machine" }),
  ]);
  vi.mocked(sdk.environments.list).mockResolvedValue([environment]);
  vi.mocked(sdk.environments.get).mockResolvedValue(environment);
  vi.mocked(sdk.providers.list).mockResolvedValue([provider]);
  vi.mocked(sdk.providers.accountBindings).mockResolvedValue([
    binding("account-a"),
    binding("account-b"),
  ]);
  vi.mocked(sdk.providers.models).mockResolvedValue(catalog());
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  window.localStorage.clear();
});
function show(accountBindingId: string | null = null, dialog = false) {
  const { wrapper, queryClient } = createQueryClientTestHarness();
  const onApply = vi.fn();
  const onCancel = vi.fn();
  const onPendingChange = vi.fn();
  render(
    <ProjectTeamRoleRouting
      dialog={dialog}
      projectId="project"
      roleId={role.id}
      initialRouting={{
        providerId: role.providerId,
        model: role.model,
        reasoningLevel: role.reasoningLevel,
        permissionMode: role.permissionMode,
        accountBindingId,
      }}
      disabled={false}
      onApply={onApply}
      onCancel={onCancel}
      onPendingChange={onPendingChange}
    />,
    { wrapper },
  );
  return { onApply, onCancel, onPendingChange, queryClient };
}
async function pick(label: string, name: string) {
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
      name: (value) => value.startsWith(name),
    }),
  );
}
async function workspace() {
  await pick("Workspace for verification", "My machine · Project checkout");
  await waitFor(() => expect(sdk.providers.accountBindings).toHaveBeenCalled());
}
async function options(label = "Model") {
  await pick("Role model", label);
  await pick("Role reasoning", "Medium");
  await pick("Role permissions", "Accept Edits");
}
function change(): TeamRoleRoutingChange {
  return {
    projectId: "project",
    roleId: "lead",
    environmentId: "env",
    hostId: "host",
    bindingRevision: 1,
    routing: {
      providerId: "codex",
      model: "model",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      accountBindingId: "account-a",
    },
  };
}
it("loads only after explicit workspace selection and never infers an account", async () => {
  const { onApply } = show();
  expect(sdk.providers.models).not.toHaveBeenCalled();
  expect(sdk.providers.accountBindings).not.toHaveBeenCalled();
  await workspace();
  await options();
  fireEvent.click(screen.getByRole("button", { name: "Apply to draft" }));
  await waitFor(() => expect(onApply).toHaveBeenCalledOnce());
  expect(onApply.mock.calls[0]![0]).toMatchObject({
    environmentId: "env",
    hostId: "host",
    routing: { accountBindingId: null },
  });
  expect(
    vi
      .mocked(sdk.providers.models)
      .mock.calls.every(([args]) => args?.accountBindingId === undefined),
  ).toBe(true);
});
function mockRegistry() {
  vi.mocked(
    sdk.providers.experimental_accountRegistry.list,
  ).mockResolvedValueOnce({
    hostId: "host",
    providerId: "codex",
    defaultAccountRef: null,
    capabilities: {
      accountBinding: true,
      isolatedProfiles: true,
      registryMetadata: true,
      logout: false,
    },
    policy: {
      requiredHostDaemonProtocolVersion: 293,
      host: { connected: true, compatible: true, platform: "darwin" },
      signIn: {
        providerSupported: true,
        platformSupported: true,
        publicStartEnabled: false,
        startBlocker: "public_start_disabled",
      },
      profileUsage: { supported: false, scope: "machine_provider_only" },
      logout: { supported: false },
    },
    entries: ["account-b", "account-a"].map((id, i) => ({
      ...binding(id),
      accountRef: id,
      displayName: i === 0 ? "Work" : "Personal",
      removedAt: null,
      isDefault: false,
    })),
  });
}
it("shows the saved name without selecting a bound workspace or requesting models", async () => {
  mockRegistry();
  show("account-b", true);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Account binding" }).textContent,
    ).toBe("Work"),
  );
  expect(sdk.providers.accountBindings).not.toHaveBeenCalled();
  expect(sdk.providers.models).not.toHaveBeenCalled();
});
it("shows registry names but requests the catalog with the exact binding", async () => {
  mockRegistry();
  show();
  await workspace();
  await pick("Account binding", "Work");
  await waitFor(() =>
    expect(sdk.providers.models).toHaveBeenCalledWith(
      expect.objectContaining({ accountBindingId: "account-b" }),
    ),
  );
  expect(
    screen.getByRole("button", { name: "Account binding" }).textContent,
  ).toBe("Work");
});
it("uses exact account-bound scope and a compatible metadata record", async () => {
  const { onApply } = show();
  await workspace();
  await pick("Account binding", "Current CLI · 1");
  await options();
  fireEvent.click(screen.getByRole("button", { name: "Apply to draft" }));
  await waitFor(() => expect(onApply).toHaveBeenCalledWith(change()));
  expect(sdk.providers.models).toHaveBeenLastCalledWith({
    environmentId: "env",
    providerId: "codex",
    accountBindingId: "account-a",
    selectedModel: "model",
    preferCached: false,
  });
});
it("never shows a stale account catalog after switching accounts", async () => {
  let resolveA: (value: SystemExecutionOptionsResponse) => void = () => {};
  let resolveB: (value: SystemExecutionOptionsResponse) => void = () => {};
  const a = new Promise<SystemExecutionOptionsResponse>((resolve) => {
    resolveA = resolve;
  });
  const b = new Promise<SystemExecutionOptionsResponse>((resolve) => {
    resolveB = resolve;
  });
  vi.mocked(sdk.providers.models).mockImplementation((args) =>
    args?.accountBindingId === "account-a"
      ? a
      : args?.accountBindingId === "account-b"
        ? b
        : Promise.resolve(catalog("Unbound model")),
  );
  show();
  await workspace();
  await pick("Account binding", "Current CLI · 1");
  await waitFor(() =>
    expect(sdk.providers.models).toHaveBeenCalledWith(
      expect.objectContaining({ accountBindingId: "account-a" }),
    ),
  );
  await pick("Account binding", "Current CLI · 2");
  await act(async () => {
    resolveA(catalog("Account A model", "model-a"));
    await a;
  });
  expect(
    screen.getByRole("button", { name: "Role model" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Apply to draft" })
      .hasAttribute("disabled"),
  ).toBe(true);
  await act(async () => {
    resolveB(catalog("Account B model", "model-b"));
    await b;
  });
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Role model" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "Role model" }), {
    key: "Enter",
  });
  expect(
    await screen.findByRole("menuitem", { name: "Account B model" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("menuitem", { name: "Account A model" }),
  ).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Unbound model" })).toBeNull();
});
it("preserves an unlisted stored binding until the user explicitly removes it", async () => {
  show("older-than-200");
  await workspace();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "stored binding is unavailable",
  );
  expect(
    screen.getByRole("button", { name: "Account binding" }).textContent,
  ).toContain("Unavailable account");
  expect(sdk.providers.models).not.toHaveBeenCalled();
  expect(
    screen
      .getByRole("button", { name: "Apply to draft" })
      .hasAttribute("disabled"),
  ).toBe(true);
  await pick("Account binding", "No account binding");
  await options();
  expect(sdk.providers.models).toHaveBeenCalledWith(
    expect.objectContaining({ environmentId: "env", providerId: "codex" }),
  );
  expect(
    vi
      .mocked(sdk.providers.models)
      .mock.calls.every(([args]) => args?.accountBindingId === undefined),
  ).toBe(true);
});
it("filters metadata from another host/provider and revoked bindings", async () => {
  vi.mocked(sdk.providers.accountBindings).mockResolvedValue([
    binding("wrong-host", "other-host"),
    binding("wrong-provider", "host", "other"),
    { ...binding("revoked"), revokedAt: 2 },
  ]);
  show();
  await workspace();
  fireEvent.keyDown(screen.getByRole("button", { name: "Account binding" }), {
    key: "Enter",
  });
  expect(
    await screen.findByRole("menuitem", { name: "No account binding" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("menuitem", {
      name: /wrong-host|wrong-provider|revoked/,
    }),
  ).toBeNull();
});
it("rechecks revocation before applying and preserves the chosen binding", async () => {
  const { onApply } = show("account-a");
  await workspace();
  await options();
  vi.mocked(sdk.providers.accountBindings).mockResolvedValue([]);
  fireEvent.click(screen.getByRole("button", { name: "Apply to draft" }));
  await waitFor(() =>
    expect(
      screen
        .getAllByRole("alert")
        .some((item) =>
          item.textContent?.includes("selected account binding is unavailable"),
        ),
    ).toBe(true),
  );
  expect(onApply).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Account binding" }).textContent,
  ).toContain("Unavailable account");
});
it("does not fall back when a bound catalog fails", async () => {
  vi.mocked(sdk.providers.models).mockRejectedValue(
    new Error("Account identity mismatch"),
  );
  show("account-a");
  await workspace();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not load role settings",
  );
  expect(
    screen
      .getByRole("button", { name: "Apply to draft" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    vi
      .mocked(sdk.providers.models)
      .mock.calls.every(([args]) => args?.accountBindingId === "account-a"),
  ).toBe(true);
});
it("keeps metadata available offline but prevents model selection", async () => {
  vi.mocked(sdk.hosts.list).mockResolvedValue([
    makeHost({ id: "host", status: "disconnected", name: "My machine" }),
  ]);
  show("account-a");
  await pick("Workspace for verification", "My machine · Project checkout");
  await waitFor(() =>
    expect(sdk.providers.accountBindings).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: "env", providerId: "codex" }),
    ),
  );
  expect(
    screen
      .getAllByRole("status")
      .some((item) =>
        item.textContent?.includes("workspace machine is offline"),
      ),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Apply to draft" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(sdk.providers.models).not.toHaveBeenCalled();
});
it("shows an empty environment list without provisioning", async () => {
  vi.mocked(sdk.environments.list).mockResolvedValue([]);
  show();
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain(
      "No ready project workspaces",
    ),
  );
  expect(sdk.providers.models).not.toHaveBeenCalled();
});
it("paginates environments within the exact project", async () => {
  vi.mocked(sdk.environments.list).mockImplementation(async ({ offset }) =>
    offset === 0
      ? Array.from({ length: 50 }, (_, index) => ({
          ...environment,
          id: `env-${index}`,
          name: `Checkout ${index}`,
        }))
      : [{ ...environment, id: "env-50", name: "Checkout 50" }],
  );
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Load more workspaces" }),
  );
  await waitFor(() =>
    expect(sdk.environments.list).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project",
        offset: 50,
        limit: 50,
        status: "ready",
      }),
    ),
  );
  await pick("Workspace for verification", "My machine · Checkout 50");
});
it("checks environment drift and model capabilities without inference", async () => {
  vi.mocked(sdk.environments.get).mockResolvedValue({
    ...environment,
    hostId: "moved",
  });
  await expect(validateTeamRoleRoutingChange(change())).rejects.toThrow(
    "workspace changed",
  );
  expect(sdk.providers.models).not.toHaveBeenCalled();
  vi.mocked(sdk.environments.get).mockResolvedValue(environment);
  await expect(
    validateTeamRoleRoutingChange({
      ...change(),
      routing: { ...change().routing, permissionMode: "full" },
    }),
  ).rejects.toThrow("execution options");
});

it("preserves real nested model routes instead of treating them as adapter IDs", async () => {
  const response = catalog("Subscription model", "openai-codex/model");
  response.models[0]!.routeProviderId = "openai-codex";
  vi.mocked(sdk.providers.models).mockResolvedValue(response);
  const { onApply } = show();
  await workspace();
  await options("Subscription model");
  fireEvent.click(screen.getByRole("button", { name: "Apply to draft" }));
  await waitFor(() =>
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        routing: expect.objectContaining({
          providerId: "codex",
          model: "openai-codex/model",
        }),
      }),
    ),
  );
});

it("locks controls while verifying the draft and reports pending state", async () => {
  let finish: (value: typeof environment) => void = () => {};
  const pending = new Promise<typeof environment>((resolve) => {
    finish = resolve;
  });
  const { onApply, onPendingChange } = show();
  await workspace();
  await options();
  vi.mocked(sdk.environments.get).mockReturnValue(pending);
  fireEvent.click(screen.getByRole("button", { name: "Apply to draft" }));
  await waitFor(() => expect(onPendingChange).toHaveBeenCalledWith(true));
  expect(
    screen
      .getByRole("button", { name: "Cancel role changes" })
      .matches(":disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Workspace for verification" })
      .matches(":disabled"),
  ).toBe(true);
  await act(async () => {
    finish(environment);
    await pending;
  });
  await waitFor(() => expect(onApply).toHaveBeenCalledOnce());
  expect(onPendingChange).toHaveBeenLastCalledWith(false);
});
it("localizes new routing validation errors without altering unknown server errors", () => {
  expect(
    getTeamRoleRoutingErrorMessage(
      new Error("All bound roles must use the same machine."),
      true,
      "fallback",
    ),
  ).toBe("Все привязанные роли должны использовать одну машину.");
  expect(
    getTeamRoleRoutingErrorMessage(
      new Error("Team revision changed"),
      true,
      "fallback",
    ),
  ).toBe("Team revision changed");
});

it("requires explicit routing and an explicit account decision for a new worker", async () => {
  const { wrapper } = createQueryClientTestHarness();
  const onApply = vi.fn();
  render(
    <ProjectTeamRoleRouting
      projectId="project"
      roleId="new-worker"
      initialRouting={null}
      disabled={false}
      onApply={onApply}
      onCancel={vi.fn()}
      onPendingChange={vi.fn()}
    />,
    { wrapper },
  );
  await pick("Workspace for verification", "My machine · Project checkout");
  expect(sdk.providers.accountBindings).not.toHaveBeenCalled();
  expect(sdk.providers.models).not.toHaveBeenCalled();
  await pick("Role provider", "Codex");
  await waitFor(() => expect(sdk.providers.accountBindings).toHaveBeenCalled());
  expect(
    screen.getByRole("button", { name: "Account binding" }).textContent,
  ).toContain("Choose");
  expect(sdk.providers.models).not.toHaveBeenCalled();
  await pick("Account binding", "Current CLI · 1");
  await options();
  fireEvent.click(screen.getByRole("button", { name: "Apply to draft" }));
  await waitFor(() =>
    expect(onApply).toHaveBeenCalledWith({ ...change(), roleId: "new-worker" }),
  );
});

it("uses the only ready checkout for an unbound dialog without applying a change", async () => {
  const { onApply } = show(null, true);
  await waitFor(() =>
    expect(sdk.providers.accountBindings).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: "env" }),
    ),
  );
  expect(onApply).not.toHaveBeenCalled();
});
it("requires explicit checkout selection for a bound account", async () => {
  const { queryClient } = show("binding", true);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(sdk.providers.accountBindings).not.toHaveBeenCalled();
});

it("explains unsupported graph bindings and hides obsolete choices on an online provider", async () => {
  vi.mocked(sdk.providers.list).mockResolvedValue([
    {
      ...provider,
      maintenance: {
        ...provider.maintenance,
        experimental_currentAccount: false,
      },
    },
  ]);
  show(null, true);
  expect(
    await screen.findByText(/cannot confirm accounts for graph execution/),
  ).toBeTruthy();
  const button = screen.getByRole("button", { name: "Account binding" });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.keyDown(button, { key: "Enter" });
  expect(
    await screen.findByRole("menuitem", { name: /No account binding/ }),
  ).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: /Current CLI/ })).toBeNull();
});
it("retries the same bound catalog without clearing the selected account", async () => {
  vi.mocked(sdk.providers.models).mockRejectedValueOnce(new Error("offline"));
  const { onApply } = show("account-b");
  await workspace();
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await options();
  expect(
    vi
      .mocked(sdk.providers.models)
      .mock.calls.every(([args]) => args?.accountBindingId === "account-b"),
  ).toBe(true);
  expect(onApply).not.toHaveBeenCalled();
});
