CREATE TABLE `quota_reset_client_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`target` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `quota_reset_state_updated_idx` ON `quota_reset_operations` (`state`,`updated_at`,`id`);