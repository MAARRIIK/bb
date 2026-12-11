ALTER TABLE `provider_account_bindings` ADD `display_name` text;--> statement-breakpoint
ALTER TABLE `provider_account_bindings` ADD `removed_at` integer;--> statement-breakpoint
ALTER TABLE `provider_account_bindings` ADD `is_default` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `provider_account_bindings_default_idx` ON `provider_account_bindings` (`host_id`,`provider_id`) WHERE "provider_account_bindings"."is_default" = 1;