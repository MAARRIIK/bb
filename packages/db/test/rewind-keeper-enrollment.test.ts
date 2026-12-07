import { describe, expect, it } from "vitest";
import { migrate, type DbConnection } from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";
import { dropAgentTeamChatLaunchSchema } from "./helpers/rewind.js";

function session(db: DbConnection): Record<string, unknown> {
  const row = db.$client
    .prepare<[], Record<string, unknown>>(
      "SELECT * FROM host_daemon_sessions WHERE id='rewind-session'",
    )
    .get();
  if (row === undefined) throw new Error("Expected populated host session");
  return row;
}

function ledger(db: DbConnection) {
  return db.$client
    .prepare(
      "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at",
    )
    .all();
}

function seedSession(db: DbConnection, enrollment: string | null): void {
  db.$client
    .prepare(
      "INSERT INTO hosts(id,name,type,created_at,updated_at) VALUES (?,?,?,?,?)",
    )
    .run("rewind-host", "historical host", "persistent", 1000, 1000);
  db.$client
    .prepare(
      "INSERT INTO host_daemon_sessions(id,host_id,instance_id,host_name,data_dir,protocol_version,heartbeat_interval_ms,lease_timeout_ms,status,lease_expires_at,created_at,updated_at,credential_enrollment_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      "rewind-session",
      "rewind-host",
      "22222222-2222-4222-8222-222222222222",
      "historical host",
      "/tmp/historical-rewind-session",
      292,
      1000,
      60_000,
      "active",
      601_000,
      1000,
      1000,
      enrollment,
    );
}

describe("historical keeper enrollment rewind", () => {
  it("preserves populated pre-195 sessions through rewind and the real migration tail twice", () => {
    const db = createMigratedConnection();
    try {
      seedSession(db, null);
      const originalLedger = ledger(db);
      const before = session(db);
      delete before.credential_enrollment_id;
      dropAgentTeamChatLaunchSchema(db);
      expect(
        db.$client
          .prepare<[], { name: string }>(
            "PRAGMA table_info(host_daemon_sessions)",
          )
          .all()
          .map((column) => column.name),
      ).not.toContain("credential_enrollment_id");
      expect(session(db)).toEqual(before);
      expect(db.$client.pragma("foreign_key_check")).toEqual([]);
      migrate(db);
      expect(session(db)).toEqual({ ...before, credential_enrollment_id: null });
      expect(ledger(db)).toEqual(originalLedger);
      migrate(db);
      expect(session(db)).toEqual({ ...before, credential_enrollment_id: null });
      expect(ledger(db)).toEqual(originalLedger);
      expect(db.$client.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.$client.close();
    }
  });

  it.each(["enrollment-authority", ""])(
    "refuses a non-NULL enrollment without changing sessions, schema or receipts (%j)",
    (enrollment) => {
      const db = createMigratedConnection();
      try {
        seedSession(db, enrollment);
        const before = session(db);
        const beforeLedger = ledger(db);
        const beforeSchema = db.$client
          .prepare(
            "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name",
          )
          .all();
        expect(() => dropAgentTeamChatLaunchSchema(db)).toThrow(
          "Cannot rewind enrolled host daemon sessions",
        );
        expect(session(db)).toEqual(before);
        expect(ledger(db)).toEqual(beforeLedger);
        expect(
          db.$client
            .prepare(
              "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name",
            )
            .all(),
        ).toEqual(beforeSchema);
        expect(db.$client.pragma("foreign_keys", { simple: true })).toBe(1);
        expect(db.$client.pragma("foreign_key_check")).toEqual([]);
      } finally {
        db.$client.close();
      }
    },
  );
});
