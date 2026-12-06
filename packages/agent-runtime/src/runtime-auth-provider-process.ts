import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  inheritedNodeNetworkArgs,
  sanitizeInheritedChildProcessEnv,
  spawnManagedProcess,
  type ManagedProcess,
} from "@bb/process-utils";
import {
  initializeResultSchema,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
} from "@bb/provider-bridge-protocol";
import {
  isAuthBridgeRequestMethod,
  isIssuedAuthRequestId,
  parseAuthObject,
  parseProviderAuthHost,
  type ProviderAuthHost,
  readBoundedLines,
  PROVIDER_BRIDGE_RECORD_DIR_ENV,
  type AuthBridgeOperationMethod,
  type AuthBridgeRequestMethod,
} from "@bb/provider-bridge-protocol/bridge-kit";
import type { z } from "zod";
import { bridgeLaunchProcessKey } from "./bridge-launch-process-key.js";
import { resolveAuthBridgeWorkerProcessArgs } from "./shared/bridge-path.js";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

type AuthProcessScope = {
  providerId: string;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
};
type AuthDiagnostic = "stderr" | "invalid_frame" | "exit";
type AuthPending = {
  method: AuthBridgeRequestMethod;
  resolve(value: unknown): void;
  reject(): void;
};
type AuthProcess = ManagedProcess & {
  key: string;
  handle: Readonly<object>;
  pending: Map<number, AuthPending>;
  nextId: number;
  exited: boolean;
  retiring: boolean;
};

export class ProviderAuthProcessError extends Error {
  constructor(
    readonly code:
      | "not_running"
      | "startup_failed"
      | "request_failed"
      | "process_stopped"
      | "quiescence_unknown",
  ) {
    super(`Provider auth process: ${code}`);
    this.name = "ProviderAuthProcessError";
  }
}

export function internal_DO_NOT_USE_authProviderProcessKey(
  scope: AuthProcessScope,
  authHost: ProviderAuthHost | null = null,
): string {
  return JSON.stringify([
    "provider-auth",
    scope.providerId,
    bridgeLaunchProcessKey(scope.bridgeLaunch),
    authHost,
  ]);
}

export class RuntimeAuthProviderProcessManager {
  private readonly processes = new Map<string, AuthProcess>();
  private readonly handles = new WeakMap<object, AuthProcess>();
  private readonly starting = new Map<string, Promise<void>>();
  private readonly retiring = new Map<string, Promise<void>>();
  private readonly quiescenceUnknown = new Set<string>();
  private stopped = false;
  private readonly authHost: ProviderAuthHost | null;

  constructor(
    private readonly options: {
      workspacePath: string;
      authScope?: ProviderAuthHost;
      bridgeBundleDir?: string;
      bridgeNodeExecutablePath?: string;
      bridgeNodeEnv?: Record<string, string>;
      onDiagnostic?: (category: AuthDiagnostic) => void;
    },
  ) {
    this.authHost = parseProviderAuthHost(options.authScope);
  }

  async ensureProvider(scope: AuthProcessScope): Promise<void> {
    if (this.stopped) throw new ProviderAuthProcessError("process_stopped");
    if (this.authHost === null)
      throw new ProviderAuthProcessError("startup_failed");
    const key = internal_DO_NOT_USE_authProviderProcessKey(
      scope,
      this.authHost,
    );
    if (this.quiescenceUnknown.has(key))
      throw new ProviderAuthProcessError("quiescence_unknown");
    if (this.retiring.has(key))
      throw new ProviderAuthProcessError("process_stopped");
    const pending = this.starting.get(key);
    if (pending !== undefined) return pending;
    if (this.processes.get(key)?.exited === false) return;
    const start = this.start(scope).catch(() => {
      throw new ProviderAuthProcessError("startup_failed");
    });
    this.starting.set(key, start);
    try {
      await start;
    } finally {
      if (this.starting.get(key) === start) this.starting.delete(key);
    }
  }

  captureProviderHandle(scope: AuthProcessScope): Readonly<object> | null {
    const key = internal_DO_NOT_USE_authProviderProcessKey(
      scope,
      this.authHost,
    );
    const process = this.processes.get(key);
    if (
      this.stopped ||
      this.starting.has(key) ||
      this.retiring.has(key) ||
      this.quiescenceUnknown.has(key) ||
      process === undefined ||
      process.exited ||
      process.retiring
    )
      return null;
    return process.handle;
  }

  request<T>(
    args: AuthProcessScope & {
      method: AuthBridgeOperationMethod;
      params: object;
      resultSchema: z.ZodType<T>;
      timeoutMs?: number;
      expectedHandle?: Readonly<object>;
    },
  ): Promise<T> {
    const process = this.processes.get(
      internal_DO_NOT_USE_authProviderProcessKey(args, this.authHost),
    );
    if (
      process === undefined ||
      (args.expectedHandle !== undefined &&
        this.handles.get(args.expectedHandle) !== process) ||
      process.exited ||
      process.retiring ||
      this.stopped
    )
      return Promise.reject(new ProviderAuthProcessError("not_running"));
    return this.send(
      process,
      args.method,
      args.params,
      args.resultSchema,
      args.timeoutMs,
    );
  }

  async shutdownProvider(
    scope: AuthProcessScope & { expectedHandle?: Readonly<object> },
  ): Promise<void> {
    const key = internal_DO_NOT_USE_authProviderProcessKey(
      scope,
      this.authHost,
    );
    if (scope.expectedHandle !== undefined) {
      const expected = this.handles.get(scope.expectedHandle);
      if (expected === undefined || expected !== this.processes.get(key))
        throw new ProviderAuthProcessError("not_running");
    }
    if (this.quiescenceUnknown.has(key))
      throw new ProviderAuthProcessError("quiescence_unknown");
    const retirement = this.retiring.get(key);
    if (retirement !== undefined) return retirement;
    const process = this.processes.get(key);
    if (process !== undefined) await this.retire(process);
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    await Promise.all(
      [...this.processes.values()].map((process) => this.retire(process)),
    );
    if (this.quiescenceUnknown.size > 0)
      throw new ProviderAuthProcessError("quiescence_unknown");
  }

  private retire(auth: AuthProcess): Promise<void> {
    const existing = this.retiring.get(auth.key);
    if (existing !== undefined) return existing;
    auth.retiring = true;
    this.rejectPending(auth);
    const retirement = (async () => {
      try {
        const result = await auth.stop();
        if (result.treeTermination !== "confirmed") {
          this.quiescenceUnknown.add(auth.key);
          throw new ProviderAuthProcessError("quiescence_unknown");
        }
      } catch {
        this.quiescenceUnknown.add(auth.key);
        throw new ProviderAuthProcessError("quiescence_unknown");
      } finally {
        auth.exited = true;
        if (this.processes.get(auth.key) === auth)
          this.processes.delete(auth.key);
      }
    })();
    this.retiring.set(auth.key, retirement);
    void retirement
      .finally(() => {
        if (this.retiring.get(auth.key) === retirement)
          this.retiring.delete(auth.key);
      })
      .catch(() => undefined);
    return retirement;
  }

  private async start(scope: AuthProcessScope): Promise<void> {
    const key = internal_DO_NOT_USE_authProviderProcessKey(
      scope,
      this.authHost,
    );
    const env = {
      ...sanitizeInheritedChildProcessEnv({ env: process.env }),
      ...this.options.bridgeNodeEnv,
    };
    for (const key of Object.keys(env))
      if (key.toUpperCase() === "NODE_OPTIONS") delete env[key];
    const recordRoot = env[PROVIDER_BRIDGE_RECORD_DIR_ENV];
    if (recordRoot !== undefined && recordRoot !== "")
      env[PROVIDER_BRIDGE_RECORD_DIR_ENV] = join(
        recordRoot,
        "_auth",
        createHash("sha256").update(key).digest("hex"),
      );
    let managed: ManagedProcess;
    try {
      managed = spawnManagedProcess({
        command: this.options.bridgeNodeExecutablePath ?? process.execPath,
        args: [
          ...inheritedNodeNetworkArgs(process.execArgv),
          ...resolveAuthBridgeWorkerProcessArgs({
            bridgeBundleDir: this.options.bridgeBundleDir,
          }),
          scope.bridgeLaunch.source.artifactPath,
          scope.bridgeLaunch.pluginId,
          scope.bridgeLaunch.dataDir,
          JSON.stringify(this.authHost),
        ],
        cwd: this.options.workspacePath,
        env,
      });
    } catch {
      throw new ProviderAuthProcessError("startup_failed");
    }
    const auth: AuthProcess = {
      ...managed,
      key,
      handle: Object.freeze({}),
      pending: new Map(),
      nextId: 1,
      exited: false,
      retiring: false,
    };
    this.handles.set(auth.handle, auth);
    this.processes.set(key, auth);
    const finish = (): void => {
      if (auth.exited) return;
      auth.exited = true;
      this.rejectPending(auth);
      if (!auth.retiring) void this.retire(auth).catch(() => undefined);
      this.diagnostic("exit");
    };
    auth.child.on("error", finish);
    auth.child.on("close", finish);
    auth.child.on("exit", finish);
    auth.child.stdin.on("error", () => this.rejectPending(auth));
    auth.child.stderr.on("data", () => this.diagnostic("stderr"));
    readBoundedLines({
      input: auth.child.stdout,
      onLine: (line) => this.receive(auth, line),
      onOverflow: () => this.diagnostic("invalid_frame"),
    });
    try {
      const initialized = await this.send(
        auth,
        "initialize",
        {
          protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
          client: { name: "bb-auth", version: "1" },
        },
        initializeResultSchema,
      );
      if (
        initialized.protocolVersion !== PROVIDER_BRIDGE_PROTOCOL_VERSION ||
        this.stopped ||
        auth.exited
      )
        throw new ProviderAuthProcessError("startup_failed");
    } catch {
      try {
        await this.retire(auth);
      } catch {}
      finish();
      throw new ProviderAuthProcessError("startup_failed");
    }
  }

  private send<T>(
    auth: AuthProcess,
    method: AuthBridgeRequestMethod,
    params: object,
    schema: z.ZodType<T>,
    timeoutMs = 30_000,
  ): Promise<T> {
    if (
      !isAuthBridgeRequestMethod(method) ||
      !isIssuedAuthRequestId(auth.nextId) ||
      auth.exited ||
      auth.retiring ||
      this.stopped ||
      (auth.pending.size >= 256 &&
        (method !== "provider/account/profiles/sign-in/cancel" ||
          [...auth.pending.values()].some(
            (pending) => pending.method === method,
          )))
    )
      return Promise.reject(new ProviderAuthProcessError("request_failed"));
    const id = auth.nextId++;
    return new Promise<T>((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer);
        auth.pending.delete(id);
      };
      const fail = (): void => {
        cleanup();
        reject(new ProviderAuthProcessError("request_failed"));
      };
      const timer = setTimeout(() => {
        fail();
        void this.retire(auth).catch(() => undefined);
      }, timeoutMs);
      auth.pending.set(id, {
        method,
        resolve: (value) => {
          cleanup();
          try {
            const parsed = schema.safeParse(value);
            if (parsed.success) resolve(parsed.data);
            else reject(new ProviderAuthProcessError("request_failed"));
          } catch {
            reject(new ProviderAuthProcessError("request_failed"));
          }
        },
        reject: fail,
      });
      try {
        auth.child.stdin.write(
          JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
          (error) => {
            if (error !== null && error !== undefined) fail();
          },
        );
      } catch {
        fail();
      }
    });
  }

  private receive(auth: AuthProcess, line: string): void {
    if (auth.exited || auth.retiring) return;
    const frame = parseAuthObject(line);
    if (
      frame === null ||
      frame.jsonrpc !== "2.0" ||
      frame.method !== undefined ||
      !isIssuedAuthRequestId(frame.id)
    ) {
      this.diagnostic("invalid_frame");
      return;
    }
    const pending = auth.pending.get(frame.id);
    if (pending === undefined) {
      this.diagnostic("invalid_frame");
      return;
    }
    if (Object.hasOwn(frame, "result") && !Object.hasOwn(frame, "error"))
      pending.resolve(frame.result);
    else pending.reject();
  }

  private diagnostic(category: AuthDiagnostic): void {
    try {
      this.options.onDiagnostic?.(category);
    } catch {}
  }

  private rejectPending(auth: AuthProcess): void {
    for (const pending of auth.pending.values()) pending.reject();
    auth.pending.clear();
  }
}
