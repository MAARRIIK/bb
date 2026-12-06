CREATE TABLE `agent_team_origin_deliveries` (
	`result_id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`origin_thread_id` text NOT NULL,
	`event_sequence` integer,
	`status` text NOT NULL,
	`reason` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`result_id`) REFERENCES `agent_team_task_results`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`request_id`) REFERENCES `agent_team_requests`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`origin_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_origin_deliveries_status_check" CHECK(("status" = 'delivered' AND "event_sequence" IS NOT NULL AND "event_sequence" > 0 AND "reason" IS NULL) OR ("status" = 'suppressed' AND "event_sequence" IS NULL AND "reason" IS NOT NULL AND length("reason") > 0)),
	CONSTRAINT "agent_team_origin_deliveries_created_check" CHECK("created_at" >= 0)
);
--> statement-breakpoint
CREATE INDEX `agent_team_origin_deliveries_request_idx` ON `agent_team_origin_deliveries` (`request_id`);--> statement-breakpoint
CREATE INDEX `agent_team_origin_deliveries_origin_idx` ON `agent_team_origin_deliveries` (`origin_thread_id`);