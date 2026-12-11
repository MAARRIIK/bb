import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate as drizzleMigrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createConnection, migrate } from "../src/index.js";
import { parseAgentTeamFanoutScopeState } from "../src/data/agent-team-controller-fanout-state.js";

describe("agent team stop and close migration conformance", () => {
  it("upgrades populated pre-0198 data through 0201 preserving scope/decision references and owner JSON writes", () => {
    const directory = mkdtempSync(join(tmpdir(), "bb-agent-team-stop-migration-"));
    const historical = join(directory, "historical");
    const path = join(directory, "db.sqlite");
    const current = fileURLToPath(new URL("../drizzle", import.meta.url));
    const journal = JSON.parse(readFileSync(join(current, "meta/_journal.json"), "utf8")) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    const legacyEntries = journal.entries.filter((entry) => entry.idx <= 197);
    try {
      mkdirSync(join(historical, "meta"), { recursive: true });
      for (const entry of legacyEntries)
        copyFileSync(join(current, entry.tag + ".sql"), join(historical, entry.tag + ".sql"));
      writeFileSync(join(historical, "meta/_journal.json"), JSON.stringify({
        version: "7",
        dialect: "sqlite",
        entries: legacyEntries,
      }));

      const legacy = createConnection(path);
      let threadId: string;
      let legacyScope: unknown;
      let legacyDecision: unknown;
      try {
        legacy.$client.exec(
          "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL)",
        );
        legacy.$client.pragma("foreign_keys = OFF");
        drizzleMigrate(legacy, { migrationsFolder: historical });
        legacy.$client.pragma("foreign_keys = ON");
        legacy.$client.prepare(
          "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
        ).run("legacy-project", "Legacy project", 1, 1);
        threadId = "legacy-stop-thread";
        legacy.$client.prepare(
          "INSERT INTO threads (id, project_id, provider_id, status, latest_attention_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).run(threadId, "legacy-project", "codex", "idle", 1, 1, 1);
        legacy.$client.prepare(
          "INSERT INTO agent_teams (id, project_id, revision, name, definition, archived_at, created_at, updated_at) VALUES (?, ?, 1, ?, ?, NULL, 1, 1)",
        ).run("legacy-team", "legacy-project", "Legacy team", "{}");
        legacy.$client.prepare(
          "INSERT INTO agent_team_requests (id, project_id, team_id, origin_thread_id, origin_environment_id, origin_host_id, origin_request_id, idempotency_key, input, source_input, execution_hash, permission_ceiling, payload_hash, role_account_bindings, snapshot, status, generation, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, NULL, NULL, NULL, ?, NULL, ?, 'accepted', 0, 1, 1)",
        ).run(
          "legacy-request",
          "legacy-project",
          "legacy-team",
          threadId,
          "legacy-origin-request",
          "legacy-idempotency",
          "{}",
          "a".repeat(64),
          "{}",
        );
        legacy.$client.prepare(
          "INSERT INTO agent_team_tasks (id, request_id, parent_task_id, role_id, delegation_key, prompt, depth, permission_ceiling, status, generation, result, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, 0, 'auto', 'accepted', 0, NULL, 1, 1)",
        ).run("legacy-owner-task", "legacy-request", "legacy-role", "legacy-root", "Legacy prompt");
        legacy.$client.prepare(
          "INSERT INTO agent_team_graph_scopes (id, request_id, request_generation, owner_task_id, owner_generation, parent_scope_id, control_thread_id, origin_environment_id, origin_host_id, graph_version, compiler_version, compiled_plan_hash, fanout_state, current_control_input_id, definition_hash, graph_hash, owner_role_hash, phase, wait_epoch, cancel_epoch, transition_count, control_turn_count, deadline_at, closed_at, created_at, updated_at) VALUES (?, ?, 0, ?, 0, NULL, ?, ?, ?, 2, 'controller-sequential-v1', ?, NULL, NULL, ?, ?, ?, 'active', 0, 0, 0, 0, 100, NULL, 1, 1)",
        ).run(
          "legacy-scope",
          "legacy-request",
          "legacy-owner-task",
          threadId,
          "legacy-environment",
          "legacy-host",
          "b".repeat(64),
          "c".repeat(64),
          "d".repeat(64),
          "e".repeat(64),
        );
        legacyScope = legacy.$client.prepare(
          "SELECT id, request_id, owner_task_id, graph_hash, phase, fanout_state FROM agent_team_graph_scopes WHERE id = ?",
        ).get("legacy-scope");
        legacy.$client.prepare(
          "INSERT INTO agent_team_graph_decisions (id, scope_id, decision_key, kind, target_kind, state, capacity_state, request_generation, owner_generation, wait_epoch, cancel_epoch, graph_hash, source_hash, target_node_id, target_role_id, target_role_hash, target_task_id, target_task_generation, target_thread_id, input, payload_hash, created_at, updated_at) VALUES (?, ?, ?, 'bootstrap', 'control', 'reserved', 'dormant', 0, 0, 0, 0, ?, ?, ?, ?, ?, ?, 0, ?, '[]', ?, 1, 1)",
        ).run("legacy-decision", "legacy-scope", "legacy-bootstrap", "d".repeat(64), "e".repeat(64),
          "legacy-controller", "legacy-role", "a".repeat(64), "legacy-owner-task", threadId, "f".repeat(64));
        legacyDecision = legacy.$client.prepare("SELECT * FROM agent_team_graph_decisions WHERE id = ?").get("legacy-decision");
        legacy.$client.prepare(
          "INSERT INTO thread_run_states (thread_id, held_turn_id, held_turn_status, stop_reason, stop_requested_at, stop_sent_at, stop_acked_at, updated_at) VALUES (?, NULL, NULL, 'interrupted', 10, NULL, NULL, 10)",
        ).run(threadId);
        expect(legacy.$client.prepare(
          "SELECT thread_id, stop_reason, stop_requested_at, updated_at FROM thread_run_states WHERE thread_id = ?",
        ).get(threadId)).toEqual({
          thread_id: threadId,
          stop_reason: "interrupted",
          stop_requested_at: 10,
          updated_at: 10,
        });
      } finally {
        legacy.$client.close();
      }

      const upgraded = createConnection(path);
      try {
        migrate(upgraded);
        expect(upgraded.$client.prepare("SELECT workspace_snapshot, payload_hash FROM agent_team_requests WHERE id = ?")
          .get("legacy-request")).toEqual({ workspace_snapshot: null, payload_hash: "a".repeat(64) });
        expect(upgraded.$client.prepare(
          "SELECT thread_id, stop_reason, stop_requested_at, stop_owner, updated_at FROM thread_run_states WHERE thread_id = ?",
        ).get(threadId)).toEqual({
          thread_id: threadId,
          stop_reason: "interrupted",
          stop_requested_at: 10,
          stop_owner: null,
          updated_at: 10,
        });
        expect(upgraded.$client.pragma("foreign_key_check")).toEqual([]);
        expect(upgraded.$client.prepare(
          "SELECT id, request_id, owner_task_id, graph_hash, phase, fanout_state FROM agent_team_graph_scopes WHERE id = ?",
        ).get("legacy-scope")).toEqual(legacyScope);
        expect(upgraded.$client.prepare("SELECT * FROM agent_team_graph_decisions WHERE id = ?").get("legacy-decision")).toEqual(legacyDecision);
        expect(upgraded.$client.prepare("SELECT region_state FROM agent_team_graph_scopes WHERE id = ?").get("legacy-scope"))
          .toEqual({ region_state: null });
        const ownerWrite = upgraded.$client.prepare(
          "UPDATE thread_run_states SET stop_owner = ? WHERE thread_id = ?",
        );
        const ordinary = JSON.stringify({ version: 1, operationId: "op-a", purpose: "ordinary" });
        ownerWrite.run(ordinary, threadId);
        expect(() => ownerWrite.run("null", threadId)).toThrow();
        expect(upgraded.$client.prepare(
          "SELECT stop_owner FROM thread_run_states WHERE thread_id = ?",
        ).get(threadId)).toEqual({ stop_owner: ordinary });
        expect(() => ownerWrite.run("{}", threadId)).toThrow();
        expect(() => ownerWrite.run('{"version":1,"version":1,"operationId":"op-a","purpose":"ordinary"}', threadId)).toThrow();
        expect(() => ownerWrite.run(JSON.stringify({
          version: 1,
          operationId: "é".repeat(129),
          purpose: "ordinary",
        }), threadId)).toThrow();
        const byteBounded = JSON.stringify({
          version: 1,
          operationId: "é".repeat(128),
          purpose: "ordinary",
        });
        ownerWrite.run(byteBounded, threadId);
        expect(() => ownerWrite.run(JSON.stringify({
          version: 1,
          operationId: "op-a",
          purpose: "ordinary",
          extra: true,
        }), threadId)).toThrow();
        const branchOwner = JSON.stringify({
          version: 1,
          operationId: "op-branch",
          purpose: "graph-branch-review",
          branchOwnerHash: "a".repeat(64),
        });
        ownerWrite.run(branchOwner, threadId);
        const scopeId = "legacy-close-scope";
        const closeThreadId = "legacy-close-thread";
        upgraded.$client.prepare(
          "INSERT INTO threads (id, project_id, provider_id, status, latest_attention_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).run(closeThreadId, "legacy-project", "codex", "idle", 10, 10, 10);
        const failureCause = {
          version: 1,
          reason: "branch-cancelled",
          sourceDecisionId: "close-decision",
          sourceInputId: null,
          sourceProofHash: "b".repeat(64),
          branchRootDecisionId: null,
          scopeCancelEpoch: 0,
          branchEpoch: null,
          decidedAt: 10,
        } as const;
        const closeState = {
          version: 1,
          revision: 0,
          nextReadyOrdinal: 1,
          forkReviewDecisionId: null,
          fairness: { lastAdmitted: null, controlPreferenceUsed: false },
          aggregateFailure: failureCause,
          closeWorkIntent: {
            version: 1,
            kind: "branch-failed",
            operationId: "close-op",
            cause: failureCause,
            chiefLeaseProofHash: "b".repeat(64),
            requestedAt: 10,
            scopeFence: {
              oldRequestGeneration: 0,
              newRequestGeneration: 1,
              oldOwnerGeneration: 0,
              newOwnerGeneration: 1,
              oldScopeCancelEpoch: 0,
              newScopeCancelEpoch: 1,
            },
          },
          tokens: [],
        };
        const scopeInsert = upgraded.$client.prepare(
          "INSERT INTO agent_team_graph_scopes (id, request_id, request_generation, owner_task_id, owner_generation, parent_scope_id, control_thread_id, origin_environment_id, origin_host_id, graph_version, compiler_version, compiled_plan_hash, fanout_state, current_control_input_id, definition_hash, graph_hash, owner_role_hash, phase, wait_epoch, cancel_epoch, transition_count, control_turn_count, deadline_at, closed_at, created_at, updated_at) VALUES (?, ?, 1, ?, 1, NULL, ?, ?, ?, 2, 'controller-fanout-v1', ?, ?, NULL, ?, ?, ?, 'closed', 0, 1, 0, 0, 20, 10, 1, 10)",
        );
        expect(parseAgentTeamFanoutScopeState(closeState, "controller-fanout-v1")).toEqual(closeState);
        scopeInsert.run(
          scopeId,
          "legacy-request",
          "legacy-owner-task",
          closeThreadId,
          "legacy-environment",
          "legacy-host",
          "c".repeat(64),
          JSON.stringify(closeState),
          "d".repeat(64),
          "e".repeat(64),
          "f".repeat(64),
        );
        expect(upgraded.$client.pragma("foreign_keys")).toEqual([{ foreign_keys: 1 }]);
        const closeWrite = upgraded.$client.prepare(
          "UPDATE agent_team_graph_scopes SET fanout_state = ? WHERE id = ?",
        );
        const priorCloseState = JSON.stringify(closeState);
        const branchFailed = upgraded.$client.transaction((fanoutState: string) => {
          closeWrite.run(fanoutState, scopeId);
        });
        branchFailed(priorCloseState);
        const closeJson = JSON.parse(priorCloseState);
        closeJson.closeWorkIntent.extra = true;
        const extraCloseKey = JSON.stringify(closeJson);
        const missingCloseKey = JSON.stringify({
          ...closeState,
          closeWorkIntent: {
            version: 1,
            kind: "branch-failed",
            operationId: "close-op",
            cause: failureCause,
            chiefLeaseProofHash: "b".repeat(64),
            scopeFence: {
              oldRequestGeneration: 0,
              newRequestGeneration: 1,
              oldOwnerGeneration: 0,
              newOwnerGeneration: 1,
              oldScopeCancelEpoch: 0,
              newScopeCancelEpoch: 1,
            },
          },
        });
        for (const invalid of ["{", missingCloseKey, extraCloseKey]) {
          expect(() => branchFailed(invalid)).toThrow();
          expect(upgraded.$client.prepare(
            "SELECT fanout_state FROM agent_team_graph_scopes WHERE id = ?",
          ).get(scopeId)).toEqual({ fanout_state: priorCloseState });
        }
        upgraded.$client.prepare(
          "DELETE FROM agent_team_graph_scopes WHERE id = ?",
        ).run(scopeId);
        const beforeReplay = upgraded.$client.prepare(
          "SELECT thread_id, stop_owner, updated_at FROM thread_run_states WHERE thread_id = ?",
        ).get(threadId);
        migrate(upgraded);
        expect(upgraded.$client.prepare(
          "SELECT thread_id, stop_owner, updated_at FROM thread_run_states WHERE thread_id = ?",
        ).get(threadId)).toEqual(beforeReplay);
        expect(upgraded.$client.pragma("foreign_key_check")).toEqual([]);
        expect(upgraded.$client.prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'agent_team_graph_scopes'",
        ).get()).toEqual({ count: 1 });
      } finally {
        upgraded.$client.close();
      }

      const reopened = createConnection(path);
      try {
        migrate(reopened);
        expect(reopened.$client.prepare(
          "SELECT thread_id, stop_owner FROM thread_run_states WHERE thread_id = ?",
        ).get(threadId)).toEqual({ thread_id: threadId, stop_owner: JSON.stringify({
          version: 1,
          operationId: "op-branch",
          purpose: "graph-branch-review",
          branchOwnerHash: "a".repeat(64),
        }) });
        expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
      } finally {
        reopened.$client.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
