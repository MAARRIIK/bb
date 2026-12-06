import type { QueryClient } from "@tanstack/react-query";
import {
  agentTeamDestinationQueryKey,
  projectAgentTeamsQueryKey,
} from "../queries/query-keys";

export function invalidateAgentTeamDestinationQuery(
  queryClient: QueryClient,
  threadId: string,
): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: agentTeamDestinationQueryKey(threadId),
  });
}

export async function invalidateProjectAgentTeamQueries(
  queryClient: QueryClient,
  projectId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: projectAgentTeamsQueryKey(projectId),
    }),
    queryClient.invalidateQueries({ queryKey: ["agentTeamDestination"] }),
  ]);
}
