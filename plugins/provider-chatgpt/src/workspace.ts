import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import {
  approvalInteractionOutcomeSchema,
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_NOTIFICATION_METHODS,
  decodeBridgeJsonRpcResponse,
  type ThreadDelta,
  type turnStartParamsSchema,
} from "@get-bb/plugin-sdk/provider-bridge";
import { executeWorkspaceAction } from "../../provider-deepseek-web/src/action-executor.js";
import { actionSchema } from "../../provider-deepseek-web/src/vocabulary.js";
export type Options = z.infer<typeof turnStartParamsSchema>["options"];
export const toolCall = z.object({
  type: z.literal("function_call"),
  call_id: z.string().min(1),
  name: z.string(),
  arguments: z.string(),
});
type Call = z.infer<typeof toolCall>;
const pathArg = {
  type: "string",
  description: "Path relative to the project root. Use . for its top level.",
};
function define(
  name: string,
  description: string,
  properties: Record<string, object>,
) {
  return {
    type: "function",
    name,
    description,
    strict: true,
    parameters: {
      type: "object",
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  };
}
export const tools = [
  define("list", "List a project directory.", { path: pathArg }),
  define("read", "Read a UTF-8 project file.", { path: pathArg }),
  define(
    "write",
    "Create or replace a UTF-8 project file with its complete new content. Read existing files first. The parent directory must exist.",
    { path: pathArg, content: { type: "string" } },
  ),
  define(
    "command",
    "Run a shell command from the project root. Do not request credentials. Keep output under 80 KB and runtime under 30 seconds.",
    { command: { type: "string" } },
  ),
];
const pending = new Map<string, (result: unknown) => void>();
export function receiveDecision(value: unknown) {
  const r = decodeBridgeJsonRpcResponse(value);
  if (!r || typeof r.id !== "string") return false;
  const done = pending.get(r.id);
  if (!done) return false;
  done("error" in r ? null : r.result);
  return true;
}
type Context = {
  threadId: string;
  providerThreadId: string;
  cwd: string;
  root: string;
  options: Options;
  signal: AbortSignal;
  send: (message: Record<string, unknown>) => void;
  emit: (deltas: ThreadDelta[]) => void;
  verify: () => Promise<void>;
};
async function approve(ctx: Context, itemId: string, command: string) {
  if (
    ctx.options.permissionMode === "full" &&
    ctx.options.permissionScope === "full"
  )
    return true;
  if (
    ctx.options.approvalReviewer !== "user" ||
    ctx.options.permissionEscalation !== "ask"
  )
    return false;
  ctx.signal.throwIfAborted();
  const id = "chatgpt-" + randomUUID();
  const payload = {
    kind: "approval",
    subject: {
      kind: "command",
      itemId,
      command,
      cwd: ctx.root,
      actions: [],
      sessionGrant: null,
    },
    reason: "Команда ChatGPT будет выполнена на машине проекта без изоляции.",
    availableDecisions: ["allow_once", "deny"],
  };
  const resolution = await new Promise<unknown>((resolve) => {
    const abort = () => {
      pending.delete(id);
      ctx.send({
        jsonrpc: "2.0",
        method: BRIDGE_NOTIFICATION_METHODS.requestCancelled,
        params: { requestId: id },
      });
      resolve(null);
    };
    pending.set(id, (result) => {
      pending.delete(id);
      ctx.signal.removeEventListener("abort", abort);
      resolve(result);
    });
    ctx.signal.addEventListener("abort", abort, { once: true });
    ctx.send({
      jsonrpc: "2.0",
      id,
      method: BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
      params: {
        providerThreadId: ctx.providerThreadId,
        threadId: ctx.threadId,
        turnId: null,
        payload,
      },
    });
  });
  ctx.signal.throwIfAborted();
  const answer = approvalInteractionOutcomeSchema.safeParse({
    payload,
    resolution,
  });
  return answer.success && answer.data.resolution.decision === "allow_once";
}
export async function workspaceRoot(cwd: string) {
  if (!isAbsolute(cwd)) throw Error("Invalid cwd");
  const root = await realpath(cwd);
  if (!(await stat(root)).isDirectory()) throw Error("Invalid cwd");
  return root;
}
export async function runAction(call: Call, ctx: Context) {
  const id = randomUUID(),
    key = { providerItemId: id };
  let params: unknown;
  try {
    params = JSON.parse(call.arguments);
  } catch {
    return "Invalid JSON arguments. Nothing executed.";
  }
  const fields = z.record(z.string(), z.unknown()).safeParse(params);
  if (!fields.success || "id" in fields.data || "kind" in fields.data)
    return "Invalid arguments. Nothing executed.";
  const parsed = actionSchema.safeParse({
    ...fields.data,
    id,
    kind: call.name,
  });
  if (!parsed.success)
    return "Unknown tool or invalid arguments. Nothing executed.";
  const action = parsed.data;
  const item = {
    type: "tool" as const,
    tool: action.kind,
    server: "workspace",
    args: fields.data,
  };
  ctx.emit([{ kind: "item.open", key, item }]);
  let output = "Action cancelled.",
    failed = true;
  try {
    ctx.signal.throwIfAborted();
    if (
      action.kind === "command" &&
      !(await approve(ctx, id, action.command))
    ) {
      output =
        "Command denied. Do not repeat this command or work around the denial.";
      return output;
    }
    await ctx.verify();
    if ((await workspaceRoot(ctx.cwd)) !== ctx.root)
      throw Error("Workspace changed");
    ctx.signal.throwIfAborted();
    const result = await executeWorkspaceAction(
      { cwd: ctx.root, action },
      ctx.signal,
      {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LANG: process.env.LANG ?? "C.UTF-8",
        TERM: "dumb",
      },
    );
    failed = result.exitCode !== 0;
    output = JSON.stringify({
      exitCode: result.exitCode,
      output: result.output,
    });
    return output;
  } finally {
    ctx.emit([
      {
        kind: "item.close",
        key,
        status: failed ? "failed" : "completed",
        item: { ...item, ...(failed ? { error: output } : { result: output }) },
      },
    ]);
  }
}
