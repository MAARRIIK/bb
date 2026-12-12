import { isDeepStrictEqual } from "node:util";
import { and, eq } from "drizzle-orm";
import { resolveThreadProviderAccountBinding } from "../providers/provider-account-bindings.js";
import { getAgentTeamThreadOwner } from "../teams/agent-team-thread-ownership.js";
import { requireProviderTransitionSettled } from "./provider-transition-guard.js";
import {
  assertProviderThreadMessageMutationClaimInTransaction,
  commitProviderThreadMessageMutationInTransaction,
  type ProviderThreadMessageMutationClaim,
  getEnvironment,
  getThread,
  getAgentTeamRuntimeContext,
  assertAgentTeamControllerManagedInputInTransaction,
  getAgentTeamManagedInputByQueue,
  getAgentTeamGraphInputDisposition,
  getAgentTeamGraphScope,
  agentTeamGraphDecisions,
  queuedTaskRuns,
  readThreadRunState,
} from "@bb/db";
import type { DbConnection, DbTransaction, EnvironmentRow } from "@bb/db";
import type {
  ClientTurnRequestId,
  ThreadTurnRequestKind,
  PromptInput,
  QueuedMessageSystemNotice,
  ResolvedThreadExecutionOptions,
  Thread,
  ThreadTurnInitiator,
  TurnRequestTarget,
} from "@bb/domain";
import {
  flattenPromptInputGroups,
  isStandaloneBuiltinClearCommand,
  isStandaloneBuiltinCompactCommand,
} from "@bb/domain";
import type { SendMessageRequest } from "@bb/server-contract";
import { renderTemplate } from "@bb/templates";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  addRequestIdToTurnSubmitCommandPayload,
  buildExecutionOptions,
  buildThreadStartCommand,
  prepareTurnSubmitCommandPayload,
} from "./thread-commands.js";
import {
  appendPreparedClientTurnRequestedEventWithNotificationInTransaction,
  type AppendedClientTurnRequestWithNotification,
  createClientTurnRequestId,
  getActiveTurnId,
  type TurnRequestRetryMarker,
} from "./thread-events.js";
import { recoverThreadModelOverride } from "./thread-execution-override.js";
import {
  ensureThreadCanStartRequest,
  prepareReadyThreadTurnCommand,
} from "./thread-lifecycle.js";
import {
  dispatchTurnDuringReprovision,
  requireReadyThreadEnvironment,
} from "./thread-turn-dispatch.js";
import { resolveDispatchAuthor } from "./dispatch-author.js";
import { resolvePermissionEscalation } from "./thread-runtime-config.js";
import { resolveThreadRuntimeState } from "./thread-runtime-display.js";
import { recordAcceptedPromptHistoryEntry } from "../prompt-history.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import {
  LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  startLiveHostCommand,
  createLiveHostCommandExecution,
  settleLiveHostCommandFailure,
} from "../hosts/live-command.js";
import {
  inactiveHostUnavailableDetails,
  threadNotWritableReasonForStatus,
  throwHostUnavailable,
  throwSenderThreadInvalid,
  throwThreadNotWritable,
} from "../lib/lifecycle-api-errors.js";
import { resolvePromptAttachmentReferences } from "../projects/attachments.js";
import { threadTargetHostId } from "./dispatch-attempt.js";
import { resolvePluginMentionContextInputs } from "../plugins/plugin-mentions.js";
import { clearThreadContext } from "./thread-context-clear.js";
import { withThreadSendGuard } from "./thread-session-guard.js";
import {
  runThreadLifecycleInTransaction,
  type ThreadLifecycleOutcome,
  type ThreadLifecycleTransactionDeps,
} from "./lifecycle/run.js";
import { finishThreadLifecycleInBackground } from "./lifecycle/finish.js";
import {
  prependDeferredFirstTurnContext,
  requireDeferredFirstTurnContextCurrent,
  resolveDeferredFirstTurnContext,
  type GroupedPrompt,
  type PromptWithGroups,
} from "./deferred-first-turn-context.js";
import type {
  TelemetryEvent,
  TelemetryInitiator,
} from "../system/telemetry.js";
import {
  initiatorTelemetryProperty,
  resolveTelemetryInitiator,
} from "./telemetry-initiator.js";
import { assertThreadHostAcceptsWork } from "./thread-host-admission.js";

type SendThreadMessageMode = SendMessageRequest["mode"];
type TextPromptInput = Extract<PromptInput, { type: "text" }>;
type SendThreadMessageTrigger = "auto-dispatch" | "user";

type SendThreadMessagePayload = SendMessageRequest & {
  inputGroups?: PromptInput[][];
};

interface SendThreadMessageArgs {
  mutationClaim?: ProviderThreadMessageMutationClaim;
  deferLaunch?: (launch: () => void | Promise<void>) => void;
  validateExecution?: (args: {
    input: PromptInput[];
    execution: ResolvedThreadExecutionOptions;
  }) => void;
  beforeAppendInTransaction?: SendThreadMessageTransactionPreflight;
  /**
   * Present only when this send re-submits a failed turn. Marks the turn event
   * as attempt N of an earlier request, which is what makes the next failure's
   * attempt number correct without a separate tally.
   */
  retryOf?: TurnRequestRetryMarker;
  environment: EnvironmentRow;
  historyReplacement?: {
    forkSourceProviderThreadId: string | null;
    onCommandSettled?: () => void | Promise<void>;
  };
  originPluginId: string | null;
  payload: SendThreadMessagePayload;
  systemNotice?: QueuedMessageSystemNotice;
  thread: Thread;
  trigger: SendThreadMessageTrigger;
}

interface ResolveMessageSenderArgs {
  senderThreadId?: string;
  targetThread: Thread;
}

interface FormatAgentThreadInputArgs {
  input: PromptInput[];
  senderThreadId: string;
}

interface BuildAgentThreadMessageTextArgs {
  messageText: string;
  senderThreadId: string;
}

interface SendThreadMessageTransactionPreflightArgs {
  tx: DbTransaction;
  requestId: ClientTurnRequestId | null;
}

interface SendThreadMessageQueueRequestArgs {
  requestEventSequence: number;
  tx: DbTransaction;
}

interface SendThreadMessageQueueRequestResult {
  lifecycle: ThreadLifecycleOutcome;
}

export interface SendThreadMessageTransactionPreflight {
  (args: SendThreadMessageTransactionPreflightArgs): void;
}

interface SendThreadMessageQueueRequest {
  (
    args: SendThreadMessageQueueRequestArgs,
  ): SendThreadMessageQueueRequestResult;
}

interface AppendAndQueueSendThreadMessageArgs {
  autoTaskClass?: import("@bb/domain").AutoDecision["taskClass"];
  autoStrategy?: import("@bb/domain").AutoStrategy;
  mutationClaim?: ProviderThreadMessageMutationClaim;
  /** Retry provenance; absent for an original dispatch. */
  retryOf?: TurnRequestRetryMarker;
  beforeAppendInTransaction?: SendThreadMessageTransactionPreflight;
  db: DbConnection;
  environmentId: string | null;
  execution: ResolvedThreadExecutionOptions;
  initiator: ThreadTurnInitiator;
  input: PromptInput[];
  clientLanguage?: SendMessageRequest["clientLanguage"];
  inputGroups?: PromptInput[][];
  originPluginId: string | null;
  queueInTransaction: SendThreadMessageQueueRequest;
  requestId: ClientTurnRequestId;
  senderThreadId: string | null;
  systemNotice: QueuedMessageSystemNotice | undefined;
  target: TurnRequestTarget;
  thread: Thread;
}

interface AppendAndQueueSendThreadMessageResult {
  lifecycle: ThreadLifecycleOutcome;
  request: AppendedClientTurnRequestWithNotification;
}

export function ensureThreadIsNotAwaitingUserInteraction(
  deps: Pick<AppDeps, "pendingInteractions">,
  threadId: string,
): void {
  if (
    !deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(threadId)
  ) {
    return;
  }

  throw new ApiError(
    409,
    "awaiting_user_interaction",
    "Thread is awaiting user interaction. Resolve the pending interaction before sending another prompt.",
  );
}

export function ensureThreadIsWritable(
  thread: Thread,
  allowStopping = false,
): void {
  if (thread.archivedAt) {
    throwThreadNotWritable(thread, "archived", "Thread is archived");
  }
  if (thread.status === "stopping" && !allowStopping) {
    throwThreadNotWritable(thread, "stopping", "Thread is stopping");
  }
  if (thread.deletedAt !== null) {
    throwThreadNotWritable(thread, "deleted", "Thread is deleted");
  }
}

/**
 * The queue's own writability, which a requested stop does not revoke.
 *
 * Everything else a stopping thread rejects is work against the run that is
 * being torn down. The queue is the opposite: it holds what the user wants to
 * happen NEXT, and the seconds a stop takes to land are exactly when they
 * reach for it. Rows still cannot dispatch mid-stop — the dispatch checkpoint
 * queues them on a `stopping` wait — but composing, editing, reordering and
 * asking for one to go first all stay available.
 */
export function ensureThreadQueueIsWritable(thread: Thread): void {
  ensureThreadIsWritable(thread, true);
}

function hasCommandMention(input: readonly PromptInput[]): boolean {
  return input.some(
    (item) =>
      item.type === "text" &&
      item.mentions.some((mention) => mention.resource.kind === "command"),
  );
}

function resolveSendMode(
  thread: Thread,
  requestedMode: SendThreadMessageMode,
): "start" | "auto" | "steer" {
  if (requestedMode === "start") {
    if (thread.status === "active") {
      throwThreadNotWritable(
        thread,
        "already_active",
        "Thread is already active",
      );
    }
    return "start";
  }
  if (requestedMode === "steer" || requestedMode === "steer-if-active") {
    if (thread.status === "active") {
      return "steer";
    }
    if (
      thread.status === "idle" ||
      (requestedMode === "steer-if-active" && thread.status === "error")
    ) {
      return "start";
    }
    throwThreadNotWritable(
      thread,
      threadNotWritableReasonForStatus(thread.status),
      "Thread is not active",
    );
  }
  if (requestedMode === "queue-if-active") {
    if (thread.status === "active") {
      throwThreadNotWritable(
        thread,
        "already_active",
        "Thread is already active",
      );
    }
    return "start";
  }
  if (thread.status === "active") {
    return "auto";
  }
  return "start";
}

function ensureRuntimeCanAcceptActiveSend(
  deps: Pick<AppDeps, "db" | "hub">,
  args: Pick<SendThreadMessageArgs, "environment" | "thread">,
): void {
  if (args.thread.status !== "active") {
    return;
  }

  const runtime = resolveThreadRuntimeState(deps, {
    environmentHostId: args.environment.hostId,
    status: args.thread.status,
  });
  if (runtime.displayStatus === "active") {
    return;
  }

  throwHostUnavailable(
    502,
    "Host daemon is not connected",
    inactiveHostUnavailableDetails(),
  );
}

export function resolveMessageSenderThreadId(
  deps: Pick<AppDeps, "db">,
  args: ResolveMessageSenderArgs,
): string | null {
  if (!args.senderThreadId || args.senderThreadId === args.targetThread.id) {
    return null;
  }

  const senderThread = getThread(deps.db, args.senderThreadId);
  if (!senderThread) {
    throwSenderThreadInvalid("not_found");
  }
  if (senderThread.deletedAt !== null) {
    throwSenderThreadInvalid("deleted");
  }

  return senderThread.id;
}

function buildAgentThreadMessageText(
  args: BuildAgentThreadMessageTextArgs,
): string {
  return renderTemplate("agentThreadMessage", {
    messageText: args.messageText,
    senderThreadId: args.senderThreadId,
  });
}

export function formatAgentThreadInput(
  args: FormatAgentThreadInputArgs,
): PromptInput[] {
  const firstTextIndex = args.input.findIndex((item) => item.type === "text");
  if (firstTextIndex === -1) {
    const textItem: TextPromptInput = {
      type: "text",
      text: buildAgentThreadMessageText({
        messageText: "",
        senderThreadId: args.senderThreadId,
      }),
      mentions: [],
    };
    return [textItem, ...args.input];
  }

  return args.input.map((item, index) => {
    if (index !== firstTextIndex || item.type !== "text") {
      return item;
    }
    return {
      ...item,
      text: buildAgentThreadMessageText({
        messageText: item.text,
        senderThreadId: args.senderThreadId,
      }),
    };
  });
}

export function appendPluginMentionContext(
  prompt: GroupedPrompt,
): Promise<GroupedPrompt>;
export function appendPluginMentionContext(
  prompt: PromptWithGroups,
): Promise<PromptWithGroups>;
export async function appendPluginMentionContext(
  prompt: PromptWithGroups,
): Promise<PromptWithGroups> {
  const pluginMentionContext = await resolvePluginMentionContextInputs(
    prompt.input,
  );
  if (pluginMentionContext.length === 0) {
    return prompt;
  }
  const inputGroups = prompt.inputGroups;
  return {
    input: [...prompt.input, ...pluginMentionContext],
    ...(inputGroups !== undefined
      ? {
          inputGroups:
            inputGroups.length > 0
              ? [
                  ...inputGroups.slice(0, -1),
                  [
                    ...inputGroups[inputGroups.length - 1]!,
                    ...pluginMentionContext,
                  ],
                ]
              : inputGroups,
        }
      : {}),
  };
}

type UserMessageSentProperties = Extract<
  TelemetryEvent,
  { name: "user_message_sent" }
>["properties"];

export function captureUserMessageSentTelemetry(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "config" | "telemetry">,
  args: {
    isChildThread: boolean;
    messageSource: UserMessageSentProperties["message_source"];
    providerId: string;
    initiator: TelemetryInitiator;
  },
): void {
  deps.telemetry.capture({
    name: "user_message_sent",
    properties: {
      is_child_thread: args.isChildThread,
      message_source: args.messageSource,
      provider: args.providerId,
      ...initiatorTelemetryProperty(deps.config.featureFlags, args.initiator),
    },
  });
}

function appendAndQueueSendThreadMessageInTransaction({
  autoTaskClass,
  autoStrategy,
  retryOf,
  mutationClaim,
  beforeAppendInTransaction,
  db,
  environmentId,
  execution,
  initiator,
  input,
  inputGroups,
  clientLanguage,
  originPluginId,
  queueInTransaction,
  requestId,
  senderThreadId,
  systemNotice,
  target,
  thread,
}: AppendAndQueueSendThreadMessageArgs): AppendAndQueueSendThreadMessageResult {
  let lifecycle: ThreadLifecycleOutcome | null = null;
  const request = db.transaction(
    (tx) => {
      assertThreadHostAcceptsWork(tx, thread);
      if (mutationClaim !== undefined)
        assertProviderThreadMessageMutationClaimInTransaction(tx, {
          claim: mutationClaim,
          now: Date.now(),
        });
      beforeAppendInTransaction?.({ tx, requestId });
      const appended =
        appendPreparedClientTurnRequestedEventWithNotificationInTransaction(
          tx,
          {
            threadId: thread.id,
            environmentId,
            type: "client/turn/requested",
            ...(retryOf !== undefined ? { retryOf } : {}),
            input,
            clientLanguage,
            ...(inputGroups !== undefined ? { inputGroups } : {}),
            execution,
            autoTaskClass,
            autoStrategy,
            initiator,
            originPluginId,
            senderThreadId,
            ...(systemNotice !== undefined
              ? {
                  systemMessageKind: systemNotice.kind,
                  systemMessageSubject: systemNotice.subject,
                }
              : {}),
            requestMethod: "turn/start",
            source: "tell",
            target,
            requestId,
          },
        );
      recordAcceptedPromptHistoryEntry(
        { db: tx },
        {
          thread,
          input,
          initiator,
          target,
          requestSequence: appended.sequence,
        },
      );
      const queueResult = queueInTransaction({
        requestEventSequence: appended.sequence,
        tx,
      });
      lifecycle = queueResult.lifecycle;
      if (mutationClaim !== undefined)
        commitProviderThreadMessageMutationInTransaction(tx, {
          claim: mutationClaim,
          nativeRequestId: requestId,
          queuedMessageId: null,
          providerId: thread.providerId,
          now: Date.now(),
        });
      return appended;
    },
    { behavior: "immediate" },
  );
  if (lifecycle === null) {
    throw new Error(`Thread ${thread.id} send recorded no lifecycle outcome`);
  }
  return { lifecycle, request };
}

function recordSentTurnRequestInTransaction(
  deps: ThreadLifecycleTransactionDeps,
  args: {
    hostId: string;
    kind: ThreadTurnRequestKind;
    requestId: ClientTurnRequestId;
    threadId: string;
  },
): ThreadLifecycleOutcome {
  const outcome = runThreadLifecycleInTransaction(deps, args.threadId, {
    type: "request.sent",
    request: {
      hostId: args.hostId,
      kind: args.kind,
      requestId: args.requestId,
      syncTitle: false,
    },
    now: Date.now(),
  });
  if (outcome.refusal !== null) {
    throw new ApiError(
      409,
      "invalid_request",
      `Thread ${args.threadId} cannot take a ${args.kind} request (${outcome.refusal})`,
    );
  }
  return outcome;
}

export function assertThreadMessageMutationClaim(
  db: DbConnection,
  claim: ProviderThreadMessageMutationClaim | undefined,
): void {
  if (claim !== undefined)
    db.transaction((tx) =>
      assertProviderThreadMessageMutationClaimInTransaction(tx, {
        claim,
        now: Date.now(),
      }),
    );
}

export async function sendThreadMessage(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: SendThreadMessageArgs,
): Promise<number | null> {
  assertThreadMessageMutationClaim(deps.db, args.mutationClaim);
  if (
    args.mutationClaim !== undefined &&
    (isStandaloneBuiltinClearCommand(args.payload.input) ||
      isStandaloneBuiltinCompactCommand(args.payload.input))
  )
    throw new ApiError(
      400,
      "invalid_request",
      "Standalone /clear and /compact commands do not support a stable message identity",
    );
  if (isStandaloneBuiltinClearCommand(args.payload.input)) {
    await clearThreadContext(deps, {
      ...(args.beforeAppendInTransaction !== undefined
        ? {
            beforeCommitInTransaction: ({ tx }) =>
              args.beforeAppendInTransaction?.({ tx, requestId: null }),
          }
        : {}),
      environment: args.environment,
      thread: args.thread,
    });
    return null;
  }
  return withThreadSendGuard(args.thread.id, () => {
    requireProviderTransitionSettled(deps.db, args.thread.id);
    return sendThreadMessageWithoutContextClear(deps, args);
  });
}

async function sendThreadMessageWithoutContextClear(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: SendThreadMessageArgs,
): Promise<number> {
  const { environment, payload, thread } = args;
  assertThreadMessageMutationClaim(deps.db, args.mutationClaim);
  const managedThread = getAgentTeamThreadOwner(deps.db, thread.id) !== null;
  ensureThreadIsWritable(thread);
  if (args.trigger === "user") {
    ensureThreadIsNotAwaitingUserInteraction(deps, thread.id);
  }
  const mode = resolveSendMode(thread, payload.mode);
  if (args.deferLaunch !== undefined && (!managedThread || mode !== "start"))
    throw new ApiError(409, "invalid_request", "Deferred dispatch requires a managed start-turn input");
  ensureRuntimeCanAcceptActiveSend(deps, args);
  if (mode === "start") {
    ensureThreadCanStartRequest(thread);
  }
  const senderThreadId = resolveMessageSenderThreadId(deps, {
    senderThreadId: payload.senderThreadId,
    targetThread: thread,
  });
  let inputGroups = payload.inputGroups
    ? payload.inputGroups.map((inputGroup) =>
        senderThreadId
          ? formatAgentThreadInput({
              input: inputGroup,
              senderThreadId,
            })
          : inputGroup,
      )
    : undefined;
  let input =
    inputGroups !== undefined
      ? flattenPromptInputGroups(inputGroups)
      : senderThreadId
        ? formatAgentThreadInput({
            input: payload.input,
            senderThreadId,
          })
        : payload.input;
  if (!managedThread)
    ({ input, inputGroups } = await appendPluginMentionContext({
      input,
      ...(inputGroups !== undefined ? { inputGroups } : {}),
    }));
  assertThreadMessageMutationClaim(deps.db, args.mutationClaim);
  const deferredFirstTurnContext =
    args.retryOf === undefined
      ? resolveDeferredFirstTurnContext(deps.db, thread.id)
      : null;
  ({ input, inputGroups } = prependDeferredFirstTurnContext(
    { input, ...(inputGroups !== undefined ? { inputGroups } : {}) },
    deferredFirstTurnContext,
  ));
  const beforeAppendInTransaction: SendThreadMessageTransactionPreflight = ({
    tx,
    requestId,
  }) => {
    if (args.mutationClaim !== undefined)
      assertProviderThreadMessageMutationClaimInTransaction(tx, {
        claim: args.mutationClaim,
        now: Date.now(),
      });
    args.beforeAppendInTransaction?.({ tx, requestId });
    if (deferredFirstTurnContext) {
      requireDeferredFirstTurnContextCurrent(tx, {
        origin: deferredFirstTurnContext.origin,
        threadId: thread.id,
      });
    }
  };
  const resolvedInput = managedThread
    ? input
    : await resolvePromptAttachmentReferences({
        db: deps.db,
        dataDir: deps.config.dataDir,
        input,
        projectId: thread.projectId,
        hostId: threadTargetHostId(deps, thread),
      });
  assertThreadMessageMutationClaim(deps.db, args.mutationClaim);
  const resolvedByInput = new Map(
    input.map((item, index) => [item, resolvedInput[index]!]),
  );
  input = resolvedInput;
  inputGroups = inputGroups?.map((group) =>
    group.map((item) => resolvedByInput.get(item) ?? item),
  );
  // Agent-originated CLI sends still appear as normal turn requests in the
  // timeline, while initiator lets policy distinguish the source. A retry is
  // `system` whatever the original was: nobody asked for it a second time, and
  // counting it as a user message would inflate every "messages sent" figure by
  // however many times the provider happened to be rate limited.
  const { initiator } = resolveDispatchAuthor({
    retrying: args.retryOf !== undefined,
    systemNotice: args.systemNotice !== undefined,
    senderThreadId,
    startedOnBehalfOf: null,
  });
  const shouldCaptureUserMessageSent =
    args.trigger === "user" && initiator === "user" && input.length > 0;
  const telemetryInitiator = resolveTelemetryInitiator({
    origin: args.payload.originPluginId === undefined ? null : "plugin",
    originPluginId: args.payload.originPluginId ?? null,
    initiator,
  });
  const expectedSteerTurnId =
    mode === "auto" || mode === "steer"
      ? getActiveTurnId(deps, thread.id)
      : null;
  // A retry's model is provenance — the failed attempt's tuple, replayed —
  // not a fresh model choice, so it must not rewrite the thread's sticky
  // override the way an explicit user send's model does.
  if (initiator === "user" && !payload.modelSelection) {
    await recoverThreadModelOverride(deps, {
      model: payload.model,
      modelSource:
        payload.executionInputSources === undefined
          ? "explicit"
          : payload.executionInputSources.model,
      reasoningLevel: payload.reasoningLevel,
      reasoningLevelSource:
        payload.executionInputSources === undefined
          ? "explicit"
          : payload.executionInputSources.reasoningLevel,
      thread,
    });
  }
  assertThreadMessageMutationClaim(deps.db, args.mutationClaim);
  const execution = await buildExecutionOptions(deps, payload, {
    threadId: thread.id,
  });
  assertThreadMessageMutationClaim(deps.db, args.mutationClaim);
  args.validateExecution?.({ input, execution });
  // No hook pass here. User messages are decided ONCE, at the dispatch
  // checkpoint in `attemptDispatch`, before they reach this function. The two
  // other callers bypass the checkpoint deliberately: a manual compaction turn
  // and an edited message's re-send are operations on the thread's existing
  // conversation, not new work a limiter admits.
  const permissionEscalation = resolvePermissionEscalation({
    initiator,
  });

  const deferredEnvironment = args.deferLaunch === undefined ? null : getEnvironment(deps.db, environment.id);
  if (args.deferLaunch !== undefined && deferredEnvironment === null)
    throw new ApiError(409, "request_cancelled", "The committed dispatch environment is unavailable");
  const deferredReadyEnvironment = deferredEnvironment === null ? null : requireReadyThreadEnvironment(deferredEnvironment);
  const reprovisionDispatch = args.deferLaunch !== undefined ? null : await dispatchTurnDuringReprovision({
    ...(args.mutationClaim === undefined
      ? {}
      : { mutationClaim: args.mutationClaim }),
    beforeRequestAppendInTransaction: beforeAppendInTransaction,
    deps,
    environment,
    execution,
    initiator,
    input,
    clientLanguage: payload.clientLanguage,
    inputGroups,
    originPluginId: args.originPluginId,
    ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
    senderThreadId,
    ...(args.systemNotice !== undefined
      ? {
          systemMessageKind: args.systemNotice.kind,
          systemMessageSubject: args.systemNotice.subject,
        }
      : {}),
    thread,
  });
  if (reprovisionDispatch !== null) {
    if (shouldCaptureUserMessageSent) {
      captureUserMessageSentTelemetry(deps, {
        isChildThread: thread.parentThreadId !== null,
        messageSource: "thread_send",
        providerId: thread.providerId,
        initiator: telemetryInitiator,
      });
    }
    return reprovisionDispatch.messageSequence;
  }
  assertThreadMessageMutationClaim(deps.db, args.mutationClaim);
  const readyEnvironment = deferredReadyEnvironment ?? requireReadyThreadEnvironment(
    getEnvironment(deps.db, environment.id) ?? environment,
  );
  let target: TurnRequestTarget;
  if (mode === "start") {
    target = {
      kind:
        args.historyReplacement !== undefined &&
        args.historyReplacement.forkSourceProviderThreadId === null
          ? "thread-start"
          : "new-turn",
    };
  } else {
    target = {
      kind: mode,
      expectedTurnId: expectedSteerTurnId,
    };
  }

  const requestId = createClientTurnRequestId();

  if (mode === "start") {
    const commandArgs = {
      thread,
      input,
      clientLanguage: payload.clientLanguage,
      ...(inputGroups !== undefined ? { inputGroups } : {}),
      requestId,
      execution,
      permissionEscalation,
      environment: {
        id: readyEnvironment.id,
        hostId: readyEnvironment.hostId,
        path: readyEnvironment.path,
        status: readyEnvironment.status,
      },
      projectId: thread.projectId,
      providerId: thread.providerId,
      syncGeneratedTitle: false,
    };
    const command = args.historyReplacement
      ? {
          command: await buildThreadStartCommand(deps, {
            ...commandArgs,
            fork:
              args.historyReplacement.forkSourceProviderThreadId === null
                ? null
                : {
                    sourceProviderThreadId:
                      args.historyReplacement.forkSourceProviderThreadId,
                  },
          }),
          mode: "thread.start" as const,
        }
      : await prepareReadyThreadTurnCommand(deps, {
          ...commandArgs,
          mayJoinRunningTurn:
            payload.mode !== "start" &&
            args.retryOf === undefined &&
            !hasCommandMention(input),
        });
    assertThreadMessageMutationClaim(deps.db, args.mutationClaim);
    const managedContext = args.deferLaunch === undefined ? null : getAgentTeamRuntimeContext(deps.db, thread.id);
    if (args.deferLaunch !== undefined && managedContext === null)
      throw new ApiError(409, "request_cancelled", "The managed dispatch execution is unavailable");
    const queuedRequest = appendAndQueueSendThreadMessageInTransaction({
      ...(args.mutationClaim === undefined
        ? {}
        : { mutationClaim: args.mutationClaim }),
      ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
      beforeAppendInTransaction: ({ tx, requestId }) => {
        beforeAppendInTransaction({ tx, requestId });
        ensureThreadCanStartRequest(thread);
      },
      db: deps.db,
      environmentId: thread.environmentId,
      autoTaskClass: payload.modelSelection?.taskClass,
      autoStrategy: payload.modelSelection?.strategy,
      execution,
      initiator,
      input,
      clientLanguage: payload.clientLanguage,
      inputGroups,
      originPluginId: args.originPluginId,
      queueInTransaction: ({ tx }) => ({
        lifecycle: recordSentTurnRequestInTransaction(
          { db: tx, hub: deps.hub, logger: deps.logger },
          {
            hostId: readyEnvironment.hostId,
            kind: command.mode === "turn.submit" ? "new-turn" : "thread-start",
            requestId,
            threadId: thread.id,
          },
        ),
      }),
      requestId,
      senderThreadId,
      systemNotice: args.systemNotice,
      target,
      thread,
    });
    const issuedProviderSource = command.command.type === "turn.submit" ? command.command.resumeContext : command.command;
    const issuedNativeState = args.deferLaunch === undefined ? null : readThreadRunState(deps.db, thread.id);
    const launch = (): void | Promise<void> => {
      const liveExecution = createLiveHostCommandExecution(readyEnvironment.hostId);
      const launchWithFence = (): void | Promise<void> => {
        if (args.deferLaunch !== undefined) {
          try {
            const refuse: () => never = () => { throw new ApiError(409, "request_cancelled", "The committed managed request is no longer current"); };
            const current = getThread(deps.db, thread.id);
            const native = readThreadRunState(deps.db, thread.id);
            const pending = native.requests.filter((entry) => entry.requestId === requestId);
            const currentEnvironment = getEnvironment(deps.db, readyEnvironment.id);
            if (current === null || current.status !== "active" || current.deletedAt !== null || current.archivedAt !== null ||
              current.providerId !== thread.providerId || current.providerSessionId !== issuedProviderSource.providerSessionId ||
              current.environmentId !== readyEnvironment.id || native.heldCompletion !== null ||
              !isDeepStrictEqual(native.stop, issuedNativeState?.stop) || pending.length !== 1 ||
              pending[0]?.phase !== "sent" || pending[0]?.hostId !== readyEnvironment.hostId ||
              pending[0]?.kind !== (command.mode === "turn.submit" ? "new-turn" : "thread-start") ||
              currentEnvironment === null || currentEnvironment.status !== "ready" ||
              currentEnvironment.hostId !== readyEnvironment.hostId || currentEnvironment.path !== readyEnvironment.path ||
              currentEnvironment.retireAt !== null || currentEnvironment.teardownStatus !== null) refuse();
            const currentContext = getAgentTeamRuntimeContext(deps.db, thread.id);
            if (currentContext === null || managedContext === null ||
              currentContext.execution.id !== managedContext.execution.id ||
              currentContext.execution.taskGeneration !== managedContext.execution.taskGeneration ||
              currentContext.execution.requestGeneration !== managedContext.execution.requestGeneration ||
              currentContext.task.id !== managedContext.task.id || currentContext.request.id !== managedContext.request.id) refuse();
            if (!isDeepStrictEqual(command.command.accountBinding, resolveThreadProviderAccountBinding(deps.db, {
              threadId: thread.id, providerId: thread.providerId, hostId: readyEnvironment.hostId,
            }))) refuse();
            const runs = deps.db.select().from(queuedTaskRuns).where(and(
              eq(queuedTaskRuns.threadId, thread.id), eq(queuedTaskRuns.requestId, requestId),
            )).limit(2).all();
            const run = runs[0];
            if (runs.length !== 1 || run === undefined || run.state !== "running" || run.originalRequestId !== requestId ||
              run.turnId !== null || run.providerId !== thread.providerId || run.providerSessionId !== issuedProviderSource.providerSessionId) refuse();
            if (run === undefined || currentContext === null) refuse();
            const input = getAgentTeamManagedInputByQueue(deps.db, run.queuedMessageId);
            if (input === null || input.executionId !== currentContext.execution.id ||
              input.taskGeneration !== currentContext.execution.taskGeneration ||
              input.requestGeneration !== currentContext.execution.requestGeneration) refuse();
            if (input === null) refuse();
            const purpose = getAgentTeamGraphInputDisposition(deps.db, input.id);
            const compiler = purpose === null ? null : getAgentTeamGraphScope(deps.db, purpose.scopeId)?.compilerVersion;
            if (purpose === null || (compiler !== "controller-fanout-v1" && compiler !== "controller-regions-v1")) refuse();
            if (compiler === "controller-regions-v1") deps.db.transaction((tx) => assertAgentTeamControllerManagedInputInTransaction(tx, input.id));
            if (purpose !== null && purpose.kind !== "manual-descendant") {
              const decision = deps.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, purpose.decisionId)).get();
              const lease = decision?.admissionLease;
              if (decision?.capacityState !== "held") refuse();
              if (compiler === "controller-fanout-v1" && (lease?.binding.inputId !== input.id ||
                lease.binding.queuedMessageId !== input.queuedMessageId || lease.binding.executionId !== input.executionId ||
                lease.admission?.requestId !== requestId || lease.admission.originalRequestId !== requestId ||
                lease.admission.inputId !== input.id || lease.admission.queuedMessageId !== input.queuedMessageId ||
                lease.admission.executionId !== input.executionId || lease.admission.providerId !== thread.providerId ||
                lease.admission.providerSessionId !== issuedProviderSource.providerSessionId)) refuse();
            }
          } catch (error) {
            return settleLiveHostCommandFailure(deps, {
              command: command.command, execution: liveExecution,
              error: error instanceof Error ? error : new Error(String(error)),
            });
          }
        }
        deps.hub.notifyThread(
          thread.id,
          queuedRequest.request.notificationChanges,
          queuedRequest.request.notificationMetadata,
        );
        finishThreadLifecycleInBackground(deps, queuedRequest.lifecycle);
        const onHistoryReplacementSettled =
          args.historyReplacement?.onCommandSettled;
        startLiveHostCommand(deps, {
          command: command.command,
          execution: liveExecution,
          hostId: readyEnvironment.hostId,
          timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
          ...(onHistoryReplacementSettled !== undefined
            ? { onSettled: onHistoryReplacementSettled }
            : {}),
          onError: ({ error }) => {
            deps.logger.warn(
              { err: error, threadId: thread.id },
              "Live ready turn command failed",
            );
          },
        });
        if (shouldCaptureUserMessageSent) {
          captureUserMessageSentTelemetry(deps, {
            isChildThread: thread.parentThreadId !== null,
            messageSource: "thread_send",
            providerId: thread.providerId,
            initiator: telemetryInitiator,
          });
        }
      };
      if (args.deferLaunch === undefined) return launchWithFence();
      return withThreadSendGuard(thread.id, async () => {
        requireProviderTransitionSettled(deps.db, thread.id);
        await launchWithFence();
      }).catch((error: unknown) => settleLiveHostCommandFailure(deps, {
        command: command.command, execution: liveExecution,
        error: error instanceof Error ? error : new Error(String(error)),
      }));
    };
    if (args.deferLaunch === undefined) await launch();
    else args.deferLaunch(launch);
    return queuedRequest.request.sequence;
  }

  await ensureHostSessionReadyForWork(deps, {
    hostId: readyEnvironment.hostId,
  });
  assertThreadMessageMutationClaim(deps.db, args.mutationClaim);
  const preparedCommand = await prepareTurnSubmitCommandPayload(deps, {
    thread,
    input,
    clientLanguage: payload.clientLanguage,
    ...(inputGroups !== undefined ? { inputGroups } : {}),
    execution,
    permissionEscalation,
    target: {
      mode,
      expectedTurnId: expectedSteerTurnId,
    },
    environment: {
      id: readyEnvironment.id,
      hostId: readyEnvironment.hostId,
      path: readyEnvironment.path,
      status: readyEnvironment.status,
    },
  });
  const command = addRequestIdToTurnSubmitCommandPayload({
    preparedCommand,
    requestId,
  });
  assertThreadMessageMutationClaim(deps.db, args.mutationClaim);
  const queuedRequest = appendAndQueueSendThreadMessageInTransaction({
    ...(args.mutationClaim === undefined
      ? {}
      : { mutationClaim: args.mutationClaim }),
    ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
    beforeAppendInTransaction,
    db: deps.db,
    environmentId: thread.environmentId,
    autoTaskClass: payload.modelSelection?.taskClass,
    autoStrategy: payload.modelSelection?.strategy,
    execution,
    initiator,
    input,
    clientLanguage: payload.clientLanguage,
    inputGroups,
    originPluginId: args.originPluginId,
    queueInTransaction: ({ tx }) => ({
      lifecycle: recordSentTurnRequestInTransaction(
        { db: tx, hub: deps.hub, logger: deps.logger },
        {
          hostId: readyEnvironment.hostId,
          kind: "steer",
          requestId,
          threadId: thread.id,
        },
      ),
    }),
    requestId,
    senderThreadId,
    systemNotice: args.systemNotice,
    target,
    thread,
  });
  deps.hub.notifyThread(
    thread.id,
    queuedRequest.request.notificationChanges,
    queuedRequest.request.notificationMetadata,
  );
  finishThreadLifecycleInBackground(deps, queuedRequest.lifecycle);
  startLiveHostCommand(deps, {
    command,
    hostId: readyEnvironment.hostId,
    timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    onError: ({ error }) => {
      deps.logger.warn(
        { err: error, threadId: thread.id },
        "Live turn submit command failed",
      );
    },
  });
  if (shouldCaptureUserMessageSent) {
    captureUserMessageSentTelemetry(deps, {
      isChildThread: thread.parentThreadId !== null,
      messageSource: "thread_send",
      providerId: thread.providerId,
      initiator: telemetryInitiator,
    });
  }
  return queuedRequest.request.sequence;
}
