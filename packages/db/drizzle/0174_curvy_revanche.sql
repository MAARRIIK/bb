CREATE TABLE `thread_run_dispatches` (
	`request_id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`execution_id` text NOT NULL,
	`host_id` text NOT NULL,
	`state` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `thread_run_dispatches_thread_idx` ON `thread_run_dispatches` (`thread_id`);
--> statement-breakpoint
INSERT INTO `thread_run_dispatches` (`request_id`, `thread_id`, `execution_id`, `host_id`, `state`, `created_at`, `updated_at`)
SELECT `request_id`, `thread_id`, 'legacy:' || `request_id`, `host_id`, 'uncertain', `sent_at`, `sent_at`
FROM `thread_turn_requests`;
