import { dropQuotaAndWebSchemaInTransaction } from "./helpers/rewind.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it } from "vitest";
import {
  PERSONAL_PROJECT_ID,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import { createMigratedConnection } from "../src/testing.js";
import {
  assertProviderAccountBindingCurrent,
  bindThreadProviderAccountInTransaction,
  captureProviderAccountBindingInTransaction,
  createThread,
  environments,
  hosts,
  getDefaultProviderAccountRef,
  getProviderAccountBindingSnapshot,
  getThreadProviderAccountBinding,
  getProviderAccountBinding,
  listActiveProviderAccountBindings,
  listProviderAccountRegistry,
  updateProviderAccountRegistryInTransaction,
  providerAccountBindings,
  requestProviderAccountProfileRevocationInTransaction,
  createConnection,
  migrate,
  noopNotifier,
} from "../src/index.js";

const scope = { hostId: "registry-host", providerId: "codex" };
const profiles = [1, 2, 3].map(
  (n) => `profile_00000000-0000-4000-8000-00000000000${n}`,
);
function fixture() {
  const db = createMigratedConnection();
  db.insert(hosts)
    .values({
      id: scope.hostId,
      name: "Synthetic host",
      type: "persistent",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  db.insert(environments)
    .values({
      id: "registry-env",
      hostId: scope.hostId,
      projectId: PERSONAL_PROJECT_ID,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  const accounts = profiles.map(
    (profileId, n) =>
      db.transaction((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...scope,
          identity: {
            evidenceVersion: 1,
            routeMode: "nativeDirect",
            assurance: "ephemeral-auth-owner-v1",
            profile: {
              kind: "registered",
              profileId,
              fingerprint: String(n + 1).repeat(64),
            },
            account: { id: "private-" + n, userId: "private-user-" + n },
          } satisfies ProviderCurrentAccountIdentity,
        }),
      ).binding,
  );
  const a = accounts[0]!;
  const snapshot = getProviderAccountBindingSnapshot(db, a.id, scope);
  const thread = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "registry-env",
    providerId: scope.providerId,
  });
  db.transaction((tx) =>
    bindThreadProviderAccountInTransaction(tx, {
      threadId: thread.id,
      snapshot,
    }),
  );
  const change = (
    operation: Parameters<typeof updateProviderAccountRegistryInTransaction>[1],
  ) =>
    db.transaction(
      (tx) => updateProviderAccountRegistryInTransaction(tx, operation),
      { behavior: "immediate" },
    );
  return { db, accounts, a, thread, snapshot, change };
}

describe("account registry", () => {
  it("isolates A metadata from B/C, keeps stable IDs and accepted snapshots, and retains removed defaults fail-closed", () => {
    const { db, accounts, a, thread, snapshot, change } = fixture();
    try {
      const untouched = accounts
        .slice(1)
        .map((row) => getProviderAccountBinding(db, row.id));
      change({ ...scope, operation: "default", accountRef: a.id });
      change({
        ...scope,
        operation: "rename",
        accountRef: a.id,
        displayName: "  Main account  ",
      });
      expect(getProviderAccountBinding(db, a.id)?.displayName).toBe(
        "Main account",
      );
      change({ ...scope, operation: "remove", accountRef: a.id, now: 10 });
      change({ ...scope, operation: "remove", accountRef: a.id, now: 20 });
      expect(getProviderAccountBinding(db, a.id)?.removedAt).toBe(10);
      expect(getDefaultProviderAccountRef(db, scope)).toBe(a.id);
      expect(() =>
        getProviderAccountBindingSnapshot(db, a.id, scope),
      ).toThrow();
      expect(() =>
        assertProviderAccountBindingCurrent(db, snapshot),
      ).not.toThrow();
      expect(
        listActiveProviderAccountBindings(db, scope).map((row) => row.id),
      ).not.toContain(a.id);
      expect(getThreadProviderAccountBinding(db, thread.id)).toEqual(snapshot);
      expect(() =>
        change({ ...scope, operation: "default", accountRef: a.id }),
      ).toThrow();
      expect(() =>
        db.transaction((tx) =>
          captureProviderAccountBindingInTransaction(tx, {
            ...scope,
            identity: a.identity,
          }),
        ),
      ).toThrow();
      change({ ...scope, operation: "restore", accountRef: a.id, now: 30 });
      expect(getProviderAccountBindingSnapshot(db, a.id, scope)).toEqual(
        snapshot,
      );
      expect(
        db.transaction((tx) =>
          captureProviderAccountBindingInTransaction(tx, {
            ...scope,
            identity: a.identity,
          }),
        ).binding.id,
      ).toBe(a.id);
      expect(
        accounts.slice(1).map((row) => getProviderAccountBinding(db, row.id)),
      ).toEqual(untouched);
      expect(listProviderAccountRegistry(db, scope)).toHaveLength(3);
    } finally {
      db.$client.close();
    }
  });

  it("rolls back invalid defaults and cross-scope changes, enforces one default and cannot undo revocation", () => {
    const { db, accounts, a, change } = fixture();
    try {
      change({ ...scope, operation: "default", accountRef: a.id });
      for (const otherScope of [
        { ...scope, hostId: "another-host" },
        { ...scope, providerId: "another-provider" },
      ]) {
        expect(() =>
          change({
            ...otherScope,
            operation: "rename",
            accountRef: a.id,
            displayName: "bad",
          }),
        ).toThrow();
        expect(() =>
          change({ ...otherScope, operation: "default", accountRef: a.id }),
        ).toThrow();
      }
      expect(() =>
        change({ ...scope, operation: "default", accountRef: "missing" }),
      ).toThrow();
      expect(getDefaultProviderAccountRef(db, scope)).toBe(a.id);
      expect(() =>
        db
          .update(providerAccountBindings)
          .set({ isDefault: true })
          .where(eq(providerAccountBindings.id, accounts[1]!.id))
          .run(),
      ).toThrow();
      change({ ...scope, operation: "default", accountRef: accounts[1]!.id });
      expect(getDefaultProviderAccountRef(db, scope)).toBe(accounts[1]!.id);
      db.transaction((tx) =>
        requestProviderAccountProfileRevocationInTransaction(tx, {
          ...scope,
          profileId: profiles[1]!,
          now: Date.now(),
        }),
      );
      expect(getDefaultProviderAccountRef(db, scope)).toBe(accounts[1]!.id);
      expect(() =>
        change({
          ...scope,
          operation: "restore",
          accountRef: accounts[1]!.id,
          now: 40,
        }),
      ).toThrow();
      change({ ...scope, operation: "default", accountRef: null });
      expect(getDefaultProviderAccountRef(db, scope)).toBeNull();
    } finally {
      db.$client.close();
    }
  });

  it("upgrades populated pre-registry bindings twice and reopens without altering identity or accepted snapshot bytes", () => {
    const { db, a, snapshot, thread } = fixture();
    const dir = mkdtempSync(join(tmpdir(), "account-registry-upgrade-"));
    try {
      const before = db.get(
        sql`SELECT identity, identity_hash, revision FROM provider_account_bindings WHERE id = ${a.id}`,
      );
      const migration = readMigrationFiles({
        migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
      }).find((entry) =>
        entry.sql.some((statement) => statement.includes("ADD `display_name`")),
      );
      if (migration === undefined)
        throw new Error("Account registry migration missing");
      db.transaction((tx) => dropQuotaAndWebSchemaInTransaction(tx), {
        behavior: "immediate",
      });
      db.$client.exec(
        "DROP INDEX provider_account_bindings_registry_idx; DROP INDEX provider_account_bindings_default_idx; ALTER TABLE provider_account_bindings DROP COLUMN display_name; ALTER TABLE provider_account_bindings DROP COLUMN removed_at; ALTER TABLE provider_account_bindings DROP COLUMN is_default",
      );
      db.run(
        sql`DELETE FROM __drizzle_migrations WHERE created_at >= ${migration.folderMillis}`,
      );
      migrate(db);
      migrate(db);
      expect(
        db.get(
          sql`SELECT identity, identity_hash, revision FROM provider_account_bindings WHERE id = ${a.id}`,
        ),
      ).toEqual(before);
      expect(getProviderAccountBinding(db, a.id)).toMatchObject({
        displayName: null,
        removedAt: null,
        isDefault: false,
      });
      writeFileSync(join(dir, "accounts.sqlite"), db.$client.serialize());
      const reopened = createConnection(join(dir, "accounts.sqlite"));
      try {
        migrate(reopened);
        expect(getThreadProviderAccountBinding(reopened, thread.id)).toEqual(
          snapshot,
        );
        expect(
          getProviderAccountBindingSnapshot(reopened, a.id, scope),
        ).toEqual(snapshot);
      } finally {
        reopened.$client.close();
      }
    } finally {
      db.$client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
