CREATE TABLE `agent_team_managed_inputs` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`queued_message_id` text NOT NULL,
	`kind` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`task_generation` integer NOT NULL,
	`request_generation` integer NOT NULL,
	`queued_content_hash` text NOT NULL,
	`awaited_task_ids` text NOT NULL,
	`result_ids` text NOT NULL,
	`yield_requested_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`execution_id`) REFERENCES `agent_team_task_executions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_managed_inputs_kind_check" CHECK("kind" IN ('initial','child-results') AND "task_generation" >= 0 AND "request_generation" >= 0),
	CONSTRAINT "agent_team_managed_inputs_wait_check" CHECK(json_valid("awaited_task_ids") AND json_type("awaited_task_ids") = 'array' AND json_valid("result_ids") AND json_type("result_ids") = 'array' AND ("yield_requested_at" IS NULL OR "yield_requested_at" >= 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_managed_inputs_queue_idx` ON `agent_team_managed_inputs` (`queued_message_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_managed_inputs_key_idx` ON `agent_team_managed_inputs` (`execution_id`,`idempotency_key`);--> statement-breakpoint
CREATE INDEX `agent_team_managed_inputs_execution_idx` ON `agent_team_managed_inputs` (`execution_id`,`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `agent_team_task_results` (
	`id` text PRIMARY KEY NOT NULL,
	`input_id` text NOT NULL,
	`task_id` text NOT NULL,
	`task_generation` integer NOT NULL,
	`request_generation` integer NOT NULL,
	`actual_request_id` text NOT NULL,
	`turn_id` text,
	`provider_id` text NOT NULL,
	`provider_session_id` text,
	`terminal_state` text NOT NULL,
	`output` text NOT NULL,
	`output_event_sequence` integer,
	`output_truncated` integer NOT NULL,
	`verdict` text NOT NULL,
	`evidence` text,
	`verifier_kind` text,
	`verifier_input_id` text,
	`verified_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`input_id`) REFERENCES `agent_team_managed_inputs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `agent_team_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`verifier_input_id`) REFERENCES `agent_team_managed_inputs`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_team_task_results_terminal_check" CHECK("terminal_state" IN ('succeeded','failed','cancelled') AND ("terminal_state" <> 'succeeded' OR "turn_id" IS NOT NULL) AND length("output") <= 65536 AND "task_generation" >= 0 AND "request_generation" >= 0 AND ("output_event_sequence" IS NULL OR "output_event_sequence" >= 0)),
	CONSTRAINT "agent_team_task_results_verdict_check" CHECK("verdict" IN ('unverified','accepted','rejected') AND ("verdict" = 'unverified') = ("verified_at" IS NULL) AND ("verdict" = 'unverified') = ("evidence" IS NULL) AND ("verdict" = 'unverified') = ("verifier_kind" IS NULL) AND ("verifier_kind" IS NULL OR "verifier_kind" IN ('owner','managed-input')) AND ("verifier_kind" IS 'managed-input') = ("verifier_input_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_task_results_input_idx` ON `agent_team_task_results` (`input_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_task_results_generation_idx` ON `agent_team_task_results` (`task_id`,`task_generation`);
--> statement-breakpoint
INSERT INTO `agent_team_managed_inputs` (`id`, `execution_id`, `queued_message_id`, `kind`, `idempotency_key`, `task_generation`, `request_generation`, `queued_content_hash`, `awaited_task_ids`, `result_ids`, `yield_requested_at`, `created_at`)
SELECT 'team_input_initial_' || `id`, `id`, `queued_message_id`, 'initial', 'initial', `task_generation`, `request_generation`, `queued_content_hash`, '[]', '[]', NULL, `created_at` FROM `agent_team_task_executions`;
