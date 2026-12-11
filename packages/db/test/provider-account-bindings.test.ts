import {
  dropAgentTeamChatSchema,
  dropAgentTeamGraphSchemaInTransaction,
  dropHostCredentialEnrollmentInTransaction,
  dropProviderAccountRegistrySchemaInTransaction,
} from "./helpers/rewind.js";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterEach, describe, expect, it } from "vitest";
import {
  PERSONAL_PROJECT_ID,
  agentTeamDefinitionSchema,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import { createMigratedConnection } from "../src/testing.js";
import {
  acceptAgentTeamRequestInTransaction,
  agentTeamRequests,
  assertProviderAccountBindingCurrent,
  bindThreadProviderAccountInTransaction,
  captureProviderAccountBindingInTransaction,
  createThread,
  createConnection,
  environments,
  events,
  threads,
  getProviderAccountBindingSnapshot,
  getThreadProviderAccountBinding,
  listActiveProviderAccountBindings,
  hosts,
  migrate,
  noopNotifier,
  providerAccountBindings,
  providerAccountProfileRevocations,
  getProviderAccountProfileRevocation,
  listProviderAccountProfileRevocations,
  requestProviderAccountProfileRevocationInTransaction,
  acknowledgeProviderAccountProfileRevocationInTransaction,
  resolveAgentTeamRoleAccountBindings,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  type DbConnection,
} from "../src/index.js";

const open: DbConnection[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.$client.close();
});
const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "a".repeat(64) },
  account: { id: "workspace", userId: "user" },
};
function setup() {
  const db = createMigratedConnection();
  open.push(db);
  for (const id of ["host-1", "host-2"])
    db.insert(hosts)
      .values({ id, name: id, type: "persistent", createdAt: 1, updatedAt: 1 })
      .run();
  for (const [id, hostId] of [
    ["env-1", "host-1"],
    ["env-2", "host-2"],
  ] as const)
    db.insert(environments)
      .values({
        id,
        hostId,
        projectId: PERSONAL_PROJECT_ID,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
  const thread = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "env-1",
    providerId: "codex",
  });
  return { db, thread };
}
function capture(
  db: DbConnection,
  hostId = "host-1",
  providerId = "codex",
  current = identity,
) {
  return db.transaction(
    (tx) =>
      captureProviderAccountBindingInTransaction(tx, {
        hostId,
        providerId,
        identity: current,
      }),
    { behavior: "immediate" },
  );
}
function definition(bindingId: string | null) {
  return agentTeamDefinitionSchema.parse({
    id: "team",
    name: "Team",
    projectId: PERSONAL_PROJECT_ID,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 2, maxDepth: 1 },
    roles: [
      {
        id: "lead",
        name: "Lead",
        kind: "orchestrator",
        providerId: "codex",
        model: "model",
        reasoningLevel: "medium",
        permissionMode: "full",
        accountBindingId: bindingId,
        instructions: { systemPrompt: "", rules: "", revision: 0 },
        delegation: {
          enabled: false,
          allowedRoleIds: [],
          maxChildren: 0,
          maxConcurrentChildren: 0,
        },
      },
    ],
    edges: [],
  });
}

const profileIds = [
  "profile_11111111-1111-4111-8111-111111111111",
  "profile_22222222-2222-4222-8222-222222222222",
  "profile_33333333-3333-4333-8333-333333333333",
] as const;
function registeredIdentity(
  profileId: string,
  fingerprint = "b".repeat(64),
): ProviderCurrentAccountIdentity {
  return {
    ...identity,
    profile: { kind: "registered", profileId, fingerprint },
  };
}

describe("provider account bindings", () => {
  it("keeps the existing current identity hash and nondeterministic binding IDs unchanged", () => {
    const { db } = setup();
    const first = capture(db).binding;
    expect(first.identityHash).toBe(
      "cd520d5767df6b38dde70d31167084385c927972305339407a19a3835a599736",
    );
    expect(JSON.stringify(first.identity)).toBe(JSON.stringify(identity));
    expect(first.id).toMatch(/^provider_binding_[A-Za-z0-9_-]{21}$/u);
    expect(capture(db)).toEqual({ binding: first, created: false });
    db.update(providerAccountBindings)
      .set({ revokedAt: 1 })
      .where(eq(providerAccountBindings.id, first.id))
      .run();
    expect(capture(db).binding.id).not.toBe(first.id);
  });

  it("keeps three registered profiles distinct and preserves exact binding snapshots across reopening", () => {
    const { db, thread } = setup();
    const bindings = profileIds.map(
      (profileId) =>
        capture(db, "host-1", "codex", registeredIdentity(profileId)).binding,
    );
    expect(new Set(bindings.map((row) => row.id)).size).toBe(3);
    expect(new Set(bindings.map((row) => row.identityHash)).size).toBe(3);
    const snapshot = getProviderAccountBindingSnapshot(db, bindings[0]!.id, {
      hostId: "host-1",
      providerId: "codex",
    });
    db.transaction((tx) =>
      bindThreadProviderAccountInTransaction(tx, {
        threadId: thread.id,
        snapshot,
      }),
    );
    const reopened = createConnection(db.$client.serialize());
    open.push(reopened);
    for (const [index, profileId] of profileIds.entries()) {
      const replay = capture(
        reopened,
        "host-1",
        "codex",
        registeredIdentity(profileId),
      );
      expect(replay).toEqual({ binding: bindings[index], created: false });
      expect(replay.binding.identity.profile).toEqual({
        kind: "registered",
        profileId,
        fingerprint: "b".repeat(64),
      });
    }
    expect(getThreadProviderAccountBinding(reopened, thread.id)).toEqual(
      snapshot,
    );
    assertProviderAccountBindingCurrent(reopened, snapshot);
    const otherOwner = {
      ...registeredIdentity(profileIds[0]),
      account: { id: "other-workspace", userId: "other-user" },
    };
    expect(
      capture(reopened, "host-2", "codex", otherOwner).binding.id,
    ).not.toBe(bindings[0]!.id);
    expect(
      capture(reopened, "host-1", "other", otherOwner).binding.id,
    ).not.toBe(bindings[0]!.id);
  });

  it("never replaces registered owner or fingerprint history even after binding revocation", () => {
    const { db } = setup();
    const original = registeredIdentity(profileIds[0]);
    const binding = capture(db, "host-1", "codex", original).binding;
    const changed = [
      { ...original, account: { id: "changed-workspace", userId: "user" } },
      { ...original, account: { id: "workspace", userId: "changed-user" } },
      registeredIdentity(profileIds[0], "c".repeat(64)),
    ];
    for (const revoked of [false, true]) {
      if (revoked)
        db.update(providerAccountBindings)
          .set({ revokedAt: 2 })
          .where(eq(providerAccountBindings.id, binding.id))
          .run();
      for (const current of changed)
        expect(() => capture(db, "host-1", "codex", current)).toThrow(
          "Registered account profile identity cannot be replaced",
        );
      expect(db.select().from(providerAccountBindings).all()).toHaveLength(1);
    }
    expect(() => capture(db, "host-1", "codex", original)).toThrow(
      "Registered account profile identity cannot be replaced",
    );
  });

  it("records a zero-history revocation before an awaited proof can capture and preserves pending denial across reopening", () => {
    const { db } = setup();
    const pendingProof = registeredIdentity(profileIds[0]);
    const scope = {
      hostId: "host-1",
      providerId: "codex",
      profileId: profileIds[0],
    };
    const requested = db.transaction((tx) =>
      requestProviderAccountProfileRevocationInTransaction(tx, {
        ...scope,
        now: 10,
      }),
    );
    expect(requested).toEqual({
      created: true,
      revocation: { ...scope, requestedAt: 10, appliedAt: null },
    });
    expect(db.select().from(providerAccountBindings).all()).toEqual([]);
    const reopened = createConnection(db.$client.serialize());
    open.push(reopened);
    expect(() => capture(reopened, "host-1", "codex", pendingProof)).toThrow(
      "permanent revocation request",
    );
    expect(
      reopened.transaction((tx) =>
        requestProviderAccountProfileRevocationInTransaction(tx, {
          ...scope,
          now: 20,
        }),
      ),
    ).toEqual({ created: false, revocation: requested.revocation });
    expect(getProviderAccountProfileRevocation(reopened, scope)).toEqual(
      requested.revocation,
    );
    expect(
      listProviderAccountProfileRevocations(reopened, {
        hostId: "host-1",
        providerId: "codex",
      }),
    ).toEqual([requested.revocation]);
    expect(
      listProviderAccountProfileRevocations(reopened, {
        hostId: "host-2",
        providerId: "codex",
      }),
    ).toEqual([]);
    const applied = reopened.transaction((tx) =>
      acknowledgeProviderAccountProfileRevocationInTransaction(tx, {
        ...scope,
        requestedAt: 10,
        now: 30,
      }),
    );
    expect(applied.appliedAt).toBe(30);
    expect(
      reopened.transaction((tx) =>
        acknowledgeProviderAccountProfileRevocationInTransaction(tx, {
          ...scope,
          requestedAt: 10,
          now: 40,
        }),
      ),
    ).toEqual(applied);
    expect(() =>
      reopened.transaction((tx) =>
        acknowledgeProviderAccountProfileRevocationInTransaction(tx, {
          ...scope,
          requestedAt: 11,
          now: 40,
        }),
      ),
    ).toThrow("changed");
    expect(() => capture(reopened, "host-1", "codex", pendingProof)).toThrow(
      "permanent revocation request",
    );
    expect(reopened.select().from(providerAccountBindings).all()).toEqual([]);
  });

  it("revokes a captured registered profile before another connection can reuse its accepted snapshot", () => {
    const { db } = setup();
    const bindings = profileIds.map(
      (profileId) =>
        capture(db, "host-1", "codex", registeredIdentity(profileId)).binding,
    );
    const current = capture(db).binding;
    const snapshot = getProviderAccountBindingSnapshot(db, bindings[0]!.id, {
      hostId: "host-1",
      providerId: "codex",
    });
    const directory = mkdtempSync(join(tmpdir(), "bb-profile-revoke-"));
    const path = join(directory, "db.sqlite");
    writeFileSync(path, db.$client.serialize());
    const first = createConnection(path);
    const second = createConnection(path);
    try {
      first.transaction(
        (tx) =>
          requestProviderAccountProfileRevocationInTransaction(tx, {
            hostId: "host-1",
            providerId: "codex",
            profileId: profileIds[0],
            now: 10,
          }),
        { behavior: "immediate" },
      );
      expect(() =>
        assertProviderAccountBindingCurrent(second, snapshot),
      ).toThrow();
      expect(() =>
        capture(second, "host-1", "codex", registeredIdentity(profileIds[0])),
      ).toThrow();
      expect(
        second
          .select()
          .from(providerAccountBindings)
          .where(eq(providerAccountBindings.id, bindings[0]!.id))
          .get()?.revokedAt,
      ).toBe(10);
      for (const row of [bindings[1]!, bindings[2]!, current])
        expect(
          getProviderAccountBindingSnapshot(second, row.id, {
            hostId: "host-1",
            providerId: "codex",
          }).identity,
        ).toEqual(row.identity);
      expect(
        second.select().from(providerAccountProfileRevocations).all(),
      ).toHaveLength(1);
    } finally {
      first.$client.close();
      second.$client.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects corrupted registered identity JSON or fingerprint evidence before inserting a replacement", () => {
    for (const corrupt of [
      "{",
      JSON.stringify({
        ...registeredIdentity(profileIds[0]),
        profile: {
          kind: "registered",
          profileId: profileIds[0],
          fingerprint: "bad",
        },
      }),
      JSON.stringify(registeredIdentity(profileIds[0], "c".repeat(64))),
      JSON.stringify({
        ...registeredIdentity(profileIds[0]),
        profile: { kind: "current", fingerprint: "b".repeat(64) },
      }),
    ]) {
      const { db } = setup();
      const binding = capture(
        db,
        "host-1",
        "codex",
        registeredIdentity(profileIds[0]),
      ).binding;
      db.$client
        .prepare(
          "UPDATE provider_account_bindings SET identity = ? WHERE id = ?",
        )
        .run(corrupt, binding.id);
      expect(() =>
        capture(db, "host-1", "codex", registeredIdentity(profileIds[0])),
      ).toThrow();
      expect(() =>
        getProviderAccountBindingSnapshot(db, binding.id, {
          hostId: "host-1",
          providerId: "codex",
        }),
      ).toThrow();
      expect(
        db.$client
          .prepare("SELECT count(*) AS count FROM provider_account_bindings")
          .get(),
      ).toEqual({ count: 1 });
    }
  });

  it("sanitizes corrupt JSON and validates identity hashes on active account listing", () => {
    for (const corrupt of [
      "{ private-auth-fragment",
      JSON.stringify(registeredIdentity(profileIds[0], "c".repeat(64))),
      JSON.stringify({
        ...registeredIdentity(profileIds[0]),
        account: { id: "private-auth-fragment", userId: "user" },
        extra: "private-auth-fragment",
      }),
    ]) {
      const { db } = setup();
      const binding = capture(
        db,
        "host-1",
        "codex",
        registeredIdentity(profileIds[0]),
      ).binding;
      db.$client
        .prepare(
          "UPDATE provider_account_bindings SET identity = ? WHERE id = ?",
        )
        .run(corrupt, binding.id);
      expect(() =>
        listActiveProviderAccountBindings(db, {
          hostId: "host-1",
          providerId: "codex",
        }),
      ).toThrowError(
        expect.objectContaining({
          name: "ProviderAccountBindingStateError",
          code: "invalid",
        }),
      );
      try {
        listActiveProviderAccountBindings(db, {
          hostId: "host-1",
          providerId: "codex",
        });
      } catch (error) {
        expect(String(error)).not.toContain("private-auth-fragment");
      }
    }
  });

  it("upgrades populated 0188 twice and reopens without changing current binding bytes", () => {
    const { db, thread } = setup();
    const binding = capture(db).binding;
    const snapshot = getProviderAccountBindingSnapshot(db, binding.id, {
      hostId: "host-1",
      providerId: "codex",
    });
    db.transaction((tx) =>
      bindThreadProviderAccountInTransaction(tx, {
        threadId: thread.id,
        snapshot,
      }),
    );
    const stored = db.$client
      .prepare(
        "SELECT identity, identity_hash FROM provider_account_bindings WHERE id = ?",
      )
      .get(binding.id);
    const migration = readMigrationFiles({
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
    }).find((entry) =>
      entry.sql.some((statement) =>
        statement.includes(
          "CREATE TABLE `provider_account_profile_revocations`",
        ),
      ),
    );
    if (migration === undefined)
      throw new Error("Profile revocation migration missing");
    db.transaction(
      (tx) => {
        expect(
          tx.get(sql`SELECT 1 FROM provider_account_profile_auth_runs LIMIT 1`),
        ).toBeUndefined();
        tx.run(sql`DROP TABLE provider_account_profile_auth_runs`);
        dropProviderAccountRegistrySchemaInTransaction(tx);
        dropHostCredentialEnrollmentInTransaction(tx);
        dropAgentTeamGraphSchemaInTransaction(tx);
        tx.run(sql`DROP TABLE provider_account_profile_revocations`);
        tx.run(
          sql`DELETE FROM __drizzle_migrations WHERE created_at >= ${migration.folderMillis}`,
        );
      },
      { behavior: "immediate" },
    );
    migrate(db);
    migrate(db);
    expect(
      db.$client
        .prepare(
          "SELECT identity, identity_hash FROM provider_account_bindings WHERE id = ?",
        )
        .get(binding.id),
    ).toEqual(stored);
    expect(getThreadProviderAccountBinding(db, thread.id)).toEqual(snapshot);
    expect(db.select().from(providerAccountProfileRevocations).all()).toEqual(
      [],
    );
    db.transaction((tx) =>
      requestProviderAccountProfileRevocationInTransaction(tx, {
        hostId: "host-1",
        providerId: "codex",
        profileId: profileIds[0],
        now: 10,
      }),
    );
    const reopened = createConnection(db.$client.serialize());
    open.push(reopened);
    expect(getThreadProviderAccountBinding(reopened, thread.id)).toEqual(
      snapshot,
    );
    expect(() =>
      capture(reopened, "host-1", "codex", registeredIdentity(profileIds[0])),
    ).toThrow();
    expect(
      capture(reopened, "host-1", "codex", registeredIdentity(profileIds[1]))
        .created,
    ).toBe(true);
    expect(reopened.$client.pragma("foreign_key_check")).toEqual([]);
  });

  it("deduplicates active identity and separates host, provider and new identity after revocation", () => {
    const { db } = setup();
    const first = capture(db);
    const again = capture(db);
    expect(first.created).toBe(true);
    expect(again).toEqual({ binding: first.binding, created: false });
    expect(capture(db, "host-2").binding.id).not.toBe(first.binding.id);
    expect(capture(db, "host-1", "other").binding.id).not.toBe(
      first.binding.id,
    );
    db.update(providerAccountBindings)
      .set({ revokedAt: 2 })
      .where(eq(providerAccountBindings.id, first.binding.id))
      .run();
    expect(() =>
      getProviderAccountBindingSnapshot(db, first.binding.id, {
        hostId: "host-1",
        providerId: "codex",
      }),
    ).toThrow();
    expect(capture(db).binding.id).not.toBe(first.binding.id);
  });
  it("deduplicates simultaneous captures across independent SQLite connections", async () => {
    const { db } = setup();
    const directory = mkdtempSync(join(tmpdir(), "bb-account-binding-"));
    const path = join(directory, "db.sqlite");
    writeFileSync(path, db.$client.serialize());
    const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    let ready = 0;
    const workers: Worker[] = [];
    try {
      const results = await Promise.all(
        [0, 1].map(
          () =>
            new Promise<ReturnType<typeof capture>>((resolve, reject) => {
              const worker = new Worker(
                new URL(
                  "./fixtures/provider-account-binding-worker.cjs",
                  import.meta.url,
                ),
                {
                  execArgv: ["--conditions=source"],
                  workerData: {
                    databasePath: path,
                    barrier,
                    identity,
                    connectionModule: fileURLToPath(
                      new URL("../src/connection.ts", import.meta.url),
                    ),
                    bindingModule: fileURLToPath(
                      new URL(
                        "../src/data/provider-account-bindings.ts",
                        import.meta.url,
                      ),
                    ),
                  },
                },
              );
              workers.push(worker);
              worker.on("error", reject);
              worker.on(
                "message",
                (message: {
                  ready?: boolean;
                  result?: ReturnType<typeof capture>;
                }) => {
                  if (message.ready && ++ready === 2) {
                    Atomics.store(new Int32Array(barrier), 0, 1);
                    Atomics.notify(new Int32Array(barrier), 0);
                  }
                  if (message.result) resolve(message.result);
                },
              );
              worker.on("exit", (code) => {
                if (code !== 0) reject(new Error(`Worker exited ${code}`));
              });
            }),
        ),
      );
      expect(results.filter((result) => result.created)).toHaveLength(1);
      expect(results[0]!.binding).toEqual(results[1]!.binding);
    } finally {
      await Promise.all(workers.map((worker) => worker.terminate()));
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it("checks identity revision, host, provider and rejects secret extras", () => {
    const { db } = setup();
    const row = capture(db).binding;
    const snapshot = getProviderAccountBindingSnapshot(db, row.id, {
      hostId: "host-1",
      providerId: "codex",
    });
    assertProviderAccountBindingCurrent(db, snapshot);
    expect(() =>
      assertProviderAccountBindingCurrent(db, { ...snapshot, revision: 2 }),
    ).toThrow();
    expect(() =>
      assertProviderAccountBindingCurrent(db, {
        ...snapshot,
        identity: { ...identity, account: { id: "other", userId: "user" } },
      }),
    ).toThrow();
    expect(() =>
      getProviderAccountBindingSnapshot(db, row.id, {
        hostId: "host-2",
        providerId: "codex",
      }),
    ).toThrow();
    expect(() =>
      getProviderAccountBindingSnapshot(db, row.id, {
        hostId: "host-1",
        providerId: "other",
      }),
    ).toThrow();
    expect(() =>
      capture(db, "host-1", "codex", {
        ...identity,
        token: "secret",
      } as ProviderCurrentAccountIdentity),
    ).toThrow();
  });
  it("binds once only to the actual thread host and provider", () => {
    const { db, thread } = setup();
    const one = capture(db).binding;
    const snapshot = getProviderAccountBindingSnapshot(db, one.id, {
      hostId: "host-1",
      providerId: "codex",
    });
    expect(getThreadProviderAccountBinding(db, thread.id)).toBeNull();
    const bind = () =>
      db.transaction((tx) =>
        bindThreadProviderAccountInTransaction(tx, {
          threadId: thread.id,
          snapshot,
        }),
      );
    expect(bind()).toEqual({ snapshot, created: true });
    expect(bind()).toEqual({ snapshot, created: false });
    const other = capture(db, "host-1", "codex", {
      ...identity,
      account: { id: "other", userId: "user" },
    }).binding;
    const changed = getProviderAccountBindingSnapshot(db, other.id, {
      hostId: "host-1",
      providerId: "codex",
    });
    expect(() =>
      db.transaction((tx) =>
        bindThreadProviderAccountInTransaction(tx, {
          threadId: thread.id,
          snapshot: changed,
        }),
      ),
    ).toThrow();
    const wrong = capture(db, "host-2").binding;
    const wrongSnapshot = getProviderAccountBindingSnapshot(db, wrong.id, {
      hostId: "host-2",
      providerId: "codex",
    });
    expect(() =>
      db.transaction((tx) =>
        bindThreadProviderAccountInTransaction(tx, {
          threadId: thread.id,
          snapshot: wrongSnapshot,
        }),
      ),
    ).toThrow();
    expect(getThreadProviderAccountBinding(db, thread.id)).toEqual(snapshot);
  });
  it("never adopts provider history on an unbound thread but allows a bound replay", () => {
    const { db, thread } = setup();
    const row = capture(db).binding;
    const snapshot = getProviderAccountBindingSnapshot(db, row.id, {
      hostId: "host-1",
      providerId: "codex",
    });
    const historical = createThread(db, noopNotifier, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "env-1",
      providerId: "codex",
    });
    db.insert(events)
      .values({
        id: "history",
        threadId: historical.id,
        scopeKind: "thread",
        providerThreadId: "native",
        sequence: 1,
        type: "thread/identity",
        data: "{}",
        createdAt: 1,
      })
      .run();
    expect(() =>
      db.transaction((tx) =>
        bindThreadProviderAccountInTransaction(tx, {
          threadId: historical.id,
          snapshot,
        }),
      ),
    ).toThrow();
    expect(getThreadProviderAccountBinding(db, historical.id)).toBeNull();
    db.transaction((tx) =>
      bindThreadProviderAccountInTransaction(tx, {
        threadId: thread.id,
        snapshot,
      }),
    );
    db.insert(events)
      .values({
        id: "bound-history",
        threadId: thread.id,
        scopeKind: "thread",
        providerThreadId: "native",
        sequence: 1,
        type: "thread/identity",
        data: "{}",
        createdAt: 1,
      })
      .run();
    expect(
      db.transaction((tx) =>
        bindThreadProviderAccountInTransaction(tx, {
          threadId: thread.id,
          snapshot,
        }),
      ).created,
    ).toBe(false);
    db.update(threads)
      .set({ archivedAt: 1 })
      .where(eq(threads.id, thread.id))
      .run();
    expect(() =>
      db.transaction((tx) =>
        bindThreadProviderAccountInTransaction(tx, {
          threadId: thread.id,
          snapshot,
        }),
      ),
    ).toThrow();
  });
  it("binds only a pending thread with a matching trusted placement before environment creation", () => {
    const { db } = setup();
    const row = capture(db).binding;
    const snapshot = getProviderAccountBindingSnapshot(db, row.id, {
      hostId: "host-1",
      providerId: "codex",
    });
    const create = (
      providerId: string,
      status: "pending" | "idle",
      environmentId: string | null = null,
    ) =>
      createThread(db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        environmentId,
        providerId,
        status,
      });
    const noHost = create("codex", "pending");
    const wrongHost = create("codex", "pending");
    const wrongProvider = create("other", "pending");
    const wrongStatus = create("codex", "idle");
    const wrongEnvironment = create("codex", "pending", "env-2");
    const good = create("codex", "pending");
    const bind = (threadId: string, pendingPlacementHostId?: string) =>
      db.transaction((tx) =>
        bindThreadProviderAccountInTransaction(tx, {
          threadId,
          snapshot,
          pendingPlacementHostId,
        }),
      );
    expect(() => bind(noHost.id)).toThrow();
    expect(() => bind(wrongHost.id, "host-2")).toThrow();
    expect(() => bind(wrongProvider.id, "host-1")).toThrow();
    expect(() => bind(wrongStatus.id, "host-1")).toThrow();
    expect(() => bind(wrongEnvironment.id, "host-1")).toThrow();
    for (const thread of [
      noHost,
      wrongHost,
      wrongProvider,
      wrongStatus,
      wrongEnvironment,
    ])
      expect(getThreadProviderAccountBinding(db, thread.id)).toBeNull();
    expect(bind(good.id, "host-1")).toEqual({ snapshot, created: true });
    expect(getThreadProviderAccountBinding(db, good.id)).toEqual(snapshot);
    expect(bind(good.id, "host-1")).toEqual({ snapshot, created: false });
    db.update(threads)
      .set({ environmentId: "env-1" })
      .where(eq(threads.id, good.id))
      .run();
    expect(bind(good.id, "host-2")).toEqual({ snapshot, created: false });
  });
  it("lists at most 200 newest active bindings for the selected host and provider", () => {
    const { db } = setup();
    for (let i = 0; i < 205; i++) {
      const current = {
        ...identity,
        account: { id: `workspace-${i}`, userId: "user" },
      };
      const row = capture(db, "host-1", "codex", current).binding;
      db.update(providerAccountBindings)
        .set({ createdAt: i })
        .where(eq(providerAccountBindings.id, row.id))
        .run();
    }
    const revoked = capture(db, "host-1", "codex", {
      ...identity,
      account: { id: "revoked", userId: "user" },
    }).binding;
    db.update(providerAccountBindings)
      .set({ revokedAt: 1, createdAt: 999 })
      .where(eq(providerAccountBindings.id, revoked.id))
      .run();
    capture(db, "host-2", "codex");
    capture(db, "host-1", "other");
    const rows = listActiveProviderAccountBindings(db, {
      hostId: "host-1",
      providerId: "codex",
    });
    expect(rows).toHaveLength(200);
    expect(rows.map((row) => row.createdAt)).toEqual(
      Array.from({ length: 200 }, (_, index) => 204 - index),
    );
    expect(
      rows.every(
        (row) =>
          row.hostId === "host-1" &&
          row.providerId === "codex" &&
          row.revokedAt === null,
      ),
    ).toBe(true);
  });
  it("resolves role bindings without guessing a host or binding legacy roles", () => {
    const { db } = setup();
    const row = capture(db).binding;
    expect(
      resolveAgentTeamRoleAccountBindings(db, {
        definition: definition(null),
        hostId: null,
      }),
    ).toEqual({});
    expect(
      resolveAgentTeamRoleAccountBindings(db, {
        definition: definition(row.id),
        hostId: "host-1",
      }).lead?.bindingId,
    ).toBe(row.id);
    expect(() =>
      resolveAgentTeamRoleAccountBindings(db, {
        definition: definition(row.id),
        hostId: null,
      }),
    ).toThrow();
    expect(() =>
      resolveAgentTeamRoleAccountBindings(db, {
        definition: definition(row.id),
        hostId: "host-2",
      }),
    ).toThrow();
  });
  it("upgrades populated 0180 twice without inventing legacy account bindings", () => {
    const { db, thread } = setup();
    const team = definition(null);
    saveAgentTeamDefinition(db, { definition: team, expectedRevision: null });
    setProjectAgentTeam(db, {
      projectId: PERSONAL_PROJECT_ID,
      teamId: team.id,
      expectedRevision: null,
    });
    const accepted = db.transaction((tx) =>
      acceptAgentTeamRequestInTransaction(tx, {
        projectId: PERSONAL_PROJECT_ID,
        originThreadId: thread.id,
        originRequestId: "req",
        idempotencyKey: "key",
        input: [{ type: "text", text: "Run", mentions: [] }],
        permissionCeiling: "full",
      }),
    );
    dropAgentTeamChatSchema(db);
    db.$client.exec(
      readFileSync(
        new URL(
          "./fixtures/0180_provider_account_bindings.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const migration = readMigrationFiles({
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
    }).find((entry) =>
      entry.sql.some((statement) =>
        statement.includes("CREATE TABLE `provider_account_bindings`"),
      ),
    );
    if (!migration) throw new Error("Account binding migration missing");
    db.$client
      .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
      .run(migration.folderMillis);
    migrate(db);
    migrate(db);
    expect(
      db
        .select()
        .from(agentTeamRequests)
        .where(eq(agentTeamRequests.id, accepted.request.id))
        .get(),
    ).toMatchObject({ roleAccountBindings: null });
    expect(getThreadProviderAccountBinding(db, thread.id)).toBeNull();
    expect(db.select().from(providerAccountBindings).all()).toEqual([]);
  });
});
