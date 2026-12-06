import { dropAgentTeamChatLaunchSchema } from "./helpers/rewind.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it } from "vitest";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  createConnection,
  createThread,
  migrate,
  noopNotifier,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";

describe("team chat queue migration", () => {
  it("refuses to rewind provider reservation receipts and leaves their schema, ledger and data intact", () => {
    const db = createMigratedConnection();
    try {
      const thread = createThread(db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
      });
      db.$client
        .prepare(
          "INSERT INTO thread_message_mutations (scope_key, client_mutation_id, operation, mutation_hash, thread_id, target_kind, client_message_id, reservation_state, reservation_claim_token, reservation_lease_until, created_at) VALUES (?, ?, 'send', ?, ?, 'provider', ?, 'reserved', ?, ?, ?)",
        )
        .run(
          "thread:" + thread.id,
          "reserved_mutation",
          "a".repeat(64),
          thread.id,
          "reserved_message",
          "reserved_claim",
          2000,
          1000,
        );
      const state = () => ({
        mutations: db.$client
          .prepare("SELECT * FROM thread_message_mutations")
          .all(),
        ledger: db.$client
          .prepare("SELECT * FROM __drizzle_migrations ORDER BY 1")
          .all(),
        schema: db.$client
          .prepare(
            "SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name",
          )
          .all(),
      });
      const before = state();
      expect(() => dropAgentTeamChatLaunchSchema(db)).toThrow(
        "Cannot rewind provider mutation reservations",
      );
      expect(state()).toEqual(before);
      expect(db.$client.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(db.$client.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.$client.close();
    }
  });
  it("preserves populated 0184 native queue and task runs through 0185, rerun and reopen", async () => {
    const db = createMigratedConnection();
    const directory = mkdtempSync(join(tmpdir(), "team-queue-upgrade-"));
    const path = join(directory, "historical.sqlite");
    let historical: ReturnType<typeof createConnection> | undefined;
    try {
      const thread = createThread(db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
      });
      await db.$client.backup(path);
      historical = createConnection(path);
      dropAgentTeamChatLaunchSchema(historical);
      expect(
        historical.$client
          .prepare<[], { name: string }>(
            "PRAGMA table_info(thread_message_mutations)",
          )
          .all()
          .some((column) => column.name.startsWith("reservation_")),
      ).toBe(false);
      const migrations = readMigrationFiles({
        migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
      });
      const queueMigration = migrations.find((m) =>
        m.sql.some((s) =>
          s.includes("CREATE TABLE `__new_queued_thread_messages`"),
        ),
      );
      const taskMigration = migrations.find((m) =>
        m.sql.some((s) => s.includes("CREATE TABLE `queued_task_runs`")),
      );
      const upgrade = migrations.find((m) =>
        m.sql.some((s) => s.includes("CREATE TABLE `__new_queued_task_runs`")),
      );
      if (!queueMigration || !taskMigration || !upgrade)
        throw new Error("Queue migrations missing");
      const queueCreate = queueMigration.sql.find((s) =>
        s.includes("CREATE TABLE `__new_queued_thread_messages`"),
      )!;
      const taskCreate = taskMigration.sql.find((s) =>
        s.includes("CREATE TABLE `queued_task_runs`"),
      )!;
      historical.$client.pragma("foreign_keys = OFF");
      historical.$client.exec(
        "DROP TABLE queued_thread_messages; DROP TABLE queued_task_runs",
      );
      historical.$client.exec(
        queueCreate.replaceAll(
          "__new_queued_thread_messages",
          "queued_thread_messages",
        ),
      );
      for (const migration of migrations.filter(
        (m) =>
          m.folderMillis > queueMigration.folderMillis &&
          m.folderMillis < upgrade.folderMillis,
      )) {
        for (const statement of migration.sql) {
          if (
            statement
              .trimStart()
              .startsWith("ALTER TABLE `queued_thread_messages` ADD ")
          )
            historical.$client.exec(statement);
        }
      }
      historical.$client.exec(taskCreate);
      historical.$client.pragma("foreign_keys = ON");
      const insertQueue = historical.$client
        .prepare(`INSERT INTO queued_thread_messages
        (id, thread_id, content, provider_id, provider_session_id, model, reasoning_level, permission_mode, service_tier, group_with_next, state, send_at, waiting_on, depends_on_queued_message_ids, sort_key, created_at, updated_at)
        VALUES (@id, @thread, @content, @provider, @session, @model, @reasoning, @permission, @service, @group, @state, @sendAt, @wait, @deps, @sort, @created, @updated)`);
      for (const [index, id] of [
        "queue-one",
        "queue-two",
        "queue-three",
      ].entries()) {
        insertQueue.run({
          id,
          thread: thread.id,
          content: JSON.stringify([{ type: "text", text: id, mentions: [] }]),
          provider: "codex",
          session: "native-session",
          model: "model",
          reasoning: "medium",
          permission: "full",
          service: "default",
          group: index === 0 ? 1 : 0,
          state: index === 2 ? "scheduled" : "queued",
          sendAt: index === 2 ? 9000 : null,
          wait: index === 2 ? JSON.stringify({ kind: "time" }) : null,
          deps: JSON.stringify(index === 2 ? ["queue-one"] : []),
          sort: `000${index}`,
          created: 100 + index,
          updated: 200 + index,
        });
      }
      const insertTask = historical.$client
        .prepare(`INSERT INTO queued_task_runs
        (queued_message_id, thread_id, state, original_request_id, request_id, provider_id, provider_session_id, turn_id, failure_reason, created_at, updated_at)
        VALUES (@id, @thread, @state, @original, @request, @provider, @session, @turn, @failure, @created, @updated)`);
      for (const [index, state] of [
        "queued",
        "running",
        "succeeded",
        "failed",
        "cancelled",
      ].entries()) {
        const hasRequest = state !== "queued" && state !== "cancelled";
        insertTask.run({
          id: `task-${state}`,
          thread: thread.id,
          state,
          original: hasRequest ? `original-${index}` : null,
          request: hasRequest ? `request-${index}` : null,
          provider: hasRequest ? "codex" : null,
          session: hasRequest ? "native-session" : null,
          turn: state === "succeeded" ? "turn-1" : null,
          failure: state === "failed" ? "failure" : null,
          created: 300 + index,
          updated: 400 + index,
        });
      }
      const rows = (table: string) =>
        historical!.$client.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
      const before = {
        queue: rows("queued_thread_messages"),
        tasks: rows("queued_task_runs"),
        ledger: db.$client
          .prepare("SELECT * FROM __drizzle_migrations ORDER BY 1")
          .all(),
      };
      expect(historical.$client.pragma("foreign_key_check")).toEqual([]);
      expect(
        historical.$client
          .prepare("DELETE FROM __drizzle_migrations WHERE created_at = ?")
          .run(upgrade.folderMillis).changes,
      ).toBe(1);
      migrate(historical);
      const upgraded = {
        queue: rows("queued_thread_messages"),
        tasks: rows("queued_task_runs"),
        ledger: rows("__drizzle_migrations"),
      };
      const strip = (row: Record<string, unknown>) => {
        const {
          target_kind,
          team_intent_id,
          route_hash,
          team_launch_id,
          team_result_id,
          ...old
        } = row;
        expect(target_kind).toBe("provider");
        expect(team_intent_id).toBeNull();
        if ("route_hash" in row) expect(route_hash).toBeNull();
        if ("team_launch_id" in row) expect(team_launch_id).toBeNull();
        if ("team_result_id" in row) expect(team_result_id).toBeNull();
        return old;
      };
      expect(
        upgraded.queue.map((row) => strip(row as Record<string, unknown>)),
      ).toEqual(before.queue);
      expect(
        upgraded.tasks.map((row) => strip(row as Record<string, unknown>)),
      ).toEqual(before.tasks);
      expect(upgraded.ledger).toEqual(before.ledger);
      migrate(historical);
      expect(rows("queued_thread_messages")).toEqual(upgraded.queue);
      expect(rows("queued_task_runs")).toEqual(upgraded.tasks);
      expect(rows("__drizzle_migrations")).toEqual(upgraded.ledger);
      expect(historical.$client.pragma("foreign_key_check")).toEqual([]);
      historical.$client.close();
      historical = undefined;
      historical = createConnection(path);
      expect(rows("queued_thread_messages")).toEqual(upgraded.queue);
      expect(rows("queued_task_runs")).toEqual(upgraded.tasks);
      expect(historical.$client.pragma("foreign_keys", { simple: true })).toBe(
        1,
      );
      expect(historical.$client.pragma("foreign_key_check")).toEqual([]);
    } finally {
      historical?.$client.close();
      db.$client.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
