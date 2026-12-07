import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { buildPluginHost, resolvePluginBuildToolchain } from "@bb/plugin-build";
import {
  providerAccountBindingSnapshotSchema,
  type DynamicTool,
  type ThreadEvent,
} from "@bb/domain";
import { createAgentRuntime } from "./runtime.js";
import type { AgentRuntimeBridgeLaunch } from "./types.js";
import { fullRuntimeOptions } from "./test/runtime-test-harness.js";
import { waitForThreadTurnStarted } from "./test/runtime-wait-helpers.js";

const pluginRoot = fileURLToPath(
  new URL("../../../plugins/provider-codex", import.meta.url),
);
const nativeScript = join(pluginRoot, "src/bridge/fake-codex-app-server.mjs");
const bridgeBundleDir = fileURLToPath(
  new URL("../dist/test-bridges", import.meta.url),
);
let built: Awaited<ReturnType<typeof buildPluginHost>>;
beforeAll(async () => {
  const toolchain = await resolvePluginBuildToolchain(
    join(tmpdir(), "m4-local-tools-only"),
    {
      onFetchStart: () => {
        throw new Error(
          "This test requires the existing local plugin toolchain; dependency installation is forbidden",
        );
      },
    },
  );
  built = await buildPluginHost(
    pluginRoot,
    "0.0.0-live-context-test",
    toolchain,
  );
}, 30_000);

function tools(names: string[]): DynamicTool[] {
  return names.map((name) => ({
    name,
    description: name,
    inputSchema: { type: "object", properties: {} },
  }));
}
const nativeRequestSchema = z.object({
  method: z.string(),
  params: z.record(z.string(), z.unknown()),
});
function recorded(path: string) {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => nativeRequestSchema.parse(JSON.parse(line)));
}
function scriptedTurn(turnId: string, names: string[]) {
  return [
    {
      method: "turn/started",
      params: {
        threadId: "native",
        turn: { id: turnId, status: "inProgress" },
      },
    },
    ...names.map((name) => ({
      kind: "request",
      method: "item/tool/call",
      params: {
        threadId: "native",
        turnId,
        callId: turnId + "-" + name,
        tool: name,
        arguments: {},
      },
    })),
    {
      method: "turn/completed",
      params: { threadId: "native", turn: { id: turnId, status: "completed" } },
    },
  ];
}
function createContextTest(script: object, accountBound = false) {
  const root = mkdtempSync(join(tmpdir(), "m4-live-context-"));
  const requestLogPath = join(root, "native-requests.jsonl");
  const scriptPath = join(root, "script.json");
  writeFileSync(
    scriptPath,
    JSON.stringify({
      logPath: requestLogPath,
      requestLogPath,
      turnCursorPath: join(root, "turn-cursor"),
      ...script,
    }),
  );
  const home = join(root, "codex-home");
  if (accountBound) {
    mkdirSync(home);
    const token = Buffer.from(
      JSON.stringify({
        exp: Math.floor(Date.now() / 1000) + 3600,
        "https://api.openai.com/auth": {
          chatgpt_account_id: "workspace-a",
          chatgpt_user_id: "user-a",
          chatgpt_plan_type: "pro",
        },
      }),
    ).toString("base64url");
    writeFileSync(
      join(home, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: {
          access_token: "header." + token + ".test-sentinel",
          account_id: "workspace-a",
        },
      }),
    );
  }
  const binding = accountBound
    ? providerAccountBindingSnapshotSchema.parse({
        bindingId: "phase-bound-account",
        revision: 1,
        hostId: "phase-host",
        providerId: "codex",
        identity: {
          evidenceVersion: 1,
          routeMode: "nativeDirect",
          assurance: "ephemeral-auth-owner-v1",
          profile: {
            kind: "current",
            fingerprint: createHash("sha256")
              .update(
                JSON.stringify(["codex-current-home-v1", realpathSync(home)]),
              )
              .digest("hex"),
          },
          account: { id: "workspace-a", userId: "user-a" },
        },
      })
    : null;
  const events: ThreadEvent[] = [];
  const called: string[] = [];
  const runtime = createAgentRuntime({
    workspacePath: root,
    bridgeBundleDir,
    env: {
      ...(accountBound ? { CODEX_HOME: home } : {}),
      BB_CODEX_BRIDGE_APP_SERVER_COMMAND: process.execPath,
      BB_CODEX_BRIDGE_APP_SERVER_ARGS: JSON.stringify([
        accountBound
          ? join(pluginRoot, "src/bridge/fake-bound-codex-app-server.mjs")
          : nativeScript,
        scriptPath,
      ]),
    },
    onEvent: (event) => events.push(event),
    onToolCall: async (request) => {
      called.push(request.tool);
      return { success: true, contentItems: [] };
    },
  });
  const launch: AgentRuntimeBridgeLaunch = {
    pluginId: "provider-codex",
    dataDir: join(root, "bridge-data"),
    source: {
      kind: "artifact",
      artifactPath: built.jsPath,
      digest: built.artifactDigest,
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
    envPassthrough: [
      "BB_CODEX_BRIDGE_APP_SERVER_COMMAND",
      "BB_CODEX_BRIDGE_APP_SERVER_ARGS",
      "CODEX_HOME",
    ],
  };
  return {
    root,
    requestLogPath,
    scriptPath,
    binding,
    events,
    called,
    runtime,
    launch,
  };
}

it("refreshes the live chief planning, review and final contexts through the same actual Codex native conversation", async () => {
  const phases = [
    ["graph_dispatch"],
    ["managed_results", "managed_verify"],
    [],
  ];
  const ctx = createContextTest({
    turns: phases.map((names, index) => scriptedTurn("phase-" + index, names)),
  });
  try {
    const started = await ctx.runtime.startThread({
      threadId: "chief-context",
      environmentId: "env-context",
      projectId: "project-context",
      providerId: "codex",
      bridgeLaunch: ctx.launch,
      additionalWorkspaceWriteRoots: [],
      options: fullRuntimeOptions,
      dynamicTools: tools(phases[0] ?? []),
      instructions: "PLAN_ONLY",
    });
    for (const [index, names] of phases.entries()) {
      await ctx.runtime.runTurn({
        threadId: "chief-context",
        clientRequestId:
          index === 0
            ? "creq_22222222a2"
            : index === 1
              ? "creq_22222222a3"
              : "creq_22222222a4",
        input: [{ type: "text", text: "phase" + index, mentions: [] }],
        options: fullRuntimeOptions,
        dynamicTools: tools(names),
        instructionMode: "append",
        instructions: ["PLAN_ONLY", "REVIEW_ONLY", "FINAL_ONLY"][index],
      });
      await expect
        .poll(
          () =>
            ctx.events.filter(
              (event) =>
                event.type === "turn/completed" &&
                event.threadId === "chief-context",
            ).length,
        )
        .toBe(index + 1);
      expect(ctx.runtime.getProviderSession("chief-context")).toEqual({
        providerId: "codex",
        providerSessionId: null,
        providerThreadId: started.providerThreadId,
      });
    }
    const requests = recorded(ctx.requestLogPath);
    const constructions = requests.filter(
      (request) =>
        request.method === "thread/start" || request.method === "thread/resume",
    );
    expect(constructions.map((request) => request.method)).toEqual([
      "thread/start",
      "thread/resume",
      "thread/resume",
    ]);
    expect(constructions.map((request) => request.params.dynamicTools)).toEqual(
      phases.map((names) =>
        names.map((name) => ({
          type: "function",
          name,
          description: name,
          inputSchema: { type: "object", properties: {} },
        })),
      ),
    );
    expect(
      constructions.slice(1).map((request) => request.params.threadId),
    ).toEqual([started.providerThreadId, started.providerThreadId]);
    expect(
      constructions.map((request) => request.params.developerInstructions),
    ).toEqual(["PLAN_ONLY", "REVIEW_ONLY", "FINAL_ONLY"]);
    expect(ctx.called).toEqual([
      "graph_dispatch",
      "managed_results",
      "managed_verify",
    ]);
    expect(
      requests.some((request) => request.method === "turn/interrupt"),
    ).toBe(false);
  } finally {
    await ctx.runtime.shutdown();
    rmSync(ctx.root, { recursive: true, force: true });
  }
}, 30_000);

it("applies instruction-only changes through native resume of the same conversation", async () => {
  const ctx = createContextTest({
    turns: [scriptedTurn("instructions-updated", [])],
  });
  try {
    const started = await ctx.runtime.startThread({
      threadId: "chief-instructions",
      environmentId: "env-context",
      projectId: "project-context",
      providerId: "codex",
      bridgeLaunch: ctx.launch,
      additionalWorkspaceWriteRoots: [],
      options: fullRuntimeOptions,
      dynamicTools: [],
      instructions: "INITIAL_NATIVE_INSTRUCTIONS",
    });
    await ctx.runtime.runTurn({
      threadId: "chief-instructions",
      clientRequestId: "creq_22222222n2",
      input: [
        { type: "text", text: "updated instructions only", mentions: [] },
      ],
      options: fullRuntimeOptions,
      instructions: "UPDATED_NATIVE_INSTRUCTIONS",
    });
    await expect
      .poll(
        () =>
          ctx.events.filter(
            (event) =>
              event.type === "turn/completed" &&
              event.threadId === "chief-instructions",
          ).length,
      )
      .toBe(1);
    const requests = recorded(ctx.requestLogPath);
    expect(
      requests
        .map((request) => request.method)
        .filter(
          (method) =>
            method === "thread/start" ||
            method === "thread/resume" ||
            method === "turn/start" ||
            method === "turn/interrupt",
        ),
    ).toEqual(["thread/start", "thread/resume", "turn/start"]);
    const constructions = requests.filter(
      (request) =>
        request.method === "thread/start" || request.method === "thread/resume",
    );
    expect(
      constructions.map((request) => request.params.developerInstructions),
    ).toEqual(["INITIAL_NATIVE_INSTRUCTIONS", "UPDATED_NATIVE_INSTRUCTIONS"]);
    expect(constructions[1]?.params.threadId).toBe(started.providerThreadId);
    expect(constructions.map((request) => request.params.dynamicTools)).toEqual(
      [[], []],
    );
    expect(
      ctx.runtime.getProviderSession("chief-instructions")?.providerThreadId,
    ).toBe(started.providerThreadId);
    expect(
      requests.filter((request) => request.method === "turn/start"),
    ).toHaveLength(1);
  } finally {
    await ctx.runtime.shutdown();
    rmSync(ctx.root, { recursive: true, force: true });
  }
}, 30_000);

for (const state of ["active", "uncertain"] as const)
  it(`rejects a live context refresh while the actual Codex turn is ${state}`, async () => {
    const ctx = createContextTest(
      state === "uncertain" ? { neverStart: true } : {},
    );
    try {
      const started = await ctx.runtime.startThread({
        threadId: "chief-busy",
        environmentId: "env-context",
        projectId: "project-context",
        providerId: "codex",
        bridgeLaunch: ctx.launch,
        additionalWorkspaceWriteRoots: [],
        options: fullRuntimeOptions,
        dynamicTools: tools(["graph_dispatch"]),
        instructions: "PLAN_ONLY",
      });
      await ctx.runtime.runTurn({
        threadId: "chief-busy",
        clientRequestId: "creq_22222222a5",
        input: [
          {
            type: "text",
            text:
              state === "active"
                ? "/wait-for-interrupt"
                : "/late-start-interruptible",
            mentions: [],
          },
        ],
        options: fullRuntimeOptions,
      });
      if (state === "active")
        await waitForThreadTurnStarted({
          events: ctx.events,
          threadId: "chief-busy",
        });
      await expect(
        ctx.runtime.runTurn({
          threadId: "chief-busy",
          clientRequestId: "creq_22222222a6",
          input: [{ type: "text", text: "review", mentions: [] }],
          options: fullRuntimeOptions,
          dynamicTools: tools(["managed_results", "managed_verify"]),
          instructions: "REVIEW_ONLY",
        }),
      ).rejects.toThrow();
      expect(
        recorded(ctx.requestLogPath).filter(
          (request) => request.method === "thread/resume",
        ),
      ).toEqual([]);
      expect(
        ctx.runtime.getProviderSession("chief-busy")?.providerThreadId,
      ).toBe(started.providerThreadId);
    } finally {
      await ctx.runtime.shutdown();
      rmSync(ctx.root, { recursive: true, force: true });
    }
  }, 30_000);

for (const outcome of [
  "same",
  "different-native",
  "different-account",
] as const)
  it(`keeps the frozen bound account and rejects ${outcome} identity drift before a refreshed native turn`, async () => {
    const ctx = createContextTest({}, true);
    if (!ctx.binding) throw new Error("Expected test account binding");
    try {
      const started = await ctx.runtime.startThread({
        threadId: "chief-bound-context",
        environmentId: "env-context",
        projectId: "project-context",
        providerId: "codex",
        bridgeLaunch: ctx.launch,
        additionalWorkspaceWriteRoots: [],
        accountBinding: ctx.binding,
        options: fullRuntimeOptions,
        dynamicTools: tools(["graph_dispatch"]),
        instructions: "PLAN_ONLY",
      });
      const script = z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(readFileSync(ctx.scriptPath, "utf8")));
      if (outcome === "different-native")
        writeFileSync(
          ctx.scriptPath,
          JSON.stringify({
            ...script,
            resumeProviderThreadId: "foreign-native-conversation",
          }),
        );
      if (outcome === "different-account")
        writeFileSync(
          ctx.scriptPath,
          JSON.stringify({
            ...script,
            backendIdentity: { id: "workspace-b", userId: "user-b" },
          }),
        );
      const run = ctx.runtime.runTurn({
        threadId: "chief-bound-context",
        clientRequestId: "creq_22222222b2",
        input: [{ type: "text", text: "Review bound evidence", mentions: [] }],
        accountBinding: ctx.binding,
        options: fullRuntimeOptions,
        dynamicTools: tools(["managed_results", "managed_verify"]),
        instructions: "REVIEW_ONLY",
      });
      if (outcome === "same") {
        expect(await run).toEqual({ status: "started" });
        expect(
          ctx.runtime.getProviderSession("chief-bound-context")
            ?.providerThreadId,
        ).toBe(started.providerThreadId);
      } else {
        await expect(run).rejects.toThrow();
        expect(ctx.runtime.hasThread("chief-bound-context")).toBe(false);
        expect(
          ctx.events.some(
            (event) =>
              event.type === "thread/identity" &&
              event.providerThreadId === "foreign-native-conversation",
          ),
        ).toBe(false);
      }
      const logSchema = z.object({
        kind: z.string(),
        method: z.string().optional(),
        auth: z
          .object({ id: z.string(), userId: z.string() })
          .nullable()
          .optional(),
      });
      const logs = readFileSync(ctx.requestLogPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => logSchema.parse(JSON.parse(line)));
      const turns = logs.filter(
        (entry) => entry.kind === "dispatch" && entry.method === "turn/start",
      );
      expect(turns).toHaveLength(outcome === "same" ? 1 : 0);
      if (outcome === "same")
        expect(turns[0]?.auth).toEqual({ id: "workspace-a", userId: "user-a" });
    } finally {
      await ctx.runtime.shutdown();
      rmSync(ctx.root, { recursive: true, force: true });
    }
  }, 30_000);

it("preserves an ordinary unbound routing migration after a successful live context refresh", async () => {
  const ctx = createContextTest({
    turns: [
      scriptedTurn("migration-plan", ["graph_dispatch"]),
      scriptedTurn("migration-review", ["managed_results", "managed_verify"]),
      scriptedTurn("migration-ordinary", []),
    ],
  });
  try {
    const started = await ctx.runtime.startThread({
      threadId: "ordinary-after-context",
      environmentId: "env-context",
      projectId: "project-context",
      providerId: "codex",
      bridgeLaunch: ctx.launch,
      additionalWorkspaceWriteRoots: [],
      options: fullRuntimeOptions,
      dynamicTools: tools(["graph_dispatch"]),
      instructions: "PLAN_ONLY",
    });
    await ctx.runtime.runTurn({
      threadId: "ordinary-after-context",
      clientRequestId: "creq_22222222e2",
      input: [{ type: "text", text: "plan", mentions: [] }],
      options: fullRuntimeOptions,
    });
    await expect
      .poll(
        () =>
          ctx.events.filter(
            (event) =>
              event.type === "turn/completed" &&
              event.threadId === "ordinary-after-context",
          ).length,
      )
      .toBe(1);
    await ctx.runtime.runTurn({
      threadId: "ordinary-after-context",
      clientRequestId: "creq_22222222e3",
      input: [{ type: "text", text: "review", mentions: [] }],
      options: fullRuntimeOptions,
      dynamicTools: tools(["managed_results", "managed_verify"]),
      instructions: "REVIEW_ONLY",
    });
    await expect
      .poll(
        () =>
          ctx.events.filter(
            (event) =>
              event.type === "turn/completed" &&
              event.threadId === "ordinary-after-context",
          ).length,
      )
      .toBe(2);
    expect(
      ctx.runtime.getProviderSession("ordinary-after-context")
        ?.providerThreadId,
    ).toBe(started.providerThreadId);
    const script = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(readFileSync(ctx.scriptPath, "utf8")));
    writeFileSync(
      ctx.scriptPath,
      JSON.stringify({
        ...script,
        resumeProviderMismatch: {
          modelProvider: "openai",
          currentModelProvider: "bb-account-pool",
        },
      }),
    );
    await ctx.runtime.runTurn({
      threadId: "ordinary-after-context",
      clientRequestId: "creq_22222222e4",
      input: [
        {
          type: "text",
          text: "ordinary turn with changed execution settings",
          mentions: [],
        },
      ],
      options: { ...fullRuntimeOptions, reasoningLevel: "high" },
    });
    const turn = recorded(ctx.requestLogPath)
      .filter((request) => request.method === "turn/start")
      .at(-1);
    const migrated = z
      .object({ params: z.object({ threadId: z.string() }) })
      .parse(turn).params.threadId;
    expect(migrated).not.toBe(started.providerThreadId);
    expect(
      ctx.runtime.getProviderSession("ordinary-after-context")
        ?.providerThreadId,
    ).toBe(migrated);
    expect(
      ctx.events
        .filter(
          (event) =>
            event.type === "thread/identity" &&
            event.threadId === "ordinary-after-context",
        )
        .at(-1),
    ).toMatchObject({ providerThreadId: migrated });
    await expect
      .poll(
        () =>
          ctx.events.filter(
            (event) =>
              event.type === "turn/completed" &&
              event.threadId === "ordinary-after-context",
          ).length,
      )
      .toBe(3);
  } finally {
    await ctx.runtime.shutdown();
    rmSync(ctx.root, { recursive: true, force: true });
  }
}, 30_000);
