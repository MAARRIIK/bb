CREATE TABLE `provider_account_profile_revocations` (
	`host_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`profile_id` text NOT NULL,
	`requested_at` integer NOT NULL,
	`applied_at` integer,
	PRIMARY KEY(`host_id`, `provider_id`, `profile_id`),
	FOREIGN KEY (`host_id`) REFERENCES `hosts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "provider_account_profile_revocations_time_check" CHECK("provider_account_profile_revocations"."requested_at" >= 0 AND ("provider_account_profile_revocations"."applied_at" IS NULL OR "provider_account_profile_revocations"."applied_at" >= "provider_account_profile_revocations"."requested_at"))
);
