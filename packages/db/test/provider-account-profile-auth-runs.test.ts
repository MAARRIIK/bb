import { randomUUID, createHash } from "node:crypto";
import {
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperNativeRetirementEvidenceSchema,
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
} from "@bb/domain/internal-provider-auth-keeper";
import { dropAgentTeamChatLaunchSchema } from "./helpers/rewind.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import {
  PERSONAL_PROJECT_ID,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
import {
  ProviderAccountProfileAuthRunStateError,
  acknowledgeProviderAccountProfileRevocationInTransaction,
  captureProviderAccountBindingInTransaction,
  claimProviderAccountProfileAuthCaptureInTransaction,
  claimProviderAccountProfileAuthDispatchInTransaction,
  claimProviderAccountProfileAuthContextDispatchInTransaction,
  providerAccountProfileAuthKeeperMetadata,
  createConnection,
  environments,
  failProviderAccountProfileAuthBeforeDispatchInTransaction,
  freezeProviderAccountProfileAuthContextInTransaction,
  getActiveProviderAccountProfileAuthRun,
  getProviderAccountProfileAuthCaptureFence,
  getProviderAccountProfileAuthRun,
  getProviderAccountProfileAuthRunByClientKey,
  getProviderAccountProfileRevocation,
  hostDaemonSessions,
  hosts,
  markProviderAccountProfileAuthUncertainInTransaction,
  prepareProviderAccountProfileAuthRunInTransaction,
  providerAccountBindings,
  providerAccountProfileAuthRunRef,
  providerAccountProfileAuthRuns,
  quarantineProviderAccountProfileAuthRunsInTransaction,
  recordProviderAccountProfileAuthObservationInTransaction,
  recordProviderAccountProfileAuthKeeperRetirementInTransaction,
  requestProviderAccountProfileAuthCancellationInTransaction,
  requestProviderAccountProfileRevocationInTransaction,
  type DbConnection,
  type DbTransaction,
  type ProviderAccountProfileAuthRun,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";

const open: DbConnection[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.$client.close();
  for (const path of directories.splice(0))
    rmSync(path, { recursive: true, force: true });
});
const profileId = "profile_11111111-1111-4111-8111-111111111111";
const epoch = "11111111-1111-4111-8111-111111111111";
const bridgeEpoch = "22222222-2222-4222-8222-222222222222";
const ownerAfterRestart = "33333333-3333-4333-8333-333333333333";
const fingerprint = "a".repeat(64);
const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "registered", profileId, fingerprint },
  account: { id: "confirmed-account", userId: "user" },
};
function fixture() {
  const db = createMigratedConnection();
  open.push(db);
  const now = Date.now() - 10_000;
  for (const id of ["auth-host", "other-host"])
    db.insert(hosts)
      .values({
        id,
        name: id,
        type: "persistent",
        createdAt: now,
        updatedAt: now,
      })
      .run();
  db.insert(hostDaemonSessions)
    .values({
      id: "auth-session",
      hostId: "auth-host",
      instanceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      credentialEnrollmentId: "test:auth-host",
      hostName: "host",
      dataDir: "/tmp/auth-ledger-test",
      protocolVersion: 291,
      heartbeatIntervalMs: 1000,
      leaseTimeoutMs: 60_000,
      leaseExpiresAt: now + 3_600_000,
      status: "active",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(environments)
    .values({
      id: "auth-env",
      hostId: "auth-host",
      projectId: PERSONAL_PROJECT_ID,
      path: "/tmp/auth-ledger-test",
      status: "ready",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const scope = { hostId: "auth-host", providerId: "codex", profileId };
  const args = {
    ...scope,
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "auth-env",
    hostSessionId: "auth-session",
    clientRequestId: "first-request",
    ownerServerEpoch: epoch,
    deadlineAt: now + 600_000,
    launchDigest: "b".repeat(64),
    now,
  };
  const tx = <T>(run: (connection: DbTransaction) => T) =>
    db.transaction(run, { behavior: "immediate" });
  const prepare = () =>
    tx((t) => prepareProviderAccountProfileAuthRunInTransaction(t, args)).run;
  const freeze = (run: ProviderAccountProfileAuthRun) => {
    const claimed = tx((t) =>
      claimProviderAccountProfileAuthContextDispatchInTransaction(t, {
        run: providerAccountProfileAuthRunRef(run, epoch),
        now: now + 1,
      }),
    ).run;
    const attempt = providerAccountProfileAuthKeeperMetadata(claimed).attempt;
    if (attempt === null) throw new Error("Attempt pin missing");
    return tx((t) =>
      freezeProviderAccountProfileAuthContextInTransaction(t, {
        run: providerAccountProfileAuthRunRef(claimed, epoch),
        bridgeEpoch,
        profileFingerprint: fingerprint,
        leasePin: {
          version: 1,
          attemptPinHash: createHash("sha256")
            .update(
              internalProviderAuthKeeperHashInput(
                INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
                attempt,
              ),
            )
            .digest("hex"),
          leaseId: randomUUID(),
          keeperIncarnation: randomUUID(),
          anchorIncarnation: randomUUID(),
          workerIncarnation: randomUUID(),
        },
        now: now + 1,
      }),
    );
  };
  const dispatch = (run: ProviderAccountProfileAuthRun) =>
    tx((t) =>
      claimProviderAccountProfileAuthDispatchInTransaction(t, {
        run: providerAccountProfileAuthRunRef(run, epoch),
        now: now + 2,
      }),
    ).run;
  const retirement = (
    run: ProviderAccountProfileAuthRun,
    retiredAt: number,
  ) => {
    const keeper = providerAccountProfileAuthKeeperMetadata(run);
    if (keeper.lease === null) throw new Error("Lease missing");
    return internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse({
      kind: "native-retired",
      leaseId: keeper.lease.leaseId,
      keeperIncarnation: keeper.lease.keeperIncarnation,
      anchorIncarnation: keeper.lease.anchorIncarnation,
      workerIncarnation: keeper.lease.workerIncarnation,
      attemptPinHash: keeper.lease.attemptPinHash,
      binding: keeper.bindingIntent,
      terminalProofId: randomUUID(),
      retiredAt,
      source: "owner-ipc",
      cleanupGrantId: null,
      cleanupAuthorityDigest: null,
    });
  };
  const awaiting = () => {
    const run = dispatch(freeze(prepare()));
    return tx((t) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(t, {
        run: providerAccountProfileAuthRunRef(run, epoch),
        evidence: retirement(run, now + 3),
        cleanupClaim: null,
        state: "awaiting_capture",
        now: now + 3,
      }),
    ).run;
  };
  const claim = (
    run: ProviderAccountProfileAuthRun,
    leaseUntil = now + 30_000,
  ) =>
    tx((t) =>
      claimProviderAccountProfileAuthCaptureInTransaction(t, {
        run: providerAccountProfileAuthRunRef(run, epoch),
        now: now + 4,
        leaseUntil,
      }),
    );
  return {
    db,
    now,
    scope,
    args,
    tx,
    prepare,
    freeze,
    dispatch,
    awaiting,
    retirement,
    claim,
  };
}

describe("provider profile authentication metadata ledger", () => {
  it("replays a stable client key without extending deadline or adopting a new session", () => {
    const f = fixture();
    const run = f.prepare();
    const replay = f.tx((tx) =>
      prepareProviderAccountProfileAuthRunInTransaction(tx, {
        ...f.args,
        hostSessionId: "new-session",
        ownerServerEpoch: ownerAfterRestart,
        deadlineAt: f.now + 900_000,
      }),
    );
    expect(replay).toEqual({ run, created: false });
    expect(() =>
      f.tx((tx) =>
        prepareProviderAccountProfileAuthRunInTransaction(tx, {
          ...f.args,
          environmentId: "different-env",
        }),
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
    expect(() =>
      f.tx((tx) =>
        prepareProviderAccountProfileAuthRunInTransaction(tx, {
          ...f.args,
          clientRequestId: "second-request",
        }),
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
    expect(f.db.select().from(providerAccountProfileAuthRuns).all()).toEqual([
      run,
    ]);
  });

  it("serializes profile locks across real connections and retains generation after reopen", () => {
    const f = fixture();
    const path = mkdtempSync(join(tmpdir(), "profile-auth-ledger-"));
    directories.push(path);
    const file = join(path, "db.sqlite");
    writeFileSync(file, f.db.$client.serialize());
    const first = createConnection(file);
    const second = createConnection(file);
    open.push(first, second);
    const run = first.transaction(
      (tx) => prepareProviderAccountProfileAuthRunInTransaction(tx, f.args),
      { behavior: "immediate" },
    ).run;
    expect(() =>
      second.transaction(
        (tx) =>
          prepareProviderAccountProfileAuthRunInTransaction(tx, {
            ...f.args,
            clientRequestId: "competing-request",
          }),
        { behavior: "immediate" },
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
    first.transaction(
      (tx) =>
        failProviderAccountProfileAuthBeforeDispatchInTransaction(tx, {
          run: providerAccountProfileAuthRunRef(run, epoch),
          now: f.now + 1,
        }),
      { behavior: "immediate" },
    );
    const next = second.transaction(
      (tx) =>
        prepareProviderAccountProfileAuthRunInTransaction(tx, {
          ...f.args,
          clientRequestId: "next-request",
          now: f.now + 2,
        }),
      { behavior: "immediate" },
    ).run;
    expect(next.generation).toBe(2);
    const reopened = createConnection(file);
    open.push(reopened);
    expect(
      getProviderAccountProfileAuthRun(reopened, run.runId)?.releasedAt,
    ).toBe(f.now + 1);
    expect(
      getActiveProviderAccountProfileAuthRun(reopened, f.scope)?.runId,
    ).toBe(next.runId);
  });

  it("freezes exact context and grants start dispatch once", () => {
    const f = fixture();
    const prepared = f.prepare();
    const reserved = f.freeze(prepared);
    const claimed = f.tx((tx) =>
      claimProviderAccountProfileAuthDispatchInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(reserved, epoch),
        now: f.now + 2,
      }),
    );
    expect(claimed.claimed).toBe(true);
    expect(
      f.tx((tx) =>
        claimProviderAccountProfileAuthDispatchInTransaction(tx, {
          run: providerAccountProfileAuthRunRef(claimed.run, epoch),
          now: f.now + 3,
        }),
      ).claimed,
    ).toBe(false);
    expect(() =>
      f.tx((tx) =>
        claimProviderAccountProfileAuthDispatchInTransaction(tx, {
          run: {
            ...providerAccountProfileAuthRunRef(reserved, epoch),
            hostSessionId: "other-session",
          },
          now: f.now + 3,
        }),
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
    expect(() =>
      f.tx((tx) =>
        failProviderAccountProfileAuthBeforeDispatchInTransaction(tx, {
          run: providerAccountProfileAuthRunRef(claimed.run, epoch),
          now: f.now + 3,
        }),
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
  });

  it("rejects context movement before freeze without releasing the lock", () => {
    const f = fixture();
    const run = f.prepare();
    f.db
      .update(environments)
      .set({ hostId: "other-host" })
      .where(eq(environments.id, f.args.environmentId))
      .run();
    expect(() => f.freeze(run)).toThrow(
      ProviderAccountProfileAuthRunStateError,
    );
    expect(getActiveProviderAccountProfileAuthRun(f.db, f.scope)).toEqual(run);
  });

  it("blocks registered capture whose identity read began before auth reservation", () => {
    const f = fixture();
    const alreadyReadIdentity = identity;
    f.prepare();
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity: alreadyReadIdentity,
        }),
      ),
    ).toThrow();
    const current: ProviderCurrentAccountIdentity = {
      ...identity,
      profile: { kind: "current", fingerprint },
    };
    expect(
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity: current,
        }),
      ).created,
    ).toBe(true);
    expect(f.db.select().from(providerAccountBindings).all()).toHaveLength(1);
  });

  it("rejects an old identity even when auth starts and releases before its callback", () => {
    const f = fixture();
    const beforeRpc = getProviderAccountProfileAuthCaptureFence(f.db, f.scope);
    const oldIdentity: ProviderCurrentAccountIdentity = {
      ...identity,
      account: { id: "old-account", userId: "user" },
    };
    const run = f.dispatch(f.freeze(f.prepare()));
    f.tx((tx) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(run, epoch),
        evidence: f.retirement(run, f.now + 3),
        cleanupClaim: null,
        state: "failed",
        now: f.now + 3,
      }),
    );
    expect(getActiveProviderAccountProfileAuthRun(f.db, f.scope)).toBeNull();
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity: oldIdentity,
          authCaptureFence: beforeRpc,
        }),
      ),
    ).toThrow();
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity: oldIdentity,
        }),
      ),
    ).toThrow();
    expect(f.db.select().from(providerAccountBindings).all()).toEqual([]);
    const afterRpc = getProviderAccountProfileAuthCaptureFence(f.db, f.scope);
    expect(afterRpc.generation).toBe(1);
    const captured = f.tx((tx) =>
      captureProviderAccountBindingInTransaction(tx, {
        ...f.scope,
        identity,
        authCaptureFence: afterRpc,
      }),
    );
    expect(captured.binding.identity.account.id).toBe("confirmed-account");
  });

  it("keeps proven quiescent login capturable after the native writer deadline", () => {
    const f = fixture();
    f.args.deadlineAt = f.now + 100;
    const awaiting = f.awaiting();
    const now = Date.now();
    expect(
      f.tx((tx) =>
        quarantineProviderAccountProfileAuthRunsInTransaction(tx, {
          ownerServerEpoch: epoch,
          now,
          limit: 16,
        }),
      ),
    ).toEqual([]);
    const held = f.tx((tx) =>
      claimProviderAccountProfileAuthCaptureInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(awaiting, epoch),
        now,
        leaseUntil: now + 30_000,
      }),
    );
    const captured = f.tx((tx) =>
      captureProviderAccountBindingInTransaction(tx, {
        ...f.scope,
        identity,
        authCaptureClaim: held.claim,
      }),
    );
    expect(
      getProviderAccountProfileAuthRun(f.db, awaiting.runId)?.capturedBindingId,
    ).toBe(captured.binding.id);
  });

  it("rejects late callbacks and retains actual awaiting-capture facts after cancel", () => {
    const f = fixture();
    const dispatched = f.dispatch(f.freeze(f.prepare()));
    const waiting = f.tx((tx) =>
      recordProviderAccountProfileAuthObservationInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(dispatched, epoch),
        observation: { state: "waiting", quiescent: false },
        now: f.now + 3,
      }),
    );
    expect(waiting.canReturnPrompt).toBe(true);
    expect(() =>
      f.tx((tx) =>
        recordProviderAccountProfileAuthObservationInTransaction(tx, {
          run: providerAccountProfileAuthRunRef(dispatched, epoch),
          observation: { state: "starting", quiescent: false },
          now: f.now + 4,
        }),
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
    const closing = f.tx((tx) =>
      requestProviderAccountProfileAuthCancellationInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(waiting.run, epoch),
        now: f.now + 4,
      }),
    );
    const actual = f.tx((tx) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(closing, epoch),
        evidence: f.retirement(closing, f.now + 5),
        cleanupClaim: null,
        state: "awaiting_capture",
        now: f.now + 5,
      }),
    );
    expect(actual.run).toMatchObject({
      phase: "closing",
      nativeState: "awaiting_capture",
      quiescentAt: f.now + 5,
      releasedAt: null,
    });
    expect(actual.run.cancelRequestedAt).toBe(f.now + 4);
    expect(() => f.claim(actual.run)).toThrow(
      ProviderAccountProfileAuthRunStateError,
    );
  });

  it("requires observed terminal quiescence to release a dispatched run", () => {
    const f = fixture();
    const run = f.dispatch(f.freeze(f.prepare()));
    const uncertain = f.tx((tx) =>
      recordProviderAccountProfileAuthObservationInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(run, epoch),
        observation: { state: "cancelled", quiescent: false },
        now: f.now + 3,
      }),
    ).run;
    expect(uncertain).toMatchObject({ phase: "uncertain", releasedAt: null });
    const settled = f.tx((tx) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(uncertain, epoch),
        evidence: f.retirement(uncertain, f.now + 4),
        cleanupClaim: null,
        state: "cancelled",
        now: f.now + 4,
      }),
    ).run;
    expect(settled.releasedAt).toBe(f.now + 4);
    const next = f.tx((tx) =>
      prepareProviderAccountProfileAuthRunInTransaction(tx, {
        ...f.args,
        clientRequestId: "next-request",
        now: f.now + 5,
      }),
    ).run;
    expect(next.generation).toBe(2);
    expect(f.prepare()).toEqual(settled);
  });

  it("captures through the existing binding creator only with a fresh exact claim", () => {
    const f = fixture();
    const awaiting = f.awaiting();
    const held = f.claim(awaiting);
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity,
        }),
      ),
    ).toThrow();
    const wrongIdentity: ProviderCurrentAccountIdentity = {
      ...identity,
      profile: { kind: "registered", profileId, fingerprint: "b".repeat(64) },
    };
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity: wrongIdentity,
          authCaptureClaim: held.claim,
        }),
      ),
    ).toThrow();
    const captured = f.tx((tx) =>
      captureProviderAccountBindingInTransaction(tx, {
        ...f.scope,
        identity,
        authCaptureClaim: held.claim,
      }),
    );
    expect(captured.created).toBe(true);
    expect(
      getProviderAccountProfileAuthRun(f.db, awaiting.runId),
    ).toMatchObject({
      phase: "captured",
      capturedBindingId: captured.binding.id,
    });
    expect(getActiveProviderAccountProfileAuthRun(f.db, f.scope)).toBeNull();
    expect(
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity,
        }),
      ).binding.id,
    ).toBe(captured.binding.id);
    const reauthentication = f.tx((tx) =>
      prepareProviderAccountProfileAuthRunInTransaction(tx, {
        ...f.args,
        clientRequestId: "explicit-reauthentication",
      }),
    );
    expect(reauthentication.run).toMatchObject({
      operation: "sign-in",
      phase: "preparing",
      generation: awaiting.generation + 1,
    });
    expect(
      f.db
        .select()
        .from(providerAccountBindings)
        .where(eq(providerAccountBindings.id, captured.binding.id))
        .get()?.identity,
    ).toEqual(identity);
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity: {
            ...identity,
            account: { id: "different-owner", userId: "different-user" },
          },
        }),
      ),
    ).toThrow();
  });

  it("atomically tombstones revoke and invalidates an in-flight capture claim", () => {
    const f = fixture();
    const held = f.claim(f.awaiting());
    f.tx((tx) =>
      requestProviderAccountProfileRevocationInTransaction(tx, {
        ...f.scope,
        now: Date.now(),
      }),
    );
    expect(getProviderAccountProfileRevocation(f.db, f.scope)).not.toBeNull();
    expect(
      getProviderAccountProfileAuthRun(f.db, held.run.runId),
    ).toMatchObject({
      phase: "closing",
      captureClaimToken: null,
      releasedAt: null,
    });
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity,
          authCaptureClaim: held.claim,
        }),
      ),
    ).toThrow();
    expect(f.db.select().from(providerAccountBindings).all()).toEqual([]);
  });

  it("does not confuse physical profile revoke acknowledgement with native quiescence", () => {
    const f = fixture();
    const run = f.dispatch(f.freeze(f.prepare()));
    const now = Date.now();
    f.tx((tx) =>
      requestProviderAccountProfileRevocationInTransaction(tx, {
        ...f.scope,
        now,
      }),
    );
    f.tx((tx) =>
      acknowledgeProviderAccountProfileRevocationInTransaction(tx, {
        ...f.scope,
        requestedAt: now,
        now,
      }),
    );
    const held = getProviderAccountProfileAuthRun(f.db, run.runId)!;
    expect(held).toMatchObject({
      phase: "closing",
      nativeState: null,
      releasedAt: null,
      quiescentAt: null,
    });
    const proven = f.tx((tx) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(held, epoch),
        evidence: f.retirement(held, now),
        cleanupClaim: null,
        state: "awaiting_capture",
        now,
      }),
    ).run;
    f.tx((tx) =>
      acknowledgeProviderAccountProfileRevocationInTransaction(tx, {
        ...f.scope,
        requestedAt: now,
        now,
      }),
    );
    expect(getProviderAccountProfileAuthRun(f.db, run.runId)).toMatchObject({
      phase: "cancelled",
      nativeState: "awaiting_capture",
      reason: "revoked",
      quiescentAt: proven.quiescentAt,
      releasedAt: now,
    });
    expect(getProviderAccountProfileRevocation(f.db, f.scope)?.appliedAt).toBe(
      now,
    );
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity,
        }),
      ),
    ).toThrow();
  });

  it("quarantines expired capture claims and fences callbacks from the old server epoch", () => {
    const f = fixture();
    const held = f.claim(f.awaiting(), f.now + 5);
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity,
          authCaptureClaim: held.claim,
        }),
      ),
    ).toThrow();
    const quarantined = f.tx((tx) =>
      quarantineProviderAccountProfileAuthRunsInTransaction(tx, {
        ownerServerEpoch: ownerAfterRestart,
        now: f.now + 6,
        limit: 16,
      }),
    );
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0]).toMatchObject({
      phase: "uncertain",
      ownerServerEpoch: ownerAfterRestart,
      releasedAt: null,
      captureClaimToken: null,
    });
    expect(() =>
      f.tx((tx) =>
        recordProviderAccountProfileAuthKeeperRetirementInTransaction(tx, {
          run: providerAccountProfileAuthRunRef(held.run, epoch),
          evidence: f.retirement(held.run, f.now + 7),
          cleanupClaim: null,
          state: "awaiting_capture",
          now: f.now + 7,
        }),
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity,
        }),
      ),
    ).toThrow();
  });

  it("requires the new server process epoch even before the bounded repair reaches a row", () => {
    const f = fixture();
    const oldReserved = f.freeze(f.prepare());
    const readByNewServer = getProviderAccountProfileAuthRun(
      f.db,
      oldReserved.runId,
    )!;
    expect(() =>
      providerAccountProfileAuthRunRef(readByNewServer, ownerAfterRestart),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
    expect(getProviderAccountProfileAuthRun(f.db, oldReserved.runId)).toEqual(
      oldReserved,
    );
    const repaired = f.tx((tx) =>
      quarantineProviderAccountProfileAuthRunsInTransaction(tx, {
        ownerServerEpoch: ownerAfterRestart,
        now: f.now + 2,
        limit: 16,
      }),
    )[0]!;
    expect(
      f.tx((tx) =>
        claimProviderAccountProfileAuthDispatchInTransaction(tx, {
          run: providerAccountProfileAuthRunRef(repaired, ownerAfterRestart),
          now: f.now + 3,
        }),
      ).claimed,
    ).toBe(false);
    expect(() =>
      f.tx((tx) =>
        claimProviderAccountProfileAuthDispatchInTransaction(tx, {
          run: providerAccountProfileAuthRunRef(oldReserved, epoch),
          now: f.now + 3,
        }),
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
    expect(getActiveProviderAccountProfileAuthRun(f.db, f.scope)).toMatchObject(
      {
        phase: "uncertain",
        dispatchClaimedAt: null,
        releasedAt: null,
      },
    );
  });

  it("keeps current live waiting runs and uncertain runs locked without restarting auth", () => {
    const f = fixture();
    const dispatched = f.dispatch(f.freeze(f.prepare()));
    const waiting = f.tx((tx) =>
      recordProviderAccountProfileAuthObservationInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(dispatched, epoch),
        observation: { state: "waiting", quiescent: false },
        now: f.now + 3,
      }),
    ).run;
    expect(
      f.tx((tx) =>
        quarantineProviderAccountProfileAuthRunsInTransaction(tx, {
          ownerServerEpoch: epoch,
          now: f.now + 4,
          limit: 16,
        }),
      ),
    ).toEqual([]);
    const uncertain = f.tx((tx) =>
      markProviderAccountProfileAuthUncertainInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(waiting, epoch),
        now: f.now + 4,
      }),
    );
    expect(uncertain).toMatchObject({ phase: "uncertain", releasedAt: null });
    expect(() =>
      f.tx((tx) =>
        prepareProviderAccountProfileAuthRunInTransaction(tx, {
          ...f.args,
          clientRequestId: "retry-start",
        }),
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
  });

  it("uses frozen old-host scope for cancellation after the environment moves", () => {
    const f = fixture();
    const run = f.dispatch(f.freeze(f.prepare()));
    f.db
      .update(environments)
      .set({ hostId: "other-host" })
      .where(eq(environments.id, f.args.environmentId))
      .run();
    const moved = f.tx((tx) =>
      recordProviderAccountProfileAuthObservationInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(run, epoch),
        observation: { state: "waiting", quiescent: false },
        now: f.now + 3,
      }),
    );
    expect(moved.canReturnPrompt).toBe(false);
    expect(moved.run).toMatchObject({
      phase: "uncertain",
      nativeState: "waiting",
      reason: "context_changed",
    });
    const closing = f.tx((tx) =>
      requestProviderAccountProfileAuthCancellationInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(moved.run, epoch),
        now: f.now + 3,
      }),
    );
    const cancelled = f.tx((tx) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(closing, epoch),
        evidence: f.retirement(closing, f.now + 4),
        cleanupClaim: null,
        state: "cancelled",
        now: f.now + 4,
      }),
    ).run;
    expect(cancelled).toMatchObject({
      hostId: "auth-host",
      hostSessionId: "auth-session",
      releasedAt: f.now + 4,
    });
  });

  it("suppresses a late waiting prompt after the writer deadline without releasing the lock", () => {
    const f = fixture();
    const run = f.dispatch(f.freeze(f.prepare()));
    const result = f.tx((tx) =>
      recordProviderAccountProfileAuthObservationInTransaction(tx, {
        run: providerAccountProfileAuthRunRef(run, epoch),
        observation: { state: "waiting", quiescent: false },
        now: run.deadlineAt + 1,
      }),
    );
    expect(result.canReturnPrompt).toBe(false);
    expect(result.run).toMatchObject({
      phase: "uncertain",
      nativeState: "waiting",
      reason: "deadline_expired",
      quiescentAt: null,
      releasedAt: null,
    });
    expect(getActiveProviderAccountProfileAuthRun(f.db, f.scope)?.runId).toBe(
      run.runId,
    );
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity,
        }),
      ),
    ).toThrow();
  });

  it("rejects unsafe generation and fabricated native phases before recording metadata", () => {
    const f = fixture();
    const run = f.dispatch(f.freeze(f.prepare()));
    expect(() =>
      f.tx((tx) =>
        recordProviderAccountProfileAuthObservationInTransaction(tx, {
          run: {
            ...providerAccountProfileAuthRunRef(run, epoch),
            generation: Number.MAX_SAFE_INTEGER + 1,
          },
          observation: { state: "waiting", quiescent: false },
          now: f.now + 3,
        }),
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
    for (const observation of [
      { state: "captured", quiescent: true },
      { state: "waiting", quiescent: true },
    ]) {
      expect(() =>
        f.tx((tx) =>
          Reflect.apply(
            recordProviderAccountProfileAuthObservationInTransaction,
            undefined,
            [
              tx,
              {
                run: providerAccountProfileAuthRunRef(run, epoch),
                observation,
                now: f.now + 3,
              },
            ],
          ),
        ),
      ).toThrow(ProviderAccountProfileAuthRunStateError);
    }
    expect(getProviderAccountProfileAuthRun(f.db, run.runId)).toEqual(run);
    expect(f.db.select().from(providerAccountBindings).all()).toEqual([]);
  });

  it("rejects unsafe capture lease and fence generations without granting capture", () => {
    const f = fixture();
    const noHistory = getProviderAccountProfileAuthCaptureFence(f.db, f.scope);
    expect(() =>
      f.tx((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          ...f.scope,
          identity,
          authCaptureFence: {
            ...noHistory,
            generation: Number.MAX_SAFE_INTEGER + 1,
          },
        }),
      ),
    ).toThrow();
    const run = f.awaiting();
    expect(() =>
      f.tx((tx) =>
        claimProviderAccountProfileAuthCaptureInTransaction(tx, {
          run: providerAccountProfileAuthRunRef(run, epoch),
          now: f.now + 4,
          leaseUntil: Number.MAX_SAFE_INTEGER + 1,
        }),
      ),
    ).toThrow(ProviderAccountProfileAuthRunStateError);
    expect(getProviderAccountProfileAuthRun(f.db, run.runId)).toEqual(run);
    expect(f.db.select().from(providerAccountBindings).all()).toEqual([]);
  });

  it("rejects auth prompt payloads structurally without storing them in any SQLite page", () => {
    const f = fixture();
    const run = f.dispatch(f.freeze(f.prepare()));
    const canary = "PRIVATE_DEVICE_CODE_AND_URL_CANARY";
    expect(() =>
      f.tx((tx) =>
        Reflect.apply(
          recordProviderAccountProfileAuthObservationInTransaction,
          undefined,
          [
            tx,
            {
              run: providerAccountProfileAuthRunRef(run, epoch),
              now: f.now + 3,
              observation: {
                state: "waiting",
                quiescent: false,
                prompt: {
                  userCode: canary,
                  verificationUrl: "https://example.test/" + canary,
                },
              },
            },
          ],
        ),
      ),
    ).toThrowError("Invalid account profile authentication metadata");
    expect(f.db.$client.serialize().includes(Buffer.from(canary))).toBe(false);
    expect(getProviderAccountProfileAuthRun(f.db, run.runId)).toEqual(run);
  });
});

it("refuses historical rewind before changing a populated provider profile authentication ledger or schema", () => {
  const f = fixture();
  const run = f.prepare();
  const schema = () =>
    f.db.$client
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
      )
      .all();
  const ledger = () =>
    f.db.$client
      .prepare("SELECT * FROM __drizzle_migrations ORDER BY id")
      .all();
  const beforeSchema = schema();
  const beforeLedger = ledger();
  expect(() => dropAgentTeamChatLaunchSchema(f.db)).toThrow(
    "Cannot rewind populated provider profile authentication runs",
  );
  expect(schema()).toEqual(beforeSchema);
  expect(ledger()).toEqual(beforeLedger);
  expect(getProviderAccountProfileAuthRun(f.db, run.runId)).toEqual(run);
  expect(f.db.$client.pragma("foreign_keys", { simple: true })).toBe(1);
  expect(f.db.$client.pragma("foreign_key_check")).toEqual([]);
});
it("looks up an idempotency key only within its exact frozen host, provider and profile", () => {
  const f = fixture();
  const run = f.prepare();
  const key = { ...f.scope, clientRequestId: f.args.clientRequestId };
  expect(getProviderAccountProfileAuthRunByClientKey(f.db, key)).toEqual(run);
  for (const patch of [
    { hostId: "other-host" },
    { providerId: "other-provider" },
    { profileId: "profile_44444444-4444-4444-8444-444444444444" },
    { clientRequestId: "missing-request" },
  ])
    expect(
      getProviderAccountProfileAuthRunByClientKey(f.db, { ...key, ...patch }),
    ).toBeNull();
});
