CREATE TABLE `agent_team_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`team_id` text NOT NULL,
	`origin_thread_id` text NOT NULL,
	`origin_request_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`input` text NOT NULL,
	`payload_hash` text NOT NULL,
	`snapshot` text NOT NULL,
	`status` text NOT NULL,
	`generation` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `agent_teams`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`origin_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_requests_generation_check" CHECK("generation" >= 0),
	CONSTRAINT "agent_team_requests_status_check" CHECK("status" IN ('accepted','running','completed','failed','cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_requests_idempotency_idx` ON `agent_team_requests` (`origin_thread_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_requests_origin_idx` ON `agent_team_requests` (`origin_thread_id`,`origin_request_id`);--> statement-breakpoint
CREATE INDEX `agent_team_requests_project_status_idx` ON `agent_team_requests` (`project_id`,`status`,`id`);--> statement-breakpoint
CREATE INDEX `agent_team_requests_team_idx` ON `agent_team_requests` (`team_id`,`id`);--> statement-breakpoint
CREATE TABLE `agent_team_task_executions` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`attempt` integer NOT NULL,
	`task_generation` integer NOT NULL,
	`request_generation` integer NOT NULL,
	`thread_id` text NOT NULL,
	`queued_message_id` text NOT NULL,
	`queued_content_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `agent_team_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_task_executions_attempt_check" CHECK("attempt" > 0 AND "task_generation" >= 0 AND "request_generation" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_task_executions_attempt_idx` ON `agent_team_task_executions` (`task_id`,`attempt`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_task_executions_queue_idx` ON `agent_team_task_executions` (`queued_message_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_task_executions_thread_idx` ON `agent_team_task_executions` (`thread_id`);--> statement-breakpoint
CREATE TABLE `agent_team_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`parent_task_id` text,
	`role_id` text NOT NULL,
	`delegation_key` text NOT NULL,
	`prompt` text NOT NULL,
	`depth` integer NOT NULL,
	`permission_ceiling` text NOT NULL,
	`status` text NOT NULL,
	`generation` integer NOT NULL,
	`result` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`request_id`) REFERENCES `agent_team_requests`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_task_id`) REFERENCES `agent_team_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_tasks_depth_check" CHECK("depth" BETWEEN 0 AND 3 AND ("parent_task_id" IS NULL) = ("depth" = 0)),
	CONSTRAINT "agent_team_tasks_generation_check" CHECK("generation" >= 0),
	CONSTRAINT "agent_team_tasks_status_check" CHECK("status" IN ('accepted','queued','running','awaiting_review','completed','failed','cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_tasks_delegation_idx` ON `agent_team_tasks` (`request_id`,`delegation_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_tasks_root_idx` ON `agent_team_tasks` (`request_id`) WHERE "parent_task_id" IS NULL;--> statement-breakpoint
CREATE INDEX `agent_team_tasks_parent_idx` ON `agent_team_tasks` (`parent_task_id`,`status`,`id`);--> statement-breakpoint
CREATE INDEX `agent_team_tasks_request_idx` ON `agent_team_tasks` (`request_id`,`status`,`id`);--> statement-breakpoint
CREATE TABLE `agent_teams` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`revision` integer NOT NULL,
	`name` text NOT NULL,
	`definition` text NOT NULL,
	`archived_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_teams_revision_check" CHECK("revision" > 0)
);
--> statement-breakpoint
CREATE INDEX `agent_teams_project_idx` ON `agent_teams` (`project_id`,`archived_at`,`id`);--> statement-breakpoint
CREATE TABLE `project_agent_team_bindings` (
	`project_id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`revision` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `agent_teams`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "project_agent_team_bindings_revision_check" CHECK("revision" > 0)
);
--> statement-breakpoint
CREATE INDEX `project_agent_team_bindings_team_idx` ON `project_agent_team_bindings` (`team_id`);