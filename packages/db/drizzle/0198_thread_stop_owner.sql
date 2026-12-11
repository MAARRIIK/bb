PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_thread_run_states` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`held_turn_id` text,
	`held_turn_status` text,
	`stop_reason` text,
	`stop_requested_at` integer,
	`stop_sent_at` integer,
	`stop_acked_at` integer,
	`stop_owner` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "thread_run_states_held_check" CHECK(("__new_thread_run_states"."held_turn_id" IS NULL) = ("__new_thread_run_states"."held_turn_status" IS NULL)),
	CONSTRAINT "thread_run_states_stop_check" CHECK(("__new_thread_run_states"."stop_reason" IS NULL) = ("__new_thread_run_states"."stop_requested_at" IS NULL) AND ("__new_thread_run_states"."stop_sent_at" IS NULL OR "__new_thread_run_states"."stop_requested_at" IS NOT NULL) AND ("__new_thread_run_states"."stop_acked_at" IS NULL OR "__new_thread_run_states"."stop_requested_at" IS NOT NULL)),
	CONSTRAINT "thread_run_states_stop_owner_check" CHECK(CASE WHEN "__new_thread_run_states"."stop_owner" IS NULL THEN 1
        WHEN json_valid("__new_thread_run_states"."stop_owner") THEN coalesce(
          "__new_thread_run_states"."stop_requested_at" IS NOT NULL AND "__new_thread_run_states"."stop_reason" IS NOT NULL
          AND json_type("__new_thread_run_states"."stop_owner") = 'object'
          AND json_type("__new_thread_run_states"."stop_owner", '$.version') = 'integer'
          AND json_extract("__new_thread_run_states"."stop_owner", '$.version') = 1
          AND json_type("__new_thread_run_states"."stop_owner", '$.operationId') = 'text'
          AND length(CAST(json_extract("__new_thread_run_states"."stop_owner", '$.operationId') AS BLOB)) BETWEEN 1 AND 256
          AND json_type("__new_thread_run_states"."stop_owner", '$.purpose') = 'text'
          AND (
            (json_extract("__new_thread_run_states"."stop_owner", '$.purpose') = 'ordinary'
              AND json_remove("__new_thread_run_states"."stop_owner", '$.version', '$.operationId', '$.purpose') = '{}')
            OR (json_extract("__new_thread_run_states"."stop_owner", '$.purpose') = 'graph-branch-review'
              AND json_type("__new_thread_run_states"."stop_owner", '$.branchOwnerHash') = 'text'
              AND length(json_extract("__new_thread_run_states"."stop_owner", '$.branchOwnerHash')) = 64
              AND json_extract("__new_thread_run_states"."stop_owner", '$.branchOwnerHash') NOT GLOB '*[^0-9a-f]*'
              AND json_remove("__new_thread_run_states"."stop_owner", '$.version', '$.operationId', '$.purpose', '$.branchOwnerHash') = '{}')
          ), 0)
        ELSE 0 END)
);
--> statement-breakpoint
INSERT INTO `__new_thread_run_states`("thread_id", "held_turn_id", "held_turn_status", "stop_reason", "stop_requested_at", "stop_sent_at", "stop_acked_at", "stop_owner", "updated_at") SELECT "thread_id", "held_turn_id", "held_turn_status", "stop_reason", "stop_requested_at", "stop_sent_at", "stop_acked_at", NULL, "updated_at" FROM `thread_run_states`;--> statement-breakpoint
DROP TABLE `thread_run_states`;--> statement-breakpoint
ALTER TABLE `__new_thread_run_states` RENAME TO `thread_run_states`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `thread_run_states_stop_idx` ON `thread_run_states` (`stop_requested_at`) WHERE "thread_run_states"."stop_requested_at" IS NOT NULL;