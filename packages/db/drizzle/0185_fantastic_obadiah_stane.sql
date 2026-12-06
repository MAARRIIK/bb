PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_queued_task_runs` (
	`queued_message_id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`target_kind` text DEFAULT 'provider' NOT NULL,
	`team_intent_id` text,
	`state` text NOT NULL,
	`original_request_id` text,
	`request_id` text,
	`provider_id` text,
	`provider_session_id` text,
	`turn_id` text,
	`failure_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "queued_task_runs_target_check" CHECK(("__new_queued_task_runs"."target_kind" = 'provider' AND "__new_queued_task_runs"."team_intent_id" IS NULL)
        OR ("__new_queued_task_runs"."target_kind" = 'team' AND "__new_queued_task_runs"."team_intent_id" IS NOT NULL AND "__new_queued_task_runs"."original_request_id" IS NULL AND "__new_queued_task_runs"."request_id" IS NULL AND "__new_queued_task_runs"."provider_id" IS NULL AND "__new_queued_task_runs"."provider_session_id" IS NULL AND "__new_queued_task_runs"."turn_id" IS NULL AND "__new_queued_task_runs"."state" IN ('queued', 'failed', 'cancelled'))),
	CONSTRAINT "queued_task_runs_request_check" CHECK(("__new_queued_task_runs"."original_request_id" IS NULL) = ("__new_queued_task_runs"."request_id" IS NULL) AND ("__new_queued_task_runs"."request_id" IS NULL) = ("__new_queued_task_runs"."provider_id" IS NULL) AND ("__new_queued_task_runs"."provider_id" IS NOT NULL OR "__new_queued_task_runs"."provider_session_id" IS NULL) AND ("__new_queued_task_runs"."turn_id" IS NULL OR "__new_queued_task_runs"."request_id" IS NOT NULL)),
	CONSTRAINT "queued_task_runs_state_check" CHECK(CASE "__new_queued_task_runs"."state"
        WHEN 'queued' THEN "__new_queued_task_runs"."request_id" IS NULL AND "__new_queued_task_runs"."turn_id" IS NULL AND "__new_queued_task_runs"."failure_reason" IS NULL
        WHEN 'running' THEN "__new_queued_task_runs"."request_id" IS NOT NULL AND "__new_queued_task_runs"."failure_reason" IS NULL
        WHEN 'succeeded' THEN "__new_queued_task_runs"."request_id" IS NOT NULL AND "__new_queued_task_runs"."turn_id" IS NOT NULL AND "__new_queued_task_runs"."failure_reason" IS NULL
        WHEN 'failed' THEN ("__new_queued_task_runs"."target_kind" = 'provider' AND "__new_queued_task_runs"."request_id" IS NOT NULL) OR ("__new_queued_task_runs"."target_kind" = 'team' AND "__new_queued_task_runs"."failure_reason" IS NOT NULL)
        WHEN 'cancelled' THEN 1
        ELSE 0
      END)
);
--> statement-breakpoint
INSERT INTO `__new_queued_task_runs`("queued_message_id", "thread_id", "target_kind", "team_intent_id", "state", "original_request_id", "request_id", "provider_id", "provider_session_id", "turn_id", "failure_reason", "created_at", "updated_at") SELECT "queued_message_id", "thread_id", 'provider', NULL, "state", "original_request_id", "request_id", "provider_id", "provider_session_id", "turn_id", "failure_reason", "created_at", "updated_at" FROM `queued_task_runs`;--> statement-breakpoint
DROP TABLE `queued_task_runs`;--> statement-breakpoint
ALTER TABLE `__new_queued_task_runs` RENAME TO `queued_task_runs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `queued_task_runs_thread_state_idx` ON `queued_task_runs` (`thread_id`,`state`);--> statement-breakpoint
CREATE INDEX `queued_task_runs_request_idx` ON `queued_task_runs` (`thread_id`,`request_id`) WHERE "queued_task_runs"."request_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `queued_task_runs_original_request_idx` ON `queued_task_runs` (`thread_id`,`original_request_id`) WHERE "queued_task_runs"."original_request_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `queued_task_runs_turn_idx` ON `queued_task_runs` (`thread_id`,`turn_id`) WHERE "queued_task_runs"."turn_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `__new_queued_thread_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`system_notice` text,
	`thread_id` text NOT NULL,
	`target_kind` text DEFAULT 'provider' NOT NULL,
	`team_intent_id` text,
	`route_hash` text,
	`content` text NOT NULL,
	`sender_thread_id` text,
	`origin` text,
	`origin_plugin_id` text,
	`requested_by_initiator` text,
	`requested_by_thread_id` text,
	`provider_id` text,
	`provider_session_id` text,
	`model` text NOT NULL,
	`provider_switch_policy` text DEFAULT 'manual' NOT NULL,
	`provider_switch_operation_id` text,
	`depends_on_queued_message_ids` text DEFAULT '[]' NOT NULL,
	`reasoning_level` text NOT NULL,
	`permission_mode` text NOT NULL,
	`service_tier` text NOT NULL,
	`group_with_next` integer DEFAULT false NOT NULL,
	`state` text NOT NULL,
	`send_at` integer,
	`recheck_at` integer,
	`waiting_on` text,
	`wait_holder` text,
	`failure_reason` text,
	`failure_count` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`payload_kind` text DEFAULT 'inline' NOT NULL,
	`client_language` text,
	`retry_of_turn_request_id` text,
	`retry_attempt` integer,
	`retry_reason` text,
	`delivery_mode` text DEFAULT 'steer' NOT NULL,
	`coalesce_key` text,
	`coalesce_state` text,
	`claimed_at` integer,
	`claim_token` text,
	`edit_held_until` integer,
	`sort_key` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "queued_thread_messages_target_check" CHECK(("__new_queued_thread_messages"."target_kind" = 'provider' AND "__new_queued_thread_messages"."team_intent_id" IS NULL AND "__new_queued_thread_messages"."route_hash" IS NULL)
        OR ("__new_queued_thread_messages"."target_kind" = 'team' AND "__new_queued_thread_messages"."team_intent_id" IS NOT NULL AND "__new_queued_thread_messages"."route_hash" IS NOT NULL AND length("__new_queued_thread_messages"."route_hash") = 64 AND "__new_queued_thread_messages"."route_hash" NOT GLOB '*[^0-9a-f]*' AND "__new_queued_thread_messages"."provider_id" IS NOT NULL AND "__new_queued_thread_messages"."provider_session_id" IS NULL AND "__new_queued_thread_messages"."provider_switch_operation_id" IS NULL AND "__new_queued_thread_messages"."payload_kind" = 'inline' AND "__new_queued_thread_messages"."system_notice" IS NULL AND "__new_queued_thread_messages"."coalesce_key" IS NULL)),
	CONSTRAINT "queued_thread_messages_state_check" CHECK(CASE "__new_queued_thread_messages"."state"
        WHEN 'claimed' THEN "__new_queued_thread_messages"."claimed_at" IS NOT NULL
        WHEN 'failed_retrying' THEN "__new_queued_thread_messages"."claimed_at" IS NULL AND "__new_queued_thread_messages"."failure_reason" IS NOT NULL AND "__new_queued_thread_messages"."next_attempt_at" IS NOT NULL
        WHEN 'failed_exhausted' THEN "__new_queued_thread_messages"."claimed_at" IS NULL AND "__new_queued_thread_messages"."failure_reason" IS NOT NULL AND "__new_queued_thread_messages"."next_attempt_at" IS NULL
        WHEN 'scheduled' THEN "__new_queued_thread_messages"."claimed_at" IS NULL AND "__new_queued_thread_messages"."failure_reason" IS NULL AND "__new_queued_thread_messages"."send_at" IS NOT NULL
        WHEN 'waiting' THEN "__new_queued_thread_messages"."claimed_at" IS NULL AND "__new_queued_thread_messages"."failure_reason" IS NULL AND "__new_queued_thread_messages"."send_at" IS NULL AND "__new_queued_thread_messages"."waiting_on" IS NOT NULL
        WHEN 'queued' THEN "__new_queued_thread_messages"."claimed_at" IS NULL AND "__new_queued_thread_messages"."failure_reason" IS NULL AND "__new_queued_thread_messages"."send_at" IS NULL AND "__new_queued_thread_messages"."waiting_on" IS NULL
        ELSE 0
      END),
	CONSTRAINT "queued_thread_messages_claim_check" CHECK(("__new_queued_thread_messages"."claimed_at" IS NULL) = ("__new_queued_thread_messages"."claim_token" IS NULL)),
	CONSTRAINT "queued_thread_messages_failure_check" CHECK(("__new_queued_thread_messages"."failure_reason" IS NULL AND "__new_queued_thread_messages"."failure_count" = 0 AND "__new_queued_thread_messages"."next_attempt_at" IS NULL)
        OR ("__new_queued_thread_messages"."failure_reason" IS NOT NULL AND "__new_queued_thread_messages"."failure_count" > 0)),
	CONSTRAINT "queued_thread_messages_schedule_check" CHECK("__new_queued_thread_messages"."send_at" IS NULL OR "__new_queued_thread_messages"."waiting_on" IS NOT NULL),
	CONSTRAINT "queued_thread_messages_wait_holder_check" CHECK("__new_queued_thread_messages"."wait_holder" IS (CASE WHEN json_extract("__new_queued_thread_messages"."waiting_on", '$.kind') = 'plugin' THEN 'plugin:' || json_extract("__new_queued_thread_messages"."waiting_on", '$.pluginId') END))
);
--> statement-breakpoint
INSERT INTO `__new_queued_thread_messages`("id", "system_notice", "thread_id", "target_kind", "team_intent_id", "route_hash", "content", "sender_thread_id", "origin", "origin_plugin_id", "requested_by_initiator", "requested_by_thread_id", "provider_id", "provider_session_id", "model", "provider_switch_policy", "provider_switch_operation_id", "depends_on_queued_message_ids", "reasoning_level", "permission_mode", "service_tier", "group_with_next", "state", "send_at", "recheck_at", "waiting_on", "wait_holder", "failure_reason", "failure_count", "next_attempt_at", "payload_kind", "client_language", "retry_of_turn_request_id", "retry_attempt", "retry_reason", "delivery_mode", "coalesce_key", "coalesce_state", "claimed_at", "claim_token", "edit_held_until", "sort_key", "created_at", "updated_at") SELECT "id", "system_notice", "thread_id", 'provider', NULL, NULL, "content", "sender_thread_id", "origin", "origin_plugin_id", "requested_by_initiator", "requested_by_thread_id", "provider_id", "provider_session_id", "model", "provider_switch_policy", "provider_switch_operation_id", "depends_on_queued_message_ids", "reasoning_level", "permission_mode", "service_tier", "group_with_next", "state", "send_at", "recheck_at", "waiting_on", "wait_holder", "failure_reason", "failure_count", "next_attempt_at", "payload_kind", "client_language", "retry_of_turn_request_id", "retry_attempt", "retry_reason", "delivery_mode", "coalesce_key", "coalesce_state", "claimed_at", "claim_token", "edit_held_until", "sort_key", "created_at", "updated_at" FROM `queued_thread_messages`;--> statement-breakpoint
DROP TABLE `queued_thread_messages`;--> statement-breakpoint
ALTER TABLE `__new_queued_thread_messages` RENAME TO `queued_thread_messages`;--> statement-breakpoint
CREATE INDEX `queued_thread_messages_thread_created_idx` ON `queued_thread_messages` (`thread_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `queued_thread_messages_thread_sort_idx` ON `queued_thread_messages` (`thread_id`,`sort_key`,`id`);--> statement-breakpoint
CREATE INDEX `queued_thread_messages_due_idx` ON `queued_thread_messages` (`state`,`send_at`,`id`);--> statement-breakpoint
CREATE INDEX `queued_thread_messages_recheck_idx` ON `queued_thread_messages` (`state`,`recheck_at`,`id`) WHERE "queued_thread_messages"."recheck_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `queued_thread_messages_retry_idx` ON `queued_thread_messages` (`state`,`next_attempt_at`,`id`);--> statement-breakpoint
CREATE INDEX `queued_thread_messages_coalesce_idx` ON `queued_thread_messages` (`thread_id`,`coalesce_key`) WHERE "queued_thread_messages"."coalesce_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `queued_thread_messages_wait_holder_idx` ON `queued_thread_messages` (`wait_holder`,`id`) WHERE "queued_thread_messages"."wait_holder" IS NOT NULL;