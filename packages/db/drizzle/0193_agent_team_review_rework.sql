PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agent_team_graph_scopes` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`request_generation` integer NOT NULL,
	`owner_task_id` text NOT NULL,
	`owner_generation` integer NOT NULL,
	`parent_scope_id` text,
	`control_thread_id` text NOT NULL,
	`origin_environment_id` text NOT NULL,
	`origin_host_id` text NOT NULL,
	`graph_version` integer NOT NULL,
	`compiler_version` text,
	`compiled_plan_hash` text,
	`current_control_input_id` text,
	`definition_hash` text NOT NULL,
	`graph_hash` text NOT NULL,
	`owner_role_hash` text NOT NULL,
	`phase` text NOT NULL,
	`wait_epoch` integer NOT NULL,
	`cancel_epoch` integer NOT NULL,
	`transition_count` integer NOT NULL,
	`control_turn_count` integer NOT NULL,
	`deadline_at` integer NOT NULL,
	`closed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`request_id`) REFERENCES `agent_team_requests`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_task_id`) REFERENCES `agent_team_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_scope_id`) REFERENCES `agent_team_graph_scopes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`control_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`current_control_input_id`) REFERENCES `agent_team_managed_inputs`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_team_graph_scopes_generation_check" CHECK("__new_agent_team_graph_scopes"."request_generation" >= 0 AND "__new_agent_team_graph_scopes"."owner_generation" >= 0 AND "__new_agent_team_graph_scopes"."graph_version" IN (1,2) AND "__new_agent_team_graph_scopes"."wait_epoch" >= 0 AND "__new_agent_team_graph_scopes"."cancel_epoch" >= 0 AND "__new_agent_team_graph_scopes"."transition_count" >= 0 AND "__new_agent_team_graph_scopes"."control_turn_count" >= 0),
	CONSTRAINT "agent_team_graph_scopes_compiler_check" CHECK(("__new_agent_team_graph_scopes"."graph_version" = 1 AND "__new_agent_team_graph_scopes"."compiler_version" IS NULL AND "__new_agent_team_graph_scopes"."compiled_plan_hash" IS NULL AND "__new_agent_team_graph_scopes"."current_control_input_id" IS NULL) OR ("__new_agent_team_graph_scopes"."graph_version" = 2 AND "__new_agent_team_graph_scopes"."compiler_version" IS NOT NULL AND "__new_agent_team_graph_scopes"."compiled_plan_hash" IS NOT NULL AND "__new_agent_team_graph_scopes"."compiler_version" IN ('controller-sequential-v1','controller-sequential-rework-v1') AND length("__new_agent_team_graph_scopes"."compiled_plan_hash") = 64 AND "__new_agent_team_graph_scopes"."compiled_plan_hash" NOT GLOB '*[^0-9a-f]*')),
	CONSTRAINT "agent_team_graph_scopes_hash_check" CHECK(length("__new_agent_team_graph_scopes"."definition_hash") = 64 AND "__new_agent_team_graph_scopes"."definition_hash" NOT GLOB '*[^0-9a-f]*' AND length("__new_agent_team_graph_scopes"."graph_hash") = 64 AND "__new_agent_team_graph_scopes"."graph_hash" NOT GLOB '*[^0-9a-f]*' AND length("__new_agent_team_graph_scopes"."owner_role_hash") = 64 AND "__new_agent_team_graph_scopes"."owner_role_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "agent_team_graph_scopes_phase_check" CHECK("__new_agent_team_graph_scopes"."phase" IN ('parked','active','blocked','finalizing','cancel_pending','closed') AND ("__new_agent_team_graph_scopes"."phase" = 'closed') = ("__new_agent_team_graph_scopes"."closed_at" IS NOT NULL)),
	CONSTRAINT "agent_team_graph_scopes_time_check" CHECK("__new_agent_team_graph_scopes"."created_at" >= 0 AND "__new_agent_team_graph_scopes"."updated_at" >= "__new_agent_team_graph_scopes"."created_at" AND "__new_agent_team_graph_scopes"."deadline_at" > "__new_agent_team_graph_scopes"."created_at" AND ("__new_agent_team_graph_scopes"."closed_at" IS NULL OR "__new_agent_team_graph_scopes"."closed_at" >= "__new_agent_team_graph_scopes"."created_at"))
);
--> statement-breakpoint
INSERT INTO `__new_agent_team_graph_scopes`("id", "request_id", "request_generation", "owner_task_id", "owner_generation", "parent_scope_id", "control_thread_id", "origin_environment_id", "origin_host_id", "graph_version", "compiler_version", "compiled_plan_hash", "current_control_input_id", "definition_hash", "graph_hash", "owner_role_hash", "phase", "wait_epoch", "cancel_epoch", "transition_count", "control_turn_count", "deadline_at", "closed_at", "created_at", "updated_at") SELECT "id", "request_id", "request_generation", "owner_task_id", "owner_generation", "parent_scope_id", "control_thread_id", "origin_environment_id", "origin_host_id", "graph_version", "compiler_version", "compiled_plan_hash", "current_control_input_id", "definition_hash", "graph_hash", "owner_role_hash", "phase", "wait_epoch", "cancel_epoch", "transition_count", "control_turn_count", "deadline_at", "closed_at", "created_at", "updated_at" FROM `agent_team_graph_scopes`;--> statement-breakpoint
DROP TABLE `agent_team_graph_scopes`;--> statement-breakpoint
ALTER TABLE `__new_agent_team_graph_scopes` RENAME TO `agent_team_graph_scopes`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_scopes_control_idx` ON `agent_team_graph_scopes` (`control_thread_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_scopes_owner_idx` ON `agent_team_graph_scopes` (`owner_task_id`,`owner_generation`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_scopes_root_idx` ON `agent_team_graph_scopes` (`request_id`,`request_generation`) WHERE "agent_team_graph_scopes"."parent_scope_id" IS NULL;--> statement-breakpoint
CREATE INDEX `agent_team_graph_scopes_settlement_idx` ON `agent_team_graph_scopes` (`phase`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `agent_team_graph_scopes_request_idx` ON `agent_team_graph_scopes` (`request_id`,`phase`,`id`);--> statement-breakpoint
CREATE TABLE `__new_agent_team_graph_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`scope_id` text NOT NULL,
	`decision_key` text NOT NULL,
	`review_rework_disposition` text,
	`kind` text NOT NULL,
	`target_kind` text NOT NULL,
	`state` text NOT NULL,
	`capacity_state` text NOT NULL,
	`request_generation` integer NOT NULL,
	`owner_generation` integer NOT NULL,
	`wait_epoch` integer NOT NULL,
	`cancel_epoch` integer NOT NULL,
	`graph_hash` text NOT NULL,
	`source_input_id` text,
	`source_result_id` text,
	`verifier_input_id` text,
	`edge_id` text,
	`source_hash` text NOT NULL,
	`target_node_id` text,
	`target_role_id` text NOT NULL,
	`target_role_hash` text NOT NULL,
	`target_task_id` text NOT NULL,
	`target_task_generation` integer NOT NULL,
	`target_thread_id` text NOT NULL,
	`target_queued_message_id` text,
	`target_input_id` text,
	`input` text NOT NULL,
	`payload_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`scope_id`) REFERENCES `agent_team_graph_scopes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_input_id`) REFERENCES `agent_team_managed_inputs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_result_id`) REFERENCES `agent_team_task_results`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`verifier_input_id`) REFERENCES `agent_team_managed_inputs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_task_id`) REFERENCES `agent_team_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_input_id`) REFERENCES `agent_team_managed_inputs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_graph_decisions_kind_check" CHECK("__new_agent_team_graph_decisions"."kind" IN ('bootstrap','controller-dispatch','result-edge','review','finalize','retry') AND "__new_agent_team_graph_decisions"."target_kind" IN ('stage','control') AND (("__new_agent_team_graph_decisions"."kind" = 'bootstrap' AND "__new_agent_team_graph_decisions"."target_kind" IN ('stage','control') AND "__new_agent_team_graph_decisions"."target_node_id" IS NOT NULL AND "__new_agent_team_graph_decisions"."source_result_id" IS NULL AND "__new_agent_team_graph_decisions"."edge_id" IS NULL) OR ("__new_agent_team_graph_decisions"."kind" = 'controller-dispatch' AND "__new_agent_team_graph_decisions"."target_kind" = 'stage' AND "__new_agent_team_graph_decisions"."target_node_id" IS NOT NULL AND "__new_agent_team_graph_decisions"."source_input_id" IS NOT NULL AND "__new_agent_team_graph_decisions"."source_result_id" IS NULL AND "__new_agent_team_graph_decisions"."verifier_input_id" IS NULL AND "__new_agent_team_graph_decisions"."edge_id" IS NOT NULL) OR ("__new_agent_team_graph_decisions"."kind" = 'result-edge' AND "__new_agent_team_graph_decisions"."target_kind" = 'stage' AND "__new_agent_team_graph_decisions"."target_node_id" IS NOT NULL AND "__new_agent_team_graph_decisions"."source_result_id" IS NOT NULL AND "__new_agent_team_graph_decisions"."verifier_input_id" IS NOT NULL AND "__new_agent_team_graph_decisions"."edge_id" IS NOT NULL) OR ("__new_agent_team_graph_decisions"."kind" IN ('review','finalize') AND "__new_agent_team_graph_decisions"."target_kind" = 'control' AND "__new_agent_team_graph_decisions"."target_node_id" IS NULL AND "__new_agent_team_graph_decisions"."edge_id" IS NULL) OR "__new_agent_team_graph_decisions"."kind" = 'retry')),
	CONSTRAINT "agent_team_graph_decisions_state_check" CHECK("__new_agent_team_graph_decisions"."state" IN ('pending','reserved','bound','cancel_pending','cancelled') AND "__new_agent_team_graph_decisions"."capacity_state" IN ('dormant','held','released') AND ("__new_agent_team_graph_decisions"."state" <> 'cancelled' OR "__new_agent_team_graph_decisions"."capacity_state" = 'released') AND ("__new_agent_team_graph_decisions"."capacity_state" <> 'held' OR "__new_agent_team_graph_decisions"."state" IN ('reserved','bound','cancel_pending'))),
	CONSTRAINT "agent_team_graph_decisions_review_rework_check" CHECK("__new_agent_team_graph_decisions"."review_rework_disposition" IS NULL OR CASE WHEN json_valid("__new_agent_team_graph_decisions"."review_rework_disposition") THEN "__new_agent_team_graph_decisions"."kind" = 'review' AND json_type("__new_agent_team_graph_decisions"."review_rework_disposition") IS 'object' AND json_type("__new_agent_team_graph_decisions"."review_rework_disposition", '$.version') IS 'integer' AND json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.version') = 1 AND json_type("__new_agent_team_graph_decisions"."review_rework_disposition", '$.sourceStageDecisionId') IS 'text' AND length(json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.sourceStageDecisionId')) > 0 AND json_type("__new_agent_team_graph_decisions"."review_rework_disposition", '$.branchRootDecisionId') IS 'text' AND length(json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.branchRootDecisionId')) > 0 AND json_type("__new_agent_team_graph_decisions"."review_rework_disposition", '$.edgeId') IS 'text' AND length(json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.edgeId')) > 0 AND json_type("__new_agent_team_graph_decisions"."review_rework_disposition", '$.nextReworkOrdinal') IS 'integer' AND json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.nextReworkOrdinal') BETWEEN 1 AND 9007199254740991 AND json_type("__new_agent_team_graph_decisions"."review_rework_disposition", '$.verificationSourceHash') IS 'text' AND length(json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.verificationSourceHash')) = 64 AND json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.verificationSourceHash') NOT GLOB '*[^0-9a-f]*' AND json_type("__new_agent_team_graph_decisions"."review_rework_disposition", '$.decidedAt') IS 'integer' AND json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.decidedAt') BETWEEN 0 AND 9007199254740991 AND ((json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.kind') IS 'reserved' AND json_type("__new_agent_team_graph_decisions"."review_rework_disposition", '$.stageDecisionId') IS 'text' AND length(json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.stageDecisionId')) > 0 AND json_remove("__new_agent_team_graph_decisions"."review_rework_disposition", '$.version', '$.kind', '$.sourceStageDecisionId', '$.branchRootDecisionId', '$.edgeId', '$.nextReworkOrdinal', '$.verificationSourceHash', '$.decidedAt', '$.stageDecisionId') = '{}') OR (json_extract("__new_agent_team_graph_decisions"."review_rework_disposition", '$.kind') IS 'budget-exhausted' AND json_type("__new_agent_team_graph_decisions"."review_rework_disposition", '$.exceeded') IS 'array' AND json_array_length("__new_agent_team_graph_decisions"."review_rework_disposition", '$.exceeded') > 0 AND json_remove("__new_agent_team_graph_decisions"."review_rework_disposition", '$.version', '$.kind', '$.sourceStageDecisionId', '$.branchRootDecisionId', '$.edgeId', '$.nextReworkOrdinal', '$.verificationSourceHash', '$.decidedAt', '$.exceeded') = '{}')) ELSE 0 END),
	CONSTRAINT "agent_team_graph_decisions_generation_check" CHECK("__new_agent_team_graph_decisions"."request_generation" >= 0 AND "__new_agent_team_graph_decisions"."owner_generation" >= 0 AND "__new_agent_team_graph_decisions"."target_task_generation" >= 0 AND "__new_agent_team_graph_decisions"."wait_epoch" >= 0 AND "__new_agent_team_graph_decisions"."cancel_epoch" >= 0),
	CONSTRAINT "agent_team_graph_decisions_hash_check" CHECK(length("__new_agent_team_graph_decisions"."graph_hash") = 64 AND "__new_agent_team_graph_decisions"."graph_hash" NOT GLOB '*[^0-9a-f]*' AND length("__new_agent_team_graph_decisions"."source_hash") = 64 AND "__new_agent_team_graph_decisions"."source_hash" NOT GLOB '*[^0-9a-f]*' AND length("__new_agent_team_graph_decisions"."target_role_hash") = 64 AND "__new_agent_team_graph_decisions"."target_role_hash" NOT GLOB '*[^0-9a-f]*' AND length("__new_agent_team_graph_decisions"."payload_hash") = 64 AND "__new_agent_team_graph_decisions"."payload_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "agent_team_graph_decisions_input_check" CHECK(json_valid("__new_agent_team_graph_decisions"."input") AND json_type("__new_agent_team_graph_decisions"."input") = 'array'),
	CONSTRAINT "agent_team_graph_decisions_time_check" CHECK("__new_agent_team_graph_decisions"."created_at" >= 0 AND "__new_agent_team_graph_decisions"."updated_at" >= "__new_agent_team_graph_decisions"."created_at")
);
--> statement-breakpoint
INSERT INTO `__new_agent_team_graph_decisions`("id", "scope_id", "decision_key", "review_rework_disposition", "kind", "target_kind", "state", "capacity_state", "request_generation", "owner_generation", "wait_epoch", "cancel_epoch", "graph_hash", "source_input_id", "source_result_id", "verifier_input_id", "edge_id", "source_hash", "target_node_id", "target_role_id", "target_role_hash", "target_task_id", "target_task_generation", "target_thread_id", "target_queued_message_id", "target_input_id", "input", "payload_hash", "created_at", "updated_at") SELECT "id", "scope_id", "decision_key", NULL, "kind", "target_kind", "state", "capacity_state", "request_generation", "owner_generation", "wait_epoch", "cancel_epoch", "graph_hash", "source_input_id", "source_result_id", "verifier_input_id", "edge_id", "source_hash", "target_node_id", "target_role_id", "target_role_hash", "target_task_id", "target_task_generation", "target_thread_id", "target_queued_message_id", "target_input_id", "input", "payload_hash", "created_at", "updated_at" FROM `agent_team_graph_decisions`;--> statement-breakpoint
DROP TABLE `agent_team_graph_decisions`;--> statement-breakpoint
ALTER TABLE `__new_agent_team_graph_decisions` RENAME TO `agent_team_graph_decisions`;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_dispatch_idx` ON `agent_team_graph_decisions` (`scope_id`,`source_input_id`,`edge_id`) WHERE "agent_team_graph_decisions"."kind" = 'controller-dispatch';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_target_queue_idx` ON `agent_team_graph_decisions` (`target_queued_message_id`) WHERE "agent_team_graph_decisions"."target_queued_message_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `agent_team_graph_decisions_target_input_idx` ON `agent_team_graph_decisions` (`target_input_id`,`id`) WHERE "agent_team_graph_decisions"."target_input_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `agent_team_graph_decisions_ready_idx` ON `agent_team_graph_decisions` (`state`,`capacity_state`,`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_bootstrap_idx` ON `agent_team_graph_decisions` (`scope_id`) WHERE "agent_team_graph_decisions"."kind" = 'bootstrap';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_result_edge_idx` ON `agent_team_graph_decisions` (`scope_id`,`source_result_id`,`edge_id`) WHERE "agent_team_graph_decisions"."kind" = 'result-edge';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_key_idx` ON `agent_team_graph_decisions` (`scope_id`,`decision_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_stage_task_idx` ON `agent_team_graph_decisions` (`target_task_id`) WHERE "agent_team_graph_decisions"."target_kind" = 'stage';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_stage_thread_idx` ON `agent_team_graph_decisions` (`target_thread_id`) WHERE "agent_team_graph_decisions"."target_kind" = 'stage';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_held_thread_idx` ON `agent_team_graph_decisions` (`target_thread_id`) WHERE "agent_team_graph_decisions"."capacity_state" = 'held';--> statement-breakpoint
CREATE INDEX `agent_team_graph_decisions_capacity_idx` ON `agent_team_graph_decisions` (`capacity_state`,`scope_id`,`id`);--> statement-breakpoint
CREATE INDEX `agent_team_graph_decisions_source_idx` ON `agent_team_graph_decisions` (`source_result_id`,`edge_id`);