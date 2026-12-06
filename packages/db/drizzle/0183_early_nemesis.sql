CREATE TABLE `agent_team_chat_intents` (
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
	CONSTRAINT "agent_team_chat_intents_revision_check" CHECK("agent_team_chat_intents"."team_revision" > 0),
	CONSTRAINT "agent_team_chat_intents_input_hashes_check" CHECK(length("agent_team_chat_intents"."source_hash") = 64 AND "agent_team_chat_intents"."source_hash" NOT GLOB '*[^0-9a-f]*' AND length("agent_team_chat_intents"."route_hash") = 64 AND "agent_team_chat_intents"."route_hash" NOT GLOB '*[^0-9a-f]*' AND ("agent_team_chat_intents"."execution_hash" IS NULL OR (length("agent_team_chat_intents"."execution_hash") = 64 AND "agent_team_chat_intents"."execution_hash" NOT GLOB '*[^0-9a-f]*'))),
	CONSTRAINT "agent_team_chat_intents_prepared_pair_check" CHECK(("agent_team_chat_intents"."execution_input" IS NULL) = ("agent_team_chat_intents"."execution_hash" IS NULL)),
	CONSTRAINT "agent_team_chat_intents_preparation_check" CHECK(CASE "agent_team_chat_intents"."preparation_state"
        WHEN 'pending' THEN "agent_team_chat_intents"."preparation_generation" = 0 AND "agent_team_chat_intents"."execution_input" IS NULL AND "agent_team_chat_intents"."preparation_claim_token" IS NULL AND "agent_team_chat_intents"."preparation_lease_until" IS NULL AND "agent_team_chat_intents"."preparation_completed_claim_token" IS NULL AND "agent_team_chat_intents"."preparation_completed_at" IS NULL AND "agent_team_chat_intents"."preparation_error_code" IS NULL
        WHEN 'resolving' THEN "agent_team_chat_intents"."preparation_generation" > 0 AND "agent_team_chat_intents"."execution_input" IS NULL AND "agent_team_chat_intents"."preparation_claim_token" IS NOT NULL AND "agent_team_chat_intents"."preparation_lease_until" IS NOT NULL AND "agent_team_chat_intents"."preparation_completed_claim_token" IS NULL AND "agent_team_chat_intents"."preparation_completed_at" IS NULL AND "agent_team_chat_intents"."preparation_error_code" IS NULL
        WHEN 'prepared' THEN "agent_team_chat_intents"."preparation_generation" > 0 AND "agent_team_chat_intents"."execution_input" IS NOT NULL AND "agent_team_chat_intents"."preparation_claim_token" IS NULL AND "agent_team_chat_intents"."preparation_lease_until" IS NULL AND "agent_team_chat_intents"."preparation_completed_claim_token" IS NOT NULL AND "agent_team_chat_intents"."preparation_completed_at" IS NOT NULL AND "agent_team_chat_intents"."preparation_error_code" IS NULL
        WHEN 'failed' THEN "agent_team_chat_intents"."preparation_generation" > 0 AND "agent_team_chat_intents"."execution_input" IS NULL AND "agent_team_chat_intents"."preparation_claim_token" IS NULL AND "agent_team_chat_intents"."preparation_lease_until" IS NULL AND "agent_team_chat_intents"."preparation_completed_claim_token" IS NOT NULL AND "agent_team_chat_intents"."preparation_completed_at" IS NOT NULL AND "agent_team_chat_intents"."preparation_error_code" IS NOT NULL AND "agent_team_chat_intents"."preparation_error_code" IN ('input_budget', 'attachment_unavailable', 'mention_unavailable', 'invalid_input', 'interrupted', 'uncertain')
        ELSE 0
      END),
	CONSTRAINT "agent_team_chat_intents_state_check" CHECK(("agent_team_chat_intents"."state" IN ('accepted', 'admitted') AND "agent_team_chat_intents"."cancelled_reason" IS NULL) OR ("agent_team_chat_intents"."state" = 'cancelled' AND "agent_team_chat_intents"."cancelled_reason" IS NOT NULL AND "agent_team_chat_intents"."cancelled_reason" IN ('deleted', 'replaced'))),
	CONSTRAINT "agent_team_chat_intents_admitted_check" CHECK("agent_team_chat_intents"."state" <> 'admitted' OR "agent_team_chat_intents"."preparation_state" = 'prepared'),
	CONSTRAINT "agent_team_chat_intents_replacement_check" CHECK("agent_team_chat_intents"."replaces_intent_id" IS NULL OR "agent_team_chat_intents"."replaces_intent_id" <> "agent_team_chat_intents"."id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_chat_intents_client_idx` ON `agent_team_chat_intents` (`origin_thread_id`,`client_message_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_chat_intents_replacement_idx` ON `agent_team_chat_intents` (`replaces_intent_id`) WHERE "agent_team_chat_intents"."replaces_intent_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `agent_team_chat_intents_queue_idx` ON `agent_team_chat_intents` (`queued_message_id`,`id`);--> statement-breakpoint
CREATE INDEX `agent_team_chat_intents_origin_state_idx` ON `agent_team_chat_intents` (`origin_thread_id`,`state`,`id`);--> statement-breakpoint
CREATE INDEX `agent_team_chat_intents_preparation_idx` ON `agent_team_chat_intents` (`preparation_state`,`preparation_lease_until`,`id`);--> statement-breakpoint
CREATE TABLE `agent_team_chat_source_attachment_refs` (
	`intent_id` text NOT NULL,
	`source_project_id` text NOT NULL,
	`stored_path` text NOT NULL,
	PRIMARY KEY(`intent_id`, `source_project_id`, `stored_path`),
	FOREIGN KEY (`intent_id`) REFERENCES `agent_team_chat_intents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_chat_source_attachment_refs_path_check" CHECK(length("agent_team_chat_source_attachment_refs"."stored_path") > 0 AND instr("agent_team_chat_source_attachment_refs"."stored_path", char(0)) = 0)
);
--> statement-breakpoint
CREATE INDEX `agent_team_chat_source_attachment_refs_path_idx` ON `agent_team_chat_source_attachment_refs` (`source_project_id`,`stored_path`,`intent_id`);--> statement-breakpoint
CREATE TABLE `thread_message_mutations` (
	`scope_key` text NOT NULL,
	`client_mutation_id` text NOT NULL,
	`operation` text NOT NULL,
	`mutation_hash` text NOT NULL,
	`thread_id` text NOT NULL,
	`target_kind` text NOT NULL,
	`client_message_id` text NOT NULL,
	`queued_message_id` text,
	`team_intent_id` text,
	`native_request_id` text,
	`preparation_generation` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`scope_key`, `client_mutation_id`),
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_intent_id`) REFERENCES `agent_team_chat_intents`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "thread_message_mutations_hash_check" CHECK(length("thread_message_mutations"."mutation_hash") = 64 AND "thread_message_mutations"."mutation_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "thread_message_mutations_target_check" CHECK(("thread_message_mutations"."target_kind" = 'provider' AND "thread_message_mutations"."team_intent_id" IS NULL AND "thread_message_mutations"."preparation_generation" IS NULL) OR ("thread_message_mutations"."target_kind" = 'team' AND "thread_message_mutations"."team_intent_id" IS NOT NULL AND "thread_message_mutations"."native_request_id" IS NULL)),
	CONSTRAINT "thread_message_mutations_retry_check" CHECK(("thread_message_mutations"."operation" = 'prepare-retry' AND "thread_message_mutations"."target_kind" = 'team' AND "thread_message_mutations"."preparation_generation" IS NOT NULL AND "thread_message_mutations"."preparation_generation" > 0) OR ("thread_message_mutations"."operation" IN ('create', 'send', 'queue-create', 'queue-replace', 'queue-delete') AND "thread_message_mutations"."preparation_generation" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `thread_message_mutations_intent_idx` ON `thread_message_mutations` (`team_intent_id`) WHERE "thread_message_mutations"."team_intent_id" IS NOT NULL;