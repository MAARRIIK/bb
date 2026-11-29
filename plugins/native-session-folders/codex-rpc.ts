import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import { createInterface } from "node:readline";
import { z } from "zod";
import { NativeRpcError, type NativeRpc } from "./codex.js";

const responseSchema = z.object({
  id: z.number(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

export async function withCodexRpc<T>(
  signal: AbortSignal,
  run: (rpc: NativeRpc) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const child = spawn("codex", ["app-server"], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  let sequence = 0;
  let stopped: Error | null = null;
  let stderr = "";
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  const fail = (error: Error) => {
    stopped = error;
    for (const call of pending.values()) call.reject(error);
    pending.clear();
  };
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-1500);
  });
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.on("exit", (code) =>
    fail(new Error(`Codex app-server exited (${code}): ${stderr}`)),
  );
  lines.on("line", (line) => {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return;
    }
    const parsed = responseSchema.safeParse(value);
    if (!parsed.success) return;
    const response = parsed.data;
    const call = pending.get(response.id);
    if (call === undefined) return;
    pending.delete(response.id);
    if (response.error !== undefined)
      call.reject(
        new NativeRpcError(response.error.code, response.error.message),
      );
    else call.resolve(response.result);
  });
  const cancel = () => {
    fail(new Error("Native project assignment was cancelled or timed out"));
    child.kill();
  };
  signal.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, 30_000);
  const rpc: NativeRpc = {
    request(method, params) {
      if (stopped !== null) return Promise.reject(stopped);
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
        );
      });
    },
  };
  try {
    await rpc.request("initialize", {
      clientInfo: { name: "bb-native-session-folders", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    return await run(rpc);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}
