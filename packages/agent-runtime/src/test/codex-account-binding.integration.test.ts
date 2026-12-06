import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  providerAccountBindingSnapshotSchema,
  type ThreadEvent,
} from "@bb/domain";
import { createAgentRuntime } from "../runtime.js";
import type {
  AgentRuntime,
  AgentRuntimeBridgeLaunch,
  AgentRuntimeContributedEnvEntry,
} from "../types.js";
import { fullRuntimeOptions } from "./runtime-test-harness.js";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const fakeServer = fileURLToPath(
  new URL(
    "../../../../plugins/provider-codex/src/bridge/fake-bound-codex-app-server.mjs",
    import.meta.url,
  ),
);
const execute = promisify(execFile);
const forbidden = [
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
];
const pool = [
  "CODEX_OPENAI_BASE_URL",
  "CODEX_POOL_AUTH_TOKEN",
  "BB_ACCOUNT_POOL_PARENT_URL",
  "BB_ACCOUNT_POOL_PARENT_TOKEN",
];
let artifacts: string;
let digest: string;

beforeAll(async () => {
  artifacts = await realpath(
    await mkdtemp(join(tmpdir(), "bb-codex-account-artifacts-")),
  );
  await execute(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    const { buildNodeEsmEntry } = await import(process.argv[1]);
    await Promise.all([
      ["plugins/provider-codex/src/bridge/bridge.ts", "codex.mjs"],
      ["packages/provider-bridge-protocol/src/bridge-worker-entry.ts", "bb-provider-bridge-worker.mjs"],
    ].map(([entry, output]) => buildNodeEsmEntry({
      cleanDist: false, entryPoint: process.argv[2] + "/" + entry,
      outfile: process.argv[3] + "/" + output, packageRoot: process.argv[2], sourcemap: false,
    })));
  `,
      new URL("scripts/build-utils.mjs", "file://" + repository).href,
      repository,
      artifacts,
    ],
    { cwd: repository, timeout: 30_000 },
  );
  digest = createHash("sha256")
    .update(await readFile(join(artifacts, "codex.mjs")))
    .digest("hex");
}, 40_000);

afterAll(async () => {
  if (artifacts) await rm(artifacts, { recursive: true, force: true });
});

const nativeLogSchema = z.object({
  kind: z.string(),
  method: z.string().optional(),
  auth: z.object({ id: z.string(), userId: z.string() }).nullable().optional(),
  args: z.array(z.string()).optional(),
});
const environmentLogSchema = z.object({
  cwd: z.string(),
  home: z.string(),
  marker: z.string(),
  pool: z.array(z.boolean()),
  forbidden: z.array(z.boolean()),
});

async function fixture() {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "bb-codex-account-runtime-")),
  );
  const workspace = join(directory, "workspace");
  const home = join(directory, "native-home");
  const dataDir = join(directory, "bridge-data");
  await Promise.all([mkdir(workspace), mkdir(home), mkdir(dataDir)]);
  const nativeLog = join(directory, "native.jsonl");
  const environmentLog = join(directory, "environment.jsonl");
  const scriptPath = join(directory, "script.json");
  const launcher = join(directory, "fake-cli.mjs");
  await writeFile(scriptPath, JSON.stringify({ logPath: nativeLog }));
  await writeFile(
    launcher,
    `
    import { appendFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(environmentLog)}, JSON.stringify({
      cwd: process.cwd(), home: process.env.CODEX_HOME, marker: process.env.BOUND_TEST_MARKER,
      pool: ${JSON.stringify(pool)}.map(name => Boolean(process.env[name])),
      forbidden: ${JSON.stringify(forbidden)}.map(name => Boolean(process.env[name])),
    }) + "\\n");
    await import(${JSON.stringify(new URL("file://" + fakeServer).href)});
  `,
  );
  const saveCredentials = async (userId = "user-a", version = 1) => {
    const claims = Buffer.from(
      JSON.stringify({
        exp: Math.floor(Date.now() / 1000) + 3600,
        "https://api.openai.com/auth": {
          chatgpt_account_id: "workspace-a",
          chatgpt_user_id: userId,
          chatgpt_plan_type: "pro",
        },
      }),
    ).toString("base64url");
    await writeFile(
      join(home, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: {
          access_token: "header." + claims + ".fake-runtime-token-" + version,
          account_id: "workspace-a",
        },
      }),
    );
  };
  await saveCredentials();
  const bridgeLaunch: AgentRuntimeBridgeLaunch = {
    pluginId: "provider-codex",
    dataDir,
    source: {
      kind: "artifact",
      digest,
      artifactPath: join(artifacts, "codex.mjs"),
    },
    capabilities: {
      providerInstallation: false,
      supportsServiceTier: true,
      permissionModes: ["full"],
      supportsThreadArchive: true,
      supportsThreadRename: true,
      fork: "checkpoint",
    },
    providerOptions: {},
    envPassthrough: [],
  };
  const contributedEnv: AgentRuntimeContributedEnvEntry[] = [
    {
      name: "CODEX_HOME",
      value: home,
      source: { core: "machine-environment" },
      reason: "Isolated native fixture",
    },
    {
      name: "BOUND_TEST_MARKER",
      value: "final-project-environment",
      source: { core: "project-environment" },
      reason: "Workspace environment proof",
    },
    ...pool.map((name): AgentRuntimeContributedEnvEntry => ({
      name,
      value: "fake-pool-value",
      source: { plugin: "provider-codex" },
      reason: "Route isolation proof",
    })),
  ];
  const events: ThreadEvent[] = [];
  const runtimes: AgentRuntime[] = [];
  const makeRuntime = () => {
    const runtime = createAgentRuntime({
      workspacePath: workspace,
      bridgeBundleDir: artifacts,
      env: {
        ...Object.fromEntries(forbidden.map((name) => [name, ""])),
        BB_PROVIDER_BRIDGE_RECORD_DIR: "",
        CODEX_HOME: home,
        BB_CODEX_BRIDGE_APP_SERVER_COMMAND: process.execPath,
        BB_CODEX_BRIDGE_APP_SERVER_ARGS: JSON.stringify([launcher, scriptPath]),
      },
      onEvent: (event) => events.push(event),
      onToolCall: async () => ({ success: true, contentItems: [] }),
    });
    runtimes.push(runtime);
    return runtime;
  };
  const capture = (
    runtime: AgentRuntime,
    extra: AgentRuntimeContributedEnvEntry[] = [],
  ) =>
    runtime.providerAccountCurrent({
      bridgeLaunch,
      providerId: "codex",
      cwd: workspace,
      contributedEnv: [...contributedEnv, ...extra],
      accountBinding: null,
    });
  const snapshot = (identity: Awaited<ReturnType<typeof capture>>) =>
    providerAccountBindingSnapshotSchema.parse({
      bindingId: "current-account",
      revision: 1,
      hostId: "host-a",
      providerId: "codex",
      identity,
    });
  const options = { ...fullRuntimeOptions, model: "bound-model" };
  const threadArgs = {
    bridgeLaunch,
    providerId: "codex",
    environmentId: "environment-a",
    projectId: "project-a",
    threadId: "bound-thread",
    additionalWorkspaceWriteRoots: [],
    contributedEnv,
    options,
  };
  const nativeEntries = async () =>
    (await readFile(nativeLog, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => nativeLogSchema.parse(JSON.parse(line)));
  return {
    workspace,
    home,
    events,
    contributedEnv,
    bridgeLaunch,
    options,
    threadArgs,
    makeRuntime,
    capture,
    snapshot,
    saveCredentials,
    nativeEntries,
    environmentEntries: async () =>
      (await readFile(environmentLog, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => environmentLogSchema.parse(JSON.parse(line))),
    cleanup: async () => {
      for (const runtime of runtimes) await runtime.shutdown();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

it("proves frozen identity through actual Codex capture, model lookup, turn and a fresh runtime resume", async () => {
  const f = await fixture();
  try {
    const first = f.makeRuntime();
    const identity = await f.capture(first);
    expect(identity.account).toEqual({ id: "workspace-a", userId: "user-a" });
    const binding = f.snapshot(identity);
    const catalog = await first.listModels({
      bridgeLaunch: f.bridgeLaunch,
      providerId: "codex",
      cwd: f.workspace,
      contributedEnv: f.contributedEnv,
      accountBinding: binding,
    });
    expect(catalog.accountIdentity).toEqual(identity);
    expect(catalog.models.map((model) => model.model)).toContain("bound-model");
    const started = await first.startThread({
      ...f.threadArgs,
      accountBinding: binding,
    });
    expect(started.accountIdentity).toEqual(identity);
    await f.saveCredentials("user-b", 2);
    expect(
      await first.runTurn({
        threadId: "bound-thread",
        clientRequestId: "creq_222222225t",
        input: [{ type: "text", text: "Fake first turn", mentions: [] }],
        options: f.options,
        accountBinding: binding,
      }),
    ).toEqual({ status: "started" });
    await vi.waitFor(() =>
      expect(f.events.some((event) => event.type === "turn/started")).toBe(
        true,
      ),
    );
    await first.stopThread({ threadId: "bound-thread" });
    await first.shutdown();
    await f.saveCredentials("user-a", 3);
    const second = f.makeRuntime();
    expect(
      (
        await second.resumeThread({
          ...f.threadArgs,
          providerThreadId: started.providerThreadId,
          accountBinding: binding,
        })
      ).accountIdentity,
    ).toEqual(identity);
    expect(
      await second.runTurn({
        threadId: "bound-thread",
        clientRequestId: "creq_222222225u",
        input: [{ type: "text", text: "Fake restored turn", mentions: [] }],
        options: f.options,
        accountBinding: binding,
      }),
    ).toEqual({ status: "started" });
    await second.stopThread({ threadId: "bound-thread" });
    const dispatches = (await f.nativeEntries()).filter(
      (entry) => entry.kind === "dispatch",
    );
    expect(
      dispatches
        .filter((entry) => entry.method !== "model/list")
        .map((entry) => entry.method),
    ).toEqual(["thread/start", "turn/start", "thread/resume", "turn/start"]);
    expect(
      dispatches.every(
        (entry) =>
          entry.auth?.id === "workspace-a" && entry.auth.userId === "user-a",
      ),
    ).toBe(true);
    const environments = await f.environmentEntries();
    expect(environments.length).toBeGreaterThan(3);
    for (const environment of environments)
      expect(environment).toEqual({
        cwd: f.workspace,
        home: f.home,
        marker: "final-project-environment",
        pool: [false, false, false, false],
        forbidden: forbidden.map(() => false),
      });
    expect(
      (await f.nativeEntries()).some((entry) =>
        entry.args?.some((arg) =>
          arg.includes('forced_chatgpt_workspace_id="workspace-a"'),
        ),
      ),
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
}, 30_000);

it("rejects a changed native user in a fresh runtime before resume or turn dispatch", async () => {
  const f = await fixture();
  try {
    const first = f.makeRuntime();
    const binding = f.snapshot(await f.capture(first));
    const started = await first.startThread({
      ...f.threadArgs,
      accountBinding: binding,
    });
    await first.stopThread({ threadId: "bound-thread" });
    await first.shutdown();
    const before = (await f.nativeEntries()).filter(
      (entry) => entry.kind === "dispatch",
    );
    await f.saveCredentials("user-b", 2);
    const second = f.makeRuntime();
    await expect(
      second.resumeThread({
        ...f.threadArgs,
        providerThreadId: started.providerThreadId,
        accountBinding: binding,
      }),
    ).rejects.toThrow("identity_mismatch");
    expect(
      (await f.nativeEntries()).filter((entry) => entry.kind === "dispatch"),
    ).toEqual(before);
  } finally {
    await f.cleanup();
  }
}, 30_000);

it.each(["HTTP_PROXY", "OPENAI_API_KEY"])(
  "rejects forbidden effective %s before starting a native child",
  async (name) => {
    const f = await fixture();
    try {
      const runtime = f.makeRuntime();
      await f.capture(runtime);
      const before = await f.environmentEntries();
      await expect(
        f.capture(runtime, [
          {
            name,
            value: "fake-forbidden-route",
            source: { core: "project-environment" },
            reason: "Fail-closed route proof",
          },
        ]),
      ).rejects.toThrow("unsupported_transport");
      expect(await f.environmentEntries()).toEqual(before);
    } finally {
      await f.cleanup();
    }
  },
  30_000,
);
