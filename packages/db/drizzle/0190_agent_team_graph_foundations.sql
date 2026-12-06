CREATE TABLE `agent_team_graph_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`scope_id` text NOT NULL,
	`decision_key` text NOT NULL,
	`kind` text NOT NULL,
	`target_kind` text NOT NULL,
	`state` text NOT NULL,
	`capacity_state` text NOT NULL,
	`request_generation` integer NOT NULL,
	`owner_generation` integer NOT NULL,
	`wait_epoch` integer NOT NULL,
	`cancel_epoch` integer NOT NULL,
	`graph_hash` text NOT NULL,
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
	`target_input_id` text,
	`input` text NOT NULL,
	`payload_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`scope_id`) REFERENCES `agent_team_graph_scopes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_result_id`) REFERENCES `agent_team_task_results`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`verifier_input_id`) REFERENCES `agent_team_managed_inputs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_task_id`) REFERENCES `agent_team_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_input_id`) REFERENCES `agent_team_managed_inputs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_graph_decisions_kind_check" CHECK("agent_team_graph_decisions"."kind" IN ('bootstrap','result-edge','review','finalize','retry') AND "agent_team_graph_decisions"."target_kind" IN ('stage','control') AND (("agent_team_graph_decisions"."kind" = 'bootstrap' AND "agent_team_graph_decisions"."target_kind" = 'stage' AND "agent_team_graph_decisions"."target_node_id" IS NOT NULL AND "agent_team_graph_decisions"."source_result_id" IS NULL AND "agent_team_graph_decisions"."edge_id" IS NULL) OR ("agent_team_graph_decisions"."kind" = 'result-edge' AND "agent_team_graph_decisions"."target_kind" = 'stage' AND "agent_team_graph_decisions"."target_node_id" IS NOT NULL AND "agent_team_graph_decisions"."source_result_id" IS NOT NULL AND "agent_team_graph_decisions"."verifier_input_id" IS NOT NULL AND "agent_team_graph_decisions"."edge_id" IS NOT NULL) OR ("agent_team_graph_decisions"."kind" IN ('review','finalize') AND "agent_team_graph_decisions"."target_kind" = 'control' AND "agent_team_graph_decisions"."target_node_id" IS NULL AND "agent_team_graph_decisions"."edge_id" IS NULL) OR "agent_team_graph_decisions"."kind" = 'retry')),
	CONSTRAINT "agent_team_graph_decisions_state_check" CHECK("agent_team_graph_decisions"."state" IN ('pending','reserved','bound','cancelled') AND "agent_team_graph_decisions"."capacity_state" IN ('dormant','held','released') AND ("agent_team_graph_decisions"."state" <> 'cancelled' OR "agent_team_graph_decisions"."capacity_state" = 'released') AND ("agent_team_graph_decisions"."capacity_state" <> 'held' OR "agent_team_graph_decisions"."state" IN ('reserved','bound'))),
	CONSTRAINT "agent_team_graph_decisions_generation_check" CHECK("agent_team_graph_decisions"."request_generation" >= 0 AND "agent_team_graph_decisions"."owner_generation" >= 0 AND "agent_team_graph_decisions"."target_task_generation" >= 0 AND "agent_team_graph_decisions"."wait_epoch" >= 0 AND "agent_team_graph_decisions"."cancel_epoch" >= 0),
	CONSTRAINT "agent_team_graph_decisions_hash_check" CHECK(length("agent_team_graph_decisions"."graph_hash") = 64 AND "agent_team_graph_decisions"."graph_hash" NOT GLOB '*[^0-9a-f]*' AND length("agent_team_graph_decisions"."source_hash") = 64 AND "agent_team_graph_decisions"."source_hash" NOT GLOB '*[^0-9a-f]*' AND length("agent_team_graph_decisions"."target_role_hash") = 64 AND "agent_team_graph_decisions"."target_role_hash" NOT GLOB '*[^0-9a-f]*' AND length("agent_team_graph_decisions"."payload_hash") = 64 AND "agent_team_graph_decisions"."payload_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "agent_team_graph_decisions_input_check" CHECK(json_valid("agent_team_graph_decisions"."input") AND json_type("agent_team_graph_decisions"."input") = 'array'),
	CONSTRAINT "agent_team_graph_decisions_time_check" CHECK("agent_team_graph_decisions"."created_at" >= 0 AND "agent_team_graph_decisions"."updated_at" >= "agent_team_graph_decisions"."created_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_bootstrap_idx` ON `agent_team_graph_decisions` (`scope_id`) WHERE "agent_team_graph_decisions"."kind" = 'bootstrap';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_result_edge_idx` ON `agent_team_graph_decisions` (`scope_id`,`source_result_id`,`edge_id`) WHERE "agent_team_graph_decisions"."kind" = 'result-edge';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_key_idx` ON `agent_team_graph_decisions` (`scope_id`,`decision_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_stage_task_idx` ON `agent_team_graph_decisions` (`target_task_id`) WHERE "agent_team_graph_decisions"."target_kind" = 'stage';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_stage_thread_idx` ON `agent_team_graph_decisions` (`target_thread_id`) WHERE "agent_team_graph_decisions"."target_kind" = 'stage';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_decisions_held_thread_idx` ON `agent_team_graph_decisions` (`target_thread_id`) WHERE "agent_team_graph_decisions"."capacity_state" = 'held';--> statement-breakpoint
CREATE INDEX `agent_team_graph_decisions_capacity_idx` ON `agent_team_graph_decisions` (`capacity_state`,`scope_id`,`id`);--> statement-breakpoint
CREATE INDEX `agent_team_graph_decisions_source_idx` ON `agent_team_graph_decisions` (`source_result_id`,`edge_id`);--> statement-breakpoint
CREATE TABLE `agent_team_graph_scopes` (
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
	CONSTRAINT "agent_team_graph_scopes_generation_check" CHECK("agent_team_graph_scopes"."request_generation" >= 0 AND "agent_team_graph_scopes"."owner_generation" >= 0 AND "agent_team_graph_scopes"."graph_version" = 1 AND "agent_team_graph_scopes"."wait_epoch" >= 0 AND "agent_team_graph_scopes"."cancel_epoch" >= 0 AND "agent_team_graph_scopes"."transition_count" >= 0 AND "agent_team_graph_scopes"."control_turn_count" >= 0),
	CONSTRAINT "agent_team_graph_scopes_hash_check" CHECK(length("agent_team_graph_scopes"."definition_hash") = 64 AND "agent_team_graph_scopes"."definition_hash" NOT GLOB '*[^0-9a-f]*' AND length("agent_team_graph_scopes"."graph_hash") = 64 AND "agent_team_graph_scopes"."graph_hash" NOT GLOB '*[^0-9a-f]*' AND length("agent_team_graph_scopes"."owner_role_hash") = 64 AND "agent_team_graph_scopes"."owner_role_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "agent_team_graph_scopes_phase_check" CHECK("agent_team_graph_scopes"."phase" IN ('parked','active','blocked','finalizing','cancel_pending','closed') AND ("agent_team_graph_scopes"."phase" = 'closed') = ("agent_team_graph_scopes"."closed_at" IS NOT NULL)),
	CONSTRAINT "agent_team_graph_scopes_time_check" CHECK("agent_team_graph_scopes"."created_at" >= 0 AND "agent_team_graph_scopes"."updated_at" >= "agent_team_graph_scopes"."created_at" AND "agent_team_graph_scopes"."deadline_at" > "agent_team_graph_scopes"."created_at" AND ("agent_team_graph_scopes"."closed_at" IS NULL OR "agent_team_graph_scopes"."closed_at" >= "agent_team_graph_scopes"."created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_scopes_control_idx` ON `agent_team_graph_scopes` (`control_thread_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_scopes_owner_idx` ON `agent_team_graph_scopes` (`owner_task_id`,`owner_generation`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_graph_scopes_root_idx` ON `agent_team_graph_scopes` (`request_id`,`request_generation`) WHERE "agent_team_graph_scopes"."parent_scope_id" IS NULL;--> statement-breakpoint
CREATE INDEX `agent_team_graph_scopes_request_idx` ON `agent_team_graph_scopes` (`request_id`,`phase`,`id`);--> statement-breakpoint
CREATE INDEX `thread_message_mutations_thread_idx` ON `thread_message_mutations` (`thread_id`);