import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { DynamicTool, ThreadEvent } from "@bb/domain";
import {
  createScriptedEchoRuntime,
  createScriptedEchoRequestRecord,
  fullRuntimeOptions,
  scriptedEchoProcessEnv,
} from "./test/runtime-test-harness.js";

it("keeps protocol2 bridges without request-scoped identity usable for ordinary work and rejects context refresh before mutation", async () => {
  const root = mkdtempSync(join(tmpdir(), "m4-identity-legacy-"));
  const record = createScriptedEchoRequestRecord();
  const events: ThreadEvent[] = [];
  const runtime = createScriptedEchoRuntime({
    runtime: {
      workspacePath: root,
      env: {
        ...record.env,
        ...scriptedEchoProcessEnv({ requestScopedThreadIdentity: false }),
      },
      onEvent: (event) => events.push(event),
    },
  });
  const planning: DynamicTool[] = [
    {
      name: "graph_dispatch",
      description: "plan",
      inputSchema: { type: "object" },
    },
  ];
  try {
    const started = await runtime.startThread({
      threadId: "legacy-chief",
      environmentId: "env-legacy",
      projectId: "project-legacy",
      providerId: "fake",
      options: fullRuntimeOptions,
      dynamicTools: planning,
      instructions: "PLAN_ONLY",
    });
    await runtime.runTurn({
      threadId: "legacy-chief",
      clientRequestId: "creq_22222222g2",
      input: [{ type: "text", text: "ordinary legacy work", mentions: [] }],
      options: fullRuntimeOptions,
    });
    await expect
      .poll(
        () => events.filter((event) => event.type === "turn/completed").length,
      )
      .toBe(1);
    expect(record.last("turn/start")?.params).not.toHaveProperty(
      "identityRequestId",
    );
    await expect(
      runtime.runTurn({
        threadId: "legacy-chief",
        clientRequestId: "creq_22222222g3",
        input: [{ type: "text", text: "unsupported review", mentions: [] }],
        options: fullRuntimeOptions,
        dynamicTools: [],
        instructions: "REVIEW_ONLY",
      }),
    ).rejects.toThrow("request-scoped identity support");
    expect(
      record
        .read()
        .filter(
          (request) =>
            request.method === "thread/resume" ||
            request.method === "thread/stop",
        ),
    ).toEqual([]);
    expect(
      record.read().filter((request) => request.method === "turn/start"),
    ).toHaveLength(1);
    expect(runtime.getProviderSession("legacy-chief")?.providerThreadId).toBe(
      started.providerThreadId,
    );
    expect(
      await runtime.runTurn({
        threadId: "legacy-chief",
        clientRequestId: "creq_22222222g4",
        input: [
          { type: "text", text: "original context still usable", mentions: [] },
        ],
        options: fullRuntimeOptions,
      }),
    ).toEqual({ status: "started" });
    await expect
      .poll(
        () => events.filter((event) => event.type === "turn/completed").length,
      )
      .toBe(2);
  } finally {
    await runtime.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});
