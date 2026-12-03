import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  AcpAgentResponseError,
  createAcpAgentConnection,
  requestAcpInitialize,
} from "./agent-connection.js";

export async function checkAcpAuthentication({
  command,
  args,
  env,
  method,
  timeoutMs = 15_000,
}: {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  method: "session" | "kimi-login";
  timeoutMs?: number;
}): Promise<boolean> {
  const cwd = await mkdtemp(join(tmpdir(), "bb-acp-auth-"));
  let connection: ReturnType<typeof createAcpAgentConnection> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    connection = createAcpAgentConnection({
      command,
      args,
      env,
      cwd,
      recordThreadId: null,
      onNotification: () => {},
      onRequest: (_method, _params, responder) => {
        responder.error(-32601, "Sign-in checks cannot execute tools");
      },
      onExit: () => {},
    });
    const connected = connection;
    const check = async () => {
      await requestAcpInitialize(connected, {
        parameterizedModelPicker: false,
        fsAccess: false,
      });
      if (method === "kimi-login") {
        await connected.request({
          method: "authenticate",
          params: { methodId: "login" },
          resultSchema: z.unknown(),
          timeoutMs: 10_000,
        });
      } else {
        const session = await connected.request({
          method: "session/new",
          params: { cwd, mcpServers: [] },
          resultSchema: z
            .object({ sessionId: z.string().min(1) })
            .passthrough(),
          timeoutMs: 10_000,
        });
        await connected
          .request({
            method: "session/close",
            params: { sessionId: session.sessionId },
            resultSchema: z.unknown(),
            timeoutMs: 1_000,
          })
          .catch(() => undefined);
      }
      return true;
    };
    return await Promise.race([
      check(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Sign-in check timed out")),
          timeoutMs,
        );
        timer.unref();
      }),
    ]);
  } catch (error) {
    if (
      error instanceof AcpAgentResponseError &&
      error.code === -32000 &&
      /authentication required|auth_required/i.test(error.message)
    )
      return false;
    throw new Error(
      "Could not verify agent sign-in. Retry the check or sign in again.",
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    try {
      await connection?.kill();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
}
