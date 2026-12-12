import { z } from "zod";
import { agentTeamDefinitionSchema } from "@bb/domain";

const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const saveAgentTeamRequestSchema = z.strictObject({
  definition: agentTeamDefinitionSchema,
  assignment: z.strictObject({
    attached: z.boolean(),
    expectedRevision: revision.nullable(),
  }).optional(),
  expectedRevision: revision.nullable(),
});
export const projectAgentTeamBindingSchema = z.strictObject({
  projectId: z.string().min(1),
  teamId: z.string().min(1).nullable(),
  revision,
  updatedAt: z.number().int().nonnegative(),
});
export const setProjectAgentTeamRequestSchema = z.strictObject({
  teamId: z.string().min(1).max(128).nullable(),
  expectedRevision: revision.nullable(),
  expectedTeamRevision: revision.nullable(),
});
export const projectAgentTeamsResponseSchema = z.strictObject({
  teams: z.array(agentTeamDefinitionSchema),
  controllerRoute: z
    .strictObject({ teamId: z.string().min(1), revision })
    .nullable()
    .optional(),
  summaries: z
    .array(
      z.strictObject({
        teamId: z.string().min(1),
        latest: z
          .strictObject({
            requestId: z.string().min(1),
            threadId: z.string().min(1),
          })
          .optional(),
        status: z.enum([
          "accepted",
          "running",
          "completed",
          "cancelled",
          "failed",
        ]),
        total: z.number().int().nonnegative(),
        completed: z.number().int().nonnegative(),
      }),
    )
    .optional(),
  binding: projectAgentTeamBindingSchema.nullable(),
});
export type SaveAgentTeamRequest = z.infer<typeof saveAgentTeamRequestSchema>;
export type SetProjectAgentTeamRequest = z.infer<
  typeof setProjectAgentTeamRequestSchema
>;
export type ProjectAgentTeamBinding = z.infer<
  typeof projectAgentTeamBindingSchema
>;
export type ProjectAgentTeamsResponse = z.infer<
  typeof projectAgentTeamsResponseSchema
>;

const activeTeamLaunchSchema = z
  .strictObject({
    launchId: z.string().min(1),
    requestId: z.string().min(1),
    requestGeneration: z.number().int().nonnegative(),
    rootTaskId: z.string().min(1),
    rootTaskGeneration: z.number().int().nonnegative(),
  })
  .nullable();
export const agentTeamDestinationSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("provider"),
    reason: z.enum(["managed", "project-default"]),
    activeTeamLaunch: activeTeamLaunchSchema,
  }),
  z.strictObject({
    kind: z.literal("team"),
    teamId: z.string().min(1),
    name: z.string().min(1),
    revision,
    entryRoleId: z.string().min(1),
    activeTeamLaunch: activeTeamLaunchSchema,
  }),
  z.strictObject({
    kind: z.literal("team-unconfigured"),
    activeTeamLaunch: activeTeamLaunchSchema,
  }),
]);
export type AgentTeamDestination = z.infer<typeof agentTeamDestinationSchema>;

export const archiveAgentTeamRequestSchema = z.strictObject({
  expectedRevision: revision,
});
export const archiveAgentTeamResponseSchema = z.strictObject({
  teamId: z.string().min(1),
  revision,
  archived: z.literal(true),
});
export type ArchiveAgentTeamRequest = z.infer<
  typeof archiveAgentTeamRequestSchema
>;
export type ArchiveAgentTeamResponse = z.infer<
  typeof archiveAgentTeamResponseSchema
>;
