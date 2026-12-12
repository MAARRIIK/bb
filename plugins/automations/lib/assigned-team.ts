interface Team {
  id: string;
  projectId: string;
  revision: number;
  edges: readonly { id: string }[];
}

interface Inventory<T extends Team> {
  teams: readonly T[];
  controllerRoute?: { teamId: string; revision: number } | null;
  binding: { projectId: string; teamId: string | null } | null;
}

export interface AutomationTeams {
  list(args: {
    projectId: string;
    controllerRoute?: boolean;
  }): Promise<Inventory<Team>>;
}

export function hasAutomationRoute(
  team: Team,
  route: Inventory<Team>["controllerRoute"],
) {
  if (team.edges.length) return false;
  if (!("execution" in team)) return true;
  return route?.teamId === team.id && route.revision === team.revision;
}

export function attachedAutomationTeam<T extends Team>(
  { binding, teams, controllerRoute }: Inventory<T>,
  projectId: string,
) {
  if (binding?.projectId !== projectId) return undefined;
  return teams.find(
    (team) =>
      team.projectId === projectId &&
      team.id === binding.teamId &&
      hasAutomationRoute(team, controllerRoute),
  );
}

export async function validateAutomationTeam(
  teams: AutomationTeams | undefined,
  projectId: string,
  execution: {
    team?: { teamId: string; revision: number };
    targetThreadId?: string;
  },
) {
  if (!execution.team) return;
  if (execution.targetThreadId !== undefined)
    throw new Error(
      "Assigned teams require a dedicated occurrence conversation",
    );
  if (!teams) throw new Error("Team SDK unavailable");
  const team = attachedAutomationTeam(
    await teams.list({ projectId, controllerRoute: true }),
    projectId,
  );
  if (
    !team ||
    team.id !== execution.team.teamId ||
    team.revision !== execution.team.revision
  )
    throw new Error("Assigned team was removed, detached or changed");
}
