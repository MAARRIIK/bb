import { afterEach, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  createConnection,
  listQuotaResetOperations,
  listQuotaResetAudit,
  readQuotaResetOperation,
  type DbConnection,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import {
  createQuotaResetService,
  type QuotaResetAdapter,
} from "../src/services/system/quota-reset.js";
import type { QuotaResetProof } from "@bb/domain";
type CodexBankedResetScope = {
  accountRef: string;
  binding: QuotaResetProof["billing"]["binding"];
  transport: QuotaResetProof["admittedTransport"];
  native: { cliVersion: string; platform: string; binarySha256: string };
};
const {
  createCodexBankedLimitResetsAdapter,
  CODEX_BANKED_RESET_CONTRACT,
  CODEX_BANKED_RESET_SCHEMA_PROVENANCE,
} = (await import(
  new URL(
    "../../../plugins/provider-codex/src/bridge/banked-limit-resets.js",
    import.meta.url,
  ).href
)) as {
  CODEX_BANKED_RESET_CONTRACT: { cliVersion: string };
  CODEX_BANKED_RESET_SCHEMA_PROVENANCE: {
    platform: string;
    binarySha256: string;
  };
  createCodexBankedLimitResetsAdapter(options: {
    scope: CodexBankedResetScope;
    assertCurrent: () => Promise<CodexBankedResetScope>;
    readOperation: (key: string) => Promise<QuotaResetProof | null>;
    now: () => number;
    connection: {
      request<T>(args: {
        method: string;
        params?: unknown;
        resultSchema: z.ZodType<T>;
      }): Promise<T>;
    };
  }): QuotaResetAdapter;
};
const NOW = 1_800_000_000_000;
const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "quota-ledger-")),
    path = join(directory, "ledger.sqlite");
  const template = createMigratedConnection();
  writeFileSync(path, template.$client.serialize());
  template.$client.close();
  const connections: DbConnection[] = [];
  const open = () => {
    const db = createConnection(path);
    connections.push(db);
    return db;
  };
  cleanup.push(() => {
    for (const db of connections) if (db.$client.open) db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let noop = false;
  let clock = NOW,
    used = 100,
    ordinary = false,
    fail = false,
    credits = 3,
    expires: number | null | undefined = Math.floor(NOW / 1000) + 3600,
    reset = Math.floor(NOW / 1000) + 3600;
  const calls: Array<{ method: string; params: unknown }> = [];
  const applied = new Set<string>();
  const scope: CodexBankedResetScope = {
    accountRef: "openai:chatgpt:workspace-a",
    transport: {
      leaseId: "lease-a",
      generation: 1,
      ownerId: "server-a",
      connectionEpoch: "connection-a",
    },
    native: {
      ...CODEX_BANKED_RESET_CONTRACT,
      ...CODEX_BANKED_RESET_SCHEMA_PROVENANCE,
    },
    binding: {
      bindingId: "binding-a",
      revision: 1,
      hostId: "host-a",
      providerId: "codex",
      identity: {
        evidenceVersion: 1,
        routeMode: "nativeDirect",
        assurance: "ephemeral-auth-owner-v1",
        profile: {
          kind: "registered",
          profileId: "profile_00000000-0000-4000-8000-000000000001",
          fingerprint: "a".repeat(64),
        },
        account: { id: "workspace-a", userId: "user-a" },
      },
    },
  };
  const service = (db: DbConnection, current = scope) =>
    createQuotaResetService({
      db,
      billing: { binding: current.binding, accountRef: current.accountRef },
      lease: {
        ...current.transport,
        verifiedIdentity: current.binding.identity,
        verifiedAt: clock,
        protocolVersion: "0.174.0",
      },
      now: () => clock,
      adapter: (readOperation) =>
        createCodexBankedLimitResetsAdapter({
          scope: current,
          assertCurrent: async () => current,
          readOperation,
          now: () => clock,
          connection: {
            async request<T>(args: {
              method: string;
              params?: unknown;
              resultSchema: z.ZodType<T>;
            }): Promise<T> {
              clock++;
              calls.push({ method: args.method, params: args.params });
              if (args.method === "account/read")
                return args.resultSchema.parse({
                  account: { type: "chatgpt" },
                  userId: "user-a",
                  requiresOpenaiAuth: true,
                });
              if (args.method === "account/rateLimits/read")
                return args.resultSchema.parse({
                  accountId: "workspace-a",
                  ordinaryUsageAllowed: ordinary,
                  rateLimits: {
                    limitId: "codex",
                    primary: {
                      usedPercent: used,
                      windowDurationMins: 300,
                      resetsAt: reset,
                    },
                    secondary: {
                      usedPercent: 37,
                      windowDurationMins: 10080,
                      resetsAt: reset + 604800,
                    },
                  },
                  rateLimitsByLimitId: null,
                  rateLimitResetCredits: {
                    availableCount: credits,
                    credits: [
                      {
                        id: "opaque-grant-" + credits,
                        resetType: "codexRateLimits",
                        status: "available",
                        grantedAt: Math.floor(NOW / 1000) - 100,
                        expiresAt: expires,
                        title: null,
                        description: null,
                      },
                    ],
                  },
                });
              if (args.method === "account/rateLimitResetCredit/consume") {
                const key = (args.params as { idempotencyKey: string })
                  .idempotencyKey;
                if (noop)
                  return args.resultSchema.parse({ outcome: "nothingToReset" });
                const prior = applied.has(key);
                if (!prior) {
                  applied.add(key);
                  credits--;
                  used = 0;
                  ordinary = true;
                }
                if (fail) throw new Error("PRIVATE-NATIVE-ERROR");
                return args.resultSchema.parse({
                  outcome: prior ? "alreadyRedeemed" : "reset",
                });
              }
              throw new Error("Unexpected native method");
            },
          },
        }),
    });
  return {
    open,
    service,
    scope,
    calls,
    applied,
    get credits() {
      return credits;
    },
    get clock() {
      return clock;
    },
    setNoop: (value: boolean) => (noop = value),
    setFail: (value: boolean) => (fail = value),
    setUsage: (u: number, o: boolean) => {
      used = u;
      ordinary = o;
      clock++;
    },
    setExpiry: (value: number | null | undefined) => (expires = value),
    setReset: (value: number) => (reset = value),
    tick: (ms: number) => (clock += ms),
  };
}
it("manual, auto and independent SQLite workers atomically claim one credit and one operation", async () => {
  const f = fixture(),
    a = f.open(),
    b = f.open();
  const [manual, auto] = await Promise.all([
    f.service(a).request("manual"),
    f.service(b).request("auto"),
  ]);
  expect(manual?.operationId).toBe(auto?.operationId);
  expect(f.applied.size).toBe(1);
  expect(f.credits).toBe(2);
  const ops = listQuotaResetOperations(b, f.scope.accountRef);
  expect(ops).toHaveLength(1);
  expect(ops[0].state).toBe("confirmed");
  expect(
    listQuotaResetAudit(a, ops[0].operationId).map((row) => row.event),
  ).toEqual(["confirmed", "admitted"]);
  f.setUsage(100, false);
  const later = await f.service(b).request("manual");
  expect(later?.epoch).toBe(2);
  expect(f.applied.size).toBe(2);
});
it("persists unknown outcomes through reopen, fences new credits and reconciles the original key on a renewed exact lease", async () => {
  const f = fixture(),
    db = f.open();
  f.setFail(true);
  const uncertain = await f.service(db).request("manual");
  expect(uncertain?.state).toBe("uncertain");
  expect(f.credits).toBe(2);
  db.$client.close();
  const reopened = f.open(),
    retry = await f.service(reopened).request("auto");
  expect(retry?.operationId).toBe(uncertain?.operationId);
  expect(f.applied.size).toBe(1);
  expect(JSON.stringify(retry)).not.toContain("PRIVATE-NATIVE-ERROR");
  f.setFail(false);
  const renewed = {
    ...f.scope,
    transport: {
      ...f.scope.transport,
      leaseId: "lease-b",
      generation: 2,
      ownerId: "server-b",
      connectionEpoch: "connection-b",
    },
  };
  const reconciled = await f
    .service(reopened, renewed)
    .reconcile(retry!.proof.intent.idempotencyKey);
  expect(reconciled?.state).toBe("confirmed");
  expect(reconciled?.outcome).toBe("alreadyRedeemed");
  expect(f.credits).toBe(2);
  const consumes = f.calls.filter(
    (c) => c.method === "account/rateLimitResetCredit/consume",
  );
  expect(consumes).toHaveLength(2);
  expect(consumes[0].params).toEqual(consumes[1].params);
  expect(listQuotaResetOperations(reopened, f.scope.accountRef)).toHaveLength(
    1,
  );
});
it("does not turn a passed timer, unknown credit expiry or unknown outcome deadline into permission to consume", async () => {
  const f = fixture(),
    db = f.open();
  f.setReset(Math.floor(NOW / 1000) - 1);
  await expect(f.service(db).request("auto")).rejects.toThrow(
    "fresh exact-account",
  );
  expect(f.applied.size).toBe(0);
  f.setReset(Math.floor(NOW / 1000) + 3600);
  f.setExpiry(undefined);
  await expect(f.service(db).request("manual")).rejects.toThrow(
    "credit details",
  );
  f.setExpiry(null);
  f.setFail(true);
  const op = await f.service(db).request("manual");
  expect(op?.state).toBe("uncertain");
  f.tick(60_001);
  const original = readQuotaResetOperation(db, op!.proof.intent.idempotencyKey);
  expect(
    await f.service(db).reconcile(op!.proof.intent.idempotencyKey),
  ).toEqual(original);
  expect((await f.service(db).request("auto"))?.operationId).toBe(
    op?.operationId,
  );
  expect(f.applied.size).toBe(1);
});
it("keeps a confirmed operation in the same epoch until positive authoritative recovery is actually observed", async () => {
  const f = fixture(),
    db = f.open();
  const first = await f.service(db).request("manual");
  expect(first?.state).toBe("confirmed");
  f.setUsage(100, false);
  const second = await f.service(db).request("auto");
  expect(second?.epoch).toBe(2);
  const other = { ...f.scope, accountRef: "openai:chatgpt:other" };
  await expect(
    f.service(db, other).reconcile(first!.proof.intent.idempotencyKey),
  ).rejects.toThrow("scope mismatch");
});

it("does not create another exhaustion epoch when a confirmed no-op leaves the quota exhausted", async () => {
  const f = fixture(),
    db = f.open();
  f.setNoop(true);
  const first = await f.service(db).request("manual");
  expect(first?.outcome).toBe("nothingToReset");
  const again = await f.service(db).request("auto");
  expect(again?.operationId).toBe(first?.operationId);
  expect(
    f.calls.filter((c) => c.method === "account/rateLimitResetCredit/consume"),
  ).toHaveLength(1);
  f.setUsage(40, true);
  await f.service(db).observe();
  f.setUsage(100, false);
  f.setNoop(false);
  expect((await f.service(db).request("auto"))?.epoch).toBe(2);
});
it("unknown authorization and stale leases cannot spend a credit", async () => {
  const f = fixture(),
    db = f.open();
  f.setUsage(90, false);
  await expect(f.service(db).request("manual")).rejects.toThrow(
    "fresh exact-account",
  );
  f.setUsage(100, false);
  const service = f.service(db);
  f.tick(60_001);
  await expect(service.request("manual")).rejects.toThrow("eligibility");
  expect(f.applied.size).toBe(0);
});

it("reconciles an unknown outcome on the same transport with newer verified identity evidence", async () => {
  const f = fixture(),
    db = f.open();
  f.setFail(true);
  const op = await f.service(db).request("manual");
  expect(op?.state).toBe("uncertain");
  f.setFail(false);
  expect(
    (await f.service(db).reconcile(op!.proof.intent.idempotencyKey))?.state,
  ).toBe("confirmed");
  expect(f.credits).toBe(2);
  expect(f.applied.size).toBe(1);
});
