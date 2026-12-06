PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agent_team_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`team_id` text NOT NULL,
	`origin_thread_id` text NOT NULL,
	`origin_environment_id` text,
	`origin_host_id` text,
	`origin_request_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`input` text NOT NULL,
	`source_input` text,
	`execution_hash` text,
	`payload_hash` text NOT NULL,
	`role_account_bindings` text,
	`snapshot` text NOT NULL,
	`status` text NOT NULL,
	`generation` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `agent_teams`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`origin_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_requests_origin_placement_check" CHECK(("origin_environment_id" IS NULL) = ("origin_host_id" IS NULL)),
	CONSTRAINT "agent_team_requests_generation_check" CHECK("generation" >= 0),
	CONSTRAINT "agent_team_requests_prepared_input_check" CHECK(("source_input" IS NULL) = ("execution_hash" IS NULL)),
	CONSTRAINT "agent_team_requests_status_check" CHECK("status" IN ('accepted','running','completed','failed','cancelled'))
);
--> statement-breakpoint
INSERT INTO `__new_agent_team_requests`("id", "project_id", "team_id", "origin_thread_id", "origin_environment_id", "origin_host_id", "origin_request_id", "idempotency_key", "input", "source_input", "execution_hash", "payload_hash", "role_account_bindings", "snapshot", "status", "generation", "created_at", "updated_at") SELECT "id", "project_id", "team_id", "origin_thread_id", "origin_environment_id", "origin_host_id", "origin_request_id", "idempotency_key", "input", NULL, NULL, "payload_hash", "role_account_bindings", "snapshot", "status", "generation", "created_at", "updated_at" FROM `agent_team_requests`;--> statement-breakpoint
DROP TABLE `agent_team_requests`;--> statement-breakpoint
ALTER TABLE `__new_agent_team_requests` RENAME TO `agent_team_requests`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_requests_idempotency_idx` ON `agent_team_requests` (`origin_thread_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_requests_origin_idx` ON `agent_team_requests` (`origin_thread_id`,`origin_request_id`);--> statement-breakpoint
CREATE INDEX `agent_team_requests_project_status_idx` ON `agent_team_requests` (`project_id`,`status`,`id`);--> statement-breakpoint
CREATE INDEX `agent_team_requests_team_idx` ON `agent_team_requests` (`team_id`,`id`);