import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  realpath,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { handleLine, experimental_killAllChildrenForTests } from "./bridge.js";
import { FULL_ACCESS_SESSION_OPTIONS } from "./fake-codex-app-server-harness.js";
import {
  FrozenCodexAccount,
  prepareCodexAccountEnvironment,
} from "./bound-account.js";

let root: string;
let home: string;
let scriptPath: string;
let logPath: string;
let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
const sentinel = "bound-token-sentinel";
const identitySchema = z.object({
  evidenceVersion: z.literal(1),
  routeMode: z.literal("nativeDirect"),
  assurance: z.literal("ephemeral-auth-owner-v1"),
  profile: z.object({ kind: z.literal("current"), fingerprint: z.string() }),
  account: z.object({ id: z.string(), userId: z.string() }),
});
const logSchema = z.object({
  kind: z.string(),
  method: z.string().optional(),
  auth: z.object({ id: z.string(), userId: z.string() }).nullable().optional(),
  args: z.array(z.string()).optional(),
  pool: z.boolean().optional(),
  proxy: z.boolean().optional(),
  home: z.string().optional(),
  cwd: z.string().nullable().optional(),
});

function credentials(userId = "user-a", version = 1) {
  const token = Buffer.from(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + 3600,
      "https://api.openai.com/auth": {
        chatgpt_account_id: "workspace-a",
        chatgpt_user_id: userId,
        chatgpt_plan_type: "pro",
      },
    }),
  ).toString("base64url");
  return {
    auth_mode: "chatgpt",
    tokens: {
      access_token: "header." + token + "." + sentinel + version,
      account_id: "workspace-a",
    },
  };
}
async function saveCredentials(userId = "user-a", version = 1) {
  await writeFile(
    join(home, "auth.json"),
    JSON.stringify(credentials(userId, version)),
  );
}
async function script(values: Record<string, unknown> = {}) {
  await writeFile(scriptPath, JSON.stringify({ logPath, ...values }));
}
async function logs() {
  return (await readFile(logPath, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => logSchema.parse(JSON.parse(line)));
}
function expectedIdentity() {
  return {
    evidenceVersion: 1 as const,
    routeMode: "nativeDirect" as const,
    assurance: "ephemeral-auth-owner-v1" as const,
    profile: {
      kind: "current" as const,
      fingerprint: createHash("sha256")
        .update(JSON.stringify(["codex-current-home-v1", home]))
        .digest("hex"),
    },
    account: { id: "workspace-a", userId: "user-a" },
  };
}
function binding() {
  return {
    bindingId: "current-account",
    revision: 1,
    hostId: "host-a",
    providerId: "codex",
    identity: expectedIdentity(),
  };
}
function options() {
  return {
    ...FULL_ACCESS_SESSION_OPTIONS,
    accountBinding: binding(),
    envVars: { CODEX_HOME: home },
  };
}
async function current(id = 1) {
  harness.sendRequest(id, "provider/account/current", {
    providerId: "codex",
    cwd: root,
    envVars: { CODEX_HOME: home },
    accountBinding: null,
  });
  return harness.waitForResponse(id);
}
async function start(id = 2, kind = "start") {
  harness.sendRequest(id, "thread/" + kind, {
    threadId: "bound-thread",
    cwd: root,
    instructionMode: "append",
    options: options(),
    ...(kind === "resume" ? { providerThreadId: "provider-bound" } : {}),
    ...(kind === "fork" ? { sourceProviderThreadId: "provider-bound" } : {}),
  });
  return harness.waitForResponse(id);
}
async function turn(id = 3) {
  harness.sendRequest(id, "turn/start", {
    threadId: "bound-thread",
    providerThreadId: "provider-bound",
    clientRequestId: "creq_bxundaccx" + id,
    input: [{ type: "text", text: "Fake only", mentions: [] }],
    options: options(),
  });
  return harness.waitForResponse(id);
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "bb-bound-account-")));
  home = join(root, "native-home");
  await mkdir(home);
  scriptPath = join(root, "script.json");
  logPath = join(root, "calls.jsonl");
  await saveCredentials();
  await script();
  vi.stubEnv("BB_CODEX_BRIDGE_APP_SERVER_COMMAND", process.execPath);
  vi.stubEnv(
    "BB_CODEX_BRIDGE_APP_SERVER_ARGS",
    JSON.stringify([
      fileURLToPath(
        new URL("./fake-bound-codex-app-server.mjs", import.meta.url),
      ),
      scriptPath,
    ]),
  );
  for (const name of [
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "CODEX_ACCESS_TOKEN",
    "OPENAI_BASE_URL",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
  ])
    vi.stubEnv(name, "");
  harness = createBridgeJsonRpcTestHarness(handleLine);
});
afterEach(async () => {
  experimental_killAllChildrenForTests();
  harness.restore();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("does not expose current-account assurance before backend proof", async () => {
  const prepared = await prepareCodexAccountEnvironment(
    { CODEX_HOME: home },
    root,
  );
  const account = await FrozenCodexAccount.capture(prepared, null);
  expect(() => account.identity).toThrow("identity_unavailable");
  account.close();
});

it("captures the actual final home and uses identical identity for current/model/start/resume/fork", async () => {
  const before = await readFile(join(home, "auth.json"), "utf8");
  const captured = await current();
  expect(captured.error).toBeUndefined();
  expect(identitySchema.parse(captured.result)).toEqual(expectedIdentity());
  harness.sendRequest(10, "model/list", {
    cwd: root,
    envVars: { CODEX_HOME: home },
    accountBinding: binding(),
  });
  expect((await harness.waitForResponse(10)).result).toMatchObject({
    accountIdentity: expectedIdentity(),
  });
  for (const [index, kind] of ["start", "resume", "fork"].entries())
    expect((await start(11 + index, kind)).result).toMatchObject({
      accountIdentity: expectedIdentity(),
    });
  expect(await readFile(join(home, "auth.json"), "utf8")).toBe(before);
  expect(await readdir(home)).toEqual(["auth.json"]);
  const launches = (await logs()).filter((value) => value.kind === "launch");
  expect(
    launches.every((value) => value.home === home && value.cwd === root),
  ).toBe(true);
  for (const launch of launches)
    expect(launch.args).toContain('cli_auth_credentials_store="ephemeral"');
  expect(
    launches.some((value) =>
      value.args?.includes('forced_chatgpt_workspace_id="workspace-a"'),
    ),
  ).toBe(true);
});

it("keeps user A frozen when native credentials become user B in the same workspace after injection", async () => {
  const swappedCredentials = credentials("user-b", 2);
  await script({ swapOnLogin: swappedCredentials });
  expect((await start()).error).toBeUndefined();
  expect((await turn()).result).toMatchObject({
    accountIdentity: expectedIdentity(),
  });
  const dispatches = (await logs()).filter(
    (value) => value.kind === "dispatch",
  );
  expect(dispatches.every((value) => value.auth?.userId === "user-a")).toBe(
    true,
  );
  expect(JSON.parse(await readFile(join(home, "auth.json"), "utf8"))).toEqual(
    swappedCredentials,
  );
});

it("validates every turn/steer and rejects removing a bound identity", async () => {
  expect((await start()).error).toBeUndefined();
  expect((await turn()).error).toBeUndefined();
  harness.sendRequest(4, "turn/steer", {
    threadId: "bound-thread",
    providerThreadId: "provider-bound",
    expectedTurnId: "turn-bound-1",
    clientRequestId: "creq_bxundaccx4",
    input: [{ type: "text", text: "Fake steer", mentions: [] }],
    options: options(),
  });
  expect((await harness.waitForResponse(4)).result).toMatchObject({
    accountIdentity: expectedIdentity(),
  });
  harness.sendRequest(5, "turn/start", {
    threadId: "bound-thread",
    providerThreadId: "provider-bound",
    clientRequestId: "creq_bxundaccx5",
    input: [],
    options: { ...FULL_ACCESS_SESSION_OPTIONS, accountBinding: null },
  });
  expect((await harness.waitForResponse(5)).error?.message).toContain(
    "identity_mismatch",
  );
  expect(
    (await logs()).filter((value) => value.method === "account/rateLimits/read")
      .length,
  ).toBeGreaterThanOrEqual(3);
});

it("refreshes only a new token from the same user/workspace through a separately proven frozen candidate", async () => {
  await script({ refreshOnTurn: true });
  expect((await start()).error).toBeUndefined();
  await saveCredentials("user-a", 2);
  expect((await turn()).result).toMatchObject({
    accountIdentity: expectedIdentity(),
  });
  expect(
    (await logs())
      .filter((value) => value.kind === "dispatch")
      .every((value) => value.auth?.userId === "user-a"),
  ).toBe(true);
});

it("rejects same-workspace user changes during refresh and never dispatches that user's turn", async () => {
  await script({ refreshOnTurn: true });
  expect((await start()).error).toBeUndefined();
  await saveCredentials("user-b", 2);
  expect((await turn()).error).toBeDefined();
  expect(
    (await logs()).filter(
      (value) => value.kind === "dispatch" && value.method === "turn/start",
    ),
  ).toEqual([]);
});

it.each([
  "old-version",
  "api-key",
  "wrong-backend",
  "custom-provider",
  "pinned-override",
  "proxy",
])("fails closed on %s before fake inference", async (kind) => {
  if (kind === "old-version") await script({ version: "0.173.0" });
  if (kind === "api-key")
    await writeFile(
      join(home, "auth.json"),
      JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "secret-api-key" }),
    );
  if (kind === "wrong-backend")
    await script({
      backendIdentity: { id: "workspace-other", userId: "user-a" },
    });
  if (kind === "custom-provider")
    await script({ baselineConfig: { model_provider: "custom" } });
  if (kind === "pinned-override")
    await script({
      pinnedConfig: {
        model_providers: {
          openai: { base_url: "https://untrusted.invalid/v1" },
        },
      },
    });
  if (kind === "proxy")
    vi.stubEnv("HTTPS_PROXY", "http://secret-proxy.invalid");
  const response = await current();
  expect(response.error).toBeDefined();
  expect(JSON.stringify(response)).not.toContain("secret-");
  const calls = await logs().catch(() => []);
  expect(calls.filter((value) => value.kind === "dispatch")).toEqual([]);
});

it("neutralises enabled pool and inherited parent routing only for the bound child", async () => {
  vi.stubEnv("CODEX_OPENAI_BASE_URL", "http://pool.invalid/v1");
  vi.stubEnv("CODEX_POOL_AUTH_TOKEN", "pool-secret");
  vi.stubEnv("BB_ACCOUNT_POOL_PARENT_URL", "http://parent.invalid");
  vi.stubEnv("BB_ACCOUNT_POOL_PARENT_TOKEN", "parent-secret");
  expect((await current()).error).toBeUndefined();
  expect(
    (await logs())
      .filter((value) => value.kind === "launch")
      .every((value) => value.pool === false && value.proxy === false),
  ).toBe(true);
  expect(process.env.CODEX_POOL_AUTH_TOKEN).toBe("pool-secret");
});

it("never performs implicit provider migration for a bound resume", async () => {
  await script({ resumeMismatch: true });
  expect((await start(2, "resume")).error).toBeDefined();
  expect((await logs()).some((value) => value.method === "thread/fork")).toBe(
    false,
  );
});

it("rejects a changed native user after child exit and rebuild without launching a replacement account", async () => {
  expect((await start()).error).toBeUndefined();
  harness.sendRequest(20, "thread/discard", {
    threadId: "bound-thread",
    providerThreadId: "provider-bound",
    accountBinding: binding(),
  });
  expect((await harness.waitForResponse(20)).error).toBeUndefined();
  await saveCredentials("user-b", 2);
  expect((await start(21, "resume")).error?.message).toContain(
    "identity_mismatch",
  );
  expect(
    (await logs())
      .filter((value) => value.kind === "dispatch")
      .every((value) => value.auth?.userId === "user-a"),
  ).toBe(true);
});

it("records real child login and refresh stdin without persisting token sentinels", async () => {
  await script({ refreshOnTurn: true });
  const recordRoot = join(root, "recordings");
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL("./bound-bridge-recorder-runner.mjs", import.meta.url),
      ),
      fileURLToPath(new URL("./bridge.ts", import.meta.url)),
    ],
    {
      env: { ...process.env, BB_PROVIDER_BRIDGE_RECORD_DIR: recordRoot },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const replies = new Map<
    number,
    (value: { result?: unknown; error?: { message: string } }) => void
  >();
  const pending = new Map<
    number,
    { result?: unknown; error?: { message: string } }
  >();
  let stderr = "";
  child.stderr.on("data", (value: Buffer) => {
    stderr += value.toString();
  });
  const reader = createInterface({ input: child.stdout });
  reader.on("line", (line) => {
    const parsed = z
      .object({
        id: z.number(),
        result: z.unknown().optional(),
        error: z.object({ message: z.string() }).optional(),
      })
      .safeParse(JSON.parse(line));
    if (!parsed.success) return;
    const wait = replies.get(parsed.data.id);
    if (wait) wait(parsed.data);
    else pending.set(parsed.data.id, parsed.data);
  });
  const call = (id: number, method: string, params: object) =>
    new Promise<{ result?: unknown; error?: { message: string } }>(
      (resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Recorded bridge request timed out")),
          10000,
        );
        replies.set(id, (value) => {
          clearTimeout(timer);
          replies.delete(id);
          resolve(value);
        });
        const cached = pending.get(id);
        if (cached) {
          clearTimeout(timer);
          resolve(cached);
          return;
        }
        child.stdin.write(
          JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
        );
      },
    );
  try {
    const opened = await call(100, "thread/start", {
      threadId: "record-bound",
      cwd: root,
      instructionMode: "append",
      options: options(),
    });
    expect(opened.error, stderr).toBeUndefined();
    await saveCredentials("user-a", 2);
    const submitted = await call(101, "turn/start", {
      threadId: "record-bound",
      providerThreadId: "provider-bound",
      clientRequestId: "creq_recxrdbx22",
      input: [{ type: "text", text: "Fake recorded turn", mentions: [] }],
      options: options(),
    });
    expect(submitted.error, stderr).toBeUndefined();
    child.stdin.end();
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const recordingFiles = await readdir(recordRoot, { recursive: true });
    let recorded = "";
    for (const file of recordingFiles.filter((file) =>
      file.endsWith(".ndjson"),
    ))
      recorded += await readFile(join(recordRoot, file), "utf8");
    expect(recorded).toContain("account/login/start");
    expect(recorded).toContain("account/chatgptAuthTokens/refresh");
    expect(recorded).toContain("[REDACTED]");
    expect(recorded).not.toContain(sentinel);
    expect(recorded).not.toContain(credentials().tokens.access_token);
    expect(stderr).not.toContain(sentinel);
  } finally {
    reader.close();
    child.kill();
  }
}, 20000);

it("rejects current backend user changes even when the session construction signature stays unchanged", async () => {
  expect((await start()).error).toBeUndefined();
  await script({ backendIdentity: { id: "workspace-a", userId: "user-b" } });
  expect((await turn()).error).toBeDefined();
  expect(
    (await logs()).filter(
      (value) => value.kind === "dispatch" && value.method === "turn/start",
    ),
  ).toEqual([]);
});

it("checks the persisted binding again during a settings-triggered reconstruction", async () => {
  expect((await start()).error).toBeUndefined();
  await saveCredentials("user-b", 2);
  harness.sendRequest(22, "turn/start", {
    threadId: "bound-thread",
    providerThreadId: "provider-bound",
    clientRequestId: "creq_bxundaccx3",
    input: [{ type: "text", text: "Fake rebuild", mentions: [] }],
    options: {
      ...options(),
      envVars: { CODEX_HOME: home, BOUND_TEST_SETTING: "changed" },
    },
  });
  expect((await harness.waitForResponse(22)).error?.message).toContain(
    "identity_mismatch",
  );
  expect(
    (await logs()).filter(
      (value) => value.kind === "dispatch" && value.method === "turn/start",
    ),
  ).toEqual([]);
});

it("sanitizes backend failures during replacement proof and retires the original owner without fallback", async () => {
  await script({ refreshOnTurn: true });
  expect((await start()).error).toBeUndefined();
  await saveCredentials("user-a", 2);
  await script({
    refreshOnTurn: true,
    loginError: true,
    loginErrorMessage: sentinel,
  });
  const response = await turn();
  expect(response.error).toBeDefined();
  expect(JSON.stringify(response)).not.toContain(sentinel);
  expect(
    (await logs()).filter(
      (value) => value.kind === "dispatch" && value.method === "turn/start",
    ),
  ).toEqual([]);
});

it.each([false, true])(
  "cancels frozen bootstrap before registration when stopped, existing=%s",
  async (existing) => {
    if (existing) expect((await start()).error).toBeUndefined();
    const before = existing
      ? (await logs()).filter((entry) => entry.kind === "launch").length
      : 0;
    await script({ holdConfiguration: true });
    const constructing = start(51, existing ? "resume" : "start");
    await vi.waitFor(async () => {
      expect((await logs()).some((entry) => entry.kind === "held")).toBe(true);
    });
    harness.sendRequest(52, "thread/stop", {
      threadId: "bound-thread",
      providerThreadId: "provider-bound",
      intent: "interrupt",
      activeTurnId: null,
    });
    expect((await harness.waitForResponse(52)).error).toBeUndefined();
    await script();
    expect((await constructing).error).toBeDefined();
    const entries = await logs();
    expect(entries.filter((entry) => entry.kind === "launch")).toHaveLength(
      before + 1,
    );
    expect(
      entries.filter(
        (entry) => entry.kind === "dispatch" && entry.method === "thread/start",
      ),
    ).toHaveLength(existing ? 1 : 0);
    expect(
      entries.some(
        (entry) =>
          entry.kind === "dispatch" && entry.method === "thread/resume",
      ),
    ).toBe(false);
  },
);

it("revokes an in-flight refreshed token proof at Stop entry", async () => {
  await script({ refreshOnTurn: true });
  expect((await start()).error).toBeUndefined();
  await saveCredentials("user-a", 2);
  await script({ refreshOnTurn: true, holdPinnedConfiguration: true });
  const submitting = turn(7);
  await vi.waitFor(async () => {
    expect((await logs()).some((entry) => entry.kind === "held")).toBe(true);
  });
  harness.sendRequest(61, "thread/stop", {
    threadId: "bound-thread",
    providerThreadId: "provider-bound",
    intent: "interrupt",
    activeTurnId: null,
  });
  await script();
  expect((await harness.waitForResponse(61)).error).toBeUndefined();
  expect((await submitting).error).toBeDefined();
  expect(
    (await logs()).some(
      (entry) => entry.kind === "dispatch" && entry.method === "turn/start",
    ),
  ).toBe(false);
});

it("fails a missing account response within the bound RPC budget without dispatching a turn", async () => {
  expect((await start()).error).toBeUndefined();
  await script({ hangAccountRead: true });
  const began = Date.now();
  const response = await turn(8);
  expect(Date.now() - began).toBeLessThan(4000);
  expect(response.error).toBeDefined();
  expect(JSON.stringify(response)).not.toContain(sentinel);
  expect(
    (await logs()).some(
      (entry) => entry.kind === "dispatch" && entry.method === "turn/start",
    ),
  ).toBe(false);
});

it("rechecks the selected identity when an exited bound child is automatically rebuilt", async () => {
  await script({ exitAfterConstruction: true });
  expect((await start()).error).toBeUndefined();
  await vi.waitFor(async () => {
    expect((await logs()).some((entry) => entry.kind === "exited")).toBe(true);
  });
  await script();
  await saveCredentials("user-b", 2);
  const response = await turn(9);
  expect(response.error?.message).toContain("identity_mismatch");
  expect(
    (await logs()).filter((entry) => entry.kind === "launch"),
  ).toHaveLength(3);
  expect(
    (await logs()).some(
      (entry) => entry.kind === "dispatch" && entry.method === "turn/start",
    ),
  ).toBe(false);
});

it("waits for the pending main child to exit before acknowledging Stop", async () => {
  await script({ holdPinnedConfiguration: true, slowTerminationMs: 150 });
  const constructing = start(71);
  await vi.waitFor(async () => {
    expect((await logs()).some((entry) => entry.kind === "held")).toBe(true);
  });
  const terminatedBefore = (await logs()).filter(
    (entry) => entry.kind === "terminated",
  ).length;
  harness.sendRequest(72, "thread/stop", {
    threadId: "bound-thread",
    providerThreadId: "provider-bound",
    intent: "interrupt",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(72)).error).toBeUndefined();
  expect(
    (await logs()).filter((entry) => entry.kind === "terminated"),
  ).toHaveLength(terminatedBefore + 1);
  expect((await constructing).error).toBeDefined();
  expect((await logs()).some((entry) => entry.kind === "dispatch")).toBe(false);
});

it("routes the version-gated banked reset through the actual bound native child, reconciles the same key and rejects a released session", async () => {
  await script({ bankedReset: true });
  expect((await start()).error).toBeUndefined();
  const call = async (
    id: number,
    params: Parameters<typeof harness.sendRequest>[2],
  ) => {
    harness.sendRequest(id, "provider/quota/reset", params);
    return harness.waitForResponse(id);
  };
  const initial = await call(501, {
    action: "read",
    threadId: "bound-thread",
    binding: binding(),
  });
  expect(initial.error).toBeUndefined();
  const {
    internal_DO_NOT_USE_quotaNativeAnswerSchema: quotaNativeAnswerSchema,
  } = await import("@get-bb/plugin-sdk/provider-bridge");
  const read = quotaNativeAnswerSchema.parse(initial.result);
  if (!read.supported) throw new Error(read.reason);
  expect(read.observation.availableCount).toBe(2);
  expect(read.observation.windows[1].usedPercent).toBe(27);
  const now = Date.now(),
    proof = {
      billing: read.billing,
      admittedTransport: read.observation.transportLease,
      currentLease: read.lease,
      intent: {
        idempotencyKey: "00000000-0000-4000-8000-000000000091",
        creditId: "fixture-credit",
        coverage: "codexRateLimits",
      },
      state: "admitted",
      admittedAt: now,
      reconcileDeadlineAt: now + 60000,
      eligibility: {
        creditId: "fixture-credit",
        coverage: "codexRateLimits",
        status: "available",
        grantedAt: Math.floor(now / 1000) - 10,
        observedAt: read.observation.observedAt,
        availableCount: 2,
        expiresAt: null,
      },
    };
  const consumed = quotaNativeAnswerSchema.parse(
    (await call(502, { action: "consume", threadId: "bound-thread", proof }))
      .result,
  );
  expect(consumed.supported).toBe(true);
  if (!consumed.supported) throw new Error(consumed.reason);
  expect(consumed.result?.status).toBe("confirmed");
  expect(consumed.observation.availableCount).toBe(1);
  const reconciled = quotaNativeAnswerSchema.parse(
    (
      await call(503, {
        action: "reconcile",
        threadId: "bound-thread",
        proof: { ...proof, state: "uncertain", currentLease: consumed.lease },
      })
    ).result,
  );
  if (!reconciled.supported) throw new Error(reconciled.reason);
  expect(reconciled.result?.outcome).toBe("alreadyRedeemed");
  expect(reconciled.observation.availableCount).toBe(1);
  harness.sendRequest(504, "thread/discard", {
    threadId: "bound-thread",
    providerThreadId: "provider-bound",
    accountBinding: binding(),
  });
  await harness.waitForResponse(504);
  expect(
    (
      await call(505, {
        action: "read",
        threadId: "bound-thread",
        binding: binding(),
      })
    ).result,
  ).toEqual({ supported: false, reason: "session_unavailable" });
});
