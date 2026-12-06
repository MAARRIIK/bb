CREATE TABLE `provider_account_profile_auth_runs` (
	`run_id` text PRIMARY KEY NOT NULL,
	`host_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`profile_id` text NOT NULL,
	`project_id` text NOT NULL,
	`environment_id` text NOT NULL,
	`client_request_id` text NOT NULL,
	`request_hash` text NOT NULL,
	`generation` integer NOT NULL,
	`host_session_id` text NOT NULL,
	`bridge_epoch` text,
	`profile_fingerprint` text,
	`owner_server_epoch` text NOT NULL,
	`phase` text NOT NULL,
	`native_state` text,
	`reason` text,
	`deadline_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`dispatch_claimed_at` integer,
	`quiescent_at` integer,
	`finished_at` integer,
	`cancel_requested_at` integer,
	`capture_claim_token` text,
	`capture_lease_until` integer,
	`captured_binding_id` text,
	`released_at` integer,
	FOREIGN KEY (`host_id`) REFERENCES `hosts`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`captured_binding_id`) REFERENCES `provider_account_bindings`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "provider_profile_auth_phase_check" CHECK("provider_account_profile_auth_runs"."phase" IN ('preparing','reserved','dispatching','starting','waiting','closing','awaiting_capture','capturing','captured','cancelled','expired','failed','uncertain')),
	CONSTRAINT "provider_profile_auth_native_state_check" CHECK("provider_account_profile_auth_runs"."native_state" IS NULL OR "provider_account_profile_auth_runs"."native_state" IN ('starting','waiting','closing','awaiting_capture','cancelled','expired','failed','interrupted')),
	CONSTRAINT "provider_profile_auth_reason_check" CHECK("provider_account_profile_auth_runs"."reason" IS NULL OR "provider_account_profile_auth_runs"."reason" IN ('invalid','conflict','interrupted','profile_busy','profile_unavailable','unsupported','expired','cancelled','native_failed','quiescence_unknown','server_restart','deadline_expired','capture_lease_expired','transport_uncertain','not_dispatched','context_changed','revoked')),
	CONSTRAINT "provider_profile_auth_generation_check" CHECK("provider_account_profile_auth_runs"."generation" > 0),
	CONSTRAINT "provider_profile_auth_context_check" CHECK(("provider_account_profile_auth_runs"."bridge_epoch" IS NULL AND "provider_account_profile_auth_runs"."profile_fingerprint" IS NULL AND "provider_account_profile_auth_runs"."phase" IN ('preparing','failed','closing','uncertain','cancelled')) OR ("provider_account_profile_auth_runs"."bridge_epoch" IS NOT NULL AND "provider_account_profile_auth_runs"."profile_fingerprint" IS NOT NULL)),
	CONSTRAINT "provider_profile_auth_capture_check" CHECK(("provider_account_profile_auth_runs"."phase" <> 'capturing' AND "provider_account_profile_auth_runs"."capture_claim_token" IS NULL AND "provider_account_profile_auth_runs"."capture_lease_until" IS NULL) OR ("provider_account_profile_auth_runs"."phase" = 'capturing' AND "provider_account_profile_auth_runs"."capture_claim_token" IS NOT NULL AND "provider_account_profile_auth_runs"."capture_lease_until" IS NOT NULL AND "provider_account_profile_auth_runs"."quiescent_at" IS NOT NULL AND "provider_account_profile_auth_runs"."cancel_requested_at" IS NULL AND "provider_account_profile_auth_runs"."released_at" IS NULL)),
	CONSTRAINT "provider_profile_auth_release_check" CHECK("provider_account_profile_auth_runs"."released_at" IS NULL OR ("provider_account_profile_auth_runs"."phase" IN ('captured','cancelled','expired','failed') AND "provider_account_profile_auth_runs"."quiescent_at" IS NOT NULL AND "provider_account_profile_auth_runs"."finished_at" IS NOT NULL)),
	CONSTRAINT "provider_profile_auth_captured_check" CHECK(("provider_account_profile_auth_runs"."phase" = 'captured' AND "provider_account_profile_auth_runs"."captured_binding_id" IS NOT NULL AND "provider_account_profile_auth_runs"."released_at" IS NOT NULL) OR ("provider_account_profile_auth_runs"."phase" <> 'captured' AND "provider_account_profile_auth_runs"."captured_binding_id" IS NULL)),
	CONSTRAINT "provider_profile_auth_time_check" CHECK("provider_account_profile_auth_runs"."created_at" >= 0 AND "provider_account_profile_auth_runs"."updated_at" >= "provider_account_profile_auth_runs"."created_at" AND "provider_account_profile_auth_runs"."deadline_at" > "provider_account_profile_auth_runs"."created_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_profile_auth_client_idx` ON `provider_account_profile_auth_runs` (`host_id`,`provider_id`,`profile_id`,`client_request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `provider_profile_auth_generation_idx` ON `provider_account_profile_auth_runs` (`host_id`,`provider_id`,`profile_id`,`generation`);--> statement-breakpoint
CREATE UNIQUE INDEX `provider_profile_auth_lock_idx` ON `provider_account_profile_auth_runs` (`host_id`,`provider_id`,`profile_id`) WHERE "provider_account_profile_auth_runs"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX `provider_profile_auth_repair_idx` ON `provider_account_profile_auth_runs` (`owner_server_epoch`,`released_at`,`deadline_at`,`updated_at`);--> statement-breakpoint
CREATE INDEX `provider_profile_auth_capture_lease_idx` ON `provider_account_profile_auth_runs` (`capture_lease_until`) WHERE "provider_account_profile_auth_runs"."released_at" IS NULL AND "provider_account_profile_auth_runs"."capture_claim_token" IS NOT NULL;