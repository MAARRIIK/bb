import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CodexAccountIdentityError,
  readObservedCodexAccountIdentity,
} from "./account-identity.js";
import type { CodexAppServerConnection } from "./app-server-connection.js";

const account = {
  account: { type: "chatgpt", email: null },
  userId: "user-1",
  requiresOpenaiAuth: true,
};
const usage = { accountId: "workspace-1", ordinaryUsageAllowed: true };

function connectionFor(responses: unknown[]) {
  const calls: {
    method: string;
    params: unknown;
    timeoutMs: number | undefined;
  }[] = [];
  const connection: Pick<CodexAppServerConnection, "request"> = {
    async request<T>(args: {
      method: string;
      params?: unknown;
      resultSchema: z.ZodType<T>;
      timeoutMs?: number;
    }): Promise<T> {
      calls.push({
        method: args.method,
        params: args.params,
        timeoutMs: args.timeoutMs,
      });
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return args.resultSchema.parse(response);
    },
  };
  return { connection, calls };
}
const options = { cliVersion: "0.174.0" };

describe("observed Codex account identity", () => {
  it("reads a matched user and backend workspace with passive parameters", async () => {
    const { connection, calls } = connectionFor([account, usage, account]);
    await expect(
      readObservedCodexAccountIdentity(connection, {
        ...options,
        expected: { accountId: "workspace-1", userId: "user-1" },
      }),
    ).resolves.toEqual({
      accountId: "workspace-1",
      userId: "user-1",
      ordinaryUsageAllowed: true,
      evidenceVersion: 1,
      assurance: "backend-observed",
    });
    expect(calls).toEqual([
      {
        method: "account/read",
        params: { refreshToken: false },
        timeoutMs: 2000,
      },
      {
        method: "account/rateLimits/read",
        params: { supportsLunaReserve: false, excludeResetCreditDetails: true },
        timeoutMs: 12000,
      },
      {
        method: "account/read",
        params: { refreshToken: false },
        timeoutMs: 2000,
      },
    ]);
  });
  it("preserves a backend denial as an observed identity", async () => {
    const { connection } = connectionFor([
      account,
      { ...usage, ordinaryUsageAllowed: false },
      account,
    ]);
    await expect(
      readObservedCodexAccountIdentity(connection, options),
    ).resolves.toMatchObject({
      ordinaryUsageAllowed: false,
      accountId: "workspace-1",
    });
  });
  it.each([
    ["missing user", { ...account, userId: null }, usage, account],
    ["empty user", { ...account, userId: "  " }, usage, account],
    [
      "wrong account type",
      { ...account, account: { type: "apiKey" } },
      usage,
      account,
    ],
    [
      "wrong authentication",
      { ...account, requiresOpenaiAuth: false },
      usage,
      account,
    ],
    ["missing workspace", account, { ...usage, accountId: null }, account],
    ["empty workspace", account, { ...usage, accountId: "" }, account],
    [
      "unknown permission",
      account,
      { ...usage, ordinaryUsageAllowed: null },
      account,
    ],
    ["missing second user", account, usage, { ...account, userId: null }],
  ])("rejects %s", async (_label, first, middle, last) => {
    const { connection } = connectionFor([first, middle, last]);
    await expect(
      readObservedCodexAccountIdentity(connection, options),
    ).rejects.toMatchObject({ code: "invalid_response" });
  });
  it("rejects a user change during observation", async () => {
    const { connection } = connectionFor([
      account,
      usage,
      { ...account, userId: "user-2" },
    ]);
    await expect(
      readObservedCodexAccountIdentity(connection, options),
    ).rejects.toMatchObject({ code: "identity_changed" });
  });
  it.each([
    { accountId: "other-workspace", userId: "user-1" },
    { accountId: "workspace-1", userId: "other-user" },
  ])("rejects an expected identity mismatch", async (expected) => {
    const { connection } = connectionFor([account, usage, account]);
    await expect(
      readObservedCodexAccountIdentity(connection, { ...options, expected }),
    ).rejects.toMatchObject({ code: "identity_mismatch" });
  });
  it.each([null, "0.173.9", "garbage", "0.174.0-alpha"])(
    "rejects unsupported version %s before RPC",
    async (cliVersion) => {
      const { connection, calls } = connectionFor([]);
      await expect(
        readObservedCodexAccountIdentity(connection, { cliVersion }),
      ).rejects.toMatchObject({ code: "unsupported_version" });
      expect(calls).toEqual([]);
    },
  );
  it("sanitizes RPC errors and malformed data", async () => {
    const secret = "private-token-and-local-path";
    for (const responses of [
      [new Error(secret)],
      [{ ...account, userId: secret, requiresOpenaiAuth: false }],
    ]) {
      const { connection } = connectionFor(responses);
      const error = await readObservedCodexAccountIdentity(
        connection,
        options,
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CodexAccountIdentityError);
      expect(JSON.stringify(error)).not.toContain(secret);
      expect(String(error)).not.toContain(secret);
    }
  });
});
