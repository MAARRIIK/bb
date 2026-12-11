import { z } from "zod";

const id = z.string().min(1).max(128).refine((value) => value === value.trim());
export const agentTeamWorkspacePolicySchema = z.strictObject({
  version: z.literal(1),
  ownership: z.literal("exclusive-workspace"),
  assignments: z.array(z.strictObject({
    roleId: id,
    environment: z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("origin") }),
      z.strictObject({ type: z.literal("reuse"), environmentId: id }),
    ]),
  })).min(1).max(64),
}).superRefine((policy, context) => {
  if (new Set(policy.assignments.map((item) => item.roleId)).size !== policy.assignments.length)
    context.addIssue({ code: "custom", message: "Workspace assignments must have unique roles" });
});
export type AgentTeamWorkspacePolicy = z.infer<typeof agentTeamWorkspacePolicySchema>;

export const agentTeamWorkspaceSnapshotSchema = z.strictObject({
  version: z.literal(1),
  policyHash: z.string().regex(/^[0-9a-f]{64}$/),
  placements: z.array(z.strictObject({
    roleId: id, environmentId: id, hostId: id,
    cwd: z.string().min(1).max(16384),
    isWorktree: z.boolean(), branchName: z.string().nullable(), baseBranch: z.string().nullable(),
    providerId: z.string().nullable(), instanceKey: z.string().nullable(),
    attempt: z.number().int().nonnegative(),
  })).min(1).max(64),
});
export type AgentTeamWorkspaceSnapshot = z.infer<typeof agentTeamWorkspaceSnapshotSchema>;
