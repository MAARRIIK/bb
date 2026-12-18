import fs from "node:fs/promises";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  FrozenCodexAccount,
  prepareCodexAccountEnvironment,
} from "./bound-account.js";
import type { CodexAppServerConnection } from "./app-server-connection.js";

let home: string;
const sentinel = "unit-token-sentinel";
function auth(user = "user-a", version = 1) {
  return {
    auth_mode: "chatgpt",
    tokens: {
      account_id: "workspace-a",
      access_token:
        "header." +
        Buffer.from(
          JSON.stringify({
            exp: Math.floor(Date.now() / 1000) + 3600,
            "https://api.openai.com/auth": {
              chatgpt_account_id: "workspace-a",
              chatgpt_user_id: user,
            },
          }),
        ).toString("base64url") +
        "." +
        sentinel +
        version,
    },
  };
}
class FakeConnection implements CodexAppServerConnection {
  readonly exited = false;
  async kill() {}
  async request<T>(args: {
    method: string;
    params?: unknown;
    resultSchema: z.ZodType<T>;
  }): Promise<T> {
    let value: unknown = {};
    if (args.method === "config/read")
      value = {
        config: {
          model_provider: "openai",
          chatgpt_base_url: "https://chatgpt.com/backend-api",
          cli_auth_credentials_store: "ephemeral",
          forced_login_method: "chatgpt",
          forced_chatgpt_workspace_id: ["workspace-a"],
          openai_base_url: "https://chatgpt.com/backend-api/codex",
          model_providers: {},
        },
      };
    if (args.method === "account/login/start")
      value = { type: "chatgptAuthTokens" };
    if (args.method === "getAuthStatus")
      value = {
        authMethod: "chatgptAuthTokens",
        authToken: null,
        requiresOpenaiAuth: true,
      };
    if (args.method === "account/read")
      value = {
        account: { type: "chatgpt" },
        userId: "user-a",
        requiresOpenaiAuth: true,
      };
    if (args.method === "account/rateLimits/read")
      value = { accountId: "workspace-a", ordinaryUsageAllowed: false };
    return args.resultSchema.parse(value);
  }
}
async function captured() {
  return FrozenCodexAccount.capture(
    await prepareCodexAccountEnvironment({ CODEX_HOME: home }, home),
    null,
  );
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "bb-bound-owner-unit-"));
  await writeFile(join(home, "auth.json"), JSON.stringify(auth()));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await rm(home, { recursive: true, force: true });
});

it.each(["0.174.0", "0.178.0", "0.179.0", "0.180.1", "1.0.0"])(
  "verifies the bound owner across CLI upgrades to %s, including when usage is blocked",
  async (version) => {
    const owner = await captured();
    await expect(owner.verify(new FakeConnection(), "0.174.0")).rejects.toThrow(
      "identity_unavailable",
    );
    expect(() => owner.identity).toThrow("identity_unavailable");
    await owner.install(new FakeConnection(), "0.174.0");
    await owner.verify(new FakeConnection(), version);
    expect(owner.identity.account).toEqual({
      id: "workspace-a",
      userId: "user-a",
    });
    owner.close();
  },
);

it("aborts an unfinished replacement proof before the native ten-second refresh deadline", async () => {
  const owner = await captured();
  await owner.install(new FakeConnection(), "0.174.0");
  await writeFile(join(home, "auth.json"), JSON.stringify(auth("user-a", 2)));
  vi.useFakeTimers();
  let started!: () => void;
  const proving = new Promise<void>((resolve) => {
    started = resolve;
  });
  let aborted = false;
  const result = vi.fn();
  const error = vi.fn();
  const retire = vi.fn();
  const task = owner.refresh(
    { reason: "unauthorized", previousAccountId: "workspace-a" },
    { requestId: 1, result, error },
    (_candidate, signal) => {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      started();
      return new Promise<void>(() => {});
    },
    retire,
  );
  await proving;
  await vi.advanceTimersByTimeAsync(7001);
  await task;
  expect(aborted).toBe(true);
  expect(result).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledWith(
    -32000,
    "Codex bound account: refresh_unavailable",
  );
  expect(retire).toHaveBeenCalledTimes(1);
  expect(() => owner.identity).toThrow("not_current");
});

it("sanitizes replacement proof errors and rejects local user changes before publishing tokens", async () => {
  const owner = await captured();
  await owner.install(new FakeConnection(), "0.174.0");
  await writeFile(join(home, "auth.json"), JSON.stringify(auth("user-b", 2)));
  const error = vi.fn();
  const result = vi.fn();
  const prove = vi.fn(async () => {
    throw new Error(sentinel);
  });
  const retire = vi.fn();
  await owner.refresh(
    { reason: "unauthorized" },
    { requestId: 1, result, error },
    prove,
    retire,
  );
  expect(prove).not.toHaveBeenCalled();
  expect(result).not.toHaveBeenCalled();
  expect(JSON.stringify(error.mock.calls)).not.toContain(sentinel);
  expect(retire).toHaveBeenCalledTimes(1);
});

it("rejects proof success without a verified owner instead of treating a resolved callback as authority", async () => {
  const owner = await captured();
  await owner.install(new FakeConnection(), "0.174.0");
  await writeFile(join(home, "auth.json"), JSON.stringify(auth("user-a", 2)));
  const error = vi.fn();
  const result = vi.fn();
  const retire = vi.fn();
  await owner.refresh(
    { reason: "unauthorized" },
    { requestId: 1, result, error },
    async () => {},
    retire,
  );
  expect(result).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledTimes(1);
  expect(retire).toHaveBeenCalledTimes(1);
});

it.each(["timeout", "stop"])(
  "bounds the entire replacement read and never proves late completion after %s",
  async (kind) => {
    const owner = await captured();
    await owner.install(new FakeConnection(), "0.174.0");
    vi.useFakeTimers();
    let finish!: (value: string) => void;
    const delayed = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const read = vi.spyOn(fs, "readFile").mockImplementationOnce(() => delayed);
    const result = vi.fn();
    const error = vi.fn();
    const prove = vi.fn(async () => {});
    const retire = vi.fn();
    const task = owner.refresh(
      { reason: "unauthorized" },
      { requestId: 1, result, error },
      prove,
      retire,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    if (kind === "stop") owner.close();
    else await vi.advanceTimersByTimeAsync(7001);
    await task;
    finish(JSON.stringify(auth("user-a", 2)));
    await Promise.resolve();
    await Promise.resolve();
    expect(prove).not.toHaveBeenCalled();
    expect(result).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(retire).toHaveBeenCalledTimes(1);
  },
);
