CREATE TABLE `provider_account_bindings` (
	`id` text PRIMARY KEY NOT NULL,
	`host_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`revision` integer NOT NULL,
	`identity` text NOT NULL,
	`identity_hash` text NOT NULL,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`host_id`) REFERENCES `hosts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "provider_account_bindings_revision_check" CHECK("provider_account_bindings"."revision" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_account_bindings_active_identity_idx` ON `provider_account_bindings` (`host_id`,`provider_id`,`identity_hash`) WHERE "provider_account_bindings"."revoked_at" IS NULL;--> statement-breakpoint
CREATE TABLE `thread_provider_account_bindings` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`snapshot` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `agent_team_requests` ADD `role_account_bindings` text;