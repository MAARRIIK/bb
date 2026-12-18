// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRef } from "react";
import { useProviderAccountRegistry } from "@/hooks/queries/provider-account-queries";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  providerAccountRegistryResponseSchema,
  type ProviderAccountRegistryResponse,
} from "@bb/server-contract";
import { sdk } from "@/lib/sdk";
import { quotaSnapshotSchema } from "@bb/domain";
import { makeEnvironment } from "@bb/test-helpers/domain-fixtures";
import {
  AccountWorkspace,
  type ProviderAccountActions,
  ProviderAccountsSettings,
} from "./ProviderAccountsSettings";
const hostState = vi.hoisted(() => ({ singleConnected: false }));
vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({
    data: [
      {
        id: "host-a",
        name: "Machine A",
        status: hostState.singleConnected ? "connected" : "disconnected",
      },
      { id: "host-b", name: "Machine B", status: "disconnected" },
    ],
  }),
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({
    data: [{ id: "codex", displayName: "Codex" }],
    isPending: false,
    isError: false,
  }),
}));

vi.mock("@/lib/interface-language", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/interface-language")>()),
  useResolvedInterfaceLanguage: () => "ru",
}));
vi.mock("@/components/thread/terminal/ThreadTerminalView", () => ({
  ThreadTerminalView: ({
    session,
    onSessionChange,
  }: {
    session: { id: string; hostId: string };
    onSessionChange: (next: unknown) => void;
  }) => (
    <button
      data-testid="native-login"
      onClick={() =>
        onSessionChange({ ...session, status: "exited", exitCode: 0 })
      }
    >
      {session.id}
    </button>
  ),
}));
const loginMocks = vi.hoisted(() => ({
  callRpc: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
}));
vi.mock("@/lib/sdk", () => ({
  sdk: {
    plugins: { callRpc: loginMocks.callRpc },
    terminals: { get: loginMocks.get, create: loginMocks.create },
    experimental_quota: { inventory: vi.fn() },
    system: { providerStates: vi.fn() },
    environments: { list: vi.fn() },
    providers: {
      models: vi.fn(),
      experimental_accountRegistry: {
        list: vi.fn(),
        rename: vi.fn(),
        remove: vi.fn(),
        restore: vi.fn(),
        setDefault: vi.fn(),
      },
      experimental_accountProfiles: {
        list: vi.fn(),
        create: vi.fn(),
        revoke: vi.fn(),
        logout: vi.fn(),
        signIn: {
          start: vi.fn(),
          status: vi.fn(),
          continue: vi.fn(),
          cancel: vi.fn(),
          capture: vi.fn(),
        },
      },
      captureCurrentAccount: vi.fn(),
    },
  },
}));
const profileId = "profile_00000000-0000-4000-8000-000000000001";
function registry(
  hostId = "host-a",
  displayName = "Alpha",
): ProviderAccountRegistryResponse {
  return providerAccountRegistryResponseSchema.parse({
    hostId,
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
    entries: [
      {
        bindingId: "binding-a",
        accountRef: "binding-a",
        hostId,
        providerId: "codex",
        revision: 1,
        profileKind: "registered",
        profileId,
        createdAt: 1,
        revokedAt: null,
        displayName,
        removedAt: null,
        isDefault: false,
      },
    ],
  });
}
const scope = {
  environmentId: "env-a",
  expectedHostId: "host-a",
  providerId: "codex",
};
let state = registry();
beforeEach(() => {
  vi.clearAllMocks();
  hostState.singleConnected = false;
  vi.mocked(sdk.experimental_quota.inventory).mockResolvedValue({
    availability: "ready",
    snapshots: [],
  });
  vi.mocked(sdk.system.providerStates).mockResolvedValue({ providers: [] });
  sessionStorage.clear();
  state = registry();
  vi.mocked(sdk.providers.experimental_accountRegistry.list).mockImplementation(
    async (args) =>
      args.expectedHostId === "host-a" ? state : registry("host-b", "Beta"),
  );
  vi.mocked(sdk.providers.experimental_accountProfiles.list).mockImplementation(
    async (args) => ({
      hostId: args.expectedHostId ?? "host-a",
      providerId: "codex",
      profiles: [{ profileId, state: "registered" }],
    }),
  );
  vi.mocked(
    sdk.providers.experimental_accountProfiles.create,
  ).mockImplementation(async (args) => ({
    hostId: args.expectedHostId ?? "host-a",
    providerId: "codex",
    profileId,
  }));
  vi.mocked(
    sdk.providers.experimental_accountRegistry.rename,
  ).mockImplementation(async (args) => {
    state = {
      ...state,
      entries: state.entries.map((row) => ({
        ...row,
        displayName: args.displayName,
      })),
    };
    return state;
  });
  vi.mocked(
    sdk.providers.experimental_accountRegistry.setDefault,
  ).mockImplementation(async (args) => {
    state = {
      ...state,
      defaultAccountRef: args.accountRef,
      entries: state.entries.map((row) => ({
        ...row,
        isDefault: row.accountRef === args.accountRef,
      })),
    };
    return state;
  });
  vi.mocked(
    sdk.providers.experimental_accountRegistry.remove,
  ).mockImplementation(async () => {
    state = {
      ...state,
      entries: state.entries.map((row) => ({ ...row, removedAt: 10 })),
    };
    return state;
  });
  vi.mocked(
    sdk.providers.experimental_accountRegistry.restore,
  ).mockImplementation(async () => {
    state = {
      ...state,
      entries: state.entries.map((row) => ({ ...row, removedAt: null })),
    };
    return state;
  });
});
afterEach(cleanup);
it("reuses directory counts on return but rechecks an opened account", async () => {
  const client = new QueryClient();
  function Row({ selected }: { selected: boolean }) {
    const query = useProviderAccountRegistry(
      scope,
      selected ? true : "directory",
    );
    return <span>{query.data?.providerId}</span>;
  }
  const show = (selected: boolean) =>
    render(
      <QueryClientProvider client={client}>
        <Row selected={selected} />
      </QueryClientProvider>,
    );
  const first = show(false);
  await screen.findByText("codex");
  first.unmount();
  const second = show(false);
  expect(screen.getByText("codex")).toBeTruthy();
  expect(sdk.providers.experimental_accountRegistry.list).toHaveBeenCalledTimes(
    1,
  );
  second.unmount();
  show(true);
  await waitFor(() =>
    expect(
      sdk.providers.experimental_accountRegistry.list,
    ).toHaveBeenCalledTimes(2),
  );
});
it.each([
  ["pi", "Run `pi` on the machine to sign in.", "pi"],
  ["openrouter", "", /Настройки → Плагины → OpenRouter/],
  [
    "hermes",
    "Sign in to Hermes on the machine, then reload.",
    /Войдите в Hermes/,
  ],
] as const)(
  "shows connection help for %s without creating a profile",
  async (providerId, signInHint, expected) => {
    state = {
      ...state,
      providerId,
      entries: [],
      capabilities: { ...state.capabilities, isolatedProfiles: false },
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <AccountWorkspace
          scope={{ ...scope, providerId }}
          providerLabel="Hermes"
          signInHint={signInHint}
          workspace
          disabled={false}
        />
      </QueryClientProvider>,
    );
    const help = await screen.findByRole("button", { name: "Как подключить" });
    expect(
      screen.queryByRole("button", { name: /Добавить аккаунт/ }),
    ).toBeNull();
    fireEvent.click(help);
    expect(screen.getByText(expected)).toBeTruthy();
    fireEvent.click(help);
    expect(help.getAttribute("aria-expanded")).toBe("false");
    expect(
      sdk.providers.experimental_accountProfiles.create,
    ).not.toHaveBeenCalled();
  },
);
it("shows profile sign-in beside workspace profiles without requiring the settings portal and keeps source login guards", async () => {
  state = { ...state, entries: [] };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AccountWorkspace scope={scope} workspace disabled={false} />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Входы профилей")).toBeTruthy();
  const login = await screen.findByRole("button", { name: "Войти" });
  expect(login.hasAttribute("disabled")).toBe(true);
  expect(login.closest("[data-workspace-profile-auth]")).not.toBeNull();
  expect(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.create,
  ).not.toHaveBeenCalled();
});
it("opens a named add-account dialog without creating a profile and respects the server sign-in blocker", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AccountWorkspace
        scope={scope}
        providerLabel="Codex"
        workspace
        disabled={false}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "＋ Добавить аккаунт" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Добавить аккаунт",
  });
  const name = await screen.findByRole("textbox", {
    name: "Название аккаунта",
  });
  fireEvent.change(name, { target: { value: "Рабочий" } });
  expect(dialog.textContent).toContain("Добавить аккаунт Codex");
  expect(
    dialog.querySelector("button[type=submit]")?.hasAttribute("disabled"),
  ).toBe(true);
  expect(
    sdk.providers.experimental_accountProfiles.create,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).not.toHaveBeenCalled();
});
it("retries named account sign-in without recreating the profile or changing its exact request scope", async () => {
  const onConnectHandled = vi.fn();
  state = providerAccountRegistryResponseSchema.parse({
    ...state,
    policy: {
      ...state.policy,
      signIn: {
        ...state.policy.signIn,
        publicStartEnabled: true,
        startBlocker: null,
      },
    },
  });
  vi.mocked(sdk.providers.experimental_accountProfiles.signIn.start)
    .mockRejectedValueOnce(new Error("lost response"))
    .mockResolvedValueOnce({
      runId: "named-run",
      hostId: scope.expectedHostId,
      providerId: "codex",
      profileId,
      generation: 1,
      state: "waiting",
      deadlineAt: Date.now() + 60000,
      quiescent: false,
      reason: null,
      capturedBindingId: null,
    });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AccountWorkspace
        scope={scope}
        providerLabel="Codex"
        workspace
        disabled={false}
        connectRequested
        onConnectHandled={onConnectHandled}
      />
    </QueryClientProvider>,
  );
  const input = await screen.findByRole("textbox", {
    name: "Название аккаунта",
  });
  fireEvent.change(input, { target: { value: "Рабочий" } });
  const form = input.closest("form")!;
  fireEvent.submit(form);
  await screen.findAllByRole("alert");
  await waitFor(() =>
    expect(
      form.querySelector("button[type=submit]")?.hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.submit(form);
  await waitFor(() =>
    expect(
      sdk.providers.experimental_accountProfiles.signIn.start,
    ).toHaveBeenCalledTimes(2),
  );
  expect(
    sdk.providers.experimental_accountProfiles.create,
  ).toHaveBeenCalledExactlyOnceWith({ ...scope, displayName: "Рабочий" });
  const calls = vi.mocked(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).mock.calls;
  expect(calls[0]?.[0]).toEqual(calls[1]?.[0]);
  expect(calls[0]?.[0]).toMatchObject({
    environmentId: scope.environmentId,
    expectedHostId: scope.expectedHostId,
    profileId,
  });
  expect(
    JSON.parse(
      sessionStorage.getItem("bb.account.signIn." + JSON.stringify(scope))!,
    ).displayName,
  ).toBe("Рабочий");
  await waitFor(() => expect(onConnectHandled).toHaveBeenCalledOnce());
});
it("shows the workspace limit policy without creating or replacing an account", async () => {
  state = { ...registry(), entries: [] };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AccountWorkspace scope={scope} workspace disabled={false} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /При лимите/ }));
  expect(
    (
      (await screen.findByRole("radio", {
        name: "Спросить",
      })) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(sdk.providers.captureCurrentAccount).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountRegistry.setDefault,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.create,
  ).not.toHaveBeenCalled();
});
it("shows the connected ChatGPT email and loads models without a CLI binding", async () => {
  state = {
    ...registry(),
    providerId: "chatgpt",
    entries: [],
    capabilities: {
      accountBinding: false,
      isolatedProfiles: false,
      registryMetadata: false,
      logout: false,
    },
  };
  vi.mocked(sdk.system.providerStates).mockResolvedValue({
    providers: [
      {
        providerId: "chatgpt",
        displayName: "ChatGPT",
        status: "ready",
        statusMessage: null,
        accountEmail: "chat@example.org",
        planLabel: "Existing connection",
        installedVersion: "1",
        minimumSupportedVersion: null,
        canInstall: false,
        canUpdate: false,
        loginCommand: null,
        localLoginCommand: null,
        internal_DO_NOT_USE_guidedSignIn: false,
        internal_DO_NOT_USE_setupGuidePlanLabel: null,
      },
    ],
  });
  vi.mocked(sdk.providers.models).mockResolvedValue({
    providers: [],
    permissionCeiling: "accept-edits",
    models: [
      {
        id: "existing-model",
        model: "existing-model",
        displayName: "Existing model",
        description: "",
        supportedReasoningEfforts: [],
        defaultReasoningEffort: "medium",
        reasoningDiscovery: "known",
        isDefault: true,
      },
    ],
    selectedOnlyModels: [],
    modelLoadError: null,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AccountWorkspace
        scope={{ ...scope, providerId: "chatgpt" }}
        workspace
        disabled={false}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Настройки chat@example.org" });
  expect(screen.getAllByText("chat@example.org")).toHaveLength(2);
  expect(screen.queryByText("Текущий CLI")).toBeNull();
  await waitFor(() =>
    expect(sdk.providers.models).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: scope.expectedHostId,
        providerId: "chatgpt",
      }),
    ),
  );
});
it("shows the existing current CLI without creating a binding and reads its catalog only after explicit selection", async () => {
  state = { ...registry(), entries: [] };
  const observedAt = Date.now();
  vi.mocked(sdk.experimental_quota.inventory).mockResolvedValue({
    availability: "ready",
    snapshots: [
      quotaSnapshotSchema.parse({
        schemaVersion: 1,
        snapshotId: "a".repeat(64),
        target: {
          machineId: scope.expectedHostId,
          providerId: scope.providerId,
          pluginId: "provider-codex",
          resourceId: "native-cli",
          accountKey: "account-a",
        },
        label: "Current CLI",
        sourceLabel: "Codex",
        quotaOwnerKey: "account-a",
        observedAt,
        status: "observed",
        refreshSupported: false,
        refreshError: null,
        windows: [
          {
            id: "weekly",
            kind: "weekly",
            model: null,
            durationSeconds: 604800,
            state: "known",
            usedPercent: 94,
            utilizationPrecision: "approximate",
            observedAt,
            utilizationObservedAt: null,
            utilizationSource: "legacy",
            measurementSource: "legacy",
            resetsAt: new Date(observedAt + 3600000).toISOString(),
          },
        ],
      }),
    ],
  });
  vi.mocked(sdk.system.providerStates).mockResolvedValue({
    providers: [
      {
        providerId: "codex",
        displayName: "Codex",
        status: "ready",
        statusMessage: null,
        accountEmail: null,
        planLabel: "Existing connection",
        installedVersion: "1",
        minimumSupportedVersion: null,
        canInstall: false,
        canUpdate: false,
        loginCommand: null,
        localLoginCommand: null,
        internal_DO_NOT_USE_guidedSignIn: false,
        internal_DO_NOT_USE_setupGuidePlanLabel: null,
      },
    ],
  });
  vi.mocked(sdk.providers.models).mockResolvedValue({
    providers: [],
    permissionCeiling: "accept-edits",
    models: [
      {
        id: "existing-model",
        model: "existing-model",
        displayName: "Existing model",
        description: "",
        supportedReasoningEfforts: [],
        defaultReasoningEffort: "medium",
        reasoningDiscovery: "known",
        isDefault: true,
      },
    ],
    selectedOnlyModels: [],
    modelLoadError: null,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const actions = createRef<ProviderAccountActions>();
  const view = render(
    <QueryClientProvider client={client}>
      <AccountWorkspace
        scope={scope}
        workspace
        disabled={false}
        actionRef={actions}
      />
    </QueryClientProvider>,
  );
  const select = await screen.findByRole("button", {
    name: "Настройки Текущий CLI",
  });
  await screen.findByText("≈ 6%");
  vi.mocked(sdk.system.providerStates).mockClear();
  vi.mocked(sdk.experimental_quota.inventory).mockClear();
  await act(async () => {
    await actions.current!.checkConnection();
  });
  expect(sdk.system.providerStates).toHaveBeenCalledExactlyOnceWith({
    providerId: scope.providerId,
    hostId: scope.expectedHostId,
    signal: expect.any(AbortSignal),
  });
  expect(sdk.experimental_quota.inventory).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(select.hasAttribute("disabled")).toBe(false));
  await screen.findByRole("switch", { name: "Existing model в меню" });
  fireEvent.click(select);
  const catalogAction = await screen.findByRole("button", { name: "Модели" });
  fireEvent.click(catalogAction);
  await screen.findByRole("switch", { name: "Existing model в меню" });
  expect(sdk.providers.models).toHaveBeenCalledWith({
    hostId: "host-a",
    providerId: "codex",
    signal: expect.any(AbortSignal),
  });
  expect(sdk.providers.captureCurrentAccount).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountRegistry.setDefault,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.create,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).not.toHaveBeenCalled();
  view.rerender(
    <QueryClientProvider client={client}>
      <AccountWorkspace
        scope={scope}
        workspace
        disabled={false}
        contextUnavailable
      />
    </QueryClientProvider>,
  );
  expect(screen.queryByRole("switch")).toBeNull();
});
it("loads the sole connected machine in workspace view without an invisible setup step", async () => {
  hostState.singleConnected = true;
  vi.mocked(sdk.environments.list).mockResolvedValue([
    makeEnvironment({ id: scope.environmentId, hostId: scope.expectedHostId }),
  ]);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ProviderAccountsSettings
        disabled={false}
        workspace
        selectedProviderId="codex"
      />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(
      within(screen.getByRole("table", { name: "Аккаунты" })).getByText(
        "Alpha",
      ),
    ).toBeTruthy();
  });
  expect(sdk.providers.experimental_accountRegistry.list).toHaveBeenCalledWith(
    expect.objectContaining(scope),
  );
  expect(
    sdk.providers.experimental_accountProfiles.create,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).not.toHaveBeenCalled();
});

it("shows explicit workspace/provider placeholders and only reads the chosen scope after selection", async () => {
  vi.mocked(sdk.environments.list).mockResolvedValue([
    makeEnvironment({
      id: scope.environmentId,
      hostId: scope.expectedHostId,
      name: "Account workspace",
    }),
  ]);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ProviderAccountsSettings disabled={false} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Окружение аккаунта" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  const choose = screen.getByRole("button", { name: "Окружение аккаунта" });
  expect(choose.textContent).toContain("Выберите окружение");
  expect(
    screen.getByRole("button", { name: "Провайдер аккаунта" }).textContent,
  ).toContain("Выберите провайдера");
  expect(
    sdk.providers.experimental_accountRegistry.list,
  ).not.toHaveBeenCalled();
  fireEvent.keyDown(choose, { key: "Enter" });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /Account workspace/ }),
  );
  expect(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.create,
  ).not.toHaveBeenCalled();
});
it("keeps the complete workspace layout before scope selection without reading accounts or starting authentication", async () => {
  const onConnectRequest = vi.fn();
  vi.mocked(sdk.environments.list).mockResolvedValue([
    makeEnvironment({ id: "env-a", hostId: "host-a" }),
  ]);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ProviderAccountsSettings
        workspace
        disabled={false}
        selectedProviderId="codex"
        settingsTarget={document.body}
        onConnectRequest={onConnectRequest}
      />
    </QueryClientProvider>,
  );
  await screen.findByText(
    "Выберите машину, чтобы открыть общий каталог провайдера.",
  );
  expect(screen.getByRole("table", { name: "Аккаунты" })).toBeTruthy();
  expect(
    screen.getByRole("heading", { name: "Модели в меню чата" }),
  ).toBeTruthy();
  expect(
    sdk.providers.experimental_accountRegistry.list,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.list,
  ).not.toHaveBeenCalled();
  expect(sdk.providers.models).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "＋ Добавить аккаунт" }));
  expect(onConnectRequest).toHaveBeenCalledOnce();
  const machine = screen.getByRole("button", { name: "Машина аккаунтов" });
  await waitFor(() => expect(machine.hasAttribute("disabled")).toBe(false));
  fireEvent.keyDown(machine, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Machine A" }));
  await waitFor(() =>
    expect(
      sdk.providers.experimental_accountRegistry.list,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: "env-a",
        expectedHostId: "host-a",
        providerId: "codex",
      }),
    ),
  );
  expect(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).not.toHaveBeenCalled();
});
it("loads the workspace catalog only for the selected default binding and preserves the account when its catalog fails", async () => {
  state = {
    ...registry(),
    defaultAccountRef: "binding-a",
    entries: registry().entries.map((entry) => ({ ...entry, isDefault: true })),
  };
  vi.mocked(sdk.providers.models).mockResolvedValue({
    providers: [],
    permissionCeiling: "accept-edits",
    models: [
      {
        id: "model-a",
        model: "model-a",
        displayName: "Model A",
        description: "",
        supportedReasoningEfforts: [],
        defaultReasoningEffort: "medium",
        reasoningDiscovery: "known",
        isDefault: true,
      },
    ],
    selectedOnlyModels: [],
    modelLoadError: null,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <AccountWorkspace scope={scope} workspace disabled={false} />
    </QueryClientProvider>,
  );
  await screen.findByRole("switch", { name: "Model A в меню" });
  expect(sdk.providers.models).toHaveBeenCalledWith({
    environmentId: "env-a",
    providerId: "codex",
    accountBindingId: "binding-a",
    signal: expect.any(AbortSignal),
  });
  vi.mocked(sdk.providers.models).mockRejectedValue(new Error("unavailable"));
  fireEvent.click(screen.getByRole("button", { name: "Обновить список" }));
  await screen.findByText(
    "Не удалось обновить модели. Показан последний список.",
  );
  expect(screen.getByRole("switch", { name: "Model A в меню" })).toBeTruthy();
  expect(
    sdk.providers.experimental_accountRegistry.setDefault,
  ).not.toHaveBeenCalled();
  view.rerender(
    <QueryClientProvider client={client}>
      <AccountWorkspace
        scope={scope}
        workspace
        disabled={false}
        contextUnavailable
      />
    </QueryClientProvider>,
  );
  expect(screen.queryByRole("switch")).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Обновить список" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

function mount(contextUnavailable = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const node = (s: typeof scope) => (
    <QueryClientProvider client={client}>
      <AccountWorkspace
        key={JSON.stringify(s)}
        scope={s}
        disabled={false}
        contextUnavailable={contextUnavailable}
      />
    </QueryClientProvider>
  );
  const view = render(node(scope));
  return { ...view, show: (s: typeof scope) => view.rerender(node(s)) };
}
it("keeps workspace controls in settings without retargeting the account scope", async () => {
  sessionStorage.setItem(
    "bb.providerAccounts.selection",
    JSON.stringify({
      environmentId: scope.environmentId,
      providerId: scope.providerId,
      hostId: scope.expectedHostId,
    }),
  );
  vi.mocked(sdk.environments.list).mockResolvedValue([
    makeEnvironment({ id: scope.environmentId, hostId: scope.expectedHostId }),
  ]);
  const target = document.createElement("section");
  document.body.appendChild(target);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  try {
    const view = render(
      <QueryClientProvider client={client}>
        <ProviderAccountsSettings
          disabled={false}
          workspace
          selectedProviderId="codex"
          settingsTarget={target}
        />
      </QueryClientProvider>,
    );
    await screen.findByRole("table", { name: "Аккаунты" });
    expect(view.container.querySelector("[data-account-scope]")).toBeNull();
    expect(target.querySelector("[data-account-scope]")).toBeNull();
    expect(view.container.querySelector("[data-account-machine]")).toBeNull();
    expect(target.querySelector("[data-account-machine]")).not.toBeNull();
    expect(view.container.textContent).not.toContain("Сбросить выбор");
    expect(
      vi
        .mocked(sdk.providers.experimental_accountRegistry.list)
        .mock.calls.every(
          ([args]) =>
            args.expectedHostId === scope.expectedHostId &&
            args.environmentId === scope.environmentId,
        ),
    ).toBe(true);
    expect(
      sdk.providers.experimental_accountProfiles.create,
    ).not.toHaveBeenCalled();
    expect(
      sdk.providers.experimental_accountProfiles.signIn.start,
    ).not.toHaveBeenCalled();
  } finally {
    cleanup();
    target.remove();
  }
});

it("keeps the saved machine scope after a workspace moves and changes it only after explicit confirmation", async () => {
  sessionStorage.setItem(
    "bb.providerAccounts.selection",
    JSON.stringify({
      environmentId: scope.environmentId,
      providerId: scope.providerId,
      hostId: scope.expectedHostId,
    }),
  );
  vi.mocked(sdk.environments.list).mockResolvedValue([
    makeEnvironment({ id: scope.environmentId, hostId: scope.expectedHostId }),
  ]);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ProviderAccountsSettings disabled={false} />
    </QueryClientProvider>,
  );
  await screen.findByDisplayValue("Alpha");
  vi.mocked(sdk.environments.list).mockResolvedValue([
    makeEnvironment({ id: scope.environmentId, hostId: "host-b" }),
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Обновить окружения" }));
  await screen.findByText(/Окружение перенесено/);
  expect(
    screen
      .getByRole("button", { name: "Создать профиль" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    vi
      .mocked(sdk.providers.experimental_accountRegistry.list)
      .mock.calls.every(([args]) => args.expectedHostId === "host-a"),
  ).toBe(true);
  expect(
    JSON.parse(sessionStorage.getItem("bb.providerAccounts.selection")!).hostId,
  ).toBe("host-a");
  fireEvent.click(
    screen.getByRole("button", { name: "Использовать новую машину" }),
  );
  await screen.findByDisplayValue("Beta");
  expect(
    JSON.parse(sessionStorage.getItem("bb.providerAccounts.selection")!).hostId,
  ).toBe("host-b");
  expect(
    sdk.providers.experimental_accountProfiles.create,
  ).not.toHaveBeenCalled();
});
it("keeps exact-run status and cancellation available when the original workspace registry is unavailable", async () => {
  sessionStorage.setItem(
    "bb.account.signIn." + JSON.stringify(scope),
    JSON.stringify({
      profileId,
      clientRequestId: "client-exact",
      runId: "run-exact",
    }),
  );
  vi.mocked(sdk.providers.experimental_accountRegistry.list).mockRejectedValue(
    new Error("Original workspace moved"),
  );
  const settled = {
    runId: "run-exact",
    hostId: scope.expectedHostId,
    providerId: "codex" as const,
    profileId,
    generation: 1,
    deadlineAt: Date.now() + 60_000,
    quiescent: true,
    reason: null,
    capturedBindingId: null,
  };
  vi.mocked(
    sdk.providers.experimental_accountProfiles.signIn.status,
  ).mockResolvedValue({ ...settled, state: "awaiting_capture" });
  vi.mocked(
    sdk.providers.experimental_accountProfiles.signIn.cancel,
  ).mockResolvedValue({ ...settled, state: "cancelled" });
  mount(true);
  fireEvent.click(
    await screen.findByRole("button", { name: "Восстановить вход" }),
  );
  const capture = await screen.findByRole("button", {
    name: "Завершить подтверждение",
  });
  expect(capture.hasAttribute("disabled")).toBe(true);
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Отменить вход" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Отменить вход" }));
  await waitFor(() =>
    expect(
      sdk.providers.experimental_accountProfiles.signIn.cancel,
    ).toHaveBeenCalledWith({ runId: "run-exact" }),
  );
  expect(
    sdk.providers.experimental_accountProfiles.signIn.capture,
  ).not.toHaveBeenCalled();
});
it("pins metadata and profile creation to the selected host and keeps source-disabled login/logout unavailable", async () => {
  state = {
    ...state,
    entries: state.entries.map((e) => ({
      ...e,
      profileId: "profile_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    })),
  };
  mount();
  await screen.findByDisplayValue("Alpha");
  const login = await screen.findByRole("button", { name: "Войти" });
  expect(login.hasAttribute("disabled")).toBe(true);
  expect(
    screen.getByRole("button", { name: "Выйти" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Создать профиль" }));
  await waitFor(() =>
    expect(
      sdk.providers.experimental_accountProfiles.create,
    ).toHaveBeenCalledWith(scope),
  );
  expect(sdk.providers.experimental_accountProfiles.list).toHaveBeenCalledWith(
    expect.objectContaining(scope),
  );
  expect(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.logout,
  ).not.toHaveBeenCalled();
});
it("routes rename, default, hide and restore through immutable account refs without native credential actions", async () => {
  mount();
  const input = await screen.findByDisplayValue("Alpha");
  fireEvent.change(input, { target: { value: "Work" } });
  fireEvent.submit(input.closest("form")!);
  await waitFor(() =>
    expect(
      sdk.providers.experimental_accountRegistry.rename,
    ).toHaveBeenCalledWith({
      ...scope,
      accountRef: "binding-a",
      displayName: "Work",
    }),
  );
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "По умолчанию" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "По умолчанию" }));
  await waitFor(() => expect(state.defaultAccountRef).toBe("binding-a"));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Скрыть" }).hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Скрыть" }));
  await screen.findByRole("button", { name: "Вернуть" });
  fireEvent.click(screen.getByRole("button", { name: "Вернуть" }));
  await waitFor(() =>
    expect(
      sdk.providers.experimental_accountRegistry.restore,
    ).toHaveBeenCalledWith({ ...scope, accountRef: "binding-a" }),
  );
  expect(
    sdk.providers.experimental_accountProfiles.revoke,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.logout,
  ).not.toHaveBeenCalled();
  expect(sdk.providers.captureCurrentAccount).not.toHaveBeenCalled();
});
it("does not retarget an in-flight create or overwrite another workspace after a scope switch", async () => {
  let finish!: (
    value: Awaited<
      ReturnType<typeof sdk.providers.experimental_accountProfiles.create>
    >,
  ) => void;
  vi.mocked(
    sdk.providers.experimental_accountProfiles.create,
  ).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const h = mount();
  await screen.findByDisplayValue("Alpha");
  fireEvent.click(screen.getByRole("button", { name: "Создать профиль" }));
  await waitFor(() =>
    expect(
      sdk.providers.experimental_accountProfiles.create,
    ).toHaveBeenCalledTimes(1),
  );
  h.show({ ...scope, environmentId: "env-b", expectedHostId: "host-b" });
  await screen.findByDisplayValue("Beta");
  await act(async () =>
    finish({ hostId: "host-a", providerId: "codex", profileId }),
  );
  expect(screen.queryByDisplayValue("Alpha")).toBeNull();
  expect(screen.getByDisplayValue("Beta")).toBeDefined();
  expect(
    sdk.providers.experimental_accountProfiles.create,
  ).toHaveBeenCalledWith(scope);
});
it("renders a safe owner-denial state and never exposes the underlying error text", async () => {
  vi.mocked(sdk.providers.experimental_accountRegistry.list).mockRejectedValue(
    new Error("PRIVATE-ERROR-CANARY"),
  );
  mount();
  await screen.findByRole("alert");
  expect(document.body.textContent).not.toContain("PRIVATE-ERROR-CANARY");
  expect(
    sdk.providers.experimental_accountProfiles.list,
  ).not.toHaveBeenCalled();
});
it("retries an explicit native logout with the same request ID after a lost response and never substitutes revocation", async () => {
  state = providerAccountRegistryResponseSchema.parse({
    ...state,
    capabilities: { ...state.capabilities, logout: true },
    policy: {
      ...state.policy,
      signIn: {
        ...state.policy.signIn,
        publicStartEnabled: true,
        startBlocker: null,
      },
      logout: { supported: true },
    },
  });
  vi.mocked(sdk.providers.experimental_accountProfiles.logout)
    .mockRejectedValueOnce(new Error("RESPONSE-LOST-CANARY"))
    .mockResolvedValueOnce({
      operation: "logout",
      runId: "logout-exact",
      hostId: scope.expectedHostId,
      providerId: "codex",
      profileId,
      generation: 1,
      state: "logged_out",
      deadlineAt: Date.now() + 60_000,
      quiescent: true,
      reason: null,
      capturedBindingId: null,
    });
  mount();
  const logout = await screen.findByRole("button", { name: "Выйти" });
  expect(screen.queryByRole("button", { name: "Войти" })).toBeNull();
  fireEvent.click(logout);
  await screen.findByRole("alert");
  expect(document.body.textContent).not.toContain("RESPONSE-LOST-CANARY");
  await waitFor(() => expect(logout.hasAttribute("disabled")).toBe(false));
  fireEvent.click(logout);
  await waitFor(() =>
    expect(
      sdk.providers.experimental_accountProfiles.logout,
    ).toHaveBeenCalledTimes(2),
  );
  const [first, second] = vi.mocked(
    sdk.providers.experimental_accountProfiles.logout,
  ).mock.calls;
  expect(first?.[0]).toEqual(second?.[0]);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Выйти" })).toBeNull(),
  );
  expect(first?.[0]).toMatchObject({
    ...scope,
    profileId,
    clientRequestId: expect.any(String),
  });
  expect(
    sdk.providers.experimental_accountProfiles.revoke,
  ).not.toHaveBeenCalled();
  expect(sdk.providers.captureCurrentAccount).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(
      sessionStorage.getItem("bb.account.signIn." + JSON.stringify(scope)),
    ).toBeNull(),
  );
});
it("recovers the exact saved sign-in after remount without persisting its device code and expires the prompt", async () => {
  const key = "bb.account.signIn." + JSON.stringify(scope);
  sessionStorage.setItem(
    key,
    JSON.stringify({
      profileId,
      clientRequestId: "client-exact",
      runId: "run-exact",
    }),
  );
  const deadlineAt = Date.now() + 60_000;
  vi.mocked(
    sdk.providers.experimental_accountProfiles.signIn.status,
  ).mockResolvedValue({
    hostId: scope.expectedHostId,
    providerId: "codex",
    profileId,
    runId: "run-exact",
    generation: 1,
    state: "waiting",
    deadlineAt,
    quiescent: false,
    reason: null,
    capturedBindingId: null,
    prompt: {
      kind: "device-code",
      verificationUrl: "https://auth.openai.com/codex/device",
      userCode: "DEVICE-CANARY",
    },
  });
  const first = mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "Восстановить вход" }),
  );
  await screen.findByText("DEVICE-CANARY");
  expect(
    sdk.providers.experimental_accountProfiles.signIn.status,
  ).toHaveBeenCalledWith({ runId: "run-exact" });
  expect(sessionStorage.getItem(key)).not.toContain("DEVICE-CANARY");
  expect(sessionStorage.getItem(key)).not.toContain("verificationUrl");
  first.unmount();
  mount();
  const resume = await screen.findByRole("button", {
    name: "Восстановить вход",
  });
  expect(screen.queryByText("DEVICE-CANARY")).toBeNull();
  vi.useFakeTimers();
  try {
    await act(async () => {
      fireEvent.click(resume);
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText("DEVICE-CANARY")).toBeDefined();
    await act(async () => vi.advanceTimersByTimeAsync(60_001));
    expect(screen.queryByText("DEVICE-CANARY")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
  expect(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).not.toHaveBeenCalled();
  expect(
    sdk.providers.experimental_accountProfiles.signIn.capture,
  ).not.toHaveBeenCalled();
});
it("rejects recovery for another host without exposing its prompt", async () => {
  sessionStorage.setItem(
    "bb.account.signIn." + JSON.stringify(scope),
    JSON.stringify({
      profileId,
      clientRequestId: "client-exact",
      runId: "run-exact",
    }),
  );
  vi.mocked(
    sdk.providers.experimental_accountProfiles.signIn.status,
  ).mockResolvedValue({
    hostId: "host-b",
    providerId: "codex",
    profileId,
    runId: "run-exact",
    generation: 1,
    state: "waiting",
    deadlineAt: Date.now() + 60_000,
    quiescent: false,
    reason: null,
    capturedBindingId: null,
    prompt: {
      kind: "device-code",
      verificationUrl: "https://auth.openai.com/codex/device",
      userCode: "WRONG-HOST-CODE",
    },
  });
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "Восстановить вход" }),
  );
  await screen.findByRole("alert");
  expect(document.body.textContent).not.toContain("WRONG-HOST-CODE");
});
it("keeps the workspace snapshot on return while validating and isolates another host", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = (host: string) => (
    <QueryClientProvider client={client}>
      <AccountWorkspace
        key={host}
        scope={{ ...scope, expectedHostId: host }}
        workspace
        disabled={false}
      />
    </QueryClientProvider>
  );
  const first = render(view("host-a"));
  await screen.findAllByText("Alpha");
  first.unmount();
  await new Promise((resolve) => setTimeout(resolve, 10));
  vi.mocked(
    sdk.providers.experimental_accountRegistry.list,
  ).mockImplementationOnce(() => new Promise(() => {}));
  const next = render(view("host-a"));
  expect(screen.getAllByText("Alpha").length).toBeGreaterThan(0);
  expect(screen.getByText("Проверяем актуальность аккаунтов…")).toBeTruthy();
  next.rerender(view("host-b"));
  expect(screen.queryByText("Alpha")).toBeNull();
  await screen.findAllByText("Beta");
  next.unmount();
  client.clear();
});

it.each(["pi", "cursor", "hermes-agent", "openrouter"])(
  "reads %s from the chosen host and hides cached readiness on disconnect",
  async (providerId) => {
    state = {
      ...registry(),
      providerId,
      entries: [],
      capabilities: { ...registry().capabilities, isolatedProfiles: false },
    };
    vi.mocked(sdk.system.providerStates).mockResolvedValue({
      providers: [
        {
          providerId,
          displayName: "Codex",
          status: "ready",
          statusMessage: null,
          accountEmail: null,
          planLabel: "Existing connection",
          installedVersion: "1",
          minimumSupportedVersion: null,
          canInstall: false,
          canUpdate: false,
          loginCommand: null,
          localLoginCommand: null,
          internal_DO_NOT_USE_guidedSignIn: false,
          internal_DO_NOT_USE_setupGuidePlanLabel: null,
        },
      ],
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const actions = createRef<ProviderAccountActions>();
    render(
      <QueryClientProvider client={client}>
        <AccountWorkspace
          scope={{ ...scope, providerId }}
          workspace
          disabled={false}
          actionRef={actions}
        />
      </QueryClientProvider>,
    );
    await screen.findByText("Existing connection");
    expect(sdk.system.providerStates).toHaveBeenCalledWith({
      providerId,
      hostId: "host-a",
      signal: expect.any(AbortSignal),
    });
    state = {
      ...state,
      policy: {
        ...state.policy,
        host: { ...state.policy.host, connected: false, compatible: false },
      },
    };
    await act(async () => {
      await actions.current!.checkConnection();
    });
    await waitFor(() =>
      expect(screen.queryByText("Existing connection")).toBeNull(),
    );
    expect(screen.queryByText("Готов")).toBeNull();
  },
);

it("distinguishes confirmed Claude reconnect from create-only commands in a mocked terminal", async () => {
  const providerId = "claude-code";
  state = {
    ...state,
    providerId,
    entries: [],
    capabilities: { ...state.capabilities, isolatedProfiles: false },
  };
  vi.mocked(sdk.system.providerStates).mockResolvedValue({
    providers: [
      {
        providerId,
        displayName: "Claude Code",
        status: "ready",
        statusMessage: null,
        accountEmail: null,
        planLabel: null,
        installedVersion: "1",
        minimumSupportedVersion: null,
        canInstall: false,
        canUpdate: false,
        loginCommand: null,
        localLoginCommand: null,
        internal_DO_NOT_USE_guidedSignIn: false,
        internal_DO_NOT_USE_setupGuidePlanLabel: null,
      },
    ],
  });
  vi.mocked(sdk.providers.models).mockResolvedValue({
    providers: [],
    permissionCeiling: "accept-edits",
    modelLoadError: null,
    selectedOnlyModels: [],
    models: [
      {
        id: "sample",
        model: "sample",
        displayName: "Example",
        description: "",
        supportedReasoningEfforts: [],
        defaultReasoningEffort: "medium",
        reasoningDiscovery: "known",
        isDefault: true,
        sessionOptions: [
          {
            id: "claudeLocalProfile",
            label: "Claude Code · CLI",
            type: "select",
            value: "default",
            values: [
              { id: "default", label: "Default" },
              { id: "work", label: "work" },
              { id: "personal", label: "personal" },
            ],
          },
        ],
      },
    ],
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AccountWorkspace
        scope={{ ...scope, providerId }}
        providerLabel="Claude Code"
        workspace
        disabled={false}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("personal")).toBeTruthy();
  expect(screen.getByText("work")).toBeTruthy();
  fireEvent.click(
    await screen.findByRole("button", { name: /Добавить аккаунт/ }),
  );
  const input = screen.getByRole("textbox", { name: "Имя профиля" });
  fireEvent.change(input, { target: { value: "../wrong" } });
  expect(screen.queryByText(/claude auth login/)).toBeNull();
  fireEvent.change(input, { target: { value: "personal" } });
  expect(screen.queryByText(/claude auth login/)).toBeNull();
  expect(loginMocks.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: /Войти повторно/ }));
  expect(screen.getByText(/claude auth login/).textContent).toContain(
    "/.claude-ide-profiles/personal",
  );
  loginMocks.create.mockResolvedValue({
    id: "personal-login",
    hostId: scope.expectedHostId,
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Открыть вход в терминале" }),
  );
  expect((await screen.findByTestId("native-login")).textContent).toBe(
    "personal-login",
  );
  expect(loginMocks.create).toHaveBeenCalledWith(
    expect.objectContaining({
      start: {
        mode: "command",
        command: expect.stringContaining(
          'test -d "$HOME/.claude-ide-profiles/personal" && CLAUDE_CONFIG_DIR="$HOME/.claude-ide-profiles/personal" claude auth login',
        ),
      },
    }),
  );
  fireEvent.change(input, { target: { value: "work" } });
  expect(screen.queryByText(/claude auth login/)).toBeNull();
  expect(screen.queryByTestId("native-login")).toBeNull();
  fireEvent.change(input, { target: { value: "another" } });
  const newCommand = screen.getByText(/claude auth login/).textContent;
  expect(newCommand).toContain(
    'mkdir -m 700 "$HOME/.claude-ide-profiles/another" &&',
  );
  expect(newCommand).toContain('test ! -L "$HOME/.claude-ide-profiles"');
  fireEvent.click(
    screen.getByRole("button", { name: "Открыть вход в терминале" }),
  );
  await waitFor(() =>
    expect(loginMocks.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        start: { mode: "command", command: newCommand },
      }),
    ),
  );
  expect(
    sdk.providers.experimental_accountProfiles.signIn.start,
  ).not.toHaveBeenCalled();
});

it.each(["antigravity-acp", "kimi-code", "qwen-code"])(
  "opens the native %s sign-in only after an explicit click",
  async (id) => {
    const providerId = "acp-" + id;
    state = {
      ...state,
      providerId,
      entries: [],
      capabilities: { ...state.capabilities, isolatedProfiles: false },
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    loginMocks.callRpc.mockResolvedValue({ terminalId: "native" });
    loginMocks.get.mockResolvedValue({
      id: "native",
      hostId: scope.expectedHostId,
    });
    render(
      <QueryClientProvider client={client}>
        <AccountWorkspace
          scope={{ ...scope, providerId }}
          workspace
          disabled={false}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Вход в аккаунт" }),
    );
    expect(loginMocks.callRpc).not.toHaveBeenCalled();
    if (id === "antigravity-acp")
      expect(screen.getByText(/может заменить текущий/)).toBeTruthy();
    const button = screen.getByRole("button", {
      name:
        id === "antigravity-acp"
          ? "Войти через Google"
          : "Открыть вход в терминале",
    });
    fireEvent.click(button);
    fireEvent.click(button);
    expect((await screen.findByTestId("native-login")).textContent).toBe(
      "native",
    );
    expect(loginMocks.callRpc).toHaveBeenCalledTimes(1);
    expect(loginMocks.callRpc).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: "provider-acp",
        method: "startSubscriptionSignIn",
        input: { id, hostId: scope.expectedHostId },
      }),
    );
    expect(
      sdk.providers.experimental_accountProfiles.create,
    ).not.toHaveBeenCalled();
    vi.mocked(sdk.system.providerStates).mockClear();
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(loginMocks.callRpc).toHaveBeenCalledTimes(1);
    const quotaKey = ["workspace-quota-inventory"];
    const modelsKey = [
      "workspace-account-models",
      "env",
      scope.expectedHostId,
      providerId,
    ];
    client.setQueryData(quotaKey, { availability: "ready", snapshots: [] });
    client.setQueryData(modelsKey, []);
    fireEvent.click(screen.getByTestId("native-login"));
    expect(client.getQueryState(modelsKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(quotaKey)?.isInvalidated).toBe(true);
    expect(await screen.findByText(/Команда входа завершена/)).toBeTruthy();
    expect(screen.queryByTestId("native-login")).toBeNull();
    expect(screen.queryByText(/Завершите вход у провайдера/)).toBeNull();
    await waitFor(() =>
      expect(sdk.system.providerStates).toHaveBeenCalledWith(
        expect.objectContaining({ hostId: scope.expectedHostId, providerId }),
      ),
    );
    loginMocks.get.mockResolvedValue({
      id: "native",
      hostId: scope.expectedHostId,
      status: "exited",
      exitCode: 1,
    });
    fireEvent.click(button);
    expect(await screen.findByText(/Вход прерван/)).toBeTruthy();
    expect(screen.queryByTestId("native-login")).toBeNull();
    loginMocks.get.mockResolvedValue({ id: "native", hostId: "different" });
    fireEvent.click(button);
    expect(await screen.findByText(/Не удалось открыть вход/)).toBeTruthy();
    expect(screen.queryByTestId("native-login")).toBeNull();
  },
);

it.each([
  ["agy", "acp-antigravity-acp"],
  ["kimi", "acp-kimi-code"],
  ["qwen", "acp-qwen-code"],
] as const)(
  "opens only the named isolated %s login",
  async (family, providerId) => {
    state = {
      ...state,
      providerId,
      entries: [],
      capabilities: { ...state.capabilities, isolatedProfiles: false },
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    loginMocks.callRpc
      .mockResolvedValueOnce({
        providerId: "acp-" + family + "-isolated-personal",
        created: false,
      })
      .mockResolvedValueOnce({
        providerId: "acp-" + family + "-isolated-work",
        created: true,
      })
      .mockResolvedValueOnce({ terminalId: "isolated" });
    loginMocks.get.mockResolvedValue({
      id: "isolated",
      hostId: scope.expectedHostId,
    });
    const selectProfile = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <AccountWorkspace
          availableProviderIds={["acp-" + family + "-isolated-known"]}
          onSelectProfile={selectProfile}
          scope={{ ...scope, providerId }}
          workspace
          disabled={false}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Добавить аккаунт/ }),
    );
    const field = screen.getByRole("textbox", { name: "Имя профиля" });
    fireEvent.change(field, { target: { value: "../work" } });
    expect(screen.queryByText("Добавить профиль и войти")).toBeNull();
    fireEvent.change(field, { target: { value: "known" } });
    expect(
      screen.getByText("Добавить профиль и войти").hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByText("Открыть профиль"));
    expect(selectProfile).toHaveBeenCalledExactlyOnceWith(
      "acp-" + family + "-isolated-known",
    );
    expect(loginMocks.callRpc).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", { name: /Добавить аккаунт/ }),
    );
    const reopened = screen.getByRole("textbox", { name: "Имя профиля" });
    fireEvent.change(reopened, { target: { value: "personal" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Добавить профиль и войти" }),
    );
    expect(await screen.findByText(/Это имя уже занято/)).toBeTruthy();
    expect(loginMocks.callRpc).toHaveBeenCalledTimes(1);
    expect(loginMocks.get).not.toHaveBeenCalled();
    fireEvent.change(reopened, { target: { value: "work" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Добавить профиль и войти" }),
    );
    expect((await screen.findByTestId("native-login")).textContent).toBe(
      "isolated",
    );
    expect(reopened.hasAttribute("disabled")).toBe(true);
    expect(loginMocks.callRpc).toHaveBeenCalledTimes(3);
    expect(loginMocks.callRpc).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        method: "signInIsolatedAntigravity",
        input: {
          ...(family === "agy" ? {} : { family }),
          name: "work",
          hostId: scope.expectedHostId,
        },
      }),
    );
  },
);

it("reads, grants and detaches the project only for the selected isolated profile", async () => {
  const providerId = "acp-agy-isolated-work";
  state = {
    ...state,
    providerId,
    entries: [],
    capabilities: { ...state.capabilities, isolatedProfiles: false },
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const project = "/Users/Example/My Project";
  loginMocks.callRpc
    .mockResolvedValueOnce({ project: null })
    .mockResolvedValueOnce({ project })
    .mockResolvedValueOnce({ project: null });
  render(
    <QueryClientProvider client={client}>
      <AccountWorkspace
        scope={{ ...scope, providerId }}
        workspace
        disabled={false}
      />
    </QueryClientProvider>,
  );
  expect(
    await screen.findByRole("button", { name: "Настройки work" }),
  ).toBeTruthy();
  expect(screen.queryByText(/основному подключению машины/)).toBeNull();
  expect(screen.queryByText("Текущий CLI")).toBeNull();
  fireEvent.click(
    await screen.findByRole("button", { name: /Добавить аккаунт/ }),
  );
  expect(
    (
      (await screen.findByRole("textbox", {
        name: "Имя профиля",
      })) as HTMLInputElement
    ).value,
  ).toBe("");
  expect(screen.queryByRole("button", { name: "Доступ к проекту" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Закрыть добавление аккаунта" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Имя профиля" })).toBeNull(),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Настройки work" }),
  );
  expect(loginMocks.callRpc).not.toHaveBeenCalled();
  expect(screen.queryByText(/Используется текущий вход CLI/)).toBeNull();
  fireEvent.click(
    await screen.findByRole("button", { name: "Доступ к проекту" }),
  );
  fireEvent.change(
    await screen.findByRole("textbox", { name: "Полный путь к проекту" }),
    { target: { value: project } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Разрешить чтение" }));
  expect(await screen.findByText("Только чтение · " + project)).toBeTruthy();
  expect(loginMocks.callRpc).toHaveBeenLastCalledWith(
    expect.objectContaining({
      method: "isolatedAntigravityProject",
      input: { name: "work", hostId: scope.expectedHostId, project },
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Отключить доступ" }));
  expect(await screen.findByText("Доступ к файлам выключен")).toBeTruthy();
  expect(loginMocks.callRpc).toHaveBeenLastCalledWith(
    expect.objectContaining({
      input: { name: "work", hostId: scope.expectedHostId, project: null },
    }),
  );
  expect(loginMocks.get).not.toHaveBeenCalled();
});

it("shows only quota linked to the active registry revision", async () => {
  const primary = registry().entries[0]!;
  state = {
    ...registry(),
    entries: [
      primary,
      {
        ...primary,
        bindingId: "binding-b",
        accountRef: "binding-b",
        displayName: "Beta",
        revision: 2,
      },
    ],
  };
  const now = Date.now();
  vi.mocked(sdk.experimental_quota.inventory).mockResolvedValue({
    availability: "ready",
    profileLinks: [primary.accountRef, "binding-b"].map((accountRef) => ({
      accountRef,
      revision: 1,
      label: null,
      snapshotId: "b".repeat(64),
    })),
    snapshots: [
      quotaSnapshotSchema.parse({
        schemaVersion: 1,
        snapshotId: "b".repeat(64),
        target: {
          machineId: scope.expectedHostId,
          providerId: "codex",
          pluginId: "provider-codex",
          resourceId: "native",
          accountKey: "A",
        },
        label: "Codex",
        sourceLabel: "CLI",
        quotaOwnerKey: "A",
        observedAt: now,
        status: "observed",
        refreshSupported: false,
        refreshError: null,
        windows: [
          {
            id: "week",
            model: null,
            kind: "weekly",
            durationSeconds: 604800,
            state: "known",
            usedPercent: 22,
            utilizationPrecision: "approximate",
            observedAt: now,
            utilizationObservedAt: null,
            utilizationSource: "legacy",
            measurementSource: "legacy",
            resetsAt: null,
          },
        ],
      }),
    ],
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AccountWorkspace scope={scope} workspace disabled={false} />
    </QueryClientProvider>,
  );
  expect(
    (await screen.findByText("≈ 78%")).closest("li")?.textContent,
  ).toContain("Alpha");
  expect(screen.getByRole("row", { name: /Beta/ }).textContent).not.toContain(
    "78%",
  );
});
