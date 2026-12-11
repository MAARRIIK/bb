import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { createHash } from "node:crypto";
import {
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperNativeRetirementEvidenceSchema,
  internalProviderAuthKeeperBindingAckSchema,
  internalProviderAuthKeeperBindingHashInput,
  internalProviderAuthKeeperNativeAdmissionSchema,
  internalProviderAuthKeeperNoCreatedEvidenceSchema,
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  claimProviderAccountProfileAuthCaptureInTransaction,
  settleProviderAccountProfileAuthQuiescentOrphanInTransaction,
  createConnection,
  migrate,
  acknowledgeProviderAccountProfileAuthKeeperResourceInTransaction,
  publishProviderAccountProfileAuthRun,
  getProviderAccountProfileAuthCleanupPreparationRenewalAuthority,
  providerAccountProfileAuthRuns,
  claimProviderAccountProfileAuthContextDispatchInTransaction,
  listProviderAccountProfileAuthRecoveryPage,
  markProviderAccountProfileAuthUncertainInTransaction,
  pinProviderAccountProfileAuthKeeperLeaseInTransaction,
  claimProviderAccountProfileAuthKeeperCleanupInTransaction,
  claimProviderAccountProfileAuthKeeperRenewalInTransaction,
  recordProviderAccountProfileAuthKeeperRetirementInTransaction,
  recordProviderAccountProfileAuthKeeperBindingAckInTransaction,
  quarantineProviderAccountProfileAuthRunsInTransaction,
  getProviderAccountProfileAuthRun,
  providerAccountProfileAuthKeeperMetadata,
  claimProviderAccountProfileAuthDispatchInTransaction,
  environments,
  failProviderAccountProfileAuthBeforeDispatchInTransaction,
  freezeProviderAccountProfileAuthContextInTransaction,
  getActiveProviderAccountProfileAuthRun,
  hostDaemonSessions,
  hosts,
  prepareProviderAccountProfileAuthRunInTransaction,
  providerAccountProfileAuthRunRef,
  recordProviderAccountProfileAuthObservationInTransaction,
  requestProviderAccountProfileAuthCancellationInTransaction,
  type DbConnection,
  type DbTransaction,
  type ProviderAccountProfileAuthRun,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";

const databases: DbConnection[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.$client.close();
});
const profileId = "profile_11111111-1111-4111-8111-111111111111";
const epoch = "11111111-1111-4111-8111-111111111111";
const bridgeEpoch = "22222222-2222-4222-8222-222222222222";
const fingerprint = "a".repeat(64);

function fixture(contextReady = true) {
  const db = createMigratedConnection();
  databases.push(db);
  const now = Date.now() - 10_000;
  db.insert(hosts)
    .values({
      id: "keeper-host",
      name: "keeper-host",
      type: "persistent",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(hostDaemonSessions)
    .values({
      id: "keeper-session",
      hostId: "keeper-host",
      instanceId: "33333333-3333-4333-8333-333333333333",
      credentialEnrollmentId: "credential-issued-original",
      hostName: "keeper-host",
      dataDir: "/tmp/auth-keeper-ledger-test",
      protocolVersion: 292,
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
      id: "keeper-env",
      hostId: "keeper-host",
      projectId: PERSONAL_PROJECT_ID,
      path: "/tmp/auth-keeper-ledger-test",
      status: "ready",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const scope = { hostId: "keeper-host", providerId: "codex", profileId };
  const tx = <T>(work: (connection: DbTransaction) => T) =>
    db.transaction(work, { behavior: "immediate" });
  const ref = (run: ProviderAccountProfileAuthRun) => providerAccountProfileAuthRunRef(run, epoch);
  const prepared = tx((connection) =>
    prepareProviderAccountProfileAuthRunInTransaction(connection, {
      ...scope,
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "keeper-env",
      hostSessionId: "keeper-session",
      clientRequestId: "first-request",
      ownerServerEpoch: epoch,
      deadlineAt: now + 600_000,
      launchDigest: "b".repeat(64),
      now,
    }),
  ).run;
  const attempted = tx((connection) =>
    claimProviderAccountProfileAuthContextDispatchInTransaction(connection, {
      run: ref(prepared),
      now: now + 1,
    }),
  ).run;
  const attempt = providerAccountProfileAuthKeeperMetadata(attempted).attempt;
  if (attempt === null) throw new Error("Attempt missing");
  const lease = {
    version: 1 as const,
    attemptPinHash: createHash("sha256")
      .update(
        internalProviderAuthKeeperHashInput(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
          attempt,
        ),
      )
      .digest("hex"),
    leaseId: "44444444-4444-4444-8444-444444444444",
    keeperIncarnation: "55555555-5555-4555-8555-555555555555",
    anchorIncarnation: "66666666-6666-4666-8666-666666666666",
    workerIncarnation: "77777777-7777-4777-8777-777777777777",
  };
  const reserved = contextReady
    ? tx((connection) =>
        freezeProviderAccountProfileAuthContextInTransaction(connection, {
          run: ref(attempted),
          leasePin: lease,
          bridgeEpoch,
          profileFingerprint: fingerprint,
          now: now + 1,
        }),
      )
    : tx((connection) =>
        pinProviderAccountProfileAuthKeeperLeaseInTransaction(connection, {
          run: ref(attempted),
          leasePin: lease,
          now: now + 1,
        }),
      );
  const dispatch = () =>
    tx((connection) =>
      claimProviderAccountProfileAuthDispatchInTransaction(connection, {
        run: ref(reserved),
        now: now + 2,
      }),
    ).run;
  const retirement = (run: ProviderAccountProfileAuthRun) => {
    const metadata = providerAccountProfileAuthKeeperMetadata(run);
    return internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse({
      kind: "native-retired",
      leaseId: lease.leaseId,
      keeperIncarnation: lease.keeperIncarnation,
      anchorIncarnation: lease.anchorIncarnation,
      workerIncarnation: lease.workerIncarnation,
      attemptPinHash: lease.attemptPinHash,
      binding: metadata.bindingIntent,
      terminalProofId: "88888888-8888-4888-8888-888888888888",
      retiredAt: now + 3,
      source: "owner-ipc",
      cleanupGrantId: null,
      cleanupAuthorityDigest: null,
    });
  };
  return { db, now, scope, tx, ref, prepared, reserved, dispatch, lease, retirement };
}

describe("provider profile auth keeper evidence boundaries", () => {
  it("keeps an unproven uncertain native owner reserved", () => {
    const f = fixture();
    const run = f.dispatch();
    const uncertain = f.tx((tx) => markProviderAccountProfileAuthUncertainInTransaction(tx, {
      run: f.ref(run), now: f.now + 3,
    }));
    expect(() => f.tx((tx) => settleProviderAccountProfileAuthQuiescentOrphanInTransaction(tx, {
      run: f.ref(uncertain), now: f.now + 4,
    }))).toThrow();
    expect(getActiveProviderAccountProfileAuthRun(f.db, f.scope)).toEqual(uncertain);
  });

  it("settles only the current quarantined capture proof and preserves its exact retirement CAS", () => {
    const f = fixture();
    const run = f.dispatch();
    const retired = f.tx((tx) => recordProviderAccountProfileAuthKeeperRetirementInTransaction(tx, {
      run: f.ref(run), evidence: f.retirement(run), cleanupClaim: null,
      state: "awaiting_capture", now: f.now + 4,
    })).run;
    const captured = f.tx((tx) => claimProviderAccountProfileAuthCaptureInTransaction(tx, {
      run: f.ref(retired), now: f.now + 5, leaseUntil: f.now + 20_000,
    })).run;
    expect(() => f.tx((tx) => settleProviderAccountProfileAuthQuiescentOrphanInTransaction(tx, {
      run: f.ref(captured), now: f.now + 6,
    }))).toThrow();
    const newEpoch = "99999999-9999-4999-8999-999999999999";
    const [quarantined] = f.tx((tx) => quarantineProviderAccountProfileAuthRunsInTransaction(tx, {
      ownerServerEpoch: newEpoch, now: f.now + 7, limit: 128,
    }));
    if (quarantined === undefined) throw new Error("Missing quarantined run");
    expect(() => f.tx((tx) => settleProviderAccountProfileAuthQuiescentOrphanInTransaction(tx, {
      run: f.ref(captured), now: f.now + 8,
    }))).toThrow();
    const settled = f.tx((tx) => settleProviderAccountProfileAuthQuiescentOrphanInTransaction(tx, {
      run: providerAccountProfileAuthRunRef(quarantined, newEpoch), now: f.now + 8,
    }));
    expect(settled).toMatchObject({
      phase: "failed", releasedAt: f.now + 8, keeperRetirementProof: retired.keeperRetirementProof,
      captureClaimToken: null, captureLeaseUntil: null,
    });
    expect(getActiveProviderAccountProfileAuthRun(f.db, f.scope)).toBeNull();
    expect(f.tx((tx) => settleProviderAccountProfileAuthQuiescentOrphanInTransaction(tx, {
      run: providerAccountProfileAuthRunRef(settled, newEpoch), now: f.now + 9,
    }))).toEqual(settled);
  });
  it("retains exclusion when cancellation follows a successful context", () => {
    const f = fixture();
    const cancelled = f.tx((connection) =>
      requestProviderAccountProfileAuthCancellationInTransaction(connection, {
        run: f.ref(f.reserved),
        now: f.now + 2,
      }),
    );
    expect(cancelled.releasedAt).toBeNull();
    expect(cancelled.quiescentAt).toBeNull();
    expect(getActiveProviderAccountProfileAuthRun(f.db, f.scope)?.runId).toBe(f.reserved.runId);
  });

  it("does not prove an existing context worker absent from undispatched native start", () => {
    const f = fixture();
    expect(() =>
      f.tx((connection) =>
        failProviderAccountProfileAuthBeforeDispatchInTransaction(connection, {
          run: f.ref(f.reserved),
          now: f.now + 2,
        }),
      ),
    ).toThrow();
    expect(getActiveProviderAccountProfileAuthRun(f.db, f.scope)?.releasedAt).toBeNull();
  });

  it("does not release a dispatched run from a terminal Boolean alone", () => {
    const f = fixture();
    const run = f.dispatch();
    const result = f.tx((connection) =>
      recordProviderAccountProfileAuthObservationInTransaction(connection, {
        run: f.ref(run),
        observation: { state: "cancelled", quiescent: true },
        now: f.now + 3,
      }),
    );
    expect(result.run.quiescentAt).toBeNull();
    expect(result.run.releasedAt).toBeNull();
    expect(getActiveProviderAccountProfileAuthRun(f.db, f.scope)?.runId).toBe(run.runId);
  });

  it("does not grant capture from awaiting-capture Boolean without physical evidence", () => {
    const f = fixture();
    const run = f.dispatch();
    const result = f.tx((connection) =>
      recordProviderAccountProfileAuthObservationInTransaction(connection, {
        run: f.ref(run),
        observation: { state: "awaiting_capture", quiescent: true },
        now: f.now + 3,
      }),
    );
    expect(() =>
      f.tx((connection) =>
        claimProviderAccountProfileAuthCaptureInTransaction(connection, {
          run: f.ref(result.run),
          now: f.now + 4,
          leaseUntil: f.now + 30_000,
        }),
      ),
    ).toThrow();
    expect(result.run.quiescentAt).toBeNull();
  });
});

describe("provider profile auth keeper immutable pins", () => {
  it("preserves original attempt epoch and stable lease while recovery ownership moves", () => {
    const f = fixture();
    const original = providerAccountProfileAuthKeeperMetadata(f.reserved);
    const nextEpoch = "99999999-9999-4999-8999-999999999999";
    const changed = f.tx((connection) =>
      quarantineProviderAccountProfileAuthRunsInTransaction(connection, {
        ownerServerEpoch: nextEpoch,
        now: f.now + 3,
        limit: 1,
      }),
    )[0];
    expect(changed?.ownerServerEpoch).toBe(nextEpoch);
    if (changed === undefined) throw new Error("Quarantine missing");
    const recovered = providerAccountProfileAuthKeeperMetadata(changed);
    expect(recovered.attempt).toEqual(original.attempt);
    expect(recovered.lease).toEqual(original.lease);
    expect(recovered.attempt?.originalOwnerServerEpoch).toBe(epoch);
  });

  it("persists binding intent before dispatch while actual acknowledgement remains absent", () => {
    const f = fixture();
    const run = f.dispatch();
    const keeper = providerAccountProfileAuthKeeperMetadata(run);
    expect(keeper.bindingIntent).toEqual({
      ownerServerEpoch: epoch,
      runId: run.runId,
      generation: run.generation,
      bridgeEpoch,
      deadlineAt: run.deadlineAt,
    });
    expect(keeper.bindingAck).toBeNull();
    expect(keeper.retirementProof).toBeNull();
    expect(run.quiescentAt).toBeNull();
    expect(run.releasedAt).toBeNull();
  });

  it("rejects a changed native retirement binding without mutating exclusion", () => {
    const f = fixture();
    const run = f.dispatch();
    const evidence = f.retirement(run);
    const binding = evidence.binding;
    if (binding === null) throw new Error("Binding missing");
    expect(() =>
      f.tx((connection) =>
        recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
          run: f.ref(run),
          evidence: {
            ...evidence,
            binding: { ...binding, generation: run.generation + 1 },
          },
          cleanupClaim: null,
          state: "awaiting_capture",
          now: f.now + 4,
        }),
      ),
    ).toThrow();
    const unchanged = getProviderAccountProfileAuthRun(f.db, run.runId);
    expect(unchanged?.quiescentAt).toBeNull();
    expect(unchanged?.releasedAt).toBeNull();
    expect(unchanged?.keeperRetirementProof).toBeNull();
  });

  it("applies exact live-owner retirement once and grants capture only from that proof", () => {
    const f = fixture();
    const run = f.dispatch();
    const evidence = f.retirement(run);
    const result = f.tx((connection) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
        run: f.ref(run),
        evidence,
        cleanupClaim: null,
        state: "awaiting_capture",
        now: f.now + 4,
      }),
    );
    expect(result.applied).toBe(true);
    expect(result.proof.retirementCas.proofRef).toEqual({
      kind: "native-retired",
      id: evidence.terminalProofId,
    });
    const replay = f.tx((connection) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
        run: f.ref(result.run),
        evidence,
        cleanupClaim: null,
        state: "awaiting_capture",
        now: f.now + 5,
      }),
    );
    expect(replay.applied).toBe(false);
    expect(replay.proof).toEqual(result.proof);
    const claimed = f.tx((connection) =>
      claimProviderAccountProfileAuthCaptureInTransaction(connection, {
        run: f.ref(replay.run),
        now: f.now + 6,
        leaseUntil: f.now + 20_000,
      }),
    );
    expect(claimed.run.phase).toBe("capturing");
    expect(claimed.run.keeperRetirementProof).toBe(result.run.keeperRetirementProof);
  });
});

describe("provider profile keeper stored proof and cleanup CAS", () => {
  it("cancels a proven awaiting-capture run using its stored exact retirement CAS", () => {
    const f = fixture();
    const run = f.dispatch();
    const result = f.tx((connection) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
        run: f.ref(run),
        evidence: f.retirement(run),
        cleanupClaim: null,
        state: "awaiting_capture",
        now: f.now + 4,
      }),
    );
    const cancelled = f.tx((connection) =>
      requestProviderAccountProfileAuthCancellationInTransaction(connection, {
        run: f.ref(result.run),
        now: f.now + 5,
      }),
    );
    expect(cancelled.phase).toBe("cancelled");
    expect(cancelled.releasedAt).toBe(f.now + 5);
    expect(cancelled.keeperRetirementProof).toBe(result.run.keeperRetirementProof);
  });

  it("retains an uncertain cleanup reservation and does not rotate an unexpired exact grant", () => {
    const f = fixture(false);
    const first = f.tx((connection) =>
      claimProviderAccountProfileAuthKeeperCleanupInTransaction(connection, {
        run: f.ref(f.reserved),
        currentHostSessionId: "keeper-session",
        bindingObservation: { kind: "observed", binding: null },
        now: f.now + 2,
        expiresAt: f.now + 20_000,
      }),
    );
    const second = f.tx((connection) =>
      claimProviderAccountProfileAuthKeeperCleanupInTransaction(connection, {
        run: f.ref(first.run),
        currentHostSessionId: "keeper-session",
        bindingObservation: { kind: "observed", binding: null },
        now: f.now + 3,
        expiresAt: f.now + 25_000,
      }),
    );
    expect(second.claim).toEqual(first.claim);
    expect(second.run.releasedAt).toBeNull();
    expect(second.run.quiescentAt).toBeNull();
    expect(second.run.keeperRetirementProof).toBeNull();
  });

  it("releases only an exact no-created fact and issues one tagged successor renewal", () => {
    const f = fixture(false);
    const cleanup = f.tx((connection) =>
      claimProviderAccountProfileAuthKeeperCleanupInTransaction(connection, {
        run: f.ref(f.reserved),
        currentHostSessionId: "keeper-session",
        bindingObservation: { kind: "observed", binding: null },
        now: f.now + 2,
        expiresAt: f.now + 20_000,
      }),
    );
    const grant = cleanup.claim.grant;
    const payload = {
      version: 2,
      kind: "no-create",
      attemptPinHash: grant.attemptPinHash,
      leasePinHash: grant.leasePinHash,
      fenceDecisionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      winnerGrant: grant,
      operationAdmittedAt: f.now + 3,
    };
    const evidence = internalProviderAuthKeeperNoCreatedEvidenceSchema.parse({
      version: 2,
      kind: "no-created",
      decision: {
        ...payload,
        kind: "no-create-decision",
        winnerCommitDigest: createHash("sha256")
          .update(
            internalProviderAuthKeeperHashInput(
              INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.noCreateFence,
              payload,
            ),
          )
          .digest("hex"),
        mac: "a".repeat(64),
      },
      grantId: grant.grantId,
      currentEnrollmentId: grant.currentEnrollmentId,
      currentHostSessionId: grant.currentHostSessionId,
      currentDaemonIncarnation: grant.currentDaemonIncarnation,
      cleanupAuthorityDigest: createHash("sha256")
        .update(
          internalProviderAuthKeeperHashInput(
            INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.cleanupAuthority,
            grant,
          ),
        )
        .digest("hex"),
      attestedAt: f.now + 4,
      operationAdmittedAt: f.now + 3,
      mac: "b".repeat(64),
    });
    expect(() =>
      f.tx((connection) =>
        recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
          run: f.ref(cleanup.run),
          evidence: { ...evidence, currentHostSessionId: "changed-session" },
          cleanupClaim: cleanup.claim,
          state: "failed",
          now: f.now + 5,
        }),
      ),
    ).toThrow();
    expect(getProviderAccountProfileAuthRun(f.db, cleanup.run.runId)?.releasedAt).toBeNull();
    const settled = f.tx((connection) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
        run: f.ref(cleanup.run),
        evidence,
        cleanupClaim: cleanup.claim,
        state: "failed",
        now: f.now + 5,
      }),
    );
    expect(settled.proof.retirementCas.proofRef).toEqual({
      kind: "no-created",
      id: evidence.decision.fenceDecisionId,
    });
    expect(settled.run.releasedAt).toBe(f.now + 5);
    expect(settled.run.nativeState).toBeNull();
    expect(() =>
      f.tx((connection) =>
        claimProviderAccountProfileAuthCaptureInTransaction(connection, {
          run: f.ref(settled.run),
          now: f.now + 6,
          leaseUntil: f.now + 20_000,
        }),
      ),
    ).toThrow();
    const nextPrepared = f.tx((connection) =>
      prepareProviderAccountProfileAuthRunInTransaction(connection, {
        ...f.scope,
        projectId: PERSONAL_PROJECT_ID,
        environmentId: "keeper-env",
        hostSessionId: "keeper-session",
        clientRequestId: "next-request",
        ownerServerEpoch: epoch,
        deadlineAt: f.now + 600_000,
        launchDigest: "b".repeat(64),
        now: f.now + 6,
      }),
    ).run;
    const next = f.tx((connection) =>
      claimProviderAccountProfileAuthContextDispatchInTransaction(connection, {
        run: f.ref(nextPrepared),
        now: f.now + 7,
      }),
    ).run;
    expect(() => getProviderAccountProfileAuthCleanupPreparationRenewalAuthority(f.db, {
      run: f.ref(next), now: f.now + 7,
    })).toThrow();
    const renewed = f.tx((connection) =>
      claimProviderAccountProfileAuthKeeperRenewalInTransaction(connection, {
        previousRun: f.ref(settled.run),
        nextRun: f.ref(next),
        currentHostSessionId: "keeper-session",
        now: f.now + 7,
        expiresAt: f.now + 25_000,
      }),
    );
    expect(getProviderAccountProfileAuthCleanupPreparationRenewalAuthority(f.db, {
      run: f.ref(next), now: f.now + 8,
    })?.grant).toEqual(renewed.grant);
    expect(renewed.grant.previousProof.kind).toBe("no-created");
    expect(renewed.grant.previousProof.id).toBe(evidence.decision.fenceDecisionId);
    expect(renewed.grant.previousProof.retirementCasId).toBe(
      settled.proof.retirementCas.retirementCasId,
    );
    const replay = f.tx((connection) =>
      claimProviderAccountProfileAuthKeeperRenewalInTransaction(connection, {
        previousRun: f.ref(renewed.run),
        nextRun: f.ref(next),
        currentHostSessionId: "keeper-session",
        now: f.now + 8,
        expiresAt: f.now + 29_000,
      }),
    );
    expect(replay.grant).toEqual(renewed.grant);
  });
});

it("selects all unacknowledged proofs and only latest uncertain recovery rows", () => {
  const f = fixture();
  const dispatched = f.dispatch();
  expect(
    listProviderAccountProfileAuthRecoveryPage(f.db, { afterRunId: null, limit: 128 }),
  ).toEqual([]);
  const proof = f.tx((connection) =>
    recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
      run: f.ref(dispatched),
      evidence: f.retirement(dispatched),
      cleanupClaim: null,
      state: "failed",
      now: f.now + 4,
    }),
  );
  expect(proof.run.releasedAt).not.toBeNull();
  const page = listProviderAccountProfileAuthRecoveryPage(f.db, { afterRunId: null, limit: 128 });
  expect(page.map((run) => run.runId)).toEqual([proof.run.runId]);
  expect(
    listProviderAccountProfileAuthRecoveryPage(f.db, { afterRunId: proof.run.runId, limit: 128 }),
  ).toEqual([]);
  const successor = f.tx((connection) =>
    prepareProviderAccountProfileAuthRunInTransaction(connection, {
      ...f.scope,
      projectId: PERSONAL_PROJECT_ID,
      environmentId: "keeper-env",
      hostSessionId: "keeper-session",
      clientRequestId: "next-for-recovery",
      ownerServerEpoch: epoch,
      deadlineAt: f.now + 600_000,
      launchDigest: "b".repeat(64),
      now: f.now + 5,
    }),
  ).run;
  expect(
    listProviderAccountProfileAuthRecoveryPage(f.db, { afterRunId: null, limit: 128 }).map((run) => run.runId),
  ).toEqual([proof.run.runId]);
  const uncertain = f.tx((connection) =>
    markProviderAccountProfileAuthUncertainInTransaction(connection, {
      run: f.ref(successor),
      now: f.now + 6,
    }),
  );
  expect(
    listProviderAccountProfileAuthRecoveryPage(f.db, { afterRunId: null, limit: 128 }).map(
      (run) => run.runId,
    ),
  ).toEqual([proof.run.runId, uncertain.runId].sort());
});

it("does not grant uncertain-binding cleanup after the durable start-dispatch intent", () => {
  const f = fixture();
  const run = f.dispatch();
  expect(() =>
    f.tx((connection) =>
      claimProviderAccountProfileAuthKeeperCleanupInTransaction(connection, {
        run: f.ref(run),
        currentHostSessionId: "keeper-session",
        bindingObservation: { kind: "uncertain" },
        now: f.now + 3,
        expiresAt: f.now + 20_000,
      }),
    ),
  ).toThrow();
  expect(getProviderAccountProfileAuthRun(f.db, run.runId)?.keeperCleanupClaim).toBeNull();
  expect(getProviderAccountProfileAuthRun(f.db, run.runId)?.releasedAt).toBeNull();
});

function bindingAckFor(f: ReturnType<typeof fixture>, run: ProviderAccountProfileAuthRun) {
  const keeper = providerAccountProfileAuthKeeperMetadata(run);
  if (keeper.bindingIntent === null) throw new Error("Binding intent missing");
  const admission = internalProviderAuthKeeperNativeAdmissionSchema.parse({
    hostId: run.hostId,
    hostSessionId: run.hostSessionId,
    providerId: run.providerId,
    profileId: run.profileId,
    profileFingerprint: run.profileFingerprint,
    runId: run.runId,
    generation: run.generation,
    bridgeEpoch: run.bridgeEpoch,
    deadlineAt: run.deadlineAt,
  });
  return internalProviderAuthKeeperBindingAckSchema.parse({
    attemptPinHash: f.lease.attemptPinHash,
    leasePinHash: createHash("sha256")
      .update(
        internalProviderAuthKeeperHashInput(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
          f.lease,
        ),
      )
      .digest("hex"),
    ack: {
      kind: "bound-deadline",
      leaseId: f.lease.leaseId,
      anchorIncarnation: f.lease.anchorIncarnation,
      workerIncarnation: f.lease.workerIncarnation,
      deadlineAt: run.deadlineAt,
      digest: createHash("sha256")
        .update(internalProviderAuthKeeperBindingHashInput(keeper.bindingIntent, admission))
        .digest("hex"),
    },
  });
}

it("uses authenticated unbound observation for exact null-target native retirement without inventing bind ACK", () => {
  const f = fixture();
  const run = f.dispatch();
  const intent = run.keeperBindingIntent;
  const lateAck = bindingAckFor(f, run);
  const claim = f.tx((connection) =>
    claimProviderAccountProfileAuthKeeperCleanupInTransaction(connection, {
      run: f.ref(run),
      currentHostSessionId: "keeper-session",
      bindingObservation: { kind: "observed", binding: null },
      now: f.now + 3,
      expiresAt: f.now + 20_000,
    }),
  );
  const evidence = internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse({
    ...f.retirement(run),
    binding: null,
    source: "cleanup-uds",
    cleanupGrantId: claim.claim.grant.grantId,
    cleanupAuthorityDigest: createHash("sha256")
      .update(
        internalProviderAuthKeeperHashInput(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.cleanupAuthority,
          claim.claim.grant,
        ),
      )
      .digest("hex"),
  });
  const retired = f.tx((connection) =>
    recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
      run: f.ref(claim.run),
      evidence,
      cleanupClaim: claim.claim,
      state: "failed",
      now: f.now + 4,
    }),
  );
  expect(retired.run.releasedAt).toBe(f.now + 4);
  expect(retired.run.keeperBindingIntent).toBe(intent);
  expect(retired.run.keeperBindingAck).toBeNull();
  expect(retired.proof.evidence.kind).toBe("native-retired");
  expect(() =>
    f.tx((connection) =>
      claimProviderAccountProfileAuthCaptureInTransaction(connection, {
        run: f.ref(retired.run),
        now: f.now + 5,
        leaseUntil: f.now + 20_000,
      }),
    ),
  ).toThrow();
  expect(() =>
    f.tx((connection) =>
      recordProviderAccountProfileAuthKeeperBindingAckInTransaction(connection, {
        run: f.ref(retired.run),
        bindingAck: lateAck,
        now: f.now + 5,
      }),
    ),
  ).toThrow();
  expect(getProviderAccountProfileAuthRun(f.db, run.runId)?.keeperBindingAck).toBeNull();
});

it("rejects observed-null cleanup against an already persisted actual binding ACK", () => {
  const f = fixture();
  const run = f.dispatch();
  const bound = f.tx((connection) =>
    recordProviderAccountProfileAuthKeeperBindingAckInTransaction(connection, {
      run: f.ref(run),
      bindingAck: bindingAckFor(f, run),
      now: f.now + 3,
    }),
  );
  expect(() =>
    f.tx((connection) =>
      claimProviderAccountProfileAuthKeeperCleanupInTransaction(connection, {
        run: f.ref(bound),
        currentHostSessionId: "keeper-session",
        bindingObservation: { kind: "observed", binding: null },
        now: f.now + 4,
        expiresAt: f.now + 20_000,
      }),
    ),
  ).toThrow();
  expect(getProviderAccountProfileAuthRun(f.db, run.runId)?.keeperCleanupClaim).toBeNull();
  expect(getProviderAccountProfileAuthRun(f.db, run.runId)?.releasedAt).toBeNull();
});

function resourceAcknowledgmentFixture() {
  const f = fixture();
  const dispatched = f.dispatch();
  const retired = f.tx((connection) => recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
    run: f.ref(dispatched),
    evidence: f.retirement(dispatched),
    cleanupClaim: null,
    state: "failed",
    now: f.now + 4,
  }));
  const metadata = providerAccountProfileAuthKeeperMetadata(retired.run);
  if (metadata.attempt === null || metadata.lease === null) throw new Error("Keeper pins missing");
  const args = {
    runId: retired.run.runId,
    generation: retired.run.generation,
    attemptPinHash: metadata.lease.attemptPinHash,
    leasePinHash: createHash("sha256").update(internalProviderAuthKeeperHashInput(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin, metadata.lease)).digest("hex"),
    retirementCas: retired.proof.retirementCas,
    currentAuthority: {
      hostId: f.scope.hostId,
      currentEnrollmentId: "credential-issued-original",
      currentHostSessionId: "keeper-session",
      currentDaemonIncarnation: "33333333-3333-4333-8333-333333333333",
    },
    now: f.now + 5,
  };
  return { ...f, retired, args };
}

it("persists only resource completion while exact ACK replays preserve native proof and business CAS", () => {
  const f = resourceAcknowledgmentFixture();
  const before = f.retired.run;
  const acknowledged = f.tx((tx) => acknowledgeProviderAccountProfileAuthKeeperResourceInTransaction(tx, f.args));
  expect(acknowledged.keeperResourceAckAt).toBe(f.args.now);
  expect(f.ref(acknowledged)).toEqual(f.ref(before));
  expect(acknowledged.keeperRetirementProof).toBe(before.keeperRetirementProof);
  expect(acknowledged.releasedAt).toBe(before.releasedAt);
  expect(acknowledged.updatedAt).toBe(before.updatedAt);
  const replay = f.tx((tx) => acknowledgeProviderAccountProfileAuthKeeperResourceInTransaction(tx, { ...f.args, now: f.args.now + 1 }));
  expect(replay).toEqual(acknowledged);
  expect(listProviderAccountProfileAuthRecoveryPage(f.db, { afterRunId: null, limit: 128 })).toEqual([]);
});

it("rejects foreign ACK pins, CAS and current enrollment without marking completion", () => {
  const f = resourceAcknowledgmentFixture();
  const invalid = [
    { ...f.args, attemptPinHash: "c".repeat(64) },
    { ...f.args, leasePinHash: "d".repeat(64) },
    { ...f.args, generation: f.args.generation + 1 },
    { ...f.args, retirementCas: { ...f.args.retirementCas, retirementCasId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } },
    { ...f.args, retirementCas: { ...f.args.retirementCas, evidenceDigest: "e".repeat(64) } },
    { ...f.args, currentAuthority: { ...f.args.currentAuthority, hostId: "another-host" } },
    { ...f.args, currentAuthority: { ...f.args.currentAuthority, currentEnrollmentId: "another-credential" } },
    { ...f.args, currentAuthority: { ...f.args.currentAuthority, currentDaemonIncarnation: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } },
    { ...f.args, currentAuthority: { ...f.args.currentAuthority, currentHostSessionId: "missing-session" } },
  ];
  for (const args of invalid) {
    expect(() => f.tx((tx) => acknowledgeProviderAccountProfileAuthKeeperResourceInTransaction(tx, args))).toThrow();
    expect(getProviderAccountProfileAuthRun(f.db, f.args.runId)).toEqual(f.retired.run);
  }
});

it("retains pending resource obligations across unavailable host authority and restricted host deletion", () => {
  const f = resourceAcknowledgmentFixture();
  expect(() => f.db.delete(hosts).where(eq(hosts.id, f.scope.hostId)).run()).toThrow();
  expect(getProviderAccountProfileAuthRun(f.db, f.args.runId)).toEqual(f.retired.run);
  f.db.update(hosts).set({ destroyedAt: f.args.now }).where(eq(hosts.id, f.scope.hostId)).run();
  expect(() => f.tx((tx) => acknowledgeProviderAccountProfileAuthKeeperResourceInTransaction(tx, f.args))).toThrow();
  expect(getProviderAccountProfileAuthRun(f.db, f.args.runId)).toEqual(f.retired.run);
  expect(listProviderAccountProfileAuthRecoveryPage(f.db, { afterRunId: null, limit: 128 }).map((run) => run.runId)).toEqual([f.args.runId]);
});

it("rejects null-renewal publication over mixed private and legacy history atomically", () => {
  const f = resourceAcknowledgmentFixture();
  const now = f.now + 5;
  const legacy = {
    runId: "legacy-gap-after-private",
    hostId: f.scope.hostId,
    providerId: f.scope.providerId,
    profileId,
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "keeper-env",
    hostSessionId: "keeper-session",
    clientRequestId: "legacy-gap",
    requestHash: "a".repeat(64),
    generation: 2,
    ownerServerEpoch: epoch,
    phase: "cancelled" as const,
    reason: "not_dispatched" as const,
    createdAt: now,
    updatedAt: now,
    deadlineAt: now + 600_000,
    quiescentAt: now,
    finishedAt: now,
    releasedAt: now,
  };
  f.db.insert(providerAccountProfileAuthRuns).values(legacy).run();
  const before = f.db.select().from(providerAccountProfileAuthRuns).all();
  expect(() => publishProviderAccountProfileAuthRun(f.db, {
    ...f.scope,
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "keeper-env",
    hostSessionId: "keeper-session",
    clientRequestId: "cannot-skip-private-head",
    ownerServerEpoch: epoch,
    deadlineAt: now + 600_000,
    launchDigest: "b".repeat(64),
    now: now + 1,
  })).toThrow();
  expect(f.db.select().from(providerAccountProfileAuthRuns).all()).toEqual(before);
});

it("does not classify a historical private attempt as legacy from a not-dispatched reason", () => {
  const f = fixture();
  f.db.update(providerAccountProfileAuthRuns).set({
    phase: "cancelled",
    reason: "not_dispatched",
    contextDispatchClaimedAt: null,
    keeperLeasePin: null,
    bridgeEpoch: null,
    profileFingerprint: null,
    quiescentAt: f.now + 2,
    finishedAt: f.now + 2,
    releasedAt: f.now + 2,
    updatedAt: f.now + 2,
  }).where(eq(providerAccountProfileAuthRuns.runId, f.prepared.runId)).run();
  const before = getProviderAccountProfileAuthRun(f.db, f.prepared.runId);
  expect(before?.keeperAttemptPin).not.toBeNull();
  expect(() => publishProviderAccountProfileAuthRun(f.db, {
    ...f.scope,
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "keeper-env",
    hostSessionId: "keeper-session",
    clientRequestId: "private-is-not-legacy",
    ownerServerEpoch: epoch,
    deadlineAt: f.now + 600_000,
    launchDigest: "b".repeat(64),
    now: f.now + 3,
  })).toThrow();
  expect(getProviderAccountProfileAuthRun(f.db, f.prepared.runId)).toEqual(before);
});

it("preserves populated 196 proof, renewal and legacy history through resource ACK migration without backfill", () => {
  const f = resourceAcknowledgmentFixture();
  const successor = publishProviderAccountProfileAuthRun(f.db, {
    ...f.scope,
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "keeper-env",
    hostSessionId: "keeper-session",
    clientRequestId: "migration-successor",
    ownerServerEpoch: epoch,
    deadlineAt: f.now + 600_000,
    launchDigest: "b".repeat(64),
    now: f.now + 6,
  });
  expect(successor.renewalAuthority).not.toBeNull();
  f.db.insert(providerAccountProfileAuthRuns).values({
    runId: "resource-migration-legacy",
    hostId: f.scope.hostId,
    providerId: "codex",
    profileId: "profile_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "keeper-env",
    hostSessionId: "keeper-session",
    clientRequestId: "migration-legacy",
    requestHash: "a".repeat(64),
    generation: 1,
    ownerServerEpoch: epoch,
    phase: "cancelled",
    reason: "not_dispatched",
    createdAt: f.now,
    updatedAt: f.now + 1,
    deadlineAt: f.now + 600_000,
    quiescentAt: f.now + 1,
    finishedAt: f.now + 1,
    releasedAt: f.now + 1,
  }).run();
  const db = createConnection(":memory:");
  databases.push(db);
  const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  const markerIndex = migrations.findIndex((migration) => migration.sql.some((statement) => statement.includes("keeper_resource_ack_at")));
  const marker = migrations[markerIndex];
  if (marker === undefined || markerIndex < 2) throw new Error("Actual resource marker migration missing");
  expect(migrations[markerIndex - 1]?.hash).toBe("bd117acc054aada75b7041e5c1b25a848b52e37cea246a7c2aba81710f7320cc");
  expect(migrations[markerIndex - 2]?.hash).toBe("3d7d1f309bc5dbdff3e3b2ff7fcd87a4e990ed493cb5066906aa8a739a1cba14");
  db.$client.pragma("foreign_keys = OFF");
  db.$client.exec("CREATE TEMP TABLE bb_migration_local_host (id TEXT PRIMARY KEY); CREATE TEMP TABLE bb_migration_existing_installation (existing INTEGER NOT NULL); INSERT INTO bb_migration_existing_installation VALUES (0); CREATE TEMP TABLE bb_migration_queued_message_groups (id TEXT PRIMARY KEY, group_with_next INTEGER NOT NULL); CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC)");
  db.transaction(() => {
    for (const migration of migrations.slice(0, markerIndex)) {
      for (const statement of migration.sql) db.$client.exec(statement);
      db.$client.prepare("INSERT INTO __drizzle_migrations(hash,created_at) VALUES (?,?)").run(migration.hash, migration.folderMillis);
    }
  });
  db.$client.pragma("foreign_keys = ON");
  const rawRowsSchema = z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])));
  for (const table of ["hosts", "host_daemon_sessions", "environments", "provider_account_profile_auth_runs"]) {
    const columns = db.$client.prepare<[], { name: string }>(`PRAGMA table_info(${table})`).all().map((column) => column.name);
    expect(columns).not.toContain("keeper_resource_ack_at");
    const predicate = table === "hosts" ? "id = ?" : "host_id = ?";
    const projection = columns.map((column) => JSON.stringify(column)).join(",");
    const rows = rawRowsSchema.parse(f.db.$client.prepare(`SELECT ${projection} FROM ${table} WHERE ${predicate}`).all(f.scope.hostId));
    const insert = db.$client.prepare(`INSERT INTO ${table} (${projection}) VALUES (${columns.map(() => "?").join(",")})`);
    for (const row of rows) insert.run(...columns.map((column) => {
      const value = row[column];
      if (value === undefined) throw new Error("Raw historical value missing");
      return value;
    }));
  }
  const oldColumns = db.$client.prepare<[], { name: string }>("PRAGMA table_info(provider_account_profile_auth_runs)").all().map((column) => column.name);
  const oldRows = db.$client.prepare("SELECT * FROM provider_account_profile_auth_runs ORDER BY run_id").all();
  const oldHistory = db.$client.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all();
  const oldIndexes = db.$client.prepare("SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='provider_account_profile_auth_runs' ORDER BY name").all();
  const oldFks = db.$client.prepare("PRAGMA foreign_key_list(provider_account_profile_auth_runs)").all();
  migrate(db);
  const projection = oldColumns.map((column) => JSON.stringify(column)).join(",");
  expect(db.$client.prepare(`SELECT ${projection} FROM provider_account_profile_auth_runs ORDER BY run_id`).all()).toEqual(oldRows);
  expect(db.$client.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all().slice(0, oldHistory.length)).toEqual(oldHistory);
  expect(db.$client.prepare("SELECT count(*) AS count FROM __drizzle_migrations").get()).toEqual({ count: migrations.length });
  expect(db.$client.prepare("SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='provider_account_profile_auth_runs' ORDER BY name").all()).toEqual(oldIndexes);
  expect(db.$client.prepare("PRAGMA foreign_key_list(provider_account_profile_auth_runs)").all()).toEqual(oldFks);
  expect(db.$client.pragma("foreign_keys", { simple: true })).toBe(1);
  expect(db.$client.pragma("foreign_key_check")).toEqual([]);
  const restored = getProviderAccountProfileAuthRun(db, f.args.runId);
  expect(restored).toEqual(getProviderAccountProfileAuthRun(f.db, f.args.runId));
  expect(restored?.keeperResourceAckAt).toBeNull();
  expect(restored?.keeperRenewalGrant).not.toBeNull();
  expect(restored?.keeperRetirementProof).toBe(f.retired.run.keeperRetirementProof);
  expect(getProviderAccountProfileAuthRun(db, successor.run.runId)?.contextDispatchClaimedAt).not.toBeNull();
  const legacy = getProviderAccountProfileAuthRun(db, "resource-migration-legacy");
  expect(legacy?.keeperAttemptPin).toBeNull();
  expect(legacy?.keeperRetirementProof).toBeNull();
  expect(legacy?.keeperResourceAckAt).toBeNull();
  const page = listProviderAccountProfileAuthRecoveryPage(db, { afterRunId: null, limit: 128 });
  expect(page.map((run) => run.runId)).toEqual([f.args.runId]);
  migrate(db);
  expect(db.$client.prepare(`SELECT ${projection} FROM provider_account_profile_auth_runs ORDER BY run_id`).all()).toEqual(oldRows);
  expect(db.$client.prepare("SELECT count(*) AS count FROM __drizzle_migrations").get()).toEqual({ count: migrations.length });
});
