import {
  agentTeamDefinitionSchema,
  permissionModeRank,
  supportsTeamChatDefinition,
  isAgentTeamGraphDefinition,
  type AgentTeamDefinition,
} from "@bb/domain";
import {
  replaceTeamGraphLinks,
  createControllerTeamGraph,
  teamGraphLinks,
  type TeamGraphLink,
} from "@/components/settings/project-team-graph-draft";

export type Outcome = "success" | "failure";
export type Edit = {
  id: string;
  from: string;
  to: string;
  trigger: Outcome;
  remove?: boolean;
};
export function canRetryOutcome(
  base: AgentTeamDefinition,
  current: AgentTeamDefinition,
  edit: Edit,
) {
  if (
    base.id !== current.id ||
    base.projectId !== current.projectId ||
    current.revision < base.revision ||
    "workspacePolicy" in current ||
    ![edit.from, edit.to].every((id) =>
      current.roles.some((role) => role.id === id),
    )
  )
    return false;
  const graph = (team: AgentTeamDefinition) =>
    isAgentTeamGraphDefinition(team) ? team.execution.graph : team.edges;
  return JSON.stringify(graph(base)) === JSON.stringify(graph(current));
}
export function changeOutcome(team: AgentTeamDefinition, edit: Edit) {
  if ("workspacePolicy" in team || edit.from === edit.to)
    throw Error("Invalid transition");
  const next = { ...team, revision: team.revision + 1 };
  if (!isAgentTeamGraphDefinition(team)) {
    const edges = team.edges.filter((e) => e.id !== edit.id);
    if (!edit.remove)
      edges.push({
        id: edit.id,
        fromRoleId: edit.from,
        toRoleId: edit.to,
        trigger: edit.trigger,
      });
    return agentTeamDefinitionSchema.parse({ ...next, edges });
  }
  const graph = team.execution.graph;
  const links = teamGraphLinks(graph);
  const old = links.find((e) => e.id === edit.id);
  if (old && old.trigger !== "success" && old.trigger !== "failure")
    throw Error("Reserved transition");
  function node(roleId: string, previous?: string) {
    const nodes = graph.nodes.filter((n) => n.roleId === roleId);
    const match =
      nodes.find((n) => n.id === previous) ??
      (nodes.length === 1 ? nodes[0] : undefined);
    if (!match) throw Error("Ambiguous role");
    return match.id;
  }
  const kept: TeamGraphLink[] = links.filter((e) => e.id !== edit.id);
  if (!edit.remove) {
    const from = node(edit.from, old?.from);
    if (
      graph.version === 2 &&
      graph.nodes.some((n) => n.id === from && n.kind === "controller")
    )
      throw Error("Controller dispatch is not an outcome");
    kept.push({
      id: edit.id,
      from,
      to: node(edit.to, old?.to),
      trigger: edit.trigger,
    });
  }
  return agentTeamDefinitionSchema.parse({
    ...next,
    execution: { ...team.execution, graph: replaceTeamGraphLinks(graph, kept) },
  });
}

export function prepareControllerGraph(team: AgentTeamDefinition) {
  if (!team.edges.length || "execution" in team || "workspacePolicy" in team)
    return null;
  const execution = createControllerTeamGraph(team);
  const graph = execution.graph;
  if (graph.version !== 2 || graph.nodes.length !== team.roles.length)
    return null;
  const nodes = new Map(graph.nodes.map((n) => [n.roleId, n.id]));
  const links: TeamGraphLink[] = [];
  const used = new Set(team.edges.map((e) => e.id));
  for (const edge of team.edges) {
    const from = nodes.get(edge.fromRoleId),
      to = nodes.get(edge.toRoleId);
    if (
      !from ||
      !to ||
      from === to ||
      (from === "control" && edge.trigger !== "success")
    )
      return null;
    links.push({
      id: edge.id,
      from,
      to,
      trigger: from === "control" ? "dispatch" : edge.trigger,
    });
  }
  const added: string[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== "stage") continue;
    for (const trigger of ["success", "failure"] as const) {
      if (
        links.some((link) => link.from === node.id && link.trigger === trigger)
      )
        continue;
      let id = trigger + "-" + node.id;
      while (used.has(id)) id += "x";
      used.add(id);
      added.push(id);
      links.push({ id, from: node.id, to: "control", trigger });
    }
  }
  const parsed = agentTeamDefinitionSchema.safeParse({
    ...team,
    revision: team.revision + 1,
    edges: [],
    execution: { ...execution, graph: replaceTeamGraphLinks(graph, links) },
  });
  return parsed.success && supportsTeamChatDefinition(parsed.data)
    ? { definition: parsed.data, added }
    : null;
}

export function graphRunHint(team: AgentTeamDefinition, ru: boolean) {
  const entry = team.roles.find((role) => role.id === team.entryRoleId);
  if (team.edges.length) {
    const starts = team.edges.filter((e) => e.fromRoleId === team.entryRoleId);
    if (!starts.length)
      return ru
        ? "Добавьте один выход «После успеха» от оркестратора"
        : "Add one On success arrow from the coordinator";
    if (starts.length !== 1 || starts[0]?.trigger !== "success")
      return ru
        ? "Оставьте у оркестратора один выход «После успеха»"
        : "Use one On success arrow from the coordinator";
    const reached = new Set([team.entryRoleId]);
    for (const id of reached) {
      for (const edge of team.edges)
        if (edge.fromRoleId === id) reached.add(edge.toRoleId);
    }
    const missing = team.roles.find((role) => !reached.has(role.id));
    if (missing)
      return ru
        ? "Нет пути к роли «" + missing.name + "»"
        : "No path to " + missing.name;
  }
  if (entry?.delegation.enabled)
    return ru
      ? "Отключите ручное делегирование оркестратора"
      : "Disable manual coordinator delegation";
  if (team.limits.maxTasks < 2 || team.limits.maxDepth < 1)
    return ru
      ? "Нужно минимум две задачи и глубина от 1"
      : "Allow at least two tasks and depth 1";
  const unbound = team.roles.find((role) => role.accountBindingId === null);
  if (unbound)
    return ru
      ? "Выберите аккаунт роли «" + unbound.name + "»"
      : "Select an account for " + unbound.name;
  if (
    entry &&
    team.roles.some(
      (role) =>
        permissionModeRank(role.permissionMode) >
        permissionModeRank(entry.permissionMode),
    )
  )
    return ru
      ? "Права исполнителей превышают права оркестратора"
      : "Worker permissions exceed coordinator permissions";
  return ru
    ? "Проверьте переходы и делегирование ролей"
    : "Check transitions and role delegation";
}
