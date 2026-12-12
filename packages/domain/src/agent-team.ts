import { z } from "zod";
import { agentTeamWorkspacePolicySchema } from "./agent-team-workspace.js";
import { agentTeamGraphExecutionSchema } from "./agent-team-graph.js";
import { agentTeamControllerGraphExecutionSchema } from "./agent-team-controller-graph.js";
export {
  agentTeamControllerGraphExecutionSchema,
  agentTeamControllerDispatchInputSchema,
  agentTeamControllerFinalizeInputSchema,
  type AgentTeamControllerGraphExecution,
  type AgentTeamControllerGraph,
  type AgentTeamControllerGraphEdge,
} from "./agent-team-controller-graph.js";
export {
  agentTeamGraphExecutionSchema,
  type AgentTeamGraphExecution,
  type AgentTeamGraph,
  type AgentTeamGraphNode,
  type AgentTeamGraphEdge,
  type AgentTeamGraphJoin,
} from "./agent-team-graph.js";
import {
  permissionModeRank,
  permissionModeSchema,
  reasoningLevelSchema,
  type PermissionMode,
} from "./shared-types.js";

export const AGENT_TEAM_RESULT_OPERATION = "agent_team_result";

const identifierSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) => value === value.trim(),
    "Identifiers cannot have surrounding whitespace",
  );
const rulesSchema = z.string().max(10_000);
const revisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const instructionRevisionSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);
const APPLICATION_PROMPT_LIMIT = 32_768;

const roleSchema = z
  .strictObject({
    id: identifierSchema,
    name: z.string().trim().min(1).max(200),
    kind: z.enum(["orchestrator", "worker"]),
    specialty: z.enum(["researcher", "tester", "reviewer"]).optional(),
    providerId: identifierSchema,
    model: z
      .string()
      .min(1)
      .max(256)
      .refine(
        (value) => value === value.trim(),
        "Models cannot have surrounding whitespace",
      ),
    reasoningLevel: reasoningLevelSchema,
    permissionMode: permissionModeSchema,
    accountBindingId: identifierSchema.nullable(),
    instructions: z
      .strictObject({
        systemPrompt: z.string().max(20_000),
        rules: rulesSchema,
        revision: instructionRevisionSchema,
      })
      .readonly(),
    delegation: z
      .strictObject({
        enabled: z.boolean(),
        allowedRoleIds: z.array(identifierSchema).max(64).readonly(),
        maxChildren: z.number().int().min(0).max(1000),
        maxConcurrentChildren: z.number().int().min(0).max(64),
      })
      .readonly(),
  })
  .readonly();

export type AgentTeamRole = z.infer<typeof roleSchema>;

const legacyAgentTeamDefinitionSchema = z
  .strictObject({
    id: identifierSchema,
    name: z.string().trim().min(1).max(200),
    projectId: identifierSchema,
    revision: revisionSchema,
    entryRoleId: identifierSchema,
    instructions: z
      .strictObject({
        rules: rulesSchema,
        revision: instructionRevisionSchema,
      })
      .readonly(),
    limits: z
      .strictObject({
        maxConcurrentExecutions: z.number().int().min(1).max(64),
        maxTasks: z.number().int().min(1).max(1000),
        maxDepth: z.number().int().min(0).max(3),
      })
      .readonly(),
    roles: z.array(roleSchema).min(1).max(64).readonly(),
    edges: z
      .array(
        z
          .strictObject({
            id: identifierSchema,
            fromRoleId: identifierSchema,
            toRoleId: identifierSchema,
            trigger: z.enum(["success", "failure"]),
          })
          .readonly(),
      )
      .max(256)
      .readonly(),
  })
  .superRefine((definition, context) => {
    const issue = (path: (string | number)[], message: string): void => {
      context.addIssue({ code: "custom", path, message });
    };
    const roleIds = new Set<string>();
    const orchestrators = definition.roles.filter(
      (role) => role.kind === "orchestrator",
    );
    if (
      orchestrators.length !== 1 ||
      orchestrators[0]?.id !== definition.entryRoleId
    ) {
      issue(
        ["entryRoleId"],
        "The entry role must be the team's only orchestrator",
      );
    }
    for (const [index, role] of definition.roles.entries()) {
      if (roleIds.has(role.id))
        issue(["roles", index, "id"], "Role IDs must be unique");
      roleIds.add(role.id);
    }
    if (
      definition.limits.maxConcurrentExecutions > definition.limits.maxTasks
    ) {
      issue(
        ["limits", "maxConcurrentExecutions"],
        "Concurrency cannot exceed the task limit",
      );
    }
    for (const [index, role] of definition.roles.entries()) {
      const path = ["roles", index, "delegation"];
      if (role.kind !== "worker" && role.specialty !== undefined)
        issue(["roles", index, "specialty"], "Only workers have a specialty");
      const policy = role.delegation;
      if (
        new Set(policy.allowedRoleIds).size !== policy.allowedRoleIds.length
      ) {
        issue([...path, "allowedRoleIds"], "Allowed role IDs must be unique");
      }
      for (const target of policy.allowedRoleIds) {
        if (role.kind === "worker" && target === definition.entryRoleId) {
          issue(
            [...path, "allowedRoleIds"],
            "Workers cannot delegate back to the orchestrator",
          );
        }
        if (!roleIds.has(target) || target === role.id) {
          issue(
            [...path, "allowedRoleIds"],
            "Delegation must target another existing role",
          );
        }
      }
      if (
        !policy.enabled &&
        (policy.allowedRoleIds.length > 0 ||
          policy.maxChildren !== 0 ||
          policy.maxConcurrentChildren !== 0)
      ) {
        issue(
          path,
          "Disabled delegation must have no targets or child capacity",
        );
      }
      if (
        policy.enabled &&
        (policy.allowedRoleIds.length === 0 ||
          policy.maxChildren === 0 ||
          policy.maxConcurrentChildren === 0)
      ) {
        issue(path, "Enabled delegation requires targets and child capacity");
      }
      if (
        policy.maxChildren > definition.limits.maxTasks ||
        policy.maxConcurrentChildren > policy.maxChildren ||
        policy.maxConcurrentChildren > definition.limits.maxConcurrentExecutions
      ) {
        issue(path, "Delegation capacity cannot widen team limits");
      }
      const prompt = [
        definition.instructions.rules,
        role.instructions.systemPrompt,
        role.instructions.rules,
      ]
        .filter((part) => part.length > 0)
        .join("\n\n");
      if (prompt.length > APPLICATION_PROMPT_LIMIT) {
        issue(
          ["roles", index, "instructions"],
          "Application role prompt exceeds its UTF-16 budget",
        );
      }
    }
    const edgeIds = new Set<string>();
    const transitions = new Set<string>();
    for (const [index, edge] of definition.edges.entries()) {
      if (edgeIds.has(edge.id))
        issue(["edges", index, "id"], "Edge IDs must be unique");
      edgeIds.add(edge.id);
      if (
        !roleIds.has(edge.fromRoleId) ||
        !roleIds.has(edge.toRoleId) ||
        edge.fromRoleId === edge.toRoleId
      ) {
        issue(
          ["edges", index],
          "An edge must connect two different existing roles",
        );
      }
      const transition = JSON.stringify([
        edge.fromRoleId,
        edge.toRoleId,
        edge.trigger,
      ]);
      if (transitions.has(transition))
        issue(["edges", index], "Transitions must be unique");
      transitions.add(transition);
    }
  })
  .readonly();

function refineGraphDefinition(
  definition: z.infer<typeof legacyAgentTeamDefinitionSchema> & {
    execution: {
      graph: {
        nodes: readonly { roleId: string }[];
        limits: { maxConcurrentStages: number };
      };
    };
  },
  context: z.RefinementCtx,
): void {
  const issue = (path: (string | number)[], message: string): void => {
    context.addIssue({ code: "custom", path, message });
  };
  if (definition.edges.length > 0)
    issue(["edges"], "Graph mode requires empty legacy role edges");
  if (definition.limits.maxDepth < 1 || definition.limits.maxTasks < 2)
    issue(
      ["limits"],
      "Graph execution requires one control task and at least one depth-one stage",
    );
  if (
    definition.execution.graph.limits.maxConcurrentStages >
    definition.limits.maxConcurrentExecutions
  )
    issue(
      ["execution", "graph", "limits", "maxConcurrentStages"],
      "Graph stage concurrency cannot widen the team limit",
    );
  const roles = new Set(definition.roles.map((role) => role.id));
  for (const [index, node] of definition.execution.graph.nodes.entries()) {
    if (!roles.has(node.roleId))
      issue(
        ["execution", "graph", "nodes", index, "roleId"],
        "Graph nodes must reference an accepted team role",
      );
  }
}

const graphAgentTeamDefinitionSchema = legacyAgentTeamDefinitionSchema
  .unwrap()
  .safeExtend({ execution: agentTeamGraphExecutionSchema })
  .superRefine(refineGraphDefinition)
  .readonly();

const controllerGraphAgentTeamDefinitionSchema = legacyAgentTeamDefinitionSchema
  .unwrap()
  .safeExtend({ execution: agentTeamControllerGraphExecutionSchema, workspacePolicy: agentTeamWorkspacePolicySchema.optional() })
  .superRefine(refineGraphDefinition)
  .superRefine((definition, context) => {
    const policy = definition.workspacePolicy;
    if (policy === undefined) return;
    if (policy.assignments.length !== definition.roles.length ||
      definition.roles.some((role) => !policy.assignments.some((item) => item.roleId === role.id)) ||
      policy.assignments.find((item) => item.roleId === definition.entryRoleId)?.environment.type !== "origin")
      context.addIssue({ code: "custom", path: ["workspacePolicy"], message: "Assign every accepted role once and keep the chief in its origin workspace" });
  })
  .readonly();

export const agentTeamDefinitionSchema = z.union([
  legacyAgentTeamDefinitionSchema,
  graphAgentTeamDefinitionSchema,
  controllerGraphAgentTeamDefinitionSchema,
]);

export type AgentTeamDefinition = z.infer<typeof agentTeamDefinitionSchema>;
export type AgentTeamControllerGraphDefinition = z.infer<
  typeof controllerGraphAgentTeamDefinitionSchema
>;
export type AgentTeamGraphDefinition =
  | z.infer<typeof graphAgentTeamDefinitionSchema>
  | AgentTeamControllerGraphDefinition;

export function isAgentTeamControllerGraphDefinition(
  definition: AgentTeamDefinition,
): definition is AgentTeamControllerGraphDefinition {
  return "execution" in definition && definition.execution.graph.version === 2;
}

export function isAgentTeamGraphDefinition(
  definition: AgentTeamDefinition,
): definition is AgentTeamGraphDefinition {
  return "execution" in definition;
}

export function getAgentTeamExecutionMode(
  definition: AgentTeamDefinition,
): "manual-v0" | "graph-v1" {
  return isAgentTeamGraphDefinition(definition)
    ? definition.execution.mode
    : "manual-v0";
}

function requireRole(
  definition: AgentTeamDefinition,
  roleId: string,
): AgentTeamRole {
  const role = definition.roles.find((candidate) => candidate.id === roleId);
  if (role === undefined) throw new Error(`Unknown team role: ${roleId}`);
  return role;
}

export function assertAgentTeamDelegation(args: {
  definition: AgentTeamDefinition;
  parentRoleId: string;
  childRoleId: string;
  depth: number;
  permissionCeiling: PermissionMode;
}): void {
  const parent = requireRole(args.definition, args.parentRoleId);
  const child = requireRole(args.definition, args.childRoleId);
  if (
    !Number.isInteger(args.depth) ||
    args.depth < 1 ||
    args.depth > args.definition.limits.maxDepth
  ) {
    throw new Error("Delegation exceeds the team's depth limit");
  }
  if (
    parent.id === child.id ||
    !parent.delegation.enabled ||
    !parent.delegation.allowedRoleIds.includes(child.id)
  ) {
    throw new Error("The parent role does not allow this delegation");
  }
  const ceiling = Math.min(
    permissionModeRank(args.permissionCeiling),
    permissionModeRank(parent.permissionMode),
  );
  if (permissionModeRank(child.permissionMode) > ceiling) {
    throw new Error("Delegation cannot widen inherited permissions");
  }
}

export function buildAgentTeamRoleInstructions(args: {
  definition: AgentTeamDefinition;
  roleId: string;
  ancestorRoleIds: readonly string[];
}): { systemPrompt: string; rules: string; utf16Length: number } {
  const role = requireRole(args.definition, args.roleId);
  if (args.ancestorRoleIds.length > args.definition.limits.maxDepth) {
    throw new Error("The role path exceeds the team's depth limit");
  }
  if (args.ancestorRoleIds.length === 0) {
    if (role.id !== args.definition.entryRoleId)
      throw new Error("A root execution must use the entry role");
  } else {
    if (args.ancestorRoleIds[0] !== args.definition.entryRoleId)
      throw new Error("The role path must start at the entry role");
    for (let index = 0; index < args.ancestorRoleIds.length; index += 1) {
      const parentRoleId = args.ancestorRoleIds[index]!;
      const childRoleId = args.ancestorRoleIds[index + 1] ?? role.id;
      assertAgentTeamDelegation({
        definition: args.definition,
        parentRoleId,
        childRoleId,
        depth: index + 1,
        permissionCeiling: requireRole(args.definition, parentRoleId)
          .permissionMode,
      });
    }
  }
  const rules = [
    args.definition.instructions.rules,
    ...args.ancestorRoleIds.map(
      (id) => requireRole(args.definition, id).instructions.rules,
    ),
    role.instructions.rules,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
  const utf16Length = [role.instructions.systemPrompt, rules]
    .filter((part) => part.length > 0)
    .join("\n\n").length;
  if (utf16Length > APPLICATION_PROMPT_LIMIT)
    throw new Error("Application role prompt exceeds its UTF-16 budget");
  return Object.freeze({
    systemPrompt: role.instructions.systemPrompt,
    rules,
    utf16Length,
  });
}
