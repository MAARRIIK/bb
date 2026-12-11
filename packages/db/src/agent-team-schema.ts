import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import type {
  AgentTeamDefinition,
  PermissionMode,
  PromptInput,
  ProviderAccountBindingSnapshot,
  AgentTeamWorkspaceSnapshot,
} from "@bb/domain";
import { projects, threads } from "./schema.js";

export const agentTeams = sqliteTable(
  "agent_teams",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    name: text("name").notNull(),
    definition: text("definition", { mode: "json" })
      .$type<AgentTeamDefinition>()
      .notNull(),
    archivedAt: integer("archived_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("agent_teams_project_idx").on(t.projectId, t.archivedAt, t.id),
    check("agent_teams_revision_check", sql.raw('"revision" > 0')),
  ],
);

export const projectAgentTeamBindings = sqliteTable(
  "project_agent_team_bindings",
  {
    projectId: text("project_id")
      .primaryKey()
      .references(() => projects.id, { onDelete: "cascade" }),
    teamId: text("team_id").references(() => agentTeams.id, {
      onDelete: "cascade",
    }),
    revision: integer("revision").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("project_agent_team_bindings_team_idx").on(t.teamId),
    check(
      "project_agent_team_bindings_revision_check",
      sql.raw('"revision" > 0'),
    ),
  ],
);

export const agentTeamRequests = sqliteTable(
  "agent_team_requests",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    teamId: text("team_id")
      .notNull()
      .references(() => agentTeams.id, { onDelete: "no action" }),
    originThreadId: text("origin_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    originEnvironmentId: text("origin_environment_id"),
    originHostId: text("origin_host_id"),
    workspaceSnapshot: text("workspace_snapshot", { mode: "json" }).$type<AgentTeamWorkspaceSnapshot>(),
    originRequestId: text("origin_request_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    input: text("input", { mode: "json" }).$type<PromptInput[]>().notNull(),
    sourceInput: text("source_input", { mode: "json" }).$type<PromptInput[]>(),
    executionHash: text("execution_hash"),
    permissionCeiling: text("permission_ceiling").$type<PermissionMode>(),
    payloadHash: text("payload_hash").notNull(),
    roleAccountBindings: text("role_account_bindings", { mode: "json" }).$type<
      Record<string, ProviderAccountBindingSnapshot>
    >(),
    snapshot: text("snapshot", { mode: "json" })
      .$type<AgentTeamDefinition>()
      .notNull(),
    status: text("status", {
      enum: ["accepted", "running", "completed", "failed", "cancelled"],
    }).notNull(),
    generation: integer("generation").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    check(
      "agent_team_requests_permission_ceiling_check",
      sql`${t.permissionCeiling} IS NULL OR ${t.permissionCeiling} IN ('accept-edits','auto','full')`,
    ),
    uniqueIndex("agent_team_requests_idempotency_idx").on(
      t.originThreadId,
      t.idempotencyKey,
    ),
    uniqueIndex("agent_team_requests_origin_idx").on(
      t.originThreadId,
      t.originRequestId,
    ),
    index("agent_team_requests_project_status_idx").on(
      t.projectId,
      t.status,
      t.id,
    ),
    index("agent_team_requests_team_idx").on(t.teamId, t.id),
    check(
      "agent_team_requests_origin_placement_check",
      sql.raw('("origin_environment_id" IS NULL) = ("origin_host_id" IS NULL)'),
    ),
    check("agent_team_requests_generation_check", sql.raw('"generation" >= 0')),
    check(
      "agent_team_requests_prepared_input_check",
      sql.raw('(\"source_input\" IS NULL) = (\"execution_hash\" IS NULL)'),
    ),
    check(
      "agent_team_requests_status_check",
      sql.raw(
        "\"status\" IN ('accepted','running','completed','failed','cancelled')",
      ),
    ),
  ],
);

export const agentTeamTasks = sqliteTable(
  "agent_team_tasks",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id")
      .notNull()
      .references(() => agentTeamRequests.id, { onDelete: "cascade" }),
    parentTaskId: text("parent_task_id").references(
      (): AnySQLiteColumn => agentTeamTasks.id,
      { onDelete: "cascade" },
    ),
    roleId: text("role_id").notNull(),
    delegationKey: text("delegation_key").notNull(),
    prompt: text("prompt").notNull(),
    depth: integer("depth").notNull(),
    permissionCeiling: text("permission_ceiling")
      .$type<PermissionMode>()
      .notNull(),
    status: text("status", {
      enum: [
        "accepted",
        "queued",
        "running",
        "awaiting_review",
        "completed",
        "failed",
        "cancelled",
      ],
    }).notNull(),
    generation: integer("generation").notNull(),
    result: text("result"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_tasks_delegation_idx").on(
      t.requestId,
      t.delegationKey,
    ),
    uniqueIndex("agent_team_tasks_root_idx")
      .on(t.requestId)
      .where(sql.raw('"parent_task_id" IS NULL')),
    index("agent_team_tasks_parent_idx").on(t.parentTaskId, t.status, t.id),
    index("agent_team_tasks_request_idx").on(t.requestId, t.status, t.id),
    check(
      "agent_team_tasks_depth_check",
      sql.raw(
        '"depth" BETWEEN 0 AND 3 AND ("parent_task_id" IS NULL) = ("depth" = 0)',
      ),
    ),
    check("agent_team_tasks_generation_check", sql.raw('"generation" >= 0')),
    check(
      "agent_team_tasks_status_check",
      sql.raw(
        "\"status\" IN ('accepted','queued','running','awaiting_review','completed','failed','cancelled')",
      ),
    ),
  ],
);

export const agentTeamTaskExecutions = sqliteTable(
  "agent_team_task_executions",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => agentTeamTasks.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    taskGeneration: integer("task_generation").notNull(),
    requestGeneration: integer("request_generation").notNull(),
    threadId: text("thread_id").notNull(),
    queuedMessageId: text("queued_message_id").notNull(),
    queuedContentHash: text("queued_content_hash").notNull(),
    stopRequestedAt: integer("stop_requested_at"),
    stopSettledAt: integer("stop_settled_at"),
    stopOutcome: text("stop_outcome", {
      enum: ["never-started", "runtime-ack", "runtime-gone"],
    }),
    stopProviderId: text("stop_provider_id"),
    stopProviderSessionId: text("stop_provider_session_id"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_task_executions_attempt_idx").on(
      t.taskId,
      t.attempt,
    ),
    uniqueIndex("agent_team_task_executions_queue_idx").on(t.queuedMessageId),
    uniqueIndex("agent_team_task_executions_thread_idx").on(t.threadId),
    index("agent_team_task_executions_pending_stop_idx")
      .on(t.stopRequestedAt, t.id)
      .where(
        sql.raw(
          '"stop_requested_at" IS NOT NULL AND "stop_settled_at" IS NULL',
        ),
      ),
    check(
      "agent_team_task_executions_stop_check",
      sql.raw(
        `("stop_requested_at" IS NULL) = ("stop_provider_id" IS NULL) AND ("stop_settled_at" IS NULL) = ("stop_outcome" IS NULL) AND ("stop_requested_at" IS NOT NULL OR ("stop_settled_at" IS NULL AND "stop_provider_session_id" IS NULL)) AND ("stop_requested_at" IS NULL OR "stop_requested_at" >= 0) AND ("stop_settled_at" IS NULL OR "stop_settled_at" >= "stop_requested_at") AND ("stop_outcome" IS NULL OR "stop_outcome" IN ('never-started','runtime-ack','runtime-gone'))`,
      ),
    ),
    check(
      "agent_team_task_executions_attempt_check",
      sql.raw(
        '"attempt" > 0 AND "task_generation" >= 0 AND "request_generation" >= 0',
      ),
    ),
  ],
);

export const agentTeamManagedInputs = sqliteTable(
  "agent_team_managed_inputs",
  {
    id: text("id").primaryKey(),
    executionId: text("execution_id")
      .notNull()
      .references(() => agentTeamTaskExecutions.id, { onDelete: "cascade" }),
    queuedMessageId: text("queued_message_id").notNull(),
    kind: text("kind", { enum: ["initial", "child-results"] }).notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    taskGeneration: integer("task_generation").notNull(),
    requestGeneration: integer("request_generation").notNull(),
    queuedContentHash: text("queued_content_hash").notNull(),
    awaitedTaskIds: text("awaited_task_ids", { mode: "json" })
      .$type<string[]>()
      .notNull(),
    resultIds: text("result_ids", { mode: "json" }).$type<string[]>().notNull(),
    cancellationIds: text("cancellation_ids", { mode: "json" })
      .$type<string[]>()
      .notNull(),
    yieldRequestedAt: integer("yield_requested_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_managed_inputs_queue_idx").on(t.queuedMessageId),
    uniqueIndex("agent_team_managed_inputs_key_idx").on(
      t.executionId,
      t.idempotencyKey,
    ),
    index("agent_team_managed_inputs_execution_idx").on(
      t.executionId,
      t.createdAt,
      t.id,
    ),
    check(
      "agent_team_managed_inputs_kind_check",
      sql.raw(
        '"kind" IN (\'initial\',\'child-results\') AND "task_generation" >= 0 AND "request_generation" >= 0',
      ),
    ),
    check(
      "agent_team_managed_inputs_wait_check",
      sql.raw(
        'json_valid("awaited_task_ids") AND json_type("awaited_task_ids") = \'array\' AND json_valid("result_ids") AND json_type("result_ids") = \'array\' AND json_valid("cancellation_ids") AND json_type("cancellation_ids") = \'array\' AND ("yield_requested_at" IS NULL OR "yield_requested_at" >= 0)',
      ),
    ),
  ],
);

export interface AgentTeamResultEvidence {
  summary: string;
  references: string[];
}

export const agentTeamTaskResults = sqliteTable(
  "agent_team_task_results",
  {
    id: text("id").primaryKey(),
    inputId: text("input_id")
      .notNull()
      .references(() => agentTeamManagedInputs.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => agentTeamTasks.id, { onDelete: "cascade" }),
    taskGeneration: integer("task_generation").notNull(),
    requestGeneration: integer("request_generation").notNull(),
    actualRequestId: text("actual_request_id").notNull(),
    turnId: text("turn_id"),
    providerId: text("provider_id").notNull(),
    providerSessionId: text("provider_session_id"),
    terminalState: text("terminal_state", {
      enum: ["succeeded", "failed", "cancelled"],
    }).notNull(),
    output: text("output").notNull(),
    outputEventSequence: integer("output_event_sequence"),
    outputTruncated: integer("output_truncated", { mode: "boolean" }).notNull(),
    verdict: text("verdict", {
      enum: ["unverified", "accepted", "rejected"],
    }).notNull(),
    evidence: text("evidence", {
      mode: "json",
    }).$type<AgentTeamResultEvidence>(),
    verifierKind: text("verifier_kind", { enum: ["owner", "managed-input"] }),
    verifierInputId: text("verifier_input_id").references(
      () => agentTeamManagedInputs.id,
      { onDelete: "no action" },
    ),
    verifiedAt: integer("verified_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_task_results_input_idx").on(t.inputId),
    uniqueIndex("agent_team_task_results_generation_idx").on(
      t.taskId,
      t.taskGeneration,
    ),
    check(
      "agent_team_task_results_terminal_check",
      sql.raw(
        '"terminal_state" IN (\'succeeded\',\'failed\',\'cancelled\') AND ("terminal_state" <> \'succeeded\' OR "turn_id" IS NOT NULL) AND length("output") <= 65536 AND "task_generation" >= 0 AND "request_generation" >= 0 AND ("output_event_sequence" IS NULL OR "output_event_sequence" >= 0)',
      ),
    ),
    check(
      "agent_team_task_results_verdict_check",
      sql.raw(
        '"verdict" IN (\'unverified\',\'accepted\',\'rejected\') AND ("verdict" = \'unverified\') = ("verified_at" IS NULL) AND ("verdict" = \'unverified\') = ("evidence" IS NULL) AND ("verdict" = \'unverified\') = ("verifier_kind" IS NULL) AND ("verifier_kind" IS NULL OR "verifier_kind" IN (\'owner\',\'managed-input\')) AND ("verifier_kind" IS \'managed-input\') = ("verifier_input_id" IS NOT NULL)',
      ),
    ),
  ],
);

export const agentTeamTaskCancellations = sqliteTable(
  "agent_team_task_cancellations",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => agentTeamTasks.id, { onDelete: "cascade" }),
    taskGeneration: integer("task_generation").notNull(),
    cancelledGeneration: integer("cancelled_generation").notNull(),
    requestGeneration: integer("request_generation").notNull(),
    executionId: text("execution_id").references(
      () => agentTeamTaskExecutions.id,
      { onDelete: "no action" },
    ),
    stopRequestedAt: integer("stop_requested_at"),
    admissionProof: text("admission_proof", {
      enum: ["not-admitted", "requires-stop"],
    }).notNull(),
    requestedAt: integer("requested_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_task_cancellations_generation_idx").on(
      t.taskId,
      t.cancelledGeneration,
    ),
    check(
      "agent_team_task_cancellations_generation_check",
      sql.raw(
        '"task_generation" >= 0 AND "cancelled_generation" = "task_generation" + 1 AND "request_generation" >= 0 AND "requested_at" >= 0',
      ),
    ),
    check(
      "agent_team_task_cancellations_admission_check",
      sql.raw(
        `"admission_proof" IN ('not-admitted','requires-stop') AND ("execution_id" IS NOT NULL OR "stop_requested_at" IS NULL) AND ("stop_requested_at" IS NULL OR "stop_requested_at" >= 0) AND ("admission_proof" <> 'requires-stop' OR ("execution_id" IS NOT NULL AND "stop_requested_at" IS NOT NULL))`,
      ),
    ),
  ],
);

export const agentTeamOriginDeliveries = sqliteTable(
  "agent_team_origin_deliveries",
  {
    resultId: text("result_id")
      .primaryKey()
      .references(() => agentTeamTaskResults.id, { onDelete: "cascade" }),
    requestId: text("request_id")
      .notNull()
      .references(() => agentTeamRequests.id, { onDelete: "cascade" }),
    originThreadId: text("origin_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    eventSequence: integer("event_sequence"),
    status: text("status", { enum: ["delivered", "suppressed"] }).notNull(),
    reason: text("reason"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("agent_team_origin_deliveries_request_idx").on(t.requestId),
    index("agent_team_origin_deliveries_origin_idx").on(t.originThreadId),
    check(
      "agent_team_origin_deliveries_status_check",
      sql.raw(
        `("status" = 'delivered' AND "event_sequence" IS NOT NULL AND "event_sequence" > 0 AND "reason" IS NULL) OR ("status" = 'suppressed' AND "event_sequence" IS NULL AND "reason" IS NOT NULL AND length("reason") > 0)`,
      ),
    ),
    check(
      "agent_team_origin_deliveries_created_check",
      sql.raw('"created_at" >= 0'),
    ),
  ],
);
