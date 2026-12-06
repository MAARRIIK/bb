PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_thread_message_mutations` (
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
	CONSTRAINT "thread_message_mutations_hash_check" CHECK(length("__new_thread_message_mutations"."mutation_hash") = 64 AND "__new_thread_message_mutations"."mutation_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "thread_message_mutations_target_check" CHECK(("__new_thread_message_mutations"."target_kind" = 'provider' AND "__new_thread_message_mutations"."team_intent_id" IS NULL AND "__new_thread_message_mutations"."preparation_generation" IS NULL) OR ("__new_thread_message_mutations"."target_kind" = 'team' AND "__new_thread_message_mutations"."team_intent_id" IS NOT NULL AND "__new_thread_message_mutations"."native_request_id" IS NULL)),
	CONSTRAINT "thread_message_mutations_retry_check" CHECK(("__new_thread_message_mutations"."operation" = 'prepare-retry' AND "__new_thread_message_mutations"."target_kind" = 'team' AND "__new_thread_message_mutations"."preparation_generation" IS NOT NULL AND "__new_thread_message_mutations"."preparation_generation" > 0) OR ("__new_thread_message_mutations"."operation" IN ('create', 'send', 'queue-create', 'queue-replace', 'queue-delete') AND "__new_thread_message_mutations"."preparation_generation" IS NULL))
);
--> statement-breakpoint
INSERT INTO `__new_thread_message_mutations`("scope_key", "client_mutation_id", "operation", "mutation_hash", "thread_id", "target_kind", "client_message_id", "queued_message_id", "team_intent_id", "native_request_id", "preparation_generation", "created_at") SELECT "scope_key", "client_mutation_id", "operation", "mutation_hash", "thread_id", "target_kind", "client_message_id", "queued_message_id", "team_intent_id", "native_request_id", "preparation_generation", "created_at" FROM `thread_message_mutations`;--> statement-breakpoint
DROP TABLE `thread_message_mutations`;--> statement-breakpoint
ALTER TABLE `__new_thread_message_mutations` RENAME TO `thread_message_mutations`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `thread_message_mutations_intent_idx` ON `thread_message_mutations` (`team_intent_id`) WHERE "thread_message_mutations"."team_intent_id" IS NOT NULL;