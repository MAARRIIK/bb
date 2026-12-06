CREATE TABLE `agent_team_task_cancellations` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`task_generation` integer NOT NULL,
	`cancelled_generation` integer NOT NULL,
	`request_generation` integer NOT NULL,
	`execution_id` text,
	`stop_requested_at` integer,
	`admission_proof` text NOT NULL,
	`requested_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `agent_team_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`execution_id`) REFERENCES `agent_team_task_executions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_team_task_cancellations_generation_check" CHECK("task_generation" >= 0 AND "cancelled_generation" = "task_generation" + 1 AND "request_generation" >= 0 AND "requested_at" >= 0),
	CONSTRAINT "agent_team_task_cancellations_admission_check" CHECK("admission_proof" IN ('not-admitted','requires-stop') AND ("execution_id" IS NOT NULL OR "stop_requested_at" IS NULL) AND ("stop_requested_at" IS NULL OR "stop_requested_at" >= 0) AND ("admission_proof" <> 'requires-stop' OR ("execution_id" IS NOT NULL AND "stop_requested_at" IS NOT NULL)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_task_cancellations_generation_idx` ON `agent_team_task_cancellations` (`task_id`,`cancelled_generation`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agent_team_managed_inputs` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`queued_message_id` text NOT NULL,
	`kind` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`task_generation` integer NOT NULL,
	`request_generation` integer NOT NULL,
	`queued_content_hash` text NOT NULL,
	`awaited_task_ids` text NOT NULL,
	`result_ids` text NOT NULL,
	`cancellation_ids` text NOT NULL,
	`yield_requested_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`execution_id`) REFERENCES `agent_team_task_executions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_team_managed_inputs_kind_check" CHECK("kind" IN ('initial','child-results') AND "task_generation" >= 0 AND "request_generation" >= 0),
	CONSTRAINT "agent_team_managed_inputs_wait_check" CHECK(json_valid("awaited_task_ids") AND json_type("awaited_task_ids") = 'array' AND json_valid("result_ids") AND json_type("result_ids") = 'array' AND json_valid("cancellation_ids") AND json_type("cancellation_ids") = 'array' AND ("yield_requested_at" IS NULL OR "yield_requested_at" >= 0))
);
--> statement-breakpoint
INSERT INTO `__new_agent_team_managed_inputs`("id", "execution_id", "queued_message_id", "kind", "idempotency_key", "task_generation", "request_generation", "queued_content_hash", "awaited_task_ids", "result_ids", "cancellation_ids", "yield_requested_at", "created_at") SELECT "id", "execution_id", "queued_message_id", "kind", "idempotency_key", "task_generation", "request_generation", "queued_content_hash", "awaited_task_ids", "result_ids", '[]', "yield_requested_at", "created_at" FROM `agent_team_managed_inputs`;--> statement-breakpoint
DROP TABLE `agent_team_managed_inputs`;--> statement-breakpoint
ALTER TABLE `__new_agent_team_managed_inputs` RENAME TO `agent_team_managed_inputs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_managed_inputs_queue_idx` ON `agent_team_managed_inputs` (`queued_message_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_team_managed_inputs_key_idx` ON `agent_team_managed_inputs` (`execution_id`,`idempotency_key`);--> statement-breakpoint
CREATE INDEX `agent_team_managed_inputs_execution_idx` ON `agent_team_managed_inputs` (`execution_id`,`created_at`,`id`);
--> statement-breakpoint
WITH RECURSIVE ancestors(target_id, ancestor_id, parent_task_id, request_id, status, depth) AS (
  SELECT child.id, parent.id, parent.parent_task_id, parent.request_id, parent.status, 1
  FROM agent_team_tasks child JOIN agent_team_tasks parent ON parent.id = child.parent_task_id
  WHERE child.status = 'cancelled' AND child.generation > 0
  UNION ALL
  SELECT chain.target_id, parent.id, parent.parent_task_id, parent.request_id, parent.status, chain.depth + 1
  FROM ancestors chain JOIN agent_team_tasks parent ON parent.id = chain.parent_task_id
  WHERE chain.depth < 3
), eligible AS (
  SELECT child.id AS task_id, child.generation - 1 AS task_generation, child.generation AS cancelled_generation,
    request.generation AS request_generation, execution.id AS execution_id, execution.stop_requested_at,
    child.updated_at AS requested_at,
    CASE WHEN execution.id IS NULL OR (
      EXISTS (SELECT 1 FROM agent_team_managed_inputs input WHERE input.execution_id = execution.id AND input.kind = 'initial')
      AND NOT EXISTS (
        SELECT 1 FROM agent_team_managed_inputs input LEFT JOIN queued_task_runs run ON run.queued_message_id = input.queued_message_id
        WHERE input.execution_id = execution.id AND (
          input.task_generation <> execution.task_generation OR input.request_generation <> execution.request_generation
          OR run.queued_message_id IS NULL OR run.thread_id <> execution.thread_id
          OR run.request_id IS NOT NULL OR run.provider_id IS NOT NULL OR run.provider_session_id IS NOT NULL
          OR run.turn_id IS NOT NULL OR run.state NOT IN ('queued','cancelled')
        )
      )
    ) THEN 'not-admitted' ELSE 'requires-stop' END AS admission_proof
  FROM agent_team_tasks child
  JOIN agent_team_requests request ON request.id = child.request_id
  LEFT JOIN agent_team_task_executions execution ON execution.task_id = child.id
  WHERE child.status = 'cancelled' AND child.generation > 0 AND child.parent_task_id IS NOT NULL
    AND request.status NOT IN ('completed','failed','cancelled')
    AND EXISTS (SELECT 1 FROM ancestors chain WHERE chain.target_id = child.id AND chain.parent_task_id IS NULL)
    AND NOT EXISTS (SELECT 1 FROM ancestors chain WHERE chain.target_id = child.id AND (chain.request_id <> child.request_id OR chain.status IN ('completed','failed','cancelled')))
    AND (SELECT max(chain.depth) FROM ancestors chain WHERE chain.target_id = child.id) <= json_extract(request.snapshot, '$.limits.maxDepth')
    AND (execution.id IS NULL OR (execution.task_generation = child.generation - 1 AND execution.request_generation = request.generation))
)
INSERT INTO agent_team_task_cancellations (id, task_id, task_generation, cancelled_generation, request_generation, execution_id, stop_requested_at, admission_proof, requested_at)
SELECT 'team_cancellation_legacy_' || task_id || '_' || cancelled_generation, task_id, task_generation, cancelled_generation, request_generation, execution_id, stop_requested_at, admission_proof, requested_at
FROM eligible WHERE admission_proof = 'not-admitted' OR stop_requested_at IS NOT NULL;
