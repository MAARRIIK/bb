import { z } from "zod";

const graphIdentifierSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) =>
      value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/u.test(value),
    "Graph identifiers cannot contain control characters or surrounding whitespace",
  );

const graphTriggerSchema = z.enum(["success", "failure", "rework"]);

const graphNodeSchema = z
  .strictObject({ id: graphIdentifierSchema, roleId: graphIdentifierSchema })
  .readonly();

const graphEdgeSchema = z
  .strictObject({
    id: graphIdentifierSchema,
    fromNodeId: graphIdentifierSchema,
    toNodeId: graphIdentifierSchema,
    trigger: graphTriggerSchema,
  })
  .readonly();

const graphJoinSchema = z
  .strictObject({
    nodeId: graphIdentifierSchema,
    forkNodeId: graphIdentifierSchema,
    forkTrigger: graphTriggerSchema,
    policy: z.literal("all-selected-arrivals"),
    correlation: z.literal("fork-instance"),
    onMemberCancelled: z.literal("cancel"),
    onClosedBranchStop: z.literal("conflict"),
  })
  .readonly();

export const agentTeamGraphExecutionSchema = z
  .strictObject({
    mode: z.literal("graph-v1"),
    graph: z
      .strictObject({
        version: z.literal(1),
        entryNodeId: graphIdentifierSchema,
        nodes: z.array(graphNodeSchema).min(1).max(128).readonly(),
        edges: z.array(graphEdgeSchema).max(512).readonly(),
        fanout: z.literal("all-matching-edges"),
        joins: z.array(graphJoinSchema).max(64).readonly(),
        limits: z
          .strictObject({
            maxConcurrentStages: z.number().int().min(1).max(64),
            maxTransitions: z.number().int().min(1).max(10_000),
            maxVisitsPerNode: z.number().int().min(1).max(1000),
            maxTraversalsPerEdge: z.number().int().min(1).max(1000),
            maxReworksPerBranch: z.number().int().min(0).max(1000),
            maxControlTurns: z.number().int().min(1).max(1000),
            deadlineMs: z.number().int().min(1).max(604_800_000),
          })
          .readonly(),
      })
      .superRefine((graph, context) => {
        const issue = (path: (string | number)[], message: string): void => {
          context.addIssue({ code: "custom", path, message });
        };
        const nodes = new Set<string>();
        for (const [index, node] of graph.nodes.entries()) {
          if (nodes.has(node.id))
            issue(["nodes", index, "id"], "Graph node IDs must be unique");
          nodes.add(node.id);
        }
        if (!nodes.has(graph.entryNodeId))
          issue(["entryNodeId"], "Graph entry must name an existing node");
        const edgeIds = new Set<string>();
        const transitions = new Set<string>();
        const outgoing = new Map<string, (typeof graph.edges)[number][]>();
        for (const [index, edge] of graph.edges.entries()) {
          if (edgeIds.has(edge.id))
            issue(["edges", index, "id"], "Graph edge IDs must be unique");
          edgeIds.add(edge.id);
          if (!nodes.has(edge.fromNodeId) || !nodes.has(edge.toNodeId))
            issue(["edges", index], "Graph edge endpoints must exist");
          const transition = JSON.stringify([
            edge.fromNodeId,
            edge.toNodeId,
            edge.trigger,
          ]);
          if (transitions.has(transition))
            issue(["edges", index], "Graph transitions must be unique");
          transitions.add(transition);
          const list = outgoing.get(edge.fromNodeId) ?? [];
          list.push(edge);
          outgoing.set(edge.fromNodeId, list);
          if (
            edge.trigger === "rework" &&
            graph.limits.maxReworksPerBranch === 0
          )
            issue(
              ["limits", "maxReworksPerBranch"],
              "Rework edges require a positive rework budget",
            );
        }
        const reachable = new Set<string>();
        const pending = [graph.entryNodeId];
        for (
          let nodeId = pending.pop();
          nodeId !== undefined;
          nodeId = pending.pop()
        ) {
          if (reachable.has(nodeId)) continue;
          reachable.add(nodeId);
          for (const edge of outgoing.get(nodeId) ?? [])
            pending.push(edge.toNodeId);
        }
        for (const [index, node] of graph.nodes.entries()) {
          if (!reachable.has(node.id))
            issue(["nodes", index], "Graph nodes must be reachable from entry");
        }
        const joinedNodes = new Set<string>();
        const joinedForkOutcomes = new Set<string>();
        const regions: Set<string>[] = [];
        for (const [index, join] of graph.joins.entries()) {
          if (joinedNodes.has(join.nodeId))
            issue(
              ["joins", index, "nodeId"],
              "A graph node can have only one join policy",
            );
          joinedNodes.add(join.nodeId);
          const forkOutcome = JSON.stringify([
            join.forkNodeId,
            join.forkTrigger,
          ]);
          if (joinedForkOutcomes.has(forkOutcome))
            issue(
              ["joins", index],
              "A fork outcome can have only one closing join",
            );
          joinedForkOutcomes.add(forkOutcome);
          if (
            !nodes.has(join.nodeId) ||
            !nodes.has(join.forkNodeId) ||
            join.nodeId === join.forkNodeId
          ) {
            issue(
              ["joins", index],
              "A join must name distinct existing join and fork nodes",
            );
            continue;
          }
          const branches = (outgoing.get(join.forkNodeId) ?? []).filter(
            (edge) => edge.trigger === join.forkTrigger,
          );
          if (branches.length < 2) {
            issue(
              ["joins", index],
              "A join must name an outcome with at least two fork branches",
            );
            continue;
          }
          const region = new Set<string>();
          const visiting = new Set<string>();
          const visited = new Map<string, boolean>();
          let ambiguousCycle = false;
          const reachesJoin = (nodeId: string): boolean => {
            if (nodeId === join.nodeId) return true;
            if (nodeId === join.forkNodeId || visiting.has(nodeId)) {
              ambiguousCycle = true;
              return false;
            }
            const previous = visited.get(nodeId);
            if (previous !== undefined) return previous;
            region.add(nodeId);
            visiting.add(nodeId);
            const edges = outgoing.get(nodeId) ?? [];
            let reachableJoin = edges.length > 0;
            for (const edge of edges)
              if (!reachesJoin(edge.toNodeId)) reachableJoin = false;
            visiting.delete(nodeId);
            visited.set(nodeId, reachableJoin);
            return reachableJoin;
          };
          for (const edge of branches) {
            if (!reachesJoin(edge.toNodeId))
              issue(
                ["joins", index],
                "Every selected fork branch must reach its join before exiting or looping",
              );
          }
          if (ambiguousCycle)
            issue(
              ["joins", index],
              "Cycles cannot cross an open fork/join region",
            );
          region.add(join.nodeId);
          for (const edge of graph.edges) {
            if (
              region.has(edge.toNodeId) &&
              !region.has(edge.fromNodeId) &&
              !branches.includes(edge)
            )
              issue(
                ["joins", index],
                "Join regions cannot receive unrelated branch arrivals",
              );
          }
          for (const nodeId of region) {
            if (nodeId === join.nodeId) continue;
            for (const trigger of ["success", "failure", "rework"] as const) {
              const selected = (outgoing.get(nodeId) ?? []).filter(
                (edge) => edge.trigger === trigger,
              );
              if (selected.length < 2) continue;
              if (
                !graph.joins.some(
                  (nested) =>
                    nested.forkNodeId === nodeId &&
                    nested.forkTrigger === trigger &&
                    nested.nodeId !== join.nodeId &&
                    region.has(nested.nodeId),
                )
              )
                issue(
                  ["joins", index],
                  "Nested forks must close their own join before the outer join",
                );
            }
          }
          regions.push(region);
        }
        for (const [index, region] of regions.entries()) {
          for (const other of regions.slice(index + 1)) {
            const overlaps = [...region].some((nodeId) => other.has(nodeId));
            const nested =
              [...region].every((nodeId) => other.has(nodeId)) ||
              [...other].every((nodeId) => region.has(nodeId));
            if (overlaps && !nested)
              issue(["joins"], "Join regions must be disjoint or nested");
          }
        }
      })
      .readonly(),
  })
  .readonly();

export type AgentTeamGraphExecution = z.infer<
  typeof agentTeamGraphExecutionSchema
>;
export type AgentTeamGraph = AgentTeamGraphExecution["graph"];
export type AgentTeamGraphNode = AgentTeamGraph["nodes"][number];
export type AgentTeamGraphEdge = AgentTeamGraph["edges"][number];
export type AgentTeamGraphJoin = AgentTeamGraph["joins"][number];
