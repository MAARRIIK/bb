import type { ChildProcess } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import {
  experimental_killPortableProcess,
  experimental_recordProviderChildIo,
  experimental_serializeJsonRpcLine,
  experimental_spawnPortableProcess,
} from "@get-bb/plugin-sdk/provider-bridge";
import type { z } from "zod";

const STDERR_TAIL_MAX_CHUNKS = 40;
const CLOSE_AFTER_EXIT_GRACE_MS = 1_000;
const TERMINATE_ESCALATION_MS = 1_000;
const KILL_ESCALATION_MS = 4_000;
const CLOSED_STDIN_ERROR_CODES = new Set([
  "EPIPE",
  "EOF",
  "ERR_STREAM_DESTROYED",
]);

export interface CodexAppServerRequestResponder {
  readonly requestId: string | number;
  result(value: unknown): void;
  error(code: number, message: string): void;
}

export interface CodexAppServerExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderrTail: string;
  spawnFailed: boolean;
}

const AUTH_METHODS = new Set([
  "initialize",
  "initialized",
  "config/read",
  "configRequirements/read",
  "account/login/start",
  "account/login/cancel",
  "account/login/completed",
  "account/logout",
  "account/read",
]);

export interface CodexAuthProcessMetadata {
  direction: "bridge→provider" | "provider→bridge";
  category:
    | "request"
    | "response"
    | "notification"
    | "unknown"
    | "stderr"
    | "exit";
  method?: string;
}

interface CreateCodexAppServerConnectionOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  recordThreadId: string | null;
  authPurpose?: {
    record(event: CodexAuthProcessMetadata): void | Promise<void>;
    onUnsupportedRequest(): void;
  };
  onNotification(method: string, params: unknown): void;
  onRequest(
    method: string,
    params: unknown,
    responder: CodexAppServerRequestResponder,
  ): void;
  onExit(info: CodexAppServerExitInfo): void;
}

interface CodexAppServerRequestArgs<TResult> {
  method: string;
  params?: unknown;
  resultSchema: z.ZodType<TResult>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface CodexAppServerConnection {
  request<TResult>(args: CodexAppServerRequestArgs<TResult>): Promise<TResult>;
  kill(): Promise<void>;
  readonly exited: boolean;
}

export class CodexAppServerExitedError extends Error {
  readonly spawnFailed: boolean;

  constructor(message: string, options?: { spawnFailed?: boolean }) {
    super(message);
    this.name = "CodexAppServerExitedError";
    this.spawnFailed = options?.spawnFailed ?? false;
  }
}

export class CodexAppServerRpcError extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "CodexAppServerRpcError";
  }
}

interface PendingChildRequest {
  method: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeout: NodeJS.Timeout | null;
}

interface ParsedChildMessage {
  id?: string | number;
  method?: string;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
  params?: unknown;
}

function parseChildLine(line: string): ParsedChildMessage | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as ParsedChildMessage;
}

function isClosedChildStdinError(error: Error): boolean {
  return (
    "code" in error &&
    typeof error.code === "string" &&
    CLOSED_STDIN_ERROR_CODES.has(error.code)
  );
}

export function createCodexAppServerConnection(
  options: CreateCodexAppServerConnectionOptions,
): CodexAppServerConnection & {
  notify(method: string, params?: unknown): void;
} {
  const auth = options.authPurpose;
  const metadata = (event: CodexAuthProcessMetadata): void => {
    try {
      void Promise.resolve(auth?.record(Object.freeze(event))).catch(() => {});
    } catch {}
  };
  const safeMethod = (method: string): { method?: string } =>
    AUTH_METHODS.has(method) ? { method } : {};
  const child: ChildProcess = experimental_spawnPortableProcess({
    command: options.command,
    args: options.args,
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (auth === undefined)
    experimental_recordProviderChildIo(child, {
      threadId: options.recordThreadId,
    });

  const pending = new Map<number, PendingChildRequest>();
  const stderrChunks: string[] = [];
  let nextRequestId = 1;
  let finalized = false;
  let spawnFailed = false;
  let exitStatus: {
    code: number | null;
    signal: NodeJS.Signals | null;
  } | null = null;
  let killStarted = false;
  let stdinFailure: CodexAppServerExitedError | null = null;
  let closeGraceTimer: NodeJS.Timeout | null = null;
  let stdoutLines: Interface | null = null;
  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  function pushStderrChunk(chunk: string): void {
    if (auth !== undefined) {
      metadata({ direction: "provider→bridge", category: "stderr" });
      return;
    }
    stderrChunks.push(chunk);
    if (stderrChunks.length > STDERR_TAIL_MAX_CHUNKS) {
      stderrChunks.shift();
    }
  }

  function rejectAllPending(error: Error): void {
    for (const [, request] of pending) {
      if (request.timeout !== null) {
        clearTimeout(request.timeout);
      }
      request.reject(error);
    }
    pending.clear();
  }

  function killChild(): Promise<void> {
    if (finalized || killStarted) {
      return exitPromise;
    }
    killStarted = true;
    const termination = setTimeout(() => {
      if (!finalized && exitStatus === null) {
        experimental_killPortableProcess(child, "SIGTERM");
      }
    }, TERMINATE_ESCALATION_MS);
    termination.unref?.();
    const escalation = setTimeout(() => {
      if (!finalized) {
        experimental_killPortableProcess(child, "SIGKILL");
      }
    }, KILL_ESCALATION_MS);
    escalation.unref?.();
    child.stdin?.end();
    return exitPromise;
  }

  function handleBrokenStdin(error: Error): void {
    if (
      finalized ||
      killStarted ||
      exitStatus !== null ||
      stdinFailure !== null
    ) {
      return;
    }
    const code =
      "code" in error && typeof error.code === "string"
        ? ` (${error.code})`
        : "";
    const detail =
      auth === undefined
        ? `stdin failed${code}: ${error.message}`
        : "auth stdin failed";
    stdinFailure = new CodexAppServerExitedError(`codex app-server ${detail}`);
    pushStderrChunk(detail);
    killStarted = true;
    experimental_killPortableProcess(child, "SIGKILL");
  }

  function writeLine(message: object): void {
    if (killStarted || finalized || stdinFailure !== null) {
      return;
    }
    const stdin = child.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      if (exitStatus === null) {
        handleBrokenStdin(new Error("stdin is not writable"));
      }
      return;
    }
    stdin.write(`${experimental_serializeJsonRpcLine(message)}\n`);
  }

  function finalizeExit(status: {
    code: number | null;
    signal: NodeJS.Signals | null;
  }): void {
    if (finalized) {
      return;
    }
    finalized = true;
    if (closeGraceTimer !== null) {
      clearTimeout(closeGraceTimer);
      closeGraceTimer = null;
    }
    stdoutLines?.close();
    child.stdout?.destroy();
    child.stderr?.destroy();
    const stderrTail = auth === undefined ? stderrChunks.join("\n") : "";
    if (auth !== undefined)
      metadata({ direction: "provider→bridge", category: "exit" });
    rejectAllPending(
      new CodexAppServerExitedError(
        `codex app-server exited (code ${status.code ?? "null"}, signal ${status.signal ?? "null"})${
          stderrTail ? `: ${stderrTail}` : ""
        }`,
        { spawnFailed },
      ),
    );
    try {
      const notified = options.onExit({ ...status, stderrTail, spawnFailed });
      if (auth !== undefined) void Promise.resolve(notified).catch(() => {});
    } catch (error) {
      if (auth === undefined) throw error;
    } finally {
      resolveExit();
    }
  }

  if (child.stdout) {
    stdoutLines = createInterface({ input: child.stdout, terminal: false });
    stdoutLines.on("line", (line) => {
      if (finalized) {
        return;
      }
      const message = parseChildLine(line);
      if (!message) {
        if (auth !== undefined)
          metadata({ direction: "provider→bridge", category: "unknown" });
        return;
      }

      const id = message.id;
      if (
        (typeof id === "string" || typeof id === "number") &&
        message.method === undefined
      ) {
        const numericId = typeof id === "number" ? id : Number(id);
        const request = pending.get(numericId);
        if (!request) {
          if (auth !== undefined)
            metadata({ direction: "provider→bridge", category: "unknown" });
          return;
        }
        if (auth !== undefined)
          metadata({
            direction: "provider→bridge",
            category: "response",
            ...safeMethod(request.method),
          });
        pending.delete(numericId);
        if (request.timeout !== null) {
          clearTimeout(request.timeout);
        }
        if (message.error) {
          request.reject(
            new CodexAppServerRpcError(
              auth === undefined
                ? (message.error.message ??
                    `codex app-server returned error code ${message.error.code ?? "unknown"}`)
                : "Codex auth native request failed",
              auth === undefined ? message.error.code : undefined,
              auth === undefined ? message.error.data : undefined,
            ),
          );
        } else {
          request.resolve(message.result);
        }
        return;
      }

      if (typeof message.method !== "string") {
        if (auth !== undefined)
          metadata({ direction: "provider→bridge", category: "unknown" });
        return;
      }
      if (auth !== undefined) {
        metadata({
          direction: "provider→bridge",
          category: "notification",
          ...safeMethod(message.method),
        });
        if (typeof id === "string" || typeof id === "number") {
          writeLine({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: "Unsupported auth request" },
          });
          try {
            void Promise.resolve(auth.onUnsupportedRequest()).catch(() => {});
          } catch {}
          void killChild();
          return;
        }
        if (message.method === "account/login/completed") {
          const value = message.params;
          if (
            typeof value === "object" &&
            value !== null &&
            "success" in value &&
            typeof value.success === "boolean"
          )
            try {
              const notified = options.onNotification(message.method, {
                loginId:
                  "loginId" in value && typeof value.loginId === "string"
                    ? value.loginId
                    : null,
                success: value.success,
                error: value.success ? null : "native_login_failed",
              });
              void Promise.resolve(notified).catch(() => {
                void killChild();
              });
            } catch {
              void killChild();
            }
        }
        return;
      }

      if (typeof id === "string" || typeof id === "number") {
        let settled = false;
        options.onRequest(message.method, message.params, {
          requestId: id,
          result(value) {
            if (settled || finalized) return;
            settled = true;
            writeLine({ jsonrpc: "2.0", id, result: value ?? null });
          },
          error(code, errorMessage) {
            if (settled || finalized) return;
            settled = true;
            writeLine({
              jsonrpc: "2.0",
              id,
              error: { code, message: errorMessage },
            });
          },
        });
        return;
      }

      options.onNotification(message.method, message.params);
    });
  }

  if (child.stderr) {
    const stderrLines = createInterface({
      input: child.stderr,
      terminal: false,
    });
    stderrLines.on("line", (line) => {
      pushStderrChunk(line);
    });
  }

  child.on("error", (error) => {
    spawnFailed = true;
    pushStderrChunk(error.message);
    finalizeExit({ code: null, signal: null });
  });

  child.stdin?.on("error", (error) => {
    if (auth === undefined && !isClosedChildStdinError(error)) {
      throw error;
    }
    handleBrokenStdin(error);
  });

  child.on("exit", (code, signal) => {
    exitStatus = { code: code ?? null, signal: signal ?? null };
    closeGraceTimer = setTimeout(() => {
      finalizeExit(exitStatus ?? { code: null, signal: null });
    }, CLOSE_AFTER_EXIT_GRACE_MS);
    closeGraceTimer.unref?.();
  });

  child.on("close", (code, signal) => {
    finalizeExit(exitStatus ?? { code: code ?? null, signal: signal ?? null });
  });

  return {
    get exited() {
      return finalized || stdinFailure !== null;
    },

    request({ method, params, resultSchema, timeoutMs, signal }) {
      if (
        auth !== undefined &&
        (!AUTH_METHODS.has(method) ||
          method === "initialized" ||
          method === "account/login/completed" ||
          (method === "account/logout" && params !== null) ||
          (method === "account/read" &&
            (typeof params !== "object" ||
              params === null ||
              !("refreshToken" in params) ||
              params.refreshToken !== false ||
              Object.keys(params).length !== 1)) ||
          (method === "account/login/start" &&
            (typeof params !== "object" ||
              params === null ||
              !("type" in params) ||
              params.type !== "chatgptDeviceCode" ||
              Object.keys(params).length !== 1)))
      )
        return Promise.reject(new Error("Codex auth request unsupported"));
      if (signal?.aborted)
        return Promise.reject(
          auth === undefined
            ? signal.reason
            : new Error("Codex auth request aborted"),
        );
      if (finalized || killStarted) {
        return Promise.reject(
          new CodexAppServerExitedError("codex app-server is not running", {
            spawnFailed,
          }),
        );
      }
      if (stdinFailure !== null) {
        return Promise.reject(stdinFailure);
      }
      const id = nextRequestId;
      nextRequestId += 1;
      return new Promise((resolve, reject) => {
        const cleanup = (): void => {
          pending.delete(id);
          if (entry.timeout !== null) clearTimeout(entry.timeout);
          signal?.removeEventListener("abort", onAbort);
        };
        const onAbort = (): void =>
          entry.reject(
            auth === undefined
              ? signal?.reason
              : new Error("Codex auth request aborted"),
          );
        const entry: PendingChildRequest = {
          method,
          resolve: (value) => {
            cleanup();
            if (auth !== undefined) {
              try {
                const parsed = resultSchema.safeParse(value);
                if (parsed.success) resolve(parsed.data);
                else reject(new Error("Codex auth response invalid"));
              } catch {
                reject(new Error("Codex auth response invalid"));
              }
              return;
            }
            const parsed = resultSchema.safeParse(value);
            if (parsed.success) {
              resolve(parsed.data);
            } else {
              reject(
                new Error(
                  auth === undefined
                    ? `codex app-server returned an unexpected ${method} result: ${parsed.error.message}`
                    : "Codex auth response invalid",
                ),
              );
            }
          },
          reject: (error) => {
            cleanup();
            reject(error);
          },
          timeout: null,
        };
        if (timeoutMs !== undefined) {
          entry.timeout = setTimeout(() => {
            entry.reject(
              new Error(
                `codex app-server did not answer ${method} within ${timeoutMs}ms`,
              ),
            );
          }, timeoutMs);
          entry.timeout.unref?.();
        }
        pending.set(id, entry);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (auth !== undefined)
          metadata({
            direction: "bridge→provider",
            category: "request",
            ...safeMethod(method),
          });
        try {
          writeLine({ jsonrpc: "2.0", id, method, params });
        } catch (error) {
          if (auth === undefined) throw error;
          entry.reject(new Error("Codex auth transport failed"));
        }
      });
    },

    notify(method, params) {
      if (auth !== undefined) {
        if (method !== "initialized")
          throw new Error("Codex auth notification unsupported");
        metadata({
          direction: "bridge→provider",
          category: "notification",
          method,
        });
      }
      writeLine({ jsonrpc: "2.0", method, params });
    },
    kill() {
      return killChild();
    },
  };
}

export function createCodexAuthAppServerConnection(
  options: Omit<
    CreateCodexAppServerConnectionOptions,
    "recordThreadId" | "authPurpose" | "onRequest"
  > & {
    recordMetadata(event: CodexAuthProcessMetadata): void | Promise<void>;
    onUnsupportedRequest(): void;
  },
) {
  try {
    return createCodexAppServerConnection({
      ...options,
      recordThreadId: null,
      authPurpose: {
        record: options.recordMetadata,
        onUnsupportedRequest: options.onUnsupportedRequest,
      },
      onRequest() {},
    });
  } catch {
    throw new CodexAppServerExitedError("Codex auth native launch failed", {
      spawnFailed: true,
    });
  }
}
