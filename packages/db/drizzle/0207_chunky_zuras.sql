CREATE TABLE `quota_auto_policies` (
	`owner` text PRIMARY KEY NOT NULL,
	`binding_id` text NOT NULL,
	`enabled` integer NOT NULL,
	`record` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `quota_auto_policies_enabled_owner_idx` ON `quota_auto_policies` (`enabled`,`owner`);--> statement-breakpoint
CREATE INDEX `quota_auto_policies_binding_idx` ON `quota_auto_policies` (`binding_id`);--> statement-breakpoint
CREATE TABLE `quota_reset_dispatches` (
	`key` text PRIMARY KEY NOT NULL,
	`target` text NOT NULL,
	`client_request_id` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quota_reset_dispatch_client_idx` ON `quota_reset_dispatches` (`client_request_id`);