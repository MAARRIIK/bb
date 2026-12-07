import { rmSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { createPluginProcessTempDir } from "@bb/process-utils";
import { readBoundedLines } from "./bridge-kit/bounded-line-reader.js";
import {
  createRecordingLineSplitter,
  getBridgeRecorder,
  internal_DO_NOT_USE_recordProviderAuthMetadata,
} from "./bridge-kit/bridge-recorder.js";
import {
  PROVIDER_BRIDGE_EXPORT_NAME,
  parseProviderBridgeEntry,
  type ProviderBridgeEntry,
} from "./bridge-kit/provider-bridge-entry.js";

import { providerProfileSignInAdmissionSchema } from "./profile-sign-in.js";

import {
  isAuthBridgeRequestMethod,
  isIssuedAuthRequestId,
  lockProviderAuthMetadataOnly,
  lockProviderExecutionWorker,
  parseProviderAuthHost,
  type ProviderAuthHost,
  parseAuthObject,
} from "./bridge-kit/provider-auth-privacy.js";

export async function runProviderBridgeWorker(): Promise<void> {
  lockProviderExecutionWorker();
  await runWorker(false);
}

export async function runProviderAuthBridgeWorker(): Promise<void> {
  lockProviderAuthMetadataOnly();
  const stderrWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((...args: unknown[]): boolean => {
    internal_DO_NOT_USE_recordProviderAuthMetadata({
      direction: "bridge→runtime",
      category: "stderr",
    });
    const callback = args.find((arg) => typeof arg === "function");
    if (typeof callback === "function") queueMicrotask(() => callback());
    return stderrWrite("Provider auth diagnostic: stderr\n");
  }) as typeof process.stderr.write;
  const stop = (): never => {
    stderrWrite("Provider auth diagnostic: failed\n");
    process.exit(1);
  };
  process.on("uncaughtException", stop);
  process.on("unhandledRejection", stop);
  try {
    await runWorker(true);
  } catch {
    stop();
  }
}

function createAuthStartAdmissionGuard(
  host: ProviderAuthHost,
): (value: unknown) => boolean {
  const wallNow = Date.now.bind(Date);
  const monotonicNow = performance.now.bind(performance);
  const initialWall = wallNow();
  const initialMonotonic = monotonicNow();
  let monotonicFloor = initialMonotonic;
  let wallFloor = initialWall;
  let invalid =
    !Number.isSafeInteger(initialWall) ||
    initialWall < 0 ||
    !Number.isFinite(initialMonotonic) ||
    initialMonotonic < 0;
  return (value) => {
    if (invalid) return false;
    const parsed = providerProfileSignInAdmissionSchema.safeParse(value);
    if (
      !parsed.success ||
      parsed.data.hostId !== host.hostId ||
      parsed.data.hostSessionId !== host.hostSessionId
    )
      return false;
    const wall = wallNow();
    const monotonic = monotonicNow();
    const effectiveWall = Math.max(
      wall,
      Math.ceil(initialWall + monotonic - initialMonotonic),
      wallFloor,
    );
    if (
      !Number.isSafeInteger(wall) ||
      wall < 0 ||
      !Number.isFinite(monotonic) ||
      monotonic < monotonicFloor ||
      !Number.isSafeInteger(effectiveWall)
    ) {
      invalid = true;
      return false;
    }
    monotonicFloor = monotonic;
    wallFloor = effectiveWall;
    if (
      !Number.isSafeInteger(parsed.data.deadlineAt) ||
      parsed.data.deadlineAt <= effectiveWall
    )
      return false;
    return true;
  };
}

function callAuthHook(hook: (() => void) | undefined): void {
  if (hook === undefined) return;
  try {
    void Promise.resolve(hook()).catch(() => process.exit(1));
  } catch {
    process.exit(1);
  }
}

function installAuthTransport(): {
  admit(id: number, method: string): boolean;
  reject(id: number): void;
} {
  const pending = new Map<number, string>();
  const stdoutWrite = process.stdout.write.bind(process.stdout);
  const emitError = (id: number): void => {
    pending.delete(id);
    internal_DO_NOT_USE_recordProviderAuthMetadata({
      direction: "bridge→runtime",
      category: "response",
    });
    stdoutWrite(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: "Provider auth request rejected" },
      }) + "\n",
    );
  };
  const splitter = createRecordingLineSplitter((line) => {
    const frame = parseAuthObject(line);
    if (
      frame === null ||
      frame.jsonrpc !== "2.0" ||
      frame.method !== undefined ||
      !isIssuedAuthRequestId(frame.id) ||
      !pending.has(frame.id)
    ) {
      internal_DO_NOT_USE_recordProviderAuthMetadata({
        direction: "bridge→runtime",
        category: "unknown",
      });
      return;
    }
    const id = frame.id;
    pending.delete(id);
    internal_DO_NOT_USE_recordProviderAuthMetadata({
      direction: "bridge→runtime",
      category: "response",
    });
    if (frame.error !== undefined) {
      emitError(id);
      return;
    }
    if (!Object.hasOwn(frame, "result")) {
      emitError(id);
      return;
    }
    stdoutWrite(
      JSON.stringify({ jsonrpc: "2.0", id, result: frame.result }) + "\n",
    );
  });
  process.stdout.write = ((
    chunk: string | Uint8Array,
    ...args: unknown[]
  ): boolean => {
    splitter.push(chunk);
    const callback = args.find((arg) => typeof arg === "function");
    if (typeof callback === "function") queueMicrotask(() => callback());
    return true;
  }) as typeof process.stdout.write;
  return {
    admit: (id, method) => {
      if (pending.has(id)) return false;
      if (
        pending.size >= 256 &&
        (method !== "provider/account/profiles/sign-in/cancel" ||
          [...pending.values()].includes(method))
      )
        return false;
      pending.set(id, method);
      return true;
    },
    reject: emitError,
  };
}

async function runWorker(auth: boolean): Promise<void> {
  const argv = process.argv.slice(2);
  const [bridgeModulePath, pluginId, dataDir, authScope] = argv;

  function fail(message: string): never {
    process.stderr.write(`${auth ? "Provider auth worker failed" : message}\n`);
    process.exit(1);
  }

  if (
    bridgeModulePath === undefined ||
    !isAbsolute(bridgeModulePath) ||
    pluginId === undefined ||
    pluginId === "" ||
    dataDir === undefined ||
    !isAbsolute(dataDir)
  ) {
    fail(
      "provider bridge bootstrap usage: <bridgeModulePath> <pluginId> <pluginDataDir> (absolute paths)",
    );
  }

  let authHost: ProviderAuthHost | null = null;
  if (auth) {
    if (argv.length !== 4 || authScope === undefined)
      fail("Provider auth context missing");
    let value: unknown;
    try {
      value = JSON.parse(authScope);
    } catch {
      fail("Provider auth context invalid");
    }
    authHost = parseProviderAuthHost(value);
    if (authHost === null) fail("Provider auth context invalid");
  }

  const authStartAdmissionGuard =
    authHost === null ? null : createAuthStartAdmissionGuard(authHost);
  const authTransport = auth ? installAuthTransport() : null;

  const tempDir = await createPluginProcessTempDir({
    pluginId,
    prefix: "bb-provider-bridge",
  });

  let removedTempDir = false;
  function removeTempDir(): void {
    if (removedTempDir) return;
    removedTempDir = true;
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
  process.once("exit", removeTempDir);

  const recorder = getBridgeRecorder();
  if (auth && recorder !== null) process.once("exit", () => recorder.close());
  if (!auth) {
    if (recorder !== null) {
      const originalStdoutWrite = process.stdout.write.bind(process.stdout);
      const outbound = createRecordingLineSplitter((line) =>
        recorder.recordRuntimeLine("bridge→runtime", line),
      );
      process.stdout.write = ((
        chunk: string | Uint8Array,
        ...rest: unknown[]
      ): boolean => {
        outbound.push(chunk);
        return (originalStdoutWrite as (...args: unknown[]) => boolean)(
          chunk,
          ...rest,
        );
      }) as typeof process.stdout.write;
      process.once("exit", () => recorder.close());
    }
  }

  let entry: ProviderBridgeEntry;
  try {
    const imported: unknown = await import(
      pathToFileURL(bridgeModulePath).href
    );
    const parsed = parseProviderBridgeEntry(
      typeof imported === "object" && imported !== null
        ? Reflect.get(imported, PROVIDER_BRIDGE_EXPORT_NAME)
        : undefined,
    );
    if (parsed.entry === null) {
      fail(
        `plugin "${pluginId}" cannot run as a provider bridge: its host artifact ${parsed.problem} (${bridgeModulePath})`,
      );
    }
    entry = parsed.entry;
  } catch (error) {
    removeTempDir();
    fail(
      `plugin "${pluginId}" failed to load its provider bridge: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    const context = {
      pluginId,
      dataDir,
      tempDir,
      ...(authHost === null ? {} : { internal_DO_NOT_USE_authHost: authHost }),
    };
    const started = entry.start?.(auth ? Object.freeze(context) : context);
    if (auth)
      void Promise.resolve(started).catch(() => fail("auth startup failed"));
  } catch (error) {
    if (auth) fail("auth startup failed");
    throw error;
  }

  if (entry.onSigterm) {
    process.once(
      "SIGTERM",
      auth ? () => callAuthHook(entry.onSigterm) : entry.onSigterm,
    );
  }
  if (entry.onSigint) {
    process.once(
      "SIGINT",
      auth ? () => callAuthHook(entry.onSigint) : entry.onSigint,
    );
  }

  readBoundedLines({
    input: process.stdin,
    onLine:
      authTransport === null
        ? recorder === null
          ? entry.handleLine
          : (line) => {
              recorder.recordRuntimeLine("runtime→bridge", line);
              entry.handleLine(line);
            }
        : (line) => {
            const frame = parseAuthObject(line);
            if (
              frame === null ||
              frame.jsonrpc !== "2.0" ||
              !isIssuedAuthRequestId(frame.id) ||
              !isAuthBridgeRequestMethod(frame.method)
            ) {
              internal_DO_NOT_USE_recordProviderAuthMetadata({
                direction: "runtime→bridge",
                category: "unknown",
              });
              if (frame !== null && isIssuedAuthRequestId(frame.id))
                authTransport.reject(frame.id);
              return;
            }
            if (!authTransport.admit(frame.id, frame.method)) return;
            internal_DO_NOT_USE_recordProviderAuthMetadata({
              direction: "runtime→bridge",
              category: "request",
              method: frame.method,
            });
            try {
              if (
                frame.method === "provider/account/profiles/sign-in/start" &&
                (authStartAdmissionGuard === null ||
                  !authStartAdmissionGuard(frame.params))
              ) {
                authTransport.reject(frame.id);
                return;
              }
              entry.handleLine(line);
            } catch {
              authTransport.reject(frame.id);
            }
          },
    onOverflow: (bytes) => {
      process.stderr.write(
        `Discarded an oversized JSON-RPC line from the runtime (${bytes} bytes).\n`,
      );
    },
    onClose: () => {
      removeTempDir();
      if (auth) callAuthHook(entry.onClose);
      else entry.onClose?.();
    },
  });
}
