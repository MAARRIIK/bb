import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterEach, expect, it } from "vitest";
import {
  claimProviderAccountProfileAuthCaptureInTransaction,
  createConnection,
  failProviderAccountProfileAuthBeforeDispatchInTransaction,
  getProviderAccountProfileAuthRun,
  hostDaemonSessions,
  migrate,
  providerAccountProfileAuthKeeperMetadata,
  providerAccountProfileAuthRunRef,
  type DbConnection,
} from "../src/index.js";

const opened: DbConnection[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
});

it("preserves populated 194 auth history through keeper migration and the current tail without inventing authority", () => {
  const db = createConnection(":memory:");
  opened.push(db);
  const migrations = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
  });
  const keeperMigration = migrations.find(
    (migration) =>
      migration.hash ===
      "3d7d1f309bc5dbdff3e3b2ff7fcd87a4e990ed493cb5066906aa8a739a1cba14",
  );
  if (
    keeperMigration === undefined ||
    !keeperMigration.sql.some((statement) =>
      statement.includes("keeper_attempt_pin"),
    )
  )
    throw new Error("Frozen keeper migration195 missing or changed");
  const pendingTail = migrations.filter(
    (migration) => migration.folderMillis >= keeperMigration.folderMillis,
  ).length;
  db.$client.pragma("foreign_keys = OFF");
  db.$client.exec(
    "CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL); CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC)",
  );
  db.transaction(() => {
    for (const migration of migrations) {
      if (migration.folderMillis === keeperMigration.folderMillis) break;
      for (const statement of migration.sql) db.$client.exec(statement);
      db.$client
        .prepare(
          "INSERT INTO __drizzle_migrations(hash,created_at) VALUES (?,?)",
        )
        .run(migration.hash, migration.folderMillis);
    }
  });
  db.$client.pragma("foreign_keys = ON");
  const now = Date.now() - 10_000;
  const epoch = "11111111-1111-4111-8111-111111111111";
  db.$client
    .prepare(
      "INSERT INTO hosts(id,name,type,created_at,updated_at) VALUES (?,?,?,?,?)",
    )
    .run("old-host", "old-host", "persistent", now, now);
  db.$client
    .prepare(
      "INSERT INTO host_daemon_sessions(id,host_id,instance_id,host_name,data_dir,protocol_version,heartbeat_interval_ms,lease_timeout_ms,status,lease_expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      "old-session",
      "old-host",
      "22222222-2222-4222-8222-222222222222",
      "old-host",
      "/tmp/auth-keeper-migration",
      292,
      1000,
      60_000,
      "active",
      now + 600_000,
      now,
      now,
    );
  const insert = db.$client.prepare(
    "INSERT INTO provider_account_profile_auth_runs(run_id,host_id,provider_id,profile_id,project_id,environment_id,client_request_id,request_hash,generation,host_session_id,owner_server_epoch,phase,deadline_at,created_at,updated_at,bridge_epoch,profile_fingerprint,dispatch_claimed_at,quiescent_at,finished_at,released_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const originalProfile = "profile_33333333-3333-4333-8333-333333333333";
  insert.run(
    "old-released",
    "old-host",
    "codex",
    originalProfile,
    "project",
    "environment",
    "old-one",
    "a".repeat(64),
    1,
    "old-session",
    epoch,
    "failed",
    now + 60_000,
    now,
    now + 1,
    null,
    null,
    null,
    now + 1,
    now + 1,
    now + 1,
  );
  insert.run(
    "old-active",
    "old-host",
    "codex",
    originalProfile,
    "project",
    "environment",
    "old-two",
    "b".repeat(64),
    2,
    "old-session",
    epoch,
    "preparing",
    now + 60_000,
    now,
    now + 2,
    null,
    null,
    null,
    null,
    null,
    null,
  );
  insert.run(
    "old-awaiting",
    "old-host",
    "codex",
    "profile_44444444-4444-4444-8444-444444444444",
    "project",
    "environment",
    "old-three",
    "c".repeat(64),
    1,
    "old-session",
    epoch,
    "awaiting_capture",
    now + 60_000,
    now,
    now + 3,
    "55555555-5555-4555-8555-555555555555",
    "d".repeat(64),
    now + 1,
    now + 3,
    now + 3,
    null,
  );
  const oldColumns = db.$client
    .prepare<[], { name: string }>(
      "PRAGMA table_info(provider_account_profile_auth_runs)",
    )
    .all()
    .map((column) => column.name);
  const oldRows = db.$client
    .prepare("SELECT * FROM provider_account_profile_auth_runs ORDER BY run_id")
    .all();
  const history = db.$client
    .prepare("SELECT * FROM __drizzle_migrations ORDER BY id")
    .all();
  const indexes = db.$client
    .prepare(
      "SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='provider_account_profile_auth_runs' ORDER BY name",
    )
    .all();
  const foreignKeys = db.$client
    .prepare("PRAGMA foreign_key_list(provider_account_profile_auth_runs)")
    .all();
  migrate(db);
  expect(
    db.$client
      .prepare(
        "SELECT DISTINCT operation FROM provider_account_profile_auth_runs",
      )
      .all(),
  ).toEqual([{ operation: "sign-in" }]);
  const projection = oldColumns
    .map((column) => JSON.stringify(column))
    .join(",");
  expect(
    db.$client
      .prepare(
        `SELECT ${projection} FROM provider_account_profile_auth_runs ORDER BY run_id`,
      )
      .all(),
  ).toEqual(oldRows);
  expect(
    db.$client
      .prepare("SELECT * FROM __drizzle_migrations ORDER BY id")
      .all()
      .slice(0, history.length),
  ).toEqual(history);
  expect(
    db.$client
      .prepare("SELECT count(*) AS count FROM __drizzle_migrations")
      .get(),
  ).toEqual({
    count: history.length + pendingTail,
  });
  expect(
    db.$client
      .prepare(
        "SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='provider_account_profile_auth_runs' ORDER BY name",
      )
      .all(),
  ).toEqual(indexes);
  expect(
    db.$client
      .prepare("PRAGMA foreign_key_list(provider_account_profile_auth_runs)")
      .all(),
  ).toEqual(foreignKeys);
  expect(db.$client.pragma("foreign_keys", { simple: true })).toBe(1);
  expect(db.$client.pragma("foreign_key_check")).toEqual([]);
  expect(
    db.select().from(hostDaemonSessions).get()?.credentialEnrollmentId,
  ).toBeNull();
  for (const runId of ["old-released", "old-active", "old-awaiting"]) {
    const run = getProviderAccountProfileAuthRun(db, runId);
    if (run === null) throw new Error("Old auth run missing");
    expect(providerAccountProfileAuthKeeperMetadata(run)).toEqual({
      attempt: null,
      lease: null,
      bindingIntent: null,
      bindingAck: null,
      cleanupClaim: null,
      retirementProof: null,
      renewalGrant: null,
    });
  }
  const active = getProviderAccountProfileAuthRun(db, "old-active");
  const awaiting = getProviderAccountProfileAuthRun(db, "old-awaiting");
  if (active === null || awaiting === null)
    throw new Error("Legacy reservation missing");
  expect(() =>
    db.transaction((tx) =>
      failProviderAccountProfileAuthBeforeDispatchInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(active, epoch),
        now: now + 5,
      }),
    ),
  ).toThrow();
  expect(() =>
    db.transaction((tx) =>
      claimProviderAccountProfileAuthCaptureInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(awaiting, epoch),
        now: now + 5,
        leaseUntil: now + 20_000,
      }),
    ),
  ).toThrow();
  expect(
    getProviderAccountProfileAuthRun(db, "old-active")?.releasedAt,
  ).toBeNull();
  expect(
    getProviderAccountProfileAuthRun(db, "old-awaiting")?.releasedAt,
  ).toBeNull();
  migrate(db);
  expect(
    db.$client
      .prepare("SELECT * FROM __drizzle_migrations ORDER BY id")
      .all()
      .slice(0, history.length),
  ).toEqual(history);
  expect(
    db.$client
      .prepare("SELECT count(*) AS count FROM __drizzle_migrations")
      .get(),
  ).toEqual({
    count: history.length + pendingTail,
  });
});
