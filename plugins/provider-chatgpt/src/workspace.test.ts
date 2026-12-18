import {
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { turnStartParamsSchema } from "@get-bb/plugin-sdk/provider-bridge";
import { runAction, receiveDecision, workspaceRoot } from "./workspace.js";
let dir: string, root: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chatgpt-actions-"));
  await mkdir(join(dir, "project"));
  root = await workspaceRoot(join(dir, "project"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
function context() {
  const { options } = turnStartParamsSchema.parse({
    threadId: "thr_demo",
    providerThreadId: "chatgpt_demo",
    input: [],
    clientRequestId: "creq_23456789ab",
    options: {
      model: "demo",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      permissionScope: "workspace",
      approvalReviewer: "user",
      permissionEscalation: "ask",
      instructions: "",
    },
  });
  return {
    root,
    cwd: root,
    threadId: "thr_demo",
    providerThreadId: "chatgpt_demo",
    options,
    send: vi.fn(),
    emit: vi.fn(),
    verify: vi.fn(async () => {}),
    signal: new AbortController().signal,
  };
}
function call(name: string, args: object) {
  return {
    type: "function_call" as const,
    call_id: "call1",
    name,
    arguments: JSON.stringify(args),
  };
}
it("can read and write workspace files but rejects traversal and symlinks", async () => {
  const ctx = context();
  await runAction(call("write", { path: "file", content: "hello" }), ctx);
  expect(await runAction(call("read", { path: "file" }), ctx)).toContain(
    "hello",
  );
  await writeFile(join(dir, "outside"), "original");
  await symlink(dir, join(root, "escape"), "dir");
  for (const path of ["../outside", "escape/outside"]) {
    expect(
      await runAction(call("write", { path, content: "wrong" }), ctx),
    ).toContain('"exitCode":1');
    expect(await runAction(call("read", { path }), ctx)).not.toContain(
      "original",
    );
  }
  expect(await readFile(join(dir, "outside"), "utf8")).toBe("original");
});
it("matches only the requested command's decision and handles denial", async () => {
  const ctx = context();
  const result = runAction(
    call("command", { command: "echo wrong > denied" }),
    ctx,
  );
  const req = ctx.send.mock.calls[0][0];
  expect(req.params.payload.subject).toMatchObject({
    command: "echo wrong > denied",
    cwd: root,
  });
  expect(
    receiveDecision({
      jsonrpc: "2.0",
      id: "wrong",
      result: { decision: "allow_once", grantedPermissions: null },
    }),
  ).toBe(false);
  expect(
    receiveDecision({
      jsonrpc: "2.0",
      id: req.id,
      result: { decision: "deny" },
    }),
  ).toBe(true);
  expect(await result).toContain("denied");
  expect(ctx.verify).not.toHaveBeenCalled();
  await expect(readFile(join(root, "denied"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});
it("blocks command escalation during unattended turns", async () => {
  const ctx = context();
  expect(
    await runAction(call("command", { command: "echo blocked" }), {
      ...ctx,
      options: {
        ...ctx.options,
        permissionMode: "accept-edits",
        permissionScope: "workspace",
        approvalReviewer: "user",
        permissionEscalation: "deny",
      },
    }),
  ).toContain("denied");
  expect(ctx.send).not.toHaveBeenCalled();
});
it("withdraws a pending approval on stop and discards late answers", async () => {
  const ctx = context(),
    controller = new AbortController();
  const result = runAction(call("command", { command: "echo stopped" }), {
    ...ctx,
    signal: controller.signal,
  });
  const { id } = ctx.send.mock.calls[0][0];
  controller.abort();
  await expect(result).rejects.toThrow();
  expect(
    receiveDecision({
      jsonrpc: "2.0",
      id,
      result: { decision: "allow_once", grantedPermissions: null },
    }),
  ).toBe(false);
  expect(ctx.verify).not.toHaveBeenCalled();
});
it.skipIf(process.platform === "win32")(
  "executes a command only after a one-time approval",
  async () => {
    const ctx = context();
    const result = runAction(call("command", { command: "printf test" }), ctx);
    const { id } = ctx.send.mock.calls[0][0];
    receiveDecision({
      jsonrpc: "2.0",
      id,
      result: { decision: "allow_once", grantedPermissions: null },
    });
    expect(JSON.parse(await result)).toEqual({ exitCode: 0, output: "test" });
    expect(ctx.verify).toHaveBeenCalledOnce();
  },
);
