CREATE TABLE `quota_reset_audit` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`operation_id` text NOT NULL,
	`at` integer NOT NULL,
	`event` text NOT NULL,
	FOREIGN KEY (`operation_id`) REFERENCES `quota_reset_operations`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quota_reset_audit_operation_sequence_idx` ON `quota_reset_audit` (`operation_id`,`sequence`);--> statement-breakpoint
CREATE TABLE `quota_reset_epochs` (
	`owner` text PRIMARY KEY NOT NULL,
	`epoch` integer NOT NULL,
	`exhausted` integer NOT NULL,
	`observed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `quota_reset_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`epoch` integer NOT NULL,
	`idempotency_key` text NOT NULL,
	`state` text NOT NULL,
	`updated_at` integer NOT NULL,
	`revision` integer NOT NULL,
	`record` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quota_reset_owner_epoch_idx` ON `quota_reset_operations` (`owner`,`epoch`);--> statement-breakpoint
CREATE UNIQUE INDEX `quota_reset_key_idx` ON `quota_reset_operations` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `quota_reset_owner_updated_idx` ON `quota_reset_operations` (`owner`,`updated_at`,`id`);