import {
  closeAgentTeamChatLaunchInTransaction,
  getActiveAgentTeamChatLaunchForOrigin,
  getAgentTeamChatLaunch,
  getThread,
} from "@bb/db";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { reconcileAgentTeamChatLaunch } from "./agent-team-chat-lifecycle.js";
import { projectAgentTeamChatLaunchStatus } from "./agent-team-chat-status.js";

type StopDeps = LoggedPendingInteractionWorkSessionDeps;

export type AgentTeamChatStopTarget = {
  launchId: string;
  requestId: string;
  requestGeneration: number;
};

export function assertNoActiveAgentTeamChatLaunchForNativeStop(
  deps: Pick<StopDeps, "db">,
  originThreadId: string,
): void {
  if (getActiveAgentTeamChatLaunchForOrigin(deps.db, originThreadId) !== null)
    throw new ApiError(
      409,
      "agent_team_stop_target_required",
      "Stop requires the exact active team launch target",
    );
}

export async function stopAgentTeamChatForOrigin(
  deps: StopDeps,
  args: { originThreadId: string; team: AgentTeamChatStopTarget },
) {
  const launch = deps.db.transaction(
    (tx) => {
      const origin = getThread(tx, args.originThreadId);
      if (origin === null)
        throw new ApiError(404, "thread_not_found", "Thread not found");
      const target = getAgentTeamChatLaunch(tx, args.team.launchId);
      if (target === null)
        throw new ApiError(
          404,
          "agent_team_launch_not_found",
          "Team chat launch not found",
        );
      if (
        target.originThreadId !== origin.id ||
        target.projectId !== origin.projectId ||
        target.requestId !== args.team.requestId ||
        target.admissionRequestGeneration !== args.team.requestGeneration
      )
        throw new ApiError(
          409,
          "agent_team_stop_target_changed",
          "Team chat launch does not match the Stop target",
        );
      if (target.settledAt !== null) return target;
      const active = getActiveAgentTeamChatLaunchForOrigin(tx, origin.id);
      if (active?.id !== target.id)
        throw new ApiError(
          409,
          "agent_team_stop_target_changed",
          "Team chat launch is no longer the active Stop target",
        );
      closeAgentTeamChatLaunchInTransaction(tx, {
        launchId: target.id,
        reason: "stop",
        now: Date.now(),
      });
      projectAgentTeamChatLaunchStatus(tx, deps.hub, target.id);
      return target;
    },
    { behavior: "immediate" },
  );
  if (launch.settledAt === null) {
    try {
      await reconcileAgentTeamChatLaunch(deps, launch.id);
    } catch {
      deps.logger.warn(
        { launchId: launch.id },
        "Team chat Stop awaits confirmed runtime settlement",
      );
    }
  }
  const current = getAgentTeamChatLaunch(deps.db, launch.id);
  return {
    launchId: launch.id,
    requestId: launch.requestId,
    requestGeneration: launch.admissionRequestGeneration,
    settled: current?.settledAt != null,
  };
}
