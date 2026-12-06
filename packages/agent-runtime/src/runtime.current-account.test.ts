import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { providerAccountBindingSnapshotSchema } from "@bb/domain";
import { z } from "zod";
import { createAgentRuntime } from "./runtime.js";
import { createBridgeProtocolAdapter } from "./bridge-protocol-adapter.js";
import { fullRuntimeOptions } from "./test/runtime-test-harness.js";
import type { AgentRuntimeBridgeLaunch } from "./types.js";
import type { AdapterCommand } from "./provider-adapter.js";

const identity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "a".repeat(64) },
  account: { id: "account-a", userId: "user-a" },
} as const;
const binding = providerAccountBindingSnapshotSchema.parse({
  bindingId: "binding-a",
  revision: 1,
  hostId: "host-a",
  providerId: "fake",
  identity,
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "bb-account-runtime-"));
  const controlPath = join(directory, "control.json");
  const logPath = join(directory, "requests.jsonl");
  const modulePath = join(directory, "bridge.mjs");
  await writeFile(
    controlPath,
    JSON.stringify({ supported: true, receipt: "valid" }),
  );
  await writeFile(
    modulePath,
    `import { appendFileSync, readFileSync } from "node:fs";
const identity = ${JSON.stringify(identity)};
export const experimental_providerBridge = { experimental_apiVersion: 1, handleLine(line) {
 const request = JSON.parse(line);
 if (request.id === undefined) return;
 appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(request) + "\\n");
 const control = JSON.parse(readFileSync(${JSON.stringify(controlPath)}, "utf8"));
 const receipt = control.receipt === "missing" ? {} : {accountIdentity: control.receipt === "wrong" ? {...identity, account:{id:"account-b",userId:"user-b"}} : identity};
 let result = {};
 if (request.method === "initialize") result = {protocolVersion:2,capabilities:{grammarVersions:[3,3],sessionRestore:true,fork:"checkpoint",experimental_currentAccount:control.supported}};
 else if (request.method === "provider/account/current") result = identity;
 else if (request.method === "model/list") result = {models:[],selectedOnlyModels:[],...receipt};
 else if (["thread/start","thread/resume","thread/fork"].includes(request.method)) result = {providerThreadId:"native-"+request.params.threadId,sessionRestorable:true,...receipt};
 else if (["turn/start","turn/steer"].includes(request.method)) result = receipt;
 else if (request.method === "thread/stop") result = {providerCheckpointId:null};
 process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:request.id,result})+"\\n");
}};`,
  );
  const launch: AgentRuntimeBridgeLaunch = {
    pluginId: "provider-account-fixture",
    dataDir: directory,
    source: {
      kind: "artifact",
      digest: "a".repeat(64),
      artifactPath: modulePath,
    },
    capabilities: {
      providerInstallation: false,
      supportsServiceTier: false,
      permissionModes: ["full"],
      supportsThreadArchive: false,
      supportsThreadRename: false,
      fork: "checkpoint",
    },
    providerOptions: {},
    envPassthrough: [],
  };
  const runtime = createAgentRuntime({
    workspacePath: directory,
    onEvent: () => {},
    onToolCall: async () => ({ success: true, contentItems: [] }),
  });
  const requests = async () =>
    (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) =>
        z
          .object({
            method: z.string(),
            params: z.record(z.string(), z.unknown()).optional(),
          })
          .parse(JSON.parse(line)),
      );
  const start = () =>
    runtime.startThread({
      bridgeLaunch: launch,
      providerId: "fake",
      environmentId: "env-a",
      projectId: "project-a",
      threadId: "thread-a",
      additionalWorkspaceWriteRoots: [],
      options: fullRuntimeOptions,
      accountBinding: binding,
    });
  return {
    directory,
    launch,
    runtime,
    requests,
    start,
    control: async (receipt: string, supported = true) =>
      writeFile(controlPath, JSON.stringify({ receipt, supported })),
    cleanup: async () => {
      await runtime.shutdown();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

describe("current account runtime", () => {
  it("carries the same workspace, environment and identity through capture, model lookup, construction, turn and resume", async () => {
    const f = await fixture();
    try {
      const cwd = join(f.directory, "actual-project");
      const contributedEnv = [
        {
          name: "PROJECT_MARKER",
          value: "project-a",
          source: { core: "project-environment" as const },
          reason: "Fixture",
        },
      ];
      expect(
        await f.runtime.providerAccountCurrent({
          providerId: "fake",
          bridgeLaunch: f.launch,
          cwd,
          contributedEnv,
          accountBinding: binding,
        }),
      ).toEqual(identity);
      expect(
        (
          await f.runtime.listModels({
            providerId: "fake",
            bridgeLaunch: f.launch,
            cwd,
            contributedEnv,
            accountBinding: binding,
          })
        ).accountIdentity,
      ).toEqual(identity);
      expect((await f.start()).accountIdentity).toEqual(identity);
      await f.runtime.runTurn({
        threadId: "thread-a",
        clientRequestId: "creq_222222225t",
        input: [{ type: "text", text: "Once", mentions: [] }],
        options: fullRuntimeOptions,
        accountBinding: binding,
      });
      const recorded = await f.requests();
      expect(
        recorded.find((r) => r.method === "provider/account/current")?.params,
      ).toMatchObject({
        cwd,
        envVars: { PROJECT_MARKER: "project-a" },
        accountBinding: binding,
      });
      expect(
        recorded.find((r) => r.method === "model/list")?.params,
      ).toMatchObject({ cwd, accountBinding: binding });
      for (const method of ["thread/start", "turn/start"])
        expect(
          recorded.find((r) => r.method === method)?.params?.options,
        ).toMatchObject({ accountBinding: binding });
      await f.runtime.shutdown();
      const restored = createAgentRuntime({
        workspacePath: f.directory,
        onEvent: () => {},
        onToolCall: async () => ({ success: true, contentItems: [] }),
      });
      try {
        expect(
          (
            await restored.resumeThread({
              bridgeLaunch: f.launch,
              providerId: "fake",
              providerThreadId: "native-thread-a",
              environmentId: "env-a",
              threadId: "thread-a",
              additionalWorkspaceWriteRoots: [],
              options: fullRuntimeOptions,
              accountBinding: binding,
            })
          ).accountIdentity,
        ).toEqual(identity);
      } finally {
        await restored.shutdown();
      }
    } finally {
      await f.cleanup();
    }
  });
  it.each(["missing", "wrong"])(
    "rejects %s identity receipts on model and construction paths",
    async (receipt) => {
      const f = await fixture();
      try {
        await f.control(receipt);
        await expect(
          f.runtime.listModels({
            providerId: "fake",
            bridgeLaunch: f.launch,
            cwd: f.directory,
            contributedEnv: [],
            accountBinding: binding,
          }),
        ).rejects.toThrow("account receipt");
        await expect(f.start()).rejects.toThrow("account receipt");
      } finally {
        await f.cleanup();
      }
    },
  );
  it.each(["missing", "wrong"])(
    "rejects %s receipts on resumed sessions and turns",
    async (receipt) => {
      const f = await fixture();
      try {
        await f.start();
        await f.control(receipt);
        await expect(
          f.runtime.runTurn({
            threadId: "thread-a",
            clientRequestId: "creq_222222225t",
            input: [{ type: "text", text: "Once", mentions: [] }],
            options: fullRuntimeOptions,
            accountBinding: binding,
          }),
        ).rejects.toThrow("account receipt");
        await expect(
          f.runtime.resumeThread({
            bridgeLaunch: f.launch,
            providerId: "fake",
            providerThreadId: "native-thread-b",
            environmentId: "env-a",
            threadId: "thread-b",
            additionalWorkspaceWriteRoots: [],
            options: fullRuntimeOptions,
            accountBinding: binding,
          }),
        ).rejects.toThrow("account receipt");
      } finally {
        await f.cleanup();
      }
    },
  );
  it("rechecks concurrent construction bindings after provider initialization awaits", async () => {
    const f = await fixture();
    try {
      const outcomes = await Promise.allSettled([
        f.start(),
        f.runtime.startThread({
          bridgeLaunch: f.launch,
          providerId: "fake",
          environmentId: "env-a",
          projectId: "project-a",
          threadId: "thread-a",
          additionalWorkspaceWriteRoots: [],
          options: fullRuntimeOptions,
          accountBinding: { ...binding, revision: 2 },
        }),
      ]);
      expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      const failure = outcomes.find((outcome) => outcome.status === "rejected");
      expect(failure?.reason).toBeInstanceOf(Error);
      expect(String(failure?.reason)).toContain(
        "cannot change its account binding",
      );
      expect(
        (await f.requests()).filter(
          (request) => request.method === "thread/start",
        ),
      ).toHaveLength(1);
    } finally {
      await f.cleanup();
    }
  });
  it("rejects changing or removing a live binding before sending another provider request", async () => {
    const f = await fixture();
    try {
      await f.start();
      const before = (await f.requests()).length;
      for (const accountBinding of [null, { ...binding, revision: 2 }])
        await expect(
          f.runtime.runTurn({
            threadId: "thread-a",
            clientRequestId: "creq_222222225t",
            input: [{ type: "text", text: "Once", mentions: [] }],
            options: fullRuntimeOptions,
            accountBinding,
          }),
        ).rejects.toThrow("cannot change");
      expect(await f.requests()).toHaveLength(before);
    } finally {
      await f.cleanup();
    }
  });
  it("refuses an old bridge before bound provider operations while leaving unbound model lookup compatible", async () => {
    const f = await fixture();
    try {
      await f.control("missing", false);
      await expect(
        f.runtime.providerAccountCurrent({
          providerId: "fake",
          bridgeLaunch: f.launch,
          cwd: f.directory,
          contributedEnv: [],
        }),
      ).rejects.toThrow("does not support current account");
      await expect(
        f.runtime.listModels({
          providerId: "fake",
          bridgeLaunch: f.launch,
          cwd: f.directory,
          contributedEnv: [],
          accountBinding: binding,
        }),
      ).rejects.toThrow("does not support current account");
      expect(
        await f.runtime.listModels({
          providerId: "fake",
          bridgeLaunch: f.launch,
          contributedEnv: [],
        }),
      ).toEqual({ models: [], selectedOnlyModels: [] });
      expect(
        (await f.requests()).filter(
          (r) => r.method === "provider/account/current",
        ),
      ).toEqual([]);
    } finally {
      await f.cleanup();
    }
  });
  it("preserves bound evidence in every adapter construction and input command", () => {
    const adapter = createBridgeProtocolAdapter({
      id: "fake",
      capabilities: {
        supportsThreadArchive: false,
        supportsThreadRename: false,
        supportsServiceTier: false,
        fork: "checkpoint",
        permissionModes: ["full"],
      },
      process: { command: "node", args: [] },
    });
    const options = {
      ...fullRuntimeOptions,
      additionalWorkspaceWriteRoots: [],
      accountBinding: binding,
    };
    const commands: AdapterCommand[] = [
      {
        type: "thread/start",
        threadId: "t",
        cwd: "/workspace",
        instructionMode: "append",
        options,
      },
      {
        type: "thread/resume",
        threadId: "t",
        providerThreadId: "native-t",
        cwd: "/workspace",
        instructionMode: "append",
        options,
      },
      {
        type: "thread/fork",
        threadId: "t",
        sourceProviderThreadId: "native-source",
        cwd: "/workspace",
        instructionMode: "append",
        options,
      },
      {
        type: "turn/start",
        threadId: "t",
        providerThreadId: "native-t",
        clientRequestId: "creq_222222225t",
        input: [],
        options,
      },
      {
        type: "turn/steer",
        threadId: "t",
        providerThreadId: "native-t",
        expectedTurnId: "turn-t",
        clientRequestId: "creq_222222225t",
        input: [],
        options,
      },
    ];
    for (const command of commands)
      expect(() => adapter.buildCommandPlan(command)).toThrow(
        "does not support current account",
      );
    adapter.buildPostInitializeRequests()[0]!.onResult({
      protocolVersion: 2,
      capabilities: {
        grammarVersions: [3, 3],
        fork: "checkpoint",
        experimental_currentAccount: true,
      },
    });
    for (const command of commands)
      expect(adapter.buildCommandPlan(command)).toMatchObject({
        kind: "request",
        params: { options: { accountBinding: binding } },
      });
    expect(() =>
      adapter.buildCommandPlan({
        ...commands[0]!,
        type: "thread/start",
        threadId: "t",
        cwd: "/workspace",
        instructionMode: "append",
        options: {
          ...options,
          accountBinding: { ...binding, providerId: "other" },
        },
      }),
    ).toThrow("another provider");
  });
});
