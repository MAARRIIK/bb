import { z } from "zod";
import { agentTeamGraphExecutionSchema } from "./agent-team-graph.js";

const identifier = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) =>
      value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/u.test(value),
    "Controller graph identifiers cannot contain control characters or surrounding whitespace",
  );
const controllerRef = z
  .strictObject({ kind: z.literal("controller"), nodeId: identifier })
  .readonly();
const stageRef = z
  .strictObject({ kind: z.literal("stage"), nodeId: identifier })
  .readonly();
const node = z
  .strictObject({
    id: identifier,
    roleId: identifier,
    kind: z.enum(["controller", "stage"]),
  })
  .readonly();
const edge = z.discriminatedUnion("producer", [
  z
    .strictObject({
      id: identifier,
      producer: z.literal("controller-dispatch"),
      from: controllerRef,
      to: stageRef,
    })
    .readonly(),
  z
    .strictObject({
      id: identifier,
      producer: z.literal("stage-outcome"),
      trigger: z.enum(["success", "failure", "rework"]),
      from: stageRef,
      to: z.union([controllerRef, stageRef]),
    })
    .readonly(),
]);
const previousGraph = agentTeamGraphExecutionSchema
  .unwrap()
  .shape.graph.unwrap();

export const agentTeamControllerGraphExecutionSchema = z
  .strictObject({
    mode: z.literal("graph-v1"),
    graph: z
      .strictObject({
        version: z.literal(2),
        entryNodeId: identifier,
        nodes: z.array(node).min(2).max(128).readonly(),
        edges: z.array(edge).min(1).max(512).readonly(),
        fanout: z.literal("all-matching-edges"),
        joins: previousGraph.shape.joins,
        limits: previousGraph.shape.limits,
        controllerPolicy: z
          .strictObject({
            dispatch: z.literal("explicit-command"),
            arrival: z.literal("reuse-current-review"),
            delegationAuthority: z.literal("accepted-request-ceiling"),
            finalization: z.literal("same-review-or-explicit-final-input"),
          })
          .readonly(),
      })
      .superRefine((graph, context) => {
        const nodes = new Map<string, (typeof graph.nodes)[number]>();
        for (const [index, item] of graph.nodes.entries()) {
          if (nodes.has(item.id))
            context.addIssue({
              code: "custom",
              path: ["nodes", index, "id"],
              message: "Controller graph node IDs must be unique",
            });
          nodes.set(item.id, item);
        }
        const controllers = graph.nodes.filter(
          (item) => item.kind === "controller",
        );
        if (
          controllers.length !== 1 ||
          controllers[0]?.id !== graph.entryNodeId
        )
          context.addIssue({
            code: "custom",
            path: ["entryNodeId"],
            message: "Controller graph must enter its only controller node",
          });
        const ids = new Set<string>();
        const routes = new Set<string>();
        for (const [index, item] of graph.edges.entries()) {
          if (ids.has(item.id))
            context.addIssue({
              code: "custom",
              path: ["edges", index, "id"],
              message: "Controller graph edge IDs must be unique",
            });
          ids.add(item.id);
          if (
            nodes.get(item.from.nodeId)?.kind !== item.from.kind ||
            nodes.get(item.to.nodeId)?.kind !== item.to.kind
          )
            context.addIssue({
              code: "custom",
              path: ["edges", index],
              message:
                "Controller graph references must match existing node kinds",
            });
          const key = JSON.stringify([
            item.producer,
            item.from.nodeId,
            item.to.nodeId,
            item.producer === "stage-outcome" ? item.trigger : null,
          ]);
          if (routes.has(key))
            context.addIssue({
              code: "custom",
              path: ["edges", index],
              message: "Controller graph routes must be unique",
            });
          routes.add(key);
        }
        for (const [index, join] of graph.joins.entries()) {
          if (
            nodes.get(join.nodeId)?.kind !== "stage" ||
            nodes.get(join.forkNodeId)?.kind !== "stage"
          )
            context.addIssue({
              code: "custom",
              path: ["joins", index],
              message: "Controller graph join references must name stage nodes",
            });
        }
      })
      .readonly(),
  })
  .readonly();

export type AgentTeamControllerGraphExecution = z.infer<
  typeof agentTeamControllerGraphExecutionSchema
>;
export type AgentTeamControllerGraph =
  AgentTeamControllerGraphExecution["graph"];
export type AgentTeamControllerGraphEdge =
  AgentTeamControllerGraph["edges"][number];

export const agentTeamControllerDispatchInputSchema = z
  .strictObject({
    edgeId: identifier,
    prompt: z
      .string()
      .min(1)
      .max(100_000)
      .refine(
        (value) => value.trim().length > 0,
        "Controller dispatch prompt cannot be blank",
      ),
  })
  .readonly();
export const agentTeamControllerFinalizeInputSchema = z
  .strictObject({})
  .readonly();
