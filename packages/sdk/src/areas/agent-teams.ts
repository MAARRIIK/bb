import type { AgentTeamActivity, AgentTeamDefinition } from "@bb/domain";
import type {
  ArchiveAgentTeamRequest,
  ArchiveAgentTeamResponse,
  AgentTeamDestination,
  ProjectAgentTeamsResponse,
  ProjectAgentTeamBinding,
  SaveAgentTeamRequest,
  SetProjectAgentTeamRequest,
} from "@bb/server-contract";
import { signalRequestArgs, type CreateSdkAreaArgs } from "./common.js";

type ProjectTarget = { projectId: string; signal?: AbortSignal };
export interface ExperimentalAgentTeamsArea {
  archive(
    args: ProjectTarget & { teamId: string } & ArchiveAgentTeamRequest,
  ): Promise<ArchiveAgentTeamResponse>;
  activity(args: {
    threadId: string;
    requestId?: string;
    cursor?: string;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<AgentTeamActivity | null>;
  destination(args: {
    threadId: string;
    signal?: AbortSignal;
  }): Promise<AgentTeamDestination>;
  list(
    args: ProjectTarget & { summaries?: boolean; controllerRoute?: boolean },
  ): Promise<ProjectAgentTeamsResponse>;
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
    archive({ projectId, teamId, signal, ...json }) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["agent-teams"][
          ":teamId"
        ].archive.$post(
          { param: { id: projectId, teamId }, json },
          ...signalRequestArgs(signal),
        ),
      );
    },
    activity({ threadId, requestId, cursor, limit, signal }) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["team-activity"].$get(
          {
            param: { id: threadId },
            query: { requestId, cursor, limit: limit?.toString() },
          },
          ...signalRequestArgs(signal),
        ),
      );
    },
    destination({ threadId, signal }) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["team-destination"].$get(
          { param: { id: threadId } },
          ...signalRequestArgs(signal),
        ),
      );
    },
    list({ projectId, signal, summaries, controllerRoute }) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["agent-teams"].$get(
          {
            param: { id: projectId },
            query: {
              ...(summaries ? { summaries: "1" } : {}),
              ...(controllerRoute ? { controllerRoute: "1" } : {}),
            },
          },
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
