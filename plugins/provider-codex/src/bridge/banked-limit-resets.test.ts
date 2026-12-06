import { expect, it } from "vitest";
import type { z } from "zod";
import type { CodexAppServerConnection } from "./app-server-connection.js";
import {
  CODEX_BANKED_RESET_CONTRACT,
  CODEX_BANKED_RESET_SCHEMA_PROVENANCE,
  CODEX_RESET_RECONCILIATION_CEILING_MS,
  createCodexBankedLimitResetsAdapter,
  type CodexBankedResetIntent,
  type CodexBankedResetOperation,
  type CodexBankedResetScope,
} from "./banked-limit-resets.js";

const NOW = 1_800_000_000_000;
const KEY = "00000000-0000-4000-8000-000000000001";
const intent: CodexBankedResetIntent = {
  idempotencyKey: KEY,
  creditId: "opaque-grant-a",
  coverage: "codexRateLimits",
};
function credit(extra: Record<string, unknown> = {}) {
  return {
    id: intent.creditId,
    resetType: "codexRateLimits",
    status: "available",
    grantedAt: Math.floor(NOW / 1000) - 100,
    expiresAt: Math.floor(NOW / 1000) + 3600,
    title: null,
    description: null,
    ...extra,
  };
}
function usage(count: unknown = 3, details: unknown = [credit()]) {
  return {
    accountId: "workspace-a",
    ordinaryUsageAllowed: false,
    rateLimits: {
      limitId: "codex",
      primary: {
        usedPercent: 100,
        windowDurationMins: 300,
        resetsAt: Math.floor(NOW / 1000) + 100,
      },
      secondary: { usedPercent: 37, windowDurationMins: 10080, resetsAt: null },
    },
    rateLimitsByLimitId: null,
    rateLimitResetCredits: { availableCount: count, credits: details },
  };
}
function scope(): CodexBankedResetScope {
  return {
    accountRef: "openai:chatgpt:workspace-a",
    transport: {
      leaseId: "lease-a",
      generation: 1,
      ownerId: "server-a",
      connectionEpoch: "bound-connection-a",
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
}
function fixture(
  native: Partial<CodexBankedResetScope["native"]> = {},
  capturedScope: CodexBankedResetScope = scope(),
  originalProof?: CodexBankedResetOperation,
) {
  let clock = NOW;
  const expected = structuredClone(capturedScope);
  Object.assign(expected.native, native);
  let current = structuredClone(expected);
  let value: unknown = usage();
  let proof: CodexBankedResetOperation | null = originalProof ?? {
    billing: {
      binding: structuredClone(expected.binding),
      accountRef: expected.accountRef,
    },
    admittedTransport: structuredClone(expected.transport),
    currentLease: {
      ...expected.transport,
      protocolVersion: "0.174.0",
      verifiedIdentity: structuredClone(expected.binding.identity),
      verifiedAt: NOW,
    },
    intent: { ...intent },
    state: "admitted",
    admittedAt: NOW,
    reconcileDeadlineAt: NOW + CODEX_RESET_RECONCILIATION_CEILING_MS,
    eligibility: {
      creditId: intent.creditId,
      coverage: "codexRateLimits",
      status: "available",
      grantedAt: Math.floor(NOW / 1000) - 100,
      observedAt: NOW - 1,
      availableCount: 3,
      expiresAt: Math.floor(NOW / 1000) + 3600,
    },
  };
  let outcome: unknown = { outcome: "reset" };
  let onRequest: ((method: string) => void | Promise<void>) | null = null;
  const requests: { method: string; params: unknown }[] = [];
  const connection: Pick<CodexAppServerConnection, "request"> = {
    async request<T>(args: {
      method: string;
      params?: unknown;
      resultSchema: z.ZodType<T>;
    }): Promise<T> {
      requests.push({ method: args.method, params: args.params });
      await onRequest?.(args.method);
      if (args.method === "account/read")
        return args.resultSchema.parse({
          account: { type: "chatgpt" },
          userId: "user-a",
          requiresOpenaiAuth: true,
        });
      if (args.method === "account/rateLimits/read")
        return args.resultSchema.parse(value);
      if (args.method === "account/rateLimitResetCredit/consume")
        return args.resultSchema.parse(outcome);
      throw new Error("Unexpected native method");
    },
  };
  const adapter = createCodexBankedLimitResetsAdapter({
    connection,
    scope: expected,
    assertCurrent: async () => current,
    readOperation: async (key) =>
      proof?.intent.idempotencyKey === key ? proof : null,
    now: () => clock,
  });
  return {
    adapter,
    requests,
    expected,
    get current() {
      return current;
    },
    set current(v) {
      current = v;
    },
    get proof() {
      return proof;
    },
    set proof(v) {
      proof = v;
    },
    set usage(v: unknown) {
      value = v;
    },
    set outcome(v: unknown) {
      outcome = v;
    },
    set onRequest(v: typeof onRequest) {
      onRequest = v;
    },
    tick(ms: number) {
      clock += ms;
    },
  };
}
function consumes(f: ReturnType<typeof fixture>) {
  return f.requests.filter(
    (entry) => entry.method === "account/rateLimitResetCredit/consume",
  );
}

it("uses real native read with backend identity brackets and authoritative count, not detail length", async () => {
  const f = fixture();
  const observed = await f.adapter.read({ includeDetails: true });
  expect(f.requests).toEqual([
    { method: "account/read", params: { refreshToken: false } },
    {
      method: "account/rateLimits/read",
      params: { excludeResetCreditDetails: false },
    },
    { method: "account/read", params: { refreshToken: false } },
  ]);
  expect(observed.availableCount).toBe(3);
  expect(observed.credits).toHaveLength(1);
  expect(observed.accountRef).toBe(f.expected.accountRef);
  expect(observed.windows.map((window) => window.durationMins)).toEqual([
    300, 10080,
  ]);
  expect(observed.ordinaryUsageAllowed).toBe(false);
  expect(Object.isFrozen(observed)).toBe(true);
});

it("keeps count-only/details-missing/unknown expiry and scope distinct from zero or no-expiry", async () => {
  const f = fixture();
  f.usage = usage(5, null);
  expect(await f.adapter.read({ includeDetails: false })).toMatchObject({
    availableCount: 5,
    credits: null,
  });
  expect(f.requests[1]!.params).toEqual({ excludeResetCreditDetails: true });
  expect(await f.adapter.consume(intent)).toMatchObject({
    status: "blocked",
    reason: "credit_proof_unknown",
  });
  f.usage = {
    ...usage(),
    rateLimitResetCredits: {
      credits: [credit({ expiresAt: undefined, resetType: undefined })],
    },
  };
  const unknown = await f.adapter.read({ includeDetails: true });
  expect(unknown.availableCount).toBeNull();
  expect(unknown.credits?.[0]).toMatchObject({
    coverage: null,
    expiry: { kind: "unknown" },
  });
  f.usage = { ...usage(), accountId: null };
  await expect(f.adapter.read({ includeDetails: true })).rejects.toThrow(
    "identity_unavailable",
  );
  expect(consumes(f)).toEqual([]);
});

it("keeps null summary unknown but treats explicit null expiry as a known nonexpiring grant", async () => {
  const f = fixture();
  f.usage = { ...usage(), rateLimitResetCredits: null };
  expect(await f.adapter.read({ includeDetails: true })).toMatchObject({
    availableCount: null,
    credits: null,
  });
  expect(await f.adapter.consume(intent)).toMatchObject({
    status: "blocked",
    reason: "credit_proof_unknown",
  });
  f.usage = usage(1, [credit({ expiresAt: null })]);
  f.proof = {
    ...f.proof!,
    eligibility: { ...f.proof!.eligibility, expiresAt: null },
  };
  expect(await f.adapter.consume(intent)).toMatchObject({
    status: "confirmed",
    outcome: "reset",
  });
  expect(consumes(f)).toHaveLength(1);
});

it("does not run concurrent local consume RPCs while the central operation owner is awaiting a fresh read", async () => {
  const f = fixture();
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let paused = false;
  f.onRequest = async (method) => {
    if (method === "account/rateLimits/read" && !paused) {
      paused = true;
      reached();
      await gate;
    }
  };
  const first = f.adapter.consume(intent);
  await held;
  await expect(f.adapter.consume(intent)).rejects.toThrow(
    "operation_in_progress",
  );
  release();
  expect((await first).status).toBe("confirmed");
  expect(consumes(f)).toHaveLength(1);
});

it.each([Number.MAX_SAFE_INTEGER + 1, 9007199254740993n, -1, 1.5, "3"])(
  "rejects unsafe or unverified native availableCount %s",
  async (count) => {
    const f = fixture();
    f.usage = usage(count);
    await expect(f.adapter.read({ includeDetails: true })).rejects.toThrow(
      "invalid_response",
    );
    expect(consumes(f)).toEqual([]);
  },
);
it("accepts a safe native bigint value without silently losing precision", async () => {
  const f = fixture();
  f.usage = usage(3n);
  expect((await f.adapter.read({ includeDetails: true })).availableCount).toBe(
    3,
  );
});

it.each([
  { platform: "linux-x64", binarySha256: "b".repeat(64) },
  { platform: "win32-x64", binarySha256: "c".repeat(64) },
  { platform: null, binarySha256: null },
])(
  "supports the same verified protocol on other platform provenance %j",
  async (native) => {
    const f = fixture(native);
    expect(await f.adapter.consume(intent)).toMatchObject({
      status: "confirmed",
      outcome: "reset",
    });
    expect(consumes(f)).toHaveLength(1);
  },
);

it.each([
  { cliVersion: "0.173.0" },
  { cliVersion: "0.175.0" },
  { cliVersion: null },
])(
  "does not contact native or consume for an unverified contract %j",
  async (native) => {
    const f = fixture(native);
    expect(await f.adapter.consume(intent)).toMatchObject({
      status: "blocked",
      reason: "unsupported_contract",
    });
    expect(f.requests).toEqual([]);
  },
);

it.each(["reset", "nothingToReset", "noCredit", "alreadyRedeemed"])(
  "strictly preserves outcome %s and rereads instead of predicting count or quota",
  async (outcome) => {
    const f = fixture();
    f.outcome = { outcome };
    f.onRequest = (method) => {
      if (method === "account/rateLimitResetCredit/consume")
        f.usage = usage(7, []);
    };
    const result = await f.adapter.consume(intent);
    expect(result).toMatchObject({
      status: "confirmed",
      outcome,
      requiresReconciliation: false,
      observation: { availableCount: 7 },
    });
    expect(result.observation?.windows[0]?.usedPercent).toBe(100);
    expect(result.observation?.windows[1]?.usedPercent).toBe(37);
    expect(consumes(f)).toEqual([
      {
        method: "account/rateLimitResetCredit/consume",
        params: { idempotencyKey: KEY, creditId: intent.creditId },
      },
    ]);
    expect(f.requests.map((request) => request.method)).toEqual([
      "account/read",
      "account/rateLimits/read",
      "account/read",
      "account/rateLimitResetCredit/consume",
      "account/read",
      "account/rateLimits/read",
      "account/read",
    ]);
  },
);

it.each([
  ["authoritative zero", () => usage(0, [credit()])],
  ["unknown scope", () => usage(3, [credit({ resetType: "unknown" })])],
  ["unknown status", () => usage(3, [credit({ status: "unknown" })])],
  ["missing expiry", () => usage(3, [credit({ expiresAt: undefined })])],
  ["duplicate opaque ID", () => usage(3, [credit(), credit()])],
])("refuses initial consume with %s", async (_, build) => {
  const f = fixture();
  f.usage = build();
  expect((await f.adapter.consume(intent)).status).toBe("blocked");
  expect(consumes(f)).toEqual([]);
});

it("refuses an expired credit even when the previous provider observation and ledger admission were valid", async () => {
  const f = fixture();
  const expiresAt = Math.floor(NOW / 1000) + 1;
  f.usage = usage(3, [credit({ expiresAt })]);
  f.proof = {
    ...f.proof!,
    eligibility: { ...f.proof!.eligibility, expiresAt },
  };
  f.tick(2000);
  expect(await f.adapter.consume(intent)).toMatchObject({
    status: "blocked",
    reason: "credit_expired",
  });
  expect(consumes(f)).toEqual([]);
});

it("reconciles an unknown consume using the same ledger UUID and selected credit even after count becomes zero", async () => {
  const f = fixture();
  f.onRequest = (method) => {
    if (method === "account/rateLimitResetCredit/consume") {
      f.usage = usage(0, []);
      throw new Error("PRIVATE-TRANSPORT-SENTINEL");
    }
  };
  const unknown = await f.adapter.consume(intent);
  expect(unknown).toMatchObject({
    status: "unknown",
    intent,
    outcome: null,
    observation: { availableCount: 0 },
    requiresReconciliation: true,
  });
  expect(JSON.stringify(unknown)).not.toContain("PRIVATE-TRANSPORT-SENTINEL");
  expect(consumes(f)).toHaveLength(1);
  f.proof = { ...f.proof!, state: "uncertain" };
  f.onRequest = null;
  f.outcome = { outcome: "alreadyRedeemed" };
  const result = await f.adapter.reconcile(intent);
  expect(result).toMatchObject({
    status: "confirmed",
    outcome: "alreadyRedeemed",
    intent,
    observation: { availableCount: 0 },
  });
  expect(consumes(f).map((request) => request.params)).toEqual([
    { idempotencyKey: KEY, creditId: intent.creditId },
    { idempotencyKey: KEY, creditId: intent.creditId },
  ]);
});

it.each(["noCredit", "nothingToReset"])(
  "keeps original uncertainty after a reconciliation reports %s",
  async (outcome) => {
    const f = fixture();
    f.proof = { ...f.proof!, state: "uncertain" };
    f.usage = usage(0, []);
    f.outcome = { outcome };
    const result = await f.adapter.reconcile(intent);
    expect(result).toMatchObject({
      status: "unknown",
      intent,
      outcome,
      observation: { availableCount: 0 },
      reason: "unresolved_reconciliation",
      requiresReconciliation: true,
    });
    expect(consumes(f)).toEqual([
      {
        method: "account/rateLimitResetCredit/consume",
        params: { idempotencyKey: KEY, creditId: intent.creditId },
      },
    ]);
  },
);

it("reconciles an already attempted grant after its expiry without authorizing a different grant", async () => {
  const f = fixture();
  f.proof = {
    ...f.proof!,
    state: "uncertain",
    eligibility: {
      ...f.proof!.eligibility,
      expiresAt: Math.floor(NOW / 1000) + 1,
    },
  };
  f.usage = usage(0, []);
  f.tick(2000);
  f.outcome = { outcome: "alreadyRedeemed" };
  expect(await f.adapter.reconcile(intent)).toMatchObject({
    status: "confirmed",
    intent,
    outcome: "alreadyRedeemed",
    observation: { availableCount: 0 },
  });
  expect(consumes(f)).toHaveLength(1);
  expect(consumes(f)[0]!.params).toEqual({
    idempotencyKey: KEY,
    creditId: intent.creditId,
  });
});

function restartedScope(
  original: CodexBankedResetScope,
): CodexBankedResetScope {
  return {
    ...structuredClone(original),
    transport: {
      leaseId: "lease-b",
      generation: 2,
      ownerId: "server-b",
      connectionEpoch: "bound-connection-b",
    },
    native: { ...original.native, binarySha256: "b".repeat(64) },
  };
}
function renewedOperation(
  original: CodexBankedResetOperation,
  current: CodexBankedResetScope,
): CodexBankedResetOperation {
  return {
    ...structuredClone(original),
    state: "uncertain",
    currentLease: {
      ...current.transport,
      protocolVersion: "0.174.0",
      verifiedIdentity: structuredClone(current.binding.identity),
      verifiedAt: NOW + 1,
    },
  };
}

it("reconciles after restart only through the persisted current lease for the same immutable billing intent", async () => {
  const original = fixture();
  original.onRequest = (method) => {
    if (method === "account/rateLimitResetCredit/consume") {
      original.usage = usage(0, []);
      throw new Error("LOST-RESPONSE-SENTINEL");
    }
  };
  expect(await original.adapter.consume(intent)).toMatchObject({
    status: "unknown",
    intent,
    requiresReconciliation: true,
  });
  expect(consumes(original)).toHaveLength(1);
  const nextScope = restartedScope(original.expected);
  const renewed = renewedOperation(original.proof!, nextScope);
  const restarted = fixture({}, nextScope, renewed);
  restarted.tick(10);
  restarted.usage = usage(0, []);
  restarted.outcome = { outcome: "alreadyRedeemed" };
  const result = await restarted.adapter.reconcile(intent);
  expect(result).toMatchObject({
    status: "confirmed",
    intent,
    outcome: "alreadyRedeemed",
    accountRef: original.expected.accountRef,
    connectionEpoch: "bound-connection-b",
    transportLease: nextScope.transport,
  });
  expect(restarted.proof!.admittedTransport).toEqual(
    original.expected.transport,
  );
  expect(restarted.proof!.admittedAt).toBe(NOW);
  expect(restarted.proof!.reconcileDeadlineAt).toBe(
    NOW + CODEX_RESET_RECONCILIATION_CEILING_MS,
  );
  expect(consumes(restarted)).toEqual([
    {
      method: "account/rateLimitResetCredit/consume",
      params: { idempotencyKey: KEY, creditId: intent.creditId },
    },
  ]);
});

it.each(["no-handover", "owner", "generation", "identity"])(
  "does not reconcile through a missing or forged %s lease",
  async (kind) => {
    const original = fixture();
    let nextScope = restartedScope(original.expected);
    let nextProof = renewedOperation(original.proof!, nextScope);
    if (kind === "no-handover")
      nextProof = { ...nextProof, currentLease: original.proof!.currentLease };
    else if (kind === "owner")
      nextProof = {
        ...nextProof,
        currentLease: { ...nextProof.currentLease, ownerId: "forged-owner" },
      };
    else if (kind === "generation") {
      nextScope = {
        ...nextScope,
        transport: { ...nextScope.transport, generation: 1 },
      };
      nextProof = {
        ...nextProof,
        currentLease: { ...nextProof.currentLease, generation: 1 },
      };
    } else
      nextProof = {
        ...nextProof,
        currentLease: {
          ...nextProof.currentLease,
          verifiedIdentity: {
            ...nextProof.currentLease.verifiedIdentity,
            account: { id: "wrong-account", userId: "user-a" },
          },
        },
      };
    const restarted = fixture({}, nextScope, nextProof);
    restarted.tick(10);
    expect(await restarted.adapter.reconcile(intent)).toMatchObject({
      status: "unknown",
      intent,
      reason: "operation_conflict",
      requiresReconciliation: true,
    });
    expect(consumes(restarted)).toEqual([]);
  },
);

it("requires a fresh backend identity match even after a central lease handover", async () => {
  const original = fixture();
  const nextScope = restartedScope(original.expected);
  const restarted = fixture(
    {},
    nextScope,
    renewedOperation(original.proof!, nextScope),
  );
  restarted.tick(10);
  restarted.usage = { ...usage(0, []), accountId: "other-workspace" };
  expect(await restarted.adapter.reconcile(intent)).toMatchObject({
    status: "unknown",
    intent,
    reason: "identity_mismatch",
    requiresReconciliation: true,
  });
  expect(consumes(restarted)).toEqual([]);
});

it("keeps an unknown outcome fenced beyond the product reconciliation ceiling without another consume", async () => {
  const f = fixture();
  f.proof = { ...f.proof!, state: "uncertain" };
  f.tick(CODEX_RESET_RECONCILIATION_CEILING_MS + 1);
  expect(await f.adapter.reconcile(intent)).toMatchObject({
    status: "unknown",
    intent,
    reason: "reconciliation_expired",
    requiresReconciliation: true,
  });
  expect(f.requests).toEqual([]);
});

it.each(["params", "accountRef", "epoch", "state"])(
  "rejects reconciliation with changed ledger %s and retains the actual attempt key",
  async (kind) => {
    const f = fixture();
    const proof = { ...f.proof!, state: "uncertain" as const };
    f.proof =
      kind === "params"
        ? { ...proof, intent: { ...intent, creditId: "other-credit" } }
        : kind === "accountRef"
          ? {
              ...proof,
              billing: { ...proof.billing, accountRef: "other-account" },
            }
          : kind === "epoch"
            ? {
                ...proof,
                currentLease: {
                  ...proof.currentLease,
                  connectionEpoch: "other-epoch",
                },
              }
            : { ...proof, state: "admitted" };
    expect(await f.adapter.reconcile(intent)).toMatchObject({
      status: "unknown",
      intent,
      reason: "operation_conflict",
      requiresReconciliation: true,
    });
    expect(consumes(f)).toEqual([]);
  },
);

it.each(["missing", "state", "lease", "readback"])(
  "requires the same central operation proof after effect when %s changes",
  async (kind) => {
    const f = fixture();
    let submitted = false;
    f.onRequest = (method) => {
      if (method === "account/rateLimitResetCredit/consume") {
        submitted = true;
        f.usage = usage(7, []);
        if (kind === "missing") f.proof = null;
        else if (kind === "state")
          f.proof = { ...f.proof!, state: "uncertain" };
        else if (kind === "lease")
          f.proof = {
            ...f.proof!,
            currentLease: { ...f.proof!.currentLease, generation: 2 },
          };
      } else if (
        kind === "readback" &&
        submitted &&
        method === "account/rateLimits/read"
      ) {
        f.proof = null;
      }
    };
    expect(await f.adapter.consume(intent)).toMatchObject({
      status: "unknown",
      intent,
      outcome: "reset",
      observation: { availableCount: 7 },
      reason: "operation_conflict",
      requiresReconciliation: true,
    });
    expect(consumes(f)).toHaveLength(1);
  },
);

it("settles an already dispatched acknowledgement under the same owned lease without extending retry authority", async () => {
  const f = fixture();
  f.onRequest = (method) => {
    if (method === "account/rateLimitResetCredit/consume") {
      f.tick(CODEX_RESET_RECONCILIATION_CEILING_MS + 1);
      f.usage = usage(7, []);
    }
  };
  expect(await f.adapter.consume(intent)).toMatchObject({
    status: "confirmed",
    intent,
    outcome: "reset",
    observation: { availableCount: 7 },
  });
  f.proof = { ...f.proof!, state: "uncertain" };
  expect(await f.adapter.reconcile(intent)).toMatchObject({
    status: "unknown",
    intent,
    reason: "reconciliation_expired",
    requiresReconciliation: true,
  });
  expect(consumes(f)).toHaveLength(1);
});

it("turns a post-dispatch identity change into unknown instead of assigning the reset to another account", async () => {
  const f = fixture();
  f.onRequest = (method) => {
    if (method === "account/rateLimitResetCredit/consume")
      f.current = {
        ...f.current,
        transport: { ...f.current.transport, connectionEpoch: "changed" },
      };
  };
  expect(await f.adapter.consume(intent)).toMatchObject({
    status: "unknown",
    intent,
    outcome: null,
    observation: null,
    requiresReconciliation: true,
  });
  expect(consumes(f)).toHaveLength(1);
});

it("does not consume after fresh backend account identity changes", async () => {
  const f = fixture();
  f.usage = { ...usage(), accountId: "other-workspace" };
  expect(await f.adapter.consume(intent)).toMatchObject({
    status: "blocked",
    reason: "identity_mismatch",
  });
  expect(consumes(f)).toEqual([]);
});

it("treats a new unverified outcome as unknown even when a readback count decreased", async () => {
  const f = fixture();
  f.outcome = { outcome: "future-outcome" };
  f.onRequest = (method) => {
    if (method === "account/rateLimitResetCredit/consume")
      f.usage = usage(0, []);
  };
  expect(await f.adapter.consume(intent)).toMatchObject({
    status: "unknown",
    outcome: null,
    observation: { availableCount: 0 },
    requiresReconciliation: true,
  });
  expect(consumes(f)).toHaveLength(1);
});

it("requires caller UUID, exact selected opaque ID and supported scope rather than generating defaults", async () => {
  const f = fixture();
  for (const payload of [
    { ...intent, idempotencyKey: "not-a-uuid" },
    { idempotencyKey: KEY, coverage: "codexRateLimits" },
    { ...intent, coverage: "weekly" },
    { ...intent, accountRef: "forged" },
    { ...intent, renewedLease: true },
  ])
    await expect(
      Reflect.apply(f.adapter.consume, null, [payload]),
    ).rejects.toThrow("invalid_input");
  expect(consumes(f)).toEqual([]);
});
