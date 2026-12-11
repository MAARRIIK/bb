PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_provider_account_profile_auth_runs` (
	`run_id` text PRIMARY KEY NOT NULL,
	`operation` text DEFAULT 'sign-in' NOT NULL,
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
	`context_dispatch_claimed_at` integer,
	`keeper_attempt_pin` text,
	`keeper_lease_pin` text,
	`keeper_binding_intent` text,
	`keeper_binding_ack` text,
	`keeper_cleanup_claim` text,
	`keeper_retirement_proof` text,
	`keeper_renewal_grant` text,
	`keeper_resource_ack_at` integer,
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
	CONSTRAINT "provider_profile_auth_operation_check" CHECK("__new_provider_account_profile_auth_runs"."operation" IN ('sign-in','logout') AND ("__new_provider_account_profile_auth_runs"."phase" <> 'logged_out' OR "__new_provider_account_profile_auth_runs"."operation" = 'logout') AND ("__new_provider_account_profile_auth_runs"."native_state" IS NULL OR "__new_provider_account_profile_auth_runs"."native_state" <> 'logged_out' OR "__new_provider_account_profile_auth_runs"."operation" = 'logout') AND ("__new_provider_account_profile_auth_runs"."operation" <> 'logout' OR "__new_provider_account_profile_auth_runs"."phase" NOT IN ('awaiting_capture','capturing','captured'))),
	CONSTRAINT "provider_profile_auth_phase_check" CHECK("__new_provider_account_profile_auth_runs"."phase" IN ('preparing','reserved','dispatching','starting','waiting','closing','awaiting_capture','capturing','captured','logged_out','cancelled','expired','failed','uncertain')),
	CONSTRAINT "provider_profile_auth_native_state_check" CHECK("__new_provider_account_profile_auth_runs"."native_state" IS NULL OR "__new_provider_account_profile_auth_runs"."native_state" IN ('starting','waiting','closing','awaiting_capture','logged_out','cancelled','expired','failed','interrupted')),
	CONSTRAINT "provider_profile_auth_reason_check" CHECK("__new_provider_account_profile_auth_runs"."reason" IS NULL OR "__new_provider_account_profile_auth_runs"."reason" IN ('invalid','conflict','interrupted','profile_busy','profile_unavailable','unsupported','expired','cancelled','native_failed','quiescence_unknown','server_restart','deadline_expired','capture_lease_expired','transport_uncertain','not_dispatched','context_changed','revoked')),
	CONSTRAINT "provider_profile_auth_generation_check" CHECK("__new_provider_account_profile_auth_runs"."generation" > 0),
	CONSTRAINT "provider_profile_auth_context_dispatch_check" CHECK("__new_provider_account_profile_auth_runs"."context_dispatch_claimed_at" IS NULL OR ("__new_provider_account_profile_auth_runs"."keeper_attempt_pin" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."context_dispatch_claimed_at" BETWEEN "__new_provider_account_profile_auth_runs"."created_at" AND "__new_provider_account_profile_auth_runs"."updated_at")),
	CONSTRAINT "provider_profile_auth_keeper_membership_check" CHECK(("__new_provider_account_profile_auth_runs"."keeper_lease_pin" IS NULL OR ("__new_provider_account_profile_auth_runs"."keeper_attempt_pin" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."context_dispatch_claimed_at" IS NOT NULL)) AND ("__new_provider_account_profile_auth_runs"."keeper_binding_intent" IS NULL OR ("__new_provider_account_profile_auth_runs"."keeper_lease_pin" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."bridge_epoch" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."profile_fingerprint" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."dispatch_claimed_at" IS NOT NULL)) AND ("__new_provider_account_profile_auth_runs"."keeper_binding_ack" IS NULL OR "__new_provider_account_profile_auth_runs"."keeper_binding_intent" IS NOT NULL) AND ("__new_provider_account_profile_auth_runs"."keeper_cleanup_claim" IS NULL OR "__new_provider_account_profile_auth_runs"."keeper_lease_pin" IS NOT NULL) AND ("__new_provider_account_profile_auth_runs"."keeper_retirement_proof" IS NULL OR "__new_provider_account_profile_auth_runs"."keeper_lease_pin" IS NOT NULL) AND ("__new_provider_account_profile_auth_runs"."keeper_renewal_grant" IS NULL OR ("__new_provider_account_profile_auth_runs"."keeper_retirement_proof" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."released_at" IS NOT NULL))),
	CONSTRAINT "provider_profile_auth_keeper_resource_ack_check" CHECK("__new_provider_account_profile_auth_runs"."keeper_resource_ack_at" IS NULL OR ("__new_provider_account_profile_auth_runs"."keeper_retirement_proof" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."keeper_lease_pin" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."keeper_resource_ack_at" >= "__new_provider_account_profile_auth_runs"."created_at")),
	CONSTRAINT "provider_profile_auth_keeper_attempt_pin_json_check" CHECK("__new_provider_account_profile_auth_runs"."keeper_attempt_pin" IS NULL OR CASE WHEN json_valid("__new_provider_account_profile_auth_runs"."keeper_attempt_pin") THEN json_type("__new_provider_account_profile_auth_runs"."keeper_attempt_pin") = 'object' AND length("__new_provider_account_profile_auth_runs"."keeper_attempt_pin") <= 32768 ELSE 0 END),
	CONSTRAINT "provider_profile_auth_keeper_lease_pin_json_check" CHECK("__new_provider_account_profile_auth_runs"."keeper_lease_pin" IS NULL OR CASE WHEN json_valid("__new_provider_account_profile_auth_runs"."keeper_lease_pin") THEN json_type("__new_provider_account_profile_auth_runs"."keeper_lease_pin") = 'object' AND length("__new_provider_account_profile_auth_runs"."keeper_lease_pin") <= 32768 ELSE 0 END),
	CONSTRAINT "provider_profile_auth_keeper_binding_intent_json_check" CHECK("__new_provider_account_profile_auth_runs"."keeper_binding_intent" IS NULL OR CASE WHEN json_valid("__new_provider_account_profile_auth_runs"."keeper_binding_intent") THEN json_type("__new_provider_account_profile_auth_runs"."keeper_binding_intent") = 'object' AND length("__new_provider_account_profile_auth_runs"."keeper_binding_intent") <= 32768 ELSE 0 END),
	CONSTRAINT "provider_profile_auth_keeper_binding_ack_json_check" CHECK("__new_provider_account_profile_auth_runs"."keeper_binding_ack" IS NULL OR CASE WHEN json_valid("__new_provider_account_profile_auth_runs"."keeper_binding_ack") THEN json_type("__new_provider_account_profile_auth_runs"."keeper_binding_ack") = 'object' AND length("__new_provider_account_profile_auth_runs"."keeper_binding_ack") <= 32768 ELSE 0 END),
	CONSTRAINT "provider_profile_auth_keeper_cleanup_claim_json_check" CHECK("__new_provider_account_profile_auth_runs"."keeper_cleanup_claim" IS NULL OR CASE WHEN json_valid("__new_provider_account_profile_auth_runs"."keeper_cleanup_claim") THEN json_type("__new_provider_account_profile_auth_runs"."keeper_cleanup_claim") = 'object' AND length("__new_provider_account_profile_auth_runs"."keeper_cleanup_claim") <= 32768 ELSE 0 END),
	CONSTRAINT "provider_profile_auth_keeper_retirement_proof_json_check" CHECK("__new_provider_account_profile_auth_runs"."keeper_retirement_proof" IS NULL OR CASE WHEN json_valid("__new_provider_account_profile_auth_runs"."keeper_retirement_proof") THEN json_type("__new_provider_account_profile_auth_runs"."keeper_retirement_proof") = 'object' AND length("__new_provider_account_profile_auth_runs"."keeper_retirement_proof") <= 32768 ELSE 0 END),
	CONSTRAINT "provider_profile_auth_keeper_renewal_grant_json_check" CHECK("__new_provider_account_profile_auth_runs"."keeper_renewal_grant" IS NULL OR CASE WHEN json_valid("__new_provider_account_profile_auth_runs"."keeper_renewal_grant") THEN json_type("__new_provider_account_profile_auth_runs"."keeper_renewal_grant") = 'object' AND length("__new_provider_account_profile_auth_runs"."keeper_renewal_grant") <= 32768 ELSE 0 END),
	CONSTRAINT "provider_profile_auth_context_check" CHECK(("__new_provider_account_profile_auth_runs"."bridge_epoch" IS NULL AND "__new_provider_account_profile_auth_runs"."profile_fingerprint" IS NULL AND "__new_provider_account_profile_auth_runs"."phase" IN ('preparing','failed','closing','uncertain','cancelled')) OR ("__new_provider_account_profile_auth_runs"."bridge_epoch" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."profile_fingerprint" IS NOT NULL)),
	CONSTRAINT "provider_profile_auth_capture_check" CHECK(("__new_provider_account_profile_auth_runs"."phase" <> 'capturing' AND "__new_provider_account_profile_auth_runs"."capture_claim_token" IS NULL AND "__new_provider_account_profile_auth_runs"."capture_lease_until" IS NULL) OR ("__new_provider_account_profile_auth_runs"."phase" = 'capturing' AND "__new_provider_account_profile_auth_runs"."capture_claim_token" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."capture_lease_until" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."quiescent_at" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."cancel_requested_at" IS NULL AND "__new_provider_account_profile_auth_runs"."released_at" IS NULL)),
	CONSTRAINT "provider_profile_auth_release_check" CHECK("__new_provider_account_profile_auth_runs"."released_at" IS NULL OR ("__new_provider_account_profile_auth_runs"."phase" IN ('captured','logged_out','cancelled','expired','failed') AND "__new_provider_account_profile_auth_runs"."quiescent_at" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."finished_at" IS NOT NULL)),
	CONSTRAINT "provider_profile_auth_captured_check" CHECK(("__new_provider_account_profile_auth_runs"."phase" = 'captured' AND "__new_provider_account_profile_auth_runs"."captured_binding_id" IS NOT NULL AND "__new_provider_account_profile_auth_runs"."released_at" IS NOT NULL) OR ("__new_provider_account_profile_auth_runs"."phase" <> 'captured' AND "__new_provider_account_profile_auth_runs"."captured_binding_id" IS NULL)),
	CONSTRAINT "provider_profile_auth_time_check" CHECK("__new_provider_account_profile_auth_runs"."created_at" >= 0 AND "__new_provider_account_profile_auth_runs"."updated_at" >= "__new_provider_account_profile_auth_runs"."created_at" AND "__new_provider_account_profile_auth_runs"."deadline_at" > "__new_provider_account_profile_auth_runs"."created_at")
);
--> statement-breakpoint
INSERT INTO `__new_provider_account_profile_auth_runs`("run_id", "operation", "host_id", "provider_id", "profile_id", "project_id", "environment_id", "client_request_id", "request_hash", "generation", "host_session_id", "bridge_epoch", "profile_fingerprint", "owner_server_epoch", "context_dispatch_claimed_at", "keeper_attempt_pin", "keeper_lease_pin", "keeper_binding_intent", "keeper_binding_ack", "keeper_cleanup_claim", "keeper_retirement_proof", "keeper_renewal_grant", "keeper_resource_ack_at", "phase", "native_state", "reason", "deadline_at", "created_at", "updated_at", "dispatch_claimed_at", "quiescent_at", "finished_at", "cancel_requested_at", "capture_claim_token", "capture_lease_until", "captured_binding_id", "released_at") SELECT "run_id", 'sign-in', "host_id", "provider_id", "profile_id", "project_id", "environment_id", "client_request_id", "request_hash", "generation", "host_session_id", "bridge_epoch", "profile_fingerprint", "owner_server_epoch", "context_dispatch_claimed_at", "keeper_attempt_pin", "keeper_lease_pin", "keeper_binding_intent", "keeper_binding_ack", "keeper_cleanup_claim", "keeper_retirement_proof", "keeper_renewal_grant", "keeper_resource_ack_at", "phase", "native_state", "reason", "deadline_at", "created_at", "updated_at", "dispatch_claimed_at", "quiescent_at", "finished_at", "cancel_requested_at", "capture_claim_token", "capture_lease_until", "captured_binding_id", "released_at" FROM `provider_account_profile_auth_runs`;--> statement-breakpoint
DROP TABLE `provider_account_profile_auth_runs`;--> statement-breakpoint
ALTER TABLE `__new_provider_account_profile_auth_runs` RENAME TO `provider_account_profile_auth_runs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `provider_profile_auth_client_idx` ON `provider_account_profile_auth_runs` (`host_id`,`provider_id`,`profile_id`,`client_request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `provider_profile_auth_generation_idx` ON `provider_account_profile_auth_runs` (`host_id`,`provider_id`,`profile_id`,`generation`);--> statement-breakpoint
CREATE UNIQUE INDEX `provider_profile_auth_lock_idx` ON `provider_account_profile_auth_runs` (`host_id`,`provider_id`,`profile_id`) WHERE "provider_account_profile_auth_runs"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX `provider_profile_auth_repair_idx` ON `provider_account_profile_auth_runs` (`owner_server_epoch`,`released_at`,`deadline_at`,`updated_at`);--> statement-breakpoint
CREATE INDEX `provider_profile_auth_capture_lease_idx` ON `provider_account_profile_auth_runs` (`capture_lease_until`) WHERE "provider_account_profile_auth_runs"."released_at" IS NULL AND "provider_account_profile_auth_runs"."capture_claim_token" IS NOT NULL;