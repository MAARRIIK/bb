PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_project_agent_team_bindings` (
	`project_id` text PRIMARY KEY NOT NULL,
	`team_id` text,
	`revision` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `agent_teams`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "project_agent_team_bindings_revision_check" CHECK("revision" > 0)
);
--> statement-breakpoint
INSERT INTO `__new_project_agent_team_bindings`("project_id", "team_id", "revision", "updated_at") SELECT "project_id", "team_id", "revision", "updated_at" FROM `project_agent_team_bindings`;--> statement-breakpoint
DROP TABLE `project_agent_team_bindings`;--> statement-breakpoint
ALTER TABLE `__new_project_agent_team_bindings` RENAME TO `project_agent_team_bindings`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `project_agent_team_bindings_team_idx` ON `project_agent_team_bindings` (`team_id`);--> statement-breakpoint
CREATE TABLE `__new_agent_team_chat_intents` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`origin_thread_id` text NOT NULL,
	`client_message_id` text NOT NULL,
	`queued_message_id` text NOT NULL,
	`source_input` text NOT NULL,
	`source_hash` text NOT NULL,
	`team_id` text NOT NULL,
	`team_revision` integer NOT NULL,
	`snapshot` text NOT NULL,
	`role_account_bindings` text NOT NULL,
	`origin_host_id` text NOT NULL,
	`origin_environment_intent` text NOT NULL,
	`origin_provisioning_id` text,
	`resolved_origin_environment_id` text,
	`permission_ceiling` text NOT NULL,
	`route_hash` text NOT NULL,
	`execution_input` text,
	`execution_hash` text,
	`preparation_state` text DEFAULT 'pending' NOT NULL,
	`preparation_generation` integer DEFAULT 0 NOT NULL,
	`preparation_claim_token` text,
	`preparation_lease_until` integer,
	`preparation_completed_claim_token` text,
	`preparation_completed_at` integer,
	`preparation_error_code` text,
	`state` text DEFAULT 'accepted' NOT NULL,
	`replaces_intent_id` text,
	`cancelled_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`origin_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `agent_teams`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`replaces_intent_id`) REFERENCES `agent_team_chat_intents`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_team_chat_intents_origin_binding_check" CHECK(("__new_agent_team_chat_intents"."origin_provisioning_id" IS NULL OR length("__new_agent_team_chat_intents"."origin_provisioning_id") > 0) AND ("__new_agent_team_chat_intents"."resolved_origin_environment_id" IS NULL OR ("__new_agent_team_chat_intents"."origin_provisioning_id" IS NOT NULL AND length("__new_agent_team_chat_intents"."resolved_origin_environment_id") > 0))),
	CONSTRAINT "agent_team_chat_intents_revision_check" CHECK("__new_agent_team_chat_intents"."team_revision" > 0),
	CONSTRAINT "agent_team_chat_intents_input_hashes_check" CHECK(length("__new_agent_team_chat_intents"."source_hash") = 64 AND "__new_agent_team_chat_intents"."source_hash" NOT GLOB '*[^0-9a-f]*' AND length("__new_agent_team_chat_intents"."route_hash") = 64 AND "__new_agent_team_chat_intents"."route_hash" NOT GLOB '*[^0-9a-f]*' AND ("__new_agent_team_chat_intents"."execution_hash" IS NULL OR (length("__new_agent_team_chat_intents"."execution_hash") = 64 AND "__new_agent_team_chat_intents"."execution_hash" NOT GLOB '*[^0-9a-f]*'))),
	CONSTRAINT "agent_team_chat_intents_prepared_pair_check" CHECK(("__new_agent_team_chat_intents"."execution_input" IS NULL) = ("__new_agent_team_chat_intents"."execution_hash" IS NULL)),
	CONSTRAINT "agent_team_chat_intents_preparation_check" CHECK(CASE "__new_agent_team_chat_intents"."preparation_state"
        WHEN 'pending' THEN "__new_agent_team_chat_intents"."preparation_generation" = 0 AND "__new_agent_team_chat_intents"."execution_input" IS NULL AND "__new_agent_team_chat_intents"."preparation_claim_token" IS NULL AND "__new_agent_team_chat_intents"."preparation_lease_until" IS NULL AND "__new_agent_team_chat_intents"."preparation_completed_claim_token" IS NULL AND "__new_agent_team_chat_intents"."preparation_completed_at" IS NULL AND "__new_agent_team_chat_intents"."preparation_error_code" IS NULL
        WHEN 'resolving' THEN "__new_agent_team_chat_intents"."preparation_generation" > 0 AND "__new_agent_team_chat_intents"."execution_input" IS NULL AND "__new_agent_team_chat_intents"."preparation_claim_token" IS NOT NULL AND "__new_agent_team_chat_intents"."preparation_lease_until" IS NOT NULL AND "__new_agent_team_chat_intents"."preparation_completed_claim_token" IS NULL AND "__new_agent_team_chat_intents"."preparation_completed_at" IS NULL AND "__new_agent_team_chat_intents"."preparation_error_code" IS NULL
        WHEN 'prepared' THEN "__new_agent_team_chat_intents"."preparation_generation" > 0 AND "__new_agent_team_chat_intents"."execution_input" IS NOT NULL AND "__new_agent_team_chat_intents"."preparation_claim_token" IS NULL AND "__new_agent_team_chat_intents"."preparation_lease_until" IS NULL AND "__new_agent_team_chat_intents"."preparation_completed_claim_token" IS NOT NULL AND "__new_agent_team_chat_intents"."preparation_completed_at" IS NOT NULL AND "__new_agent_team_chat_intents"."preparation_error_code" IS NULL
        WHEN 'failed' THEN "__new_agent_team_chat_intents"."preparation_generation" > 0 AND "__new_agent_team_chat_intents"."execution_input" IS NULL AND "__new_agent_team_chat_intents"."preparation_claim_token" IS NULL AND "__new_agent_team_chat_intents"."preparation_lease_until" IS NULL AND "__new_agent_team_chat_intents"."preparation_completed_claim_token" IS NOT NULL AND "__new_agent_team_chat_intents"."preparation_completed_at" IS NOT NULL AND "__new_agent_team_chat_intents"."preparation_error_code" IS NOT NULL AND "__new_agent_team_chat_intents"."preparation_error_code" IN ('input_budget', 'attachment_unavailable', 'mention_unavailable', 'invalid_input', 'interrupted', 'uncertain')
        ELSE 0
      END),
	CONSTRAINT "agent_team_chat_intents_state_check" CHECK(("__new_agent_team_chat_intents"."state" IN ('accepted', 'admitted') AND "__new_agent_team_chat_intents"."cancelled_reason" IS NULL) OR ("__new_agent_team_chat_intents"."state" = 'cancelled' AND "__new_agent_team_chat_intents"."cancelled_reason" IS NOT NULL AND "__new_agent_team_chat_intents"."cancelled_reason" IN ('deleted', 'replaced'))),
	CONSTRAINT "agent_team_chat_intents_admitted_check" CHECK("__new_agent_team_chat_intents"."state" <> 'admitted' OR "__new_agent_team_chat_intents"."preparation_state" = 'prepared'),
	CONSTRAINT "agent_team_chat_intents_replacement_check" CHECK("__new_agent_team_chat_intents"."replaces_intent_id" IS NULL OR "__new_agent_team_chat_intents"."replaces_intent_id" <> "__new_agent_team_chat_intents"."id")
);
--> statement-breakpoint
INSERT INTO `__new_agent_team_chat_intents`("id", "project_id", "origin_thread_id", "client_message_id", "queued_message_id", "source_input", "source_hash", "team_id", "team_revision", "snapshot", "role_account_bindings", "origin_host_id", "origin_environment_intent", "origin_provisioning_id", "resolved_origin_environment_id", "permission_ceiling", "route_hash", "execution_input", "execution_hash", "preparation_state", "preparation_generation", "preparation_claim_token", "preparation_lease_until", "preparation_completed_claim_token", "preparation_completed_at", "preparation_error_code", "state", "replaces_intent_id", "cancelled_reason", "created_at", "updated_at") SELECT "id", "project_id", "origin_thread_id", "client_message_id", "queued_message_id", "source_input", "source_hash", "team_id", "team_revision", "snapshot", "role_account_bindings", "origin_host_id", "origin_environment_intent", NULL, NULL, "permission_ceiling", "route_hash", "execution_input", "execution_hash", "preparation_state", "preparation_generation", "preparation_claim_token", "preparation_lease_until", "preparation_completed_claim_token", "preparation_completed_at", "preparation_error_code", "state", "replaces_intent_id", "cancelled_reason", "created_at", "updated_at" FROM `agent_team_chat_intents`;--> statement-breakpoint
DROP TABLE `agent_team_chat_intents`;--> statement-breakpoint
ALTER TABLE `__new_agent_team_chat_intents` RENAME TO `agent_team_chat_intents`;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_chat_intents_client_idx` ON `agent_team_chat_intents` (`origin_thread_id`,`client_message_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_chat_intents_replacement_idx` ON `agent_team_chat_intents` (`replaces_intent_id`) WHERE "agent_team_chat_intents"."replaces_intent_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `agent_team_chat_intents_queue_idx` ON `agent_team_chat_intents` (`queued_message_id`,`id`);--> statement-breakpoint
CREATE INDEX `agent_team_chat_intents_origin_state_idx` ON `agent_team_chat_intents` (`origin_thread_id`,`state`,`id`);--> statement-breakpoint
CREATE INDEX `agent_team_chat_intents_preparation_idx` ON `agent_team_chat_intents` (`preparation_state`,`preparation_lease_until`,`id`);