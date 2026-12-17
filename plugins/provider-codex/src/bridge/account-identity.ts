import { z } from "zod";
import { experimental_compareVersions as compareVersions } from "@get-bb/plugin-sdk/provider-bridge";
import type { CodexAppServerConnection } from "./app-server-connection.js";

const identifier = z.string().refine((value) => value.trim().length > 0);
const accountSchema = z.object({
  account: z.object({ type: z.literal("chatgpt") }),
  userId: identifier,
  requiresOpenaiAuth: z.literal(true),
});
const usageSchema = z.object({
  accountId: identifier,
  ordinaryUsageAllowed: z.boolean(),
  rateLimits: z.unknown().optional(),
});

type IdentityErrorCode =
  | "unsupported_version"
  | "request_failed"
  | "invalid_response"
  | "identity_changed"
  | "identity_mismatch";

export class CodexAccountIdentityError extends Error {
  constructor(readonly code: IdentityErrorCode) {
    super(`Codex account identity: ${code}`);
    this.name = "CodexAccountIdentityError";
  }
}

export async function readObservedCodexAccountIdentity(
  connection: Pick<CodexAppServerConnection, "request">,
  args: {
    cliVersion: string | null;
    expected?: { accountId: string; userId: string };
  },
) {
  if (
    args.cliVersion === null ||
    !/^\d+\.\d+\.\d+$/u.test(args.cliVersion) ||
    compareVersions(args.cliVersion, "0.174.0") < 0
  )
    throw new CodexAccountIdentityError("unsupported_version");

  async function read<T>(
    method: string,
    params: object,
    schema: z.ZodType<T>,
  ): Promise<T> {
    let value: unknown;
    try {
      value = await connection.request({
        method,
        params,
        resultSchema: z.unknown(),
        timeoutMs: method === "account/rateLimits/read" ? 12_000 : 2_000,
      });
    } catch {
      throw new CodexAccountIdentityError("request_failed");
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success)
      throw new CodexAccountIdentityError("invalid_response");
    return parsed.data;
  }
  const before = await read(
    "account/read",
    { refreshToken: false },
    accountSchema,
  );
  const usage = await read(
    "account/rateLimits/read",
    { supportsLunaReserve: false, excludeResetCreditDetails: true },
    usageSchema,
  );
  const after = await read(
    "account/read",
    { refreshToken: false },
    accountSchema,
  );
  if (before.userId !== after.userId)
    throw new CodexAccountIdentityError("identity_changed");
  if (
    args.expected &&
    (args.expected.userId !== before.userId ||
      args.expected.accountId !== usage.accountId)
  )
    throw new CodexAccountIdentityError("identity_mismatch");
  return {
    accountId: usage.accountId,
    userId: before.userId,
    ordinaryUsageAllowed: usage.ordinaryUsageAllowed,
    ...(usage.rateLimits === undefined ? {} : { rateLimits: usage.rateLimits }),
    evidenceVersion: 1 as const,
    assurance: "backend-observed" as const,
  };
}
