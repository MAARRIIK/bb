import type { AgentTeamDefinition, AgentTeamGraphDefinition } from "@bb/domain";
export type TeamGraphExecution = AgentTeamGraphDefinition["execution"];
export type TeamGraph = TeamGraphExecution["graph"];
export type TeamGraphLink = {
  id: string;
  from: string;
  to: string;
  trigger: "dispatch" | "success" | "failure" | "rework";
};
export function teamGraphLinks(graph: TeamGraph): TeamGraphLink[] {
  return graph.edges.map((edge) =>
    "producer" in edge
      ? {
          id: edge.id,
          from: edge.from.nodeId,
          to: edge.to.nodeId,
          trigger:
            edge.producer === "controller-dispatch" ? "dispatch" : edge.trigger,
        }
      : {
          id: edge.id,
          from: edge.fromNodeId,
          to: edge.toNodeId,
          trigger: edge.trigger,
        },
  );
}
export function teamGraphExecution(graph: TeamGraph): TeamGraphExecution {
  return graph.version === 1
    ? { mode: "graph-v1", graph }
    : { mode: "graph-v1", graph };
}
export function replaceTeamGraphLinks(
  graph: TeamGraph,
  links: TeamGraphLink[],
): TeamGraph {
  if (graph.version === 1)
    return {
      ...graph,
      edges: links.map((link) => ({
        id: link.id,
        fromNodeId: link.from,
        toNodeId: link.to,
        trigger: link.trigger === "dispatch" ? "success" : link.trigger,
      })),
    };
  return {
    ...graph,
    edges: links.map((link) => {
      const source = graph.nodes.find((node) => node.id === link.from);
      const target = graph.nodes.find((node) => node.id === link.to);
      return source?.kind === "controller"
        ? {
            id: link.id,
            producer: "controller-dispatch" as const,
            from: { kind: "controller" as const, nodeId: link.from },
            to: { kind: "stage" as const, nodeId: link.to },
          }
        : {
            id: link.id,
            producer: "stage-outcome" as const,
            trigger:
              link.trigger === "dispatch" ? ("success" as const) : link.trigger,
            from: { kind: "stage" as const, nodeId: link.from },
            to: { kind: target?.kind ?? "stage", nodeId: link.to },
          };
    }),
  };
}
export function createControllerTeamGraph(team: {
  entryRoleId: string;
  roles: readonly Pick<
    AgentTeamDefinition["roles"][number],
    "id" | "name" | "kind"
  >[];
}): TeamGraphExecution {
  const chief = team.roles.find((role) => role.id === team.entryRoleId)!;
  const workers = team.roles.filter((role) => role.kind === "worker");
  const nodes = [
    { id: "control", roleId: chief.id, kind: "controller" as const },
    ...workers.map((role, index) => ({
      id: "stage-" + (index + 1),
      roleId: role.id,
      kind: "stage" as const,
    })),
  ];
  return {
    mode: "graph-v1",
    graph: {
      version: 2,
      entryNodeId: "control",
      nodes,
      edges: workers.flatMap((_, index) => {
        const nodeId = "stage-" + (index + 1);
        return [
          ...(index === 0
            ? [
                {
                  id: "dispatch-1",
                  producer: "controller-dispatch" as const,
                  from: { kind: "controller" as const, nodeId: "control" },
                  to: { kind: "stage" as const, nodeId },
                },
              ]
            : []),
          ...(["success", "failure"] as const).map((trigger) => ({
            id: trigger + "-" + (index + 1),
            producer: "stage-outcome" as const,
            trigger,
            from: { kind: "stage" as const, nodeId },
            to:
              trigger === "success" && index + 1 < workers.length
                ? { kind: "stage" as const, nodeId: "stage-" + (index + 2) }
                : { kind: "controller" as const, nodeId: "control" },
          })),
        ];
      }),
      fanout: "all-matching-edges",
      joins: [],
      limits: {
        maxConcurrentStages: 1,
        maxTransitions: 100,
        maxVisitsPerNode: 10,
        maxTraversalsPerEdge: 10,
        maxReworksPerBranch: 0,
        maxControlTurns: 10,
        deadlineMs: 300000,
      },
      controllerPolicy: {
        dispatch: "explicit-command",
        arrival: "reuse-current-review",
        delegationAuthority: "accepted-request-ceiling",
        finalization: "same-review-or-explicit-final-input",
      },
    },
  };
}
