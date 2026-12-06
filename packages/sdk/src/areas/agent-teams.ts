import type { AgentTeamDefinition } from "@bb/domain";
import type {
  AgentTeamDestination,
  ProjectAgentTeamsResponse,
  ProjectAgentTeamBinding,
  SaveAgentTeamRequest,
  SetProjectAgentTeamRequest,
} from "@bb/server-contract";
import { signalRequestArgs, type CreateSdkAreaArgs } from "./common.js";

type ProjectTarget = { projectId: string; signal?: AbortSignal };
export interface ExperimentalAgentTeamsArea {
  destination(args: {
    threadId: string;
    signal?: AbortSignal;
  }): Promise<AgentTeamDestination>;
  list(args: ProjectTarget): Promise<ProjectAgentTeamsResponse>;
  get(args: ProjectTarget & { teamId: string }): Promise<AgentTeamDefinition>;
  save(
    args: ProjectTarget & SaveAgentTeamRequest,
  ): Promise<AgentTeamDefinition>;
  bind(
    args: ProjectTarget & SetProjectAgentTeamRequest,
  ): Promise<ProjectAgentTeamBinding | null>;
}

export function createAgentTeamsArea({
  transport,
}: CreateSdkAreaArgs): ExperimentalAgentTeamsArea {
  return {
    destination({ threadId, signal }) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["team-destination"].$get(
          { param: { id: threadId } },
          ...signalRequestArgs(signal),
        ),
      );
    },
    list({ projectId, signal }) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["agent-teams"].$get(
          { param: { id: projectId } },
          ...signalRequestArgs(signal),
        ),
      );
    },
    get({ projectId, teamId, signal }) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["agent-teams"][":teamId"].$get(
          { param: { id: projectId, teamId } },
          ...signalRequestArgs(signal),
        ),
      );
    },
    save({ projectId, signal, ...json }) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["agent-teams"].$post(
          { param: { id: projectId }, json },
          ...signalRequestArgs(signal),
        ),
      );
    },
    bind({ projectId, signal, ...json }) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["agent-team"].$post(
          { param: { id: projectId }, json },
          ...signalRequestArgs(signal),
        ),
      );
    },
  };
}
