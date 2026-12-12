import { queryOptions, useQuery } from "@tanstack/react-query";
import type {
  ProviderAccountRegistryScope,
  ProviderAccountRegistryReadScope,
} from "@bb/server-contract";
import { providerAccountRegistryResponseSchema } from "@bb/server-contract";
import { sdk } from "@/lib/sdk";

export function useWorkspaceQuota(enabled = true) {
  return useQuery({
    queryKey: ["workspace-quota-inventory"],
    queryFn: () => sdk.experimental_quota.inventory({ live: true }),
    enabled,
    retry: false,
    refetchOnWindowFocus: "always",
    refetchInterval: 120_000,
    refetchIntervalInBackground: false,
  });
}

export type ProviderAccountScope = ProviderAccountRegistryScope & {
  providerId: string;
};
export type ProviderAccountReadScope = ProviderAccountRegistryReadScope & {
  providerId: string;
};
export function providerAccountRegistryQueryKey(
  scope: ProviderAccountReadScope | null,
) {
  return [
    "provider-account-registry",
    scope?.environmentId ?? null,
    scope?.expectedHostId ?? null,
    scope?.providerId ?? null,
  ] as const;
}
export function useProviderAccountRegistry(
  scope: ProviderAccountReadScope | null,
  retainWorkspace: boolean | "directory" = false,
) {
  return useQuery(providerAccountRegistryOptions(scope, retainWorkspace));
}
export function providerAccountRegistryOptions(
  scope: ProviderAccountReadScope | null,
  retainWorkspace: boolean | "directory" = false,
) {
  return queryOptions({
    queryKey: providerAccountRegistryQueryKey(scope),
    queryFn: async ({ signal }) => {
      if (scope === null) throw new Error("Select an account workspace first");
      const result = providerAccountRegistryResponseSchema.parse(
        await sdk.providers.experimental_accountRegistry.list({
          ...scope,
          signal,
        }),
      );
      if (
        result.hostId !== scope.expectedHostId ||
        result.providerId !== scope.providerId
      )
        throw new Error("Account registry context changed");
      return result;
    },
    enabled: scope !== null,
    retry: false,
    staleTime: retainWorkspace === "directory" ? 60_000 : 0,
    gcTime: retainWorkspace ? 5 * 60_000 : 0,
  });
}
