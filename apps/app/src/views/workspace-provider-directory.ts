import { webProviderCatalog } from "@bb/domain";

export function workspaceProviderDirectory<T extends { id: string }>(
  providers: readonly T[],
) {
  const webIds = new Set<string>(webProviderCatalog.map((entry) => entry.id));
  return {
    connections: providers.filter((provider) => !webIds.has(provider.id)),
    web: webProviderCatalog.map((catalog) => ({
      catalog,
      provider: providers.find((provider) => provider.id === catalog.id),
    })),
  };
}
