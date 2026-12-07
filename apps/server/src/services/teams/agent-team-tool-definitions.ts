import { z } from "zod";
import {
  agentTeamControllerDispatchInputSchema,
  isAgentTeamControllerGraphDefinition,
  type AgentTeamDefinition,
  type DynamicTool,
} from "@bb/domain";

export const AGENT_TEAM_TOOL_NAMES = {
  graphDispatch: "graph_dispatch",
  delegate: "managed_delegate",
  yield: "managed_yield",
  verify: "managed_verify",
  results: "managed_results",
} as const;

const identifier = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value === value.trim());

export const agentTeamDelegateInputSchema = z.strictObject({
  roleId: identifier,
  prompt: z
    .string()
    .min(1)
    .max(100000)
    .refine((value) => value.trim().length > 0),
});

export const agentTeamYieldInputSchema = z.strictObject({
  awaitedTaskIds: z
    .array(identifier)
    .min(1)
    .max(1000)
    .refine((ids) => new Set(ids).size === ids.length),
});

export const agentTeamVerifyInputSchema = z.strictObject({
  resultId: identifier,
  verdict: z.enum(["accepted", "rejected"]),
  evidence: z.strictObject({
    summary: z.string().min(1).max(4000),
    references: z.array(z.string().min(1).max(1000)).min(1).max(100),
  }),
});

export const agentTeamResultsInputSchema = z.strictObject({
  limit: z.number().int().min(1).max(10).default(1),
  afterResultId: identifier.optional(),
  afterCancellationId: identifier.optional(),
});

export function resolveAgentTeamOperationName(
  name: string,
): keyof typeof AGENT_TEAM_TOOL_NAMES | null {
  switch (name) {
    case AGENT_TEAM_TOOL_NAMES.graphDispatch:
      return "graphDispatch";
    case AGENT_TEAM_TOOL_NAMES.delegate:
      return "delegate";
    case AGENT_TEAM_TOOL_NAMES.yield:
      return "yield";
    case AGENT_TEAM_TOOL_NAMES.verify:
      return "verify";
    case AGENT_TEAM_TOOL_NAMES.results:
      return "results";
    default:
      return null;
  }
}

export const AGENT_TEAM_TOOLS: DynamicTool[] = [
  {
    name: AGENT_TEAM_TOOL_NAMES.graphDispatch,
    description:
      "Dispatch the accepted controller route to its worker stage. The server derives your exact current input, scope, role, account and frozen placement. A repeat command refers to the same logical stage. This atomically requests a yield to that stage; end this turn so its dormant work can acquire capacity after your actual native turn settles. A successful command is not a provider acknowledgement or a worker result.",
    inputSchema: z.toJSONSchema(agentTeamControllerDispatchInputSchema),
    presentation: {
      label: {
        pending: "Dispatching graph stage",
        completed: "Dispatched graph stage",
      },
      icon: { glyph: "GitBranch" },
    },
  },
  {
    name: AGENT_TEAM_TOOL_NAMES.delegate,
    description:
      "Delegate a task to an allowed role in this accepted team. The server derives your current task and account scope. Repeat the same call ID only with the same arguments. After delegating, call managed_yield for the direct children you need and end this turn so their queued work can run.",
    inputSchema: z.toJSONSchema(agentTeamDelegateInputSchema),
    presentation: {
      label: {
        pending: "Delegating team task",
        completed: "Delegated team task",
      },
      icon: { glyph: "GitBranch" },
    },
  },
  {
    name: AGENT_TEAM_TOOL_NAMES.yield,
    description:
      "Wait for the specified direct child tasks of your current accepted team task. Then end this turn to release capacity. The server resumes this same thread after their results or confirmed cancellations are available. A received report is not yet a verified result.",
    inputSchema: z.toJSONSchema(agentTeamYieldInputSchema),
    presentation: {
      label: {
        pending: "Waiting for child tasks",
        completed: "Waiting for child tasks",
      },
      icon: { glyph: "Clock" },
    },
  },
  {
    name: AGENT_TEAM_TOOL_NAMES.results,
    description:
      "Read a bounded page of child results and confirmed cancellations included in your current team continuation. An admitted rework stage also receives its exact rejected predecessor and full original business activation in reworkContext; other stages cannot read that source. Use the independent returned cursors to inspect additional pages. Reports remain unverified until explicitly reviewed with managed_verify.",
    inputSchema: z.toJSONSchema(agentTeamResultsInputSchema),
    presentation: {
      label: {
        pending: "Reading team results",
        completed: "Read team results",
      },
      icon: { glyph: "FileText" },
    },
  },
  {
    name: AGENT_TEAM_TOOL_NAMES.verify,
    description:
      "Accept or reject an included direct child's result after inspecting its evidence. Supply a concrete summary and references to checks or artifacts you actually reviewed. This does not grant owner authority or access to sibling tasks.",
    inputSchema: z.toJSONSchema(agentTeamVerifyInputSchema),
    presentation: {
      label: {
        pending: "Reviewing team result",
        completed: "Reviewed team result",
      },
      icon: { glyph: "Check" },
    },
  },
];

export function buildAgentTeamTools(
  definition: AgentTeamDefinition,
  roleId: string,
  graphInputPurpose?:
    | "controller-bootstrap"
    | "controller-wait"
    | "controller-review"
    | "controller-finalize"
    | "stage"
    | "manual-descendant"
    | null,
): DynamicTool[] {
  const role = definition.roles.find((entry) => entry.id === roleId);
  if (role === undefined) throw new Error("Accepted team role is unavailable");
  if (
    isAgentTeamControllerGraphDefinition(definition) &&
    roleId === definition.entryRoleId
  )
    return AGENT_TEAM_TOOLS.filter((tool) =>
      graphInputPurpose === "controller-review"
        ? tool.name === AGENT_TEAM_TOOL_NAMES.results ||
          tool.name === AGENT_TEAM_TOOL_NAMES.verify
        : graphInputPurpose === "controller-bootstrap" ||
            graphInputPurpose === "controller-wait"
          ? tool.name === AGENT_TEAM_TOOL_NAMES.graphDispatch
          : false,
    );
  const allowedRoles = role.delegation.enabled
    ? definition.roles.filter((entry) =>
        role.delegation.allowedRoleIds.includes(entry.id),
      )
    : [];
  return AGENT_TEAM_TOOLS.flatMap((tool) => {
    if (tool.name === AGENT_TEAM_TOOL_NAMES.graphDispatch) return [];
    if (tool.name !== AGENT_TEAM_TOOL_NAMES.delegate) return [tool];
    if (allowedRoles.length === 0) return [];
    return [
      {
        ...tool,
        inputSchema: z.toJSONSchema(
          agentTeamDelegateInputSchema.extend({
            roleId: z
              .enum(allowedRoles.map((entry) => entry.id))
              .describe(
                "Allowed roles in this accepted team: " +
                  allowedRoles
                    .map((entry) => entry.id + ": " + entry.name)
                    .join("; "),
              ),
          }),
        ),
      },
    ];
  });
}
