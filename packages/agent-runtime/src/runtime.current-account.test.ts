import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  providerAccountBindingSnapshotSchema,
  type ProviderCurrentAccountIdentity,
} from "@bb/domain";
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

const profileId = "profile_12345678-1234-4123-8123-123456789abc";
const registeredIdentity: ProviderCurrentAccountIdentity = {
  ...identity,
  profile: { kind: "registered", profileId, fingerprint: "a".repeat(64) },
};
const registeredBinding = providerAccountBindingSnapshotSchema.parse({
  ...binding,
  identity: registeredIdentity,
});

async function fixture(
  accountIdentity: ProviderCurrentAccountIdentity = identity,
  profilesSupported = false,
) {
  const directory = await mkdtemp(join(tmpdir(), "bb-account-runtime-"));
  const controlPath = join(directory, "control.json");
  const logPath = join(directory, "requests.jsonl");
  const modulePath = join(directory, "bridge.mjs");
  const accountBinding = providerAccountBindingSnapshotSchema.parse({
    ...binding,
    identity: accountIdentity,
  });
  await writeFile(logPath, "");
  await writeFile(
    controlPath,
    JSON.stringify({ supported: true, profilesSupported, receipt: "valid" }),
  );
  await writeFile(
    modulePath,
    `import { appendFileSync, readFileSync } from "node:fs";
const identity = ${JSON.stringify(accountIdentity)};
export const experimental_providerBridge = { experimental_apiVersion: 1, handleLine(line) {
 const request = JSON.parse(line);
 if (request.id === undefined) return;
 appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(request) + "\\n");
 const control = JSON.parse(readFileSync(${JSON.stringify(controlPath)}, "utf8"));
 const receipt = control.receipt === "missing" ? {} : {accountIdentity: control.receipt === "wrong" ? {...identity, account:{id:"account-b",userId:"user-b"}} : identity};
 let result = {};
 if (request.method === "initialize") result = {protocolVersion:2,capabilities:{grammarVersions:[3,3],sessionRestore:true,fork:"checkpoint",threadArchive:true,threadRename:true,threadGoalClear:true,experimental_currentAccount:control.supported,experimental_accountProfiles:control.profilesSupported}};
 else if (request.method === "provider/account/current") result = identity;
 else if (request.method === "provider/account/profiles/list") result = [{profileId:${JSON.stringify(profileId)},state:"registered"}];
 else if (request.method === "provider/account/profiles/create") result = {profileId:${JSON.stringify(profileId)}};
 else if (request.method === "provider/account/profiles/revoke") result = {ok:true};
 else if (request.method === "model/list") result = {models:[],selectedOnlyModels:[],...receipt};
 else if (["thread/start","thread/resume","thread/fork"].includes(request.method)) result = {providerThreadId:"native-"+request.params.threadId,sessionRestorable:true,...receipt};
 else if (["turn/start","turn/steer"].includes(request.method)) result = receipt;
 else if (request.method === "thread/stop") result = {providerCheckpointId:null};
 else if (request.method === "thread/goal/clear") {
  process.stdout.write(JSON.stringify({jsonrpc:"2.0",method:"thread/delta",params:{threadId:request.params.threadId,deltas:[{kind:"extension.state",extensionKind:"provider-codex/goal",payload:null}]}})+"\\n");
  result = {cleared:true};
 }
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
      .filter(Boolean)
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
      accountBinding,
    });
  return {
    directory,
    launch,
    runtime,
    requests,
    start,
    control: async (receipt: string, supported = true) =>
      writeFile(
        controlPath,
        JSON.stringify({ receipt, supported, profilesSupported }),
      ),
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
  it("captures a named profile and carries its accepted selector through model lookup, start, resume and fork", async () => {
    const f = await fixture(registeredIdentity, true);
    try {
      expect(
        await f.runtime.providerAccountCurrent({
          providerId: "fake",
          bridgeLaunch: f.launch,
          cwd: f.directory,
          contributedEnv: [],
          accountProfile: { kind: "registered", profileId },
        }),
      ).toEqual(registeredIdentity);
      expect(
        (
          await f.runtime.listModels({
            providerId: "fake",
            bridgeLaunch: f.launch,
            cwd: f.directory,
            contributedEnv: [],
            accountBinding: registeredBinding,
          })
        ).accountIdentity,
      ).toEqual(registeredIdentity);
      await f.start();
      const common = {
        providerId: "fake",
        bridgeLaunch: f.launch,
        environmentId: "env-a",
        additionalWorkspaceWriteRoots: [],
        options: fullRuntimeOptions,
        accountBinding: registeredBinding,
      };
      await f.runtime.resumeThread({
        ...common,
        threadId: "thread-resumed",
        providerThreadId: "native-resumed",
      });
      await f.runtime.startThread({
        ...common,
        projectId: "project-a",
        threadId: "thread-forked",
        fork: { sourceProviderThreadId: "native-thread-a" },
      });
      const recorded = await f.requests();
      for (const method of ["provider/account/current", "model/list"])
        expect(
          recorded.find((request) => request.method === method)?.params,
        ).toMatchObject({ accountProfile: { kind: "registered", profileId } });
      for (const method of ["thread/start", "thread/resume", "thread/fork"])
        expect(
          recorded.find((request) => request.method === method)?.params
            ?.options,
        ).toMatchObject({
          accountBinding: registeredBinding,
          accountProfile: { kind: "registered", profileId },
        });
    } finally {
      await f.cleanup();
    }
  });

  it("rejects selector disagreement before starting a bridge or resolving execution environment", async () => {
    const f = await fixture(registeredIdentity, true);
    try {
      const common = {
        providerId: "fake",
        bridgeLaunch: f.launch,
        cwd: f.directory,
        contributedEnv: [],
        accountBinding: registeredBinding,
        accountProfile: { kind: "current" } as const,
      };
      await expect(f.runtime.providerAccountCurrent(common)).rejects.toThrow(
        "does not match the accepted binding",
      );
      await expect(f.runtime.listModels(common)).rejects.toThrow(
        "does not match the accepted binding",
      );
      await expect(
        f.runtime.listModels({
          ...common,
          accountBinding: null,
          accountProfile: { kind: "registered", profileId },
        }),
      ).rejects.toThrow("require an accepted account binding");
      expect(await f.requests()).toEqual([]);
    } finally {
      await f.cleanup();
    }
  });

  it("fences raw construction, resume and fork profile conflicts before provider initialization", async () => {
    const f = await fixture(registeredIdentity, true);
    try {
      const common = {
        providerId: "fake",
        bridgeLaunch: f.launch,
        environmentId: "env-a",
        projectId: "project-a",
        threadId: "thread-rejected",
        additionalWorkspaceWriteRoots: [],
        options: fullRuntimeOptions,
        accountBinding: registeredBinding,
        accountProfile: { kind: "current" } as const,
      };
      await expect(f.runtime.startThread(common)).rejects.toThrow(
        "does not match the accepted binding",
      );
      await expect(
        f.runtime.resumeThread({
          ...common,
          providerThreadId: "native-rejected",
        }),
      ).rejects.toThrow("does not match the accepted binding");
      await expect(
        f.runtime.startThread({
          ...common,
          fork: { sourceProviderThreadId: "native-rejected" },
        }),
      ).rejects.toThrow("does not match the accepted binding");
      await expect(
        f.runtime.startThread({
          ...common,
          accountBinding: null,
          accountProfile: { kind: "registered", profileId },
        }),
      ).rejects.toThrow("require an accepted account binding");
      const privateProfileOptions = {
        ...fullRuntimeOptions,
        accountProfile: { kind: "registered", profileId },
      };
      await expect(
        f.runtime.startThread({
          ...common,
          accountBinding: null,
          accountProfile: undefined,
          options: privateProfileOptions,
        }),
      ).rejects.toThrow("accepted runtime arguments");
      const privateBindingOptions = {
        ...fullRuntimeOptions,
        accountBinding: registeredBinding,
      };
      await expect(
        f.runtime.startThread({
          ...common,
          accountBinding: null,
          accountProfile: undefined,
          options: privateBindingOptions,
        }),
      ).rejects.toThrow("accepted runtime arguments");
      expect(await f.requests()).toEqual([]);
    } finally {
      await f.cleanup();
    }
  });

  it("rejects registered profiles and management on an old bridge without falling back to current", async () => {
    const f = await fixture(registeredIdentity);
    try {
      await expect(
        f.runtime.providerAccountCurrent({
          providerId: "fake",
          bridgeLaunch: f.launch,
          cwd: f.directory,
          contributedEnv: [],
          accountProfile: { kind: "registered", profileId },
        }),
      ).rejects.toThrow("does not support registered account profiles");
      await expect(
        f.runtime.listModels({
          providerId: "fake",
          bridgeLaunch: f.launch,
          contributedEnv: [],
          accountBinding: registeredBinding,
        }),
      ).rejects.toThrow("does not support registered account profiles");
      await expect(f.start()).rejects.toThrow(
        "does not support registered account profiles",
      );
      const args = { providerId: "fake", bridgeLaunch: f.launch };
      await expect(f.runtime.providerAccountProfilesList(args)).rejects.toThrow(
        "does not support registered account profiles",
      );
      await expect(
        f.runtime.providerAccountProfilesCreate(args),
      ).rejects.toThrow("does not support registered account profiles");
      await expect(
        f.runtime.providerAccountProfilesRevoke({ ...args, profileId }),
      ).rejects.toThrow("does not support registered account profiles");
      expect(
        await f.runtime.listModels({ ...args, contributedEnv: [] }),
      ).toEqual({ models: [], selectedOnlyModels: [] });
      expect((await f.requests()).map((request) => request.method)).toEqual([
        "initialize",
        "model/list",
      ]);
    } finally {
      await f.cleanup();
    }
  });

  it("requires accepted binding evidence for every registered execution adapter command", () => {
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
    adapter.buildPostInitializeRequests()[0]!.onResult({
      protocolVersion: 2,
      capabilities: {
        grammarVersions: [3, 3],
        fork: "checkpoint",
        experimental_currentAccount: true,
        experimental_accountProfiles: true,
      },
    });
    const options = {
      ...fullRuntimeOptions,
      additionalWorkspaceWriteRoots: [],
      accountBinding: null,
      accountProfile: { kind: "registered", profileId } as const,
    };
    const construction = {
      threadId: "thread",
      cwd: "/workspace",
      instructionMode: "append" as const,
      options,
    };
    const turn = {
      threadId: "thread",
      providerThreadId: "native",
      clientRequestId: "creq_222222225t" as const,
      input: [],
      options,
    };
    const commands: AdapterCommand[] = [
      {
        type: "model/list",
        cwd: "/workspace",
        envVars: {},
        accountProfile: { kind: "registered", profileId },
      },
      { type: "thread/start", ...construction },
      { type: "thread/resume", ...construction, providerThreadId: "native" },
      {
        type: "thread/fork",
        ...construction,
        sourceProviderThreadId: "native",
      },
      { type: "turn/start", ...turn },
      { type: "turn/steer", ...turn, expectedTurnId: "turn" },
    ];
    for (const command of commands)
      expect(() => adapter.buildCommandPlan(command)).toThrow(
        "require an accepted account binding",
      );
    expect(() =>
      adapter.buildCommandPlan({
        type: "thread/start",
        ...construction,
        options: {
          ...options,
          accountBinding: registeredBinding,
          accountProfile: { kind: "current" },
        },
      }),
    ).toThrow("does not match the accepted binding");
  });

  it("rejects capture receipts from a different profile instead of accepting account evidence alone", async () => {
    const f = await fixture(identity, true);
    try {
      await expect(
        f.runtime.providerAccountCurrent({
          providerId: "fake",
          bridgeLaunch: f.launch,
          cwd: f.directory,
          contributedEnv: [],
          accountProfile: { kind: "registered", profileId },
        }),
      ).rejects.toThrow("does not match the selected profile");
    } finally {
      await f.cleanup();
    }
  });

  it("uses pure registry requests without environment or provider option payloads", async () => {
    const f = await fixture(registeredIdentity, true);
    f.launch.providerOptions = { profileHome: "/synthetic-untrusted-home" };
    try {
      const args = { providerId: "fake", bridgeLaunch: f.launch };
      expect(await f.runtime.providerAccountProfilesList(args)).toEqual([
        { profileId, state: "registered" },
      ]);
      expect(await f.runtime.providerAccountProfilesCreate(args)).toEqual({
        profileId,
      });
      expect(
        await f.runtime.providerAccountProfilesRevoke({ ...args, profileId }),
      ).toEqual({ ok: true });
      const recorded = await f.requests();
      expect(recorded.map((request) => request.method)).toEqual([
        "initialize",
        "provider/account/profiles/list",
        "provider/account/profiles/create",
        "provider/account/profiles/revoke",
      ]);
      for (const request of recorded.filter(
        (request) => request.method !== "initialize",
      ))
        expect(request.params).toEqual({
          providerId: "fake",
          ...(request.method === "provider/account/profiles/revoke"
            ? { profileId }
            : {}),
        });
    } finally {
      await f.cleanup();
    }
  });
  it("keeps accepted account scope across Stop and cold archive or unarchive", async () => {
    const f = await fixture(registeredIdentity, true);
    f.launch.capabilities.supportsThreadArchive = true;
    try {
      await f.start();
      await f.runtime.stopThread({ threadId: "thread-a" });
      const args = {
        providerId: "fake",
        bridgeLaunch: f.launch,
        threadId: "thread-a",
        providerThreadId: "native-thread-a",
        accountBinding: registeredBinding,
        cwd: f.directory,
      };
      await f.runtime.archiveThread(args);
      await f.runtime.unarchiveThread(args);
      const recorded = await f.requests();
      for (const method of ["thread/archive", "thread/unarchive"])
        expect(
          recorded.find((request) => request.method === method)?.params,
        ).toEqual({
          threadId: "thread-a",
          providerThreadId: "native-thread-a",
          accountBinding: registeredBinding,
          accountProfile: { kind: "registered", profileId },
          cwd: f.directory,
        });
      expect(
        recorded.filter((request) => request.method === "initialize"),
      ).toHaveLength(3);
    } finally {
      await f.cleanup();
    }
  });

  it("derives bound name, goal and staged discard scope from their frozen runtime context", async () => {
    const f = await fixture(registeredIdentity, true);
    f.launch.capabilities.supportsThreadRename = true;
    try {
      await f.start();
      await f.runtime.renameThread({
        threadId: "thread-a",
        title: "Scoped title",
      });
      await expect(
        f.runtime.clearThreadGoal({ threadId: "thread-a" }),
      ).resolves.toEqual({ cleared: true });
      await f.runtime.prepareThreadRewind({
        providerId: "fake",
        bridgeLaunch: f.launch,
        threadId: "thread-a",
        environmentId: "env-a",
        projectId: "project-a",
        leaseId: "profile-rewind",
        sourceProviderThreadId: "native-thread-a",
        retainThroughProviderCheckpoint: "checkpoint-a",
        additionalWorkspaceWriteRoots: [],
        options: fullRuntimeOptions,
        accountBinding: registeredBinding,
      });
      await f.runtime.discardThreadRewind({ leaseId: "profile-rewind" });
      const recorded = await f.requests();
      for (const method of [
        "thread/name/set",
        "thread/goal/clear",
        "thread/discard",
      ])
        expect(
          recorded.find((request) => request.method === method)?.params,
        ).toMatchObject({
          accountBinding: registeredBinding,
          accountProfile: { kind: "registered", profileId },
          cwd: f.directory,
        });
    } finally {
      await f.cleanup();
    }
  });

  it("denies missing cold workspace and warm retargets before metadata can initialize or send", async () => {
    const f = await fixture(registeredIdentity, true);
    f.launch.capabilities.supportsThreadArchive = true;
    f.launch.capabilities.supportsThreadRename = true;
    try {
      const args = {
        providerId: "fake",
        bridgeLaunch: f.launch,
        threadId: "thread-a",
        providerThreadId: "native-thread-a",
        accountBinding: registeredBinding,
      };
      await expect(f.runtime.archiveThread(args)).rejects.toThrow(
        "accepted workspace",
      );
      await expect(
        f.runtime.unarchiveThread({
          ...args,
          cwd: f.directory,
          providerId: "other",
        }),
      ).rejects.toThrow("another provider");
      expect(await f.requests()).toEqual([]);
      await f.start();
      const before = await f.requests();
      await expect(
        f.runtime.renameThread({
          threadId: "thread-a",
          title: "Wrong account",
          accountBinding: { ...registeredBinding, bindingId: "other-binding" },
        }),
      ).rejects.toThrow("cannot change");
      await expect(
        f.runtime.archiveThread({
          ...args,
          accountBinding: null,
          cwd: f.directory,
        }),
      ).rejects.toThrow("cannot change");
      await expect(
        f.runtime.renameThread({
          threadId: "thread-a",
          title: "Wrong workspace",
          cwd: "/synthetic-other-workspace",
        }),
      ).rejects.toThrow("workspace does not match");
      expect(await f.requests()).toEqual(before);
      await f.runtime.stopThread({ threadId: "thread-a" });
      const stopped = await f.requests();
      await expect(
        f.runtime.renameThread({
          threadId: "thread-a",
          title: "Cold",
          accountBinding: registeredBinding,
          cwd: f.directory,
        }),
      ).rejects.toThrow();
      expect(await f.requests()).toEqual(stopped);
    } finally {
      await f.cleanup();
    }
  });

  it("requires scoped-maintenance capability for bound current profiles and preserves legacy unbound cold metadata", async () => {
    const f = await fixture();
    f.launch.capabilities.supportsThreadArchive = true;
    try {
      const args = {
        providerId: "fake",
        bridgeLaunch: f.launch,
        threadId: "thread-cold",
        providerThreadId: "native-cold",
        cwd: f.directory,
      };
      await expect(
        f.runtime.archiveThread({ ...args, accountBinding: binding }),
      ).rejects.toThrow("does not support bound thread maintenance");
      expect((await f.requests()).map((request) => request.method)).toEqual([
        "initialize",
      ]);
      await f.runtime.archiveThread(args);
      expect(
        (await f.requests()).find(
          (request) => request.method === "thread/archive",
        )?.params,
      ).toEqual({ threadId: "thread-cold", providerThreadId: "native-cold" });
    } finally {
      await f.cleanup();
    }
  });
});
