import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import type {
  AgentTeamChatVisiblePromptInput,
  AgentTeamDefinition,
  PermissionMode,
  PromptInput,
  ProviderAccountBindingSnapshot,
  ThreadProvisionEnvironmentIntent,
} from "@bb/domain";
import { projects, threads } from "./schema.js";
import { agentTeams } from "./agent-team-schema.js";

export const agentTeamChatPreparationErrorCodes = [
  "input_budget",
  "attachment_unavailable",
  "mention_unavailable",
  "invalid_input",
  "interrupted",
  "uncertain",
] as const;

export type AgentTeamChatPreparationErrorCode =
  (typeof agentTeamChatPreparationErrorCodes)[number];

export const agentTeamChatIntents = sqliteTable(
  "agent_team_chat_intents",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    originThreadId: text("origin_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    clientMessageId: text("client_message_id").notNull(),
    queuedMessageId: text("queued_message_id").notNull(),
    sourceInput: text("source_input", { mode: "json" })
      .$type<AgentTeamChatVisiblePromptInput[]>()
      .notNull(),
    sourceHash: text("source_hash").notNull(),
    teamId: text("team_id")
      .notNull()
      .references(() => agentTeams.id, { onDelete: "no action" }),
    teamRevision: integer("team_revision").notNull(),
    snapshot: text("snapshot", { mode: "json" })
      .$type<AgentTeamDefinition>()
      .notNull(),
    roleAccountBindings: text("role_account_bindings", { mode: "json" })
      .$type<Record<string, ProviderAccountBindingSnapshot>>()
      .notNull(),
    originHostId: text("origin_host_id").notNull(),
    originEnvironmentIntent: text("origin_environment_intent", { mode: "json" })
      .$type<ThreadProvisionEnvironmentIntent>()
      .notNull(),
    originProvisioningId: text("origin_provisioning_id"),
    resolvedOriginEnvironmentId: text("resolved_origin_environment_id"),
    permissionCeiling: text("permission_ceiling")
      .$type<PermissionMode>()
      .notNull(),
    routeHash: text("route_hash").notNull(),
    executionInput: text("execution_input", { mode: "json" }).$type<
      PromptInput[]
    >(),
    executionHash: text("execution_hash"),
    preparationState: text("preparation_state", {
      enum: ["pending", "resolving", "prepared", "failed"],
    })
      .notNull()
      .default("pending"),
    preparationGeneration: integer("preparation_generation")
      .notNull()
      .default(0),
    preparationClaimToken: text("preparation_claim_token"),
    preparationLeaseUntil: integer("preparation_lease_until"),
    preparationCompletedClaimToken: text("preparation_completed_claim_token"),
    preparationCompletedAt: integer("preparation_completed_at"),
    preparationErrorCode: text("preparation_error_code", {
      enum: agentTeamChatPreparationErrorCodes,
    }),
    state: text("state", {
      enum: ["accepted", "admitted", "cancelled"],
    })
      .notNull()
      .default("accepted"),
    replacesIntentId: text("replaces_intent_id").references(
      (): AnySQLiteColumn => agentTeamChatIntents.id,
      { onDelete: "no action" },
    ),
    cancelledReason: text("cancelled_reason", {
      enum: ["deleted", "replaced"],
    }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_chat_intents_client_idx").on(
      t.originThreadId,
      t.clientMessageId,
    ),
    uniqueIndex("agent_team_chat_intents_replacement_idx")
      .on(t.replacesIntentId)
      .where(sql`${t.replacesIntentId} IS NOT NULL`),
    index("agent_team_chat_intents_queue_idx").on(t.queuedMessageId, t.id),
    index("agent_team_chat_intents_origin_state_idx").on(
      t.originThreadId,
      t.state,
      t.id,
    ),
    index("agent_team_chat_intents_preparation_idx").on(
      t.preparationState,
      t.preparationLeaseUntil,
      t.id,
    ),
    check(
      "agent_team_chat_intents_origin_binding_check",
      sql`(${t.originProvisioningId} IS NULL OR length(${t.originProvisioningId}) > 0) AND (${t.resolvedOriginEnvironmentId} IS NULL OR (${t.originProvisioningId} IS NOT NULL AND length(${t.resolvedOriginEnvironmentId}) > 0))`,
    ),
    check("agent_team_chat_intents_revision_check", sql`${t.teamRevision} > 0`),
    check(
      "agent_team_chat_intents_input_hashes_check",
      sql`length(${t.sourceHash}) = 64 AND ${t.sourceHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.routeHash}) = 64 AND ${t.routeHash} NOT GLOB '*[^0-9a-f]*' AND (${t.executionHash} IS NULL OR (length(${t.executionHash}) = 64 AND ${t.executionHash} NOT GLOB '*[^0-9a-f]*'))`,
    ),
    check(
      "agent_team_chat_intents_prepared_pair_check",
      sql`(${t.executionInput} IS NULL) = (${t.executionHash} IS NULL)`,
    ),
    check(
      "agent_team_chat_intents_preparation_check",
      sql`CASE ${t.preparationState}
        WHEN 'pending' THEN ${t.preparationGeneration} = 0 AND ${t.executionInput} IS NULL AND ${t.preparationClaimToken} IS NULL AND ${t.preparationLeaseUntil} IS NULL AND ${t.preparationCompletedClaimToken} IS NULL AND ${t.preparationCompletedAt} IS NULL AND ${t.preparationErrorCode} IS NULL
        WHEN 'resolving' THEN ${t.preparationGeneration} > 0 AND ${t.executionInput} IS NULL AND ${t.preparationClaimToken} IS NOT NULL AND ${t.preparationLeaseUntil} IS NOT NULL AND ${t.preparationCompletedClaimToken} IS NULL AND ${t.preparationCompletedAt} IS NULL AND ${t.preparationErrorCode} IS NULL
        WHEN 'prepared' THEN ${t.preparationGeneration} > 0 AND ${t.executionInput} IS NOT NULL AND ${t.preparationClaimToken} IS NULL AND ${t.preparationLeaseUntil} IS NULL AND ${t.preparationCompletedClaimToken} IS NOT NULL AND ${t.preparationCompletedAt} IS NOT NULL AND ${t.preparationErrorCode} IS NULL
        WHEN 'failed' THEN ${t.preparationGeneration} > 0 AND ${t.executionInput} IS NULL AND ${t.preparationClaimToken} IS NULL AND ${t.preparationLeaseUntil} IS NULL AND ${t.preparationCompletedClaimToken} IS NOT NULL AND ${t.preparationCompletedAt} IS NOT NULL AND ${t.preparationErrorCode} IS NOT NULL AND ${t.preparationErrorCode} IN ('input_budget', 'attachment_unavailable', 'mention_unavailable', 'invalid_input', 'interrupted', 'uncertain')
        ELSE 0
      END`,
    ),
    check(
      "agent_team_chat_intents_state_check",
      sql`(${t.state} IN ('accepted', 'admitted') AND ${t.cancelledReason} IS NULL) OR (${t.state} = 'cancelled' AND ${t.cancelledReason} IS NOT NULL AND ${t.cancelledReason} IN ('deleted', 'replaced'))`,
    ),
    check(
      "agent_team_chat_intents_admitted_check",
      sql`${t.state} <> 'admitted' OR ${t.preparationState} = 'prepared'`,
    ),
    check(
      "agent_team_chat_intents_replacement_check",
      sql`${t.replacesIntentId} IS NULL OR ${t.replacesIntentId} <> ${t.id}`,
    ),
  ],
);

export const threadMessageMutations = sqliteTable(
  "thread_message_mutations",
  {
    scopeKey: text("scope_key").notNull(),
    clientMutationId: text("client_mutation_id").notNull(),
    operation: text("operation", {
      enum: [
        "create",
        "send",
        "queue-create",
        "queue-replace",
        "queue-delete",
        "prepare-retry",
      ],
    }).notNull(),
    mutationHash: text("mutation_hash").notNull(),
    threadId: text("thread_id").notNull(),
    targetKind: text("target_kind", { enum: ["provider", "team"] }).notNull(),
    clientMessageId: text("client_message_id").notNull(),
    queuedMessageId: text("queued_message_id"),
    teamIntentId: text("team_intent_id"),
    nativeRequestId: text("native_request_id"),
    reservationState: text("reservation_state", {
      enum: ["reserved", "bound", "committed", "uncertain"],
    }),
    reservationClaimToken: text("reservation_claim_token"),
    reservationLeaseUntil: integer("reservation_lease_until"),
    reservationUncertainty: text("reservation_uncertainty", {
      enum: ["failed", "expired"],
    }),
    preparationGeneration: integer("preparation_generation"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.scopeKey, t.clientMutationId] }),
    index("thread_message_mutations_thread_idx").on(t.threadId),
    index("thread_message_mutations_intent_idx")
      .on(t.teamIntentId)
      .where(sql`${t.teamIntentId} IS NOT NULL`),
    check(
      "thread_message_mutations_hash_check",
      sql`length(${t.mutationHash}) = 64 AND ${t.mutationHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "thread_message_mutations_target_check",
      sql`(${t.targetKind} = 'provider' AND ${t.teamIntentId} IS NULL AND ${t.preparationGeneration} IS NULL) OR (${t.targetKind} = 'team' AND ${t.teamIntentId} IS NOT NULL AND ${t.nativeRequestId} IS NULL)`,
    ),
    check(
      "thread_message_mutations_reservation_check",
      sql`(${t.reservationState} IS NULL AND ${t.reservationClaimToken} IS NULL AND ${t.reservationLeaseUntil} IS NULL AND ${t.reservationUncertainty} IS NULL) OR (${t.targetKind} = 'provider' AND ${t.reservationState} IS NOT NULL AND ${t.reservationClaimToken} IS NOT NULL AND length(${t.reservationClaimToken}) > 0 AND ${t.reservationLeaseUntil} IS NOT NULL AND ${t.reservationLeaseUntil} > ${t.createdAt} AND ((${t.reservationState} IN ('reserved','bound','committed') AND ${t.reservationUncertainty} IS NULL) OR (${t.reservationState} = 'uncertain' AND ${t.reservationUncertainty} IS NOT NULL AND ${t.reservationUncertainty} IN ('failed','expired'))))`,
    ),
    check(
      "thread_message_mutations_retry_check",
      sql`(${t.operation} = 'prepare-retry' AND ${t.targetKind} = 'team' AND ${t.preparationGeneration} IS NOT NULL AND ${t.preparationGeneration} > 0) OR (${t.operation} IN ('create', 'send', 'queue-create', 'queue-replace', 'queue-delete') AND ${t.preparationGeneration} IS NULL)`,
    ),
  ],
);

export const agentTeamChatSourceAttachmentRefs = sqliteTable(
  "agent_team_chat_source_attachment_refs",
  {
    intentId: text("intent_id")
      .notNull()
      .references(() => agentTeamChatIntents.id, { onDelete: "cascade" }),
    sourceProjectId: text("source_project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    storedPath: text("stored_path").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.intentId, t.sourceProjectId, t.storedPath] }),
    index("agent_team_chat_source_attachment_refs_path_idx").on(
      t.sourceProjectId,
      t.storedPath,
      t.intentId,
    ),
    check(
      "agent_team_chat_source_attachment_refs_path_check",
      sql`length(${t.storedPath}) > 0 AND instr(${t.storedPath}, char(0)) = 0`,
    ),
  ],
);
