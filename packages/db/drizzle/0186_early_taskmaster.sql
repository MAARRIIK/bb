CREATE TABLE `agent_team_chat_launch_members` (
	`launch_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`intent_id` text NOT NULL,
	`queued_message_id` text NOT NULL,
	`origin_user_event_sequence` integer NOT NULL,
	PRIMARY KEY(`launch_id`, `ordinal`),
	FOREIGN KEY (`launch_id`) REFERENCES `agent_team_chat_launches`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`intent_id`) REFERENCES `agent_team_chat_intents`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "agent_team_chat_launch_members_ordinal_check" CHECK("agent_team_chat_launch_members"."ordinal" >= 0 AND "agent_team_chat_launch_members"."origin_user_event_sequence" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_chat_launch_members_intent_idx` ON `agent_team_chat_launch_members` (`intent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_chat_launch_members_queue_idx` ON `agent_team_chat_launch_members` (`queued_message_id`);--> statement-breakpoint
CREATE TABLE `agent_team_chat_launches` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`origin_thread_id` text NOT NULL,
	`request_id` text NOT NULL,
	`root_task_id` text NOT NULL,
	`admission_request_generation` integer NOT NULL,
	`root_task_generation` integer NOT NULL,
	`origin_environment_id` text NOT NULL,
	`origin_host_id` text NOT NULL,
	`route_hash` text NOT NULL,
	`entry_service_tier` text NOT NULL,
	`client_language` text,
	`phase` text NOT NULL,
	`root_execution_id` text,
	`admitted_at` integer NOT NULL,
	`work_closed_at` integer,
	`close_reason` text,
	`settled_at` integer,
	`settlement_kind` text,
	`status_revision` integer NOT NULL,
	`last_status_hash` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`origin_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`request_id`) REFERENCES `agent_team_requests`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`root_task_id`) REFERENCES `agent_team_tasks`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`root_execution_id`) REFERENCES `agent_team_task_executions`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "agent_team_chat_launches_tier_check" CHECK(length("agent_team_chat_launches"."entry_service_tier") > 0 AND ("agent_team_chat_launches"."client_language" IS NULL OR "agent_team_chat_launches"."client_language" IN ('en','ru'))),
	CONSTRAINT "agent_team_chat_launches_generation_check" CHECK("agent_team_chat_launches"."admission_request_generation" >= 0 AND "agent_team_chat_launches"."root_task_generation" >= 0 AND "agent_team_chat_launches"."status_revision" >= 1),
	CONSTRAINT "agent_team_chat_launches_hash_check" CHECK(length("agent_team_chat_launches"."route_hash") = 64 AND "agent_team_chat_launches"."route_hash" NOT GLOB '*[^0-9a-f]*' AND length("agent_team_chat_launches"."last_status_hash") = 64 AND "agent_team_chat_launches"."last_status_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "agent_team_chat_launches_phase_check" CHECK(("agent_team_chat_launches"."phase" IN ('launch_ready','running') AND "agent_team_chat_launches"."work_closed_at" IS NULL AND "agent_team_chat_launches"."close_reason" IS NULL AND "agent_team_chat_launches"."settled_at" IS NULL AND "agent_team_chat_launches"."settlement_kind" IS NULL) OR ("agent_team_chat_launches"."phase" = 'settling' AND "agent_team_chat_launches"."work_closed_at" IS NOT NULL AND "agent_team_chat_launches"."close_reason" IS NOT NULL AND "agent_team_chat_launches"."settled_at" IS NULL AND "agent_team_chat_launches"."settlement_kind" IS NULL) OR ("agent_team_chat_launches"."phase" = 'settled' AND "agent_team_chat_launches"."work_closed_at" IS NOT NULL AND "agent_team_chat_launches"."close_reason" IS NOT NULL AND "agent_team_chat_launches"."settled_at" IS NOT NULL AND "agent_team_chat_launches"."settlement_kind" IS NOT NULL)),
	CONSTRAINT "agent_team_chat_launches_timestamps_check" CHECK("agent_team_chat_launches"."admitted_at" >= 0 AND ("agent_team_chat_launches"."work_closed_at" IS NULL OR "agent_team_chat_launches"."work_closed_at" >= "agent_team_chat_launches"."admitted_at") AND ("agent_team_chat_launches"."settled_at" IS NULL OR "agent_team_chat_launches"."settled_at" >= "agent_team_chat_launches"."work_closed_at")),
	CONSTRAINT "agent_team_chat_launches_execution_check" CHECK("agent_team_chat_launches"."phase" <> 'running' OR "agent_team_chat_launches"."root_execution_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_chat_launches_request_idx` ON `agent_team_chat_launches` (`request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_chat_launches_root_idx` ON `agent_team_chat_launches` (`root_task_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_chat_launches_active_origin_idx` ON `agent_team_chat_launches` (`origin_thread_id`) WHERE "agent_team_chat_launches"."settled_at" IS NULL;--> statement-breakpoint
CREATE INDEX `agent_team_chat_launches_phase_idx` ON `agent_team_chat_launches` (`phase`,`admitted_at`,`id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_queued_task_runs` (
	`queued_message_id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`target_kind` text DEFAULT 'provider' NOT NULL,
	`team_intent_id` text,
	`team_launch_id` text,
	`team_result_id` text,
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
	FOREIGN KEY (`team_launch_id`) REFERENCES `agent_team_chat_launches`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_result_id`) REFERENCES `agent_team_task_results`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "queued_task_runs_target_check" CHECK(("__new_queued_task_runs"."target_kind" = 'provider' AND "__new_queued_task_runs"."team_intent_id" IS NULL AND "__new_queued_task_runs"."team_launch_id" IS NULL AND "__new_queued_task_runs"."team_result_id" IS NULL)
        OR ("__new_queued_task_runs"."target_kind" = 'team' AND "__new_queued_task_runs"."team_intent_id" IS NOT NULL AND "__new_queued_task_runs"."original_request_id" IS NULL AND "__new_queued_task_runs"."request_id" IS NULL AND "__new_queued_task_runs"."provider_id" IS NULL AND "__new_queued_task_runs"."provider_session_id" IS NULL AND "__new_queued_task_runs"."turn_id" IS NULL AND ("__new_queued_task_runs"."state" NOT IN ('running','succeeded') OR "__new_queued_task_runs"."team_launch_id" IS NOT NULL) AND ("__new_queued_task_runs"."state" <> 'succeeded' OR "__new_queued_task_runs"."team_result_id" IS NOT NULL))),
	CONSTRAINT "queued_task_runs_request_check" CHECK(("__new_queued_task_runs"."original_request_id" IS NULL) = ("__new_queued_task_runs"."request_id" IS NULL) AND ("__new_queued_task_runs"."request_id" IS NULL) = ("__new_queued_task_runs"."provider_id" IS NULL) AND ("__new_queued_task_runs"."provider_id" IS NOT NULL OR "__new_queued_task_runs"."provider_session_id" IS NULL) AND ("__new_queued_task_runs"."turn_id" IS NULL OR "__new_queued_task_runs"."request_id" IS NOT NULL)),
	CONSTRAINT "queued_task_runs_state_check" CHECK(CASE "__new_queued_task_runs"."state"
        WHEN 'queued' THEN "__new_queued_task_runs"."request_id" IS NULL AND "__new_queued_task_runs"."turn_id" IS NULL AND "__new_queued_task_runs"."failure_reason" IS NULL
        WHEN 'running' THEN ("__new_queued_task_runs"."request_id" IS NOT NULL OR ("__new_queued_task_runs"."target_kind" = 'team' AND "__new_queued_task_runs"."team_launch_id" IS NOT NULL)) AND "__new_queued_task_runs"."failure_reason" IS NULL
        WHEN 'succeeded' THEN (("__new_queued_task_runs"."request_id" IS NOT NULL AND "__new_queued_task_runs"."turn_id" IS NOT NULL) OR ("__new_queued_task_runs"."target_kind" = 'team' AND "__new_queued_task_runs"."team_launch_id" IS NOT NULL AND "__new_queued_task_runs"."team_result_id" IS NOT NULL)) AND "__new_queued_task_runs"."failure_reason" IS NULL
        WHEN 'failed' THEN ("__new_queued_task_runs"."target_kind" = 'provider' AND "__new_queued_task_runs"."request_id" IS NOT NULL) OR ("__new_queued_task_runs"."target_kind" = 'team' AND "__new_queued_task_runs"."failure_reason" IS NOT NULL)
        WHEN 'cancelled' THEN 1
        ELSE 0
      END)
);
--> statement-breakpoint
INSERT INTO `__new_queued_task_runs`("queued_message_id", "thread_id", "target_kind", "team_intent_id", "team_launch_id", "team_result_id", "state", "original_request_id", "request_id", "provider_id", "provider_session_id", "turn_id", "failure_reason", "created_at", "updated_at") SELECT "queued_message_id", "thread_id", "target_kind", "team_intent_id", NULL, NULL, "state", "original_request_id", "request_id", "provider_id", "provider_session_id", "turn_id", "failure_reason", "created_at", "updated_at" FROM `queued_task_runs`;--> statement-breakpoint
DROP TABLE `queued_task_runs`;--> statement-breakpoint
ALTER TABLE `__new_queued_task_runs` RENAME TO `queued_task_runs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `queued_task_runs_thread_state_idx` ON `queued_task_runs` (`thread_id`,`state`);--> statement-breakpoint
CREATE INDEX `queued_task_runs_request_idx` ON `queued_task_runs` (`thread_id`,`request_id`) WHERE "queued_task_runs"."request_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `queued_task_runs_original_request_idx` ON `queued_task_runs` (`thread_id`,`original_request_id`) WHERE "queued_task_runs"."original_request_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `queued_task_runs_turn_idx` ON `queued_task_runs` (`thread_id`,`turn_id`) WHERE "queued_task_runs"."turn_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `__new_threads` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`environment_id` text,
	`execution_kind` text DEFAULT 'provider' NOT NULL,
	`provider_id` text NOT NULL,
	`provider_session_id` text,
	`model_override` text,
	`reasoning_level_override` text,
	`title` text,
	`title_fallback` text,
	`section_id` text,
	`status` text DEFAULT 'starting' NOT NULL,
	`status_changed_at` integer DEFAULT 0 NOT NULL,
	`startup_context` text,
	`parent_thread_id` text,
	`lifecycle_owner_thread_id` text,
	`source_thread_id` text,
	`origin_kind` text,
	`origin_plugin_id` text,
	`visibility` text DEFAULT 'visible' NOT NULL,
	`parent_notifications` text DEFAULT 'auto' NOT NULL,
	`archived_at` integer,
	`pinned_at` integer,
	`pin_sort_key` text,
	`deleted_at` integer,
	`storage_deleted_at` integer,
	`last_read_at` integer,
	`latest_attention_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`environment_id`) REFERENCES `environments`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`section_id`) REFERENCES `thread_sections`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`parent_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`lifecycle_owner_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`source_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "threads_execution_kind_check" CHECK("__new_threads"."execution_kind" IN ('provider','team-origin') AND ("__new_threads"."execution_kind" = 'provider' OR "__new_threads"."provider_session_id" IS NULL))
);
--> statement-breakpoint
INSERT INTO `__new_threads`("id", "project_id", "environment_id", "execution_kind", "provider_id", "provider_session_id", "model_override", "reasoning_level_override", "title", "title_fallback", "section_id", "status", "status_changed_at", "startup_context", "parent_thread_id", "lifecycle_owner_thread_id", "source_thread_id", "origin_kind", "origin_plugin_id", "visibility", "parent_notifications", "archived_at", "pinned_at", "pin_sort_key", "deleted_at", "storage_deleted_at", "last_read_at", "latest_attention_at", "created_at", "updated_at") SELECT "id", "project_id", "environment_id", 'provider', "provider_id", "provider_session_id", "model_override", "reasoning_level_override", "title", "title_fallback", "section_id", "status", "status_changed_at", "startup_context", "parent_thread_id", "lifecycle_owner_thread_id", "source_thread_id", "origin_kind", "origin_plugin_id", "visibility", "parent_notifications", "archived_at", "pinned_at", "pin_sort_key", "deleted_at", "storage_deleted_at", "last_read_at", "latest_attention_at", "created_at", "updated_at" FROM `threads`;--> statement-breakpoint
DROP TABLE `threads`;--> statement-breakpoint
ALTER TABLE `__new_threads` RENAME TO `threads`;--> statement-breakpoint
CREATE INDEX `threads_project_id_idx` ON `threads` (`project_id`,`id`);--> statement-breakpoint
CREATE INDEX `threads_project_updated_idx` ON `threads` (`project_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `threads_project_archived_deleted_idx` ON `threads` (`project_id`,`archived_at`,`deleted_at`,`id`);--> statement-breakpoint
CREATE INDEX `threads_pin_sort_idx` ON `threads` (`archived_at`,`deleted_at`,`pin_sort_key`,`id`) WHERE "threads"."pinned_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `threads_environment_idx` ON `threads` (`environment_id`);--> statement-breakpoint
CREATE INDEX `threads_lifecycle_owner_idx` ON `threads` (`lifecycle_owner_thread_id`);--> statement-breakpoint
CREATE INDEX `threads_parent_idx` ON `threads` (`parent_thread_id`);--> statement-breakpoint
CREATE INDEX `threads_source_origin_idx` ON `threads` (`source_thread_id`,`origin_kind`);--> statement-breakpoint
CREATE INDEX `threads_origin_plugin_archived_idx` ON `threads` (`origin_plugin_id`,`archived_at`);--> statement-breakpoint
CREATE INDEX `threads_section_archived_deleted_idx` ON `threads` (`section_id`,`archived_at`,`deleted_at`,`id`);--> statement-breakpoint
CREATE INDEX `threads_archived_status_idx` ON `threads` (`archived_at`,`status`);--> statement-breakpoint
CREATE INDEX `threads_deleted_cleanup_idx` ON `threads` (`deleted_at`) WHERE "threads"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `threads_environment_archived_deleted_idx` ON `threads` (`environment_id`,`archived_at`,`deleted_at`);--> statement-breakpoint
CREATE INDEX `threads_active_maintenance_idx` ON `threads` (`status`) WHERE "threads"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `threads_fork_history_copy_idx` ON `threads` (`id`) WHERE (CASE WHEN json_valid("threads"."startup_context") THEN json_extract("threads"."startup_context", '$.historyCopy') END) IS NOT NULL;--> statement-breakpoint
CREATE INDEX `threads_search_order_idx` ON `threads` (("archived_at" IS NOT NULL),`updated_at`,`id`) WHERE "threads"."deleted_at" IS NULL AND "threads"."visibility" = 'visible';