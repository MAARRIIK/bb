PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agent_team_task_executions` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`attempt` integer NOT NULL,
	`task_generation` integer NOT NULL,
	`request_generation` integer NOT NULL,
	`thread_id` text NOT NULL,
	`queued_message_id` text NOT NULL,
	`queued_content_hash` text NOT NULL,
	`stop_requested_at` integer,
	`stop_settled_at` integer,
	`stop_outcome` text,
	`stop_provider_id` text,
	`stop_provider_session_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `agent_team_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_task_executions_stop_check" CHECK(("stop_requested_at" IS NULL) = ("stop_provider_id" IS NULL) AND ("stop_settled_at" IS NULL) = ("stop_outcome" IS NULL) AND ("stop_requested_at" IS NOT NULL OR ("stop_settled_at" IS NULL AND "stop_provider_session_id" IS NULL)) AND ("stop_requested_at" IS NULL OR "stop_requested_at" >= 0) AND ("stop_settled_at" IS NULL OR "stop_settled_at" >= "stop_requested_at") AND ("stop_outcome" IS NULL OR "stop_outcome" IN ('never-started','runtime-ack','runtime-gone'))),
	CONSTRAINT "agent_team_task_executions_attempt_check" CHECK("attempt" > 0 AND "task_generation" >= 0 AND "request_generation" >= 0)
);
--> statement-breakpoint
INSERT INTO `__new_agent_team_task_executions`("id", "task_id", "attempt", "task_generation", "request_generation", "thread_id", "queued_message_id", "queued_content_hash", "stop_requested_at", "stop_settled_at", "stop_outcome", "stop_provider_id", "stop_provider_session_id", "created_at") SELECT "id", "task_id", "attempt", "task_generation", "request_generation", "thread_id", "queued_message_id", "queued_content_hash", NULL, NULL, NULL, NULL, NULL, "created_at" FROM `agent_team_task_executions`;--> statement-breakpoint
DROP TABLE `agent_team_task_executions`;--> statement-breakpoint
ALTER TABLE `__new_agent_team_task_executions` RENAME TO `agent_team_task_executions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_task_executions_attempt_idx` ON `agent_team_task_executions` (`task_id`,`attempt`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_task_executions_queue_idx` ON `agent_team_task_executions` (`queued_message_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_task_executions_thread_idx` ON `agent_team_task_executions` (`thread_id`);--> statement-breakpoint
CREATE INDEX `agent_team_task_executions_pending_stop_idx` ON `agent_team_task_executions` (`stop_requested_at`,`id`) WHERE "stop_requested_at" IS NOT NULL AND "stop_settled_at" IS NULL;