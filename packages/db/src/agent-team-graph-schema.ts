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
import type { PromptInput } from "@bb/domain";
import { threads } from "./schema.js";
import {
  agentTeamManagedInputs,
  agentTeamRequests,
  agentTeamTaskResults,
  agentTeamTasks,
} from "./agent-team-schema.js";

export const agentTeamGraphScopes = sqliteTable(
  "agent_team_graph_scopes",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id")
      .notNull()
      .references(() => agentTeamRequests.id, { onDelete: "cascade" }),
    requestGeneration: integer("request_generation").notNull(),
    ownerTaskId: text("owner_task_id")
      .notNull()
      .references(() => agentTeamTasks.id, { onDelete: "cascade" }),
    ownerGeneration: integer("owner_generation").notNull(),
    parentScopeId: text("parent_scope_id").references(
      (): AnySQLiteColumn => agentTeamGraphScopes.id,
      { onDelete: "cascade" },
    ),
    controlThreadId: text("control_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    originEnvironmentId: text("origin_environment_id").notNull(),
    originHostId: text("origin_host_id").notNull(),
    graphVersion: integer("graph_version").notNull(),
    compilerVersion: text("compiler_version", {
      enum: [
        "controller-sequential-v1",
        "controller-sequential-rework-v1",
        "controller-sequential-cycles-v1",
      ],
    }),
    compiledPlanHash: text("compiled_plan_hash"),
    currentControlInputId: text("current_control_input_id").references(
      () => agentTeamManagedInputs.id,
      { onDelete: "no action" },
    ),
    definitionHash: text("definition_hash").notNull(),
    graphHash: text("graph_hash").notNull(),
    ownerRoleHash: text("owner_role_hash").notNull(),
    phase: text("phase", {
      enum: [
        "parked",
        "active",
        "blocked",
        "finalizing",
        "cancel_pending",
        "closed",
      ],
    }).notNull(),
    waitEpoch: integer("wait_epoch").notNull(),
    cancelEpoch: integer("cancel_epoch").notNull(),
    transitionCount: integer("transition_count").notNull(),
    controlTurnCount: integer("control_turn_count").notNull(),
    deadlineAt: integer("deadline_at").notNull(),
    closedAt: integer("closed_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_graph_scopes_control_idx").on(t.controlThreadId),
    uniqueIndex("agent_team_graph_scopes_owner_idx").on(
      t.ownerTaskId,
      t.ownerGeneration,
    ),
    uniqueIndex("agent_team_graph_scopes_root_idx")
      .on(t.requestId, t.requestGeneration)
      .where(sql`${t.parentScopeId} IS NULL`),
    index("agent_team_graph_scopes_settlement_idx").on(
      t.phase,
      t.updatedAt,
      t.id,
    ),
    index("agent_team_graph_scopes_request_idx").on(t.requestId, t.phase, t.id),
    check(
      "agent_team_graph_scopes_generation_check",
      sql`${t.requestGeneration} >= 0 AND ${t.ownerGeneration} >= 0 AND ${t.graphVersion} IN (1,2) AND ${t.waitEpoch} >= 0 AND ${t.cancelEpoch} >= 0 AND ${t.transitionCount} >= 0 AND ${t.controlTurnCount} >= 0`,
    ),
    check(
      "agent_team_graph_scopes_compiler_check",
      sql`(${t.graphVersion} = 1 AND ${t.compilerVersion} IS NULL AND ${t.compiledPlanHash} IS NULL AND ${t.currentControlInputId} IS NULL) OR (${t.graphVersion} = 2 AND ${t.compilerVersion} IS NOT NULL AND ${t.compiledPlanHash} IS NOT NULL AND ${t.compilerVersion} IN ('controller-sequential-v1','controller-sequential-rework-v1','controller-sequential-cycles-v1') AND length(${t.compiledPlanHash}) = 64 AND ${t.compiledPlanHash} NOT GLOB '*[^0-9a-f]*')`,
    ),
    check(
      "agent_team_graph_scopes_hash_check",
      sql`length(${t.definitionHash}) = 64 AND ${t.definitionHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.graphHash}) = 64 AND ${t.graphHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.ownerRoleHash}) = 64 AND ${t.ownerRoleHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "agent_team_graph_scopes_phase_check",
      sql`${t.phase} IN ('parked','active','blocked','finalizing','cancel_pending','closed') AND (${t.phase} = 'closed') = (${t.closedAt} IS NOT NULL)`,
    ),
    check(
      "agent_team_graph_scopes_time_check",
      sql`${t.createdAt} >= 0 AND ${t.updatedAt} >= ${t.createdAt} AND ${t.deadlineAt} > ${t.createdAt} AND (${t.closedAt} IS NULL OR ${t.closedAt} >= ${t.createdAt})`,
    ),
  ],
);

type AgentTeamGraphReviewReworkDisposition = {
  version: 1;
  sourceStageDecisionId: string;
  branchRootDecisionId: string;
  edgeId: string;
  nextReworkOrdinal: number;
  verificationSourceHash: string;
  decidedAt: number;
} & (
  | { kind: "reserved"; stageDecisionId: string }
  | {
      kind: "budget-exhausted";
      exceeded: (
        | "reworks-per-branch"
        | "transitions"
        | "traversals-per-edge"
        | "visits-per-node"
        | "tasks"
        | "control-turns"
      )[];
    }
);

type AgentTeamGraphReviewAcceptedOutcomeDisposition = {
  version: 1;
  sourceStageDecisionId: string;
  sourceResultId: string;
  sourceInputId: string;
  verifierInputId: string;
  branchRootDecisionId: string;
  edgeId: string;
  trigger: "success" | "failure";
  verificationSourceHash: string;
  decidedAt: number;
} & (
  | { kind: "stage-reserved"; targetDecisionId: string }
  | { kind: "controller-return"; targetDecisionId: string }
  | {
      kind: "budget-exhausted";
      exceeded: (
        | "transitions"
        | "traversals-per-edge"
        | "visits-per-node"
        | "tasks"
        | "control-turns"
      )[];
    }
);

export const agentTeamGraphDecisions = sqliteTable(
  "agent_team_graph_decisions",
  {
    id: text("id").primaryKey(),
    scopeId: text("scope_id")
      .notNull()
      .references(() => agentTeamGraphScopes.id, { onDelete: "cascade" }),
    decisionKey: text("decision_key").notNull(),
    reviewReworkDisposition: text("review_rework_disposition", {
      mode: "json",
    }).$type<AgentTeamGraphReviewReworkDisposition>(),
    reviewAcceptedOutcomeDisposition: text(
      "review_accepted_outcome_disposition",
      {
        mode: "json",
      },
    ).$type<AgentTeamGraphReviewAcceptedOutcomeDisposition>(),
    kind: text("kind", {
      enum: [
        "bootstrap",
        "controller-dispatch",
        "result-edge",
        "review",
        "finalize",
        "retry",
      ],
    }).notNull(),
    targetKind: text("target_kind", { enum: ["stage", "control"] }).notNull(),
    state: text("state", {
      enum: ["pending", "reserved", "bound", "cancel_pending", "cancelled"],
    }).notNull(),
    capacityState: text("capacity_state", {
      enum: ["dormant", "held", "released"],
    }).notNull(),
    requestGeneration: integer("request_generation").notNull(),
    ownerGeneration: integer("owner_generation").notNull(),
    waitEpoch: integer("wait_epoch").notNull(),
    cancelEpoch: integer("cancel_epoch").notNull(),
    graphHash: text("graph_hash").notNull(),
    sourceInputId: text("source_input_id").references(
      () => agentTeamManagedInputs.id,
      { onDelete: "cascade" },
    ),
    sourceResultId: text("source_result_id").references(
      () => agentTeamTaskResults.id,
      { onDelete: "cascade" },
    ),
    verifierInputId: text("verifier_input_id").references(
      () => agentTeamManagedInputs.id,
      { onDelete: "cascade" },
    ),
    edgeId: text("edge_id"),
    sourceHash: text("source_hash").notNull(),
    targetNodeId: text("target_node_id"),
    targetRoleId: text("target_role_id").notNull(),
    targetRoleHash: text("target_role_hash").notNull(),
    targetTaskId: text("target_task_id")
      .notNull()
      .references(() => agentTeamTasks.id, { onDelete: "cascade" }),
    targetTaskGeneration: integer("target_task_generation").notNull(),
    targetThreadId: text("target_thread_id").notNull(),
    targetQueuedMessageId: text("target_queued_message_id"),
    targetInputId: text("target_input_id").references(
      () => agentTeamManagedInputs.id,
      { onDelete: "cascade" },
    ),
    input: text("input", { mode: "json" }).$type<PromptInput[]>().notNull(),
    payloadHash: text("payload_hash").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_graph_decisions_dispatch_idx")
      .on(t.scopeId, t.sourceInputId, t.edgeId)
      .where(sql`${t.kind} = 'controller-dispatch'`),
    uniqueIndex("agent_team_graph_decisions_target_queue_idx")
      .on(t.targetQueuedMessageId)
      .where(sql`${t.targetQueuedMessageId} IS NOT NULL`),
    index("agent_team_graph_decisions_target_input_idx")
      .on(t.targetInputId, t.id)
      .where(sql`${t.targetInputId} IS NOT NULL`),
    index("agent_team_graph_decisions_ready_idx").on(
      t.state,
      t.capacityState,
      t.createdAt,
      t.id,
    ),
    uniqueIndex("agent_team_graph_decisions_bootstrap_idx")
      .on(t.scopeId)
      .where(sql`${t.kind} = 'bootstrap'`),
    uniqueIndex("agent_team_graph_decisions_result_edge_idx")
      .on(t.scopeId, t.sourceResultId, t.edgeId)
      .where(sql`${t.kind} = 'result-edge'`),
    uniqueIndex("agent_team_graph_decisions_key_idx").on(
      t.scopeId,
      t.decisionKey,
    ),
    uniqueIndex("agent_team_graph_decisions_stage_task_idx")
      .on(t.targetTaskId)
      .where(sql`${t.targetKind} = 'stage'`),
    uniqueIndex("agent_team_graph_decisions_stage_thread_idx")
      .on(t.targetThreadId)
      .where(sql`${t.targetKind} = 'stage'`),
    uniqueIndex("agent_team_graph_decisions_held_thread_idx")
      .on(t.targetThreadId)
      .where(sql`${t.capacityState} = 'held'`),
    index("agent_team_graph_decisions_capacity_idx").on(
      t.capacityState,
      t.scopeId,
      t.id,
    ),
    index("agent_team_graph_decisions_source_idx").on(
      t.sourceResultId,
      t.edgeId,
    ),
    check(
      "agent_team_graph_decisions_kind_check",
      sql`${t.kind} IN ('bootstrap','controller-dispatch','result-edge','review','finalize','retry') AND ${t.targetKind} IN ('stage','control') AND ((${t.kind} = 'bootstrap' AND ${t.targetKind} IN ('stage','control') AND ${t.targetNodeId} IS NOT NULL AND ${t.sourceResultId} IS NULL AND ${t.edgeId} IS NULL) OR (${t.kind} = 'controller-dispatch' AND ${t.targetKind} = 'stage' AND ${t.targetNodeId} IS NOT NULL AND ${t.sourceInputId} IS NOT NULL AND ${t.sourceResultId} IS NULL AND ${t.verifierInputId} IS NULL AND ${t.edgeId} IS NOT NULL) OR (${t.kind} = 'result-edge' AND ${t.targetKind} = 'stage' AND ${t.targetNodeId} IS NOT NULL AND ${t.sourceResultId} IS NOT NULL AND ${t.verifierInputId} IS NOT NULL AND ${t.edgeId} IS NOT NULL) OR (${t.kind} IN ('review','finalize') AND ${t.targetKind} = 'control' AND ${t.targetNodeId} IS NULL AND ${t.edgeId} IS NULL) OR ${t.kind} = 'retry')`,
    ),
    check(
      "agent_team_graph_decisions_state_check",
      sql`${t.state} IN ('pending','reserved','bound','cancel_pending','cancelled') AND ${t.capacityState} IN ('dormant','held','released') AND (${t.state} <> 'cancelled' OR ${t.capacityState} = 'released') AND (${t.capacityState} <> 'held' OR ${t.state} IN ('reserved','bound','cancel_pending'))`,
    ),
    check(
      "agent_team_graph_decisions_review_rework_check",
      sql`${t.reviewReworkDisposition} IS NULL OR CASE WHEN json_valid(${t.reviewReworkDisposition}) THEN ${t.kind} = 'review' AND json_type(${t.reviewReworkDisposition}) IS 'object' AND json_type(${t.reviewReworkDisposition}, '$.version') IS 'integer' AND json_extract(${t.reviewReworkDisposition}, '$.version') = 1 AND json_type(${t.reviewReworkDisposition}, '$.sourceStageDecisionId') IS 'text' AND length(json_extract(${t.reviewReworkDisposition}, '$.sourceStageDecisionId')) > 0 AND json_type(${t.reviewReworkDisposition}, '$.branchRootDecisionId') IS 'text' AND length(json_extract(${t.reviewReworkDisposition}, '$.branchRootDecisionId')) > 0 AND json_type(${t.reviewReworkDisposition}, '$.edgeId') IS 'text' AND length(json_extract(${t.reviewReworkDisposition}, '$.edgeId')) > 0 AND json_type(${t.reviewReworkDisposition}, '$.nextReworkOrdinal') IS 'integer' AND json_extract(${t.reviewReworkDisposition}, '$.nextReworkOrdinal') BETWEEN 1 AND 9007199254740991 AND json_type(${t.reviewReworkDisposition}, '$.verificationSourceHash') IS 'text' AND length(json_extract(${t.reviewReworkDisposition}, '$.verificationSourceHash')) = 64 AND json_extract(${t.reviewReworkDisposition}, '$.verificationSourceHash') NOT GLOB '*[^0-9a-f]*' AND json_type(${t.reviewReworkDisposition}, '$.decidedAt') IS 'integer' AND json_extract(${t.reviewReworkDisposition}, '$.decidedAt') BETWEEN 0 AND 9007199254740991 AND ((json_extract(${t.reviewReworkDisposition}, '$.kind') IS 'reserved' AND json_type(${t.reviewReworkDisposition}, '$.stageDecisionId') IS 'text' AND length(json_extract(${t.reviewReworkDisposition}, '$.stageDecisionId')) > 0 AND json_remove(${t.reviewReworkDisposition}, '$.version', '$.kind', '$.sourceStageDecisionId', '$.branchRootDecisionId', '$.edgeId', '$.nextReworkOrdinal', '$.verificationSourceHash', '$.decidedAt', '$.stageDecisionId') = '{}') OR (json_extract(${t.reviewReworkDisposition}, '$.kind') IS 'budget-exhausted' AND json_type(${t.reviewReworkDisposition}, '$.exceeded') IS 'array' AND json_array_length(${t.reviewReworkDisposition}, '$.exceeded') > 0 AND json_remove(${t.reviewReworkDisposition}, '$.version', '$.kind', '$.sourceStageDecisionId', '$.branchRootDecisionId', '$.edgeId', '$.nextReworkOrdinal', '$.verificationSourceHash', '$.decidedAt', '$.exceeded') = '{}')) ELSE 0 END`,
    ),
    check(
      "agent_team_graph_decisions_accepted_outcome_check",
      sql`${t.reviewAcceptedOutcomeDisposition} IS NULL OR CASE WHEN json_valid(${t.reviewAcceptedOutcomeDisposition}) THEN ${t.kind} = 'review' AND json_type(${t.reviewAcceptedOutcomeDisposition}) IS 'object' AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.kind') IS 'text' AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.version') IS 'integer' AND json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.version') = 1 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.sourceStageDecisionId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.sourceStageDecisionId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.sourceResultId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.sourceResultId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.sourceInputId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.sourceInputId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.verifierInputId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.verifierInputId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.branchRootDecisionId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.branchRootDecisionId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.edgeId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.edgeId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.trigger') IS 'text' AND json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.trigger') IN ('success','failure') AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.verificationSourceHash') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.verificationSourceHash')) = 64 AND json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.verificationSourceHash') NOT GLOB '*[^0-9a-f]*' AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.decidedAt') IS 'integer' AND json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.decidedAt') BETWEEN 0 AND 9007199254740991 AND ((json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.kind') IN ('stage-reserved','controller-return') AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.targetDecisionId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.targetDecisionId')) BETWEEN 1 AND 128 AND json_remove(${t.reviewAcceptedOutcomeDisposition}, '$.version', '$.sourceStageDecisionId', '$.sourceResultId', '$.sourceInputId', '$.verifierInputId', '$.branchRootDecisionId', '$.edgeId', '$.trigger', '$.verificationSourceHash', '$.decidedAt', '$.kind', '$.targetDecisionId') = '{}') OR (json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.kind') IS 'budget-exhausted' AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.exceeded') IS 'array' AND json_array_length(${t.reviewAcceptedOutcomeDisposition}, '$.exceeded') BETWEEN 1 AND 5 AND json_remove(${t.reviewAcceptedOutcomeDisposition}, '$.version', '$.sourceStageDecisionId', '$.sourceResultId', '$.sourceInputId', '$.verifierInputId', '$.branchRootDecisionId', '$.edgeId', '$.trigger', '$.verificationSourceHash', '$.decidedAt', '$.kind', '$.exceeded') = '{}')) ELSE 0 END`,
    ),
    check(
      "agent_team_graph_decisions_review_dispositions_exclusive_check",
      sql`${t.reviewReworkDisposition} IS NULL OR ${t.reviewAcceptedOutcomeDisposition} IS NULL`,
    ),
    check(
      "agent_team_graph_decisions_generation_check",
      sql`${t.requestGeneration} >= 0 AND ${t.ownerGeneration} >= 0 AND ${t.targetTaskGeneration} >= 0 AND ${t.waitEpoch} >= 0 AND ${t.cancelEpoch} >= 0`,
    ),
    check(
      "agent_team_graph_decisions_hash_check",
      sql`length(${t.graphHash}) = 64 AND ${t.graphHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.sourceHash}) = 64 AND ${t.sourceHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.targetRoleHash}) = 64 AND ${t.targetRoleHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.payloadHash}) = 64 AND ${t.payloadHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "agent_team_graph_decisions_input_check",
      sql`json_valid(${t.input}) AND json_type(${t.input}) = 'array'`,
    ),
    check(
      "agent_team_graph_decisions_time_check",
      sql`${t.createdAt} >= 0 AND ${t.updatedAt} >= ${t.createdAt}`,
    ),
  ],
);
