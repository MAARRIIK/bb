CREATE TABLE IF NOT EXISTS `codex_pending_profile_names` (
	`host` text NOT NULL,
	`profile` text NOT NULL,
	`name` text NOT NULL,
	PRIMARY KEY(`host`, `profile`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `codex_queue_accounts` (
	`message_id` text PRIMARY KEY NOT NULL,
	`target` text NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `queued_thread_messages`(`id`) ON UPDATE no action ON DELETE cascade
);
