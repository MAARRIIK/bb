import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { atomFamily } from "jotai-family";
import { createTabScopedStorage } from "@/lib/browser-storage";
import { useEnvironment } from "@/hooks/queries/environment-queries";
import { useProviderAccountRegistry } from "@/hooks/queries/provider-account-queries";
import { systemProviderCatalogQueryKey } from "@/hooks/queries/query-keys";
import { sdk } from "@/lib/sdk";

const selections = atomFamily((scope: string) =>
  atomWithStorage(
    "bb.composer.account." + scope,
    "default",
    createTabScopedStorage<string>({
      parse: (value) =>
        value === "current" || value?.startsWith("binding:")
          ? value
          : "default",
      serialize: (value) => value,
    }),
    { getOnInit: true },
  ),
);

export function useComposerAccountSelection({
  enabled,
  providerId,
  environmentId,
  hostId = null,
}: {
  enabled: boolean;
  providerId: string | null;
  environmentId: string | null;
  hostId?: string | null;
}) {
  const requested =
    enabled &&
    providerId !== null &&
    (environmentId !== null || hostId !== null);
  const catalog = useQuery({
    queryKey: systemProviderCatalogQueryKey(),
    queryFn: () => sdk.providers.catalog(),
    enabled: requested,
    retry: false,
  });
  const provider = catalog.data?.find((row) => row.id === providerId);
  const supported =
    requested &&
    provider?.info?.maintenance.experimental_currentAccount === true;
  const environment = useEnvironment(environmentId, { enabled: supported });
  const [pin, setPin] = useState<{
    environmentId: string;
    hostId: string;
  } | null>(null);
  const observed =
    environment.data?.id === environmentId ? environment.data : null;
  if (observed && pin?.environmentId !== observed.id)
    setPin({ environmentId: observed.id, hostId: observed.hostId });
  const contextChanged =
    observed !== null &&
    pin?.environmentId === observed.id &&
    pin.hostId !== observed.hostId;
  const scope =
    supported &&
    providerId !== null &&
    (environmentId !== null
      ? environment.data?.id === environmentId
      : hostId !== null)
      ? {
          ...(environmentId !== null ? { environmentId } : {}),
          expectedHostId:
            environmentId === null
              ? hostId!
              : pin?.environmentId === environmentId
                ? pin.hostId
                : environment.data!.hostId,
          providerId,
        }
      : null;
  const registry = useProviderAccountRegistry(scope);
  const scopeKey = scope ? JSON.stringify(scope) : "";
  const [value, setValue] = useAtom(selections(scopeKey));
  const data = supported ? registry.data : undefined;
  const bindingId =
    value === "current"
      ? null
      : value.startsWith("binding:")
        ? value.slice(8)
        : (data?.defaultAccountRef ?? null);
  const entry = data?.entries.find((row) => row.accountRef === bindingId);
  const invalid =
    data !== undefined &&
    bindingId !== null &&
    (entry === undefined ||
      entry.requiresSignIn === true ||
      entry.removedAt !== null ||
      entry.revokedAt !== null);
  const isLoading =
    requested &&
    (catalog.isPending ||
      (supported &&
        ((environmentId !== null && environment.isPending) ||
          registry.isPending)));
  const providerUnavailable =
    requested &&
    catalog.isSuccess &&
    (!provider || !provider.enabled || !provider.available);
  const unavailable =
    requested &&
    (catalog.isError ||
      providerUnavailable ||
      contextChanged ||
      (supported &&
        ((environmentId !== null && environment.isError) ||
          registry.isError ||
          scope === null)));
  return {
    applicable: supported,
    value,
    setValue,
    data,
    bindingId: data === undefined ? undefined : bindingId,
    isLoading,
    unavailable,
    invalid,
    contextChanged,
    confirmContext: () => {
      if (observed)
        setPin({ environmentId: observed.id, hostId: observed.hostId });
    },
    refresh: registry.refetch,
  };
}
