import { invalidateProjectAgentTeamQueries } from "../cache-owners/agent-team-cache-owner";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import type { SetProjectAgentTeamRequest } from "@bb/server-contract";
import { sdk } from "@/lib/sdk";
import { useProjectDetailRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import {
  projectAgentTeamsQueryKey,
  agentTeamDestinationQueryKey,
} from "./query-keys";

export function useProjectAgentTeams(projectId: string | null | undefined) {
  const enabled = projectId != null && projectId !== PERSONAL_PROJECT_ID;
  useProjectDetailRealtimeSubscription(projectId ?? undefined, { enabled });
  return useQuery(
    queryOptions({
      queryKey: projectAgentTeamsQueryKey(projectId ?? ""),
      enabled,
      queryFn: ({ signal }) =>
        sdk.experimental_agentTeams.list({ projectId: projectId!, signal }),
    }),
  );
}

export function useAgentTeamDestination(threadId: string, projectId: string) {
  useProjectDetailRealtimeSubscription(projectId);
  return useQuery(
    queryOptions({
      queryKey: agentTeamDestinationQueryKey(threadId),
      queryFn: ({ signal }) =>
        sdk.experimental_agentTeams.destination({ threadId, signal }),
    }),
  );
}

export function useConfigureProjectAgentTeam(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: SetProjectAgentTeamRequest) =>
      sdk.experimental_agentTeams.bind({ projectId, ...request }),
    onSuccess: () => invalidateProjectAgentTeamQueries(queryClient, projectId),
    meta: { errorMessage: "Failed to update project team." },
  });
}
