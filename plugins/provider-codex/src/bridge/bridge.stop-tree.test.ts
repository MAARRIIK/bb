import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  experimental_assembleCapturedThreadEvents as assembleCapturedThreadEvents,
  experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

const THREAD_ID = "thr_stop_tree";
let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let workspaceDir: string;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-stop-tree-"));
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  harness.sendRequest(998, "thread/stop", {
    threadId: `${THREAD_ID}_other`,
    providerThreadId: "cleanup-other",
    intent: "release",
    activeTurnId: null,
  });
  await harness.waitForResponse(998);
  harness.sendRequest(999, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: "cleanup",
    intent: "release",
    activeTurnId: null,
  });
  await harness.waitForResponse(999);
  harness.restore();
  vi.unstubAllEnvs();
  rmSync(workspaceDir, { recursive: true, force: true });
});

function startTurn(threadId: string, turnId: string) {
  return {
    ...(threadId === "root" ? {} : { threadId }),
    method: "turn/started",
    params: { threadId, turn: { id: turnId, status: "inProgress" } },
  };
}

function spawn(threadId: string, turnId: string, agentThreadId: string) {
  return {
    ...(threadId === "root" ? {} : { threadId }),
    method: "item/completed",
    params: {
      threadId,
      turnId,
      item: {
        type: "subAgentActivity",
        id: `spawn-${agentThreadId}`,
        kind: "started",
        agentThreadId,
        agentPath: `/root/${agentThreadId}`,
      },
    },
  };
}

it.each([
  { intent: "interrupt", rejected: false },
  { intent: "release", rejected: false },
  { intent: "interrupt", rejected: true },
  { intent: "release", rejected: true },
])(
  "stops every native descendant on $intent (interrupt rejected: $rejected) and accepts another message",
  async ({ intent, rejected }) => {
    const requestLogPath = join(workspaceDir, "requests.jsonl");
    const scriptPath = join(workspaceDir, "script.json");
    const processLogPath = join(workspaceDir, "process.log");
    writeFileSync(
      scriptPath,
      JSON.stringify({
        requestLogPath,
        processLogPath,
        ...(rejected
          ? {
              interruptError: {
                code: -32600,
                message: "no active turn to interrupt",
              },
              interruptErrorCount: 100,
            }
          : {}),
        turns: [
          [
            startTurn("root", "root-turn"),
            spawn("root", "root-turn", "child"),
            startTurn("child", "child-turn"),
            spawn("child", "child-turn", "grandchild"),
            startTurn("grandchild", "grandchild-turn"),
          ],
        ],
      }),
    );
    stubFakeCodexAppServer(scriptPath);
    harness.sendRequest(1, "thread/start", {
      threadId: THREAD_ID,
      cwd: workspaceDir,
      instructionMode: "append",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    const started = await harness.waitForResponse(1);
    const providerThreadId = (started.result as { providerThreadId: string })
      .providerThreadId;
    harness.sendRequest(2, "turn/start", {
      threadId: THREAD_ID,
      providerThreadId,
      input: [{ type: "text", text: "work", mentions: [] }],
      clientRequestId: "creq_stptree234",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(2)).error).toBeUndefined();
    harness.sendRequest(3, "thread/stop", {
      threadId: THREAD_ID,
      providerThreadId,
      intent,
      activeTurnId: intent === "interrupt" ? "root-turn" : null,
    });
    expect((await harness.waitForResponse(3)).error).toBeUndefined();
    expect(
      readFileSync(processLogPath, "utf8")
        .split("\n")
        .filter((line) => line.startsWith("exit:")),
    ).toHaveLength(1);
    const requests = readFileSync(requestLogPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(
      requests
        .filter((request) => request.method === "turn/interrupt")
        .map((request) => request.params),
    ).toEqual(
      expect.arrayContaining([
        { threadId: "child", turnId: "child-turn" },
        { threadId: "grandchild", turnId: "grandchild-turn" },
      ]),
    );
    const events = assembleCapturedThreadEvents(harness.messages, "codex");
    expect(
      events.filter(
        (event) =>
          event.type === "item/completed" && event.item.type === "delegation",
      ),
    ).toHaveLength(2);
    harness.sendRequest(4, "thread/resume", {
      threadId: THREAD_ID,
      providerThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(4)).error).toBeUndefined();
    harness.sendRequest(5, "turn/start", {
      threadId: THREAD_ID,
      providerThreadId,
      input: [{ type: "text", text: "next", mentions: [] }],
      clientRequestId: "creq_nxttree234",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(5)).error).toBeUndefined();
  },
  20_000,
);

it("leaves another conversation and its active turn running", async () => {
  stubFakeCodexAppServer();
  let otherProviderThreadId = "";
  for (const [index, threadId] of [THREAD_ID, `${THREAD_ID}_other`].entries()) {
    const startId = 10 + index * 2;
    harness.sendRequest(startId, "thread/start", {
      threadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    const response = await harness.waitForResponse(startId);
    const providerThreadId = (response.result as { providerThreadId: string })
      .providerThreadId;
    if (index === 1) otherProviderThreadId = providerThreadId;
    harness.sendRequest(startId + 1, "turn/start", {
      threadId,
      providerThreadId,
      input: [{ type: "text", text: "/wait-for-interrupt", mentions: [] }],
      clientRequestId: index === 0 ? "creq_scp2345678" : "creq_thr2345678",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    expect((await harness.waitForResponse(startId + 1)).error).toBeUndefined();
  }
  harness.sendRequest(20, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: "unused",
    intent: "interrupt",
    activeTurnId: "turn-fx-1",
  });
  expect((await harness.waitForResponse(20)).error).toBeUndefined();
  const events = assembleCapturedThreadEvents(harness.messages, "codex");
  expect(
    events.filter(
      (event) =>
        event.type === "turn/completed" &&
        event.threadId === `${THREAD_ID}_other`,
    ),
  ).toEqual([]);
  harness.sendRequest(21, "turn/steer", {
    threadId: `${THREAD_ID}_other`,
    providerThreadId: otherProviderThreadId,
    expectedTurnId: "turn-fx-1",
    input: [{ type: "text", text: "continue", mentions: [] }],
    clientRequestId: "creq_steer23456",
    options: FULL_ACCESS_SESSION_OPTIONS,
  });
  expect((await harness.waitForResponse(21)).error).toBeUndefined();
}, 20_000);
