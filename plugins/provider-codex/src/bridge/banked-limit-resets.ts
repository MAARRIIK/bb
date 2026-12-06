import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { experimental_providerAccountBindingSnapshotSchema as bindingSchema } from "@get-bb/plugin-sdk/provider-bridge";
import type { CodexAppServerConnection } from "./app-server-connection.js";

export const CODEX_BANKED_RESET_CONTRACT = Object.freeze({
  cliVersion: "0.174.0",
});
export const CODEX_BANKED_RESET_SCHEMA_PROVENANCE = Object.freeze({
  platform: "darwin-arm64",
  binarySha256:
    "5a636cfee64f3f39399a37ba9808fdeb737c6d90c5534dfa90deab7b8b9126c7",
});
export const CODEX_RESET_RECONCILIATION_CEILING_MS = 60_000;
const id = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) => value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value),
  );
const integer = z.number().int().safe().nonnegative();
const safeNativeInteger = z.union([
  integer,
  z.bigint().min(0n).max(BigInt(Number.MAX_SAFE_INTEGER)).transform(Number),
]);
const billingSchema = z
  .strictObject({ binding: bindingSchema, accountRef: id })
  .readonly();
const transportSchema = z
  .strictObject({
    leaseId: id,
    generation: integer.positive(),
    ownerId: id,
    connectionEpoch: id,
  })
  .readonly();
export type CodexBankedResetTransportLease = z.infer<typeof transportSchema>;
const scopeSchema = billingSchema
  .unwrap()
  .safeExtend({
    transport: transportSchema,
    native: z.strictObject({
      cliVersion: z.string().max(64).nullable(),
      platform: id.nullable(),
      binarySha256: z
        .string()
        .regex(/^[a-f0-9]{64}$/u)
        .nullable(),
    }),
  })
  .readonly();
export type CodexBankedResetScope = z.infer<typeof scopeSchema>;
const intentSchema = z
  .strictObject({
    idempotencyKey: z.string().uuid(),
    creditId: id,
    coverage: z.literal("codexRateLimits"),
  })
  .readonly();
export type CodexBankedResetIntent = z.infer<typeof intentSchema>;
const operationSchema = z
  .strictObject({
    billing: billingSchema,
    admittedTransport: transportSchema,
    currentLease: transportSchema
      .unwrap()
      .safeExtend({
        protocolVersion: z.literal("0.174.0"),
        verifiedIdentity: bindingSchema.shape.identity,
        verifiedAt: integer,
      })
      .readonly(),
    intent: intentSchema,
    state: z.enum(["admitted", "uncertain"]),
    admittedAt: integer,
    reconcileDeadlineAt: integer,
    eligibility: z.strictObject({
      creditId: id,
      coverage: z.literal("codexRateLimits"),
      status: z.literal("available"),
      grantedAt: safeNativeInteger,
      observedAt: integer,
      availableCount: integer.positive(),
      expiresAt: safeNativeInteger.nullable(),
    }),
  })
  .readonly();
export type CodexBankedResetOperation = z.infer<typeof operationSchema>;
const accountSchema = z.object({
  account: z.object({ type: z.literal("chatgpt") }),
  userId: id,
  requiresOpenaiAuth: z.literal(true),
});
const windowSchema = z.object({
  usedPercent: integer.optional(),
  windowDurationMins: safeNativeInteger.nullish(),
  resetsAt: safeNativeInteger.nullish(),
});
const bucketSchema = z.object({
  limitId: id.nullish(),
  primary: windowSchema.nullish(),
  secondary: windowSchema.nullish(),
});
const creditSchema = z.object({
  id,
  resetType: z.enum(["codexRateLimits", "unknown"]).optional(),
  status: z.enum(["available", "redeeming", "redeemed", "unknown"]).optional(),
  grantedAt: safeNativeInteger.optional(),
  expiresAt: safeNativeInteger.nullish(),
  title: z.string().max(4096).nullish(),
  description: z.string().max(8192).nullish(),
});
const usageSchema = z.object({
  accountId: id.nullish(),
  ordinaryUsageAllowed: z.boolean().nullish(),
  rateLimits: bucketSchema,
  rateLimitsByLimitId: z.record(z.string(), bucketSchema).nullish(),
  rateLimitResetCredits: z
    .object({
      availableCount: safeNativeInteger.nullish(),
      credits: z.array(creditSchema).max(512).nullish(),
    })
    .nullish(),
});
const consumeSchema = z.strictObject({
  outcome: z.enum(["reset", "nothingToReset", "noCredit", "alreadyRedeemed"]),
});
export type CodexBankedResetOutcome = z.infer<typeof consumeSchema>["outcome"];
type ErrorCode =
  | "invalid_input"
  | "unsupported_contract"
  | "binding_unavailable"
  | "binding_changed"
  | "identity_unavailable"
  | "identity_mismatch"
  | "request_failed"
  | "invalid_response"
  | "operation_conflict"
  | "reconciliation_expired"
  | "credit_unavailable"
  | "credit_proof_unknown"
  | "credit_expired"
  | "operation_in_progress"
  | "unresolved_reconciliation";
export class CodexBankedResetError extends Error {
  constructor(readonly code: ErrorCode) {
    super("Codex banked reset: " + code);
    this.name = "CodexBankedResetError";
  }
}
function fail(code: ErrorCode): never {
  throw new CodexBankedResetError(code);
}
function nowValue(now: () => number): number {
  const parsed = integer.safeParse(now());
  return parsed.success ? parsed.data : fail("invalid_input");
}
function expiry(value: number | null | undefined) {
  return value === undefined
    ? Object.freeze({ kind: "unknown" as const })
    : value === null
      ? Object.freeze({ kind: "none" as const })
      : Object.freeze({ kind: "at" as const, unixSeconds: value });
}
function normalizedUsage(
  value: z.infer<typeof usageSchema>,
  scope: CodexBankedResetScope,
  observedAt: number,
) {
  const buckets =
    value.rateLimitsByLimitId === null ||
    value.rateLimitsByLimitId === undefined
      ? [value.rateLimits]
      : Object.values(value.rateLimitsByLimitId);
  return Object.freeze({
    source: Object.freeze({
      kind: "codex-app-server" as const,
      method: "account/rateLimits/read" as const,
      cliVersion: "0.174.0" as const,
      platform: scope.native.platform,
      binarySha256: scope.native.binarySha256,
    }),
    accountRef: scope.accountRef,
    bindingId: scope.binding.bindingId,
    bindingRevision: scope.binding.revision,
    connectionEpoch: scope.transport.connectionEpoch,
    transportLease: Object.freeze({ ...scope.transport }),
    observedAt,
    ordinaryUsageAllowed: value.ordinaryUsageAllowed ?? null,
    availableCount: value.rateLimitResetCredits?.availableCount ?? null,
    credits:
      value.rateLimitResetCredits?.credits == null
        ? null
        : Object.freeze(
            value.rateLimitResetCredits.credits.map((credit) =>
              Object.freeze({
                id: credit.id,
                coverage:
                  credit.resetType === "codexRateLimits"
                    ? ("codexRateLimits" as const)
                    : null,
                status:
                  credit.status === undefined || credit.status === "unknown"
                    ? null
                    : credit.status,
                grantedAt: credit.grantedAt ?? null,
                expiry: expiry(credit.expiresAt),
                title: credit.title ?? null,
                description: credit.description ?? null,
              }),
            ),
          ),
    windows: Object.freeze(
      buckets.flatMap((bucket) =>
        (["primary", "secondary"] as const).flatMap((slot) => {
          const window = bucket[slot];
          return window == null
            ? []
            : [
                Object.freeze({
                  limitId: bucket.limitId ?? null,
                  slot,
                  durationMins: window.windowDurationMins ?? null,
                  usedPercent: window.usedPercent ?? null,
                  resetsAt: window.resetsAt ?? null,
                }),
              ];
        }),
      ),
    ),
  });
}
export type CodexBankedResetObservation = ReturnType<typeof normalizedUsage>;
export interface CodexBankedResetAttemptResult {
  readonly status: "confirmed" | "unknown" | "blocked";
  readonly intent: CodexBankedResetIntent;
  readonly accountRef: string;
  readonly connectionEpoch: string;
  readonly transportLease: CodexBankedResetTransportLease;
  readonly outcome: CodexBankedResetOutcome | null;
  readonly observation: CodexBankedResetObservation | null;
  readonly reason: ErrorCode | null;
  readonly requiresReconciliation: boolean;
}

export function createCodexBankedLimitResetsAdapter(trusted: {
  connection: Pick<CodexAppServerConnection, "request">;
  scope: CodexBankedResetScope;
  assertCurrent(): Promise<CodexBankedResetScope>;
  readOperation(
    idempotencyKey: string,
  ): Promise<CodexBankedResetOperation | null>;
  now(): number;
}) {
  const options = Object.freeze({ ...trusted });
  const parsedScope = scopeSchema.safeParse(options.scope);
  if (!parsedScope.success || parsedScope.data.binding.providerId !== "codex")
    fail("invalid_input");
  const expected = parsedScope.data;
  let busy = false;
  async function guard() {
    if (expected.native.cliVersion !== CODEX_BANKED_RESET_CONTRACT.cliVersion)
      fail("unsupported_contract");
    let actual: CodexBankedResetScope;
    try {
      actual = await options.assertCurrent();
    } catch {
      fail("binding_unavailable");
    }
    const parsed = scopeSchema.safeParse(actual);
    if (!parsed.success || !isDeepStrictEqual(parsed.data, expected))
      fail("binding_changed");
  }
  async function request<T>(
    method:
      | "account/read"
      | "account/rateLimits/read"
      | "account/rateLimitResetCredit/consume",
    params: object,
    schema: z.ZodType<T>,
    submitted?: () => void,
  ): Promise<T> {
    await guard();
    let value: unknown;
    let failed = false;
    submitted?.();
    try {
      value = await options.connection.request({
        method,
        params,
        resultSchema: z.unknown(),
        timeoutMs: 5_000,
      });
    } catch {
      failed = true;
    }
    await guard();
    if (failed) fail("request_failed");
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : fail("invalid_response");
  }
  async function read(args: {
    includeDetails: boolean;
  }): Promise<CodexBankedResetObservation> {
    const before = await request(
      "account/read",
      { refreshToken: false },
      accountSchema,
    );
    if (before.userId !== expected.binding.identity.account.userId)
      fail("identity_mismatch");
    const value = await request(
      "account/rateLimits/read",
      { excludeResetCreditDetails: !args.includeDetails },
      usageSchema,
    );
    const after = await request(
      "account/read",
      { refreshToken: false },
      accountSchema,
    );
    if (value.accountId == null) fail("identity_unavailable");
    if (
      before.userId !== after.userId ||
      after.userId !== expected.binding.identity.account.userId ||
      value.accountId !== expected.binding.identity.account.id
    )
      fail("identity_mismatch");
    return normalizedUsage(value, expected, nowValue(options.now));
  }
  async function operation(
    intent: CodexBankedResetIntent,
    mode: "initial" | "reconcile",
    phase: "dispatch" | "settlement",
  ) {
    await guard();
    let value: CodexBankedResetOperation | null;
    try {
      value = await options.readOperation(intent.idempotencyKey);
    } catch {
      fail("operation_conflict");
    }
    await guard();
    const parsed = operationSchema.safeParse(value);
    if (!parsed.success) fail("operation_conflict");
    const proof = parsed.data;
    if (
      !isDeepStrictEqual(proof.billing, {
        binding: expected.binding,
        accountRef: expected.accountRef,
      }) ||
      !isDeepStrictEqual(
        {
          leaseId: proof.currentLease.leaseId,
          generation: proof.currentLease.generation,
          ownerId: proof.currentLease.ownerId,
          connectionEpoch: proof.currentLease.connectionEpoch,
        },
        expected.transport,
      ) ||
      !isDeepStrictEqual(
        proof.currentLease.verifiedIdentity,
        expected.binding.identity,
      ) ||
      !isDeepStrictEqual(proof.intent, intent) ||
      proof.state !== (mode === "initial" ? "admitted" : "uncertain")
    )
      fail("operation_conflict");
    const now = nowValue(options.now);
    const renewedLease = !isDeepStrictEqual(
      proof.admittedTransport,
      expected.transport,
    );
    if (
      proof.currentLease.verifiedAt > now ||
      proof.currentLease.generation < proof.admittedTransport.generation ||
      (mode === "initial" && renewedLease) ||
      (renewedLease &&
        (proof.currentLease.generation <= proof.admittedTransport.generation ||
          proof.currentLease.verifiedAt < proof.admittedAt)) ||
      proof.eligibility.creditId !== intent.creditId ||
      proof.eligibility.coverage !== intent.coverage ||
      proof.eligibility.grantedAt >
        Math.floor(proof.eligibility.observedAt / 1000) ||
      proof.eligibility.observedAt > proof.admittedAt ||
      proof.admittedAt - proof.eligibility.observedAt >
        CODEX_RESET_RECONCILIATION_CEILING_MS ||
      proof.admittedAt > now ||
      proof.reconcileDeadlineAt <= proof.admittedAt ||
      proof.reconcileDeadlineAt - proof.admittedAt >
        CODEX_RESET_RECONCILIATION_CEILING_MS
    )
      fail("operation_conflict");
    if (phase === "dispatch" && now >= proof.reconcileDeadlineAt)
      fail("reconciliation_expired");
    if (
      proof.eligibility.expiresAt !== null &&
      proof.eligibility.expiresAt <= Math.floor(proof.admittedAt / 1000)
    )
      fail("operation_conflict");
    return proof;
  }
  async function execute(
    mode: "initial" | "reconcile",
    input: CodexBankedResetIntent,
  ): Promise<CodexBankedResetAttemptResult> {
    const parsed = intentSchema.safeParse(input);
    if (!parsed.success) fail("invalid_input");
    const intent = parsed.data;
    if (busy) fail("operation_in_progress");
    busy = true;
    let submitted = false;
    let observedOutcome: CodexBankedResetOutcome | null = null;
    let observation: CodexBankedResetObservation | null = null;
    let readbackAttempted = false;
    let readbackComplete = false;
    let initialExpiresAt: number | null | undefined;
    try {
      const firstProof = await operation(intent, mode, "dispatch");
      observation = await read({ includeDetails: true });
      if (observation.availableCount === null) fail("credit_proof_unknown");
      if (mode === "initial") {
        if (observation.availableCount === 0) fail("credit_unavailable");
        const matching = observation.credits?.filter(
          (credit) => credit.id === intent.creditId,
        );
        if (
          matching === undefined ||
          matching === null ||
          matching.length !== 1
        )
          fail("credit_proof_unknown");
        const credit = matching[0]!;
        if (
          credit.coverage !== intent.coverage ||
          credit.status !== "available" ||
          credit.grantedAt === null ||
          credit.grantedAt !== firstProof.eligibility.grantedAt ||
          credit.expiry.kind === "unknown"
        )
          fail("credit_proof_unknown");
        const expiresAt =
          credit.expiry.kind === "none" ? null : credit.expiry.unixSeconds;
        initialExpiresAt = expiresAt;
        if (expiresAt !== firstProof.eligibility.expiresAt)
          fail("operation_conflict");
        if (
          expiresAt !== null &&
          expiresAt <= Math.floor(nowValue(options.now) / 1000)
        )
          fail("credit_expired");
      }
      const finalProof = await operation(intent, mode, "dispatch");
      if (!isDeepStrictEqual(firstProof, finalProof))
        fail("operation_conflict");
      const response = await request(
        "account/rateLimitResetCredit/consume",
        { idempotencyKey: intent.idempotencyKey, creditId: intent.creditId },
        consumeSchema,
        () => {
          const now = nowValue(options.now);
          if (now >= finalProof.reconcileDeadlineAt)
            fail("reconciliation_expired");
          if (
            mode === "initial" &&
            initialExpiresAt != null &&
            initialExpiresAt <= Math.floor(now / 1000)
          )
            fail("credit_expired");
          submitted = true;
        },
      );
      observedOutcome = response.outcome;
      readbackAttempted = true;
      observation = null;
      observation = await read({ includeDetails: true });
      readbackComplete = true;
      const settledProof = await operation(intent, mode, "settlement");
      if (!isDeepStrictEqual(finalProof, settledProof))
        fail("operation_conflict");
      const confirmed =
        mode === "initial" ||
        observedOutcome === "reset" ||
        observedOutcome === "alreadyRedeemed";
      return Object.freeze({
        status: confirmed ? "confirmed" : "unknown",
        intent,
        accountRef: expected.accountRef,
        connectionEpoch: expected.transport.connectionEpoch,
        transportLease: Object.freeze({ ...expected.transport }),
        outcome: observedOutcome,
        observation,
        reason: confirmed ? null : "unresolved_reconciliation",
        requiresReconciliation: !confirmed,
      });
    } catch (error) {
      const reason =
        error instanceof CodexBankedResetError ? error.code : "request_failed";
      if (submitted) {
        if (!readbackAttempted) {
          observation = null;
          try {
            observation = await read({ includeDetails: true });
          } catch {
            observation = null;
          }
        } else if (!readbackComplete) {
          observation = null;
        }
      } else if (
        reason === "binding_changed" ||
        reason === "binding_unavailable" ||
        reason === "identity_mismatch" ||
        reason === "identity_unavailable"
      ) {
        observation = null;
      }
      const uncertain = submitted || mode === "reconcile";
      return Object.freeze({
        status: uncertain ? "unknown" : "blocked",
        intent,
        accountRef: expected.accountRef,
        connectionEpoch: expected.transport.connectionEpoch,
        transportLease: Object.freeze({ ...expected.transport }),
        outcome: observedOutcome,
        observation,
        reason,
        requiresReconciliation: uncertain,
      });
    } finally {
      busy = false;
    }
  }
  return Object.freeze({
    read,
    consume: (intent: CodexBankedResetIntent) => execute("initial", intent),
    reconcile: (intent: CodexBankedResetIntent) => execute("reconcile", intent),
  });
}
