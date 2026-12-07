import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { DynamicTool } from "@bb/domain";
import {
  createScriptedEchoRuntime,
  createScriptedEchoRequestRecord,
  fullRuntimeOptions,
} from "./test/runtime-test-harness.js";

vi.mock("./bridge-protocol-adapter.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("./bridge-protocol-adapter.js")>();
  return {
    ...original,
    createBridgeProtocolAdapter: (
      ...args: Parameters<typeof original.createBridgeProtocolAdapter>
    ) => {
      const adapter = original.createBridgeProtocolAdapter(...args);
      return {
        ...adapter,
        buildCommandPlan: (
          command: Parameters<typeof adapter.buildCommandPlan>[0],
        ) =>
          command.type === "thread/resume"
            ? {
                kind: "noop",
                reason:
                  "Synthetic provider cannot refresh a constructed context",
              }
            : adapter.buildCommandPlan(command),
      };
    },
  };
});

it("retains ordinary legacy no-op resume but rejects a context refresh without caching or dispatching it", async () => {
  const root = mkdtempSync(join(tmpdir(), "m4-context-noop-"));
  const record = createScriptedEchoRequestRecord();
  const runtime = createScriptedEchoRuntime({
    runtime: { workspacePath: root, env: record.env, onEvent: () => {} },
  });
  const planning: DynamicTool[] = [
    {
      name: "graph_dispatch",
      description: "plan",
      inputSchema: { type: "object" },
    },
  ];
  const review: DynamicTool[] = [
    {
      name: "managed_verify",
      description: "review",
      inputSchema: { type: "object" },
    },
  ];
  try {
    const started = await runtime.startThread({
      threadId: "chief-noop",
      environmentId: "env-noop",
      projectId: "project-noop",
      providerId: "fake",
      options: fullRuntimeOptions,
      dynamicTools: planning,
      instructions: "PLAN_ONLY",
    });
    const resumed = await runtime.resumeThread({
      threadId: "chief-noop",
      environmentId: "env-noop",
      projectId: "project-noop",
      providerId: "fake",
      providerThreadId: started.providerThreadId,
      options: fullRuntimeOptions,
      dynamicTools: planning,
      instructions: "PLAN_ONLY",
    });
    expect(resumed.providerThreadId).toBe(started.providerThreadId);
    expect(
      record.read().some((request) => request.method === "thread/resume"),
    ).toBe(false);
    await expect(
      runtime.runTurn({
        threadId: "chief-noop",
        clientRequestId: "creq_22222222c2",
        input: [{ type: "text", text: "review", mentions: [] }],
        options: fullRuntimeOptions,
        dynamicTools: review,
        instructions: "REVIEW_ONLY",
      }),
    ).rejects.toThrow("cannot refresh the native thread context");
    expect(
      record.read().some((request) => request.method === "turn/start"),
    ).toBe(false);
    expect(runtime.hasThread("chief-noop")).toBe(true);
    expect(
      await runtime.runTurn({
        threadId: "chief-noop",
        clientRequestId: "creq_22222222c3",
        input: [
          { type: "text", text: "original planning context", mentions: [] },
        ],
        options: fullRuntimeOptions,
        dynamicTools: planning,
        instructions: "PLAN_ONLY",
      }),
    ).toEqual({ status: "started" });
    expect(
      record.read().filter((request) => request.method === "turn/start"),
    ).toHaveLength(1);
    expect(
      record.read().some((request) => request.method === "thread/stop"),
    ).toBe(false);
  } finally {
    await runtime.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});
