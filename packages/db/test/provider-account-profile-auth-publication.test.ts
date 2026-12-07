import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperNativeRetirementEvidenceSchema,
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  claimProviderAccountProfileAuthDispatchInTransaction,
  environments,
  freezeProviderAccountProfileAuthContextInTransaction,
  getProviderAccountProfileAuthCleanupPreparationRenewalAuthority,
  getProviderAccountProfileAuthRun,
  hostDaemonSessions,
  hosts,
  providerAccountProfileAuthKeeperMetadata,
  providerAccountProfileAuthRunRef,
  providerAccountProfileAuthRuns,
  publishProviderAccountProfileAuthRun,
  recordProviderAccountProfileAuthKeeperRetirementInTransaction,
  type DbConnection,
  type DbTransaction,
  type ProviderAccountProfileAuthRun,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";

const opened: DbConnection[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
});
const epoch = "11111111-1111-4111-8111-111111111111";
function fixture() {
  const db = createMigratedConnection();
  opened.push(db);
  const now = Date.now() - 10_000;
  db.insert(hosts)
    .values({
      id: "publish-host",
      name: "publish-host",
      type: "persistent",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(hostDaemonSessions)
    .values({
      id: "publish-session",
      hostId: "publish-host",
      instanceId: "22222222-2222-4222-8222-222222222222",
      credentialEnrollmentId: "test:publish-host",
      hostName: "publish-host",
      dataDir: "/tmp/publish-auth",
      protocolVersion: 292,
      heartbeatIntervalMs: 1000,
      leaseTimeoutMs: 60_000,
      status: "active",
      leaseExpiresAt: now + 600_000,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(environments)
    .values({
      id: "publish-env",
      projectId: PERSONAL_PROJECT_ID,
      hostId: "publish-host",
      path: "/tmp/publish-auth",
      status: "ready",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const args = {
    hostId: "publish-host",
    providerId: "codex",
    profileId: "profile_33333333-3333-4333-8333-333333333333",
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "publish-env",
    hostSessionId: "publish-session",
    clientRequestId: "publish-first",
    ownerServerEpoch: epoch,
    deadlineAt: now + 500_000,
    launchDigest: "a".repeat(64),
    now,
  };
  const tx = <T>(work: (connection: DbTransaction) => T) =>
    db.transaction(work, { behavior: "immediate" });
  const ref = (run: ProviderAccountProfileAuthRun) => providerAccountProfileAuthRunRef(run, epoch);
  const settle = () => {
    const first = publishProviderAccountProfileAuthRun(db, args);
    const attempt = providerAccountProfileAuthKeeperMetadata(first.run).attempt;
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
    const frozen = tx((connection) =>
      freezeProviderAccountProfileAuthContextInTransaction(connection, {
        run: ref(first.run),
        bridgeEpoch: "88888888-8888-4888-8888-888888888888",
        profileFingerprint: "b".repeat(64),
        leasePin: lease,
        now: now + 1,
      }),
    );
    const dispatched = tx((connection) =>
      claimProviderAccountProfileAuthDispatchInTransaction(connection, {
        run: ref(frozen),
        now: now + 2,
      }),
    ).run;
    const evidence = internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse({
      kind: "native-retired",
      leaseId: lease.leaseId,
      keeperIncarnation: lease.keeperIncarnation,
      anchorIncarnation: lease.anchorIncarnation,
      workerIncarnation: lease.workerIncarnation,
      attemptPinHash: lease.attemptPinHash,
      binding: providerAccountProfileAuthKeeperMetadata(dispatched).bindingIntent,
      terminalProofId: "99999999-9999-4999-8999-999999999999",
      retiredAt: now + 3,
      source: "owner-ipc",
      cleanupGrantId: null,
      cleanupAuthorityDigest: null,
    });
    return tx((connection) =>
      recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
        run: ref(dispatched),
        evidence,
        cleanupClaim: null,
        state: "failed",
        now: now + 3,
      }),
    ).run;
  };
  return { db, now, args, tx, ref, settle };
}

it("publishes first prepare and context claim together and replays without a new context window", () => {
  const f = fixture();
  const first = publishProviderAccountProfileAuthRun(f.db, f.args);
  expect(first.created).toBe(true);
  expect(first.contextClaimed).toBe(true);
  expect(first.run.contextDispatchClaimedAt).toBe(f.now);
  expect(first.renewalAuthority).toBeNull();
  const replay = publishProviderAccountProfileAuthRun(f.db, {
    ...f.args,
    now: f.now + 1,
    deadlineAt: f.args.deadlineAt + 1,
  });
  expect(replay.created).toBe(false);
  expect(replay.contextClaimed).toBe(false);
  expect(replay.run).toEqual(first.run);
  expect(f.db.select().from(providerAccountProfileAuthRuns).all()).toHaveLength(1);
});

it("publishes one claimed successor and preserves its original historical renewal authority after expiry", () => {
  const f = fixture();
  const previous = f.settle();
  const next = publishProviderAccountProfileAuthRun(f.db, {
    ...f.args,
    clientRequestId: "publish-next",
    now: f.now + 4,
  });
  expect(next.contextClaimed).toBe(true);
  expect(next.renewalAuthority).not.toBeNull();
  const saved = getProviderAccountProfileAuthRun(f.db, previous.runId);
  expect(saved?.keeperRenewalGrant).not.toBeNull();
  expect(next.run.contextDispatchClaimedAt).toBe(f.now + 4);
  const historical = getProviderAccountProfileAuthCleanupPreparationRenewalAuthority(f.db, {
    run: f.ref(next.run),
    now: f.now + 40_000,
  });
  expect(historical).toEqual(next.renewalAuthority);
  expect(historical?.grant.currentEnrollmentId).toBe("test:publish-host");
  expect(historical?.grant.currentHostSessionId).toBe("publish-session");
  expect(historical?.grant.expiresAt).toBeLessThan(f.now + 40_000);
});

it("rolls back the new run and context claim if predecessor proof validation fails before renewal publication", () => {
  const f = fixture();
  const previous = f.settle();
  const proof = providerAccountProfileAuthKeeperMetadata(previous).retirementProof;
  if (proof === null) throw new Error("Proof missing");
  f.db
    .update(providerAccountProfileAuthRuns)
    .set({
      keeperRetirementProof: JSON.stringify({
        ...proof,
        retirementCas: { ...proof.retirementCas, evidenceDigest: "f".repeat(64) },
      }),
    })
    .where(eq(providerAccountProfileAuthRuns.runId, previous.runId))
    .run();
  expect(() =>
    publishProviderAccountProfileAuthRun(f.db, {
      ...f.args,
      clientRequestId: "publish-invalid",
      now: f.now + 4,
    }),
  ).toThrow();
  const rows = f.db.select().from(providerAccountProfileAuthRuns).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]?.runId).toBe(previous.runId);
  expect(rows[0]?.keeperRenewalGrant).toBeNull();
});
