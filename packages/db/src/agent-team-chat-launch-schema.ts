import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { ResolvedInterfaceLanguage, ServiceTier } from "@bb/domain";
import { projects, threads } from "./schema.js";
import { agentTeamChatIntents } from "./agent-team-chat-schema.js";
import {
  agentTeamRequests,
  agentTeamTasks,
  agentTeamTaskExecutions,
} from "./agent-team-schema.js";

export const agentTeamChatLaunches = sqliteTable(
  "agent_team_chat_launches",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    originThreadId: text("origin_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "restrict" }),
    requestId: text("request_id")
      .notNull()
      .references(() => agentTeamRequests.id, { onDelete: "restrict" }),
    rootTaskId: text("root_task_id")
      .notNull()
      .references(() => agentTeamTasks.id, { onDelete: "restrict" }),
    admissionRequestGeneration: integer(
      "admission_request_generation",
    ).notNull(),
    rootTaskGeneration: integer("root_task_generation").notNull(),
    originEnvironmentId: text("origin_environment_id").notNull(),
    originHostId: text("origin_host_id").notNull(),
    routeHash: text("route_hash").notNull(),
    entryServiceTier: text("entry_service_tier").$type<ServiceTier>().notNull(),
    clientLanguage: text("client_language").$type<ResolvedInterfaceLanguage>(),
    phase: text("phase", {
      enum: ["launch_ready", "running", "settling", "settled"],
    }).notNull(),
    rootExecutionId: text("root_execution_id").references(
      () => agentTeamTaskExecutions.id,
      { onDelete: "restrict" },
    ),
    admittedAt: integer("admitted_at").notNull(),
    workClosedAt: integer("work_closed_at"),
    closeReason: text("close_reason", {
      enum: ["root-report", "stop", "origin-unavailable", "launch-failed"],
    }),
    settledAt: integer("settled_at"),
    settlementKind: text("settlement_kind", {
      enum: ["report", "cancelled", "failed"],
    }),
    statusRevision: integer("status_revision").notNull(),
    lastStatusHash: text("last_status_hash").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_chat_launches_request_idx").on(t.requestId),
    uniqueIndex("agent_team_chat_launches_root_idx").on(t.rootTaskId),
    uniqueIndex("agent_team_chat_launches_active_origin_idx")
      .on(t.originThreadId)
      .where(sql`${t.settledAt} IS NULL`),
    index("agent_team_chat_launches_phase_idx").on(t.phase, t.admittedAt, t.id),
    check(
      "agent_team_chat_launches_tier_check",
      sql`length(${t.entryServiceTier}) > 0 AND (${t.clientLanguage} IS NULL OR ${t.clientLanguage} IN ('en','ru'))`,
    ),
    check(
      "agent_team_chat_launches_generation_check",
      sql`${t.admissionRequestGeneration} >= 0 AND ${t.rootTaskGeneration} >= 0 AND ${t.statusRevision} >= 1`,
    ),
    check(
      "agent_team_chat_launches_hash_check",
      sql`length(${t.routeHash}) = 64 AND ${t.routeHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.lastStatusHash}) = 64 AND ${t.lastStatusHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "agent_team_chat_launches_phase_check",
      sql`(${t.phase} IN ('launch_ready','running') AND ${t.workClosedAt} IS NULL AND ${t.closeReason} IS NULL AND ${t.settledAt} IS NULL AND ${t.settlementKind} IS NULL) OR (${t.phase} = 'settling' AND ${t.workClosedAt} IS NOT NULL AND ${t.closeReason} IS NOT NULL AND ${t.settledAt} IS NULL AND ${t.settlementKind} IS NULL) OR (${t.phase} = 'settled' AND ${t.workClosedAt} IS NOT NULL AND ${t.closeReason} IS NOT NULL AND ${t.settledAt} IS NOT NULL AND ${t.settlementKind} IS NOT NULL)`,
    ),
    check(
      "agent_team_chat_launches_timestamps_check",
      sql`${t.admittedAt} >= 0 AND (${t.workClosedAt} IS NULL OR ${t.workClosedAt} >= ${t.admittedAt}) AND (${t.settledAt} IS NULL OR ${t.settledAt} >= ${t.workClosedAt})`,
    ),
    check(
      "agent_team_chat_launches_execution_check",
      sql`${t.phase} <> 'running' OR ${t.rootExecutionId} IS NOT NULL`,
    ),
  ],
);

export const agentTeamChatLaunchMembers = sqliteTable(
  "agent_team_chat_launch_members",
  {
    launchId: text("launch_id")
      .notNull()
      .references(() => agentTeamChatLaunches.id, { onDelete: "cascade" }),
    ordinal: integer("ordinal").notNull(),
    intentId: text("intent_id")
      .notNull()
      .references(() => agentTeamChatIntents.id, { onDelete: "restrict" }),
    queuedMessageId: text("queued_message_id").notNull(),
    originUserEventSequence: integer("origin_user_event_sequence").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.launchId, t.ordinal] }),
    uniqueIndex("agent_team_chat_launch_members_intent_idx").on(t.intentId),
    uniqueIndex("agent_team_chat_launch_members_queue_idx").on(
      t.queuedMessageId,
    ),
    check(
      "agent_team_chat_launch_members_ordinal_check",
      sql`${t.ordinal} >= 0 AND ${t.originUserEventSequence} >= 0`,
    ),
  ],
);
