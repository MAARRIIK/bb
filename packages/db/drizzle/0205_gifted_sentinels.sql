CREATE TABLE `web_connection_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`host_id` text NOT NULL,
	`revision` integer NOT NULL,
	`created_at` integer NOT NULL,
	`record` text NOT NULL,
	FOREIGN KEY (`host_id`) REFERENCES `hosts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `web_connection_profiles_host_created_idx` ON `web_connection_profiles` (`host_id`,`created_at`,`id`);