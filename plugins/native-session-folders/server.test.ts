import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import plugin from "./server.js";

function setup(failFirst = false) {
  let sessionId = "01a226d3-9471-7992-b0ab-3836c0bb4956";
  let failures = failFirst ? 1 : 0;
  const thread = makeThreadResponse({
    id: "thread-test",
    providerId: "codex",
    environmentId: "environment-test",
  });
  const host = createFakePluginHost({
    pluginId: "native-session-folders",
    sdk: {
      threads: {
        get: async () => thread,
        events: {
          list: async () => [
            {
              id: "identity",
              threadId: thread.id,
              seq: 10,
              createdAt: 1,
              scope: { kind: "thread" },
              type: "thread/identity",
              data: { providerThreadId: sessionId },
            },
          ],
        },
      },
      environments: {
        get: async () => ({
          id: "environment-test",
          name: null,
          projectId: "project-test",
          hostId: "host-test",
          path: "/real/workspace",
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          baseBranch: "main",
          defaultBranch: "main",
          mergeBaseBranch: "main",
          status: "ready",
          statusMessage: null,
          environmentProviderId: "checkout",
          lifecycle: { phase: "active", retireAt: null, teardown: null },
          hostLifecycle: "active",
          environmentProviderSelection: null,
          environmentProviderInstanceKey: null,
          managed: false,
          heldBy: "user",
          workspaceProvisionType: "unmanaged",
          createdAt: 1,
          updatedAt: 1,
        }),
      },
    },
    experimental_callHostRpc: () => {
      if (failures-- > 0)
        throw new Error("Native service is temporarily unavailable");
      return { status: "grouped", projectId: "native-project", reason: null };
    },
  });
  plugin(host.bb);
  return {
    host,
    thread,
    replaceSession() {
      sessionId = "01a226d3-9471-7992-b0ab-3836c0bb4957";
    },
  };
}

describe("native grouping lifecycle", () => {
  it("groups a settled identity once, shares the RPC path and groups a replacement identity", async () => {
    const { host, thread, replaceSession } = setup();
    expect(
      await host.harness.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: null,
      }),
    ).toEqual({ errors: [] });
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
    await host.harness.callRpc("syncThread", { threadId: thread.id });
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
    replaceSession();
    await host.harness.emitThreadEvent("thread.failed", {
      thread,
      error: "Model connection dropped",
    });
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(2);
    expect(host.harness.experimental_hostRpcCalls[1]?.input).toEqual({
      sessionId: "01a226d3-9471-7992-b0ab-3836c0bb4957",
      folderName: "AI IDE",
    });
    await host.harness.dispose();
  });

  it("does not cache a failure and does not pretend unsupported providers were grouped", async () => {
    const { host, thread } = setup(true);
    await host.harness.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: null,
    });
    expect(
      host.harness.logEntries.some((entry) =>
        entry.message.includes("temporarily unavailable"),
      ),
    ).toBe(true);
    await host.harness.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: null,
    });
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(2);
    thread.providerId = "claude-code";
    expect(
      await host.harness.callRpc("syncThread", { threadId: thread.id }),
    ).toMatchObject({ status: "unsupported", projectId: null });
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(2);
    await host.harness.dispose();
  });
});
