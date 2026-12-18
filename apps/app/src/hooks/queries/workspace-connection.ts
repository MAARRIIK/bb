import { queryOptions } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";
export function workspaceConnectionOptions(hostId: string, providerId: string) {
  return queryOptions({
    queryKey: ["workspace-current-cli", hostId, providerId],
    queryFn: ({ signal }) =>
      sdk.system.providerStates({ hostId, providerId, signal }),
    staleTime: 60000,
    retry: false,
    refetchInterval: (query) => {
      if (providerId !== "codex") return false;
      const { data, status, dataUpdateCount, errorUpdateCount } = query.state;
      const health = data?.providers.find(
        (p) => p.providerId === providerId,
      )?.status;
      if (status !== "error" && health && health !== "unknown") return false;
      return (
        [1000, 2000, 4000, 8000, 15000][
          Math.max(0, dataUpdateCount + errorUpdateCount - 1)
        ] ?? false
      );
    },
  });
}
