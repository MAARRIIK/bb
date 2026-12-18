// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider, atom, createStore } from "jotai";
import { afterEach, expect, it, vi } from "vitest";
import { providerAccountRegistryResponseSchema } from "@bb/server-contract";
import { sdk } from "@/lib/sdk";
import { ProviderModelCatalog } from "./ProviderModelCatalog";

vi.mock("@/lib/sdk", () => ({ sdk: { providers: { models: vi.fn() } } }));
vi.mock("@/lib/model-menu-preference", async (original) => ({
  ...(await original<typeof import("@/lib/model-menu-preference")>()),
  modelMenuPreferenceAtom: atom([]),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const scope = {
  environmentId: "env-a",
  expectedHostId: "host-a",
  providerId: "codex",
};
function registry(bindingId: string) {
  return providerAccountRegistryResponseSchema.parse({
    hostId: "host-a",
    providerId: "codex",
    defaultAccountRef: bindingId,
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
        bindingId,
        accountRef: bindingId,
        hostId: "host-a",
        providerId: "codex",
        revision: 1,
        profileKind: "registered",
        profileId: "profile_00000000-0000-4000-8000-000000000001",
        createdAt: 1,
        revokedAt: null,
        displayName: bindingId,
        removedAt: null,
        isDefault: true,
      },
    ],
  });
}
function response(name: string) {
  return {
    providers: [],
    permissionCeiling: "accept-edits" as const,
    models: [
      {
        id: name,
        model: name,
        displayName: name,
        description: "",
        supportedReasoningEfforts: [],
        defaultReasoningEffort: "medium",
        reasoningDiscovery: "known" as const,
        isDefault: true,
      },
    ],
    selectedOnlyModels: [],
    modelLoadError: null,
  };
}
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const store = createStore();
  const node = (binding: string) => (
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <ProviderModelCatalog
          scope={scope}
          registry={registry(binding)}
          unavailable={false}
          ru
        />
      </QueryClientProvider>
    </Provider>
  );
  return { client, node };
}

it("retains the last catalog when the server reports a load error on refresh", async () => {
  vi.mocked(sdk.providers.models)
    .mockResolvedValueOnce(response("Model A"))
    .mockResolvedValueOnce({
      ...response("unused"),
      models: [],
      modelLoadError: { providerId: "codex", code: "timeout", detail: null },
    });
  const { node, client } = setup();
  render(node("binding-a"));
  await screen.findByRole("switch", { name: "Model A в меню" });
  fireEvent.click(screen.getByRole("button", { name: "Обновить список" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("switch", { name: "Model A в меню" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("последний список");
  client.clear();
});

it("reuses cached models on return and keeps account caches separate while sharing preferences", async () => {
  vi.mocked(sdk.providers.models).mockImplementation(async (args) => ({
    ...response("Shared"),
    models: [
      ...response("Shared").models,
      ...response(args?.accountBindingId === "binding-a" ? "Only A" : "Only B")
        .models,
    ],
  }));
  const { node, client } = setup();
  const view = render(node("binding-a"));
  const shared = await screen.findByRole("switch", { name: "Shared в меню" });
  fireEvent.click(shared);
  view.rerender(node("binding-b"));
  expect(screen.queryByRole("switch", { name: "Only A в меню" })).toBeNull();
  await screen.findByRole("switch", { name: "Only B в меню" });
  expect(
    screen
      .getByRole("switch", { name: "Shared в меню" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  for (let i = 0; i < 3; i++) {
    view.rerender(node("binding-a"));
    expect(
      screen
        .getByRole("switch", { name: "Shared в меню" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    view.rerender(node("binding-b"));
    expect(screen.getByRole("switch", { name: "Only B в меню" })).toBeTruthy();
  }
  await waitFor(() => expect(sdk.providers.models).toHaveBeenCalledTimes(2));
  client.clear();
});

it("does not show a late response from the previous account", async () => {
  let finish: (value: ReturnType<typeof response>) => void = () => {};
  const delayed = new Promise<ReturnType<typeof response>>((resolve) => {
    finish = resolve;
  });
  vi.mocked(sdk.providers.models).mockImplementation((args) =>
    args?.accountBindingId === "binding-a"
      ? delayed
      : Promise.resolve(response("Model B")),
  );
  const { node, client } = setup();
  const view = render(node("binding-a"));
  await waitFor(() => expect(sdk.providers.models).toHaveBeenCalledTimes(1));
  view.rerender(node("binding-b"));
  await screen.findByRole("switch", { name: "Model B в меню" });
  finish(response("Model A"));
  await waitFor(() =>
    expect(screen.queryByRole("switch", { name: "Model A в меню" })).toBeNull(),
  );
  expect(screen.getByRole("switch", { name: "Model B в меню" })).toBeTruthy();
  client.clear();
});

it("counts a ready native CLI alongside Codex 2 in the account overview", () => {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <ProviderModelCatalog
        scope={scope}
        registry={registry("Codex 2")}
        unavailable={false}
        ru
        presentation="overview"
        hasCurrentConnection
        currentConnection
      />
    </QueryClientProvider>,
  );
  expect(screen.getByText("2 профиля")).toBeTruthy();
  expect(screen.getByText("Готовы к работе · 2 из 2")).toBeTruthy();
  client.clear();
});

it("shows both Codex profiles during startup without declaring the CLI ready", () => {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <ProviderModelCatalog
        scope={scope}
        registry={registry("Codex 2")}
        unavailable={false}
        ru
        presentation="overview"
        hasCurrentConnection
        currentConnection={false}
        currentStatus="unknown"
      />
    </QueryClientProvider>,
  );
  expect(screen.getByText("2 профиля")).toBeTruthy();
  expect(screen.getByText("Проверяем вход CLI…")).toBeTruthy();
  expect(screen.queryByText("Готовы к работе · 2 из 2")).toBeNull();
  client.clear();
});
