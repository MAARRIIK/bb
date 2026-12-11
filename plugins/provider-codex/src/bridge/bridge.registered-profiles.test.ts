import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness,
  type BridgeJsonRpcObject,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import {
  experimental_providerCurrentAccountIdentitySchema as identitySchema,
  experimental_providerAccountProfilesCreateResultSchema as createSchema,
  experimental_providerAccountProfilesListResultSchema as listSchema,
  type ExperimentalProviderAccountBindingSnapshot,
} from "@get-bb/plugin-sdk/provider-bridge";
import {
  handleLine,
  experimental_killAllChildrenForTests,
  experimental_providerBridge,
} from "./bridge.js";
import { CodexAccountProfileRegistry } from "./account-profiles.js";
import { FULL_ACCESS_SESSION_OPTIONS } from "./fake-codex-app-server-harness.js";

let root: string;
let dataDir: string;
let scriptPath: string;
let logPath: string;
let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let requestId: number;
const sentinel = "registered-native-token-sentinel";
const logSchema = z.object({
  kind: z.string(),
  method: z.string().optional(),
  pid: z.number().optional(),
  home: z.string().optional(),
  auth: z.object({ id: z.string(), userId: z.string() }).nullable().optional(),
  pool: z.boolean().optional(),
  proxy: z.boolean().optional(),
  status: z.string().optional(),
  allowed: z.boolean().optional(),
});

function credentials(index: number, version = 1, user = "user-" + index) {
  return {
    auth_mode: "chatgpt",
    tokens: {
      account_id: "workspace-" + index,
      access_token:
        "header." +
        Buffer.from(
          JSON.stringify({
            exp: Math.floor(Date.now() / 1000) + 3600,
            "https://api.openai.com/auth": {
              chatgpt_account_id: "workspace-" + index,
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
async function logs() {
  try {
    return (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => logSchema.parse(JSON.parse(line)));
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return [];
    throw error;
  }
}
async function script(values: Record<string, unknown> = {}) {
  await writeFile(scriptPath, JSON.stringify({ logPath, ...values }));
}
async function rpc(method: string, params: BridgeJsonRpcObject) {
  const id = requestId++;
  harness.sendRequest(id, method, params);
  return harness.waitForResponse(id);
}
async function profile(index: number) {
  const created = await rpc("provider/account/profiles/create", {
    providerId: "codex",
  });
  expect(created.error).toBeUndefined();
  const { profileId } = createSchema.parse(created.result);
  const registry = await CodexAccountProfileRegistry.open(dataDir);
  const selected = await registry.resolve(profileId);
  await writeFile(
    join(selected.canonicalHome, "auth.json"),
    JSON.stringify(credentials(index)),
  );
  return { profileId, home: selected.canonicalHome, index };
}
async function capture(
  selected: { profileId: string },
  accountBinding?: ExperimentalProviderAccountBindingSnapshot,
) {
  return rpc("provider/account/current", {
    providerId: "codex",
    cwd: root,
    accountProfile: { kind: "registered", profileId: selected.profileId },
    accountBinding: accountBinding ?? null,
  });
}
async function captured(selected: {
  profileId: string;
}): Promise<ExperimentalProviderAccountBindingSnapshot> {
  const response = await capture(selected);
  expect(response.error).toBeUndefined();
  const identity = identitySchema.parse(response.result);
  expect(identity.profile).toMatchObject({
    kind: "registered",
    profileId: selected.profileId,
  });
  return {
    bindingId: "binding-" + selected.profileId,
    revision: 1,
    hostId: "host-registered",
    providerId: "codex",
    identity,
  };
}
function options(binding: ExperimentalProviderAccountBindingSnapshot) {
  return { ...FULL_ACCESS_SESSION_OPTIONS, accountBinding: binding };
}
async function construct(
  binding: ExperimentalProviderAccountBindingSnapshot,
  threadId: string,
  kind = "start",
) {
  return rpc("thread/" + kind, {
    threadId,
    cwd: root,
    instructionMode: "append",
    options: options(binding),
    ...(kind === "resume" ? { providerThreadId: "provider-bound" } : {}),
    ...(kind === "fork" ? { sourceProviderThreadId: "provider-bound" } : {}),
  });
}
async function turn(
  binding: ExperimentalProviderAccountBindingSnapshot,
  threadId: string,
) {
  return rpc("turn/start", {
    threadId,
    providerThreadId: "provider-bound",
    clientRequestId: "creq_regxaccx34",
    input: [
      { type: "text", text: "Synthetic registered-profile turn", mentions: [] },
    ],
    options: options(binding),
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bb-registered-codex-"));
  dataDir = join(root, "bridge-data");
  await mkdir(dataDir);
  scriptPath = join(root, "script.json");
  logPath = join(root, "calls.jsonl");
  requestId = 1;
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
  vi.stubEnv("CODEX_HOME", join(root, "current-home-must-not-be-used"));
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
  experimental_providerBridge.start?.({
    pluginId: "provider-codex",
    dataDir,
    tempDir: root,
  });
  harness = createBridgeJsonRpcTestHarness(handleLine);
});
afterEach(async () => {
  experimental_killAllChildrenForTests();
  harness.restore();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("runs actual registered capture, bound models, native start/refresh/resume/fork for exactly three isolated profiles", async () => {
  const profiles = await Promise.all([profile(0), profile(1), profile(2)]);
  expect(new Set(profiles.map((item) => item.home)).size).toBe(3);
  expect(await logs()).toEqual([]);
  const listed = await rpc("provider/account/profiles/list", {
    providerId: "codex",
  });
  expect(listed.error).toBeUndefined();
  expect(listSchema.parse(listed.result)).toHaveLength(3);
  expect(JSON.stringify(listed)).not.toContain(root);
  expect(JSON.stringify(listed)).not.toContain(sentinel);
  const bindings = [];
  for (const selected of profiles) {
    const binding = await captured(selected);
    bindings.push(binding);
    expect(binding.identity.account).toEqual({
      id: "workspace-" + selected.index,
      userId: "user-" + selected.index,
    });
    const models = await rpc("model/list", {
      cwd: root,
      accountBinding: binding,
    });
    expect(models.error).toBeUndefined();
    expect(
      z.object({ accountIdentity: identitySchema }).parse(models.result)
        .accountIdentity,
    ).toEqual(binding.identity);
    const threadId = "registered-thread-" + selected.index;
    await script({ refreshOnTurn: true });
    expect((await construct(binding, threadId)).error).toBeUndefined();
    const launchesBeforeRefresh = (await logs()).filter(
      (entry) => entry.kind === "launch",
    ).length;
    await writeFile(
      join(selected.home, "auth.json"),
      JSON.stringify(credentials(selected.index, 2)),
    );
    const dispatched = await turn(binding, threadId);
    expect(dispatched.error).toBeUndefined();
    expect(
      (await logs()).filter((entry) => entry.kind === "launch").length,
    ).toBeGreaterThan(launchesBeforeRefresh);
    expect(
      z.object({ accountIdentity: identitySchema }).parse(dispatched.result)
        .accountIdentity,
    ).toEqual(binding.identity);
    await script();
    for (const kind of ["resume", "fork"]) {
      const restored = await construct(binding, threadId, kind);
      expect(restored.error).toBeUndefined();
      expect(
        z.object({ accountIdentity: identitySchema }).parse(restored.result)
          .accountIdentity,
      ).toEqual(binding.identity);
    }
  }
  expect(
    new Set(bindings.map((binding) => binding.identity.profile.fingerprint))
      .size,
  ).toBe(3);
  const entries = await logs();
  const homeByPid = new Map(
    entries
      .filter((entry) => entry.kind === "launch")
      .map((entry) => [entry.pid, entry.home]),
  );
  expect(
    [...homeByPid.values()].every((home) =>
      profiles.some((selected) => selected.home === home),
    ),
  ).toBe(true);
  for (const entry of entries.filter((entry) => entry.auth != null)) {
    const selected = profiles.find(
      (item) => item.home === homeByPid.get(entry.pid),
    );
    expect(selected).toBeDefined();
    expect(entry.auth).toEqual({
      id: "workspace-" + selected?.index,
      userId: "user-" + selected?.index,
    });
  }
  experimental_killAllChildrenForTests();
  experimental_providerBridge.start?.({
    pluginId: "provider-codex",
    dataDir,
    tempDir: root,
  });
  const reopened = await rpc("model/list", {
    cwd: root,
    accountBinding: bindings[0],
  });
  expect(reopened.error).toBeUndefined();
  expect(
    z.object({ accountIdentity: identitySchema }).parse(reopened.result)
      .accountIdentity,
  ).toEqual(bindings[0]?.identity);
}, 30_000);

it("keeps all A/B/C homes and quota identity isolated across parent pool, selective revocation and bridge reopen", async () => {
  vi.stubEnv("CODEX_OPENAI_BASE_URL", "http://pool.invalid/v1");
  vi.stubEnv("CODEX_POOL_AUTH_TOKEN", "parent-pool-token");
  vi.stubEnv("BB_ACCOUNT_POOL_PARENT_URL", "http://parent.invalid");
  vi.stubEnv("BB_ACCOUNT_POOL_PARENT_TOKEN", "parent-token");
  await script({ usageAllowed: false });
  const profiles = await Promise.all([profile(0), profile(1), profile(2)]);
  const bindings = [];
  for (const selected of profiles) {
    const binding = await captured(selected);
    bindings.push(binding);
    expect(binding.identity.account).toEqual({
      id: "workspace-" + selected.index,
      userId: "user-" + selected.index,
    });
    expect(
      (await rpc("model/list", { cwd: root, accountBinding: binding })).error,
    ).toBeUndefined();
    expect(
      (await construct(binding, "matrix-" + selected.index)).error,
    ).toBeUndefined();
    expect(
      (await turn(binding, "matrix-" + selected.index)).error,
    ).toBeUndefined();
  }
  const untouched = await Promise.all(
    profiles
      .slice(1)
      .map((selected) => readFile(join(selected.home, "auth.json"), "utf8")),
  );
  expect(
    (
      await rpc("provider/account/profiles/revoke", {
        providerId: "codex",
        profileId: profiles[0]!.profileId,
      })
    ).result,
  ).toEqual({ ok: true });
  experimental_killAllChildrenForTests();
  experimental_providerBridge.start?.({
    pluginId: "provider-codex",
    dataDir,
    tempDir: root,
  });
  for (const [index, binding] of bindings.entries()) {
    const response = await rpc("model/list", {
      cwd: root,
      accountBinding: binding,
    });
    const resumed = await construct(binding, "reopened-" + index, "resume");
    if (index === 0) {
      expect(response.error).toBeDefined();
      expect(resumed.error).toBeDefined();
    } else {
      expect(
        z.object({ accountIdentity: identitySchema }).parse(response.result)
          .accountIdentity,
      ).toEqual(binding.identity);
      expect(resumed.error).toBeUndefined();
      expect(
        z.object({ accountIdentity: identitySchema }).parse(resumed.result)
          .accountIdentity,
      ).toEqual(binding.identity);
    }
  }
  expect(
    await Promise.all(
      profiles
        .slice(1)
        .map((selected) => readFile(join(selected.home, "auth.json"), "utf8")),
    ),
  ).toEqual(untouched);
  const entries = await logs();
  for (const selected of profiles) {
    const quota = entries.filter(
      (entry) =>
        entry.kind === "quota-read" &&
        entry.auth?.id === "workspace-" + selected.index,
    );
    expect(quota.length).toBeGreaterThan(0);
    expect(
      quota.every(
        (entry) =>
          entry.allowed === false &&
          entry.auth?.userId === "user-" + selected.index,
      ),
    ).toBe(true);
    for (const entry of quota)
      expect(
        entries.find(
          (launch) => launch.kind === "launch" && launch.pid === entry.pid,
        )?.home,
      ).toBe(selected.home);
  }
  expect(
    entries
      .filter((entry) => entry.kind === "launch")
      .every(
        (entry) =>
          entry.pool === false &&
          entry.proxy === false &&
          profiles.some((selected) => selected.home === entry.home),
      ),
  ).toBe(true);
  expect(process.env.CODEX_POOL_AUTH_TOKEN).toBe("parent-pool-token");
  vi.stubEnv("HTTPS_PROXY", "http://inherited-proxy.invalid");
  const before = (await logs()).length;
  for (const binding of bindings.slice(1))
    expect((await construct(binding, "proxy-refused")).error).toBeDefined();
  expect(
    (await logs()).slice(before).some((entry) => entry.kind === "dispatch"),
  ).toBe(false);
}, 30000);

it("rejects a late A catalog after revocation while B/C catalogs keep their own identity", async () => {
  const profiles = await Promise.all([profile(0), profile(1), profile(2)]);
  const bindings = [];
  for (const selected of profiles) bindings.push(await captured(selected));
  await script({ holdModels: true });
  const pending = rpc("model/list", { cwd: root, accountBinding: bindings[0] });
  try {
    await vi.waitFor(async () =>
      expect((await logs()).some((entry) => entry.kind === "held-models")).toBe(
        true,
      ),
    );
    await rpc("provider/account/profiles/revoke", {
      providerId: "codex",
      profileId: profiles[0]!.profileId,
    });
    await script();
    expect((await pending).error).toBeDefined();
    for (const binding of bindings.slice(1)) {
      const response = await rpc("model/list", {
        cwd: root,
        accountBinding: binding,
      });
      expect(response.error).toBeUndefined();
      expect(
        z.object({ accountIdentity: identitySchema }).parse(response.result)
          .accountIdentity,
      ).toEqual(binding.identity);
    }
  } finally {
    await script();
    await pending;
  }
}, 15000);

it("rejects selected-profile requests to ambient provider usage before any child or credential read", async () => {
  const selected = await profile(0);
  const binding = await captured(selected);
  const before = (await logs()).length;
  const selectors: BridgeJsonRpcObject[] = [
    { accountBinding: binding },
    { accountBindingId: binding.bindingId },
    { accountRef: binding.bindingId },
    { accountProfile: { kind: "registered", profileId: selected.profileId } },
  ];
  for (const selector of selectors) {
    const response = await rpc("provider/usage", {
      providerId: "codex",
      ...selector,
    });
    expect(response.error).toBeDefined();
  }
  expect((await logs()).length).toBe(before);
});

it("rejects explicit selector disagreement and unbound registered execution before any native child", async () => {
  const selected = await profile(0);
  const binding = await captured(selected);
  const before = (await logs()).length;
  for (const method of ["thread/start", "thread/resume", "thread/fork"]) {
    const refused = await rpc(method, {
      threadId: "invalid-registered",
      providerThreadId: "provider-bound",
      sourceProviderThreadId: "provider-bound",
      cwd: root,
      instructionMode: "append",
      options: {
        ...FULL_ACCESS_SESSION_OPTIONS,
        accountProfile: { kind: "registered", profileId: selected.profileId },
      },
    });
    expect(refused.error).toBeDefined();
  }
  const mismatch = await rpc("provider/account/current", {
    providerId: "codex",
    cwd: root,
    accountProfile: { kind: "current" },
    accountBinding: binding,
  });
  expect(mismatch.error).toBeDefined();
  const models = await rpc("model/list", {
    cwd: root,
    accountProfile: { kind: "registered", profileId: selected.profileId },
  });
  expect(models.error).toBeDefined();
  expect((await logs()).length).toBe(before);
});

it("refuses a changed native owner during cold reconstruction without retargeting the registered profile", async () => {
  const selected = await profile(0);
  const binding = await captured(selected);
  await writeFile(
    join(selected.home, "auth.json"),
    JSON.stringify(credentials(0, 2, "different-user")),
  );
  const refused = await construct(binding, "wrong-owner", "resume");
  expect(refused.error).toBeDefined();
  expect(
    (await logs()).filter((entry) => entry.method === "thread/resume"),
  ).toEqual([]);
  expect((await capture(selected)).error).toBeDefined();
  expect((await logs()).filter((entry) => entry.kind === "dispatch")).toEqual(
    [],
  );
});

it.each(["missing", "corrupt"])(
  "does not recreate %s owner metadata from another native login, including fresh capture",
  async (state) => {
    const selected = await profile(0);
    const binding = await captured(selected);
    const ownerPath = join(
      dataDir,
      "account-profiles",
      "v1",
      "owners",
      selected.profileId + ".json",
    );
    if (state === "missing") await rm(ownerPath);
    else await writeFile(ownerPath, "{broken owner metadata");
    await writeFile(
      join(selected.home, "auth.json"),
      JSON.stringify(credentials(0, 2, "replacement-user")),
    );
    const before = (await logs()).length;
    for (const kind of ["start", "resume", "fork"])
      expect(
        (await construct(binding, "lost-owner-" + kind, kind)).error,
      ).toBeDefined();
    expect(
      (await rpc("model/list", { cwd: root, accountBinding: binding })).error,
    ).toBeDefined();
    expect((await capture(selected, binding)).error).toBeDefined();
    expect((await capture(selected)).error).toBeDefined();
    expect((await logs()).length).toBe(before);
  },
);

it("fences an already-created owner after profile revocation and preserves the tombstone after bridge restart", async () => {
  const selected = await profile(0);
  const binding = await captured(selected);
  expect((await construct(binding, "revoked-thread")).error).toBeUndefined();
  expect(
    (
      await rpc("provider/account/profiles/revoke", {
        providerId: "codex",
        profileId: selected.profileId,
      })
    ).result,
  ).toEqual({ ok: true });
  expect((await turn(binding, "revoked-thread")).error).toBeDefined();
  expect(
    (await logs()).filter(
      (entry) => entry.kind === "dispatch" && entry.method === "turn/start",
    ),
  ).toEqual([]);
  experimental_killAllChildrenForTests();
  experimental_providerBridge.start?.({
    pluginId: "provider-codex",
    dataDir,
    tempDir: root,
  });
  expect((await capture(selected)).error).toBeDefined();
  const listed = await rpc("provider/account/profiles/list", {
    providerId: "codex",
  });
  expect(listSchema.parse(listed.result)).toEqual([
    { profileId: selected.profileId, state: "revoked" },
  ]);
});

it("rejects a canonical home alias instead of switching to another profile or the ambient current home", async () => {
  const first = await profile(0);
  const second = await profile(1);
  const binding = await captured(first);
  await rename(first.home, first.home + "-original");
  await symlink(second.home, first.home);
  const before = (await logs()).length;
  expect((await capture(first, binding)).error).toBeDefined();
  expect((await construct(binding, "home-alias")).error).toBeDefined();
  expect((await logs()).length).toBe(before);
});

it("rechecks the registered profile after a held native configuration await before reading or injecting credentials", async () => {
  const selected = await profile(0);
  await script({ holdConfiguration: true });
  const pending = capture(selected);
  await vi.waitFor(async () =>
    expect((await logs()).some((entry) => entry.kind === "held")).toBe(true),
  );
  expect(
    (
      await rpc("provider/account/profiles/revoke", {
        providerId: "codex",
        profileId: selected.profileId,
      })
    ).error,
  ).toBeUndefined();
  await script();
  expect((await pending).error).toBeDefined();
  expect(
    (await logs()).filter((entry) => entry.method === "account/login/start"),
  ).toEqual([]);
  expect(
    await readdir(join(dataDir, "account-profiles", "v1", "owners")),
  ).toEqual([]);
});

it("rejects management env, path and cwd fields without creating a profile or probing native auth", async () => {
  const invalidOptions: BridgeJsonRpcObject[] = [
    { cwd: root },
    { envVars: { CODEX_HOME: root } },
    { home: root },
    { providerOptions: { home: root } },
  ];
  for (const extra of invalidOptions) {
    const refused = await rpc("provider/account/profiles/create", {
      providerId: "codex",
      ...extra,
    });
    expect(refused.error).toBeDefined();
  }
  const listed = await rpc("provider/account/profiles/list", {
    providerId: "codex",
  });
  expect(listSchema.parse(listed.result)).toEqual([]);
  expect(await logs()).toEqual([]);
});

it.each([false, true])(
  "pauses an active goal and interrupts a held registered turn during Stop, revoked=%s",
  async (revoked) => {
    const selected = await profile(0);
    const binding = await captured(selected);
    await script({ activeGoal: true, completeOnInterrupt: true });
    expect((await construct(binding, "stop-registered")).error).toBeUndefined();
    const states = () =>
      harness.messages
        .flatMap((message) =>
          message.method === "thread/delta"
            ? z
                .object({
                  deltas: z.array(
                    z.object({
                      kind: z.string(),
                      extensionKind: z.string().optional(),
                      payload: z.unknown().optional(),
                    }),
                  ),
                })
                .parse(message.params).deltas
            : [],
        )
        .filter(
          (delta) =>
            delta.kind === "extension.state" &&
            delta.extensionKind === "provider-codex/goal",
        )
        .map(
          (delta) =>
            z.object({ status: z.string() }).parse(delta.payload).status,
        );
    await vi.waitFor(() => expect(states()).toContain("active"));
    expect((await turn(binding, "stop-registered")).error).toBeUndefined();
    if (revoked)
      expect(
        (
          await rpc("provider/account/profiles/revoke", {
            providerId: "codex",
            profileId: selected.profileId,
          })
        ).error,
      ).toBeUndefined();
    const before = (await logs()).length;
    const stopped = await rpc("thread/stop", {
      threadId: "stop-registered",
      providerThreadId: "provider-bound",
      intent: "interrupt",
      activeTurnId: "turn-bound-1",
    });
    expect(stopped.error).toBeUndefined();
    expect(stopped.result).toEqual({ ok: true });
    const after = (await logs())
      .slice(before)
      .filter((entry) => entry.kind === "request");
    expect(
      after.some(
        (entry) =>
          entry.method === "thread/goal/set" && entry.status === "paused",
      ),
    ).toBe(true);
    expect(after.some((entry) => entry.method === "turn/interrupt")).toBe(true);
    expect(
      after.findIndex((entry) => entry.method === "thread/goal/set"),
    ).toBeLessThan(
      after.findIndex((entry) => entry.method === "turn/interrupt"),
    );
    expect(
      after.some(
        (entry) =>
          entry.method === "turn/start" ||
          entry.method === "model/list" ||
          entry.method === "account/login/start",
      ),
    ).toBe(false);
    const nativePid = (await logs()).find(
      (entry) => entry.kind === "request" && entry.method === "turn/start",
    )?.pid;
    if (nativePid === undefined)
      throw new Error("Missing synthetic native turn process");
    expect(() => process.kill(nativePid, 0)).toThrow();
    expect((await turn(binding, "stop-registered")).error).toBeDefined();
    expect(states()).toContain("paused");
  },
);

it("pins the first trusted bridge data directory while bound sessions exist", async () => {
  const selected = await profile(0);
  const binding = await captured(selected);
  expect((await construct(binding, "pinned-bootstrap")).error).toBeUndefined();
  const replacement = join(root, "replacement-data");
  await mkdir(replacement);
  expect(() =>
    experimental_providerBridge.start?.({
      pluginId: "provider-codex",
      dataDir: replacement,
      tempDir: root,
    }),
  ).toThrow("profile_unavailable");
  const models = await rpc("model/list", {
    cwd: root,
    accountBinding: binding,
  });
  expect(models.error).toBeUndefined();
  expect(
    z.object({ accountIdentity: identitySchema }).parse(models.result)
      .accountIdentity,
  ).toEqual(binding.identity);
});

const maintenanceOperations = [
  { method: "thread/archive", nativeMethod: "thread/archive" },
  { method: "thread/unarchive", nativeMethod: "thread/unarchive" },
  { method: "thread/discard", nativeMethod: "thread/archive" },
  { method: "thread/name/set", nativeMethod: "thread/name/set" },
  { method: "thread/goal/clear", nativeMethod: "thread/goal/clear" },
];

function maintain(
  method: string,
  threadId: string,
  context: BridgeJsonRpcObject,
) {
  return rpc(method, {
    threadId,
    providerThreadId: "provider-bound",
    ...(method === "thread/name/set"
      ? { title: "Registered private title" }
      : {}),
    ...context,
  });
}

it("runs all five maintenance operations after Stop and bridge restart in each of three accepted private homes", async () => {
  await script({ registeredMaintenance: true });
  const profiles = await Promise.all([profile(0), profile(1), profile(2)]);
  for (const selected of profiles) {
    const binding = await captured(selected);
    for (const state of ["stopped", "restarted"]) {
      for (const operation of maintenanceOperations) {
        const threadId = "maintenance-" + selected.index + "-" + state;
        expect((await construct(binding, threadId)).error).toBeUndefined();
        if (state === "stopped") {
          expect(
            (
              await rpc("thread/stop", {
                threadId,
                providerThreadId: "provider-bound",
                intent: "release",
                activeTurnId: null,
              })
            ).result,
          ).toEqual({ ok: true });
        } else {
          experimental_killAllChildrenForTests();
          experimental_providerBridge.start?.({
            pluginId: "provider-codex",
            dataDir,
            tempDir: root,
          });
        }
        const before = (await logs()).length;
        const response = await maintain(operation.method, threadId, {
          accountBinding: binding,
          cwd: root,
        });
        expect(response.error).toBeUndefined();
        expect(response.result).toEqual(
          operation.method === "thread/goal/clear"
            ? { cleared: true }
            : { ok: true },
        );
        const entries = await logs();
        const current = entries.slice(before);
        expect(
          current
            .filter((entry) => entry.kind === "launch")
            .map((entry) => entry.home),
        ).toEqual([selected.home, selected.home]);
        const action = current.find(
          (entry) => entry.method === operation.nativeMethod,
        );
        expect(action?.auth).toEqual(binding.identity.account);
        expect(
          entries.find(
            (entry) => entry.kind === "launch" && entry.pid === action?.pid,
          )?.home,
        ).toBe(selected.home);
      }
    }
  }
}, 60000);

it("requires the exact accepted warm binding and rejects incomplete cold maintenance context before native work", async () => {
  await script({ registeredMaintenance: true });
  const selected = await profile(0);
  const binding = await captured(selected);
  const threadId = "warm-maintenance";
  for (const operation of maintenanceOperations) {
    const messageStart = harness.messages.length;
    expect((await construct(binding, threadId)).error).toBeUndefined();
    await vi.waitFor(() =>
      expect(
        harness.messages.slice(messageStart).some(
          (message) =>
            message.method === "thread/delta" &&
            z
              .object({
                deltas: z.array(
                  z.object({
                    kind: z.string(),
                    extensionKind: z.string().optional(),
                  }),
                ),
              })
              .parse(message.params)
              .deltas.some(
                (delta) =>
                  delta.kind === "extension.state" &&
                  delta.extensionKind === "bb/provider-model-catalog",
              ),
        ),
      ).toBe(true),
    );
    const before = (await logs()).length;
    const invalidContexts: BridgeJsonRpcObject[] = [
      {},
      { accountBinding: { ...binding, bindingId: "other-binding" } },
      { accountBinding: binding, accountProfile: { kind: "current" } },
      { accountBinding: binding, providerThreadId: "other-provider-thread" },
      { accountProfile: { kind: "registered", profileId: selected.profileId } },
    ];
    for (const context of invalidContexts)
      expect(
        (await maintain(operation.method, threadId, context)).error,
      ).toBeDefined();
    expect((await logs()).length).toBe(before);
    const accepted = await maintain(operation.method, threadId, {
      accountBinding: binding,
    });
    expect(accepted.error).toBeUndefined();
    expect(
      (
        await rpc("thread/stop", {
          threadId,
          providerThreadId: "provider-bound",
          intent: "release",
          activeTurnId: null,
        })
      ).result,
    ).toEqual({ ok: true });
    const stopped = (await logs()).length;
    expect(
      (await maintain(operation.method, threadId, { accountBinding: binding }))
        .error,
    ).toBeDefined();
    expect(
      (
        await maintain(operation.method, threadId, {
          cwd: root,
          accountProfile: { kind: "registered", profileId: selected.profileId },
        })
      ).error,
    ).toBeDefined();
    expect((await logs()).length).toBe(stopped);
  }
});

it.each(["revoked", "owner-missing", "home-missing"])(
  "refuses all cold maintenance without an ambient child when the registered profile is %s",
  async (state) => {
    await script({ registeredMaintenance: true });
    const selected = await profile(0);
    const binding = await captured(selected);
    if (state === "revoked")
      expect(
        (
          await rpc("provider/account/profiles/revoke", {
            providerId: "codex",
            profileId: selected.profileId,
          })
        ).result,
      ).toEqual({ ok: true });
    else if (state === "owner-missing")
      await rm(
        join(
          dataDir,
          "account-profiles",
          "v1",
          "owners",
          selected.profileId + ".json",
        ),
      );
    else await rm(selected.home, { recursive: true });
    experimental_killAllChildrenForTests();
    experimental_providerBridge.start?.({
      pluginId: "provider-codex",
      dataDir,
      tempDir: root,
    });
    const before = (await logs()).length;
    for (const operation of maintenanceOperations)
      expect(
        (
          await maintain(operation.method, "unavailable-maintenance", {
            accountBinding: binding,
            cwd: root,
          })
        ).error,
      ).toBeDefined();
    expect((await logs()).length).toBe(before);
  },
);

it("keeps accepted current-profile maintenance on its exact home fingerprint and refuses a changed current default", async () => {
  await script({ registeredMaintenance: true });
  const originalHome = join(root, "accepted-current-home");
  const replacementHome = join(root, "replacement-current-home");
  for (const home of [originalHome, replacementHome]) {
    await mkdir(home);
    await writeFile(join(home, "auth.json"), JSON.stringify(credentials(3)));
  }
  vi.stubEnv("CODEX_HOME", originalHome);
  const canonicalHome = await realpath(originalHome);
  const capturedCurrent = await rpc("provider/account/current", {
    providerId: "codex",
    cwd: root,
  });
  expect(capturedCurrent.error).toBeUndefined();
  const identity = identitySchema.parse(capturedCurrent.result);
  expect(identity.profile.kind).toBe("current");
  const binding: ExperimentalProviderAccountBindingSnapshot = {
    bindingId: "bound-current-maintenance",
    hostId: "host-registered",
    providerId: "codex",
    revision: 1,
    identity,
  };
  for (const operation of maintenanceOperations) {
    const before = (await logs()).length;
    expect(
      (
        await maintain(operation.method, "current-maintenance", {
          accountBinding: binding,
          cwd: root,
        })
      ).error,
    ).toBeUndefined();
    const entries = (await logs()).slice(before);
    expect(
      entries
        .filter((entry) => entry.kind === "launch")
        .map((entry) => entry.home),
    ).toEqual([canonicalHome, canonicalHome]);
    expect(
      entries.find((entry) => entry.method === operation.nativeMethod)?.auth,
    ).toEqual(identity.account);
  }
  vi.stubEnv("CODEX_HOME", replacementHome);
  const before = (await logs()).length;
  for (const operation of maintenanceOperations)
    expect(
      (
        await maintain(operation.method, "current-maintenance", {
          accountBinding: binding,
          cwd: root,
        })
      ).error,
    ).toBeDefined();
  expect((await logs()).length).toBe(before);
});

it.each(["warm", "cold"])(
  "keeps bound %s archive and unarchive idempotent inside the accepted profile guard",
  async (state) => {
    await script({ maintenanceStateErrors: true });
    const selected = await profile(0);
    const binding = await captured(selected);
    for (const method of [
      "thread/archive",
      "thread/unarchive",
      "thread/discard",
    ]) {
      if (state === "warm")
        expect(
          (await construct(binding, "idempotent-maintenance")).error,
        ).toBeUndefined();
      const response = await maintain(method, "idempotent-maintenance", {
        accountBinding: binding,
        cwd: root,
      });
      if (method === "thread/discard") expect(response.error).toBeDefined();
      else expect(response.result).toEqual({ ok: true });
    }
  },
);

it("does not acknowledge an already-archived response after the accepted registered profile was revoked during that native await", async () => {
  await script({ maintenanceStateErrors: true, holdMaintenance: true });
  const selected = await profile(0);
  const binding = await captured(selected);
  expect((await construct(binding, "held-maintenance")).error).toBeUndefined();
  const pending = maintain("thread/archive", "held-maintenance", {
    accountBinding: binding,
    cwd: root,
  });
  await vi.waitFor(async () =>
    expect(
      (await logs()).some((entry) => entry.kind === "held-maintenance"),
    ).toBe(true),
  );
  expect(
    (
      await rpc("provider/account/profiles/revoke", {
        providerId: "codex",
        profileId: selected.profileId,
      })
    ).result,
  ).toEqual({ ok: true });
  await script({ maintenanceStateErrors: true });
  expect((await pending).error).toBeDefined();
});
