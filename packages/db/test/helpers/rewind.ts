import { sql } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import {
  createConnection,
  type DbConnection,
  type DbTransaction,
} from "../../src/index.js";

let beforeChatLaunchSchema: {
  migrationWhen: number;
  tables: Record<string, string>;
  columnAdditions: string[];
} | null = null;

function schemaBeforeChatLaunch() {
  if (beforeChatLaunchSchema !== null) return beforeChatLaunchSchema;
  const migrations = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)),
  });
  const launch = migrations.find((migration) =>
    migration.sql.some((statement) =>
      statement.includes("CREATE TABLE `agent_team_chat_launches`"),
    ),
  );
  if (launch === undefined)
    throw new Error("Team chat launch migration missing");
  const historical = createConnection(":memory:");
  try {
    historical.$client.pragma("foreign_keys = OFF");
    historical.$client.exec(
      "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL)",
    );
    historical.transaction(() => {
      for (const migration of migrations) {
        if (migration.folderMillis >= launch.folderMillis) break;
        for (const statement of migration.sql)
          historical.$client.exec(statement);
      }
    });
    const tables: Record<string, string> = {};
    for (const table of [
      "threads",
      "queued_task_runs",
      "thread_message_mutations",
    ]) {
      const row = historical.$client
        .prepare<[string], { sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .get(table);
      if (row === undefined)
        throw new Error("Historical launch table missing: " + table);
      tables[table] = row.sql;
    }
    beforeChatLaunchSchema = {
      migrationWhen: launch.folderMillis,
      tables,
      columnAdditions: migrations
        .filter((migration) => migration.folderMillis < launch.folderMillis)
        .flatMap((migration) => migration.sql)
        .filter((statement) =>
          statement.trimStart().startsWith("ALTER TABLE "),
        ),
    };
    return beforeChatLaunchSchema;
  } finally {
    historical.$client.close();
  }
}

function restoreTableBeforeChatLaunch(
  db: DbConnection,
  table: string,
  create: string,
): void {
  const columns = db.$client
    .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
    .all();
  const originalNames = new Set(columns.map((column) => column.name));
  const indexes = db.$client
    .prepare<[string], { sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL",
    )
    .all(table);
  db.$client.exec(
    `CREATE TEMP TABLE __before_launch_rewind AS SELECT * FROM ${table}; DROP TABLE ${table}`,
  );
  db.$client.exec(create);
  const historicalColumns = db.$client
    .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
    .all();
  for (const column of historicalColumns) {
    if (!originalNames.has(column.name))
      db.$client.exec(`ALTER TABLE ${table} DROP COLUMN "${column.name}"`);
  }
  const historicalNames = new Set(
    historicalColumns.map((column) => column.name),
  );
  const removed = new Set(
    table === "threads"
      ? ["execution_kind"]
      : table === "queued_task_runs"
        ? ["team_launch_id", "team_result_id"]
        : [
            "reservation_state",
            "reservation_claim_token",
            "reservation_lease_until",
            "reservation_uncertainty",
          ],
  );
  for (const column of columns) {
    if (historicalNames.has(column.name) || removed.has(column.name)) continue;
    const addition = schemaBeforeChatLaunch().columnAdditions.find(
      (statement) =>
        statement
          .trimStart()
          .startsWith("ALTER TABLE `" + table + "` ADD `" + column.name + "`"),
    );
    if (addition === undefined)
      throw new Error(
        "Historical column definition missing: " + table + "." + column.name,
      );
    db.$client.exec(addition);
  }
  const names = columns
    .filter((column) => !removed.has(column.name))
    .map((column) => `"${column.name}"`)
    .join(", ");
  db.$client.exec(
    `INSERT INTO ${table} (${names}) SELECT ${names} FROM __before_launch_rewind; DROP TABLE __before_launch_rewind`,
  );
  for (const index of indexes) db.$client.exec(index.sql);
}

export function dropAgentTeamGraphSchemaInTransaction(tx: DbTransaction): void {
  for (const table of [
    "agent_team_graph_decisions",
    "agent_team_graph_scopes",
  ]) {
    const exists = tx.get(
      sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name=${table}`,
    );
    if (
      exists !== undefined &&
      tx.get(sql`SELECT 1 FROM ${sql.identifier(table)} LIMIT 1`) !== undefined
    )
      throw new Error("Cannot rewind populated graph ownership or decisions");
  }
  dropQuotaAndWebSchemaInTransaction(tx);
  tx.run(sql`DROP TABLE IF EXISTS agent_team_graph_decisions`);
  tx.run(sql`DROP TABLE IF EXISTS agent_team_graph_scopes`);
  tx.run(sql`DROP INDEX IF EXISTS thread_message_mutations_thread_idx`);
}

export function providerAccountBindingHistoricalRow<T>(
  table: string,
  row: Record<string, T>,
): Record<string, T> {
  if (table !== "provider_account_bindings") return row;
  if (
    row.display_name != null ||
    row.removed_at != null ||
    (row.is_default !== undefined && row.is_default !== 0)
  )
    throw new Error(
      "Cannot project populated account registry metadata into a historical binding",
    );
  return Object.fromEntries(
    Object.entries(row).filter(
      ([key]) => !["display_name", "removed_at", "is_default"].includes(key),
    ),
  );
}

export function dropProviderAccountRegistrySchemaInTransaction(
  tx: DbTransaction,
): void {
  const columns = tx.all<{ name: string }>(
    sql`PRAGMA table_info(provider_account_bindings)`,
  );
  if (!columns.some((column) => column.name === "display_name")) return;
  if (
    tx.get(
      sql`SELECT 1 FROM provider_account_bindings WHERE display_name IS NOT NULL OR removed_at IS NOT NULL OR is_default <> 0 LIMIT 1`,
    ) !== undefined
  )
    throw new Error("Cannot rewind populated account registry metadata");
  tx.run(sql`DROP INDEX IF EXISTS provider_account_bindings_default_idx`);
  tx.run(sql`DROP INDEX IF EXISTS provider_account_bindings_registry_idx`);
  tx.run(sql`ALTER TABLE provider_account_bindings DROP COLUMN display_name`);
  tx.run(sql`ALTER TABLE provider_account_bindings DROP COLUMN removed_at`);
  tx.run(sql`ALTER TABLE provider_account_bindings DROP COLUMN is_default`);
}

export function dropHostCredentialEnrollmentInTransaction(
  tx: DbTransaction,
): void {
  const columns = tx.all<{ name: string }>(
    sql`PRAGMA table_info(host_daemon_sessions)`,
  );
  if (!columns.some((column) => column.name === "credential_enrollment_id"))
    return;
  if (
    tx.get(
      sql`SELECT 1 FROM host_daemon_sessions WHERE credential_enrollment_id IS NOT NULL LIMIT 1`,
    ) !== undefined
  )
    throw new Error("Cannot rewind enrolled host daemon sessions");
  tx.run(
    sql`ALTER TABLE host_daemon_sessions DROP COLUMN credential_enrollment_id`,
  );
}

export function dropAgentTeamChatLaunchSchema(db: DbConnection): void {
  const authTable = db.$client
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='provider_account_profile_auth_runs'",
    )
    .get();
  if (
    authTable !== undefined &&
    db.$client
      .prepare("SELECT 1 FROM provider_account_profile_auth_runs LIMIT 1")
      .get() !== undefined
  )
    throw new Error(
      "Cannot rewind populated provider profile authentication runs",
    );
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(threads)")
    .all();
  if (!columns.some((column) => column.name === "execution_kind")) return;
  if (db.$client.inTransaction)
    throw new Error(
      "Rewind launch schema before beginning the historical fixture transaction",
    );
  if (
    db.$client
      .prepare(
        "SELECT 1 FROM threads WHERE execution_kind <> 'provider' LIMIT 1",
      )
      .get() ||
    db.$client.prepare("SELECT 1 FROM agent_team_chat_launches LIMIT 1").get()
  )
    throw new Error("Cannot rewind populated team chat launches");
  const mutationColumns = db.$client
    .prepare<[], { name: string }>(
      "PRAGMA table_info(thread_message_mutations)",
    )
    .all();
  if (
    mutationColumns.some((column) => column.name === "reservation_state") &&
    db.$client
      .prepare(
        "SELECT 1 FROM thread_message_mutations WHERE reservation_state IS NOT NULL OR reservation_claim_token IS NOT NULL OR reservation_lease_until IS NOT NULL OR reservation_uncertainty IS NOT NULL LIMIT 1",
      )
      .get()
  )
    throw new Error("Cannot rewind provider mutation reservations");
  const historical = schemaBeforeChatLaunch();
  const foreignKeys = db.$client.pragma("foreign_keys", { simple: true });
  db.$client.pragma("foreign_keys = OFF");
  try {
    db.transaction(
      (tx) => {
        dropProviderAccountRegistrySchemaInTransaction(tx);
        dropHostCredentialEnrollmentInTransaction(tx);
        dropAgentTeamGraphSchemaInTransaction(tx);
        db.$client.exec(
          "DROP TABLE IF EXISTS provider_account_profile_auth_runs",
        );
        db.$client.exec(
          "DROP TABLE IF EXISTS provider_account_profile_revocations",
        );
        restoreTableBeforeChatLaunch(
          db,
          "queued_task_runs",
          historical.tables.queued_task_runs!,
        );
        db.$client.exec(
          "DROP TABLE IF EXISTS agent_team_chat_launch_members; DROP TABLE IF EXISTS agent_team_chat_launches",
        );
        restoreTableBeforeChatLaunch(
          db,
          "thread_message_mutations",
          historical.tables.thread_message_mutations!,
        );
        restoreTableBeforeChatLaunch(db, "threads", historical.tables.threads!);
        db.$client
          .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
          .run(historical.migrationWhen);
      },
      { behavior: "immediate" },
    );
  } finally {
    db.$client.pragma(`foreign_keys = ${foreignKeys === 1 ? "ON" : "OFF"}`);
  }
}

export function dropTeamChatQueueTargetSchema(db: DbConnection): void {
  dropAgentTeamChatLaunchSchema(db);
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(queued_thread_messages)")
    .all();
  if (!columns.some((column) => column.name === "target_kind")) return;
  if (
    db.$client
      .prepare(
        "SELECT 1 FROM queued_thread_messages WHERE target_kind <> 'provider' LIMIT 1",
      )
      .get()
  )
    throw new Error("Cannot rewind team-targeted queue rows");
  const migrations = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)),
  });
  const initial = migrations.find((migration) =>
    migration.sql.some((statement) =>
      statement.includes("CREATE TABLE `__new_queued_thread_messages`"),
    ),
  );
  const upgrade = migrations.find((migration) =>
    migration.sql.some((statement) =>
      statement.includes("CREATE TABLE `__new_queued_task_runs`"),
    ),
  );
  if (!initial || !upgrade) throw new Error("Queue migrations missing");
  const create = initial.sql.find((statement) =>
    statement.includes("CREATE TABLE `__new_queued_thread_messages`"),
  );
  if (!create) throw new Error("Historical queue schema missing");
  const indexes = db.$client
    .prepare<[], { sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'queued_thread_messages' AND sql IS NOT NULL",
    )
    .all();
  db.$client.exec(
    "CREATE TEMP TABLE __queue_before_rewind AS SELECT * FROM queued_thread_messages; DROP TABLE queued_thread_messages",
  );
  db.$client.exec(
    create.replaceAll("__new_queued_thread_messages", "queued_thread_messages"),
  );
  for (const migration of migrations.filter(
    (entry) =>
      entry.folderMillis > initial.folderMillis &&
      entry.folderMillis < upgrade.folderMillis,
  )) {
    for (const statement of migration.sql) {
      if (
        statement
          .trimStart()
          .startsWith("ALTER TABLE `queued_thread_messages` ADD ")
      )
        db.$client.exec(statement);
    }
  }
  const historicalColumns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(queued_thread_messages)")
    .all();
  const originalNames = new Set(columns.map((column) => column.name));
  for (const column of historicalColumns) {
    if (!originalNames.has(column.name)) {
      db.$client.exec(
        `ALTER TABLE queued_thread_messages DROP COLUMN "${column.name}"`,
      );
    }
  }
  const names = historicalColumns
    .filter((column) => originalNames.has(column.name))
    .map((column) => `"${column.name}"`)
    .join(", ");
  db.$client.exec(
    `INSERT INTO queued_thread_messages (${names}) SELECT ${names} FROM __queue_before_rewind; DROP TABLE __queue_before_rewind`,
  );
  for (const index of indexes) db.$client.exec(index.sql);
}

export function dropAgentTeamChatSchema(db: DbConnection): void {
  dropAgentTeamChatLaunchSchema(db);
  db.$client.exec(
    "DROP TABLE IF EXISTS thread_message_mutations; DROP TABLE IF EXISTS agent_team_chat_source_attachment_refs; DROP TABLE IF EXISTS agent_team_chat_intents",
  );
}

export function dropProviderAccountBindingSchema(db: DbConnection): void {
  dropAgentTeamChatSchema(db);
  db.$client.exec(
    "DROP TABLE IF EXISTS thread_provider_account_bindings; DROP TABLE IF EXISTS provider_account_bindings",
  );
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(agent_team_requests)")
    .all();
  if (columns.some((column) => column.name === "role_account_bindings"))
    db.$client.exec(
      "ALTER TABLE agent_team_requests DROP COLUMN role_account_bindings",
    );
}

export function dropAgentTeamTables(db: DbConnection): void {
  dropProviderAccountBindingSchema(db);
  db.$client.exec("DROP TABLE IF EXISTS agent_team_origin_deliveries");
  db.$client.exec("DROP TABLE IF EXISTS agent_team_task_cancellations");
  db.$client.exec("DROP TABLE IF EXISTS agent_team_task_results");
  db.$client.exec("DROP TABLE IF EXISTS agent_team_managed_inputs");
  db.$client.exec(
    "DROP TABLE IF EXISTS agent_team_task_executions; DROP TABLE IF EXISTS agent_team_tasks; DROP TABLE IF EXISTS agent_team_requests; DROP TABLE IF EXISTS project_agent_team_bindings; DROP TABLE IF EXISTS agent_teams",
  );
}

export function dropProviderProvenanceColumns(db: DbConnection): void {
  dropQueuedTaskDependencies(db);
  db.$client.exec("DROP TABLE IF EXISTS thread_provider_transitions");
  for (const { table, column } of [
    { table: "queued_thread_messages", column: "provider_switch_policy" },
    { table: "queued_thread_messages", column: "provider_switch_operation_id" },
    { table: "queued_thread_messages", column: "provider_id" },
    { table: "queued_thread_messages", column: "provider_session_id" },
    { table: "events", column: "provider_session_id" },
    { table: "threads", column: "provider_session_id" },
    { table: "events", column: "provider_id" },
  ]) {
    const columns = db.$client
      .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
      .all();
    if (columns.some((entry) => entry.name === column)) {
      db.$client.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    }
  }
}

export function dropPluginEnabledFollowsDefaultColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(plugins)")
    .all();
  if (columns.some((column) => column.name === "enabled_follows_default")) {
    db.$client.exec("ALTER TABLE plugins DROP COLUMN enabled_follows_default");
  }
}

export function rewindThreadPruningWork(db: DbConnection): void {
  db.$client.exec(`
    DROP TABLE IF EXISTS thread_pruning_work;
    DELETE FROM __drizzle_migrations WHERE created_at >= 1791399370294;
  `);
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(thread_pruning_cursors)")
    .all();
  if (columns.some((column) => column.name === "work_revision"))
    db.$client.exec(
      "ALTER TABLE thread_pruning_cursors DROP COLUMN work_revision",
    );
}

export function dropIdleLifecycleIndexes(db: DbConnection): void {
  for (const name of [
    "hosts_pending_provider_idx",
    "threads_deleted_cleanup_idx",
  ]) {
    db.$client.exec(`DROP INDEX IF EXISTS ${name}`);
  }
}

export function dropQueuedMessageEditHeldUntilColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(queued_thread_messages)")
    .all();
  if (columns.some((column) => column.name === "edit_held_until")) {
    db.$client.exec(
      "ALTER TABLE queued_thread_messages DROP COLUMN edit_held_until",
    );
  }
}

export function dropMarketplaceSourceGitSubdirectoryColumn(
  db: DbConnection,
): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(plugin_marketplaces)")
    .all();
  if (columns.some((column) => column.name === "source_git_subdirectory")) {
    db.$client.exec(
      "ALTER TABLE plugin_marketplaces DROP COLUMN source_git_subdirectory",
    );
  }
}

export function dropThreadParentNotificationsColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(threads)")
    .all();
  if (columns.some((column) => column.name === "parent_notifications")) {
    db.$client.exec("ALTER TABLE threads DROP COLUMN parent_notifications");
  }
}

export const QUEUED_MESSAGE_STATE_MIGRATION_WHEN = 1792010323040;

interface QueuedTableColumn {
  dflt_value: string | null;
  name: string;
  notnull: number;
  pk: number;
  type: string;
}

export function rewindQueuedMessageStateMigration(db: DbConnection): void {
  dropTeamChatQueueTargetSchema(db);
  const columns = db.$client
    .prepare<[], QueuedTableColumn>("PRAGMA table_info(queued_thread_messages)")
    .all();
  if (!columns.some((column) => column.name === "state")) return;
  const keptColumns = columns.filter((column) => column.name !== "state");
  const definitions = keptColumns
    .map((column) =>
      [
        `"${column.name}" ${column.type}`,
        column.pk ? "PRIMARY KEY" : "",
        column.notnull ? "NOT NULL" : "",
        column.dflt_value === null ? "" : `DEFAULT ${column.dflt_value}`,
        column.name === "thread_id"
          ? "REFERENCES threads(id) ON DELETE cascade"
          : "",
      ]
        .filter((part) => part !== "")
        .join(" "),
    )
    .join(",\n      ");
  const names = keptColumns.map((column) => `"${column.name}"`).join(", ");
  db.$client.exec(`
    CREATE TABLE __rewound_queued_thread_messages (
      ${definitions}
    );
    INSERT INTO __rewound_queued_thread_messages (${names})
      SELECT ${names} FROM queued_thread_messages;
    DROP TABLE queued_thread_messages;
    ALTER TABLE __rewound_queued_thread_messages RENAME TO queued_thread_messages;
    CREATE INDEX queued_thread_messages_thread_created_idx ON queued_thread_messages (thread_id, created_at, id);
    CREATE INDEX queued_thread_messages_thread_sort_idx ON queued_thread_messages (thread_id, sort_key, id);
    CREATE INDEX queued_thread_messages_due_idx ON queued_thread_messages (send_at, id) WHERE send_at IS NOT NULL AND claimed_at IS NULL AND claim_token IS NULL;
    CREATE INDEX queued_thread_messages_wait_holder_idx ON queued_thread_messages (wait_holder, id) WHERE wait_holder IS NOT NULL;
    DELETE FROM __drizzle_migrations WHERE created_at >= ${QUEUED_MESSAGE_STATE_MIGRATION_WHEN};
  `);
}

export function dropQueuedMessageDeliveryColumns(db: DbConnection): void {
  dropTeamChatQueueTargetSchema(db);
  db.$client.exec("DROP INDEX IF EXISTS queued_thread_messages_coalesce_idx");
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(queued_thread_messages)")
    .all();
  for (const name of ["coalesce_state", "coalesce_key", "delivery_mode"]) {
    if (columns.some((column) => column.name === name)) {
      db.$client.exec(`ALTER TABLE queued_thread_messages DROP COLUMN ${name}`);
    }
  }
}

export function dropThreadStatusChangedAtColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(threads)")
    .all();
  if (columns.some((column) => column.name === "status_changed_at")) {
    db.$client.exec("ALTER TABLE threads DROP COLUMN status_changed_at");
  }
}

export function dropThreadRunStateTables(db: DbConnection): void {
  db.$client.exec(
    "DROP TABLE IF EXISTS thread_turn_requests; DROP TABLE IF EXISTS thread_run_states;",
  );
}

export function dropPluginFailureLabelColumns(db: DbConnection): void {
  for (const [table, column] of [
    ["plugins", "last_failure_label"],
    ["plugin_state_snapshots", "rollback_candidate_label"],
  ] as const) {
    const columns = db.$client
      .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
      .all();
    if (columns.some((existing) => existing.name === column)) {
      db.$client.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    }
  }
}

export function rewindMachineTeardownRecoveryColumns(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(hosts)")
    .all();
  const names = new Set(columns.map((existing) => existing.name));
  if (names.has("teardown_blocked_by_environment_id")) {
    db.$client.exec(
      "ALTER TABLE hosts DROP COLUMN teardown_blocked_by_environment_id",
    );
  }
  if (names.has("remove_retry_at") && !names.has("suspend_retry_at")) {
    db.$client.exec("ALTER TABLE hosts ADD COLUMN suspend_retry_at integer");
  }
}

export function dropPluginMarketplaceEnabledColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(plugin_marketplaces)")
    .all();
  if (columns.some((column) => column.name === "enabled")) {
    db.$client.exec("ALTER TABLE plugin_marketplaces DROP COLUMN enabled");
  }
}

const QUEUED_MESSAGE_RECHECK_AT_MIGRATION_TIMESTAMP = 1795210022396;

export function rewindQueuedMessageRecheckAtMigration(db: DbConnection): void {
  db.$client
    .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
    .run(QUEUED_MESSAGE_RECHECK_AT_MIGRATION_TIMESTAMP);
  dropThreadSearchOrderIndex(db);
  dropProviderProvenanceColumns(db);
  dropForkHistoryCopyIndex(db);
  dropQueuedMessageRecheckAtColumn(db);
}

export function dropQueuedMessageRecheckAtColumn(db: DbConnection): void {
  db.$client.exec("DROP INDEX IF EXISTS queued_thread_messages_recheck_idx");
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(queued_thread_messages)")
    .all();
  if (columns.some((column) => column.name === "recheck_at")) {
    db.$client.exec(
      "ALTER TABLE queued_thread_messages DROP COLUMN recheck_at",
    );
  }
}

export function dropForkHistoryCopyIndex(db: DbConnection): void {
  db.$client.exec("DROP INDEX IF EXISTS threads_fork_history_copy_idx");
}

export function dropEnvironmentHoldColumns(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(environments)")
    .all();
  for (const name of ["held_by", "create_pending"])
    if (columns.some((existing) => existing.name === name))
      db.$client.exec(`ALTER TABLE environments DROP COLUMN ${name}`);
}

export function dropThreadSearchOrderIndex(db: DbConnection): void {
  db.$client.exec("DROP INDEX IF EXISTS `threads_search_order_idx`");
}

export function restoreDiffViewedFilesTable(db: DbConnection): void {
  db.$client.exec(`
    CREATE TABLE IF NOT EXISTS diff_viewed_files (
      environment_id text NOT NULL,
      target_key text NOT NULL,
      path text NOT NULL,
      revision text NOT NULL,
      updated_at integer NOT NULL,
      PRIMARY KEY(environment_id, target_key, path),
      FOREIGN KEY (environment_id) REFERENCES environments(id) ON UPDATE no action ON DELETE cascade
    )
  `);
}

export function dropQueuedTaskDependencies(db: DbConnection): void {
  dropTeamChatQueueTargetSchema(db);
  dropAgentTeamTables(db);
  db.$client.exec("DROP TABLE IF EXISTS thread_run_dispatches");
  db.$client.exec(
    "DROP INDEX IF EXISTS events_thread_type_provider_session_sequence_idx",
  );
  db.$client.exec("DROP TABLE IF EXISTS queued_task_runs");
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(queued_thread_messages)")
    .all();
  if (columns.some((column) => column.name === "client_language"))
    db.$client.exec(
      "ALTER TABLE queued_thread_messages DROP COLUMN client_language",
    );
  if (columns.some((column) => column.name === "depends_on_queued_message_ids"))
    db.$client.exec(
      "ALTER TABLE queued_thread_messages DROP COLUMN depends_on_queued_message_ids",
    );
}

const historicalOrdinaryTables = new Map<number, Set<string>>();
export function ordinaryTablesAtMigration(db: DbConnection, lastIndex: number) {
  let names = historicalOrdinaryTables.get(lastIndex);
  if (!names) {
    const historical = createConnection(":memory:");
    try {
      historical.$client.pragma("foreign_keys = OFF");
      historical.$client.exec(
        "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL)",
      );
      const migrations = readMigrationFiles({
        migrationsFolder: fileURLToPath(
          new URL("../../drizzle", import.meta.url),
        ),
      });
      historical.transaction(() => {
        for (const migration of migrations.slice(0, lastIndex + 1))
          for (const statement of migration.sql)
            historical.$client.exec(statement);
      });
      names = new Set(
        historical.$client
          .prepare<[], { name: string }>(
            "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' AND name<>'__drizzle_migrations'",
          )
          .all()
          .map((row) => row.name),
      );
      historicalOrdinaryTables.set(lastIndex, names);
    } finally {
      historical.$client.close();
    }
  }
  const current = db.$client
    .prepare<[], { name: string }>(
      "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' AND name<>'__drizzle_migrations' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  for (const name of current)
    if (
      !names.has(name) &&
      db.$client
        .prepare('SELECT 1 FROM "' + name.replaceAll('"', '""') + '" LIMIT 1')
        .get() !== undefined
    )
      throw new Error(
        "Cannot omit populated later table from historical fixture: " + name,
      );
  return current.filter((name) => names.has(name));
}
export function dropQuotaAndWebSchemaInTransaction(tx: DbTransaction) {
  const tables = [
    "codex_queue_accounts",
    "codex_pending_profile_names",
    "quota_reset_client_requests",
    "quota_reset_dispatches",
    "quota_auto_policies",
    "quota_reset_audit",
    "quota_reset_operations",
    "quota_reset_epochs",
    "web_connection_profiles",
  ];
  for (const table of tables) {
    const exists = tx.get(
      sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name=${table}`,
    );
    if (
      exists !== undefined &&
      tx.get(sql`SELECT 1 FROM ${sql.identifier(table)} LIMIT 1`) !== undefined
    )
      throw new Error("Cannot rewind populated later schema");
  }
  for (const table of tables)
    tx.run(sql`DROP TABLE IF EXISTS ${sql.identifier(table)}`);
  for (const name of ["auto_strategy", "auto_task_class"]) {
    if (
      !tx.get(
        sql`SELECT 1 FROM pragma_table_info('queued_thread_messages') WHERE name=${name}`,
      )
    )
      continue;
    if (
      tx.get(
        sql`SELECT 1 FROM queued_thread_messages WHERE ${sql.identifier(name)} IS NOT NULL LIMIT 1`,
      )
    )
      throw Error("Cannot rewind populated queue assignments");
    tx.run(
      sql`ALTER TABLE queued_thread_messages DROP COLUMN ${sql.identifier(name)}`,
    );
  }
}
