import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { experimental_createBridgeJsonRpcTestHarness as createHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { experimental_providerBridge as bridge } from "./bridge.js";
import { Account, LoginError } from "./auth.js";

it("restores only the owner's completed turns and never dispatches under a different account", async () => {
  const root = await mkdtemp(join(tmpdir(), "chatgpt-bridge-"));
  const harness = createHarness(bridge.handleLine);
  let key = "first";
  vi.spyOn(Account.prototype, "access").mockImplementation(async (expected) => {
    if (expected && expected !== key) throw new LoginError("denied");
    return { key, bearer: "test-bearer" };
  });
  const mock = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(
        'data: {"type":"response.output_text.delta","delta":"answer"}\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n',
      ),
  );
  vi.stubGlobal("fetch", mock);
  const context = {
    pluginId: "provider-chatgpt",
    dataDir: root,
    tempDir: root,
  };
  const threadId = "thr_" + randomUUID();
  const options = {
    model: "model",
    reasoningLevel: "medium",
    permissionMode: "full",
    permissionScope: "full",
    approvalReviewer: null,
    permissionEscalation: null,
    instructions: "rules",
  };
  const base = { threadId, cwd: root, instructionMode: "append", options };
  const request = async (
    method: string,
    params: Parameters<typeof harness.sendRequest>[2],
  ) => {
    const id = randomUUID();
    harness.sendRequest(id, method, params);
    return harness.waitForResponse(id);
  };
  try {
    bridge.start?.(context);
    const start = await request("thread/start", base);
    const { providerThreadId } = z
      .object({ providerThreadId: z.string() })
      .parse(start.result);
    const resume = () =>
      request("thread/resume", { ...base, providerThreadId });
    const ask = (text: string) =>
      request("turn/start", {
        threadId,
        providerThreadId,
        options,
        clientRequestId: "creq_23456789ab",
        input: [{ type: "text", text, mentions: [] }],
      });
    expect((await ask("first")).error).toBeUndefined();
    await vi.waitFor(() =>
      expect(JSON.stringify(harness.messages)).toContain(
        '"status":"completed"',
      ),
    );
    bridge.onClose?.();
    bridge.start?.(context);
    key = "foreign";
    expect((await resume()).error).toBeDefined();
    key = "first";
    expect((await resume()).error).toBeUndefined();
    expect((await ask("next")).error).toBeUndefined();
    await vi.waitFor(() =>
      expect(
        JSON.stringify(harness.messages).match(/"status":"completed"/g),
      ).toHaveLength(2),
    );
    expect(JSON.parse(String(mock.mock.calls[1][1].body)).input).toEqual([
      { role: "user", content: "first" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "next" },
    ]);
    key = "foreign";
    await ask("private");
    await vi.waitFor(() =>
      expect(JSON.stringify(harness.messages)).toContain('"status":"failed"'),
    );
    expect(mock).toHaveBeenCalledTimes(2);
  } finally {
    bridge.onClose?.();
    harness.restore();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await rm(root, { force: true, recursive: true });
  }
});
