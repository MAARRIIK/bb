import type { QuotaNativeRequest, QuotaNativeAnswer } from "@bb/domain";
import type {
  PermissionMode,
  ProviderAccountBindingSnapshot,
  ProviderAccountProfileSelector,
  ProviderCurrentAccountIdentity,
  AvailableModel,
  ClientTurnRequestId,
  DynamicTool,
  InstructionMode,
  JsonObject,
  PendingInteractionCreate,
  PendingInteractionResolution,
  PromptInput,
  ProviderFork,
  ProviderRecoveryKind,
  ProviderSessionSource,
  RuntimeThreadExecutionOptions,
  ThreadEvent,
  ToolCallRequest,
  ToolCallResponse,
} from "@bb/domain";
import type {
  ProviderHealthResult,
  ProviderAccountProfilesListResult,
  ProviderAccountProfilesCreateResult,
  ProviderAccountProfilesRevokeResult,
  CommandListResult,
  ProviderInstallationRunResult,
  ProviderInstallationStatus,
  ProviderUsageResult,
  SkillsConfigureRoot,
} from "@bb/provider-bridge-protocol";
import type { RuntimeOpenBackgroundWork } from "./runtime-background-work-state.js";

export type AgentRuntimeShellEnvironment = Record<string, string>;

export interface AgentRuntimeContributedEnvEntry {
  name: string;
  value: string | { serverPath: string };
  source:
    | { plugin: string }
    | { core: "machine-git" | "machine-environment" | "project-environment" };
  reason: string;
}

export type AgentRuntimeExecutionOptions = RuntimeThreadExecutionOptions;

export type AgentRuntimeSkillRoot = SkillsConfigureRoot;

export interface AgentRuntimeProcessExitThreadState {
  activeTurnId: string | null;
  pendingTurnStart: boolean;
  providerThreadId: string | null;
  threadId: string;
}

export interface AgentRuntimeProcessExitInfo {
  providerId: string;
  providerSessionId: string | null;
  threads: AgentRuntimeProcessExitThreadState[];
  code: number | null;
  expected: boolean;
  signal: string | null;
  stderr: string | null;
}

export interface AgentRuntimeOptions {
  hostId?: string;
  workspacePath: string;

  env?: Record<string, string>;

  shellEnv?: AgentRuntimeShellEnvironment;

  threadStorageRootPath?: string;

  bridgeBundleDir?: string;
  turnStartWatchdog?: { thresholdMs?: number; intervalMs?: number };
  rateLimitRetry?: { delaysMs?: readonly number[] };
  threadCreation?: { requestTimeoutMs?: number };

  skillRoots?: readonly AgentRuntimeSkillRoot[];

  onEvent: (event: ThreadEvent, source: ProviderSessionSource) => void;

  onToolCall: (
    request: ToolCallRequest,
    signal: AbortSignal | undefined,
    source: ProviderSessionSource,
  ) => Promise<ToolCallResponse>;

  onInteractiveRequest?: (
    request: PendingInteractionCreate,
    signal: AbortSignal,
    source: ProviderSessionSource,
  ) => Promise<PendingInteractionResolution>;

  onStderr?: (line: string, threadId?: string) => void;

  onProcessExit?: (info: AgentRuntimeProcessExitInfo) => void;

  onProviderRecovery?: (hint: AgentRuntimeProviderRecoveryHint) => void;
}

export interface AgentRuntimeProviderRecoveryHint {
  providerId: string;
  threadId?: string;
  kind: ProviderRecoveryKind;
  message: string;
  retryable: boolean;
}

export interface AgentRuntimeBridgeLaunch {
  pluginId: string;
  dataDir: string;
  source: { kind: "artifact"; digest: string; artifactPath: string };
  capabilities: {
    providerInstallation: boolean;
    supportsServiceTier: boolean;
    permissionModes: PermissionMode[];
    supportsThreadArchive: boolean;
    supportsThreadRename: boolean;
    fork: ProviderFork;
  };
  providerOptions: JsonObject;
  envPassthrough: readonly string[];
  privateEnvNames?: readonly string[];
}

export interface EnsureProviderArgs {
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  providerId: string;
  providerSessionId?: string | null;
}

export interface StartThreadArgs {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  accountProfile?: ProviderAccountProfileSelector;
  environmentThreadId?: string;
  additionalWorkspaceWriteRoots: readonly string[];
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  environmentId: string;
  threadId: string;
  projectId: string;
  providerId: string;
  providerSessionId?: string | null;
  contributedEnv?: readonly AgentRuntimeContributedEnvEntry[];
  clientRequestId?: ClientTurnRequestId;
  input?: PromptInput[];
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  instructionMode?: InstructionMode;
  fork?: {
    sourceProviderThreadId: string;
    sourceProviderCheckpointId?: string;
  };
}

export interface StartThreadResult {
  accountIdentity?: ProviderCurrentAccountIdentity | null;
  providerThreadId: string;
}

interface PrepareProviderSessionArgs extends Omit<
  StartThreadArgs,
  | "environmentThreadId"
  | "input"
  | "clientRequestId"
  | "fork"
  | "providerSessionId"
> {
  leaseId: string;
  providerSessionId: string;
  expectedSource: ProviderSessionSource;
}

interface PreparedProviderSessionTargetArgs {
  leaseId: string;
  threadId: string;
  target: AgentRuntimeProviderSession;
}

interface PrepareThreadRewindArgs {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  accountProfile?: ProviderAccountProfileSelector;
  additionalWorkspaceWriteRoots: readonly string[];
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  environmentId: string;
  threadId: string;
  leaseId: string;
  projectId: string;
  providerId: string;
  providerSessionId?: string | null;
  contributedEnv?: readonly AgentRuntimeContributedEnvEntry[];
  sourceProviderThreadId: string;
  retainThroughProviderCheckpoint: string;
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  instructionMode?: InstructionMode;
}

interface PrepareThreadRewindResult {
  accountIdentity?: ProviderCurrentAccountIdentity | null;
  providerThreadId: string;
}

interface DiscardThreadRewindArgs {
  leaseId: string;
}

export interface ResumeThreadArgs {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  accountProfile?: ProviderAccountProfileSelector;
  additionalWorkspaceWriteRoots: readonly string[];
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  environmentId: string;
  threadId: string;
  projectId?: string;
  providerThreadId: string;
  providerId: string;
  providerSessionId?: string | null;
  contributedEnv?: readonly AgentRuntimeContributedEnvEntry[];
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  instructionMode?: InstructionMode;
}

export interface ResumeThreadResult {
  accountIdentity?: ProviderCurrentAccountIdentity | null;
  providerThreadId: string;
}

export interface RunTurnArgs {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  accountProfile?: ProviderAccountProfileSelector;
  threadId: string;
  input: PromptInput[];
  clientRequestId: ClientTurnRequestId;
  options: AgentRuntimeExecutionOptions;
  contributedEnv?: readonly AgentRuntimeContributedEnvEntry[];
  instructions?: string;
  dynamicTools?: DynamicTool[];
  instructionMode?: InstructionMode;
}

export type RunTurnResult = { status: "started" } | { status: "unconfirmed" };

export interface SteerTurnArgs {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  accountProfile?: ProviderAccountProfileSelector;
  threadId: string;
  expectedTurnId: string;
  input: PromptInput[];
  clientRequestId: ClientTurnRequestId;
  options: AgentRuntimeExecutionOptions;
  contributedEnv?: readonly AgentRuntimeContributedEnvEntry[];
  instructions?: string;
}

interface SteerTurnAppliedResult {
  status: "steered";
}

interface SteerTurnStaleResult {
  status: "stale";
  activeTurnId: string | null;
}

interface SteerTurnUnconfirmedResult {
  status: "unconfirmed";
}

export type SteerTurnResult =
  | SteerTurnAppliedResult
  | SteerTurnStaleResult
  | SteerTurnUnconfirmedResult;

export interface StopThreadArgs {
  threadId: string;
}

export interface StopThreadResult {
  providerCheckpointId: string | null;
}

export interface AgentRuntimeProviderSession {
  providerId: string;
  providerSessionId: string | null;
  providerThreadId: string;
}

export interface WaitForActiveTurnArgs {
  timeoutMs: number;
}

export interface ReapIdleProviderSessionsArgs {
  idleForMs: number;
  nowMs: number;
  runThreadExclusive?: (
    threadId: string,
    work: () => Promise<ReapedIdleProviderSession | null>,
  ) => Promise<ReapedIdleProviderSession | null>;
}

export interface ReapedIdleProviderSession {
  idleForMs: number;
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

export interface ReapIdleProviderSessionsResult {
  reapedSessions: ReapedIdleProviderSession[];
}

interface AcceptedThreadMaintenanceContext {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  cwd?: string;
}

export interface RenameThreadArgs extends AcceptedThreadMaintenanceContext {
  threadId: string;
  title: string;
}

interface ClearThreadGoalArgs extends AcceptedThreadMaintenanceContext {
  threadId: string;
}

interface ArchiveThreadArgs extends AcceptedThreadMaintenanceContext {
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

interface UnarchiveThreadArgs extends AcceptedThreadMaintenanceContext {
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

export interface ListModelsArgs {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  accountProfile?: ProviderAccountProfileSelector;
  selectedModel?: string;
  providerId: string;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  cwd?: string;
  contributedEnv: readonly AgentRuntimeContributedEnvEntry[];
}

export interface ListCommandsArgs {
  providerId: string;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  cwd: string;
  contributedEnv: readonly AgentRuntimeContributedEnvEntry[];
}

interface ProviderUsageArgs {
  providerId: string;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  cwd?: string;
}

interface ProviderMaintenanceArgs extends ProviderUsageArgs {
  contributedEnv: readonly AgentRuntimeContributedEnvEntry[];
}

interface ProviderInstallationStatusArgs extends ProviderMaintenanceArgs {
  requirement?: "thread_rewind";
  checkUpdates?: boolean;
}

export interface AgentRuntime {
  prepareProviderSession(
    args: PrepareProviderSessionArgs,
  ): Promise<AgentRuntimeProviderSession>;
  adoptProviderSession(
    args: PreparedProviderSessionTargetArgs,
  ): Promise<AgentRuntimeProviderSession>;
  rollbackProviderSession(
    args: PreparedProviderSessionTargetArgs & {
      restoreSource: ProviderSessionSource;
    },
  ): Promise<AgentRuntimeProviderSession | null>;
  finalizeProviderSession(
    args: PreparedProviderSessionTargetArgs,
  ): Promise<void>;
  discardPreparedProviderSession(args: {
    leaseId: string;
    threadId: string;
  }): Promise<void>;
  ensureProvider(args: EnsureProviderArgs): Promise<void>;

  startThread(args: StartThreadArgs): Promise<StartThreadResult>;

  prepareThreadRewind(
    args: PrepareThreadRewindArgs,
  ): Promise<PrepareThreadRewindResult>;

  discardThreadRewind(args: DiscardThreadRewindArgs): Promise<void>;

  resumeThread(args: ResumeThreadArgs): Promise<ResumeThreadResult>;

  runTurn(args: RunTurnArgs): Promise<RunTurnResult>;

  steerTurn(args: SteerTurnArgs): Promise<SteerTurnResult>;

  stopThread(args: StopThreadArgs): Promise<StopThreadResult>;

  clearThreadGoal(args: ClearThreadGoalArgs): Promise<{ cleared: boolean }>;

  renameThread(args: RenameThreadArgs): Promise<void>;

  archiveThread(args: ArchiveThreadArgs): Promise<void>;

  unarchiveThread(args: UnarchiveThreadArgs): Promise<void>;

  listModels(args: ListModelsArgs): Promise<{
    accountIdentity?: ProviderCurrentAccountIdentity | null;
    models: AvailableModel[];
    selectedOnlyModels: AvailableModel[];
  }>;

  listCommands(args: ListCommandsArgs): Promise<CommandListResult>;

  providerAccountCurrent(
    args: ProviderMaintenanceArgs & {
      cwd: string;
      accountBinding?: ProviderAccountBindingSnapshot | null;
      accountProfile?: ProviderAccountProfileSelector;
    },
  ): Promise<ProviderCurrentAccountIdentity>;

  providerAccountProfilesList(args: {
    providerId: string;
    bridgeLaunch: AgentRuntimeBridgeLaunch;
  }): Promise<ProviderAccountProfilesListResult>;

  providerAccountProfilesCreate(args: {
    providerId: string;
    bridgeLaunch: AgentRuntimeBridgeLaunch;
  }): Promise<ProviderAccountProfilesCreateResult>;

  providerAccountProfilesRevoke(args: {
    providerId: string;
    bridgeLaunch: AgentRuntimeBridgeLaunch;
    profileId: string;
  }): Promise<ProviderAccountProfilesRevokeResult>;

  providerHealth(args: ProviderMaintenanceArgs): Promise<ProviderHealthResult>;

  providerUsage(
    args: ProviderUsageArgs & {
      profileBinding?: ProviderAccountBindingSnapshot;
    },
  ): Promise<ProviderUsageResult>;
  providerQuotaReset?(args: {
    providerId: string;
    request: QuotaNativeRequest;
  }): Promise<QuotaNativeAnswer>;

  providerInstallationStatus(
    args: ProviderInstallationStatusArgs,
  ): Promise<ProviderInstallationStatus>;

  providerInstallationRun(
    args: ProviderMaintenanceArgs & { action: "install" | "update" },
  ): Promise<ProviderInstallationRunResult>;

  listRunningProviders(): string[];

  getActiveTurnId(threadId: string): string | null;

  getActiveTurnRequestIds(threadId: string): string[];

  waitForActiveTurn(
    threadId: string,
    args: WaitForActiveTurnArgs,
  ): Promise<string | null>;

  getProviderSession(threadId: string): AgentRuntimeProviderSession | null;

  reapIdleProviderSessions(
    args: ReapIdleProviderSessionsArgs,
  ): Promise<ReapIdleProviderSessionsResult>;

  hasThread(threadId: string): boolean;

  getLiveThreadIds(): string[];

  hasOpenBackgroundWork(): boolean;

  hasPendingProviderSessionTransition(): boolean;

  listOpenBackgroundWork(): RuntimeOpenBackgroundWork[];

  shutdown(): Promise<void>;
}
