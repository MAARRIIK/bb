import { quotaNativeAnswerSchema } from "@bb/domain";
import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  normalizeProviderThreadNameEvent,
  providerAccountBindingSnapshotSchema,
  providerCurrentAccountIdentitySchema,
  providerAccountProfileIdSchema,
  toProviderExternalThreadName,
} from "@bb/domain";
import type {
  DynamicTool,
  ProviderAccountBindingSnapshot,
  ProviderAccountProfileSelector,
  ProviderCurrentAccountIdentity,
  InstructionMode,
  ProviderSessionSource,
  ThreadEvent,
} from "@bb/domain";
import type { AdapterCommand } from "./provider-adapter.js";
import {
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  commandListResultSchema,
  assertProviderAccountProfileIdentity,
  resolveProviderAccountProfileSelector,
  providerAccountProfilesListResultSchema,
  providerAccountProfilesCreateResultSchema,
  providerAccountProfilesRevokeResultSchema,
  providerHealthResultSchema,
  providerInstallationRunResultSchema,
  providerInstallationStatusSchema,
  providerUsageResultSchema,
  requestCancelledNotificationSchema,
  ThreadEventGrammar,
  threadIdentityResultSchema,
} from "@bb/provider-bridge-protocol";
import {
  JsonRpcRequestTimeoutError,
  JsonRpcResponseError,
  getJsonRpcStringParam,
  ignoredJsonRpcResultSchema,
  parseJsonRpcLine,
  sendJsonRpcError,
  sendJsonRpcRequest,
  settleJsonRpcResponse,
} from "@bb/provider-bridge-protocol/bridge-kit";
import type {
  JsonRpcObject,
  ProviderCommandPlan,
  ProviderRequestCommandPlan,
  SendJsonRpcRequestArgs,
} from "@bb/provider-bridge-protocol/bridge-kit";
import {
  assertProviderSupportsExecutionOptions,
  toProviderExecutionContext,
} from "./execution-options.js";
import {
  handleRuntimeProviderRequest,
  RuntimeProviderRequests,
  type ResolveRuntimeProviderRequestThreadIdArgs,
  type RuntimeProviderRequestKind,
} from "./runtime-provider-requests.js";
import {
  RuntimeProviderProcessManager,
  hasChildProcessExited,
  type RuntimeProviderProcess,
} from "./runtime-provider-process.js";
import {
  RuntimeThreadIdentityRegistry,
  stampThreadEventScope,
} from "./runtime-thread-identity.js";
import { RuntimeThreadGoalState } from "./runtime-thread-goal-state.js";
import { RuntimeBackgroundWorkState } from "./runtime-background-work-state.js";
import { RuntimeTurnState } from "./runtime-turn-state.js";
import type {
  AgentRuntimeProviderSession,
  AgentRuntimeContributedEnvEntry,
  AgentRuntime,
  AgentRuntimeProviderRecoveryHint,
  AgentRuntimeBridgeLaunch,
  AgentRuntimeExecutionOptions,
  AgentRuntimeOptions,
  AgentRuntimeSkillRoot,
  ReapedIdleProviderSession,
  RunTurnResult,
} from "./types.js";
import {
  resolveContributedEnvironment,
  resolveThreadEnvironment,
  type DroppedThreadEnvironmentContribution,
  type ResolvedThreadEnvironmentEntry,
} from "./thread-shell-environment.js";
import { bridgeLaunchProcessKey } from "./bridge-launch-process-key.js";

interface RecordThreadExecutionOptionsArgs {
  options: AgentRuntimeExecutionOptions;
  threadId: string;
}

interface RestartThreadBridgeArgs {
  instructions: string | undefined;
  options: AgentRuntimeExecutionOptions;
  threadId: string;
}

interface RunThreadOperationArgs<TResult> {
  threadId: string;
  work: () => Promise<TResult>;
}

interface PreparedThreadRewind {
  state: "prepared";
  accountBinding: ProviderAccountBindingSnapshot | null;
  cwd: string;
  cleanupPromise: Promise<void> | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  processKey: string;
  providerId: string;
  providerState: RuntimeProviderProcess["identity"];
  providerThreadId: string;
  stagingThreadId: string;
  threadId: string;
}

interface PreparingThreadRewind {
  state: "preparing";
  promise: Promise<{ providerThreadId: string }>;
}

type StagedThreadRewind = PreparingThreadRewind | PreparedThreadRewind;

interface ReapIdleProviderSessionCandidate {
  idleSinceMs: number;
  providerThreadId: string;
  threadId: string;
  runtimeConfig: ThreadRuntimeConfig;
}

interface FindReapableIdleProviderSessionArgs {
  idleForMs: number;
  nowMs: number;
  threadId: string;
}

interface ResolveProviderProcessKeyArgs {
  providerSessionId?: string | null;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  providerId: string;
}

interface ArchiveOrUnarchiveThreadArgs {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  cwd?: string;
  bridgeLaunch?: AgentRuntimeBridgeLaunch;
  commandType: "thread/archive" | "thread/unarchive";
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

interface RequestRecoveryArgs {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  cwd?: string;
  bridgeLaunch?: AgentRuntimeBridgeLaunch;
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

export class CompetingTurnError extends Error {
  constructor(threadId: string) {
    super(
      `Refusing to start a competing turn for thread "${threadId}" while another turn is active or starting`,
    );
    this.name = "CompetingTurnError";
  }
}

export class AgentRuntimeRecoveryError extends Error {
  readonly code: "auth_required" | "rate_limited";
  readonly recovery: AgentRuntimeProviderRecoveryHint;

  constructor(args: {
    code: "auth_required" | "rate_limited";
    message: string;
    recovery: AgentRuntimeProviderRecoveryHint;
    cause: unknown;
  }) {
    super(args.message, { cause: args.cause });
    this.name = "AgentRuntimeRecoveryError";
    this.code = args.code;
    this.recovery = args.recovery;
  }
}

const DEFAULT_RATE_LIMITED_RETRY_DELAYS_MS = [2_000, 8_000] as const;

interface ResolveProviderRequestThreadIdArgs extends ResolveRuntimeProviderRequestThreadIdArgs {
  proc: ProviderProcess;
}

interface ResolveThreadStoragePathArgs {
  options: AgentRuntimeOptions;
  threadId: string;
}

const providerThreadStopResultSchema = z
  .object({
    providerCheckpointId: z.string().min(1).nullable().optional(),
  })
  .passthrough();

function defaultBridgeNodeEnv(): Record<string, string> | undefined {
  if (process.versions.electron === undefined) {
    return undefined;
  }
  return { ELECTRON_RUN_AS_NODE: "1" };
}

type ProviderProcess = RuntimeProviderProcess;

const threadGoalClearResultSchema = z.object({ cleared: z.boolean() }).strict();
const THREAD_GOAL_CLEAR_EVENT_TIMEOUT_MS = 5_000;
const PREPARED_THREAD_REWIND_TTL_MS = 5 * 60_000;
const PREPARED_THREAD_REWIND_RETRY_MS = 30_000;

interface ThreadRuntimeConfig {
  readonly accountBinding?: ProviderAccountBindingSnapshot | null;
  bridgeThreadId: string;
  providerSessionId: string | null;
  additionalWorkspaceWriteRoots: readonly string[];
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots: readonly AgentRuntimeSkillRoot[];
  contributedEnv: readonly AgentRuntimeContributedEnvEntry[];
  dynamicTools?: DynamicTool[];
  environmentId: string;
  instructionMode: InstructionMode;
  instructions?: string;
  envVars: Record<string, string>;
  options: AgentRuntimeExecutionOptions;
  processKey: string;
  projectId?: string;
  providerId: string;
  sessionRestorable: boolean;
}

type PrepareProviderSessionArgs = Parameters<
  AgentRuntime["prepareProviderSession"]
>[0];
type ProviderSessionTargetArgs = Parameters<
  AgentRuntime["adoptProviderSession"]
>[0];

interface HostedSessionSnapshot {
  session: AgentRuntimeProviderSession;
  config: ThreadRuntimeConfig;
  providerState: RuntimeProviderProcess["identity"];
}

interface PreparedSessionEvents {
  snapshots: Map<string, ThreadEvent>;
  error: Error | null;
}

interface PreparedProviderSessionState {
  phase: "prepared" | "adopted" | "discarding";
  target: HostedSessionSnapshot;
  previous: HostedSessionSnapshot | null;
}

interface ProviderSessionLease {
  args: PrepareProviderSessionArgs;
  stagingThreadId: string;
  retiredThreadId: string;
  ready: Promise<PreparedProviderSessionState>;
  controls: Promise<void>;
}

interface RuntimeParsedMessageArgs {
  parsed: JsonRpcObject;
  proc: ProviderProcess;
}

interface EmitTranslatedEventsArgs {
  events: ThreadEvent[];
  proc: ProviderProcess;
  sourceThreadId?: string;
}

interface RequireProviderRequestPlanArgs {
  commandType: AdapterCommand["type"];
  plan: ProviderCommandPlan;
  providerId: string;
}

const DEFAULT_THREAD_CREATION_REQUEST_TIMEOUT_MS = 2 * 60_000;
const FAILED_CONSTRUCTION_RELEASE_TIMEOUT_MS = 5_000;

async function delay(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function resolveThreadStoragePath(
  args: ResolveThreadStoragePathArgs,
): string | undefined {
  const rootPath = args.options.threadStorageRootPath;
  if (!rootPath) {
    return undefined;
  }
  return path.join(rootPath, args.threadId);
}

export function createAgentRuntime(options: AgentRuntimeOptions): AgentRuntime {
  const skillRoots = options.skillRoots ?? [];
  const onInteractiveRequest = options.onInteractiveRequest;
  for (const skillRoot of skillRoots) {
    if (!path.isAbsolute(skillRoot.path)) {
      throw new Error(
        `Agent runtime skill root "${skillRoot.id}" must use an absolute path: ${skillRoot.path}`,
      );
    }
  }
  let nextRequestId = 1;
  const threadIdentityRegistry = new RuntimeThreadIdentityRegistry();
  type IdentityCommand = {
    identityRequestId: string | undefined;
    providerState: ProviderProcess["identity"];
    config: ThreadRuntimeConfig;
    rpcSettled: boolean;
    allowMigration: boolean;
  };
  const identityCommands = new Map<string, IdentityCommand>();

  function discardIdentityCommand(
    threadId: string,
    command: IdentityCommand | undefined,
  ): void {
    if (command !== undefined && identityCommands.get(threadId) === command)
      identityCommands.delete(threadId);
  }
  function settleIdentityCommandRpc(
    threadId: string,
    command: IdentityCommand | undefined,
  ): void {
    if (command !== undefined && identityCommands.get(threadId) === command)
      command.rpcSettled = true;
  }
  function identityCommandIsCurrent(
    threadId: string,
    command: IdentityCommand,
    providerState: ProviderProcess["identity"],
  ): boolean {
    return (
      identityCommands.get(threadId) === command &&
      command.providerState === providerState &&
      threadRuntimeConfigs.get(threadId) === command.config
    );
  }
  function requireCurrentTurnCommand(
    threadId: string,
    config: ThreadRuntimeConfig,
    providerState: ProviderProcess["identity"],
    command: IdentityCommand,
  ): void {
    if (
      threadRuntimeConfigs.get(threadId) !== config ||
      !providerState.threadIds.has(threadId) ||
      !identityCommandIsCurrent(threadId, command, providerState)
    )
      throw new CompetingTurnError(threadId);
  }
  const threadRuntimeConfigs = new Map<string, ThreadRuntimeConfig>();
  const rateLimitedRetryDelaysMs =
    options.rateLimitRetry?.delaysMs ?? DEFAULT_RATE_LIMITED_RETRY_DELAYS_MS;
  const threadCreationRequestTimeoutMs =
    options.threadCreation?.requestTimeoutMs ??
    DEFAULT_THREAD_CREATION_REQUEST_TIMEOUT_MS;
  const threadsAwaitingBridgeRestart = new Map<
    string,
    AgentRuntimeProviderRecoveryHint
  >();
  const threadsRetryingBridgeRestartOnIdle = new Set<string>();
  const idleProviderSessionSinceMsByThreadId = new Map<string, number>();
  const pendingTurnStarts = new Map<
    string,
    {
      clientRequestId: string;
      source: ProviderSessionSource;
      sinceMs: number;
      watchdogFired: boolean;
    }
  >();
  const turnStartWatchdogThresholdMs =
    options.turnStartWatchdog?.thresholdMs ?? 120_000;
  const turnStartWatchdogTimer = setInterval(() => {
    const nowMs = Date.now();
    for (const [threadId, entry] of pendingTurnStarts) {
      if (
        entry.watchdogFired ||
        nowMs - entry.sinceMs < turnStartWatchdogThresholdMs
      ) {
        continue;
      }
      entry.watchdogFired = true;
      emitRuntimeEvent(
        {
          type: "system/error",
          threadId,
          scope: { kind: "thread" },
          code: "provider_turn_start_timeout",
          message: `The provider accepted a turn but did not start it within ${Math.round(turnStartWatchdogThresholdMs / 1000)}s. The request may be stalled; stopping the thread interrupts it.`,
        },
        entry.source,
      );
    }
  }, options.turnStartWatchdog?.intervalMs ?? 15_000);
  turnStartWatchdogTimer.unref?.();
  const threadOperationCounts = new Map<string, number>();
  const stagedThreadRewinds = new Map<string, StagedThreadRewind>();
  const suppressedThreadEventIds = new Set<string>();
  const providerSessionLeases = new Map<string, ProviderSessionLease>();
  const providerSessionPins = new Set<string>();
  const preparedSessionEvents = new Map<string, PreparedSessionEvents>();
  const threadGoalState = new RuntimeThreadGoalState();
  const turnState = new RuntimeTurnState();
  const toolCalls = new RuntimeProviderRequests();
  const interactiveRequests = new RuntimeProviderRequests();
  const backgroundWorkState = new RuntimeBackgroundWorkState();
  const threadEventGrammar = new ThreadEventGrammar();
  const bridgeNodeEnv = options.hostId
    ? { ...defaultBridgeNodeEnv(), BB_BRIDGE_HOST_ID: options.hostId }
    : defaultBridgeNodeEnv();

  const providerProcesses = new RuntimeProviderProcessManager({
    bridgeBundleDir: options.bridgeBundleDir,
    ...(bridgeNodeEnv !== undefined ? { bridgeNodeEnv } : {}),
    bridgeNodeExecutablePath: process.execPath,
    captureThreadExitState: (threadId) => ({
      activeTurnId: turnState.getActiveTurnId(threadId),
      pendingTurnStart: pendingTurnStarts.has(threadId),
      providerThreadId:
        threadIdentityRegistry.getProviderThreadId(threadId) ?? null,
      threadId,
    }),
    createProviderIdentityState: (providerId, providerSessionId) =>
      threadIdentityRegistry.createProviderState({
        providerId,
        providerSessionId,
      }),
    env: options.env,
    getNextRequestId: () => nextRequestId++,
    handleDeferredEvents: (args) => {
      if (
        suppressedThreadEventIds.has(args.sourceThreadId) &&
        !preparedSessionEvents.has(args.sourceThreadId)
      ) {
        return;
      }
      emitTranslatedEvents({
        events: args.events,
        proc: args.providerProcess,
        sourceThreadId: args.sourceThreadId,
      });
    },
    handleStdoutLine: (args) =>
      handleStdoutLine(args.line, args.providerProcess),
    onProcessExit: (info) =>
      options.onProcessExit?.({
        ...info,
        threads: info.threads.filter(
          (thread) => !preparedSessionEvents.has(thread.threadId),
        ),
      }),
    onProviderThreadDetached: (threadId) => {
      const config = threadRuntimeConfigs.get(threadId);
      toolCalls.cancelThread(threadId);
      threadIdentityRegistry.clearThread(threadId);
      clearThreadRuntimeConfig(threadId);
      turnState.clearThread(threadId);
      const settlements = backgroundWorkState.settleThread(threadId);
      if (!suppressedThreadEventIds.has(threadId) && config !== undefined) {
        for (const event of settlements) {
          emitRuntimeEvent(event, {
            providerId: config.providerId,
            providerSessionId: config.providerSessionId,
          });
        }
      }
      threadEventGrammar.clearThread(threadId);
    },
    onStderr: options.onStderr,
    skillRoots,
    workspacePath: options.workspacePath,
  });

  function resolveProviderProcessKey(
    args: ResolveProviderProcessKeyArgs,
  ): string {
    const roots = args.skillRoots ?? skillRoots;
    for (const root of roots) {
      if (!path.isAbsolute(root.path)) {
        throw new Error(
          `Agent runtime skill root "${root.id}" must use an absolute path: ${root.path}`,
        );
      }
    }
    const catalogKey =
      roots.length === 0
        ? ""
        : `#skills:${createHash("sha256").update(JSON.stringify(roots)).digest("hex")}`;
    const sessionKey =
      args.providerSessionId == null
        ? ""
        : `#session:${createHash("sha256").update(args.providerSessionId).digest("hex")}`;
    return `${args.providerId}#bridge:${bridgeLaunchProcessKey(args.bridgeLaunch)}${catalogKey}${sessionKey}`;
  }

  function requireProviderProcessForThread(threadId: string): ProviderProcess {
    const providerId =
      threadIdentityRegistry.resolveProviderForThread(threadId);
    const config = threadRuntimeConfigs.get(threadId);
    if (config === undefined) {
      throw new Error(
        `Thread "${threadId}" has no live provider session on "${providerId}"`,
      );
    }
    return providerProcesses.requireProviderProcess({
      processKey: config.processKey,
      providerId,
    });
  }

  function buildProviderCommandPlan(
    proc: ProviderProcess,
    command: AdapterCommand,
  ): ProviderCommandPlan {
    if ("threadId" in command) {
      const config = threadRuntimeConfigs.get(command.threadId);
      if (config?.processKey === proc.processKey) {
        return proc.adapter.buildCommandPlan({
          ...command,
          threadId: config.bridgeThreadId,
        });
      }
    }
    return proc.adapter.buildCommandPlan(command);
  }

  async function releaseThreadOnBridgeBestEffort(args: {
    proc: ProviderProcess;
    threadId: string;
  }): Promise<void> {
    if (hasChildProcessExited(args.proc.child)) {
      return;
    }
    const providerThreadId =
      threadIdentityRegistry.getProviderThreadId(args.threadId) ??
      args.threadId;
    const plan = buildProviderCommandPlan(args.proc, {
      type: "thread/stop",
      threadId: args.threadId,
      providerThreadId,
      activeTurnId: null,
    });
    if (plan.kind !== "request") {
      return;
    }
    try {
      await sendCommand({
        proc: args.proc,
        message: plan,
        resultSchema: ignoredJsonRpcResultSchema,
        timeoutMs: FAILED_CONSTRUCTION_RELEASE_TIMEOUT_MS,
      });
    } catch (error) {
      options.onStderr?.(
        `Best-effort release of thread "${args.threadId}" after a failed session construction did not complete: ${error instanceof Error ? error.message : String(error)}`,
        args.threadId,
      );
    }
  }

  async function releaseIdleProviderProcess(
    proc: ProviderProcess,
  ): Promise<void> {
    if (proc.identity.threadIds.size > 0) {
      return;
    }
    await providerProcesses.shutdownProvider({
      processKey: proc.processKey,
      providerId: proc.providerId,
    });
  }

  async function abandonFailedSessionConstruction(args: {
    proc: ProviderProcess;
    threadId: string;
  }): Promise<void> {
    await releaseThreadOnBridgeBestEffort(args);
    forgetThreadRuntimeStateForProviderState(args.proc.identity, args.threadId);
    try {
      await releaseIdleProviderProcess(args.proc);
    } catch (shutdownError) {
      options.onStderr?.(
        `Failed to retire the provider after thread "${args.threadId}" session construction failed: ${shutdownError instanceof Error ? shutdownError.message : String(shutdownError)}`,
      );
    }
  }

  async function sendCommand<TResult>(args: {
    proc: ProviderProcess;
    message: SendJsonRpcRequestArgs<TResult>["message"];
    resultSchema: SendJsonRpcRequestArgs<TResult>["resultSchema"];
    timeoutMs?: number;
    afterTimeout?: SendJsonRpcRequestArgs<TResult>["afterTimeout"];
    recovery?: RequestRecoveryArgs;
  }): Promise<TResult> {
    return sendRequestWithRecovery({
      allowUnarchive: true,
      proc: args.proc,
      recovery: args.recovery,
      request: {
        child: args.proc.child,
        getNextId: () => nextRequestId++,
        message: args.message,
        pending: args.proc.pending,
        resultSchema: args.resultSchema,
        ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
        ...(args.afterTimeout !== undefined
          ? { afterTimeout: args.afterTimeout }
          : {}),
      },
    });
  }

  interface RequestRecoveryPolicy<TResult> {
    allowUnarchive: boolean;
    proc: ProviderProcess;
    recovery: RequestRecoveryArgs | undefined;
    request: SendJsonRpcRequestArgs<TResult>;
  }

  async function sendRequestWithRecovery<TResult>(
    args: RequestRecoveryPolicy<TResult>,
  ): Promise<TResult> {
    try {
      return await sendJsonRpcRequest({
        ...args.request,
        child: args.proc.child,
        pending: args.proc.pending,
      });
    } catch (error) {
      const hint = rejectionHint(error, {
        providerId: args.proc.providerId,
        ...(args.recovery === undefined
          ? {}
          : { threadId: args.recovery.threadId }),
      });
      if (hint === null) {
        throw error;
      }
      return await actOnRejection({ ...args, error, hint });
    }
  }

  async function actOnRejection<TResult>(
    args: RequestRecoveryPolicy<TResult> & {
      error: unknown;
      hint: AgentRuntimeProviderRecoveryHint;
    },
  ): Promise<TResult> {
    const { error, hint, recovery } = args;
    switch (hint.kind) {
      case "sessionArchived":
        if (recovery !== undefined && hint.retryable && args.allowUnarchive) {
          return await unarchiveAndRetryRequest({
            error,
            proc: args.proc,
            recovery,
            request: args.request,
          });
        }
        throw error;
      case "rateLimited":
        if (recovery !== undefined && hint.retryable) {
          return await retryRateLimitedRequest({
            allowUnarchive: args.allowUnarchive,
            error,
            hint,
            proc: args.proc,
            recovery,
            request: args.request,
          });
        }
        handleRecoveryHint({ hint, proc: args.proc, source: "rejection" });
        throw toRecoveryError({ cause: error, code: "rate_limited", hint });
      case "authRequired":
        handleRecoveryHint({ hint, proc: args.proc, source: "rejection" });
        throw toRecoveryError({ cause: error, code: "auth_required", hint });
      case "restartRecommended":
        handleRecoveryHint({ hint, proc: args.proc, source: "rejection" });
        throw error;
      case "staleTurn":
        throw error;
    }
  }

  function rejectionHint(
    error: unknown,
    scope: { providerId: string; threadId?: string },
  ): AgentRuntimeProviderRecoveryHint | null {
    if (!(error instanceof JsonRpcResponseError) || error.recovery === null) {
      return null;
    }
    return { ...scope, ...error.recovery };
  }

  function toRecoveryError(args: {
    cause: unknown;
    code: AgentRuntimeRecoveryError["code"];
    hint: AgentRuntimeProviderRecoveryHint;
  }): AgentRuntimeRecoveryError {
    return new AgentRuntimeRecoveryError({
      cause: args.cause,
      code: args.code,
      message: args.hint.message,
      recovery: args.hint,
    });
  }

  interface RetryableRequestArgs<TResult> {
    error: unknown;
    proc: ProviderProcess;
    recovery: RequestRecoveryArgs;
    request: SendJsonRpcRequestArgs<TResult>;
  }

  async function unarchiveAndRetryRequest<TResult>(
    args: RetryableRequestArgs<TResult>,
  ): Promise<TResult> {
    const { error, recovery } = args;
    options.onStderr?.(
      `Session "${recovery.providerThreadId}" is archived; unarchiving before retrying thread "${recovery.threadId}".`,
    );
    let retryProc: ProviderProcess;
    try {
      await archiveOrUnarchiveThread({
        commandType: "thread/unarchive",
        ...recovery,
      });
      retryProc = providerProcesses.requireProviderProcess({
        processKey: args.proc.processKey,
        providerId: args.proc.providerId,
      });
    } catch (recoveryError) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(message, { cause: recoveryError });
    }

    return sendRequestWithRecovery({
      allowUnarchive: false,
      proc: retryProc,
      recovery,
      request: args.request,
    });
  }

  async function retryRateLimitedRequest<TResult>(
    args: RetryableRequestArgs<TResult> & {
      allowUnarchive: boolean;
      hint: AgentRuntimeProviderRecoveryHint;
    },
  ): Promise<TResult> {
    let lastError = args.error;
    let lastHint = args.hint;
    for (const retryDelayMs of rateLimitedRetryDelaysMs) {
      options.onStderr?.(
        `Provider "${args.recovery.providerId}" is rate limited; retrying thread "${args.recovery.threadId}" in ${retryDelayMs}ms.`,
      );
      await delay(retryDelayMs);
      const proc = providerProcesses.requireProviderProcess({
        processKey: args.proc.processKey,
        providerId: args.proc.providerId,
      });
      try {
        return await sendJsonRpcRequest({
          ...args.request,
          child: proc.child,
          pending: proc.pending,
        });
      } catch (retryError) {
        const nextHint = rejectionHint(retryError, {
          providerId: args.recovery.providerId,
          threadId: args.recovery.threadId,
        });
        if (nextHint === null) {
          throw retryError;
        }
        if (!(nextHint.kind === "rateLimited" && nextHint.retryable)) {
          return await actOnRejection({
            allowUnarchive: args.allowUnarchive,
            error: retryError,
            hint: nextHint,
            proc,
            recovery: args.recovery,
            request: args.request,
          });
        }
        lastError = retryError;
        lastHint = nextHint;
      }
    }
    handleRecoveryHint({
      hint: lastHint,
      proc: args.proc,
      source: "rejection",
    });
    throw toRecoveryError({
      cause: lastError,
      code: "rate_limited",
      hint: lastHint,
    });
  }

  function resolveBbThreadIdForProcess(
    proc: ProviderProcess,
    providerThreadId: string | undefined,
  ): string | undefined {
    return threadIdentityRegistry.resolveBbThreadIdForProviderThread({
      providerState: proc.identity,
      providerThreadId,
    });
  }

  function formatProviderRequestKindForSentence(
    requestKind: RuntimeProviderRequestKind,
  ): string {
    return requestKind === "tool call" ? "Tool call" : "Interactive request";
  }

  function resolveProviderRequestThreadId(
    args: ResolveProviderRequestThreadIdArgs,
  ): string | null {
    const resolvedThreadId = resolveBbThreadIdForProcess(
      args.proc,
      args.providerThreadId,
    );
    if (!resolvedThreadId) {
      sendJsonRpcError({
        child: args.proc.child,
        id: args.parsedId,
        message: `Unable to resolve BB thread id for ${args.requestKind} on provider thread "${args.providerThreadId}"`,
      });
      return null;
    }
    if (
      args.threadIdHint &&
      args.threadIdHint !== resolvedThreadId &&
      args.threadIdHint !==
        threadRuntimeConfigs.get(resolvedThreadId)?.bridgeThreadId
    ) {
      sendJsonRpcError({
        child: args.proc.child,
        id: args.parsedId,
        message: `${formatProviderRequestKindForSentence(args.requestKind)} thread hint "${args.threadIdHint}" did not match resolved BB thread "${resolvedThreadId}" for provider thread "${args.providerThreadId}"`,
      });
      return null;
    }

    return resolvedThreadId;
  }

  function requireProviderRequestPlan(
    args: RequireProviderRequestPlanArgs,
  ): ProviderRequestCommandPlan {
    if (args.plan.kind === "request") {
      return args.plan;
    }
    throw new Error(
      `Adapter "${args.providerId}" returned no provider request for ${args.commandType}: ${args.plan.reason}`,
    );
  }

  function requireAccountIdentityReceipt(
    binding: ProviderAccountBindingSnapshot | null,
    result: unknown,
  ): ProviderCurrentAccountIdentity | null {
    if (binding === null) return null;
    const { accountIdentity = null } = z
      .object({
        accountIdentity: providerCurrentAccountIdentitySchema
          .nullable()
          .optional(),
      })
      .parse(result);
    if (
      binding !== null &&
      !isDeepStrictEqual(accountIdentity, binding.identity)
    )
      throw new Error(
        "The provider account receipt does not match the accepted binding",
      );
    return accountIdentity;
  }

  async function runProviderAccountProfilesCommand<T>(
    args: { providerId: string; bridgeLaunch: AgentRuntimeBridgeLaunch },
    command: Extract<
      AdapterCommand,
      {
        type:
          | "provider/account/profiles/list"
          | "provider/account/profiles/create"
          | "provider/account/profiles/revoke";
      }
    >,
    resultSchema: z.ZodType<T>,
  ): Promise<T> {
    await runtime.ensureProvider(args);
    const proc = providerProcesses.requireProviderProcess({
      processKey: resolveProviderProcessKey(args),
      providerId: args.providerId,
    });
    return sendCommand({
      proc,
      message: requireProviderRequestPlan({
        commandType: command.type,
        plan: buildProviderCommandPlan(proc, command),
        providerId: args.providerId,
      }),
      resultSchema,
    });
  }

  function assertRuntimeAccountProfile(
    accountBinding: ProviderAccountBindingSnapshot | null,
    accountProfile: ProviderAccountProfileSelector | undefined,
    executionOptions: AgentRuntimeExecutionOptions,
  ): void {
    if (
      "accountProfile" in executionOptions ||
      "accountBinding" in executionOptions
    )
      throw new Error(
        "Account selectors must be supplied through the accepted runtime arguments",
      );
    const selected = resolveProviderAccountProfileSelector({
      accountBinding,
      accountProfile,
    });
    if (selected.kind === "registered" && accountBinding === null)
      throw new Error(
        "Registered account profiles require an accepted account binding",
      );
  }

  function requireRuntimeAccountBinding(
    threadId: string,
    providerId: string,
    requested: ProviderAccountBindingSnapshot | null,
  ): ProviderAccountBindingSnapshot | null {
    const binding =
      requested === null
        ? null
        : providerAccountBindingSnapshotSchema.parse(requested);
    if (binding !== null && binding.providerId !== providerId)
      throw new Error("Account binding belongs to another provider");
    const current = threadRuntimeConfigs.get(threadId);
    if (
      current !== undefined &&
      !isDeepStrictEqual(current.accountBinding ?? null, binding)
    )
      throw new Error(
        "A live provider session cannot change its account binding",
      );
    return binding;
  }

  function setThreadRuntimeConfig(
    threadId: string,
    config: ThreadRuntimeConfig,
  ): void {
    const accountBinding = requireRuntimeAccountBinding(
      threadId,
      config.providerId,
      config.accountBinding ?? null,
    );
    threadRuntimeConfigs.set(threadId, { ...config, accountBinding });
  }

  function updateSessionRestoreCapability(
    threadId: string,
    sessionRestorable: boolean | undefined,
  ): void {
    if (sessionRestorable === undefined) {
      return;
    }
    const current = threadRuntimeConfigs.get(threadId);
    if (current) {
      threadRuntimeConfigs.set(threadId, { ...current, sessionRestorable });
    }
  }

  function clearThreadRuntimeConfig(threadId: string): void {
    threadsAwaitingBridgeRestart.delete(threadId);
    threadsRetryingBridgeRestartOnIdle.delete(threadId);
    idleProviderSessionSinceMsByThreadId.delete(threadId);
    pendingTurnStarts.delete(threadId);
    threadGoalState.clearThread(threadId);
    threadRuntimeConfigs.delete(threadId);
    identityCommands.delete(threadId);
    threadsRefreshingContext.delete(threadId);
  }

  function beginThreadOperation(threadId: string): void {
    threadOperationCounts.set(
      threadId,
      (threadOperationCounts.get(threadId) ?? 0) + 1,
    );
  }

  function finishThreadOperation(threadId: string): void {
    const current = threadOperationCounts.get(threadId);
    if (current === undefined || current <= 1) {
      threadOperationCounts.delete(threadId);
      resolveTurnWaitersIfSettled(threadId);
      retryBridgeRestartOnIdle(threadId);
      return;
    }
    threadOperationCounts.set(threadId, current - 1);
  }

  function retryBridgeRestartOnIdle(threadId: string): void {
    if (!threadsRetryingBridgeRestartOnIdle.has(threadId)) {
      return;
    }
    queueMicrotask(() => {
      const hint = threadsAwaitingBridgeRestart.get(threadId);
      if (hint === undefined) {
        threadsRetryingBridgeRestartOnIdle.delete(threadId);
        return;
      }
      if (
        threadHasInFlightOperation(threadId) ||
        turnState.getActiveTurnId(threadId) !== null
      ) {
        return;
      }
      threadsRetryingBridgeRestartOnIdle.delete(threadId);
      scheduleBridgeRestart({ hint, threadId, retryOnIdle: true });
    });
  }

  function threadHasInFlightOperation(threadId: string): boolean {
    return threadOperationCounts.has(threadId);
  }

  function threadMayStartTurn(threadId: string): boolean {
    return (
      turnState.getActiveTurnId(threadId) !== null ||
      pendingTurnStarts.has(threadId) ||
      threadHasInFlightOperation(threadId)
    );
  }

  function resolveTurnWaitersIfSettled(threadId: string): void {
    if (!threadMayStartTurn(threadId)) {
      turnState.resolveWaitersWithoutTurn(threadId);
    }
  }

  async function runThreadOperation<TResult>(
    args: RunThreadOperationArgs<TResult>,
  ): Promise<TResult> {
    beginThreadOperation(args.threadId);
    try {
      return await args.work();
    } finally {
      finishThreadOperation(args.threadId);
    }
  }

  function assertThreadCanStartTurn(threadId: string): void {
    if (
      turnState.getActiveTurnId(threadId) !== null ||
      pendingTurnStarts.has(threadId)
    ) {
      throw new CompetingTurnError(threadId);
    }
  }

  function recordProviderThreadIdentity(
    proc: ProviderProcess,
    threadId: string,
    providerThreadId: string,
  ): void {
    threadIdentityRegistry.recordProviderThreadIdentity({
      providerState: proc.identity,
      threadId,
      providerThreadId,
    });
  }

  function recordProviderThreadIdentityReceipt(
    proc: ProviderProcess,
    threadId: string,
    providerThreadId: string,
  ): void {
    recordProviderThreadIdentity(proc, threadId, providerThreadId);
    if (
      threadIdentityRegistry.commitThreadIdentityConstruction({
        providerState: proc.identity,
        threadId,
        providerThreadId,
      })
    )
      emitRuntimeEvent(
        {
          type: "thread/identity",
          threadId,
          providerThreadId,
          scope: { kind: "thread" },
        },
        proc.identity.source,
      );
  }

  function forgetThreadRuntimeStateForProviderState(
    providerState: RuntimeProviderProcess["identity"],
    threadId: string,
  ): void {
    if (!threadIdentityRegistry.forgetThread({ providerState, threadId }))
      return;
    clearThreadRuntimeConfig(threadId);
    turnState.clearThread(threadId);
    backgroundWorkState.clearThread(threadId);
    threadEventGrammar.clearThread(threadId);
  }

  function markProviderSessionNotIdle(threadId: string): void {
    idleProviderSessionSinceMsByThreadId.delete(threadId);
  }

  function markHostedProviderSessionIdle(threadId: string): void {
    if (
      threadIdentityRegistry.getProviderSession(threadId) === null ||
      turnState.getActiveTurnId(threadId) !== null ||
      pendingTurnStarts.has(threadId)
    ) {
      return;
    }
    if (!idleProviderSessionSinceMsByThreadId.has(threadId)) {
      idleProviderSessionSinceMsByThreadId.set(threadId, Date.now());
    }
  }

  function observeProviderSessionIdleState(event: ThreadEvent): void {
    if (event.type === "turn/started") {
      const pendingTurnStart = pendingTurnStarts.get(event.threadId);
      if (pendingTurnStart !== undefined) {
        turnState.noteActiveTurnRequest(
          event.threadId,
          pendingTurnStart.clientRequestId,
        );
      }
      pendingTurnStarts.delete(event.threadId);
      markProviderSessionNotIdle(event.threadId);
      return;
    }

    if (event.type === "turn/completed") {
      pendingTurnStarts.delete(event.threadId);
      markHostedProviderSessionIdle(event.threadId);
      resolveTurnWaitersIfSettled(event.threadId);
      return;
    }

    if (event.type === "provider/error" && event.willRetry !== true) {
      pendingTurnStarts.delete(event.threadId);
      markHostedProviderSessionIdle(event.threadId);
      resolveTurnWaitersIfSettled(event.threadId);
    }
  }

  function findReapableIdleProviderSession(
    args: FindReapableIdleProviderSessionArgs,
  ): ReapIdleProviderSessionCandidate | null {
    if (
      providerSessionPins.has(args.threadId) ||
      threadHasInFlightOperation(args.threadId) ||
      pendingTurnStarts.has(args.threadId) ||
      turnState.getActiveTurnId(args.threadId) !== null
    ) {
      return null;
    }

    const runtimeConfig = threadRuntimeConfigs.get(args.threadId);
    if (!runtimeConfig?.sessionRestorable) {
      return null;
    }

    const providerThreadId = threadIdentityRegistry.getProviderThreadId(
      args.threadId,
    );
    if (!providerThreadId) {
      return null;
    }

    const idleSinceMs = idleProviderSessionSinceMsByThreadId.get(args.threadId);
    if (idleSinceMs === undefined) {
      return null;
    }

    if (args.nowMs - idleSinceMs < args.idleForMs) {
      return null;
    }

    return {
      idleSinceMs,
      providerThreadId,
      runtimeConfig,
      threadId: args.threadId,
    };
  }

  function requireProviderThreadId(threadId: string): string {
    const providerThreadId =
      threadIdentityRegistry.getProviderThreadId(threadId);
    if (!providerThreadId) {
      throw new Error(`No provider thread id available for ${threadId}`);
    }
    return providerThreadId;
  }

  function handleRecoveryHint(args: {
    hint: AgentRuntimeProviderRecoveryHint;
    proc: ProviderProcess;
    source: "rejection" | "unsolicited";
  }): void {
    const { hint } = args;
    options.onProviderRecovery?.(hint);
    if (hint.kind === "restartRecommended" && hint.threadId !== undefined) {
      scheduleBridgeRestart({
        hint,
        retryOnIdle: args.source === "unsolicited",
        threadId: hint.threadId,
      });
    }
  }

  function scheduleBridgeRestart(args: {
    hint: AgentRuntimeProviderRecoveryHint;
    retryOnIdle: boolean;
    threadId: string;
  }): void {
    if (!threadRuntimeConfigs.has(args.threadId)) {
      return;
    }
    threadsAwaitingBridgeRestart.set(args.threadId, args.hint);
    if (turnState.getActiveTurnId(args.threadId) !== null) {
      return;
    }
    if (threadHasInFlightOperation(args.threadId)) {
      if (args.retryOnIdle) {
        threadsRetryingBridgeRestartOnIdle.add(args.threadId);
      }
      return;
    }
    threadsRetryingBridgeRestartOnIdle.delete(args.threadId);
    void runThreadOperation({
      threadId: args.threadId,
      work: async () => {
        const currentConfig = threadRuntimeConfigs.get(args.threadId);
        if (!currentConfig) {
          threadsAwaitingBridgeRestart.delete(args.threadId);
          return;
        }
        await restartThreadBridgeIfRecommended({
          threadId: args.threadId,
          options: currentConfig.options,
          instructions: currentConfig.instructions,
        });
      },
    }).catch((error: unknown) => {
      options.onStderr?.(
        `Bridge restart for thread "${args.threadId}" failed: ${error instanceof Error ? error.message : String(error)}`,
        args.threadId,
      );
    });
  }

  async function restartThreadBridgeIfRecommended(
    args: RestartThreadBridgeArgs,
  ): Promise<void> {
    const hint = threadsAwaitingBridgeRestart.get(args.threadId);
    if (hint === undefined) {
      return;
    }
    const currentConfig = threadRuntimeConfigs.get(args.threadId);
    if (!currentConfig) {
      threadsAwaitingBridgeRestart.delete(args.threadId);
      return;
    }
    if (turnState.getActiveTurnId(args.threadId) !== null) {
      return;
    }
    const proc = providerProcesses.requireProviderProcess({
      processKey: currentConfig.processKey,
      providerId: currentConfig.providerId,
    });
    const hostedThreadIds = [...proc.identity.threadIds].filter(
      (threadId) => threadId !== args.threadId,
    );
    const busyThreadId = hostedThreadIds.find(
      (threadId) =>
        turnState.getActiveTurnId(threadId) !== null ||
        pendingTurnStarts.has(threadId) ||
        threadHasInFlightOperation(threadId) ||
        backgroundWorkState.hasOpenThreadWork(threadId),
    );
    if (busyThreadId !== undefined) {
      options.onStderr?.(
        `Deferring the "${currentConfig.providerId}" bridge restart recommended for thread "${args.threadId}": thread "${busyThreadId}" is mid-turn or has open background work on the same process.`,
        args.threadId,
      );
      return;
    }
    threadsAwaitingBridgeRestart.delete(args.threadId);
    const providerThreadId = requireProviderThreadId(args.threadId);
    const hostedSessions = hostedThreadIds.flatMap((threadId) => {
      const config = threadRuntimeConfigs.get(threadId);
      const hostedProviderThreadId =
        threadIdentityRegistry.getProviderThreadId(threadId);
      return config !== undefined && hostedProviderThreadId !== undefined
        ? [{ config, providerThreadId: hostedProviderThreadId, threadId }]
        : [];
    });
    options.onStderr?.(
      `Restarting the "${currentConfig.providerId}" bridge for thread "${args.threadId}": ${hint.message}`,
      args.threadId,
    );
    await providerProcesses.shutdownProvider({
      processKey: proc.processKey,
      providerId: proc.providerId,
    });
    await resumeThreadFromConfig({
      currentConfig,
      instructions: args.instructions,
      options: args.options,
      providerThreadId,
      threadId: args.threadId,
    });
    for (const hosted of hostedSessions) {
      if (
        threadIdentityRegistry.getProviderSession(hosted.threadId) !== null ||
        threadHasInFlightOperation(hosted.threadId) ||
        pendingTurnStarts.has(hosted.threadId) ||
        turnState.getActiveTurnId(hosted.threadId) !== null
      ) {
        continue;
      }
      try {
        await resumeThreadFromConfig({
          currentConfig: hosted.config,
          instructions: hosted.config.instructions,
          options: hosted.config.options,
          providerThreadId: hosted.providerThreadId,
          threadId: hosted.threadId,
        });
      } catch (error) {
        options.onStderr?.(
          `Failed to resume thread "${hosted.threadId}" after the bridge restart: ${error instanceof Error ? error.message : String(error)}`,
          hosted.threadId,
        );
      }
    }
  }

  type ContextRefresh = {
    config: ThreadRuntimeConfig;
    session: AgentRuntimeProviderSession;
    resumePending: boolean;
  };
  const threadsRefreshingContext = new Map<string, ContextRefresh>();

  function contextRefreshIsCurrent(
    threadId: string,
    refresh: ContextRefresh,
  ): boolean {
    return (
      threadsRefreshingContext.get(threadId) === refresh &&
      threadRuntimeConfigs.get(threadId) === refresh.config &&
      isDeepStrictEqual(
        threadIdentityRegistry.getProviderSession(threadId),
        refresh.session,
      )
    );
  }

  function requireCurrentContextRefresh(
    threadId: string,
    refresh: ContextRefresh,
  ): void {
    if (!contextRefreshIsCurrent(threadId, refresh))
      throw new CompetingTurnError(threadId);
  }

  async function resumeThreadFromConfig(args: {
    currentConfig: ThreadRuntimeConfig;
    instructions: string | undefined;
    options: AgentRuntimeExecutionOptions;
    providerThreadId: string;
    threadId: string;
  }): Promise<void> {
    const { currentConfig } = args;
    const resumeInstructions = args.instructions ?? currentConfig.instructions;
    await runtime.resumeThread({
      additionalWorkspaceWriteRoots:
        currentConfig.additionalWorkspaceWriteRoots,
      bridgeLaunch: currentConfig.bridgeLaunch,
      accountBinding: currentConfig.accountBinding ?? null,
      skillRoots: currentConfig.skillRoots,
      environmentId: currentConfig.environmentId,
      threadId: args.threadId,
      ...(currentConfig.projectId !== undefined
        ? { projectId: currentConfig.projectId }
        : {}),
      providerThreadId: args.providerThreadId,
      providerId: currentConfig.providerId,
      providerSessionId: currentConfig.providerSessionId,
      contributedEnv: currentConfig.contributedEnv,
      options: args.options,
      ...(resumeInstructions !== undefined
        ? { instructions: resumeInstructions }
        : {}),
      ...(currentConfig.dynamicTools !== undefined
        ? { dynamicTools: currentConfig.dynamicTools }
        : {}),
      instructionMode: currentConfig.instructionMode,
    });
  }

  async function archiveOrUnarchiveThread(
    args: ArchiveOrUnarchiveThreadArgs,
  ): Promise<void> {
    const { commandType, providerId, providerThreadId, threadId } = args;
    assertProviderSessionFinalized(threadId);
    const scope = resolveThreadMaintenanceScope(args);
    const threadConfig = threadRuntimeConfigs.get(threadId);
    const bridgeLaunch = args.bridgeLaunch ?? threadConfig?.bridgeLaunch;
    if (bridgeLaunch === undefined) {
      throw new Error(
        `Cannot ${commandType} thread "${threadId}" on "${providerId}": the thread has no live session and the request carried no bridge launch`,
      );
    }
    const processKey =
      threadConfig?.processKey ??
      resolveProviderProcessKey({ bridgeLaunch, providerId });
    await providerProcesses.ensureProvider({
      processKey,
      providerId,
      bridgeLaunch,
      skillRoots: threadConfig?.skillRoots,
      providerSessionId: threadConfig?.providerSessionId ?? null,
    });
    const proc = providerProcesses.requireProviderProcess({
      processKey,
      providerId,
    });
    proc.adapter.assertAccountBindingSupported(scope.accountBinding);
    if (!proc.adapter.capabilities.supportsThreadArchive) {
      throw new Error(
        `Provider "${providerId}" does not support thread archive.`,
      );
    }

    const adapterCommand: AdapterCommand = {
      type: commandType,
      threadId,
      providerThreadId,
      ...scope,
    };
    const cmd = requireProviderRequestPlan({
      commandType: adapterCommand.type,
      plan: buildProviderCommandPlan(proc, adapterCommand),
      providerId,
    });
    await sendCommand({
      proc,
      message: cmd,
      resultSchema: ignoredJsonRpcResultSchema,
    });
    if (commandType === "thread/archive") {
      forgetThreadRuntimeStateForProviderState(proc.identity, threadId);
    }
    await releaseIdleProviderProcess(proc);
  }

  function resolveThreadMaintenanceScope(args: {
    threadId: string;
    providerId: string;
    accountBinding?: ProviderAccountBindingSnapshot | null;
    cwd?: string;
  }) {
    const config = threadRuntimeConfigs.get(args.threadId);
    if (config !== undefined && config.providerId !== args.providerId)
      throw new Error(
        "Thread maintenance provider does not match the accepted runtime context",
      );
    const accountBinding = requireRuntimeAccountBinding(
      args.threadId,
      args.providerId,
      args.accountBinding === undefined
        ? (config?.accountBinding ?? null)
        : args.accountBinding,
    );
    if (accountBinding === null) return { accountBinding };
    const cwd =
      args.cwd ?? (config === undefined ? undefined : options.workspacePath);
    if (cwd === undefined || !path.isAbsolute(cwd))
      throw new Error(
        "Bound thread maintenance requires its accepted workspace",
      );
    if (config !== undefined && cwd !== options.workspacePath)
      throw new Error(
        "Thread maintenance workspace does not match the accepted runtime context",
      );
    return { accountBinding, cwd };
  }

  function recordThreadExecutionOptions(
    args: RecordThreadExecutionOptionsArgs,
  ): void {
    const currentConfig = threadRuntimeConfigs.get(args.threadId);
    if (!currentConfig) {
      return;
    }
    setThreadRuntimeConfig(args.threadId, {
      ...currentConfig,
      options: args.options,
    });
  }

  function environmentRecordsEqual(
    left: Readonly<Record<string, string>>,
    right: Readonly<Record<string, string>>,
  ): boolean {
    const leftEntries = Object.entries(left);
    const rightEntries = Object.entries(right);
    return (
      leftEntries.length === rightEntries.length &&
      leftEntries.every(([name, value]) => right[name] === value)
    );
  }

  function emitResolvedProviderEnvironment(args: {
    droppedContributions: DroppedThreadEnvironmentContribution[];
    entries: ResolvedThreadEnvironmentEntry[];
    providerThreadId: string;
    source: ProviderSessionSource;
    threadId: string;
  }): void {
    emitRuntimeEvent(
      {
        type: "provider.env-resolved",
        threadId: args.threadId,
        providerThreadId: args.providerThreadId,
        entries: args.entries,
        scope: { kind: "thread" },
      },
      args.source,
    );
    for (const contribution of args.droppedContributions) {
      emitRuntimeEvent(
        {
          type: "provider/warning",
          threadId: args.threadId,
          providerThreadId: args.providerThreadId,
          category: "config",
          summary: `Dropped environment variable "${contribution.name}" from plugin "${contribution.plugin}".`,
          details:
            "BB_SERVER_URL is unavailable, so its serverPath contribution was not applied.",
          scope: { kind: "thread" },
        },
        args.source,
      );
    }
  }

  function resolveRuntimeThreadEnvironment(args: {
    bridgeLaunch: AgentRuntimeBridgeLaunch;
    contributedEnv: readonly AgentRuntimeContributedEnvEntry[];
    environmentId: string;
    projectId?: string;
    threadId: string;
  }): {
    droppedContributions: DroppedThreadEnvironmentContribution[];
    envVars: Record<string, string>;
    entries: ResolvedThreadEnvironmentEntry[];
  } {
    return resolveThreadEnvironment({
      bridgeLaunch: args.bridgeLaunch,
      baseShellEnv: options.shellEnv,
      contributedEnv: args.contributedEnv,
      environmentId: args.environmentId,
      projectId: args.projectId,
      threadStoragePath: resolveThreadStoragePath({
        options,
        threadId: args.threadId,
      }),
      threadId: args.threadId,
    });
  }

  function resolveBridgeThreadHint(
    proc: ProviderProcess,
    hint: string | undefined,
  ): string | undefined {
    if (hint === undefined) return undefined;
    for (const threadId of proc.identity.threadIds) {
      if (threadRuntimeConfigs.get(threadId)?.bridgeThreadId === hint)
        return threadId;
    }
    return hint;
  }

  function emitTranslatedEvents(args: EmitTranslatedEventsArgs): void {
    for (const event of args.events) {
      const scope = {
        eventThreadId: resolveBridgeThreadHint(args.proc, event.threadId),
        providerState: args.proc.identity,
        sourceThreadId: resolveBridgeThreadHint(args.proc, args.sourceThreadId),
      };
      const resolvedBbThreadId =
        event.type === "thread/identity"
          ? threadIdentityRegistry.resolveProviderIdentityThreadId(scope)
          : threadIdentityRegistry.resolveProviderEventThreadId(scope);

      if (!resolvedBbThreadId) {
        options.onStderr?.(
          `Dropping unscoped provider event ${event.type}; no bb thread could be resolved`,
        );
        continue;
      }
      const targetThreadId = resolvedBbThreadId;

      if (suppressedThreadEventIds.has(targetThreadId)) {
        if (preparedSessionEvents.has(targetThreadId)) {
          const stagedEvent = stampThreadEventScope({
            event,
            providerThreadId:
              threadIdentityRegistry.getProviderThreadId(targetThreadId),
            threadId: targetThreadId,
          });
          capturePreparedSessionEvent(stagedEvent);
        }
        continue;
      }
      if (event.type === "thread/identity" && event.providerThreadId) {
        if (
          !threadIdentityRegistry.allowsThreadIdentityNotification({
            providerState: args.proc.identity,
            threadId: targetThreadId,
            providerThreadId: event.providerThreadId,
          })
        ) {
          const authority = identityCommands.get(targetThreadId);
          if (
            authority === undefined ||
            authority.identityRequestId === undefined ||
            !authority.allowMigration ||
            (authority.config.accountBinding ?? null) !== null ||
            event.identityRequestId !== authority.identityRequestId ||
            !identityCommandIsCurrent(
              targetThreadId,
              authority,
              args.proc.identity,
            ) ||
            threadsRefreshingContext.has(targetThreadId)
          )
            continue;
          threadIdentityRegistry.commitThreadIdentityConstruction({
            providerState: args.proc.identity,
            threadId: targetThreadId,
            providerThreadId: event.providerThreadId,
          });
        }
        recordProviderThreadIdentity(
          args.proc,
          targetThreadId,
          event.providerThreadId,
        );
      }
      const stampedEvent = stampThreadEventScope({
        event,
        providerThreadId:
          threadIdentityRegistry.getProviderThreadId(targetThreadId),
        threadId: targetThreadId,
      });

      const grammarResult = threadEventGrammar.observe(stampedEvent);
      if (grammarResult.kind === "violation") {
        options.onStderr?.(
          `Dropping ${stampedEvent.type} from provider "${args.proc.providerId}" in thread "${targetThreadId}" (${grammarResult.rule}): ${grammarResult.reason}.`,
        );
        continue;
      }

      const normalizedEvent = normalizeProviderThreadNameEvent(stampedEvent);
      if (
        normalizedEvent.type === "turn/completed" &&
        normalizedEvent.scope.kind === "turn"
      ) {
        toolCalls.cancelThread(targetThreadId, normalizedEvent.scope.turnId);
      }
      turnState.observe(normalizedEvent);
      backgroundWorkState.observe(normalizedEvent);
      observeProviderSessionIdleState(normalizedEvent);
      emitRuntimeEvent(normalizedEvent, args.proc.identity.source);
      threadGoalState.observe(normalizedEvent);
    }
  }

  function handleProviderNotification(args: RuntimeParsedMessageArgs): void {
    if (args.parsed.method === BRIDGE_NOTIFICATION_METHODS.requestCancelled) {
      const cancellation = requestCancelledNotificationSchema.safeParse(
        args.parsed.params,
      );
      if (cancellation.success) {
        const scope = args.proc.interactiveRequestScope;
        const { requestId } = cancellation.data;
        if (!toolCalls.cancel(scope, requestId)) {
          interactiveRequests.cancel(scope, requestId);
        }
      }
      return;
    }
    const sourceThreadId = getJsonRpcStringParam(args.parsed, "threadId");
    if (
      sourceThreadId !== undefined &&
      suppressedThreadEventIds.has(sourceThreadId) &&
      !preparedSessionEvents.has(sourceThreadId)
    ) {
      return;
    }
    const recoveryHint = args.proc.adapter.decodeRecoveryHint?.(args.parsed);
    if (recoveryHint !== null && recoveryHint !== undefined) {
      const threadId = resolveBridgeThreadHint(
        args.proc,
        recoveryHint.threadId,
      );
      const buffer =
        threadId === undefined
          ? undefined
          : preparedSessionEvents.get(threadId);
      if (threadId === undefined) {
        const hosted = [...args.proc.identity.threadIds];
        for (const id of hosted) {
          const prepared = preparedSessionEvents.get(id);
          if (prepared)
            prepared.error = new Error(
              "The prepared provider requires recovery before finalization",
            );
        }
        if (
          hosted.length > 0 &&
          hosted.every((id) => preparedSessionEvents.has(id))
        )
          return;
      }
      if (buffer) {
        buffer.error = new Error(
          "The prepared provider requires recovery before finalization",
        );
        return;
      }
      if (
        threadId !== undefined &&
        !args.proc.identity.threadIds.has(threadId)
      ) {
        options.onStderr?.(
          `Dropping provider/recovery ${recoveryHint.kind} from "${args.proc.providerId}": it names thread "${recoveryHint.threadId}", which that process does not host.`,
        );
        return;
      }
      handleRecoveryHint({
        hint: {
          providerId: args.proc.providerId,
          ...recoveryHint,
          ...(threadId === undefined ? {} : { threadId }),
        },
        proc: args.proc,
        source: "unsolicited",
      });
      return;
    }
    emitTranslatedEvents({
      events: args.proc.adapter.translateEvent(args.parsed),
      proc: args.proc,
      sourceThreadId,
    });
  }

  function handleStdoutLine(line: string, proc: ProviderProcess): void {
    const parsedLine = parseJsonRpcLine(line);
    if (
      parsedLine.kind === "non_json" ||
      parsedLine.kind === "invalid_json_rpc"
    ) {
      options.onStderr?.(line);
      return;
    }

    if (parsedLine.kind === "response") {
      settleJsonRpcResponse({
        id: parsedLine.parsedId,
        pending: proc.pending,
        response: parsedLine.parsed,
      });
      return;
    }

    if (parsedLine.kind === "request") {
      handleRuntimeProviderRequest({
        getActiveTurnId: (threadId) => turnState.getActiveTurnId(threadId),
        getThreadExecutionOptions: (threadId) =>
          threadRuntimeConfigs.get(threadId)?.options,
        onInteractiveRequest:
          onInteractiveRequest === undefined
            ? undefined
            : async (request, signal, source) => {
                const buffer = preparedSessionEvents.get(request.threadId);
                if (buffer) {
                  buffer.error = new Error(
                    "A prepared session cannot request user interaction before finalization",
                  );
                  throw buffer.error;
                }
                return onInteractiveRequest(request, signal, source);
              },
        onToolCall: async (request, signal, source) => {
          const buffer = preparedSessionEvents.get(request.threadId);
          if (buffer) {
            buffer.error = new Error(
              "A prepared session cannot invoke tools before finalization",
            );
            throw buffer.error;
          }
          return options.onToolCall(request, signal, source);
        },
        interactiveRequests,
        toolCalls,
        parsedId: parsedLine.parsedId,
        parsedMethod: parsedLine.parsedMethod,
        providerProcess: proc,
        rawRequest: parsedLine.rawRequest,
        resolveThreadId: (request) =>
          resolveProviderRequestThreadId({
            ...request,
            proc,
          }),
      });
      return;
    }

    handleProviderNotification({
      parsed: parsedLine.parsed,
      proc,
    });
  }

  function schedulePreparedThreadRewindCleanup(
    leaseId: string,
    prepared: PreparedThreadRewind,
    delayMs: number,
  ): void {
    if (prepared.cleanupTimer !== null) {
      clearTimeout(prepared.cleanupTimer);
    }
    prepared.cleanupTimer = setTimeout(() => {
      void discardStagedThreadRewind(leaseId);
    }, delayMs);
    prepared.cleanupTimer.unref?.();
  }

  function finishPreparedThreadRewindCleanup(
    leaseId: string,
    prepared: PreparedThreadRewind,
  ): void {
    if (prepared.cleanupTimer !== null) {
      clearTimeout(prepared.cleanupTimer);
      prepared.cleanupTimer = null;
    }
    if (stagedThreadRewinds.get(leaseId) === prepared) {
      stagedThreadRewinds.delete(leaseId);
    }
    suppressedThreadEventIds.delete(prepared.stagingThreadId);
  }

  async function sendStagedThreadDiscard(
    proc: ProviderProcess,
    stagingThreadId: string,
    providerThreadId: string,
    frozenScope: {
      accountBinding: ProviderAccountBindingSnapshot | null;
      cwd: string;
    },
  ): Promise<void> {
    const scope = resolveThreadMaintenanceScope({
      threadId: stagingThreadId,
      providerId: proc.providerId,
      ...frozenScope,
    });
    proc.adapter.assertAccountBindingSupported(scope.accountBinding);
    const command = buildProviderCommandPlan(proc, {
      type: "thread/discard",
      threadId: stagingThreadId,
      providerThreadId,
      ...scope,
    });
    if (command.kind === "request") {
      await sendCommand({
        proc,
        message: command,
        resultSchema: ignoredJsonRpcResultSchema,
      });
    }
  }

  async function discardStagedThreadRewind(leaseId: string): Promise<void> {
    const staged = stagedThreadRewinds.get(leaseId);
    if (staged?.state === "preparing") {
      try {
        await staged.promise;
      } catch {
        return;
      }
    }
    const prepared = stagedThreadRewinds.get(leaseId);
    if (prepared === undefined || prepared.state !== "prepared") {
      return;
    }
    if (prepared.cleanupPromise !== null) {
      await prepared.cleanupPromise;
      return;
    }

    const cleanup = (async () => {
      let proc: ProviderProcess;
      try {
        proc = providerProcesses.requireProviderProcess({
          processKey: prepared.processKey,
          providerId: prepared.providerId,
        });
      } catch {
        forgetThreadRuntimeStateForProviderState(
          prepared.providerState,
          prepared.stagingThreadId,
        );
        finishPreparedThreadRewindCleanup(leaseId, prepared);
        return;
      }

      try {
        await sendStagedThreadDiscard(
          proc,
          prepared.stagingThreadId,
          prepared.providerThreadId,
          { accountBinding: prepared.accountBinding, cwd: prepared.cwd },
        );
      } catch (error) {
        schedulePreparedThreadRewindCleanup(
          leaseId,
          prepared,
          PREPARED_THREAD_REWIND_RETRY_MS,
        );
        options.onStderr?.(
          `Failed to discard staged rewind ${leaseId}; retrying: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }

      forgetThreadRuntimeStateForProviderState(
        proc.identity,
        prepared.stagingThreadId,
      );
      finishPreparedThreadRewindCleanup(leaseId, prepared);
      try {
        await releaseIdleProviderProcess(proc);
      } catch (error) {
        options.onStderr?.(
          `Failed to stop the idle provider after discarding staged rewind ${leaseId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();
    prepared.cleanupPromise = cleanup;
    try {
      await cleanup;
    } finally {
      if (
        stagedThreadRewinds.get(leaseId) === prepared &&
        prepared.cleanupPromise === cleanup
      ) {
        prepared.cleanupPromise = null;
      }
    }
  }

  function capturePreparedSessionEvent(event: ThreadEvent): void {
    const buffer = preparedSessionEvents.get(event.threadId);
    if (!buffer) return;
    const providerThreadId = threadIdentityRegistry.getProviderThreadId(
      event.threadId,
    );
    if (
      event.type === "thread/identity" &&
      event.providerThreadId !== undefined &&
      providerThreadId !== undefined &&
      event.providerThreadId !== providerThreadId
    ) {
      buffer.error = new Error(
        "The prepared provider replaced its native session before finalization",
      );
      return;
    }
    if (event.type === "system/error" || event.type === "provider/error") {
      buffer.error = new Error(
        "The prepared provider reported an error before adoption",
      );
      return;
    }
    if (
      event.scope.kind !== "thread" ||
      event.type === "item/started" ||
      event.type === "item/completed" ||
      event.type.startsWith("turn/")
    ) {
      buffer.error = new Error(
        "The prepared provider started work before adoption",
      );
      turnState.observe(event);
      backgroundWorkState.observe(event);
      return;
    }
    const key =
      event.type === "thread/extensionState/updated"
        ? `${event.type}:${event.kind}`
        : event.type;
    if (buffer.snapshots.size >= 64 && !buffer.snapshots.has(key)) {
      buffer.error = new Error(
        "The prepared provider emitted too many initial snapshots",
      );
      return;
    }
    buffer.snapshots.set(key, event);
  }

  function emitRuntimeEvent(
    event: ThreadEvent,
    source: ProviderSessionSource,
  ): void {
    if (preparedSessionEvents.has(event.threadId)) {
      capturePreparedSessionEvent(event);
      return;
    }
    options.onEvent(event, source);
  }

  function hostedSessionSnapshot(
    threadId: string,
  ): HostedSessionSnapshot | null {
    const session = threadIdentityRegistry.getProviderSession(threadId);
    if (!session) return null;
    const config = threadRuntimeConfigs.get(threadId);
    if (!config)
      throw new Error(`Missing runtime configuration for ${threadId}`);
    return {
      session,
      config,
      providerState: requireProviderProcessForThread(threadId).identity,
    };
  }

  function requireProviderSessionSource(
    threadId: string,
    expected: ProviderSessionSource,
  ): void {
    const current = threadIdentityRegistry.getProviderSession(threadId);
    if (
      current &&
      (current.providerId !== expected.providerId ||
        current.providerSessionId !== expected.providerSessionId)
    ) {
      throw new Error(
        "The provider session changed while its replacement was being prepared",
      );
    }
  }

  function assertProviderSessionQuiescent(threadId: string): void {
    if (
      threadHasInFlightOperation(threadId) ||
      pendingTurnStarts.has(threadId) ||
      turnState.getActiveTurnId(threadId) !== null ||
      backgroundWorkState.hasOpenThreadWork(threadId) ||
      toolCalls.hasPendingThread(threadId) ||
      interactiveRequests.hasPendingThread(threadId)
    ) {
      throw new Error("The provider session still has active work");
    }
  }

  function moveHostedSession(
    snapshot: HostedSessionSnapshot,
    from: string,
    to: string,
  ): void {
    forgetThreadRuntimeStateForProviderState(snapshot.providerState, from);
    threadGoalState.clearThread(from);
    threadIdentityRegistry.registerThreadProvider({
      providerId: snapshot.session.providerId,
      providerState: snapshot.providerState,
      threadId: to,
    });
    threadIdentityRegistry.recordProviderThreadIdentity({
      providerState: snapshot.providerState,
      providerThreadId: snapshot.session.providerThreadId,
      threadId: to,
    });
    setThreadRuntimeConfig(to, snapshot.config);
    markHostedProviderSessionIdle(to);
  }

  function releaseProviderSessionLease(
    leaseId: string,
    lease: ProviderSessionLease,
  ): void {
    providerSessionLeases.delete(leaseId);
    for (const id of [
      lease.args.threadId,
      lease.stagingThreadId,
      lease.retiredThreadId,
    ])
      providerSessionPins.delete(id);
    for (const id of [
      lease.args.threadId,
      lease.stagingThreadId,
      lease.retiredThreadId,
    ]) {
      suppressedThreadEventIds.delete(id);
      preparedSessionEvents.delete(id);
    }
  }

  function withProviderSessionLease<T>(
    args: { leaseId: string; threadId: string },
    work: (
      lease: ProviderSessionLease,
      state: PreparedProviderSessionState,
    ) => Promise<T>,
  ): Promise<T> {
    const lease = providerSessionLeases.get(args.leaseId);
    if (!lease || lease.args.threadId !== args.threadId)
      return Promise.reject(new Error("Provider session lease is unavailable"));
    const task = lease.controls.then(async () => {
      const state = await lease.ready;
      if (providerSessionLeases.get(args.leaseId) !== lease)
        throw new Error("Provider session lease has already been closed");
      return work(lease, state);
    });
    lease.controls = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  function requirePreparedTarget(
    args: ProviderSessionTargetArgs,
    state: PreparedProviderSessionState,
  ): void {
    if (!isDeepStrictEqual(args.target, state.target.session))
      throw new Error("Provider session target does not match its preparation");
  }

  function requireAdoptedTarget(
    args: ProviderSessionTargetArgs,
    state: PreparedProviderSessionState,
  ): void {
    requirePreparedTarget(args, state);
    if (
      state.phase !== "adopted" ||
      !isDeepStrictEqual(
        threadIdentityRegistry.getProviderSession(args.threadId),
        state.target.session,
      )
    )
      throw new Error("The adopted provider session is no longer current");
    assertProviderSessionQuiescent(args.threadId);
  }

  function assertProviderSessionFinalized(threadId: string): void {
    if (
      [...providerSessionLeases.values()].some(
        (lease) =>
          lease.args.threadId === threadId &&
          preparedSessionEvents.has(threadId),
      )
    )
      throw new Error("The provider session transition has not been finalized");
  }

  const runtime: AgentRuntime = {
    async prepareProviderSession(request) {
      const existing = providerSessionLeases.get(request.leaseId);
      if (existing) {
        if (!isDeepStrictEqual(existing.args, request))
          throw new Error(
            "Provider session lease was reused with different preparation arguments",
          );
        return withProviderSessionLease(request, async (_lease, state) => {
          if (state.phase === "discarding")
            throw new Error("Provider session preparation is being discarded");
          return state.target.session;
        });
      }
      const args = structuredClone(request);
      if (
        args.providerSessionId.length === 0 ||
        args.providerSessionId === args.expectedSource.providerSessionId
      )
        throw new Error(
          "A replacement requires a fresh provider session generation",
        );
      if (
        [...providerSessionLeases.values()].some(
          (lease) =>
            lease.args.threadId === args.threadId ||
            lease.args.providerSessionId === args.providerSessionId,
        ) ||
        [...threadRuntimeConfigs.values()].some(
          (config) => config.providerSessionId === args.providerSessionId,
        )
      )
        throw new Error(
          "The thread or target generation already has a session transition",
        );
      requireProviderSessionSource(args.threadId, args.expectedSource);
      assertProviderSessionQuiescent(args.threadId);
      const stagingThreadId = `${args.threadId}:prepare:${args.leaseId}`;
      const retiredThreadId = `${args.threadId}:retired:${args.leaseId}`;
      if (
        threadRuntimeConfigs.has(stagingThreadId) ||
        threadRuntimeConfigs.has(retiredThreadId)
      )
        throw new Error("Provider session staging identity is already in use");
      for (const id of [args.threadId, stagingThreadId, retiredThreadId])
        providerSessionPins.add(id);
      suppressedThreadEventIds.add(stagingThreadId);
      const buffer: PreparedSessionEvents = {
        snapshots: new Map(),
        error: null,
      };
      preparedSessionEvents.set(stagingThreadId, buffer);
      const ready = (async (): Promise<PreparedProviderSessionState> => {
        try {
          const {
            leaseId: _leaseId,
            expectedSource: _expectedSource,
            ...start
          } = args;
          await runtime.startThread({
            ...start,
            threadId: stagingThreadId,
            environmentThreadId: args.threadId,
          });
          if (buffer.error) throw buffer.error;
          const target = hostedSessionSnapshot(stagingThreadId);
          if (!target)
            throw new Error("Prepared provider did not retain its session");
          return { phase: "prepared", target, previous: null };
        } catch (error) {
          if (threadRuntimeConfigs.has(stagingThreadId)) {
            await abandonFailedSessionConstruction({
              proc: requireProviderProcessForThread(stagingThreadId),
              threadId: stagingThreadId,
            });
          }
          const failed = providerSessionLeases.get(args.leaseId);
          if (failed) releaseProviderSessionLease(args.leaseId, failed);
          throw error;
        }
      })();
      const lease: ProviderSessionLease = {
        args,
        stagingThreadId,
        retiredThreadId,
        ready,
        controls: Promise.resolve(),
      };
      providerSessionLeases.set(args.leaseId, lease);
      const state = await ready;
      return state.target.session;
    },

    async adoptProviderSession(args) {
      if (
        !providerSessionLeases.has(args.leaseId) &&
        isDeepStrictEqual(
          threadIdentityRegistry.getProviderSession(args.threadId),
          args.target,
        )
      )
        return args.target;
      return withProviderSessionLease(args, async (lease, state) => {
        requirePreparedTarget(args, state);
        if (state.phase === "adopted") {
          requireAdoptedTarget(args, state);
          return state.target.session;
        }
        if (state.phase !== "prepared")
          throw new Error("Provider session preparation is being discarded");
        requireProviderSessionSource(args.threadId, lease.args.expectedSource);
        assertProviderSessionQuiescent(args.threadId);
        assertProviderSessionQuiescent(lease.stagingThreadId);
        const buffer = preparedSessionEvents.get(lease.stagingThreadId);
        if (!buffer || buffer.error)
          throw (
            buffer?.error ??
            new Error("Prepared provider snapshots are unavailable")
          );
        if (
          !isDeepStrictEqual(
            threadIdentityRegistry.getProviderSession(lease.stagingThreadId),
            state.target.session,
          )
        )
          throw new Error("Prepared provider session is no longer available");
        const previous = hostedSessionSnapshot(args.threadId);
        if (previous) {
          suppressedThreadEventIds.add(lease.retiredThreadId);
          preparedSessionEvents.set(lease.retiredThreadId, {
            snapshots: new Map(),
            error: null,
          });
          moveHostedSession(previous, args.threadId, lease.retiredThreadId);
        }
        moveHostedSession(state.target, lease.stagingThreadId, args.threadId);
        preparedSessionEvents.set(args.threadId, buffer);
        state.previous = previous;
        state.phase = "adopted";
        return state.target.session;
      });
    },

    async discardPreparedProviderSession(args) {
      if (!providerSessionLeases.has(args.leaseId)) return;
      await withProviderSessionLease(args, async (lease, state) => {
        if (state.phase === "adopted")
          throw new Error(
            "An adopted session requires explicit rollback or finalization",
          );
        state.phase = "discarding";
        if (runtime.hasThread(lease.stagingThreadId))
          await runtime.stopThread({ threadId: lease.stagingThreadId });
        releaseProviderSessionLease(args.leaseId, lease);
      });
    },

    async rollbackProviderSession(args) {
      if (!providerSessionLeases.has(args.leaseId)) {
        const current = threadIdentityRegistry.getProviderSession(
          args.threadId,
        );
        if (isDeepStrictEqual(current, args.target))
          throw new Error("A finalized provider session cannot be rolled back");
        requireProviderSessionSource(args.threadId, args.restoreSource);
        return current;
      }
      return withProviderSessionLease(args, async (lease, state) => {
        requirePreparedTarget(args, state);
        if (!isDeepStrictEqual(args.restoreSource, lease.args.expectedSource))
          throw new Error("Rollback source does not match its preparation");
        if (state.phase === "adopted") {
          assertProviderSessionQuiescent(lease.retiredThreadId);
          const current = threadIdentityRegistry.getProviderSession(
            args.threadId,
          );
          if (current !== null) {
            requireAdoptedTarget(args, state);
            moveHostedSession(
              state.target,
              args.threadId,
              lease.stagingThreadId,
            );
          }
          if (
            state.previous &&
            isDeepStrictEqual(
              threadIdentityRegistry.getProviderSession(lease.retiredThreadId),
              state.previous.session,
            )
          )
            moveHostedSession(
              state.previous,
              lease.retiredThreadId,
              args.threadId,
            );
        }
        state.phase = "discarding";
        if (runtime.hasThread(lease.stagingThreadId))
          await runtime.stopThread({ threadId: lease.stagingThreadId });
        releaseProviderSessionLease(args.leaseId, lease);
        return threadIdentityRegistry.getProviderSession(args.threadId);
      });
    },

    async finalizeProviderSession(args) {
      if (!providerSessionLeases.has(args.leaseId)) {
        if (
          !isDeepStrictEqual(
            threadIdentityRegistry.getProviderSession(args.threadId),
            args.target,
          )
        )
          throw new Error("Finalized provider session is no longer current");
        return;
      }
      await withProviderSessionLease(args, async (lease, state) => {
        requireAdoptedTarget(args, state);
        const buffer = preparedSessionEvents.get(args.threadId);
        if (!buffer || buffer.error)
          throw (
            buffer?.error ??
            new Error("Prepared provider snapshots are unavailable")
          );
        if (runtime.hasThread(lease.retiredThreadId))
          await runtime.stopThread({ threadId: lease.retiredThreadId });
        requireAdoptedTarget(args, state);
        if (buffer.error) throw buffer.error;
        const events = [...buffer.snapshots.values()];
        releaseProviderSessionLease(args.leaseId, lease);
        emitRuntimeEvent(
          {
            type: "thread/identity",
            threadId: args.threadId,
            providerThreadId: state.target.session.providerThreadId,
            scope: { kind: "thread" },
          },
          {
            providerId: state.target.session.providerId,
            providerSessionId: state.target.session.providerSessionId,
          },
        );
        for (const event of events) {
          if (event.type === "thread/identity") continue;
          emitTranslatedEvents({
            proc: requireProviderProcessForThread(args.threadId),
            events: [{ ...event, threadId: args.threadId }],
            sourceThreadId: args.threadId,
          });
        }
      });
    },

    async ensureProvider({
      providerId,
      providerSessionId = null,
      bridgeLaunch,
      skillRoots: sessionSkillRoots = skillRoots,
    }) {
      await providerProcesses.ensureProvider({
        processKey: resolveProviderProcessKey({
          bridgeLaunch,
          providerId,
          providerSessionId,
          skillRoots: sessionSkillRoots,
        }),
        providerId,
        providerSessionId,
        bridgeLaunch,
        skillRoots: sessionSkillRoots,
      });
    },

    async startThread({
      accountBinding: requestedAccountBinding = null,
      accountProfile,
      additionalWorkspaceWriteRoots,
      environmentId,
      threadId,
      environmentThreadId = threadId,
      projectId,
      providerId,
      providerSessionId = null,
      bridgeLaunch,
      skillRoots: sessionSkillRoots = skillRoots,
      contributedEnv = [],
      clientRequestId,
      input,
      options: execOpts,
      instructions,
      dynamicTools,
      instructionMode = "append",
      fork,
    }) {
      assertProviderSessionFinalized(threadId);
      const accountBinding = requireRuntimeAccountBinding(
        threadId,
        providerId,
        requestedAccountBinding,
      );
      assertRuntimeAccountProfile(accountBinding, accountProfile, execOpts);
      identityCommands.delete(threadId);
      threadIdentityRegistry.beginThreadIdentityConstruction({ threadId });
      return runThreadOperation({
        threadId,
        work: async () => {
          const processKey = resolveProviderProcessKey({
            bridgeLaunch,
            providerId,
            providerSessionId,
            skillRoots: sessionSkillRoots,
          });
          await runtime.ensureProvider({
            providerId,
            providerSessionId,
            bridgeLaunch,
            skillRoots: sessionSkillRoots,
          });

          const proc = providerProcesses.requireProviderProcess({
            processKey,
            providerId,
          });
          threadIdentityRegistry.beginThreadIdentityConstruction({
            threadId,
            providerState: proc.identity,
          });
          proc.adapter.assertAccountBindingSupported(accountBinding);
          assertProviderSupportsExecutionOptions({
            adapter: proc.adapter,
            options: execOpts,
            providerId,
          });
          const resolvedEnvironment = resolveRuntimeThreadEnvironment({
            bridgeLaunch,
            contributedEnv,
            environmentId,
            projectId,
            threadId: environmentThreadId,
          });
          threadIdentityRegistry.registerThreadProvider({
            providerId,
            providerState: proc.identity,
            threadId,
          });
          setThreadRuntimeConfig(threadId, {
            accountBinding,
            bridgeThreadId: threadId,
            additionalWorkspaceWriteRoots,
            bridgeLaunch,
            skillRoots: sessionSkillRoots,
            contributedEnv,
            dynamicTools,
            environmentId,
            envVars: resolvedEnvironment.envVars,
            instructionMode,
            instructions,
            options: execOpts,
            processKey,
            projectId,
            providerId,
            providerSessionId,
            sessionRestorable: false,
          });

          const providerExecutionContext = toProviderExecutionContext({
            accountBinding,
            additionalWorkspaceWriteRoots,
            envVars: resolvedEnvironment.envVars,
            execOpts,
            instructions,
          });
          const adapterCommand: AdapterCommand = fork
            ? {
                type: "thread/fork",
                threadId,
                cwd: options.workspacePath,
                sourceProviderThreadId: fork.sourceProviderThreadId,
                ...(fork.sourceProviderCheckpointId !== undefined
                  ? {
                      sourceProviderCheckpointId:
                        fork.sourceProviderCheckpointId,
                    }
                  : {}),
                options: providerExecutionContext,
                dynamicTools,
                instructionMode,
              }
            : {
                type: "thread/start",
                threadId,
                cwd: options.workspacePath,
                options: providerExecutionContext,
                dynamicTools,
                instructionMode,
              };
          let resolved: string;
          let accountIdentity: ProviderCurrentAccountIdentity | null = null;
          try {
            const cmd = requireProviderRequestPlan({
              commandType: adapterCommand.type,
              plan: buildProviderCommandPlan(proc, adapterCommand),
              providerId,
            });
            const result = await sendCommand({
              proc,
              message: cmd,
              resultSchema: threadIdentityResultSchema,
              timeoutMs: threadCreationRequestTimeoutMs,
              ...(fork
                ? {
                    recovery: {
                      providerId,
                      providerThreadId: fork.sourceProviderThreadId,
                      threadId,
                    },
                  }
                : {}),
            });
            accountIdentity = requireAccountIdentityReceipt(
              accountBinding,
              result,
            );
            updateSessionRestoreCapability(threadId, result.sessionRestorable);
            recordProviderThreadIdentityReceipt(
              proc,
              threadId,
              result.providerThreadId,
            );
            resolved = result.providerThreadId;
            emitResolvedProviderEnvironment({
              source: proc.identity.source,
              droppedContributions: resolvedEnvironment.droppedContributions,
              entries: resolvedEnvironment.entries,
              providerThreadId: resolved,
              threadId,
            });
          } catch (startError) {
            await abandonFailedSessionConstruction({ proc, threadId });
            throw startError;
          }

          if (input && input.length > 0) {
            if (clientRequestId === undefined) {
              throw new Error(
                `Thread start with input requires a client request id for ${threadId}`,
              );
            }
            await runtime.runTurn({
              accountBinding,
              threadId,
              input,
              clientRequestId,
              options: execOpts,
              contributedEnv,
              instructions,
            });
          }

          markHostedProviderSessionIdle(threadId);
          return {
            providerThreadId: resolved,
            ...(accountIdentity === null ? {} : { accountIdentity }),
          };
        },
      });
    },

    async prepareThreadRewind({
      accountBinding: requestedAccountBinding = null,
      accountProfile,
      additionalWorkspaceWriteRoots,
      environmentId,
      threadId,
      leaseId,
      projectId,
      providerId,
      providerSessionId = null,
      contributedEnv = [],
      sourceProviderThreadId,
      retainThroughProviderCheckpoint,
      bridgeLaunch,
      skillRoots: sessionSkillRoots = skillRoots,
      options: execOpts,
      instructions,
      dynamicTools,
      instructionMode = "append",
    }) {
      assertProviderSessionFinalized(threadId);
      const accountBinding = requireRuntimeAccountBinding(
        threadId,
        providerId,
        requestedAccountBinding,
      );
      assertRuntimeAccountProfile(accountBinding, accountProfile, execOpts);
      const existing = stagedThreadRewinds.get(leaseId);
      if (existing !== undefined) {
        return existing.state === "preparing"
          ? existing.promise
          : { providerThreadId: existing.providerThreadId };
      }

      const preparation = runThreadOperation({
        threadId,
        work: async () => {
          const processKey = resolveProviderProcessKey({
            bridgeLaunch,
            providerId,
            providerSessionId,
            skillRoots: sessionSkillRoots,
          });
          await runtime.ensureProvider({
            providerId,
            providerSessionId,
            bridgeLaunch,
            skillRoots: sessionSkillRoots,
          });
          const proc = providerProcesses.requireProviderProcess({
            processKey,
            providerId,
          });
          if (!proc.adapter.capabilities.supportsFork) {
            throw new Error(
              `Preparing a thread rewind is not supported by ${providerId}`,
            );
          }
          proc.adapter.assertAccountBindingSupported(accountBinding);
          assertProviderSupportsExecutionOptions({
            adapter: proc.adapter,
            options: execOpts,
            providerId,
          });

          const stagingThreadId = `${threadId}:rewind:${leaseId}`;
          suppressedThreadEventIds.add(stagingThreadId);
          threadIdentityRegistry.registerThreadProvider({
            providerId,
            providerState: proc.identity,
            threadId: stagingThreadId,
          });
          let retainedForDiscard = false;
          let providerThreadIdForCleanup: string | undefined;
          try {
            const resolvedEnvironment = resolveRuntimeThreadEnvironment({
              bridgeLaunch,
              contributedEnv,
              environmentId,
              projectId,
              threadId,
            });
            const adapterCommand: AdapterCommand = {
              type: "thread/fork",
              threadId: stagingThreadId,
              cwd: options.workspacePath,
              sourceProviderThreadId,
              sourceProviderCheckpointId: retainThroughProviderCheckpoint,
              options: toProviderExecutionContext({
                accountBinding,
                additionalWorkspaceWriteRoots,
                envVars: resolvedEnvironment.envVars,
                execOpts,
                instructions,
              }),
              dynamicTools,
              instructionMode,
            };
            const command = requireProviderRequestPlan({
              commandType: adapterCommand.type,
              plan: buildProviderCommandPlan(proc, adapterCommand),
              providerId,
            });
            const result = await sendCommand({
              proc,
              message: command,
              resultSchema: threadIdentityResultSchema,
              timeoutMs: threadCreationRequestTimeoutMs,
              recovery: {
                bridgeLaunch,
                providerId,
                accountBinding,
                cwd: options.workspacePath,
                providerThreadId: sourceProviderThreadId,
                threadId: stagingThreadId,
              },
            });
            const accountIdentity = requireAccountIdentityReceipt(
              accountBinding,
              result,
            );
            const providerThreadId = result.providerThreadId;
            providerThreadIdForCleanup = providerThreadId;
            recordProviderThreadIdentity(
              proc,
              stagingThreadId,
              providerThreadId,
            );
            const prepared: PreparedThreadRewind = {
              state: "prepared",
              accountBinding,
              cwd: options.workspacePath,
              cleanupPromise: null,
              cleanupTimer: null,
              processKey,
              providerId,
              providerState: proc.identity,
              providerThreadId,
              stagingThreadId,
              threadId,
            };
            stagedThreadRewinds.set(leaseId, prepared);
            schedulePreparedThreadRewindCleanup(
              leaseId,
              prepared,
              PREPARED_THREAD_REWIND_TTL_MS,
            );
            retainedForDiscard = true;
            return {
              providerThreadId,
              ...(accountIdentity === null ? {} : { accountIdentity }),
            };
          } finally {
            if (!retainedForDiscard) {
              if (providerThreadIdForCleanup !== undefined) {
                try {
                  await sendStagedThreadDiscard(
                    proc,
                    stagingThreadId,
                    providerThreadIdForCleanup,
                    { accountBinding, cwd: options.workspacePath },
                  );
                } catch (error) {
                  options.onStderr?.(
                    `Failed to discard unretained staged rewind ${leaseId}: ${error instanceof Error ? error.message : String(error)}`,
                  );
                }
              } else {
                await releaseThreadOnBridgeBestEffort({
                  proc,
                  threadId: stagingThreadId,
                });
              }
              suppressedThreadEventIds.delete(stagingThreadId);
              threadIdentityRegistry.forgetThread({
                providerState: proc.identity,
                threadId: stagingThreadId,
              });
            }
          }
        },
      });
      stagedThreadRewinds.set(leaseId, {
        state: "preparing",
        promise: preparation,
      });
      try {
        return await preparation;
      } catch (error) {
        const current = stagedThreadRewinds.get(leaseId);
        if (current?.state === "preparing" && current.promise === preparation) {
          stagedThreadRewinds.delete(leaseId);
        }
        throw error;
      }
    },

    async discardThreadRewind({ leaseId }) {
      await discardStagedThreadRewind(leaseId);
    },

    async resumeThread({
      accountBinding: requestedAccountBinding = null,
      accountProfile,
      additionalWorkspaceWriteRoots,
      environmentId,
      threadId,
      projectId,
      providerThreadId,
      providerId,
      providerSessionId = null,
      bridgeLaunch,
      skillRoots: sessionSkillRoots = skillRoots,
      contributedEnv = [],
      options: execOpts,
      instructions,
      dynamicTools,
      instructionMode = "append",
    }) {
      assertProviderSessionFinalized(threadId);
      const contextRefresh = threadsRefreshingContext.get(threadId);
      if (contextRefresh !== undefined) {
        if (!contextRefresh.resumePending)
          throw new CompetingTurnError(threadId);
        contextRefresh.resumePending = false;
        requireCurrentContextRefresh(threadId, contextRefresh);
      }
      const accountBinding = requireRuntimeAccountBinding(
        threadId,
        providerId,
        requestedAccountBinding,
      );
      assertRuntimeAccountProfile(accountBinding, accountProfile, execOpts);
      identityCommands.delete(threadId);
      threadIdentityRegistry.beginThreadIdentityConstruction({ threadId });
      return runThreadOperation({
        threadId,
        work: async () => {
          const processKey = resolveProviderProcessKey({
            bridgeLaunch,
            providerId,
            providerSessionId,
            skillRoots: sessionSkillRoots,
          });
          await runtime.ensureProvider({
            providerId,
            providerSessionId,
            bridgeLaunch,
            skillRoots: sessionSkillRoots,
          });

          const proc = providerProcesses.requireProviderProcess({
            processKey,
            providerId,
          });
          threadIdentityRegistry.beginThreadIdentityConstruction({
            threadId,
            providerState: proc.identity,
          });
          proc.adapter.assertAccountBindingSupported(accountBinding);
          assertProviderSupportsExecutionOptions({
            adapter: proc.adapter,
            options: execOpts,
            providerId,
          });
          const ownerThreadId =
            threadIdentityRegistry.resolveBbThreadIdForProviderThread({
              providerState: proc.identity,
              providerThreadId,
            });
          if (ownerThreadId !== undefined && ownerThreadId !== threadId) {
            throw new Error(
              `Cannot resume thread "${threadId}" on "${providerId}": provider thread "${providerThreadId}" is already hosted by thread "${ownerThreadId}"`,
            );
          }
          const resolvedEnvironment = resolveRuntimeThreadEnvironment({
            bridgeLaunch,
            contributedEnv,
            environmentId,
            projectId,
            threadId,
          });
          if (contextRefresh !== undefined) {
            requireCurrentContextRefresh(threadId, contextRefresh);
            assertThreadCanStartTurn(threadId);
            if (backgroundWorkState.hasOpenThreadWork(threadId))
              throw new CompetingTurnError(threadId);
          }
          threadIdentityRegistry.registerThreadProvider({
            providerId,
            providerState: proc.identity,
            threadId,
          });
          const resumedConfig: ThreadRuntimeConfig = {
            accountBinding,
            bridgeThreadId: threadId,
            additionalWorkspaceWriteRoots,
            bridgeLaunch,
            skillRoots: sessionSkillRoots,
            contributedEnv,
            dynamicTools,
            environmentId,
            envVars: resolvedEnvironment.envVars,
            instructionMode,
            instructions,
            options: execOpts,
            processKey,
            projectId,
            providerId,
            providerSessionId,
            sessionRestorable: false,
          };
          if (contextRefresh === undefined)
            setThreadRuntimeConfig(threadId, resumedConfig);

          recordProviderThreadIdentity(proc, threadId, providerThreadId);

          const adapterCommand: AdapterCommand = {
            type: "thread/resume",
            threadId,
            cwd: options.workspacePath,
            providerThreadId,
            options: toProviderExecutionContext({
              accountBinding,
              additionalWorkspaceWriteRoots,
              envVars: resolvedEnvironment.envVars,
              execOpts,
              instructions,
            }),
            dynamicTools,
            instructionMode,
          };
          const plan = buildProviderCommandPlan(proc, adapterCommand);
          if (plan.kind === "noop") {
            if (contextRefresh !== undefined)
              throw new Error(
                "The provider cannot refresh the native thread context",
              );
            if (accountBinding !== null)
              throw new Error(
                "A bound resume requires an account identity receipt",
              );
            emitResolvedProviderEnvironment({
              source: proc.identity.source,
              droppedContributions: resolvedEnvironment.droppedContributions,
              entries: resolvedEnvironment.entries,
              providerThreadId: adapterCommand.providerThreadId,
              threadId,
            });
            return { providerThreadId: adapterCommand.providerThreadId };
          }

          let resolved: string;
          let accountIdentity: ProviderCurrentAccountIdentity | null = null;
          try {
            const result = await sendCommand({
              proc,
              message: plan,
              resultSchema: threadIdentityResultSchema,
              timeoutMs: threadCreationRequestTimeoutMs,
              recovery: {
                providerId,
                providerThreadId: adapterCommand.providerThreadId,
                threadId,
              },
            });
            if (contextRefresh !== undefined)
              requireCurrentContextRefresh(threadId, contextRefresh);
            accountIdentity = requireAccountIdentityReceipt(
              accountBinding,
              result,
            );
            if (
              contextRefresh !== undefined &&
              result.providerThreadId !== providerThreadId
            )
              throw new Error(
                "Refreshing a thread context changed its native conversation identity",
              );
            if (contextRefresh !== undefined)
              setThreadRuntimeConfig(threadId, resumedConfig);
            recordProviderThreadIdentityReceipt(
              proc,
              threadId,
              result.providerThreadId,
            );
            updateSessionRestoreCapability(threadId, result.sessionRestorable);
            if (contextRefresh !== undefined) {
              const committed = threadRuntimeConfigs.get(threadId);
              if (committed === undefined)
                throw new CompetingTurnError(threadId);
              contextRefresh.config = committed;
            }
            resolved = result.providerThreadId;
            emitResolvedProviderEnvironment({
              source: proc.identity.source,
              droppedContributions: resolvedEnvironment.droppedContributions,
              entries: resolvedEnvironment.entries,
              providerThreadId: resolved,
              threadId,
            });
          } catch (resumeError) {
            if (
              contextRefresh === undefined ||
              contextRefreshIsCurrent(threadId, contextRefresh)
            )
              await abandonFailedSessionConstruction({ proc, threadId });
            throw resumeError;
          }
          markHostedProviderSessionIdle(threadId);
          return {
            providerThreadId: resolved,
            ...(accountIdentity === null ? {} : { accountIdentity }),
          };
        },
      });
    },

    async runTurn({
      accountBinding: requestedAccountBinding = null,
      accountProfile,
      threadId,
      input,
      clientRequestId,
      options: execOpts,
      contributedEnv,
      instructions,
      dynamicTools,
      instructionMode,
    }) {
      assertProviderSessionFinalized(threadId);
      if (
        threadsRefreshingContext.has(threadId) ||
        identityCommands.get(threadId)?.rpcSettled === false
      )
        throw new CompetingTurnError(threadId);
      const accountBinding = requireRuntimeAccountBinding(
        threadId,
        threadIdentityRegistry.resolveProviderForThread(threadId),
        requestedAccountBinding,
      );
      assertRuntimeAccountProfile(accountBinding, accountProfile, execOpts);
      let contextRefresh: ContextRefresh | undefined;
      try {
        return await runThreadOperation({
          threadId,
          work: async () => {
            const pid =
              threadIdentityRegistry.resolveProviderForThread(threadId);
            requireProviderProcessForThread(threadId);
            assertThreadCanStartTurn(threadId);
            await restartThreadBridgeIfRecommended({
              threadId,
              options: execOpts,
              instructions,
            });
            assertThreadCanStartTurn(threadId);
            const hostedConfig = threadRuntimeConfigs.get(threadId);
            if (!hostedConfig)
              throw new Error(
                `No runtime configuration for thread ${threadId}`,
              );
            const resolvedTools = dynamicTools ?? hostedConfig.dynamicTools;
            const resolvedInstructions =
              instructions ?? hostedConfig.instructions;
            const resolvedInstructionMode =
              instructionMode ?? hostedConfig.instructionMode;
            if (
              !isDeepStrictEqual(resolvedTools, hostedConfig.dynamicTools) ||
              resolvedInstructions !== hostedConfig.instructions ||
              resolvedInstructionMode !== hostedConfig.instructionMode
            ) {
              if (
                (threadOperationCounts.get(threadId) ?? 0) > 1 ||
                backgroundWorkState.hasOpenThreadWork(threadId)
              )
                throw new CompetingTurnError(threadId);
              if (
                !requireProviderProcessForThread(
                  threadId,
                ).adapter.supportsRequestScopedThreadIdentity()
              )
                throw new Error(
                  "The provider cannot safely refresh the native thread context without request-scoped identity support",
                );
              const session =
                threadIdentityRegistry.getProviderSession(threadId);
              if (session === null) throw new CompetingTurnError(threadId);
              contextRefresh = {
                config: hostedConfig,
                session,
                resumePending: true,
              };
              threadsRefreshingContext.set(threadId, contextRefresh);
              threadIdentityRegistry.fenceThreadIdentity({
                threadId,
                providerState:
                  requireProviderProcessForThread(threadId).identity,
              });
              await resumeThreadFromConfig({
                currentConfig: {
                  ...hostedConfig,
                  dynamicTools: resolvedTools,
                  instructionMode: resolvedInstructionMode,
                },
                instructions: resolvedInstructions,
                options: execOpts,
                providerThreadId: requireProviderThreadId(threadId),
                threadId,
              });
              requireCurrentContextRefresh(threadId, contextRefresh);
              assertThreadCanStartTurn(threadId);
            }
            const proc = requireProviderProcessForThread(threadId);
            proc.adapter.assertAccountBindingSupported(accountBinding);
            assertProviderSupportsExecutionOptions({
              adapter: proc.adapter,
              options: execOpts,
              providerId: pid,
            });
            const currentConfig = threadRuntimeConfigs.get(threadId);
            if (!currentConfig) {
              throw new Error(
                `No runtime configuration for thread ${threadId}`,
              );
            }
            const resolvedContributedEnv =
              contributedEnv ?? currentConfig.contributedEnv;
            const resolvedEnvironment = resolveRuntimeThreadEnvironment({
              bridgeLaunch: currentConfig.bridgeLaunch,
              contributedEnv: resolvedContributedEnv,
              environmentId: currentConfig.environmentId,
              projectId: currentConfig.projectId,
              threadId,
            });
            const environmentChanged = !environmentRecordsEqual(
              currentConfig.envVars,
              resolvedEnvironment.envVars,
            );
            recordThreadExecutionOptions({
              threadId,
              options: execOpts,
            });

            const providerThreadId = requireProviderThreadId(threadId);
            const identityRequestId =
              proc.adapter.supportsRequestScopedThreadIdentity()
                ? randomUUID()
                : undefined;
            const identityConfig = threadRuntimeConfigs.get(threadId);
            if (identityConfig === undefined)
              throw new CompetingTurnError(threadId);
            const identityAuthority: IdentityCommand = {
              identityRequestId,
              providerState: proc.identity,
              config: identityConfig,
              rpcSettled: false,
              allowMigration: contextRefresh === undefined,
            };
            const adapterCommand: AdapterCommand = {
              type: "turn/start",
              threadId,
              providerThreadId,
              input,
              clientRequestId,
              ...(identityRequestId === undefined ? {} : { identityRequestId }),
              options: toProviderExecutionContext({
                accountBinding,
                additionalWorkspaceWriteRoots:
                  currentConfig.additionalWorkspaceWriteRoots,
                envVars: resolvedEnvironment.envVars,
                execOpts,
                instructions: resolvedInstructions,
              }),
            };
            const cmd = requireProviderRequestPlan({
              commandType: adapterCommand.type,
              plan: buildProviderCommandPlan(proc, adapterCommand),
              providerId: pid,
            });
            assertThreadCanStartTurn(threadId);
            const pendingTurnStart = {
              clientRequestId,
              source: proc.identity.source,
              sinceMs: Date.now(),
              watchdogFired: false,
            };
            identityCommands.set(threadId, identityAuthority);
            pendingTurnStarts.set(threadId, pendingTurnStart);
            markProviderSessionNotIdle(threadId);
            let status: RunTurnResult["status"] = "started";
            try {
              const result = await sendCommand({
                proc,
                message: cmd,
                resultSchema: ignoredJsonRpcResultSchema,
                afterTimeout: {
                  resolve: (lateResult) => {
                    try {
                      requireCurrentTurnCommand(
                        threadId,
                        identityAuthority.config,
                        proc.identity,
                        identityAuthority,
                      );
                      requireAccountIdentityReceipt(accountBinding, lateResult);
                      settleIdentityCommandRpc(threadId, identityAuthority);
                    } catch {
                      discardIdentityCommand(threadId, identityAuthority);
                    }
                  },
                  reject: (error) => {
                    const stillOwned = identityCommandIsCurrent(
                      threadId,
                      identityAuthority,
                      proc.identity,
                    );
                    discardIdentityCommand(threadId, identityAuthority);
                    if (
                      !stillOwned ||
                      pendingTurnStarts.get(threadId) !== pendingTurnStart
                    ) {
                      return;
                    }
                    pendingTurnStarts.delete(threadId);
                    markHostedProviderSessionIdle(threadId);
                    emitRuntimeEvent(
                      {
                        type: "system/error",
                        threadId,
                        scope: { kind: "thread" },
                        code: "provider_turn_start_failed",
                        message: `The provider failed to start the turn after its request timed out: ${error.message}`,
                      },
                      proc.identity.source,
                    );
                  },
                },
                recovery: {
                  providerId: pid,
                  providerThreadId: adapterCommand.providerThreadId,
                  threadId,
                },
              });
              requireCurrentTurnCommand(
                threadId,
                identityConfig,
                proc.identity,
                identityAuthority,
              );
              requireAccountIdentityReceipt(accountBinding, result);
              settleIdentityCommandRpc(threadId, identityAuthority);
            } catch (error) {
              if (!(error instanceof JsonRpcRequestTimeoutError)) {
                discardIdentityCommand(threadId, identityAuthority);
                if (pendingTurnStarts.get(threadId) === pendingTurnStart) {
                  pendingTurnStarts.delete(threadId);
                  if (threadRuntimeConfigs.get(threadId) === identityConfig)
                    markHostedProviderSessionIdle(threadId);
                }
                throw error;
              }
              options.onStderr?.(
                `Turn start for thread "${threadId}" timed out; whether the provider starts it is unconfirmed.`,
                threadId,
              );
              status = "unconfirmed";
            }
            requireCurrentTurnCommand(
              threadId,
              identityConfig,
              proc.identity,
              identityAuthority,
            );
            setThreadRuntimeConfig(threadId, {
              accountBinding,
              ...currentConfig,
              contributedEnv: resolvedContributedEnv,
              envVars: resolvedEnvironment.envVars,
              options: execOpts,
              instructions: resolvedInstructions,
            });
            if (identityCommands.get(threadId) === identityAuthority) {
              const committed = threadRuntimeConfigs.get(threadId);
              if (committed !== undefined) identityAuthority.config = committed;
            }
            if (environmentChanged) {
              emitResolvedProviderEnvironment({
                source: proc.identity.source,
                droppedContributions: resolvedEnvironment.droppedContributions,
                entries: resolvedEnvironment.entries,
                providerThreadId,
                threadId,
              });
            }
            return { status };
          },
        });
      } finally {
        if (
          contextRefresh !== undefined &&
          threadsRefreshingContext.get(threadId) === contextRefresh
        ) {
          if (contextRefreshIsCurrent(threadId, contextRefresh))
            threadIdentityRegistry.commitThreadIdentityConstruction({
              providerState: requireProviderProcessForThread(threadId).identity,
              threadId,
              providerThreadId: contextRefresh.session.providerThreadId,
            });
          threadsRefreshingContext.delete(threadId);
        }
      }
    },

    async steerTurn({
      accountBinding: requestedAccountBinding = null,
      accountProfile,
      threadId,
      expectedTurnId,
      input,
      clientRequestId,
      options: execOpts,
      contributedEnv,
      instructions,
    }) {
      assertProviderSessionFinalized(threadId);
      const accountBinding = requireRuntimeAccountBinding(
        threadId,
        threadIdentityRegistry.resolveProviderForThread(threadId),
        requestedAccountBinding,
      );
      assertRuntimeAccountProfile(accountBinding, accountProfile, execOpts);
      return runThreadOperation({
        threadId,
        work: async () => {
          const pid = threadIdentityRegistry.resolveProviderForThread(threadId);
          const currentProc = requireProviderProcessForThread(threadId);
          currentProc.adapter.assertAccountBindingSupported(accountBinding);
          assertProviderSupportsExecutionOptions({
            adapter: currentProc.adapter,
            options: execOpts,
            providerId: pid,
          });

          const activeTurnId = turnState.getActiveTurnId(threadId);
          if (activeTurnId !== expectedTurnId) {
            options.onStderr?.(
              `Ignoring stale steer for thread "${threadId}" on turn "${expectedTurnId}"; active turn is ${activeTurnId ?? "none"}.`,
            );
            return {
              status: "stale",
              activeTurnId,
            };
          }

          await restartThreadBridgeIfRecommended({
            threadId,
            options: execOpts,
            instructions,
          });
          const proc = requireProviderProcessForThread(threadId);
          const currentConfig = threadRuntimeConfigs.get(threadId);
          if (!currentConfig) {
            throw new Error(`No runtime configuration for thread ${threadId}`);
          }
          const resolvedContributedEnv =
            contributedEnv ?? currentConfig.contributedEnv;
          const resolvedEnvironment = resolveRuntimeThreadEnvironment({
            bridgeLaunch: currentConfig.bridgeLaunch,
            contributedEnv: resolvedContributedEnv,
            environmentId: currentConfig.environmentId,
            projectId: currentConfig.projectId,
            threadId,
          });
          const environmentChanged = !environmentRecordsEqual(
            currentConfig.envVars,
            resolvedEnvironment.envVars,
          );
          recordThreadExecutionOptions({
            threadId,
            options: execOpts,
          });

          const providerThreadId = requireProviderThreadId(threadId);
          const adapterCommand: AdapterCommand = {
            type: "turn/steer",
            threadId,
            providerThreadId,
            expectedTurnId,
            input,
            clientRequestId,
            options: toProviderExecutionContext({
              accountBinding,
              additionalWorkspaceWriteRoots:
                currentConfig.additionalWorkspaceWriteRoots,
              envVars: resolvedEnvironment.envVars,
              execOpts,
              instructions,
            }),
          };
          const cmd = requireProviderRequestPlan({
            commandType: adapterCommand.type,
            plan: buildProviderCommandPlan(proc, adapterCommand),
            providerId: pid,
          });
          try {
            const result = await sendCommand({
              proc,
              message: cmd,
              resultSchema: ignoredJsonRpcResultSchema,
              recovery: {
                providerId: pid,
                providerThreadId: adapterCommand.providerThreadId,
                threadId,
              },
            });
            requireAccountIdentityReceipt(accountBinding, result);
            if (turnState.getActiveTurnId(threadId) === expectedTurnId) {
              turnState.noteActiveTurnRequest(threadId, clientRequestId);
            }
            setThreadRuntimeConfig(threadId, {
              accountBinding,
              ...currentConfig,
              contributedEnv: resolvedContributedEnv,
              envVars: resolvedEnvironment.envVars,
              options: execOpts,
            });
            if (environmentChanged) {
              emitResolvedProviderEnvironment({
                source: proc.identity.source,
                droppedContributions: resolvedEnvironment.droppedContributions,
                entries: resolvedEnvironment.entries,
                providerThreadId,
                threadId,
              });
            }
          } catch (error) {
            if (
              error instanceof JsonRpcResponseError &&
              error.recovery?.kind === "staleTurn"
            ) {
              options.onStderr?.(
                `Dropping stale steer for thread "${threadId}": ${error.recovery.message}`,
                threadId,
              );
              turnState.clearStaleTurn(threadId, expectedTurnId);
              return {
                status: "stale",
                activeTurnId: turnState.getActiveTurnId(threadId),
              };
            }
            if (
              error instanceof JsonRpcResponseError &&
              error.code === BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN
            ) {
              turnState.clearStaleTurn(threadId, expectedTurnId);
              return {
                status: "stale",
                activeTurnId: turnState.getActiveTurnId(threadId),
              };
            }
            if (error instanceof JsonRpcRequestTimeoutError) {
              options.onStderr?.(
                `Steer for thread "${threadId}" on turn "${expectedTurnId}" timed out; its delivery is unconfirmed.`,
                threadId,
              );
              return { status: "unconfirmed" };
            }
            throw error;
          }
          return { status: "steered" };
        },
      });
    },

    async stopThread({ threadId }) {
      assertProviderSessionFinalized(threadId);
      identityCommands.delete(threadId);
      threadIdentityRegistry.beginThreadIdentityConstruction({ threadId });
      threadsRefreshingContext.delete(threadId);
      toolCalls.cancelThread(threadId);
      return runThreadOperation({
        threadId,
        work: async () => {
          const pid = threadIdentityRegistry.resolveProviderForThread(threadId);
          const proc = requireProviderProcessForThread(threadId);
          const providerThreadId = requireProviderThreadId(threadId);
          const activeTurnId = turnState.getActiveTurnId(threadId);
          const adapterCommand: AdapterCommand = {
            type: "thread/stop",
            threadId,
            providerThreadId,
            activeTurnId,
          };
          const cmd = buildProviderCommandPlan(proc, adapterCommand);

          if (cmd.kind === "noop") {
            if (activeTurnId) {
              throw new Error(
                `Adapter "${pid}" returned no provider request for thread/stop with active turn: ${cmd.reason}`,
              );
            }
            forgetThreadRuntimeStateForProviderState(proc.identity, threadId);
            await releaseIdleProviderProcess(proc);
            return { providerCheckpointId: null };
          }

          const result = await sendCommand({
            proc,
            message: cmd,
            resultSchema: providerThreadStopResultSchema,
          });
          forgetThreadRuntimeStateForProviderState(proc.identity, threadId);
          await releaseIdleProviderProcess(proc);
          return {
            providerCheckpointId: result.providerCheckpointId ?? null,
          };
        },
      });
    },

    async clearThreadGoal({ threadId, accountBinding, cwd }) {
      assertProviderSessionFinalized(threadId);
      const providerId =
        threadIdentityRegistry.resolveProviderForThread(threadId);
      const scope = resolveThreadMaintenanceScope({
        threadId,
        providerId,
        accountBinding,
        cwd,
      });
      return runThreadOperation({
        threadId,
        work: async () => {
          const pid = threadIdentityRegistry.resolveProviderForThread(threadId);
          const proc = requireProviderProcessForThread(threadId);
          resolveThreadMaintenanceScope({ threadId, providerId, ...scope });
          proc.adapter.assertAccountBindingSupported(scope.accountBinding);
          const adapterCommand: AdapterCommand = {
            type: "thread/goal/clear",
            threadId,
            providerThreadId: requireProviderThreadId(threadId),
            ...scope,
          };
          const cmd = requireProviderRequestPlan({
            commandType: adapterCommand.type,
            plan: buildProviderCommandPlan(proc, adapterCommand),
            providerId: pid,
          });
          const clearRevision = threadGoalState.getClearRevision(threadId);
          const result = await sendCommand({
            proc,
            message: cmd,
            resultSchema: threadGoalClearResultSchema,
          });
          if (
            !result.cleared &&
            threadGoalState.getClearRevision(threadId) > clearRevision
          ) {
            return { cleared: true };
          }
          const confirmed = await threadGoalState.waitForGoalClear({
            afterRevision: clearRevision,
            threadId,
            timeoutMs: THREAD_GOAL_CLEAR_EVENT_TIMEOUT_MS,
          });
          return { cleared: confirmed };
        },
      });
    },

    async renameThread({ threadId, title, accountBinding, cwd }) {
      assertProviderSessionFinalized(threadId);
      const providerId =
        threadIdentityRegistry.resolveProviderForThread(threadId);
      const scope = resolveThreadMaintenanceScope({
        threadId,
        providerId,
        accountBinding,
        cwd,
      });
      return runThreadOperation({
        threadId,
        work: async () => {
          const pid = threadIdentityRegistry.resolveProviderForThread(threadId);
          const proc = requireProviderProcessForThread(threadId);
          resolveThreadMaintenanceScope({ threadId, providerId, ...scope });
          proc.adapter.assertAccountBindingSupported(scope.accountBinding);
          if (!proc.adapter.capabilities.supportsThreadRename) {
            throw new Error(
              `Provider "${pid}" does not support thread rename.`,
            );
          }

          const adapterCommand: AdapterCommand = {
            type: "thread/name/set",
            threadId,
            providerThreadId: requireProviderThreadId(threadId),
            ...scope,
            title: toProviderExternalThreadName(title),
          };
          const cmd = requireProviderRequestPlan({
            commandType: adapterCommand.type,
            plan: buildProviderCommandPlan(proc, adapterCommand),
            providerId: pid,
          });
          await sendCommand({
            proc,
            message: cmd,
            resultSchema: ignoredJsonRpcResultSchema,
            recovery: {
              providerId: pid,
              providerThreadId: adapterCommand.providerThreadId,
              threadId,
              ...scope,
            },
          });
        },
      });
    },

    async archiveThread({
      threadId,
      providerId,
      providerThreadId,
      bridgeLaunch,
      accountBinding,
      cwd,
    }) {
      const scope = resolveThreadMaintenanceScope({
        threadId,
        providerId,
        accountBinding,
        cwd,
      });
      return runThreadOperation({
        threadId,
        work: async () => {
          await archiveOrUnarchiveThread({
            bridgeLaunch,
            commandType: "thread/archive",
            providerId,
            providerThreadId,
            threadId,
            ...scope,
          });
        },
      });
    },

    async unarchiveThread({
      threadId,
      providerId,
      providerThreadId,
      bridgeLaunch,
      accountBinding,
      cwd,
    }) {
      const scope = resolveThreadMaintenanceScope({
        threadId,
        providerId,
        accountBinding,
        cwd,
      });
      return runThreadOperation({
        threadId,
        work: async () => {
          await archiveOrUnarchiveThread({
            bridgeLaunch,
            commandType: "thread/unarchive",
            providerId,
            providerThreadId,
            threadId,
            ...scope,
          });
        },
      });
    },

    async listModels({
      accountBinding = null,
      accountProfile,
      providerId,
      bridgeLaunch,
      cwd,
      selectedModel,
      contributedEnv,
    }) {
      const selectedProfile = resolveProviderAccountProfileSelector({
        accountBinding,
        accountProfile,
      });
      if (selectedProfile.kind === "registered" && accountBinding === null)
        throw new Error(
          "Registered account profiles require an accepted account binding",
        );
      if (accountBinding !== null && accountBinding.providerId !== providerId)
        throw new Error("Account binding belongs to another provider");
      await runtime.ensureProvider({ providerId, bridgeLaunch });
      const proc = providerProcesses.requireProviderProcess({
        processKey: resolveProviderProcessKey({ bridgeLaunch, providerId }),
        providerId,
      });
      const command = requireProviderRequestPlan({
        commandType: "model/list",
        plan: buildProviderCommandPlan(proc, {
          type: "model/list",
          accountBinding,
          ...(accountProfile === undefined && accountBinding === null
            ? {}
            : { accountProfile: selectedProfile }),
          ...(selectedModel === undefined ? {} : { selectedModel }),
          ...(cwd !== undefined
            ? { cwd }
            : accountBinding !== null
              ? { cwd: options.workspacePath }
              : {}),
          envVars: resolveContributedEnvironment(
            contributedEnv,
            options.shellEnv,
            bridgeLaunch,
          ),
        }),
        providerId,
      });
      const result = await sendCommand({
        proc,
        message: command,
        resultSchema: ignoredJsonRpcResultSchema,
      });
      let accountIdentity = requireAccountIdentityReceipt(
        accountBinding,
        result,
      );
      if (accountProfile !== undefined && accountIdentity === null) {
        accountIdentity = z
          .object({ accountIdentity: providerCurrentAccountIdentitySchema })
          .parse(result).accountIdentity;
        assertProviderAccountProfileIdentity(selectedProfile, accountIdentity);
      }
      return {
        ...proc.adapter.parseModelListResult(result),
        ...(accountIdentity === null ? {} : { accountIdentity }),
      };
    },

    async listCommands({ providerId, bridgeLaunch, cwd, contributedEnv }) {
      await runtime.ensureProvider({ providerId, bridgeLaunch });
      const proc = providerProcesses.requireProviderProcess({
        processKey: resolveProviderProcessKey({ bridgeLaunch, providerId }),
        providerId,
      });
      const plan = buildProviderCommandPlan(proc, {
        type: "commands/list",
        cwd,
        envVars: resolveContributedEnvironment(
          contributedEnv,
          options.shellEnv,
          bridgeLaunch,
        ),
      });
      if (plan.kind === "noop") {
        return { commands: [] };
      }
      return await sendCommand({
        proc,
        message: plan,
        resultSchema: commandListResultSchema,
      });
    },

    async providerAccountCurrent({
      providerId,
      bridgeLaunch,
      cwd,
      contributedEnv,
      accountBinding = null,
      accountProfile,
    }) {
      const selectedProfile = resolveProviderAccountProfileSelector({
        accountBinding,
        accountProfile,
      });
      if (accountBinding !== null && accountBinding.providerId !== providerId)
        throw new Error("Account binding belongs to another provider");
      await runtime.ensureProvider({ providerId, bridgeLaunch });
      const proc = providerProcesses.requireProviderProcess({
        processKey: resolveProviderProcessKey({ bridgeLaunch, providerId }),
        providerId,
      });
      const command = requireProviderRequestPlan({
        commandType: "provider/account/current",
        plan: buildProviderCommandPlan(proc, {
          type: "provider/account/current",
          cwd,
          accountBinding,
          accountProfile: selectedProfile,
          envVars: resolveContributedEnvironment(
            contributedEnv,
            options.shellEnv,
            bridgeLaunch,
          ),
        }),
        providerId,
      });
      const identity = await sendCommand({
        proc,
        message: command,
        resultSchema: providerCurrentAccountIdentitySchema,
      });
      assertProviderAccountProfileIdentity(selectedProfile, identity);
      if (
        accountBinding !== null &&
        !isDeepStrictEqual(identity, accountBinding.identity)
      )
        throw new Error(
          "The provider account does not match the accepted binding",
        );
      return identity;
    },

    providerAccountProfilesList(args) {
      return runProviderAccountProfilesCommand(
        args,
        { type: "provider/account/profiles/list" },
        providerAccountProfilesListResultSchema,
      );
    },

    providerAccountProfilesCreate(args) {
      return runProviderAccountProfilesCommand(
        args,
        { type: "provider/account/profiles/create" },
        providerAccountProfilesCreateResultSchema,
      );
    },

    providerAccountProfilesRevoke(args) {
      const profileId = providerAccountProfileIdSchema.parse(args.profileId);
      return runProviderAccountProfilesCommand(
        args,
        { type: "provider/account/profiles/revoke", profileId },
        providerAccountProfilesRevokeResultSchema,
      );
    },

    async providerHealth({ providerId, bridgeLaunch, cwd, contributedEnv }) {
      await runtime.ensureProvider({ providerId, bridgeLaunch });
      const proc = providerProcesses.requireProviderProcess({
        processKey: resolveProviderProcessKey({ bridgeLaunch, providerId }),
        providerId,
      });
      const plan = buildProviderCommandPlan(proc, {
        type: "provider/health",
        ...(cwd !== undefined ? { cwd } : {}),
        envVars: resolveContributedEnvironment(
          contributedEnv,
          options.shellEnv,
          bridgeLaunch,
        ),
      });
      if (plan.kind === "noop") {
        return { supported: false };
      }
      return await sendCommand({
        proc,
        message: plan,
        resultSchema: providerHealthResultSchema,
      });
    },

    async providerQuotaReset({ providerId, request }) {
      if (providerId !== "codex" || !runtime.hasThread(request.threadId))
        return { supported: false, reason: "session_unavailable" };
      assertProviderSessionFinalized(request.threadId);
      if (
        threadIdentityRegistry.resolveProviderForThread(request.threadId) !==
        "codex"
      )
        return { supported: false, reason: "binding_changed" };
      const proc = requireProviderProcessForThread(request.threadId);
      const plan = buildProviderCommandPlan(proc, {
        type: "provider/quota/reset",
        request,
      });
      if (plan.kind === "noop")
        return { supported: false, reason: "unsupported_contract" };
      return await sendCommand({
        proc,
        message: plan,
        resultSchema: quotaNativeAnswerSchema,
      });
    },
    async providerUsage({ providerId, bridgeLaunch, cwd, profileBinding }) {
      if (
        profileBinding &&
        (providerId !== "codex" ||
          profileBinding.providerId !== providerId ||
          profileBinding.identity.profile.kind !== "registered")
      )
        throw Error("Invalid profile");
      await runtime.ensureProvider({ providerId, bridgeLaunch });
      const proc = providerProcesses.requireProviderProcess({
        processKey: resolveProviderProcessKey({ bridgeLaunch, providerId }),
        providerId,
      });
      const plan = profileBinding
        ? {
            kind: "request" as const,
            method: "provider/account/usage",
            params: { providerId, accountBinding: profileBinding },
          }
        : buildProviderCommandPlan(proc, {
            type: "provider/usage",
            ...(cwd !== undefined ? { cwd } : {}),
          });
      if (plan.kind === "noop") {
        return { supported: false };
      }
      return await sendCommand({
        proc,
        message: plan,
        resultSchema: providerUsageResultSchema,
      });
    },

    async providerInstallationStatus({
      providerId,
      bridgeLaunch,
      cwd,
      requirement,
      checkUpdates = true,
      contributedEnv,
    }) {
      await runtime.ensureProvider({ providerId, bridgeLaunch });
      const proc = providerProcesses.requireProviderProcess({
        processKey: resolveProviderProcessKey({ bridgeLaunch, providerId }),
        providerId,
      });
      const plan = requireProviderRequestPlan({
        commandType: "provider/installation/status",
        plan: buildProviderCommandPlan(proc, {
          type: "provider/installation/status",
          checkUpdates,
          ...(cwd !== undefined ? { cwd } : {}),
          ...(requirement !== undefined ? { requirement } : {}),
          envVars: resolveContributedEnvironment(
            contributedEnv,
            options.shellEnv,
            bridgeLaunch,
          ),
        }),
        providerId,
      });
      return await sendCommand({
        proc,
        message: plan,
        resultSchema: providerInstallationStatusSchema,
      });
    },

    async providerInstallationRun({
      providerId,
      bridgeLaunch,
      cwd,
      action,
      contributedEnv,
    }) {
      await runtime.ensureProvider({ providerId, bridgeLaunch });
      const proc = providerProcesses.requireProviderProcess({
        processKey: resolveProviderProcessKey({ bridgeLaunch, providerId }),
        providerId,
      });
      const plan = requireProviderRequestPlan({
        commandType: "provider/installation/run",
        plan: buildProviderCommandPlan(proc, {
          type: "provider/installation/run",
          action,
          ...(cwd !== undefined ? { cwd } : {}),
          envVars: resolveContributedEnvironment(
            contributedEnv,
            options.shellEnv,
            bridgeLaunch,
          ),
        }),
        providerId,
      });
      return await sendCommand({
        proc,
        message: plan,
        resultSchema: providerInstallationRunResultSchema,
      });
    },

    listRunningProviders() {
      return providerProcesses.listRunningProviders();
    },

    getActiveTurnId(threadId) {
      return turnState.getActiveTurnId(threadId);
    },

    getActiveTurnRequestIds(threadId) {
      return turnState.getActiveTurnRequestIds(threadId);
    },

    waitForActiveTurn(threadId, args) {
      if (!threadMayStartTurn(threadId)) {
        return Promise.resolve(null);
      }
      return turnState.waitForActiveTurn({
        threadId,
        timeoutMs: args.timeoutMs,
      });
    },

    getProviderSession(threadId) {
      return threadIdentityRegistry.getProviderSession(threadId);
    },

    async reapIdleProviderSessions({ idleForMs, nowMs, runThreadExclusive }) {
      const reapedSessions: ReapedIdleProviderSession[] = [];
      for (const threadId of [...threadRuntimeConfigs.keys()]) {
        const release = async (): Promise<ReapedIdleProviderSession | null> => {
          const candidate = findReapableIdleProviderSession({
            idleForMs,
            nowMs,
            threadId,
          });
          if (!candidate) {
            return null;
          }

          try {
            providerProcesses.requireProviderProcess({
              processKey: candidate.runtimeConfig.processKey,
              providerId: candidate.runtimeConfig.providerId,
            });
          } catch {
            return null;
          }
          if (backgroundWorkState.hasOpenThreadWork(candidate.threadId)) {
            return null;
          }

          try {
            await runtime.stopThread({ threadId: candidate.threadId });
          } catch (error) {
            options.onStderr?.(
              `Provider session release failed for ${candidate.threadId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
            return null;
          }
          return {
            idleForMs: Math.max(0, nowMs - candidate.idleSinceMs),
            providerId: candidate.runtimeConfig.providerId,
            providerThreadId: candidate.providerThreadId,
            threadId: candidate.threadId,
          };
        };
        const reaped = runThreadExclusive
          ? await runThreadExclusive(threadId, release)
          : await release();
        if (reaped) {
          reapedSessions.push(reaped);
        }
      }

      return { reapedSessions };
    },

    hasThread(threadId) {
      return threadIdentityRegistry.getProviderSession(threadId) !== null;
    },

    getLiveThreadIds() {
      return [
        ...new Set([
          ...turnState.getActiveThreadIds(),
          ...pendingTurnStarts.keys(),
        ]),
      ].filter(
        (threadId) =>
          ![...providerSessionLeases.values()].some(
            (lease) =>
              threadId === lease.stagingThreadId ||
              threadId === lease.retiredThreadId,
          ),
      );
    },

    hasOpenBackgroundWork() {
      return backgroundWorkState.hasOpenWork();
    },

    hasPendingProviderSessionTransition() {
      return providerSessionLeases.size > 0;
    },

    listOpenBackgroundWork() {
      return backgroundWorkState
        .listOpenWork()
        .filter(
          (work) =>
            ![...providerSessionLeases.values()].some(
              (lease) =>
                work.threadId === lease.stagingThreadId ||
                work.threadId === lease.retiredThreadId,
            ),
        );
    },

    async shutdown() {
      clearInterval(turnStartWatchdogTimer);
      await Promise.all(
        [...stagedThreadRewinds.keys()].map((leaseId) =>
          discardStagedThreadRewind(leaseId),
        ),
      );
      idleProviderSessionSinceMsByThreadId.clear();
      pendingTurnStarts.clear();
      threadOperationCounts.clear();
      threadGoalState.clear();
      turnState.clear();
      threadEventGrammar.clear();
      const providerSources = new Map(
        [...threadRuntimeConfigs].map(([threadId, config]) => [
          threadId,
          {
            providerId: config.providerId,
            providerSessionId: config.providerSessionId,
          },
        ]),
      );
      await providerProcesses.shutdown();
      for (const event of backgroundWorkState.settleAll()) {
        const source = providerSources.get(event.threadId);
        if (source !== undefined) emitRuntimeEvent(event, source);
      }
      providerSessionLeases.clear();
      providerSessionPins.clear();
      for (const threadId of preparedSessionEvents.keys())
        suppressedThreadEventIds.delete(threadId);
      preparedSessionEvents.clear();
    },
  };

  return runtime;
}
