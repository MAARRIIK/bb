import { createHash } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  internalProviderAuthKeeperHashInput,
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  claimProviderAccountProfileAuthContextDispatchInTransaction,
  claimProviderAccountProfileAuthDispatchInTransaction,
  claimProviderAccountProfileAuthKeeperRenewalInTransaction,
  environments,
  freezeProviderAccountProfileAuthContextInTransaction,
  hostDaemonSessions,
  hosts,
  prepareProviderAccountProfileAuthRunInTransaction,
  providerAccountProfileAuthKeeperMetadata,
  providerAccountProfileAuthRunRef,
  recordProviderAccountProfileAuthKeeperRetirementInTransaction,
  type DbConnection,
  type DbTransaction,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";

const opened: DbConnection[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
});
it("denies the existing renewal issuance API when its successor context has not been claimed", () => {
  const db = createMigratedConnection();
  opened.push(db);
  const now = Date.now() - 10_000;
  const epoch = "11111111-1111-4111-8111-111111111111";
  db.insert(hosts)
    .values({
      id: "renewal-host",
      name: "renewal-host",
      type: "persistent",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(hostDaemonSessions)
    .values({
      id: "renewal-session",
      hostId: "renewal-host",
      instanceId: "22222222-2222-4222-8222-222222222222",
      credentialEnrollmentId: "test:renewal-host",
      hostName: "renewal-host",
      dataDir: "/tmp/auth-renewal-negative",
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
      id: "renewal-env",
      projectId: PERSONAL_PROJECT_ID,
      hostId: "renewal-host",
      path: "/tmp/auth-renewal-negative",
      status: "ready",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const args = {
    hostId: "renewal-host",
    providerId: "codex",
    profileId: "profile_33333333-3333-4333-8333-333333333333",
    projectId: PERSONAL_PROJECT_ID,
    environmentId: "renewal-env",
    hostSessionId: "renewal-session",
    clientRequestId: "renewal-first",
    ownerServerEpoch: epoch,
    deadlineAt: now + 500_000,
    launchDigest: "a".repeat(64),
    now,
  };
  const tx = <T>(work: (connection: DbTransaction) => T) =>
    db.transaction(work, { behavior: "immediate" });
  const first = tx((connection) =>
    prepareProviderAccountProfileAuthRunInTransaction(connection, args),
  ).run;
  const claimed = tx((connection) =>
    claimProviderAccountProfileAuthContextDispatchInTransaction(connection, {
      run: providerAccountProfileAuthRunRef(first, epoch),
      now: now + 1,
    }),
  ).run;
  const attempt = providerAccountProfileAuthKeeperMetadata(claimed).attempt;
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
      run: providerAccountProfileAuthRunRef(claimed, epoch),
      leasePin: lease,
      bridgeEpoch: "88888888-8888-4888-8888-888888888888",
      profileFingerprint: "b".repeat(64),
      now: now + 1,
    }),
  );
  const dispatched = tx((connection) =>
    claimProviderAccountProfileAuthDispatchInTransaction(connection, {
      run: providerAccountProfileAuthRunRef(frozen, epoch),
      now: now + 2,
    }),
  ).run;
  const previous = tx((connection) =>
    recordProviderAccountProfileAuthKeeperRetirementInTransaction(connection, {
      run: providerAccountProfileAuthRunRef(dispatched, epoch),
      evidence: {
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
      },
      cleanupClaim: null,
      state: "failed",
      now: now + 3,
    }),
  ).run;
  const next = tx((connection) =>
    prepareProviderAccountProfileAuthRunInTransaction(connection, {
      ...args,
      clientRequestId: "renewal-next",
      now: now + 4,
    }),
  ).run;
  expect(next.contextDispatchClaimedAt).toBeNull();
  expect(providerAccountProfileAuthKeeperMetadata(previous).retirementProof).not.toBeNull();
  expect(() =>
    tx((connection) =>
      claimProviderAccountProfileAuthKeeperRenewalInTransaction(connection, {
        previousRun: providerAccountProfileAuthRunRef(previous, epoch),
        nextRun: providerAccountProfileAuthRunRef(next, epoch),
        currentHostSessionId: "renewal-session",
        expiresAt: now + 20_000,
        now: now + 5,
      }),
    ),
  ).toThrow();
});
