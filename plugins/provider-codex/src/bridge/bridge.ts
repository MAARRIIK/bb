#!/usr/bin/env node
import { profileUsageWindows } from "./profile-usage.js";
import { experimental_providerAccountBindingSnapshotSchema as profileBindingSchema } from "@get-bb/plugin-sdk/provider-bridge";
import { createLiveQuotaResetHandler } from "./live-quota-reset.js";
import { internal_DO_NOT_USE_quotaNativeRequestSchema } from "@get-bb/plugin-sdk/provider-bridge";
import { maxConcurrentSubagentsSchema } from "../subagent-limits.js";

import { experimental_selectedSkillMentions as selectedSkillMentions } from "@get-bb/plugin-sdk/provider-bridge";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  isStandaloneBuiltinCompactCommand,
  type DynamicTool,
  type PromptInput,
  type ThreadDelta,
  type ProviderRateLimitState,
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
  initializeParamsSchema,
  modelListParamsSchema,
  providerInstallationRunParamsSchema,
  providerInstallationStatusParamsSchema,
  providerMaintenanceParamsSchema,
  experimental_providerAccountCurrentParamsSchema as providerAccountCurrentParamsSchema,
  experimental_providerAccountProfilesListParamsSchema as accountProfilesListParamsSchema,
  experimental_providerAccountProfilesCreateParamsSchema as accountProfilesCreateParamsSchema,
  experimental_providerAccountProfilesRevokeParamsSchema as accountProfilesRevokeParamsSchema,
  experimental_resolveProviderAccountProfileSelector as resolveAccountProfile,
  skillsConfigureParamsSchema,
  threadArchiveParamsSchema,
  threadDiscardParamsSchema,
  threadForkParamsSchema,
  threadGoalClearParamsSchema,
  threadNameSetParamsSchema,
  threadResumeParamsSchema,
  threadStartParamsSchema,
  threadStopParamsSchema,
  threadUnarchiveParamsSchema,
  turnStartParamsSchema,
  turnSteerParamsSchema,
  type BridgeExecutionOptions,
  type InitializeResult,
  bridgeRequestEnvelopeSchema,
  createBridgeIo,
  createBridgeLineHandler,
  decodeBridgeJsonRpcResponse,
  runBridgeRequest,
  experimental_buildProviderCliEnv as buildProviderCliEnv,
  type BridgeJsonRpcResponse,
  type DecodedInteractiveRequest,
  type PreparedProviderCommandDispatch,
  type ProviderRuntimeEvent,
  experimental_defineProviderBridge,
  experimental_unansweredInteractionErrorMessage,
  experimental_unansweredInteractionWarning,
  experimental_compareVersions as compareVersions,
  type UnansweredInteractionCause,
  experimental_versionFrom as versionFrom,
  type ProviderRecoveryHint,
} from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";
import {
  CodexBoundAccountError,
  FrozenCodexAccount,
  codexBoundLaunchArguments,
  prepareCodexAccountEnvironment,
  assertPreparedCodexAccountEnvironment,
  requireCodexBoundVersion,
  validateCodexNativeConfiguration,
  type PreparedCodexAccountEnvironment,
} from "./bound-account.js";
import {
  CodexAccountProfileRegistry,
  CodexAccountProfileError,
} from "./account-profiles.js";

import {
  internal_DO_NOT_USE_isProviderAuthWorker,
  internal_DO_NOT_USE_recordProviderAuthMetadata,
} from "@get-bb/plugin-sdk/provider-bridge";
import {
  CodexProfileSignInBridge,
  isCodexProfileSignInMethod,
  type CodexProfileSignInBridgeStartup,
} from "./account-profile-sign-in-bridge.js";

let signInStartup: CodexProfileSignInBridgeStartup | null = null;
const profileSignInBridge = new CodexProfileSignInBridge({
  isAuthWorker: internal_DO_NOT_USE_isProviderAuthWorker,
  startup: () => signInStartup,
  resolveLaunch: resolveAppServerLaunch,
  recordMetadata: internal_DO_NOT_USE_recordProviderAuthMetadata,
});

let bridgeDataDir: string | null = null;
let accountProfileRegistry: Promise<CodexAccountProfileRegistry> | null = null;

async function registeredAccountProfiles() {
  if (bridgeDataDir === null)
    throw new CodexBoundAccountError("profile_unavailable");
  accountProfileRegistry ??= CodexAccountProfileRegistry.open(bridgeDataDir);
  try {
    return await accountProfileRegistry;
  } catch {
    throw new CodexBoundAccountError("profile_unavailable");
  }
}

import { resumeWithProviderMigration } from "./provider-migration.js";
import {
  CODEX_GOAL_EXTENSION_KIND,
  CODEX_MACOS_PERMISSION_EXTENSION_KIND,
  codexGoalStateSchema,
  summarizeCodexMacOsPermissions,
  type CodexGoal,
  type CodexGoalStatus,
} from "../extension-kinds.js";
import {
  buildCodexInteractiveResult,
  decodeCodexInteractiveRequest,
  extractCodexMacOsPermissionRequest,
  isCodexQuestionRequestMethod,
  type CodexInteractiveResponse,
  type CodexMacOsPermissionRequest,
} from "../interactive-requests.js";
import {
  CODEX_DAYBREAK_OPTION_ID,
  codexDaybreakOption,
  cyberProgramForTurn,
  parseModelCatalog,
  type CodexCyberProgram,
  type CodexModelCatalog,
} from "../models.js";
import { resolveCodexMcpElicitationAppIcon } from "../mcp-elicitation-host.js";
import { macOsPermissionPresentation } from "../presentation.js";
import {
  codexThreadGoalSchema,
  codexTurnSchema,
  codexRateLimitReadResponseSchema,
} from "../schemas.js";
import {
  resolveCodexInstructionOverrides,
  toCodexDynamicTools,
  toCodexPermissionSettings,
  toCodexServiceTier,
  toCodexUserInput,
  type BbThreadForkParams,
  type BbThreadStartParams,
  type CodexSessionOptions,
} from "../session-params.js";
import type { ThreadResumeParams } from "../generated/codex-app-server/schema/v2/ThreadResumeParams.js";
import {
  createCodexEventTranslator,
  type CodexEventTranslator,
} from "../translator.js";
import {
  createCodexAppServerConnection,
  CodexAppServerExitedError,
  CodexAppServerRpcError,
  type CodexAppServerConnection,
  type CodexAppServerExitInfo,
  type CodexAppServerRequestResponder,
} from "./app-server-connection.js";
import {
  getCodexProviderHealth,
  getCodexProviderInstallationRun,
  getCodexProviderInstallationStatus,
  getCodexProviderUsage,
} from "./provider-maintenance.js";

type BbThreadResumeParams = ThreadResumeParams & { excludeTurns: boolean };

const codexBridgeCommandSchema = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("provider/quota/reset"),
    params: internal_DO_NOT_USE_quotaNativeRequestSchema,
  }),
  z.object({
    method: z.literal("initialize"),
    params: initializeParamsSchema,
  }),
  z.object({ method: z.literal("model/list"), params: modelListParamsSchema }),
  z.object({
    method: z.literal("provider/account/current"),
    params: providerAccountCurrentParamsSchema,
  }),
  z.object({
    method: z.literal("provider/account/profiles/list"),
    params: accountProfilesListParamsSchema,
  }),
  z.object({
    method: z.literal("provider/account/profiles/create"),
    params: accountProfilesCreateParamsSchema,
  }),
  z.object({
    method: z.literal("provider/account/profiles/revoke"),
    params: accountProfilesRevokeParamsSchema,
  }),
  z.object({
    method: z.literal("provider/health"),
    params: providerMaintenanceParamsSchema,
  }),
  z.object({
    method: z.literal("provider/account/usage"),
    params: z.strictObject({
      providerId: z.literal("codex"),
      accountBinding: profileBindingSchema,
    }),
  }),
  z.object({
    method: z.literal("provider/usage"),
    params: providerMaintenanceParamsSchema,
  }),
  z.object({
    method: z.literal("provider/installation/status"),
    params: providerInstallationStatusParamsSchema,
  }),
  z.object({
    method: z.literal("provider/installation/run"),
    params: providerInstallationRunParamsSchema,
  }),
  z.object({
    method: z.literal("thread/start"),
    params: threadStartParamsSchema,
  }),
  z.object({
    method: z.literal("thread/resume"),
    params: threadResumeParamsSchema,
  }),
  z.object({
    method: z.literal("thread/fork"),
    params: threadForkParamsSchema,
  }),
  z.object({ method: z.literal("turn/start"), params: turnStartParamsSchema }),
  z.object({ method: z.literal("turn/steer"), params: turnSteerParamsSchema }),
  z.object({
    method: z.literal("thread/stop"),
    params: threadStopParamsSchema,
  }),
  z.object({
    method: z.literal("thread/discard"),
    params: threadDiscardParamsSchema,
  }),
  z.object({
    method: z.literal("thread/name/set"),
    params: threadNameSetParamsSchema,
  }),
  z.object({
    method: z.literal("thread/archive"),
    params: threadArchiveParamsSchema,
  }),
  z.object({
    method: z.literal("thread/unarchive"),
    params: threadUnarchiveParamsSchema,
  }),
  z.object({
    method: z.literal("thread/goal/clear"),
    params: threadGoalClearParamsSchema,
  }),
  z.object({
    method: z.literal("skills/configure"),
    params: skillsConfigureParamsSchema,
  }),
]);

type CodexBridgeCommand = z.infer<typeof codexBridgeCommandSchema>;

const codexBridgeCommandMethodValues = codexBridgeCommandSchema.options.map(
  (option) => option.shape.method.value,
);

type DecodedCodexBridgeRequest =
  | { kind: "request"; request: CodexBridgeCommand & { id: string | number } }
  | { kind: "unknown-method"; id: string | number; method: string }
  | {
      kind: "invalid-params";
      id: string | number;
      method: string;
      issues: string;
    }
  | { kind: "ignored" };

function decodeCodexBridgeJsonRpcRequest(
  raw: unknown,
): DecodedCodexBridgeRequest {
  const envelope = bridgeRequestEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    return { kind: "ignored" };
  }

  const command = codexBridgeCommandSchema.safeParse({
    method: envelope.data.method,
    params: envelope.data.params ?? {},
  });
  if (command.success) {
    return {
      kind: "request",
      request: { ...command.data, id: envelope.data.id },
    };
  }
  if (
    !(codexBridgeCommandMethodValues as readonly string[]).includes(
      envelope.data.method,
    )
  ) {
    return {
      kind: "unknown-method",
      id: envelope.data.id,
      method: envelope.data.method,
    };
  }
  return {
    kind: "invalid-params",
    id: envelope.data.id,
    method: envelope.data.method,
    issues: command.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; "),
  };
}

interface BridgeNotification {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
}

interface BridgeRuntimeRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params: Record<string, unknown>;
}

const { send, sendResult, sendError } = createBridgeIo<
  BridgeNotification | BridgeRuntimeRequest
>();

function sendNotification(
  method: string,
  params: Record<string, unknown>,
): void {
  send({ jsonrpc: "2.0", method, params });
}

const pendingRuntimeRequests = new Map<
  number,
  (response: BridgeJsonRpcResponse) => void
>();
let runtimeRequestIdCounter = 0;

function sendRuntimeRequest(
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  runtimeRequestIdCounter += 1;
  const requestId = runtimeRequestIdCounter;
  const responsePromise = new Promise<unknown>(
    (resolveResponse, rejectResponse) => {
      const abort = (): void => {
        if (!pendingRuntimeRequests.delete(requestId)) return;
        sendNotification(BRIDGE_NOTIFICATION_METHODS.requestCancelled, {
          requestId,
        });
        rejectResponse(new Error("codex withdrew the request"));
      };
      signal.addEventListener("abort", abort, { once: true });
      pendingRuntimeRequests.set(requestId, (response) => {
        signal.removeEventListener("abort", abort);
        if ("error" in response) {
          rejectResponse(
            new Error(response.error.message ?? "Runtime request failed"),
          );
          return;
        }
        resolveResponse(response.result);
      });
    },
  );
  send({ jsonrpc: "2.0", id: requestId, method, params });
  return responsePromise;
}

const CODEX_APP_SERVER_COMMAND_ENV = "BB_CODEX_BRIDGE_APP_SERVER_COMMAND";
const CODEX_APP_SERVER_ARGS_ENV = "BB_CODEX_BRIDGE_APP_SERVER_ARGS";
const CODEX_POOL_BASE_URL_ENV = "CODEX_OPENAI_BASE_URL";
const CODEX_POOL_AUTH_TOKEN_ENV = "CODEX_POOL_AUTH_TOKEN";

const CODEX_INITIALIZE_PARAMS = {
  clientInfo: { name: "bb", version: "1.0.0", title: null },
  capabilities: { experimentalApi: true },
};

const CHILD_REQUEST_TIMEOUT_MS = 60_000;
const RATE_LIMIT_RECOVERY_TIMEOUT_MS = 5_000;
const INTERRUPT_SETTLEMENT_TIMEOUT_MS = 5_000;
const CODEX_ARCHIVED_SESSION_ERROR_PATTERN =
  /\b(?:session|thread)\s+\S+\s+is archived\b/i;
const CODEX_ACTIVE_WRITER_ERROR_PATTERN =
  /\bthread\s+\S+\s+already has an active writer\b/i;
const CODEX_ACTIVE_WRITER_RETRY_DELAYS_MS = [100, 400, 1_000] as const;
const CODEX_ALREADY_ARCHIVED_ERROR_PATTERN =
  /\bno rollout found for thread id\b/i;
const CODEX_NOT_ARCHIVED_ERROR_PATTERN =
  /\bno archived rollout found for thread id\b/i;
const CODEX_EMPTY_ROLLOUT_RENAME_ERROR_PATTERN = /\brollout at .+ is empty\b/i;
const CODEX_RENAME_RETRY_DELAYS_MS = [50, 200] as const;
const CODEX_AUTH_REQUIRED_TEXT_PATTERN =
  /\b(?:40[13]|auth(?:entication|orization)?|unauthori[sz]ed)\b/i;
const CODEX_RATE_LIMITED_TEXT_PATTERN =
  /\b(?:429|credits?|quota|rate[-\s]?limit(?:ed)?|usage limit)\b/i;

function classifyTerminalAccountError(
  delta: Extract<ThreadDelta, { kind: "provider.error" }>,
): "authRequired" | "rateLimited" | null {
  const category = delta.errorInfo?.category;
  if (category === "unauthorized") {
    return "authRequired";
  }
  if (category === "rate-limit") {
    return "rateLimited";
  }
  if (category !== undefined && category !== "unknown") {
    return null;
  }
  const text = [delta.message, delta.detail]
    .filter((part) => part !== undefined)
    .join("\n");
  if (CODEX_AUTH_REQUIRED_TEXT_PATTERN.test(text)) {
    return "authRequired";
  }
  if (CODEX_RATE_LIMITED_TEXT_PATTERN.test(text)) {
    return "rateLimited";
  }
  return null;
}

function archivedSessionHint(message: string): ProviderRecoveryHint | null {
  return CODEX_ARCHIVED_SESSION_ERROR_PATTERN.test(message)
    ? { kind: "sessionArchived", message, retryable: true }
    : null;
}

async function delay(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}
const MISSING_CODEX_CLI_GUIDANCE =
  "bb could not find the Codex CLI on this machine. Install Codex (https://developers.openai.com/codex/cli) or put `codex` on PATH, then retry.";

export function resolveAppServerLaunch(env: NodeJS.ProcessEnv): {
  command: string;
  args: string[];
} {
  const command = env[CODEX_APP_SERVER_COMMAND_ENV];
  const rawArgs = env[CODEX_APP_SERVER_ARGS_ENV];
  const args = command
    ? rawArgs
      ? z.array(z.string()).parse(JSON.parse(rawArgs))
      : []
    : ["app-server"];
  const poolBaseUrl = env[CODEX_POOL_BASE_URL_ENV];
  const poolToken = env[CODEX_POOL_AUTH_TOKEN_ENV];
  if (!poolBaseUrl || !poolToken) return { command: command ?? "codex", args };
  return {
    command: command ?? "codex",
    args: [
      ...args,
      "-c",
      'model_provider="bb-account-pool"',
      "-c",
      'model_providers.bb-account-pool.name="OpenAI"',
      "-c",
      `model_providers.bb-account-pool.base_url=${JSON.stringify(poolBaseUrl)}`,
      "-c",
      'model_providers.bb-account-pool.wire_api="responses"',
      "-c",
      "model_providers.bb-account-pool.requires_openai_auth=true",
      "-c",
      "model_providers.bb-account-pool.supports_websockets=false",
      "-c",
      'model_providers.bb-account-pool.env_http_headers.x-bb-account-pool-token="CODEX_POOL_AUTH_TOKEN"',
    ],
  };
}

function isCodexSpawnFailure(error: unknown): boolean {
  return error instanceof CodexAppServerExitedError && error.spawnFailed;
}

function describeCodexLaunchError(error: unknown): string {
  if (error instanceof CodexBoundAccountError) return error.message;
  if (isCodexSpawnFailure(error)) {
    return MISSING_CODEX_CLI_GUIDANCE;
  }
  return error instanceof Error ? error.message : String(error);
}

interface CodexSessionConstruction {
  cwd: string;
  instructionMode: "append" | "replace";
  dynamicTools: DynamicTool[] | undefined;
}

interface ResponseOpenedTurn {
  nativeStarted: boolean;
  waiters: Array<(started: boolean) => void>;
}

const codexTurnNotificationPeekSchema = z
  .object({
    threadId: z.string(),
    turn: z.object({ id: z.string() }).passthrough(),
  })
  .passthrough();

interface UnopenedDispatch {
  clientRequestId: TurnStartParamsShape["clientRequestId"];
  prepared: PreparedProviderCommandDispatch;
}

interface PendingCompactionDispatch extends UnopenedDispatch {
  accepted: boolean;
  outcome: UnopenedDispatchOutcome | null;
}

type UnopenedDispatchOutcome =
  | { status: "completed" }
  | { status: "failed"; error: { message: string } };

const codexThreadStatusChangedParamsSchema = z
  .object({
    threadId: z.string(),
    status: z.object({ type: z.string() }).passthrough(),
  })
  .passthrough();

interface CodexBridgeSession {
  bbThreadId: string;
  codexThreadId: string | null;
  serial: number;
  connection: CodexAppServerConnection | null;
  stopControls: {
    pauseGoal(threadId: string): Promise<CodexGoal>;
    interruptTurn(threadId: string, turnId: string): Promise<void>;
  } | null;
  boundAccount: FrozenCodexAccount | null;
  accountBinding: BridgeExecutionOptions["accountBinding"];
  translator: CodexEventTranslator;
  construction: CodexSessionConstruction;
  constructionSignature: string;
  environmentHash: string;
  hasSubmittedTurn: boolean;
  turnPermissionSettings: ReturnType<typeof toCodexPermissionSettings>;
  openCodexTurnIds: Set<string>;
  nativeOpenTurnsByThreadId: Map<string, Set<string>>;
  responseOpenedTurns: Map<string, ResponseOpenedTurn>;
  unopenedCompactionDispatches: PendingCompactionDispatch[];
  turnSettledWaiters: Map<string, Array<() => void>>;
  awaitingReplayedUsage: boolean;
  identityAnnounced: boolean;
  identityRequestId: string | undefined;
  pendingPreIdentityDeltas: ThreadDelta[];
  turnRateLimits: ProviderRateLimitState | null;
  quotaRecoveryAttempted: boolean;
  quotaRecoveryAllowed: boolean;
  rebuildBeforeNextTurnReason: string | null;
  daybreakEnabled: boolean | null;
  modelCatalog: Promise<CodexModelCatalog | null> | null;
  publishedSessionOptions: string | null;
  closing: boolean;
  previousChildExit: Promise<void> | null;
  releasePromise: Promise<void> | null;
  goalStatus: CodexGoalStatus | null;
  stopsRequested: number;
  stopping: boolean;
  metadataAbortController: AbortController;
  pendingChildRequests: Map<string | number, AbortController>;
}

const sessionsByBbThreadId = new Map<string, CodexBridgeSession>();
const quotaBridgeEpoch = randomUUID(),
  quotaBridgeGeneration = Date.now();
const quotaConnectionLeases = new WeakMap<
  CodexAppServerConnection,
  {
    leaseId: string;
    generation: number;
    ownerId: string;
    connectionEpoch: string;
  }
>();
let quotaConnectionCounter = 0;
const handleQuotaReset = createLiveQuotaResetHandler((threadId) => {
  const session = sessionsByBbThreadId.get(threadId);
  if (
    !session?.connection ||
    !session.boundAccount ||
    !session.accountBinding ||
    session.closing ||
    session.stopping
  )
    return null;
  const connection = session.connection,
    binding = session.accountBinding;
  let transport = quotaConnectionLeases.get(connection);
  if (!transport) {
    quotaConnectionCounter++;
    transport = {
      leaseId: quotaBridgeEpoch + ":" + quotaConnectionCounter,
      generation: quotaBridgeGeneration + quotaConnectionCounter,
      ownerId: quotaBridgeEpoch,
      connectionEpoch: randomUUID(),
    };
    quotaConnectionLeases.set(connection, transport);
  }
  return {
    connection,
    scope: {
      binding,
      accountRef: "openai:chatgpt:" + binding.identity.account.id,
      transport,
      native: {
        cliVersion: childVersions.get(connection) ?? null,
        platform: process.platform + "-" + process.arch,
        binarySha256: null,
      },
    },
    assertCurrent: async () => {
      if (
        sessionsByBbThreadId.get(threadId) !== session ||
        session.connection !== connection ||
        session.stopping ||
        session.closing
      )
        throw new Error("Quota session changed");
      await session.boundAccount?.assertProfileCurrent();
      if (
        sessionsByBbThreadId.get(threadId) !== session ||
        session.connection !== connection ||
        session.stopping ||
        session.closing
      )
        throw new Error("Quota session changed");
    },
  };
});

const pendingConstructions = new Map<
  string,
  { controller: AbortController; settled: Promise<void> }
>();
const maintenanceConnections = new Set<CodexAppServerConnection>();
const childVersions = new WeakMap<CodexAppServerConnection, string | null>();
let sessionSerialCounter = 0;
let configuredSkillExtraRoots: string[] | null = null;

const LEGACY_BRIDGE_MINTED_ID_PATTERN = /^bt[0-9a-f]{8}-\d+-/;

function stripLegacyBridgeIdPrefix(id: string): string {
  const match = LEGACY_BRIDGE_MINTED_ID_PATTERN.exec(id);
  return match ? id.slice(match[0].length) : id;
}

function currentSession(
  bbThreadId: string,
  serial: number,
): CodexBridgeSession | undefined {
  const session = sessionsByBbThreadId.get(bbThreadId);
  if (!session || session.serial !== serial || session.closing) {
    return undefined;
  }
  return session;
}

function releaseSession(session: CodexBridgeSession): Promise<void> {
  if (session.releasePromise !== null) {
    return session.releasePromise;
  }
  session.closing = true;
  session.boundAccount?.close();
  session.metadataAbortController.abort();
  if (sessionsByBbThreadId.get(session.bbThreadId) === session) {
    sessionsByBbThreadId.delete(session.bbThreadId);
  }
  withdrawChildRequests(session, session.pendingChildRequests.keys());
  const previousChildExit = session.previousChildExit;
  session.previousChildExit = null;
  const currentChildExit = session.connection?.kill() ?? Promise.resolve();
  session.connection = null;
  session.stopControls = null;
  const releasePromise =
    previousChildExit === null
      ? currentChildExit
      : Promise.all([previousChildExit, currentChildExit]).then(
          () => undefined,
        );
  session.releasePromise = releasePromise;
  return releasePromise;
}

const codexProviderOptionsSchema = z
  .object({
    memoryEnabled: z.boolean().optional(),
    providerSubagentsEnabled: z.boolean().optional(),
    managedNativeSubagentsDisabled: z.literal(true).optional(),
    maxConcurrentSubagents: maxConcurrentSubagentsSchema.optional(),
    additionalWorkspaceWriteRoots: z.array(z.string()).optional(),
  })
  .passthrough();

interface DecodedCodexOptions {
  sessionOptions: CodexSessionOptions;
  additionalWorkspaceWriteRoots: string[];
  daybreak: boolean | null;
}

function decodeCodexOptions(
  options: BridgeExecutionOptions,
): DecodedCodexOptions {
  const decoded = codexProviderOptionsSchema.parse(
    options.providerOptions ?? {},
  );
  return {
    sessionOptions: {
      ...options,
      ...(decoded.memoryEnabled !== undefined
        ? { memoryEnabled: decoded.memoryEnabled }
        : {}),
      ...(decoded.providerSubagentsEnabled !== undefined
        ? { providerSubagentsEnabled: decoded.providerSubagentsEnabled }
        : {}),
      ...(decoded.managedNativeSubagentsDisabled !== undefined
        ? {
            managedNativeSubagentsDisabled:
              decoded.managedNativeSubagentsDisabled,
          }
        : {}),
      ...(decoded.maxConcurrentSubagents !== undefined
        ? { maxConcurrentSubagents: decoded.maxConcurrentSubagents }
        : {}),
    },
    additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots ?? [],
    daybreak: requestedDaybreak(options),
  };
}

function requestedDaybreak(options: BridgeExecutionOptions): boolean | null {
  const requested = options.sessionOptions?.[CODEX_DAYBREAK_OPTION_ID];
  return typeof requested === "boolean" ? requested : null;
}

function environmentHash(
  envVars: Readonly<Record<string, string>> | undefined,
): string {
  const entries = Object.entries(envVars ?? {}).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

function constructionSignature(
  cwd: string,
  sessionOptions: CodexSessionOptions,
  envHash: string,
): string {
  return JSON.stringify({
    cwd,
    reasoningLevel: sessionOptions.reasoningLevel ?? null,
    memoryEnabled: sessionOptions.memoryEnabled ?? null,
    providerSubagentsEnabled: sessionOptions.providerSubagentsEnabled ?? null,
    managedNativeSubagentsDisabled:
      sessionOptions.managedNativeSubagentsDisabled ?? null,
    maxConcurrentSubagents: sessionOptions.maxConcurrentSubagents ?? null,
    envHash,
  });
}

function sendThreadDeltas(
  session: CodexBridgeSession,
  deltas: readonly ThreadDelta[],
): void {
  if (deltas.length === 0) {
    return;
  }
  const outDeltas: ThreadDelta[] = [];
  for (const delta of deltas) {
    if (delta.kind === "input.accepted") {
      session.unopenedCompactionDispatches =
        session.unopenedCompactionDispatches.filter(
          (dispatch) => dispatch.clientRequestId !== delta.clientRequestId,
        );
    }
    if (delta.kind === "provider.rateLimits") {
      session.turnRateLimits = delta.rateLimits;
    }
    if (
      delta.kind === "extension.state" &&
      delta.extensionKind === CODEX_GOAL_EXTENSION_KIND
    ) {
      const goal = codexGoalStateSchema.safeParse(delta.payload);
      if (goal.success) {
        session.goalStatus = goal.data?.status ?? null;
      }
    }
    if (delta.kind === "turn.open") {
      session.translator.resetRateLimits();
      session.turnRateLimits = null;
      session.quotaRecoveryAttempted = false;
      session.awaitingReplayedUsage = false;
      if (delta.providerTurnId !== undefined) {
        session.openCodexTurnIds.add(delta.providerTurnId);
      }
    }
    if (delta.kind === "turn.boundary" && delta.providerTurnId !== undefined) {
      settleCodexTurn(session, delta.providerTurnId);
    }
    if (session.awaitingReplayedUsage) {
      if (delta.kind === "usage") {
        continue;
      }
      if (delta.kind === "contextWindow") {
        const { providerTurnId: _replayedTurnId, ...threadScoped } = delta;
        outDeltas.push(threadScoped);
        continue;
      }
    }
    outDeltas.push(delta);
  }
  if (!session.identityAnnounced) {
    session.pendingPreIdentityDeltas.push(...outDeltas);
    return;
  }
  sendNotification(THREAD_DELTA_NOTIFICATION_METHOD, {
    threadId: session.bbThreadId,
    deltas: outDeltas,
  });
}

function settleCodexTurn(
  session: CodexBridgeSession,
  providerTurnId: string,
): void {
  session.openCodexTurnIds.delete(providerTurnId);
  settleResponseOpenedTurn(session, providerTurnId);
  const waiters = session.turnSettledWaiters.get(providerTurnId);
  if (waiters !== undefined) {
    session.turnSettledWaiters.delete(providerTurnId);
    for (const resolve of waiters) resolve();
  }
}

function announceSessionIdentity(
  session: CodexBridgeSession,
  codexThreadId: string,
): void {
  if (session.codexThreadId === null) {
    session.codexThreadId = codexThreadId;
  }
  if (session.identityAnnounced) {
    return;
  }
  session.identityAnnounced = true;
  sendNotification(BRIDGE_NOTIFICATION_METHODS.threadIdentity, {
    threadId: session.bbThreadId,
    providerThreadId: codexThreadId,
    sessionRestorable: true,
    ...(session.identityRequestId === undefined
      ? {}
      : { identityRequestId: session.identityRequestId }),
  });
  const buffered = session.pendingPreIdentityDeltas;
  session.pendingPreIdentityDeltas = [];
  sendThreadDeltas(session, buffered);
}

const codexThreadStartedNotificationSchema = z
  .object({ thread: z.object({ id: z.string().min(1) }).passthrough() })
  .passthrough();

function toProviderRuntimeEvent(
  method: string,
  params: unknown,
): ProviderRuntimeEvent {
  return {
    jsonrpc: "2.0",
    method,
    ...(params !== undefined ? { params } : {}),
  } as ProviderRuntimeEvent;
}

const codexServerRequestResolvedSchema = z
  .object({ requestId: z.union([z.string(), z.number()]) })
  .passthrough();

async function handleChildNotification(
  bbThreadId: string,
  serial: number,
  method: string,
  params: unknown,
): Promise<void> {
  const session = currentSession(bbThreadId, serial);
  if (!session) {
    return;
  }
  if (method === "thread/started") {
    const parsed = codexThreadStartedNotificationSchema.safeParse(params);
    if (parsed.success) {
      announceSessionIdentity(session, parsed.data.thread.id);
    }
  }
  if (method === "thread/status/changed") {
    settleCompactionDispatchesWhenCodexIsNotRunning(session, params);
  }
  if (method === "serverRequest/resolved") {
    const parsed = codexServerRequestResolvedSchema.safeParse(params);
    if (parsed.success) {
      withdrawChildRequests(session, [parsed.data.requestId]);
    }
  }
  if (method === "turn/started" || method === "turn/completed") {
    const parsed = codexTurnNotificationPeekSchema.safeParse(params);
    if (parsed.success) {
      const { threadId, turn } = parsed.data;
      if (method === "turn/started") {
        const turns =
          session.nativeOpenTurnsByThreadId.get(threadId) ?? new Set<string>();
        turns.add(turn.id);
        session.nativeOpenTurnsByThreadId.set(threadId, turns);
        if (threadId === session.codexThreadId) {
          markResponseOpenedTurnNativelyStarted(session, turn.id);
        }
      } else {
        const turns = session.nativeOpenTurnsByThreadId.get(threadId);
        turns?.delete(turn.id);
        if (turns?.size === 0)
          session.nativeOpenTurnsByThreadId.delete(threadId);
      }
    }
  }
  const deltas = session.translator.translateEvent(
    toProviderRuntimeEvent(method, params),
  );
  if (session.stopping) {
    for (const delta of deltas) {
      if (delta.kind === "item.close" && delta.item.type === "delegation") {
        sendThreadDeltas(session, [delta]);
      } else if (delta.kind === "turn.boundary") {
        if (delta.status !== "failed") {
          sendThreadDeltas(session, [delta]);
        } else if (delta.providerTurnId !== undefined) {
          settleCodexTurn(session, delta.providerTurnId);
        }
      }
    }
    return;
  }
  const quotaFailure = deltas.some(
    (delta) =>
      delta.kind === "provider.error" &&
      delta.willRetry !== true &&
      delta.errorInfo?.category === "rate-limit",
  );
  const quota = session.turnRateLimits;
  const blockedWindows =
    quota?.windows.filter((window) => window.status === "blocked") ?? [];
  const quotaExplainsFailure =
    quota?.status === "blocked" &&
    (quota.kind !== "subscription-window" ||
      (blockedWindows.length > 0 &&
        blockedWindows.every(
          (window) =>
            window.resetsAtMs !== null && window.resetsAtMs > Date.now(),
        )));
  if (
    quotaFailure &&
    !quotaExplainsFailure &&
    !session.quotaRecoveryAttempted
  ) {
    session.quotaRecoveryAttempted = true;
    try {
      const snapshot =
        session.quotaRecoveryAllowed && session.connection !== null
          ? await session.connection.request({
              method: "account/rateLimits/read",
              params: { excludeResetCreditDetails: true },
              resultSchema: codexRateLimitReadResponseSchema,
              timeoutMs: RATE_LIMIT_RECOVERY_TIMEOUT_MS,
              signal: session.metadataAbortController.signal,
            })
          : null;
      if (currentSession(bbThreadId, serial) !== session || session.stopping)
        return;
      sendThreadDeltas(session, session.translator.recoverRateLimits(snapshot));
    } catch {
      if (currentSession(bbThreadId, serial) !== session || session.stopping)
        return;
      sendThreadDeltas(session, session.translator.recoverRateLimits(null));
    }
    if (currentSession(bbThreadId, serial) !== session || session.stopping)
      return;
  }
  sendThreadDeltas(session, deltas);
  for (const delta of deltas) {
    if (delta.kind === "provider.error" && delta.willRetry !== true) {
      emitTerminalAccountErrorHint(session, delta);
    }
  }
}

function emitTerminalAccountErrorHint(
  session: CodexBridgeSession,
  delta: Extract<ThreadDelta, { kind: "provider.error" }>,
): void {
  const kind = classifyTerminalAccountError(delta);
  if (kind === null) {
    return;
  }
  const message = delta.detail ?? delta.message;
  session.rebuildBeforeNextTurnReason =
    kind === "authRequired"
      ? "codex session restarted after an authentication failure so a new login can take effect."
      : "codex session restarted after a rate limit so a refreshed account state can take effect.";
  sendNotification(BRIDGE_NOTIFICATION_METHODS.providerRecovery, {
    threadId: session.bbThreadId,
    kind,
    message,
    retryable: false,
  });
}

const codexChildToolCallParamsSchema = z.object({
  threadId: z.string().min(1),
  turnId: z.union([z.string().min(1), z.null()]),
  callId: z.string().min(1),
  tool: z.string().min(1),
  arguments: z.unknown(),
});

function handleChildRequest(
  bbThreadId: string,
  serial: number,
  method: string,
  params: unknown,
  responder: CodexAppServerRequestResponder,
): void {
  const session = currentSession(bbThreadId, serial);
  if (!session || session.stopping) {
    responder.error(
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      "codex session is no longer current",
    );
    return;
  }

  if (method === BRIDGE_INBOUND_REQUEST_METHODS.toolCall) {
    const parsed = codexChildToolCallParamsSchema.safeParse(params);
    if (!parsed.success) {
      responder.error(
        BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
        `Invalid codex tool call params: ${parsed.error.message}`,
      );
      return;
    }
    const signal = trackChildRequest(session, responder.requestId);
    void sendRuntimeRequest(
      BRIDGE_INBOUND_REQUEST_METHODS.toolCall,
      {
        providerThreadId: session.codexThreadId ?? parsed.data.threadId,
        threadId: session.bbThreadId,
        turnId: parsed.data.turnId,
        callId: parsed.data.callId,
        tool: parsed.data.tool,
        arguments: parsed.data.arguments ?? {},
      },
      signal,
    )
      .then((result) => {
        responder.result(result);
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        responder.error(
          BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => untrackChildRequest(session, responder.requestId, signal));
    return;
  }

  const macOsPermission = extractCodexMacOsPermissionRequest({
    id: 0,
    method,
    params,
  });
  if (macOsPermission !== null) {
    sendThreadDeltas(session, [buildMacOsPermissionItemDelta(macOsPermission)]);
  }

  const stopsAtRequest = session.stopsRequested;
  const answerWithoutUser = (
    cause: UnansweredInteractionCause,
    response: CodexInteractiveResponse | null,
    errorCode: number = BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
  ): void => {
    if (
      currentSession(bbThreadId, serial) === session &&
      session.stopsRequested === stopsAtRequest
    ) {
      sendThreadDeltas(session, [
        experimental_unansweredInteractionWarning({
          cause,
          answer:
            response === null
              ? { kind: "error" }
              : { kind: "value", value: "cancel" },
        }),
      ]);
    }
    if (response === null) {
      responder.error(
        errorCode,
        experimental_unansweredInteractionErrorMessage(cause),
      );
      return;
    }
    responder.result(response);
  };

  let decoded: DecodedInteractiveRequest | null;
  try {
    decoded = decodeCodexInteractiveRequest({ id: 0, method, params });
  } catch (error) {
    answerWithoutUser(
      {
        kind: "unshowable-request",
        detail: error instanceof Error ? error.message : String(error),
      },
      null,
      BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
    );
    return;
  }
  if (decoded === null) {
    if (isCodexQuestionRequestMethod(method)) {
      answerWithoutUser(
        {
          kind: "unshowable-request",
          detail: `bb could not read the ${method} request`,
        },
        null,
        BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
      );
      return;
    }
    responder.error(
      BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
      `Unhandled codex request "${method}"`,
    );
    return;
  }
  const signal = trackChildRequest(session, responder.requestId);
  void resolveCodexMcpElicitationAppIcon(decoded)
    .then(async (request) => {
      if (currentSession(bbThreadId, serial) !== session) {
        responder.error(
          BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
          "codex session is no longer current",
        );
        return;
      }
      const [runtimeResult] = await Promise.allSettled([
        sendRuntimeRequest(
          BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
          {
            providerThreadId: session.codexThreadId ?? request.providerThreadId,
            threadId: session.bbThreadId,
            turnId: request.turnId,
            payload: request.payload,
          },
          signal,
        ),
      ]);
      if (signal.aborted) return;
      const result = buildCodexInteractiveResult(
        request.payload,
        runtimeResult,
      );
      if (result.kind === "unanswered") {
        answerWithoutUser(result.cause, result.response);
        return;
      }
      responder.result(result.response);
    })
    .catch((error: unknown) => {
      if (signal.aborted) return;
      answerWithoutUser(
        {
          kind: "runtime-error",
          message: error instanceof Error ? error.message : String(error),
        },
        null,
      );
    })
    .finally(() => untrackChildRequest(session, responder.requestId, signal));
}

function trackChildRequest(
  session: CodexBridgeSession,
  requestId: string | number,
): AbortSignal {
  const controller = new AbortController();
  session.pendingChildRequests.set(requestId, controller);
  return controller.signal;
}

function untrackChildRequest(
  session: CodexBridgeSession,
  requestId: string | number,
  signal: AbortSignal,
): void {
  if (session.pendingChildRequests.get(requestId)?.signal === signal) {
    session.pendingChildRequests.delete(requestId);
  }
}

function withdrawChildRequests(
  session: CodexBridgeSession,
  requestIds: Iterable<string | number>,
): void {
  for (const requestId of [...requestIds]) {
    const controller = session.pendingChildRequests.get(requestId);
    if (!controller) continue;
    session.pendingChildRequests.delete(requestId);
    controller.abort();
  }
}

function buildMacOsPermissionItemDelta(
  request: CodexMacOsPermissionRequest,
): ThreadDelta {
  return {
    kind: "item.close",
    key: {
      providerItemId: `${request.item.approvalItemId}:macos-permission`,
    },
    status: "completed",
    item: {
      type: "extension",
      kind: CODEX_MACOS_PERMISSION_EXTENSION_KIND,
      payload: request.item,
    },
    presentation: macOsPermissionPresentation(
      summarizeCodexMacOsPermissions(request.item.permissions),
    ),
    providerTurnId: request.turnId,
  };
}

function handleChildExit(
  bbThreadId: string,
  serial: number,
  info: CodexAppServerExitInfo,
): void {
  const session = currentSession(bbThreadId, serial);
  if (!session) {
    return;
  }
  session.connection = null;
  session.stopControls = null;
  withdrawChildRequests(session, session.pendingChildRequests.keys());

  const openTurnIds = [...session.openCodexTurnIds];
  const message = `codex app-server exited unexpectedly (code ${info.code ?? "null"}, signal ${info.signal ?? "null"})${info.stderrTail ? `: ${info.stderrTail}` : ""}`;
  sendThreadDeltas(
    session,
    openTurnIds.map((codexTurnId) => ({
      kind: "turn.boundary",
      providerTurnId: codexTurnId,
      status: "failed",
      error: { message },
    })),
  );
  session.openCodexTurnIds.clear();
  for (const codexTurnId of [...session.responseOpenedTurns.keys()]) {
    settleResponseOpenedTurn(session, codexTurnId);
  }
  const unopenedCompactions = session.unopenedCompactionDispatches;
  session.unopenedCompactionDispatches = [];
  for (const dispatch of unopenedCompactions) {
    if (!dispatch.accepted) continue;
    settleUnopenedDispatch(session, dispatch, {
      status: "failed",
      error: { message },
    });
  }
  sendNotification(BRIDGE_NOTIFICATION_METHODS.error, {
    threadId: session.bbThreadId,
    ...(session.codexThreadId !== null
      ? { providerThreadId: session.codexThreadId }
      : {}),
    message,
  });
  if (session.codexThreadId !== null) {
    sendThreadDeltas(
      session,
      session.translator.clearExitedChildThreadState({
        providerThreadId: session.codexThreadId,
      }),
    );
  }
}

function spawnChildConnection(callbacks: {
  envVars?: Readonly<Record<string, string>>;
  env?: Readonly<NodeJS.ProcessEnv>;
  cwd?: string;
  launchArguments?: string[];
  recordThreadId: string | null;
  onNotification: (method: string, params: unknown) => void;
  onRequest: (
    method: string,
    params: unknown,
    responder: CodexAppServerRequestResponder,
  ) => void;
  onExit: (info: CodexAppServerExitInfo) => void;
}): CodexAppServerConnection {
  const env = callbacks.env ?? buildProviderCliEnv(callbacks.envVars);
  const launch = resolveAppServerLaunch(env);
  const {
    envVars: _envVars,
    env: _env,
    cwd,
    launchArguments,
    ...connectionCallbacks
  } = callbacks;
  return createCodexAppServerConnection({
    command: launch.command,
    args: [...launch.args, ...(launchArguments ?? [])],
    cwd: cwd ?? process.cwd(),
    env,
    ...connectionCallbacks,
  });
}

const ignoredChildResultSchema = z.unknown();
const initializeChildResultSchema = z.object({
  userAgent: z.string().optional(),
});

async function initializeChild(
  connection: CodexAppServerConnection,
): Promise<boolean> {
  const result = await connection.request({
    method: "initialize",
    params: CODEX_INITIALIZE_PARAMS,
    resultSchema: initializeChildResultSchema,
    timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
  });
  if (configuredSkillExtraRoots !== null) {
    await connection.request({
      method: "skills/extraRoots/set",
      params: { extraRoots: configuredSkillExtraRoots },
      resultSchema: ignoredChildResultSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    });
  }
  const version = versionFrom(
    result.userAgent?.match(/^[^/\s]+\/(\S+)/)?.[1] ?? null,
  );
  childVersions.set(connection, version);
  return version !== null && compareVersions(version, "0.145.0") >= 0;
}

const codexThreadIdentityResultSchema = z
  .object({
    modelProvider: z.string().optional(),
    thread: z
      .object({
        id: z.string().min(1),
        daybreakEnabled: z.boolean().nullish().catch(null),
        modelProvider: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const SESSION_OPTIONS_STATE_KIND = "bb/session-options";
const SESSION_MODEL_CATALOG_TIMEOUT_MS = 10_000;

async function loadModelCatalog(
  connection: CodexAppServerConnection,
  timeoutMs: number,
): Promise<CodexModelCatalog> {
  const result = await connection.request({
    method: "model/list",
    params: {},
    resultSchema: ignoredChildResultSchema,
    timeoutMs,
  });
  const catalog = parseModelCatalog(result);
  const configuredModel = await connection
    .request({
      method: "config/read",
      params: {},
      resultSchema: z.object({
        config: z.object({ model: z.string().nullish() }),
      }),
      timeoutMs,
    })
    .then((configResult) => configResult.config.model)
    .catch(() => null);
  if (catalog.models.some((model) => model.model === configuredModel)) {
    for (const model of catalog.models) {
      model.isDefault = model.model === configuredModel;
    }
  }
  return catalog;
}

function loadSessionModelCatalog(
  connection: CodexAppServerConnection,
): Promise<CodexModelCatalog | null> {
  return loadModelCatalog(connection, SESSION_MODEL_CATALOG_TIMEOUT_MS).catch(
    () => null,
  );
}

function publishDaybreakState(
  session: CodexBridgeSession,
  catalog: CodexModelCatalog | null,
): void {
  if (session.closing || catalog === null || !catalog.daybreakAvailable) {
    return;
  }
  const payload = {
    options: [codexDaybreakOption(session.daybreakEnabled ?? false)],
  };
  const serialized = JSON.stringify(payload);
  if (session.publishedSessionOptions === serialized) {
    return;
  }
  session.publishedSessionOptions = serialized;
  sendThreadDeltas(session, [
    {
      kind: "extension.state",
      extensionKind: SESSION_OPTIONS_STATE_KIND,
      payload,
    },
  ]);
}

async function saveDaybreakChoice(
  session: CodexBridgeSession,
  connection: CodexAppServerConnection,
  codexThreadId: string,
  daybreakEnabled: boolean,
): Promise<void> {
  session.daybreakEnabled = daybreakEnabled;
  await connection
    .request({
      method: "thread/metadata/update",
      params: { threadId: codexThreadId, daybreakEnabled },
      resultSchema: ignoredChildResultSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `codex thread/metadata/update could not save the Daybreak choice: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    });
}

async function resolveTurnCyberAccessProgram(
  session: CodexBridgeSession,
  connection: CodexAppServerConnection,
  codexThreadId: string,
  decoded: DecodedCodexOptions,
): Promise<CodexCyberProgram | null> {
  if (
    decoded.daybreak !== null &&
    decoded.daybreak !== session.daybreakEnabled
  ) {
    await saveDaybreakChoice(
      session,
      connection,
      codexThreadId,
      decoded.daybreak,
    );
  }
  if (session.daybreakEnabled === null) {
    return null;
  }
  const catalog = await session.modelCatalog;
  publishDaybreakState(session, catalog);
  const model = decoded.sessionOptions.model;
  if (catalog === null || !catalog.daybreakAvailable || model === undefined) {
    return null;
  }
  return cyberProgramForTurn(
    catalog.cyberProgramsByModel.get(model) ?? [],
    session.daybreakEnabled,
  );
}

async function requestThreadConstructionWithWriterRetry(
  connection: CodexAppServerConnection,
  method: string,
  params: BbThreadStartParams | BbThreadResumeParams | BbThreadForkParams,
  beforeRequest?: () => Promise<void>,
): Promise<z.infer<typeof codexThreadIdentityResultSchema>> {
  const sendOnce = async (): Promise<
    z.infer<typeof codexThreadIdentityResultSchema>
  > => {
    await beforeRequest?.();
    const result = await connection.request({
      method,
      params,
      resultSchema: codexThreadIdentityResultSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    });
    await beforeRequest?.();
    return result;
  };
  for (const [
    retryIndex,
    retryDelayMs,
  ] of CODEX_ACTIVE_WRITER_RETRY_DELAYS_MS.entries()) {
    try {
      return await sendOnce();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!CODEX_ACTIVE_WRITER_ERROR_PATTERN.test(message)) {
        throw error;
      }
      process.stderr.write(
        `codex ${method} found an active rollout writer; retrying in ${retryDelayMs}ms (${retryIndex + 1}/${CODEX_ACTIVE_WRITER_RETRY_DELAYS_MS.length}).\n`,
      );
      await delay(retryDelayMs);
    }
  }
  return await sendOnce();
}

type CodexSessionConstructionRequest =
  | { kind: "start" }
  | { kind: "resume"; providerThreadId: string }
  | {
      kind: "fork";
      sourceProviderThreadId: string;
      sourceProviderCheckpointId?: string;
    };

interface ConstructThreadSessionArgs {
  threadId: string;
  identityRequestId?: string;
  cwd: string;
  options: BridgeExecutionOptions;
  instructionMode: "append" | "replace";
  dynamicTools?: DynamicTool[];
  request: CodexSessionConstructionRequest;
}

interface ConstructedCodexSession {
  session: CodexBridgeSession;
  codexThreadId: string;
}

async function constructThreadSession(
  args: ConstructThreadSessionArgs,
): Promise<ConstructedCodexSession> {
  requireExecutionAccountProfile(args.options);
  const controller = new AbortController();
  pendingConstructions.get(args.threadId)?.controller.abort();
  let settle!: () => void;
  const pending = {
    controller,
    settled: new Promise<void>((resolve) => {
      settle = resolve;
    }),
  };
  pendingConstructions.set(args.threadId, pending);
  const abort = () => {
    const session = sessionsByBbThreadId.get(args.threadId);
    if (session) void releaseSession(session);
  };
  controller.signal.addEventListener("abort", abort, { once: true });
  try {
    return await constructThreadSessionWithSignal(args, controller.signal);
  } finally {
    controller.signal.removeEventListener("abort", abort);
    if (pendingConstructions.get(args.threadId) === pending)
      pendingConstructions.delete(args.threadId);
    settle();
  }
}

function requireConstructionCurrent(signal: AbortSignal): void {
  if (signal.aborted)
    throw new CodexSessionReleasedError(
      new Error("Codex session construction was stopped"),
    );
}

async function constructThreadSessionWithSignal(
  args: ConstructThreadSessionArgs,
  signal: AbortSignal,
): Promise<ConstructedCodexSession> {
  requireConstructionCurrent(signal);
  const existing = sessionsByBbThreadId.get(args.threadId);
  const decoded = decodeCodexOptions(args.options);
  sessionSerialCounter += 1;
  const serial = sessionSerialCounter;
  const translator = createCodexEventTranslator({
    additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots,
  });
  translator.configureInjectedTools(
    (args.dynamicTools ?? []).map((tool) => ({
      name: tool.name,
      ...(tool.presentation === undefined
        ? {}
        : { presentation: tool.presentation }),
    })),
  );
  const accountBinding = args.options.accountBinding ?? null;
  const boundAccount =
    accountBinding === null
      ? null
      : await captureFrozenAccount(
          decoded.sessionOptions.envVars,
          args.cwd,
          accountBinding,
          signal,
          args.options.accountProfile,
        );
  if (signal.aborted) boundAccount?.close();
  requireConstructionCurrent(signal);
  const launchEnv =
    boundAccount?.prepared.env ??
    buildProviderCliEnv(decoded.sessionOptions.envVars);
  const poolSelected = Boolean(
    launchEnv[CODEX_POOL_BASE_URL_ENV] && launchEnv[CODEX_POOL_AUTH_TOKEN_ENV],
  );
  const envHash = environmentHash(decoded.sessionOptions.envVars);
  const session: CodexBridgeSession = {
    bbThreadId: args.threadId,
    codexThreadId:
      args.request.kind === "resume" ? args.request.providerThreadId : null,
    serial,
    connection: null,
    stopControls: null,
    boundAccount,
    accountBinding,
    translator,
    construction: {
      cwd: args.cwd,
      instructionMode: args.instructionMode,
      dynamicTools: args.dynamicTools,
    },
    constructionSignature: constructionSignature(
      args.cwd,
      decoded.sessionOptions,
      envHash,
    ),
    environmentHash: envHash,
    hasSubmittedTurn: args.request.kind !== "start",
    turnPermissionSettings: toCodexPermissionSettings({
      additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots,
      gitWritableRoots: [],
      options: decoded.sessionOptions,
    }),
    openCodexTurnIds: new Set(),
    nativeOpenTurnsByThreadId: new Map(),
    pendingChildRequests: new Map(),
    responseOpenedTurns: new Map(),
    unopenedCompactionDispatches: [],
    turnSettledWaiters: new Map(),
    awaitingReplayedUsage: args.request.kind !== "start",
    identityAnnounced: false,
    identityRequestId: args.identityRequestId,
    pendingPreIdentityDeltas: [],
    turnRateLimits: null,
    quotaRecoveryAttempted: false,
    quotaRecoveryAllowed: !poolSelected,
    rebuildBeforeNextTurnReason: null,
    daybreakEnabled: null,
    modelCatalog: null,
    publishedSessionOptions: existing?.publishedSessionOptions ?? null,
    closing: false,
    previousChildExit: null,
    releasePromise: null,
    goalStatus: existing?.goalStatus ?? null,
    stopsRequested: 0,
    stopping: false,
    metadataAbortController: new AbortController(),
  };
  sessionsByBbThreadId.set(args.threadId, session);
  if (existing) {
    const previousChildExit = releaseSession(existing);
    session.previousChildExit = previousChildExit;
    await previousChildExit;
    if (session.previousChildExit === previousChildExit) {
      session.previousChildExit = null;
    }
    if (session.closing) {
      throw new CodexSessionReleasedError(
        new Error(
          "codex session was released while waiting for the previous app-server to exit",
        ),
      );
    }
  }
  if (args.request.kind === "resume") {
    announceSessionIdentity(session, args.request.providerThreadId);
  }
  sendThreadDeltas(session, [{ kind: "session.reset" }]);

  requireConstructionCurrent(signal);
  let notifications = Promise.resolve();
  const nativeConnection = spawnChildConnection({
    envVars: decoded.sessionOptions.envVars,
    ...(boundAccount === null
      ? {}
      : {
          env: boundAccount.prepared.env,
          cwd: args.cwd,
          launchArguments: boundAccount.launchArguments,
        }),
    recordThreadId: args.threadId,
    onNotification: (method, params) => {
      notifications = notifications
        .then(() =>
          handleChildNotification(args.threadId, serial, method, params),
        )
        .catch((error: unknown) => {
          sendNotification(BRIDGE_NOTIFICATION_METHODS.error, {
            threadId: args.threadId,
            message: describeCodexLaunchError(error),
          });
        });
    },
    onRequest: (method, params, responder) => {
      if (
        boundAccount !== null &&
        method === "account/chatgptAuthTokens/refresh"
      ) {
        if (
          currentSession(args.threadId, serial) !== session ||
          session.stopping
        ) {
          responder.error(
            BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
            "Codex bound account: not_current",
          );
          return;
        }
        void boundAccount.refresh(
          params,
          responder,
          (candidate, signal) =>
            withAccountChild(
              candidate.prepared,
              async () => undefined,
              candidate,
              signal,
            ),
          () => {
            void releaseSession(session);
          },
        );
        return;
      }
      handleChildRequest(args.threadId, serial, method, params, responder);
    },
    onExit: (info) => {
      void notifications.then(() =>
        handleChildExit(args.threadId, serial, info),
      );
    },
  });
  const connection =
    boundAccount?.prepared.registeredProfile == null
      ? nativeConnection
      : guardAccountConnection(nativeConnection, () =>
          boundAccount.assertProfileCurrent(),
        );
  session.connection = connection;
  session.stopControls = {
    pauseGoal: async (threadId) => {
      if (!session.stopping || nativeConnection.exited)
        throw new CodexBoundAccountError("not_current");
      return setCodexGoalStatus(
        nativeConnection,
        threadId,
        "paused",
        INTERRUPT_SETTLEMENT_TIMEOUT_MS,
      );
    },
    interruptTurn: async (threadId, turnId) => {
      if (!session.stopping || nativeConnection.exited)
        throw new CodexBoundAccountError("not_current");
      await nativeConnection.request({
        method: "turn/interrupt",
        params: { threadId, turnId },
        resultSchema: ignoredChildResultSchema,
        timeoutMs: INTERRUPT_SETTLEMENT_TIMEOUT_MS,
      });
    },
  };

  try {
    const supportsAgentsEnabled = await initializeChild(connection);
    requireConstructionCurrent(signal);
    if (boundAccount !== null)
      await boundAccount.install(
        connection,
        childVersions.get(connection) ?? null,
      );
    requireConstructionCurrent(signal);

    const preparedGitRoots = translator.prepareWorkspaceWriteGitRoots({
      supportsAgentsEnabled,
      command: {
        threadId: args.threadId,
        cwd: args.cwd,
        options: decoded.sessionOptions,
      },
    });
    const dynamicTools = toCodexDynamicTools(args.dynamicTools);
    const instructionOverrides = resolveCodexInstructionOverrides({
      instructionMode: args.instructionMode,
      options: decoded.sessionOptions,
    });
    const sharedConstructionParams = {
      approvalPolicy: preparedGitRoots.permissionSettings.approvalPolicy,
      approvalsReviewer: preparedGitRoots.permissionSettings.approvalsReviewer,
      sandbox: preparedGitRoots.permissionSettings.sandbox,
      cwd: args.cwd,
      ...instructionOverrides,
      model: decoded.sessionOptions.model ?? undefined,
      serviceTier: toCodexServiceTier(decoded.sessionOptions.serviceTier),
      config: preparedGitRoots.config ?? undefined,
      ...(dynamicTools !== undefined ? { dynamicTools } : {}),
    };

    let method: string;
    let params: BbThreadStartParams | BbThreadResumeParams | BbThreadForkParams;
    switch (args.request.kind) {
      case "start": {
        method = "thread/start";
        const startParams: BbThreadStartParams = {
          ...sharedConstructionParams,
          ephemeral: false,
          experimentalRawEvents: true,
          ...(decoded.daybreak === null
            ? {}
            : { daybreakEnabled: decoded.daybreak }),
        };
        params = startParams;
        break;
      }
      case "resume": {
        method = "thread/resume";
        const resumeParams: BbThreadResumeParams = {
          threadId: args.request.providerThreadId,
          excludeTurns: true,
          ...sharedConstructionParams,
        };
        params = resumeParams;
        break;
      }
      case "fork": {
        method = "thread/fork";
        const forkParams: BbThreadForkParams = {
          threadId: args.request.sourceProviderThreadId,
          ...(args.request.sourceProviderCheckpointId !== undefined
            ? {
                lastTurnId: stripLegacyBridgeIdPrefix(
                  args.request.sourceProviderCheckpointId,
                ),
              }
            : {}),
          ...sharedConstructionParams,
        };
        params = forkParams;
        break;
      }
    }

    requireConstructionCurrent(signal);
    const result =
      boundAccount !== null
        ? await requestThreadConstructionWithWriterRetry(
            connection,
            method,
            params,
            async () => {
              requireConstructionCurrent(signal);
              await boundAccount.assertProfileCurrent();
              requireConstructionCurrent(signal);
            },
          )
        : await resumeWithProviderMigration({
            method,
            params,
            poolSelected,
            currentProvider: async () => {
              const result = await connection.request({
                method: "config/read",
                params: {},
                resultSchema: z.object({
                  config: z.object({ model_provider: z.string().nullish() }),
                }),
                timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
              });
              return result.config.model_provider ?? "openai";
            },
            request: (nextMethod, nextParams) =>
              requestThreadConstructionWithWriterRetry(
                connection,
                nextMethod,
                nextParams,
              ),
          });
    requireConstructionCurrent(signal);
    if (
      boundAccount !== null &&
      (result.modelProvider ?? result.thread.modelProvider) !== "openai"
    )
      throw new CodexBoundAccountError("unsupported_transport");
    const codexThreadId = result.thread.id;
    if (
      boundAccount !== null &&
      args.request.kind === "resume" &&
      args.request.providerThreadId !== codexThreadId
    )
      throw new CodexBoundAccountError("identity_mismatch");
    session.codexThreadId = codexThreadId;
    if (
      args.request.kind === "resume" &&
      args.request.providerThreadId !== codexThreadId
    ) {
      session.identityAnnounced = false;
      announceSessionIdentity(session, codexThreadId);
      sendNotification(BRIDGE_NOTIFICATION_METHODS.sessionReplaced, {
        threadId: args.threadId,
        providerThreadId: codexThreadId,
        reason:
          "Codex provider routing changed; conversation history was preserved.",
        contextLost: false,
      });
    }
    translator.activateThreadGitWritableRoots({
      providerThreadId: codexThreadId,
      threadId: args.threadId,
    });
    session.turnPermissionSettings = toCodexPermissionSettings({
      additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots,
      gitWritableRoots: translator.getThreadGitWritableRoots(args.threadId),
      options: decoded.sessionOptions,
    });
    announceSessionIdentity(session, codexThreadId);
    session.daybreakEnabled = result.thread.daybreakEnabled ?? null;
    if (args.request.kind === "start" && decoded.daybreak !== null) {
      session.daybreakEnabled = decoded.daybreak;
    } else if (
      decoded.daybreak !== null &&
      decoded.daybreak !== session.daybreakEnabled
    ) {
      await saveDaybreakChoice(
        session,
        connection,
        codexThreadId,
        decoded.daybreak,
      );
    }
    const modelCatalog = loadSessionModelCatalog(connection);
    session.modelCatalog = modelCatalog;
    void modelCatalog.then((catalog) => {
      if (!session.closing && catalog !== null) {
        sendThreadDeltas(session, [
          {
            kind: "extension.state",
            extensionKind: "bb/provider-model-catalog",
            payload: {
              models: catalog.models,
              selectedOnlyModels: catalog.selectedOnlyModels,
            },
          },
        ]);
      }
      publishDaybreakState(session, catalog);
    });
    return { session, codexThreadId };
  } catch (error) {
    const released = session.closing;
    if (sessionsByBbThreadId.get(args.threadId) === session) {
      sessionsByBbThreadId.delete(args.threadId);
    }
    session.closing = true;
    session.boundAccount?.close();
    await connection.kill();
    throw released ? new CodexSessionReleasedError(error) : error;
  }
}

class CodexSessionReleasedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "CodexSessionReleasedError";
  }
}

function registerResumableSession(session: CodexBridgeSession): void {
  if (
    session.codexThreadId === null ||
    sessionsByBbThreadId.has(session.bbThreadId)
  ) {
    return;
  }
  sessionSerialCounter += 1;
  sessionsByBbThreadId.set(session.bbThreadId, {
    bbThreadId: session.bbThreadId,
    codexThreadId: session.codexThreadId,
    serial: sessionSerialCounter,
    connection: null,
    stopControls: null,
    boundAccount: null,
    accountBinding: session.accountBinding,
    translator: session.translator,
    construction: session.construction,
    constructionSignature: session.constructionSignature,
    environmentHash: session.environmentHash,
    hasSubmittedTurn: session.hasSubmittedTurn,
    turnPermissionSettings: session.turnPermissionSettings,
    openCodexTurnIds: new Set(),
    nativeOpenTurnsByThreadId: new Map(),
    pendingChildRequests: new Map(),
    responseOpenedTurns: new Map(),
    unopenedCompactionDispatches: [],
    turnSettledWaiters: new Map(),
    awaitingReplayedUsage: true,
    identityAnnounced: session.identityAnnounced,
    identityRequestId: undefined,
    pendingPreIdentityDeltas: [],
    turnRateLimits: null,
    quotaRecoveryAttempted: false,
    quotaRecoveryAllowed: session.quotaRecoveryAllowed,
    rebuildBeforeNextTurnReason: null,
    daybreakEnabled: session.daybreakEnabled,
    modelCatalog: null,
    publishedSessionOptions: session.publishedSessionOptions,
    closing: false,
    previousChildExit: null,
    releasePromise: null,
    goalStatus: session.goalStatus,
    stopsRequested: 0,
    stopping: false,
    metadataAbortController: new AbortController(),
  });
}

async function rebuildThreadSession(
  session: CodexBridgeSession,
  options: BridgeExecutionOptions,
  reason: string,
  identityRequestId?: string,
): Promise<CodexBridgeSession> {
  const codexThreadId = session.codexThreadId;
  if (codexThreadId === null) {
    throw new Error(
      "codex session has no provider thread id to restore from its rollout",
    );
  }
  let replacement: ConstructedCodexSession;
  try {
    replacement = await constructThreadSession({
      threadId: session.bbThreadId,
      ...(identityRequestId === undefined ? {} : { identityRequestId }),
      cwd: session.construction.cwd,
      options,
      instructionMode: session.construction.instructionMode,
      ...(session.construction.dynamicTools !== undefined
        ? { dynamicTools: session.construction.dynamicTools }
        : {}),
      request: session.hasSubmittedTurn
        ? { kind: "resume", providerThreadId: codexThreadId }
        : { kind: "start" },
    });
  } catch (error) {
    if (!(error instanceof CodexSessionReleasedError)) {
      registerResumableSession(session);
    }
    throw error;
  }
  sendNotification(BRIDGE_NOTIFICATION_METHODS.sessionReplaced, {
    threadId: replacement.session.bbThreadId,
    providerThreadId: replacement.codexThreadId,
    reason,
    contextLost: false,
  });
  return replacement.session;
}

function guardAccountConnection(
  connection: CodexAppServerConnection,
  guard: () => Promise<void>,
): CodexAppServerConnection {
  return {
    get exited() {
      return connection.exited;
    },
    kill: () => connection.kill(),
    async request<T>(args: {
      method: string;
      params?: unknown;
      resultSchema: z.ZodType<T>;
      timeoutMs?: number;
      signal?: AbortSignal;
    }): Promise<T> {
      await guard();
      const result = await connection.request(args);
      await guard();
      return result;
    },
  };
}

async function withAccountChild<T>(
  prepared: PreparedCodexAccountEnvironment,
  fn: (connection: CodexAppServerConnection) => Promise<T>,
  account?: FrozenCodexAccount,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new CodexBoundAccountError("not_current");
  await assertPreparedCodexAccountEnvironment(prepared);
  if (signal?.aborted) throw new CodexBoundAccountError("not_current");
  const nativeConnection = spawnChildConnection({
    env: prepared.env,
    cwd: prepared.cwd,
    launchArguments: account?.launchArguments ?? codexBoundLaunchArguments(),
    recordThreadId: null,
    onNotification: () => {},
    onRequest: (_method, _params, responder) =>
      responder.error(
        BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
        "Codex bound account: refresh_unavailable",
      ),
    onExit: () => {},
  });
  const connection =
    prepared.registeredProfile === null
      ? nativeConnection
      : guardAccountConnection(
          nativeConnection,
          () =>
            account?.assertProfileCurrent() ??
            assertPreparedCodexAccountEnvironment(prepared),
        );
  maintenanceConnections.add(connection);
  const abort = () => {
    void connection.kill();
  };
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });
  const deadline = setTimeout(
    () => {
      void connection.kill();
    },
    account ? 24_000 : 7500,
  );
  deadline.unref?.();
  try {
    await initializeChild(connection);
    await assertPreparedCodexAccountEnvironment(prepared);
    requireCodexBoundVersion(childVersions.get(connection) ?? null);
    if (account)
      await account.install(connection, childVersions.get(connection) ?? null);
    else await validateCodexNativeConfiguration(connection, prepared.cwd);
    await assertPreparedCodexAccountEnvironment(prepared);
    await account?.assertProfileCurrent();
    const result = await fn(connection);
    await assertPreparedCodexAccountEnvironment(prepared);
    await account?.assertProfileCurrent();
    return result;
  } catch (error) {
    if (error instanceof CodexBoundAccountError) throw error;
    throw new CodexBoundAccountError("request_failed");
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", abort);
    maintenanceConnections.delete(connection);
    await connection.kill();
  }
}

function requireExecutionAccountProfile(
  options: Pick<BridgeExecutionOptions, "accountBinding" | "accountProfile">,
) {
  let selected: ReturnType<typeof resolveAccountProfile>;
  try {
    selected = resolveAccountProfile(options);
  } catch {
    throw new CodexBoundAccountError("identity_mismatch");
  }
  if (
    (selected.kind === "registered" && options.accountBinding == null) ||
    (options.accountBinding != null &&
      options.accountBinding.providerId !== "codex")
  )
    throw new CodexBoundAccountError("identity_mismatch");
  return selected;
}

async function captureFrozenAccount(
  envVars: Readonly<Record<string, string>> | undefined,
  cwd: string,
  binding: BridgeExecutionOptions["accountBinding"],
  signal?: AbortSignal,
  accountProfile?: z.infer<
    typeof providerAccountCurrentParamsSchema
  >["accountProfile"],
) {
  let selected: ReturnType<typeof resolveAccountProfile>;
  try {
    selected = resolveAccountProfile({
      accountProfile,
      accountBinding: binding,
    });
  } catch {
    throw new CodexBoundAccountError("identity_mismatch");
  }
  const registry =
    selected.kind === "registered"
      ? await registeredAccountProfiles()
      : undefined;
  const prepared = await prepareCodexAccountEnvironment(
    buildProviderCliEnv(envVars),
    cwd,
    { accountProfile: selected, accountBinding: binding, registry },
  );
  if (signal) requireConstructionCurrent(signal);
  await withAccountChild(prepared, async () => undefined, undefined, signal);
  if (signal) requireConstructionCurrent(signal);
  const account = await FrozenCodexAccount.capture(prepared, binding ?? null);
  if (signal?.aborted) {
    account.close();
    requireConstructionCurrent(signal);
  }
  return account;
}

function accountIdentityFields(session: CodexBridgeSession) {
  return session.boundAccount === null
    ? {}
    : { accountIdentity: session.boundAccount.identity };
}

async function requireBoundSessionCurrent(
  session: CodexBridgeSession,
): Promise<void> {
  if (session.accountBinding == null) return;
  if (
    session.closing ||
    session.stopping ||
    sessionsByBbThreadId.get(session.bbThreadId) !== session ||
    session.boundAccount === null
  )
    throw new CodexBoundAccountError("not_current");
  session.boundAccount.assertBinding(session.accountBinding);
  await session.boundAccount.assertProfileCurrent();
  if (
    session.closing ||
    session.stopping ||
    sessionsByBbThreadId.get(session.bbThreadId) !== session
  )
    throw new CodexBoundAccountError("not_current");
}

async function verifyBoundSession(
  session: CodexBridgeSession,
  options: BridgeExecutionOptions,
) {
  requireExecutionAccountProfile(options);
  if (
    !isDeepStrictEqual(
      session.accountBinding ?? null,
      options.accountBinding ?? null,
    )
  )
    throw new CodexBoundAccountError("identity_mismatch");
  if (session.accountBinding == null) return;
  if (session.boundAccount === null || session.connection === null)
    throw new CodexBoundAccountError("not_current");
  const prepared = await prepareCodexAccountEnvironment(
    buildProviderCliEnv(options.envVars),
    session.construction.cwd,
    {
      accountBinding: options.accountBinding,
      accountProfile: options.accountProfile,
      registry:
        session.accountBinding.identity.profile.kind === "registered"
          ? await registeredAccountProfiles()
          : undefined,
    },
  );
  if (prepared.fingerprint !== session.boundAccount.prepared.fingerprint)
    throw new CodexBoundAccountError("identity_mismatch");
  session.boundAccount.assertBinding(options.accountBinding);
  await session.boundAccount.verify(
    session.connection,
    childVersions.get(session.connection) ?? null,
  );
  await requireBoundSessionCurrent(session);
}

async function withMaintenanceChild<T>(
  fn: (connection: CodexAppServerConnection) => Promise<T>,
  envVars?: Readonly<Record<string, string>>,
): Promise<T> {
  const connection = spawnChildConnection({
    envVars,
    recordThreadId: null,
    onNotification: () => {},
    onRequest: (_method, _params, responder) => {
      responder.error(
        BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
        "maintenance codex app-server does not serve requests",
      );
    },
    onExit: () => {},
  });
  maintenanceConnections.add(connection);
  try {
    await initializeChild(connection);
    return await fn(connection);
  } finally {
    maintenanceConnections.delete(connection);
    await connection.kill();
  }
}

async function withChildForThread<T>(
  params: ThreadRefParamsShape,
  fn: (connection: CodexAppServerConnection) => Promise<T>,
): Promise<T> {
  const selected = requireExecutionAccountProfile(params);
  const session = sessionsByBbThreadId.get(params.threadId);
  if (
    session &&
    (session.accountBinding != null || params.accountBinding != null)
  ) {
    if (session.closing || session.stopping)
      throw new CodexBoundAccountError("not_current");
    if (
      !isDeepStrictEqual(
        session.accountBinding ?? null,
        params.accountBinding ?? null,
      ) ||
      session.codexThreadId !== params.providerThreadId
    )
      throw new CodexBoundAccountError("identity_mismatch");
  }
  if (
    session &&
    !session.closing &&
    session.connection !== null &&
    !session.connection.exited
  ) {
    if (session.accountBinding != null) {
      const account = session.boundAccount;
      if (account === null) throw new CodexBoundAccountError("not_current");
      account.assertBinding(params.accountBinding);
      await account.verify(
        session.connection,
        childVersions.get(session.connection) ?? null,
      );
      await requireBoundSessionCurrent(session);
    }
    const result = await fn(session.connection);
    await requireBoundSessionCurrent(session);
    return result;
  }
  if (params.accountBinding != null) {
    if (params.cwd === undefined)
      throw new CodexBoundAccountError("unsupported_transport");
    const account = await captureFrozenAccount(
      undefined,
      params.cwd,
      params.accountBinding,
      undefined,
      selected,
    );
    try {
      return await withAccountChild(account.prepared, fn, account);
    } finally {
      account.close();
    }
  }
  return withMaintenanceChild(fn);
}

type ThreadStartParamsShape = z.infer<typeof threadStartParamsSchema>;
type TurnStartParamsShape = z.infer<typeof turnStartParamsSchema>;
type TurnSteerParamsShape = z.infer<typeof turnSteerParamsSchema>;
type ThreadStopParamsShape = z.infer<typeof threadStopParamsSchema>;

function handleInitialize(id: string | number): void {
  const result: InitializeResult = {
    protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
    capabilities: {
      experimental_requestScopedThreadIdentity: true,
      experimental_currentAccount: true,
      experimental_accountProfiles: true,
      sessionRestore: true,
      threadArchive: true,
      threadRename: true,
      threadGoalClear: true,
      fork: "checkpoint",
      approvalEnforcedBy: "runtime",
      grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
      steerMode: "inject",
      skills: { configure: true },
      commands: { list: false },
    },
  };
  sendResult(id, result);
}

async function handleCurrentAccount(
  id: string | number,
  params: z.infer<typeof providerAccountCurrentParamsSchema>,
) {
  let account: FrozenCodexAccount | null = null;
  try {
    if (params.providerId !== "codex")
      throw new CodexBoundAccountError("identity_mismatch");
    account = await captureFrozenAccount(
      params.envVars,
      params.cwd,
      params.accountBinding,
      undefined,
      params.accountProfile,
    );
    const capturedIdentity = await withAccountChild(
      account.prepared,
      async () => account!.identity,
      account,
    );
    await account.assertProfileCurrent();
    sendResult(id, capturedIdentity);
  } catch (error) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      error instanceof CodexBoundAccountError
        ? error.message
        : "Codex bound account: request_failed",
    );
  } finally {
    account?.close();
  }
}

async function handleAccountProfiles(
  id: string | number,
  operation: "list" | "create" | "revoke",
  params:
    | z.infer<typeof accountProfilesListParamsSchema>
    | z.infer<typeof accountProfilesCreateParamsSchema>
    | z.infer<typeof accountProfilesRevokeParamsSchema>,
) {
  try {
    if (params.providerId !== "codex")
      throw new CodexBoundAccountError("identity_mismatch");
    const registry = await registeredAccountProfiles();
    if (operation === "list") sendResult(id, await registry.list());
    else if (operation === "create")
      sendResult(id, await registry.createProfile());
    else {
      if (!("profileId" in params))
        throw new CodexBoundAccountError("profile_unavailable");
      await registry.revoke(params.profileId);
      sendResult(id, { ok: true });
    }
  } catch (error) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      error instanceof CodexBoundAccountError
        ? error.message
        : error instanceof CodexAccountProfileError
          ? "Codex bound account: profile_unavailable"
          : "Codex bound account: request_failed",
    );
  }
}

async function handleModelList(
  id: string | number,
  params: z.infer<typeof modelListParamsSchema>,
): Promise<void> {
  try {
    const selected = requireExecutionAccountProfile(params);
    if (params.accountBinding != null) {
      if (params.cwd === undefined)
        throw new CodexBoundAccountError("unsupported_transport");
      const account = await captureFrozenAccount(
        params.envVars,
        params.cwd,
        params.accountBinding,
        undefined,
        selected,
      );
      try {
        const catalog = await withAccountChild(
          account.prepared,
          (connection) =>
            loadModelCatalog(connection, CHILD_REQUEST_TIMEOUT_MS),
          account,
        );
        await account.assertProfileCurrent();
        sendResult(id, {
          models: catalog.models,
          selectedOnlyModels: catalog.selectedOnlyModels,
          accountIdentity: account.identity,
        });
      } finally {
        account.close();
      }
      return;
    }
    await withMaintenanceChild(async (connection) => {
      const { models, selectedOnlyModels } = await loadModelCatalog(
        connection,
        CHILD_REQUEST_TIMEOUT_MS,
      );
      sendResult(id, {
        models,
        selectedOnlyModels,
      });
    }, params.envVars);
  } catch (error) {
    sendError(
      id,
      isCodexSpawnFailure(error)
        ? BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE
        : BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      describeCodexLaunchError(error),
    );
  }
}

function sendConstructionError(
  id: string | number,
  error: unknown,
  resumable: boolean,
): void {
  const message = describeCodexLaunchError(error);
  const recovery = archivedSessionHint(message);
  sendError(
    id,
    resumable && recovery !== null
      ? BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE
      : BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
    message,
    recovery === null ? undefined : { recovery },
  );
}

async function handleThreadConstruction(
  id: string | number,
  params: ThreadStartParamsShape,
  request: CodexSessionConstructionRequest,
): Promise<void> {
  try {
    const constructed = await constructThreadSession({
      threadId: params.threadId,
      cwd: params.cwd,
      options: params.options,
      instructionMode: params.instructionMode,
      ...(params.dynamicTools !== undefined
        ? { dynamicTools: params.dynamicTools }
        : {}),
      request,
    });
    try {
      await requireBoundSessionCurrent(constructed.session);
    } catch (error) {
      await releaseSession(constructed.session);
      throw error;
    }
    sendResult(id, {
      providerThreadId: constructed.codexThreadId,
      ...accountIdentityFields(constructed.session),
      sessionRestorable: true,
    });
  } catch (error) {
    sendConstructionError(id, error, request.kind === "resume");
  }
}

interface LiveSessionForTurn {
  session: CodexBridgeSession;
  connection: CodexAppServerConnection;
}

async function requireLiveSessionForTurn(
  params: TurnStartParamsShape,
): Promise<LiveSessionForTurn> {
  let session = sessionsByBbThreadId.get(params.threadId);
  if (!session || session.closing) {
    throw new Error(`No active codex session for thread "${params.threadId}"`);
  }

  if (
    !isDeepStrictEqual(
      session.accountBinding ?? null,
      params.options.accountBinding ?? null,
    )
  )
    throw new CodexBoundAccountError("identity_mismatch");
  const decoded = decodeCodexOptions(params.options);
  const turnEnvVars = decoded.sessionOptions.envVars ?? {};
  const signature = constructionSignature(
    session.construction.cwd,
    decoded.sessionOptions,
    Object.keys(turnEnvVars).length === 0
      ? session.environmentHash
      : environmentHash(turnEnvVars),
  );
  if (session.connection === null || session.connection.exited) {
    session = await rebuildThreadSession(
      session,
      params.options,
      session.hasSubmittedTurn
        ? "codex app-server exited; the session was restored from its rollout."
        : "codex app-server exited before its first input; the empty session was recreated.",
      params.identityRequestId,
    );
  } else if (session.rebuildBeforeNextTurnReason !== null) {
    session = await rebuildThreadSession(
      session,
      params.options,
      session.rebuildBeforeNextTurnReason,
      params.identityRequestId,
    );
  } else if (signature !== session.constructionSignature) {
    session = await rebuildThreadSession(
      session,
      params.options,
      "Execution settings changed; the codex session was rebuilt to apply them.",
      params.identityRequestId,
    );
  }
  if (session.connection === null) {
    throw new Error(`No active codex session for thread "${params.threadId}"`);
  }
  await verifyBoundSession(session, params.options);
  return { session, connection: session.connection };
}

const codexTurnStartResultSchema = z
  .object({ turn: codexTurnSchema })
  .passthrough();

function settleAcceptedDispatch(args: {
  clientRequestId: TurnStartParamsShape["clientRequestId"];
  compaction: boolean;
  prepared: PreparedProviderCommandDispatch | null;
  session: CodexBridgeSession;
  result: unknown;
}): void {
  const { clientRequestId, prepared, session, result } = args;
  if (args.compaction) {
    const dispatch = session.unopenedCompactionDispatches.find(
      (pending) => pending.clientRequestId === clientRequestId,
    );
    if (dispatch !== undefined) {
      dispatch.accepted = true;
      if (dispatch.outcome !== null) {
        settleUnopenedDispatch(session, dispatch, dispatch.outcome);
      }
    }
    return;
  }
  const parsed = codexTurnStartResultSchema.safeParse(result);
  if (!parsed.success) {
    scheduleZeroWorkTurnSettlement({
      clientRequestId,
      prepared,
      session,
      graceMs: ZERO_WORK_SETTLEMENT_GRACE_MS,
    });
    return;
  }
  if (prepared === null) {
    return;
  }
  const live = currentSession(session.bbThreadId, session.serial);
  if (!live || live.codexThreadId === null) {
    return;
  }
  const codexTurnId = parsed.data.turn.id;
  const turnAlreadyOpen = live.openCodexTurnIds.has(codexTurnId);
  sendThreadDeltas(
    live,
    live.translator.openTurnFromStartResponse({
      providerThreadId: live.codexThreadId,
      turn: parsed.data.turn,
      clientRequestId,
      turnAlreadyOpen,
    }),
  );
  if (
    !turnAlreadyOpen &&
    live.openCodexTurnIds.has(codexTurnId) &&
    !live.responseOpenedTurns.has(codexTurnId)
  ) {
    live.responseOpenedTurns.set(codexTurnId, {
      nativeStarted: false,
      waiters: [],
    });
  }
}

function markResponseOpenedTurnNativelyStarted(
  session: CodexBridgeSession,
  codexTurnId: string,
): void {
  const turn = session.responseOpenedTurns.get(codexTurnId);
  if (turn === undefined || turn.nativeStarted) {
    return;
  }
  turn.nativeStarted = true;
  const waiters = turn.waiters;
  turn.waiters = [];
  for (const resolve of waiters) {
    resolve(true);
  }
}

function settleResponseOpenedTurn(
  session: CodexBridgeSession,
  codexTurnId: string,
): void {
  const turn = session.responseOpenedTurns.get(codexTurnId);
  if (turn === undefined) {
    return;
  }
  session.responseOpenedTurns.delete(codexTurnId);
  for (const resolve of turn.waiters) {
    resolve(false);
  }
}

function waitForNativeTurnStart(
  session: CodexBridgeSession,
  codexTurnId: string,
  timeoutMs: number,
): Promise<boolean> {
  const turn = session.responseOpenedTurns.get(codexTurnId);
  if (turn === undefined) {
    return Promise.resolve(false);
  }
  if (turn.nativeStarted) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const onStart = (started: boolean): void => {
      clearTimeout(timer);
      resolve(started);
    };
    const timer = setTimeout(() => {
      turn.waiters = turn.waiters.filter((waiter) => waiter !== onStart);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    turn.waiters.push(onStart);
  });
}

const ZERO_WORK_SETTLEMENT_GRACE_MS = 250;
const GOAL_RESUME_TURN_GRACE_MS = 5_000;

let syntheticZeroWorkTurnCounter = 0;

function settleUnopenedDispatch(
  session: CodexBridgeSession,
  dispatch: UnopenedDispatch,
  outcome: UnopenedDispatchOutcome,
): void {
  if (!dispatch.prepared.claim()) {
    return;
  }
  syntheticZeroWorkTurnCounter += 1;
  const providerTurnId = `zero-work-${syntheticZeroWorkTurnCounter}`;
  sendThreadDeltas(session, [
    { kind: "turn.open", providerTurnId },
    {
      kind: "input.accepted",
      clientRequestId: dispatch.clientRequestId,
      providerTurnId,
    },
    outcome.status === "completed"
      ? { kind: "turn.boundary", providerTurnId, status: "completed" }
      : {
          kind: "turn.boundary",
          providerTurnId,
          status: "failed",
          error: outcome.error,
        },
  ]);
}

function scheduleZeroWorkTurnSettlement(args: {
  clientRequestId: TurnStartParamsShape["clientRequestId"];
  prepared: PreparedProviderCommandDispatch | null;
  session: CodexBridgeSession;
  graceMs: number;
}): void {
  const { clientRequestId, prepared, session } = args;
  if (prepared === null) {
    return;
  }
  const serial = session.serial;
  const timer = setTimeout(() => {
    const live = currentSession(session.bbThreadId, serial);
    if (!live || live.openCodexTurnIds.size > 0) {
      return;
    }
    settleUnopenedDispatch(
      live,
      { clientRequestId, prepared },
      { status: "completed" },
    );
  }, args.graceMs);
  timer.unref?.();
}

function awaitCompactionTurn(args: {
  clientRequestId: TurnStartParamsShape["clientRequestId"];
  prepared: PreparedProviderCommandDispatch | null;
  session: CodexBridgeSession;
}): void {
  const { clientRequestId, prepared, session } = args;
  if (prepared === null) {
    return;
  }
  const live = currentSession(session.bbThreadId, session.serial);
  if (!live) {
    return;
  }
  live.unopenedCompactionDispatches.push({
    clientRequestId,
    prepared,
    accepted: false,
    outcome: null,
  });
}

function settleCompactionDispatchesWhenCodexIsNotRunning(
  session: CodexBridgeSession,
  params: unknown,
): void {
  if (session.unopenedCompactionDispatches.length === 0) {
    return;
  }
  const parsed = codexThreadStatusChangedParamsSchema.safeParse(params);
  if (
    !parsed.success ||
    parsed.data.threadId !== session.codexThreadId ||
    session.openCodexTurnIds.size > 0
  ) {
    return;
  }
  const status = parsed.data.status.type;
  if (status !== "idle" && status !== "systemError") {
    return;
  }
  const outcome: UnopenedDispatchOutcome =
    status === "idle"
      ? { status: "completed" }
      : {
          status: "failed",
          error: {
            message:
              "codex reported a system error before the compaction turn started",
          },
        };
  for (const dispatch of session.unopenedCompactionDispatches) {
    if (dispatch.accepted) {
      settleUnopenedDispatch(session, dispatch, outcome);
    } else {
      dispatch.outcome = outcome;
    }
  }
}

const skillListSchema = z.object({
  data: z.array(
    z.object({
      cwd: z.string(),
      skills: z.array(
        z.object({ name: z.string(), path: z.string(), enabled: z.boolean() }),
      ),
    }),
  ),
});

async function resolveCodexSkillInput(
  session: CodexBridgeSession,
  input: PromptInput[],
) {
  if (
    !input.some(
      (chunk) =>
        chunk.type === "text" && selectedSkillMentions(chunk).length > 0,
    )
  )
    return toCodexUserInput(input);
  if (session.connection === null)
    throw new Error("Codex session is disconnected");
  const result = await session.connection.request({
    method: "skills/list",
    params: { cwds: [session.construction.cwd], forceReload: true },
    resultSchema: skillListSchema,
    timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
  });
  return toCodexUserInput(
    input,
    result.data.flatMap((entry) =>
      entry.skills.filter((skill) => skill.enabled),
    ),
  );
}

async function handleTurnStart(
  id: string | number,
  params: TurnStartParamsShape,
): Promise<void> {
  let live: LiveSessionForTurn;
  try {
    live = await requireLiveSessionForTurn(params);
  } catch (error) {
    rejectWithCodexError(id, error);
    return;
  }
  const { session, connection } = live;
  const codexThreadId = session.codexThreadId;
  if (codexThreadId === null) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      `No provider thread identity for thread "${params.threadId}"`,
    );
    return;
  }

  const input: PromptInput[] = params.input;
  session.hasSubmittedTurn = true;
  const decoded = decodeCodexOptions(params.options);

  const prepared = session.translator.prepareTurnStart({
    clientRequestId: params.clientRequestId,
    providerThreadId: codexThreadId,
  });

  const goalCommand = parseCodexGoalCommand(input);
  if (goalCommand !== null) {
    try {
      await requireBoundSessionCurrent(session);
      await runCodexGoalCommand(connection, codexThreadId, goalCommand);
    } catch (error) {
      prepared?.rollback();
      sendError(
        id,
        BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    await requireBoundSessionCurrent(session);
    sendResult(id, {
      threadId: params.threadId,
      ...accountIdentityFields(session),
    });
    scheduleZeroWorkTurnSettlement({
      clientRequestId: params.clientRequestId,
      prepared,
      session,
      graceMs:
        goalCommand === "resume"
          ? GOAL_RESUME_TURN_GRACE_MS
          : ZERO_WORK_SETTLEMENT_GRACE_MS,
    });
    return;
  }

  const compaction = isStandaloneBuiltinCompactCommand(input);
  try {
    let result: unknown;
    if (compaction) {
      await requireBoundSessionCurrent(session);
      awaitCompactionTurn({
        clientRequestId: params.clientRequestId,
        prepared,
        session,
      });
      result = await connection.request({
        method: "thread/compact/start",
        params: { threadId: codexThreadId },
        resultSchema: ignoredChildResultSchema,
      });
    } else {
      const permissionSettings = toCodexPermissionSettings({
        additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots,
        gitWritableRoots: session.translator.getThreadGitWritableRoots(
          params.threadId,
        ),
        options: decoded.sessionOptions,
      });
      const cyberAccessProgram = await resolveTurnCyberAccessProgram(
        session,
        connection,
        codexThreadId,
        decoded,
      );
      const resolvedInput = await resolveCodexSkillInput(session, input);
      await requireBoundSessionCurrent(session);
      const previousPermissions = session.turnPermissionSettings;
      session.turnPermissionSettings = permissionSettings;
      result = await connection
        .request({
          method: "turn/start",
          params: {
            threadId: codexThreadId,
            input: resolvedInput,
            approvalPolicy: permissionSettings.approvalPolicy,
            approvalsReviewer: permissionSettings.approvalsReviewer,
            sandboxPolicy: permissionSettings.sandboxPolicy,
            model: decoded.sessionOptions.model ?? undefined,
            serviceTier: toCodexServiceTier(decoded.sessionOptions.serviceTier),
            ...(cyberAccessProgram === null ? {} : { cyberAccessProgram }),
          },
          resultSchema: ignoredChildResultSchema,
        })
        .catch((error: unknown) => {
          if (session.turnPermissionSettings === permissionSettings) {
            session.turnPermissionSettings = previousPermissions;
          }
          throw error;
        });
    }
    await requireBoundSessionCurrent(session);
    sendResult(id, {
      threadId: params.threadId,
      ...accountIdentityFields(session),
    });
    settleAcceptedDispatch({
      clientRequestId: params.clientRequestId,
      compaction,
      prepared,
      session,
      result,
    });
  } catch (error) {
    session.unopenedCompactionDispatches =
      session.unopenedCompactionDispatches.filter(
        (dispatch) => dispatch.clientRequestId !== params.clientRequestId,
      );
    prepared?.rollback();
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      error instanceof Error ? error.message : String(error),
    );
  }
}

const CODEX_STALE_STEER_MESSAGE_PATTERN =
  /^(?:no active turn to steer|expected active turn id `[^`]+` but found `[^`]+`)$/;

async function handleTurnSteer(
  id: string | number,
  params: TurnSteerParamsShape,
): Promise<void> {
  const session = sessionsByBbThreadId.get(params.threadId);
  if (
    !session ||
    session.closing ||
    session.connection === null ||
    session.connection.exited ||
    session.codexThreadId === null
  ) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      `No active codex session for thread "${params.threadId}"`,
    );
    return;
  }
  try {
    await verifyBoundSession(session, params.options);
    const decoded = decodeCodexOptions(params.options);
    const permissionSettings = toCodexPermissionSettings({
      additionalWorkspaceWriteRoots: decoded.additionalWorkspaceWriteRoots,
      gitWritableRoots: session.translator.getThreadGitWritableRoots(
        params.threadId,
      ),
      options: decoded.sessionOptions,
    });
    if (
      !isDeepStrictEqual(session.turnPermissionSettings, permissionSettings)
    ) {
      if (!session.openCodexTurnIds.has(params.expectedTurnId)) {
        rejectStaleSteer(id, "The turn to steer is no longer active");
        return;
      }
      const failure = await interruptCodexTurn(
        session,
        session.codexThreadId,
        params.expectedTurnId,
      );
      if (failure !== null) throw failure;
      const settled = await waitForCodexTurnSettlement(
        session,
        params.expectedTurnId,
        INTERRUPT_SETTLEMENT_TIMEOUT_MS,
      );
      if (!settled) {
        throw new Error(
          "Codex did not stop the active turn before applying new permissions",
        );
      }
      await handleTurnStart(id, params);
      return;
    }
    const resolvedInput = await resolveCodexSkillInput(session, params.input);
    await requireBoundSessionCurrent(session);
    await session.connection.request({
      method: "turn/steer",
      params: {
        threadId: session.codexThreadId,
        expectedTurnId: params.expectedTurnId,
        input: resolvedInput,
      },
      resultSchema: ignoredChildResultSchema,
    });
    await requireBoundSessionCurrent(session);
    sendThreadDeltas(session, [
      {
        kind: "input.accepted",
        clientRequestId: params.clientRequestId,
        providerTurnId: params.expectedTurnId,
      },
    ]);
    sendResult(id, {
      threadId: params.threadId,
      ...accountIdentityFields(session),
    });
  } catch (error) {
    if (
      error instanceof CodexAppServerRpcError &&
      error.code === -32600 &&
      CODEX_STALE_STEER_MESSAGE_PATTERN.test(error.message)
    ) {
      rejectStaleSteer(id, error.message);
      return;
    }
    rejectWithCodexError(id, error);
  }
}

function rejectStaleSteer(id: string | number, message: string): void {
  sendError(id, BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN, message, {
    recovery: { kind: "staleTurn", message, retryable: false },
  });
}

async function handleThreadStop(
  id: string | number,
  params: ThreadStopParamsShape,
): Promise<void> {
  const pending = pendingConstructions.get(params.threadId);
  const session = sessionsByBbThreadId.get(params.threadId);
  if (session) {
    session.stopsRequested += 1;
    session.stopping = true;
    session.boundAccount?.close();
    session.metadataAbortController.abort();
    withdrawChildRequests(session, session.pendingChildRequests.keys());
  }
  pending?.controller.abort();
  if (pending) {
    await pending.settled;
    if (session) await releaseSession(session);
    sendResult(id, { ok: true });
    return;
  }

  if (!session) {
    sendResult(id, { ok: true });
    return;
  }
  const codexThreadId = session.codexThreadId;
  if (codexThreadId !== null && session.goalStatus === "active") {
    await pauseActiveGoalForInterrupt(session, codexThreadId);
  }
  const turns = new Map(
    [...session.nativeOpenTurnsByThreadId].map(([threadId, ids]) => [
      threadId,
      new Set(ids),
    ]),
  );
  if (codexThreadId !== null && params.activeTurnId !== null) {
    const rootTurns = turns.get(codexThreadId) ?? new Set<string>();
    rootTurns.add(params.activeTurnId);
    turns.set(codexThreadId, rootTurns);
  }
  await Promise.all(
    [...turns].flatMap(([threadId, ids]) =>
      [...ids].map(async (turnId) => {
        const failure =
          threadId === codexThreadId
            ? await interruptCodexTurn(session, threadId, turnId)
            : await requestCodexTurnInterrupt(session, threadId, turnId);
        if (failure !== null) {
          process.stderr.write(
            `codex interrupt failed; releasing session: ${failure.message}\n`,
          );
          return;
        }
        await waitForCodexTurnSettlement(
          session,
          turnId,
          INTERRUPT_SETTLEMENT_TIMEOUT_MS,
        );
      }),
    ),
  );
  await releaseSession(session);
  sendThreadDeltas(
    session,
    [...session.openCodexTurnIds].map((providerTurnId) => ({
      kind: "turn.boundary",
      providerTurnId,
      status: "interrupted",
    })),
  );
  if (codexThreadId !== null) {
    sendThreadDeltas(
      session,
      session.translator.clearExitedChildThreadState({
        providerThreadId: codexThreadId,
      }),
    );
  }
  session.nativeOpenTurnsByThreadId.clear();
  sendResult(id, { ok: true });
}

async function setCodexGoalStatus(
  connection: CodexAppServerConnection,
  codexThreadId: string,
  status: "active" | "paused",
  timeoutMs = CHILD_REQUEST_TIMEOUT_MS,
): Promise<CodexGoal> {
  const { goal } = await connection.request({
    method: "thread/goal/set",
    params: { threadId: codexThreadId, origin: "user", status },
    resultSchema: z.object({ goal: codexThreadGoalSchema }).passthrough(),
    timeoutMs,
  });
  return {
    objective: goal.objective,
    status: goal.status,
    tokenBudget: goal.tokenBudget,
    tokensUsed: goal.tokensUsed,
    timeUsedSeconds: goal.timeUsedSeconds,
  };
}

async function pauseActiveGoalForInterrupt(
  session: CodexBridgeSession,
  codexThreadId: string,
): Promise<void> {
  const connection = session.connection;
  if (connection === null || connection.exited) {
    return;
  }
  try {
    const goal =
      session.stopping && session.stopControls !== null
        ? await session.stopControls.pauseGoal(codexThreadId)
        : await setCodexGoalStatus(
            connection,
            codexThreadId,
            "paused",
            INTERRUPT_SETTLEMENT_TIMEOUT_MS,
          );
    sendThreadDeltas(session, [
      {
        kind: "extension.state",
        extensionKind: CODEX_GOAL_EXTENSION_KIND,
        payload: goal,
      },
    ]);
  } catch (error) {
    process.stderr.write(
      `codex goal pause before interrupt failed: ${describeCodexLaunchError(error)}\n`,
    );
  }
}

const codexGoalCommandSchema = z.enum(["resume", "pause", "clear"]);
type CodexGoalCommand = z.infer<typeof codexGoalCommandSchema>;

function parseCodexGoalCommand(
  input: readonly PromptInput[],
): CodexGoalCommand | null {
  const commandInput = input.filter(
    (chunk) => chunk.type !== "text" || chunk.visibility !== "agent-only",
  );
  const texts = commandInput.flatMap((chunk) =>
    chunk.type === "text" ? [chunk.text] : [],
  );
  if (texts.length === 0 || texts.length !== commandInput.length) {
    return null;
  }
  const match = /^\/goal\s+(\S+)$/u.exec(texts.join("").trim());
  const command = codexGoalCommandSchema.safeParse(match?.[1]?.toLowerCase());
  return command.success ? command.data : null;
}

async function runCodexGoalCommand(
  connection: CodexAppServerConnection,
  codexThreadId: string,
  command: CodexGoalCommand,
): Promise<void> {
  const { goal } = await connection.request({
    method: "thread/goal/get",
    params: { threadId: codexThreadId },
    resultSchema: z
      .object({ goal: codexThreadGoalSchema.nullish() })
      .passthrough(),
    timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
  });
  if (goal === null || goal === undefined) {
    throw new Error(`This thread has no Goal to ${command}.`);
  }
  switch (command) {
    case "clear":
      await connection.request({
        method: "thread/goal/clear",
        params: { threadId: codexThreadId },
        resultSchema: ignoredChildResultSchema,
        timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
      });
      return;
    case "pause":
      if (goal.status !== "active") {
        throw new Error(
          "The Goal is not active, so there is nothing to pause.",
        );
      }
      await setCodexGoalStatus(connection, codexThreadId, "paused");
      return;
    case "resume":
      if (goal.status === "active" || goal.status === "complete") {
        throw new Error(`The Goal is already ${goal.status}.`);
      }
      await setCodexGoalStatus(connection, codexThreadId, "active");
      return;
  }
}

async function requestCodexTurnInterrupt(
  session: CodexBridgeSession,
  codexThreadId: string,
  codexTurnId: string,
): Promise<Error | null> {
  const connection = session.connection;
  if (connection === null || connection.exited) {
    return null;
  }
  try {
    if (session.stopping && session.stopControls !== null) {
      await session.stopControls.interruptTurn(codexThreadId, codexTurnId);
      return null;
    }
    await connection.request({
      method: "turn/interrupt",
      params: { threadId: codexThreadId, turnId: codexTurnId },
      resultSchema: ignoredChildResultSchema,
      timeoutMs: INTERRUPT_SETTLEMENT_TIMEOUT_MS,
    });
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

async function interruptCodexTurn(
  session: CodexBridgeSession,
  codexThreadId: string,
  codexTurnId: string,
): Promise<Error | null> {
  const responseOpened = session.responseOpenedTurns.get(codexTurnId);
  const awaitingNativeStart =
    responseOpened !== undefined && !responseOpened.nativeStarted;
  const failure = await requestCodexTurnInterrupt(
    session,
    codexThreadId,
    codexTurnId,
  );
  if (
    failure === null ||
    !awaitingNativeStart ||
    !(failure instanceof CodexAppServerRpcError) ||
    failure.code !== -32600 ||
    failure.message !== "no active turn to interrupt"
  ) {
    return failure;
  }
  if (!session.openCodexTurnIds.has(codexTurnId)) {
    return null;
  }
  const started = await waitForNativeTurnStart(
    session,
    codexTurnId,
    INTERRUPT_SETTLEMENT_TIMEOUT_MS,
  );
  if (!session.openCodexTurnIds.has(codexTurnId)) {
    return null;
  }
  if (!started) {
    return failure;
  }
  return requestCodexTurnInterrupt(session, codexThreadId, codexTurnId);
}

function waitForCodexTurnSettlement(
  session: CodexBridgeSession,
  codexTurnId: string,
  timeoutMs: number,
): Promise<boolean> {
  if (!session.openCodexTurnIds.has(codexTurnId)) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      const waiters = session.turnSettledWaiters.get(codexTurnId);
      if (waiters !== undefined) {
        session.turnSettledWaiters.set(
          codexTurnId,
          waiters.filter((waiter) => waiter !== onSettled),
        );
      }
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    const onSettled = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const waiters = session.turnSettledWaiters.get(codexTurnId) ?? [];
    waiters.push(onSettled);
    session.turnSettledWaiters.set(codexTurnId, waiters);
  });
}

type ThreadRefParamsShape = z.infer<typeof threadArchiveParamsSchema>;

async function handleThreadGoalClear(
  id: string | number,
  params: ThreadRefParamsShape,
): Promise<void> {
  try {
    const result = await withChildForThread(params, (connection) =>
      connection.request({
        method: "thread/goal/clear",
        params: { threadId: params.providerThreadId },
        resultSchema: z.object({ cleared: z.boolean() }),
        timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
      }),
    );
    sendResult(id, result);
  } catch (error) {
    rejectWithCodexError(id, error);
  }
}

async function handleThreadMaintenance(
  id: string | number,
  params: ThreadRefParamsShape,
  request: { method: string; params: Record<string, unknown> },
  options?: {
    releaseAfter?: boolean;
    alreadyInRequestedState?: RegExp;
  },
): Promise<void> {
  const initialSession = sessionsByBbThreadId.get(params.threadId);
  const settle = async (): Promise<void> => {
    if (options?.releaseAfter && initialSession !== undefined)
      await releaseSession(initialSession);
    sendResult(id, { ok: true });
  };
  try {
    await withChildForThread(params, async (connection) => {
      try {
        await sendMaintenanceRequestWithRetries(connection, request);
      } catch (error) {
        if (
          !(error instanceof Error) ||
          options?.alreadyInRequestedState?.test(error.message) !== true
        )
          throw error;
      }
    });
    await settle();
  } catch (error) {
    rejectWithCodexError(id, error);
  }
}

function rejectWithCodexError(id: string | number, error: unknown): void {
  const message = describeCodexLaunchError(error);
  const recovery = archivedSessionHint(message);
  if (recovery !== null) {
    sendError(id, BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR, message, { recovery });
    return;
  }
  sendError(id, BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR, message);
}

async function sendMaintenanceRequestWithRetries(
  connection: CodexAppServerConnection,
  request: { method: string; params: Record<string, unknown> },
): Promise<void> {
  const sendOnce = (): Promise<unknown> =>
    connection.request({
      method: request.method,
      params: request.params,
      resultSchema: ignoredChildResultSchema,
      timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
    });
  if (request.method !== "thread/name/set") {
    await sendOnce();
    return;
  }
  for (const retryDelayMs of CODEX_RENAME_RETRY_DELAYS_MS) {
    try {
      await sendOnce();
      return;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !CODEX_EMPTY_ROLLOUT_RENAME_ERROR_PATTERN.test(error.message)
      ) {
        throw error;
      }
      process.stderr.write(
        `codex rollout is not ready; retrying rename in ${retryDelayMs}ms.\n`,
      );
      await delay(retryDelayMs);
    }
  }
  await sendOnce();
}

async function handleSkillsConfigure(
  id: string | number,
  params: z.infer<typeof skillsConfigureParamsSchema>,
): Promise<void> {
  configuredSkillExtraRoots = params.roots.map((root) => root.path);
  try {
    for (const session of sessionsByBbThreadId.values()) {
      if (
        session.closing ||
        session.connection === null ||
        session.connection.exited
      ) {
        continue;
      }
      await session.connection.request({
        method: "skills/extraRoots/set",
        params: { extraRoots: configuredSkillExtraRoots },
        resultSchema: ignoredChildResultSchema,
        timeoutMs: CHILD_REQUEST_TIMEOUT_MS,
      });
    }
    sendResult(id, { ok: true });
  } catch (error) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
      error instanceof Error ? error.message : String(error),
    );
  }
}

async function handleRequest(
  request: CodexBridgeCommand & { id: string | number },
): Promise<void> {
  switch (request.method) {
    case "initialize":
      handleInitialize(request.id);
      break;
    case "model/list":
      await handleModelList(request.id, request.params);
      break;
    case "provider/account/current":
      await handleCurrentAccount(request.id, request.params);
      break;
    case "provider/account/profiles/list":
      await handleAccountProfiles(request.id, "list", request.params);
      break;
    case "provider/account/profiles/create":
      await handleAccountProfiles(request.id, "create", request.params);
      break;
    case "provider/account/profiles/revoke":
      await handleAccountProfiles(request.id, "revoke", request.params);
      break;
    case "provider/health":
      sendResult(
        request.id,
        await getCodexProviderHealth(
          buildProviderCliEnv(request.params.envVars),
        ),
      );
      break;
    case "provider/quota/reset":
      sendResult(request.id, await handleQuotaReset(request.params));
      break;
    case "provider/account/usage": {
      try {
        const binding = request.params.accountBinding;
        if (
          binding.providerId !== "codex" ||
          binding.identity.profile.kind !== "registered"
        )
          throw new CodexBoundAccountError("identity_mismatch");
        const account = await captureFrozenAccount(
          undefined,
          process.cwd(),
          binding,
          undefined,
          { kind: "registered", profileId: binding.identity.profile.profileId },
        );
        try {
          const result = await withAccountChild(
            account.prepared,
            async () => {
              const measurement = account.verifiedUsage;
              if (
                !measurement ||
                !isDeepStrictEqual(account.identity, binding.identity)
              )
                throw new CodexBoundAccountError("identity_mismatch");
              return {
                supported: true,
                accountIdentity: account.identity,
                usage: {
                  status: "ok",
                  accountEmail: null,
                  planLabel: null,
                  windows: profileUsageWindows(measurement.reading),
                  observedAt: measurement.at,
                },
              };
            },
            account,
          );
          sendResult(request.id, result);
        } finally {
          account.close();
        }
      } catch {
        sendError(
          request.id,
          BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
          "Profile quota unavailable",
        );
      }
      break;
    }
    case "provider/usage":
      if (
        [
          "accountBinding",
          "accountBindingId",
          "accountRef",
          "accountProfile",
        ].some((key) => Object.hasOwn(request.params, key))
      ) {
        sendError(
          request.id,
          BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
          "Account-selected usage is not supported by this ambient maintenance endpoint",
        );
        break;
      }
      sendResult(
        request.id,
        await getCodexProviderUsage(
          buildProviderCliEnv(request.params.envVars),
        ),
      );
      break;
    case "provider/installation/status":
      sendResult(
        request.id,
        await getCodexProviderInstallationStatus(
          buildProviderCliEnv(request.params.envVars),
          request.params.requirement,
          request.params.checkUpdates,
        ),
      );
      break;
    case "provider/installation/run":
      sendResult(
        request.id,
        await getCodexProviderInstallationRun(
          buildProviderCliEnv(request.params.envVars),
          request.params.action,
        ),
      );
      break;
    case "thread/start":
      await handleThreadConstruction(request.id, request.params, {
        kind: "start",
      });
      break;
    case "thread/resume":
      await handleThreadConstruction(request.id, request.params, {
        kind: "resume",
        providerThreadId: request.params.providerThreadId,
      });
      break;
    case "thread/fork":
      await handleThreadConstruction(request.id, request.params, {
        kind: "fork",
        sourceProviderThreadId: request.params.sourceProviderThreadId,
        ...(request.params.sourceProviderCheckpointId !== undefined
          ? {
              sourceProviderCheckpointId:
                request.params.sourceProviderCheckpointId,
            }
          : {}),
      });
      break;
    case "turn/start":
      await handleTurnStart(request.id, request.params);
      break;
    case "turn/steer":
      await handleTurnSteer(request.id, request.params);
      break;
    case "thread/stop":
      await handleThreadStop(request.id, request.params);
      break;
    case "thread/discard":
      await handleThreadMaintenance(
        request.id,
        request.params,
        {
          method: "thread/archive",
          params: { threadId: request.params.providerThreadId },
        },
        { releaseAfter: true },
      );
      break;
    case "thread/name/set":
      await handleThreadMaintenance(request.id, request.params, {
        method: "thread/name/set",
        params: {
          threadId: request.params.providerThreadId,
          name: request.params.title,
        },
      });
      break;
    case "thread/archive":
      await handleThreadMaintenance(
        request.id,
        request.params,
        {
          method: "thread/archive",
          params: { threadId: request.params.providerThreadId },
        },
        {
          releaseAfter: true,
          alreadyInRequestedState: CODEX_ALREADY_ARCHIVED_ERROR_PATTERN,
        },
      );
      break;
    case "thread/unarchive":
      await handleThreadMaintenance(
        request.id,
        request.params,
        {
          method: "thread/unarchive",
          params: { threadId: request.params.providerThreadId },
        },
        { alreadyInRequestedState: CODEX_NOT_ARCHIVED_ERROR_PATTERN },
      );
      break;
    case "thread/goal/clear":
      await handleThreadGoalClear(request.id, request.params);
      break;
    case "skills/configure":
      await handleSkillsConfigure(request.id, request.params);
      break;
  }
}

function handleParsedMessage(parsed: unknown): void {
  const response = decodeBridgeJsonRpcResponse(parsed);
  if (response && typeof response.id === "number") {
    const pending = pendingRuntimeRequests.get(response.id);
    if (pending) {
      pendingRuntimeRequests.delete(response.id);
      pending(response);
      return;
    }
  }

  const authEnvelope = bridgeRequestEnvelopeSchema.safeParse(parsed);
  if (
    authEnvelope.success &&
    isCodexProfileSignInMethod(authEnvelope.data.method)
  ) {
    const { id, method, params } = authEnvelope.data;
    void profileSignInBridge.request(method, params ?? {}).then(
      (result) => sendResult(id, result),
      () =>
        sendError(
          id,
          BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
          "Codex profile sign-in unavailable",
        ),
    );
    return;
  }

  const decoded = decodeCodexBridgeJsonRpcRequest(parsed);
  if (decoded.kind === "ignored") {
    return;
  }
  if (decoded.kind === "unknown-method") {
    sendError(
      decoded.id,
      BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
      `Unknown method "${decoded.method}"`,
    );
    return;
  }
  if (decoded.kind === "invalid-params") {
    sendError(
      decoded.id,
      BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
      `Invalid params for "${decoded.method}": ${decoded.issues}`,
    );
    return;
  }
  runBridgeRequest({ request: decoded.request, handleRequest, sendError });
}

export const handleLine = createBridgeLineHandler({ handleParsedMessage });

function killAllChildren(): void {
  for (const pending of pendingConstructions.values())
    pending.controller.abort();
  pendingConstructions.clear();
  for (const session of sessionsByBbThreadId.values()) {
    session.closing = true;
    session.boundAccount?.close();
    void session.connection?.kill();
    session.connection = null;
  }
  sessionsByBbThreadId.clear();
  for (const connection of maintenanceConnections) {
    void connection.kill();
  }
  maintenanceConnections.clear();
  bridgeDataDir = null;
  accountProfileRegistry = null;
}

/** @internal Test cleanup for bridge tests that create a persistent child. */
export const experimental_killAllChildrenForTests = killAllChildren;

export const experimental_providerBridge = experimental_defineProviderBridge({
  handleLine,
  start(context) {
    if (bridgeDataDir !== null) {
      if (
        internal_DO_NOT_USE_isProviderAuthWorker() &&
        signInStartup !== null &&
        (signInStartup.tempDir !== context.tempDir ||
          !isDeepStrictEqual(
            signInStartup.host,
            context.internal_DO_NOT_USE_authHost,
          ))
      )
        throw new CodexBoundAccountError("profile_unavailable");
      if (bridgeDataDir !== context.dataDir)
        throw new CodexBoundAccountError("profile_unavailable");
      return;
    }
    bridgeDataDir = context.dataDir;
    if (internal_DO_NOT_USE_isProviderAuthWorker())
      signInStartup = Object.freeze({
        dataDir: context.dataDir,
        tempDir: context.tempDir,
        host: context.internal_DO_NOT_USE_authHost,
        env: Object.freeze({ ...process.env }),
      });
  },
  onClose: () => {
    void profileSignInBridge.close().finally(() => {
      killAllChildren();
      process.exit(0);
    });
  },
  onSigterm: () => {
    void profileSignInBridge.close().finally(() => {
      killAllChildren();
      process.exit(0);
    });
  },
  onSigint: () => {
    void profileSignInBridge.close().finally(() => {
      killAllChildren();
      process.exit(0);
    });
  },
});
