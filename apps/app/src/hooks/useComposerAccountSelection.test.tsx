// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider, createStore } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  makeEnvironment,
  makeProviderInfo,
} from "@bb/test-helpers/domain-fixtures";
import {
  providerAccountRegistryResponseSchema,
  type ProviderAccountRegistryResponse,
} from "@bb/server-contract";
import { sdk } from "@/lib/sdk";
import { environmentQueryKey } from "@/hooks/queries/query-keys";
import { useComposerAccountSelection } from "./useComposerAccountSelection";

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useEnvironmentDetailRealtimeSubscription: () => undefined,
}));
vi.mock("@/lib/sdk", () => ({
  sdk: {
    providers: {
      catalog: vi.fn(),
      experimental_accountRegistry: { list: vi.fn() },
    },
    environments: { get: vi.fn() },
  },
}));
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  vi.mocked(sdk.providers.catalog).mockResolvedValue([
    {
      id: "codex",
      displayName: "Codex",
      pluginId: "provider-codex",
      pluginName: "Codex",
      pluginEnabled: true,
      enabled: true,
      available: true,
      logoUrl: null,
      info: makeProviderInfo({
        id: "codex",
        maintenance: {
          health: true,
          usage: true,
          installation: false,
          experimental_currentAccount: true,
          experimental_accountProfiles: true,
        },
      }),
    },
  ]);
  vi.mocked(sdk.environments.get).mockImplementation(
    async ({ environmentId }) =>
      makeEnvironment({ id: environmentId, hostId: "host-a" }),
  );
  vi.mocked(sdk.providers.experimental_accountRegistry.list).mockImplementation(
    async (scope) => registry(scope.expectedHostId),
  );
});
function registry(
  hostId: string,
  defaultAccountRef: string | null = "binding-a",
): ProviderAccountRegistryResponse {
  return providerAccountRegistryResponseSchema.parse({
    hostId,
    providerId: "codex",
    defaultAccountRef,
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
    entries: ["a", "b"].map((id) => ({
      bindingId: "binding-" + id,
      accountRef: "binding-" + id,
      hostId,
      providerId: "codex",
      revision: 1,
      profileKind: "current",
      profileId: null,
      createdAt: 1,
      revokedAt: null,
      displayName: id,
      removedAt: null,
      isDefault: defaultAccountRef === "binding-" + id,
    })),
  });
}
function mount(environmentId: string | null = "env-a", hostId?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const store = createStore();
  const view = renderHook(
    ({
      environmentId,
      hostId,
    }: {
      environmentId: string | null;
      hostId?: string;
    }) =>
      useComposerAccountSelection({
        enabled: true,
        providerId: "codex",
        environmentId,
        hostId,
      }),
    {
      initialProps: { environmentId, hostId },
      wrapper: ({ children }: { children: ReactNode }) => (
        <Provider store={store}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </Provider>
      ),
    },
  );
  return { ...view, client };
}
it("selects a machine account before provisioning without inventing an environment and isolates each host selection", async () => {
  vi.mocked(sdk.providers.experimental_accountRegistry.list).mockImplementation(
    async (scope) =>
      registry(
        scope.expectedHostId,
        scope.expectedHostId === "host-a" ? "binding-a" : "binding-b",
      ),
  );
  const h = mount(null, "host-a");
  await waitFor(() => expect(h.result.current.bindingId).toBe("binding-a"));
  expect(sdk.environments.get).not.toHaveBeenCalled();
  const first = vi.mocked(sdk.providers.experimental_accountRegistry.list).mock
    .calls[0]?.[0];
  expect(first).toMatchObject({
    expectedHostId: "host-a",
    providerId: "codex",
  });
  expect(first).not.toHaveProperty("environmentId");
  act(() => h.result.current.setValue("current"));
  act(() => h.rerender({ environmentId: null, hostId: "host-b" }));
  await waitFor(() => expect(h.result.current.bindingId).toBe("binding-b"));
  act(() => h.rerender({ environmentId: null, hostId: "host-a" }));
  await waitFor(() => expect(h.result.current.bindingId).toBeNull());
});

it("resolves the default binding before model admission and preserves explicit current versus a named account", async () => {
  const h = mount();
  await waitFor(() => expect(h.result.current.bindingId).toBe("binding-a"));
  expect(h.result.current.isLoading).toBe(false);
  act(() => h.result.current.setValue("current"));
  expect(h.result.current.bindingId).toBeNull();
  act(() => h.result.current.setValue("binding:binding-b"));
  expect(h.result.current.bindingId).toBe("binding-b");
  act(() => h.rerender({ environmentId: "env-b", hostId: undefined }));
  await waitFor(() => expect(h.result.current.bindingId).toBe("binding-a"));
  act(() => h.rerender({ environmentId: "env-a", hostId: undefined }));
  await waitFor(() => expect(h.result.current.bindingId).toBe("binding-b"));
});
it("keeps an unavailable selected binding instead of falling back to default or current", async () => {
  const h = mount();
  await waitFor(() => expect(h.result.current.bindingId).toBe("binding-a"));
  act(() => h.result.current.setValue("binding:removed"));
  expect(h.result.current.invalid).toBe(true);
  expect(h.result.current.bindingId).toBe("removed");
});
it("pins the original host and requires explicit confirmation after the same environment moves", async () => {
  const h = mount();
  await waitFor(() => expect(h.result.current.bindingId).toBe("binding-a"));
  await act(() =>
    h.client.setQueryData(
      environmentQueryKey("env-a"),
      makeEnvironment({ id: "env-a", hostId: "host-b", updatedAt: 100 }),
    ),
  );
  await waitFor(() => expect(h.result.current.contextChanged).toBe(true));
  expect(h.result.current.unavailable).toBe(true);
  expect(
    sdk.providers.experimental_accountRegistry.list,
  ).not.toHaveBeenCalledWith(
    expect.objectContaining({ expectedHostId: "host-b" }),
  );
  act(() => h.result.current.confirmContext());
  await waitFor(() => expect(h.result.current.data?.hostId).toBe("host-b"));
  expect(h.result.current.unavailable).toBe(false);
});
it("fails closed on owner registry denial rather than using an ambient account", async () => {
  vi.mocked(sdk.providers.experimental_accountRegistry.list).mockRejectedValue(
    new Error("Owner access required"),
  );
  const h = mount();
  await waitFor(() => expect(h.result.current.unavailable).toBe(true));
  expect(h.result.current.bindingId).toBeUndefined();
  expect(h.result.current.data).toBeUndefined();
});
