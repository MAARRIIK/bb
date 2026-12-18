import { Context } from "hono";
import { assertProviderThreadExecution } from "../../services/threads/thread-execution-guard.js";
import { getAttachedProjectChatTeam } from "../../services/teams/agent-team-chat-entry.js";
import {
  stopAgentTeamControllerThread,
  stopAgentTeamExecutionThread,
} from "../../services/teams/agent-team-stop.js";
import {
  assertAgentTeamControlHasExecution,
  assertThreadIsNotAgentTeamGraphControl,
  getAgentTeamThreadOwner,
} from "../../services/teams/agent-team-thread-ownership.js";
import { requireProviderTransitionSettled } from "../../services/threads/provider-transition-guard.js";
import { requireThreadProviderSessionSource } from "../../services/threads/thread-provider-session-source.js";
import {
  previewProviderSwitch,
  commitProviderSwitch,
  getProviderSwitch,
  recoverProviderSwitch,
} from "../../services/threads/provider-switch.js";
import {
  operationComplete,
  operationInProgress,
} from "../../services/lib/operation-response.js";
import { refreshProviderRetirement } from "../../services/environments/environment-engine.js";
import {
  deleteQueuedThreadMessage,
  getEnvironment,
  getQueuedThreadMessage,
  getThread,
  listActiveVisiblePinnedThreadRootsWithPendingInteractionState,
  pinThread,
  reorderPinnedThread,
  reorderQueuedThreadMessage,
  setQueuedThreadMessageGroupBoundary,
  unarchiveThread,
  unpinThread,
  updateQueuedThreadMessage,
  updateThread,
  type ReorderPinnedThreadResult,
  type ReorderQueuedThreadMessageResult,
  type SetQueuedThreadMessageGroupBoundaryResult,
} from "@bb/db";
import {
  publicApiRoutes,
  typedRoutes,
  type ThreadListResponse,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { Hono } from "hono";
import {
  getRelativeHostPathSegments,
  type ThreadQueuedMessage,
} from "@bb/domain";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  emitPluginMessageCancelled,
  emitPluginMessageQueued,
  emitPluginThreadUnarchived,
} from "../../services/plugins/plugin-thread-events.js";
import { toThreadQueuedMessage } from "../../services/threads/thread-queued-messages.js";
import { retryFailedTurn } from "../../services/threads/turn-retry.js";
import { regenerateThreadTitle } from "../../services/threads/title-generation.js";
import {
  requireConnectedHostSession,
  requirePublicThread,
} from "../../services/lib/entity-lookup.js";
import { resolvePromptAttachmentReferences } from "../../services/projects/attachments.js";
import {
  compactThreadContext,
  threadTargetHostId,
} from "../../services/threads/dispatch-attempt.js";
import {
  createQueuedMessageForThread,
  holdQueuedMessageForEdit,
  releaseQueuedMessageEditHold,
  requestEditReleasedQueuedMessageDispatch,
  resolveQueuedMessageExecutionChange,
  sendQueuedMessageNow,
} from "../../services/threads/queued-messages.js";
import { requestQueuedMessageDispatch } from "../../services/threads/queued-message-dispatch.js";
import {
  ensureThreadIsNotAwaitingUserInteraction,
  ensureThreadIsWritable,
  ensureThreadQueueIsWritable,
} from "../../services/threads/thread-send.js";
import { acceptThreadSendRequest } from "../../services/threads/thread-send-request.js";
import {
  replaceCapturedTeamQueuedMessage,
  deleteCapturedTeamQueuedMessage,
} from "../../services/teams/agent-team-chat-queue-mutations.js";
import {
  assertNoActiveAgentTeamChatLaunchForNativeStop,
  stopAgentTeamChatForOrigin,
} from "../../services/teams/agent-team-chat-stop.js";
import { requestClientLanguage } from "../client-language.js";
import { editThreadMessage } from "../../services/threads/thread-edit-message.js";
import { clearThreadContext } from "../../services/threads/thread-context-clear.js";
import {
  buildExecutionOptions,
  dispatchThreadUnarchiveCommand,
  prepareTurnSubmitCommandPayload,
} from "../../services/threads/thread-commands.js";
import { getLastProviderThreadId } from "../../services/threads/thread-events.js";
import { stopThreadForCurrentState } from "../../services/threads/thread-lifecycle.js";
import {
  buildThreadStatusChangeMetadata,
  getThreadPromptBannerActivity,
  threadHasGoal,
  toThreadListEntryResponses,
  toThreadResponseFromThread,
} from "../../services/threads/thread-runtime-display.js";
import {
  resolveThreadEnvironmentRestore,
  throwThreadEnvironmentRestoreRefusal,
} from "../../services/threads/thread-environment-restore.js";
import {
  requestThreadEnvironmentRestore,
  scheduleThreadProvisioningAdvance,
} from "../../services/threads/thread-provisioning.js";
import { archiveThreadAndChildren } from "../../services/threads/thread-archive.js";
import {
  resolveRequestSource,
  type ResolvePluginRpcCaller,
} from "../../request-context.js";
import {
  requireThreadCommandEnvironment,
  requireThreadHostCommandEnvironment,
  resolveThreadHostCommandEnvironment,
} from "../../services/threads/thread-command-environment.js";
import {
  LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  runLiveHostCommand,
} from "../../services/hosts/live-command.js";

function toQueuedMessageOrderResponse(
  result: ReorderQueuedThreadMessageResult,
): ThreadQueuedMessage[] {
  switch (result.kind) {
    case "reordered":
    case "unchanged":
      return result.queuedMessages.map(toThreadQueuedMessage);
    case "not_found":
      throw new ApiError(404, "invalid_request", "Queued message not found");
    case "claimed":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message is already being sent",
      );
    case "stale_neighbor":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message order changed",
      );
    case "invalid_neighbor_order":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message order is invalid",
      );
    case "invalid_sender":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued messages from different senders cannot be grouped",
      );
    case "invalid_execution_options":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued messages with different execution options or client languages cannot be grouped",
      );
  }
}

function toQueuedMessageGroupBoundaryResponse(
  result: SetQueuedThreadMessageGroupBoundaryResult,
): ThreadQueuedMessage[] {
  switch (result.kind) {
    case "updated":
    case "unchanged":
      return result.queuedMessages.map(toThreadQueuedMessage);
    case "not_found":
      throw new ApiError(404, "invalid_request", "Queued message not found");
    case "claimed":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message is already being sent",
      );
    case "stale_neighbor":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message order changed",
      );
    case "invalid_sender":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued messages from different senders cannot be grouped",
      );
    case "invalid_execution_options":
      throw new ApiError(
        409,
        "invalid_request",
        "Queued messages with different execution options or client languages cannot be grouped",
      );
  }
}

function buildActivePinnedThreadRootListResponse(
  deps: AppDeps,
): ThreadListResponse {
  return toThreadListEntryResponses(deps, {
    threads: listActiveVisiblePinnedThreadRootsWithPendingInteractionState(
      deps.db,
    ),
  });
}

function assertPinnedThreadOrderResult(
  result: ReorderPinnedThreadResult,
): void {
  switch (result.kind) {
    case "reordered":
    case "unchanged":
      return;
    case "not_found":
      throw new ApiError(404, "thread_not_found", "Thread not found");
    case "not_pinned":
      throw new ApiError(409, "invalid_request", "Thread is not pinned");
    case "stale_neighbor":
      throw new ApiError(409, "invalid_request", "Pinned thread order changed");
    case "invalid_neighbor_order":
      throw new ApiError(
        409,
        "invalid_request",
        "Pinned thread order is invalid",
      );
  }
}

export function registerThreadActionRoutes(
  app: Hono,
  deps: AppDeps,
  plugins: { resolveRpcCaller: ResolvePluginRpcCaller },
  ownerAuth: { requireOwner(context: import("hono").Context): Promise<void> },
): void {
  const { get, post, patch, del } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });
  const routes = publicApiRoutes.threads;
  const requireAccountOwner = (context: unknown) => {
    if (!(context instanceof Context))
      throw new ApiError(403, "forbidden", "Owner required");
    return ownerAuth.requireOwner(context);
  };

  post(routes.send, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json(
      await acceptThreadSendRequest(deps, {
        payload: {
          ...payload,
          clientLanguage: requestClientLanguage(
            context.req.raw.headers,
            payload.clientLanguage,
          ),
        },
        thread,
      }),
    );
  });

  post(routes.editMessage, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    const environment = await requireThreadCommandEnvironment(deps, {
      thread,
    });
    const result = await editThreadMessage(deps, {
      environment,
      payload,
      thread,
    });
    return context.json(result);
  });

  post(routes.retry, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    ensureThreadIsWritable(thread);
    const result = await retryFailedTurn(deps, { request: payload, thread });
    return context.json(result);
  });

  post(routes.createQueuedMessage, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const queueChatGPT =
      thread.providerId === "codex" &&
      payload.providerId === "chatgpt" &&
      payload.providerSwitchPolicy === "recent-messages";
    if (payload.codexQueue || queueChatGPT) {
      await requireAccountOwner(context);
      assertProviderThreadExecution(deps.db, thread.id);
      if (
        (queueChatGPT
          ? payload.codexQueue !== undefined
          : payload.providerId !== "codex") ||
        payload.providerSwitchPolicy !== "recent-messages" ||
        payload.senderThreadId !== undefined ||
        payload.executionInputSources !== undefined ||
        getAttachedProjectChatTeam(deps.db, thread.projectId) !== null
      )
        throw new ApiError(
          409,
          "invalid_request",
          "Сменить подключение можно только для обычного сообщения в личном диалоге.",
        );
    }
    if (queueChatGPT && payload.input.some((item) => item.type !== "text"))
      throw new ApiError(
        400,
        "invalid_request",
        "ChatGPT поддерживает только текст.",
      );
    const queuedMessage = await createQueuedMessageForThread(deps, {
      ...(queueChatGPT ? { queueChatGPT: true } : {}),
      payload: {
        ...payload,
        clientLanguage: requestClientLanguage(
          context.req.raw.headers,
          payload.clientLanguage,
        ),
      },
      thread,
    });
    return context.json(queuedMessage, 201);
  });

  post(routes.sendQueuedMessage, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    ensureThreadQueueIsWritable(thread);
    ensureThreadIsNotAwaitingUserInteraction(deps, thread.id);
    const result = await sendQueuedMessageNow(deps, {
      queuedMessageId: context.req.param("queuedMessageId"),
      mode: payload.mode,
      threadId: context.req.param("id"),
    });
    return context.json({ ok: true, ...result });
  });

  patch(routes.reorderQueuedMessage, (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    ensureThreadQueueIsWritable(thread);
    return context.json(
      toQueuedMessageOrderResponse(
        reorderQueuedThreadMessage({
          db: deps.db,
          notifier: deps.hub,
          threadId: thread.id,
          queuedMessageId: context.req.param("queuedMessageId"),
          previousQueuedMessageId: payload.previousQueuedMessageId,
          nextQueuedMessageId: payload.nextQueuedMessageId,
          groupBoundaryQueuedMessageId: payload.groupBoundaryQueuedMessageId,
        }),
      ),
    );
  });

  patch(routes.setQueuedMessageGroupBoundary, (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    ensureThreadQueueIsWritable(thread);
    return context.json(
      toQueuedMessageGroupBoundaryResponse(
        setQueuedThreadMessageGroupBoundary({
          db: deps.db,
          notifier: deps.hub,
          threadId: thread.id,
          expectedGroupedPrefixQueuedMessageIds:
            payload.expectedGroupedPrefixQueuedMessageIds,
          groupBoundaryQueuedMessageId: payload.groupBoundaryQueuedMessageId,
        }),
      ),
    );
  });

  patch(routes.updateQueuedMessage, async (context, payload) => {
    assertThreadIsNotAgentTeamGraphControl(deps.db, context.req.param("id"));
    const teamResult = await replaceCapturedTeamQueuedMessage(deps, {
      threadId: context.req.param("id"),
      queuedMessageId: context.req.param("queuedMessageId"),
      payload,
    });
    if (teamResult !== null) return context.json(teamResult);
    if (
      payload.clientMutationId !== undefined ||
      payload.clientMessageId !== undefined ||
      payload.expectedIntentId !== undefined
    )
      throw new ApiError(
        400,
        "native_queue_identity_unsupported",
        "Native queued message edits do not accept captured team mutation fields.",
      );
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    ensureThreadQueueIsWritable(thread);
    if (
      payload.sendAt !== undefined &&
      payload.sendAt !== null &&
      payload.sendAt <= Date.now()
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        "sendAt must be in the future; pass null to clear the send time",
      );
    }
    const existingQueuedMessage = getQueuedThreadMessage(
      deps.db,
      context.req.param("queuedMessageId"),
    );
    if (
      payload.input !== undefined &&
      existingQueuedMessage !== null &&
      existingQueuedMessage.systemNotice !== null
    ) {
      throw new ApiError(
        409,
        "invalid_request",
        "bb system notices cannot be edited",
      );
    }
    const content =
      payload.input === undefined
        ? null
        : await resolvePromptAttachmentReferences({
            db: deps.db,
            dataDir: deps.config.dataDir,
            input: payload.input,
            projectId: thread.projectId,
            hostId: threadTargetHostId(deps, thread),
          });
    const execution = await resolveQueuedMessageExecutionChange(deps, {
      expectedUpdatedAt: payload.expectedUpdatedAt,
      queuedMessageId: context.req.param("queuedMessageId"),
      request: payload,
      thread,
    });
    if (payload.dependsOnQueuedMessageIds !== undefined)
      requireProviderTransitionSettled(deps.db, thread.id);
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    const result = updateQueuedThreadMessage(deps.db, deps.hub, {
      content,
      execution,
      dependsOnQueuedMessageIds:
        payload.dependsOnQueuedMessageIds === undefined
          ? null
          : [...payload.dependsOnQueuedMessageIds].sort(),
      reschedule:
        payload.sendAt === undefined ? null : { sendAt: payload.sendAt },
      expectedUpdatedAt: payload.expectedUpdatedAt,
      id: context.req.param("queuedMessageId"),
      threadId: thread.id,
    });
    if (result.kind === "not_found") {
      throw new ApiError(404, "invalid_request", "Queued message not found");
    }
    if (result.kind === "claimed") {
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message is already being sent",
      );
    }
    if (result.kind === "stale") {
      throw new ApiError(
        409,
        "invalid_request",
        "Queued message changed since editing began",
      );
    }
    if (result.kind === "invalid_execution_options") {
      throw new ApiError(
        409,
        "invalid_request",
        "This queued message is grouped with messages that use different execution options, dependencies or client languages; ungroup it first",
      );
    }
    const queuedMessage = toThreadQueuedMessage(result.queuedMessage);
    if (result.rescheduled) {
      emitPluginMessageQueued(queuedMessage);
    }
    if (result.releasedEditHold) {
      requestEditReleasedQueuedMessageDispatch(deps, {
        queuedMessageId: queuedMessage.id,
        threadId: thread.id,
      });
    } else if (result.rescheduled && queuedMessage.sendAt === null) {
      requestQueuedMessageDispatch(deps, {
        kind: "thread-ready",
        threadId: thread.id,
      });
    }
    return context.json(queuedMessage);
  });

  post(routes.holdQueuedMessageForEdit, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    ensureThreadQueueIsWritable(thread);
    return context.json(
      holdQueuedMessageForEdit(deps, {
        queuedMessageId: context.req.param("queuedMessageId"),
        threadId: thread.id,
      }),
    );
  });

  del(routes.releaseQueuedMessageEditHold, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    releaseQueuedMessageEditHold(deps, {
      queuedMessageId: context.req.param("queuedMessageId"),
      threadId: thread.id,
    });
    return context.json(operationComplete());
  });

  del(routes.deleteQueuedMessage, (context, payload) => {
    assertThreadIsNotAgentTeamGraphControl(deps.db, context.req.param("id"));
    if (
      deleteCapturedTeamQueuedMessage(deps, {
        threadId: context.req.param("id"),
        queuedMessageId: context.req.param("queuedMessageId"),
        payload,
      })
    )
      return context.json(operationComplete());
    if (
      payload.clientMutationId !== undefined ||
      payload.expectedIntentId !== undefined ||
      payload.expectedUpdatedAt !== undefined
    )
      throw new ApiError(
        400,
        "native_queue_identity_unsupported",
        "Native queued message deletion does not accept captured team mutation fields.",
      );
    const queuedMessage = getQueuedThreadMessage(
      deps.db,
      context.req.param("queuedMessageId"),
    );
    if (!queuedMessage || queuedMessage.threadId !== context.req.param("id")) {
      throw new ApiError(404, "invalid_request", "Queued message not found");
    }
    const deleted = deleteQueuedThreadMessage(
      deps.db,
      deps.hub,
      context.req.param("queuedMessageId"),
    );
    if (!deleted) {
      throw new ApiError(404, "invalid_request", "Queued message not found");
    }
    emitPluginMessageCancelled(toThreadQueuedMessage(queuedMessage));
    requestQueuedMessageDispatch(deps, {
      kind: "thread-ready",
      threadId: queuedMessage.threadId,
    });
    return context.json(operationComplete());
  });

  post(routes.stop, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const owner = getAgentTeamThreadOwner(deps.db, thread.id);
    if (payload.team !== undefined) {
      const result = await stopAgentTeamChatForOrigin(deps, {
        originThreadId: thread.id,
        team: payload.team,
      });
      const current = getThread(deps.db, thread.id);
      if (current === null)
        throw new ApiError(404, "thread_not_found", "Thread not found");
      return context.json({
        ...(result.settled ? operationComplete() : operationInProgress()),
        status: current.status,
      });
    }
    if (owner?.kind === "graph-control" && owner.scope.graphVersion === 2) {
      const stopped = await stopAgentTeamControllerThread(deps, {
        threadId: thread.id,
      });
      const current = getThread(deps.db, thread.id);
      if (current === null)
        throw new ApiError(404, "thread_not_found", "Thread not found");
      const currentOwner = getAgentTeamThreadOwner(deps.db, thread.id);
      const settled =
        currentOwner?.kind === "graph-control" &&
        currentOwner.scope.phase === "closed" &&
        stopped.executions.every((execution) => execution.status === "settled");
      return context.json({
        ...(settled ? operationComplete() : operationInProgress()),
        status: current.status,
      });
    }
    if (owner?.kind === "execution") {
      const stopped = await stopAgentTeamExecutionThread(deps, {
        threadId: thread.id,
      });
      const current = getThread(deps.db, thread.id);
      if (current === null)
        throw new ApiError(404, "thread_not_found", "Thread not found");
      const settled = stopped.executions.every(
        (execution) => execution.status === "settled",
      );
      return context.json({
        ...(settled ? operationComplete() : operationInProgress()),
        status: current.status,
      });
    }
    assertAgentTeamControlHasExecution(deps.db, thread.id);
    assertNoActiveAgentTeamChatLaunchForNativeStop(deps, thread.id);
    if (thread.executionKind === "team-origin")
      return context.json({ ...operationComplete(), status: thread.status });
    const environment = resolveThreadHostCommandEnvironment({
      db: deps.db,
      thread,
    });
    await stopThreadForCurrentState(deps, thread, environment);
    const stopped = getThread(deps.db, thread.id);
    if (stopped === null) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    if (stopped.status === "active" || stopped.status === "starting") {
      throw new ApiError(
        409,
        "thread_stop_unfinished",
        `Thread ${thread.id} is still ${stopped.status}; the stop did not finish`,
      );
    }
    return context.json({
      ...(stopped.status === "stopping"
        ? operationInProgress()
        : operationComplete()),
      status: stopped.status,
    });
  });

  post(routes.compact, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    await compactThreadContext(deps, thread);
    return context.json(operationInProgress());
  });

  post(routes.clearContext, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    const environment = await requireThreadCommandEnvironment(deps, { thread });
    await clearThreadContext(deps, { environment, thread });
    return context.json(operationComplete());
  });

  post(routes.providerSwitchPreview, async (context, request) => {
    if (request.codexAccount) await requireAccountOwner(context);
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    return context.json(
      await previewProviderSwitch(deps, { threadId: thread.id, request }),
    );
  });
  post(routes.providerSwitchCommit, async (context, request) => {
    if (request.preview.request.codexAccount)
      await requireAccountOwner(context);
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    return context.json(
      await commitProviderSwitch(deps, { threadId: thread.id, request }),
    );
  });
  get(routes.providerSwitchGet, (context, request) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json(
      getProviderSwitch(deps, {
        threadId: thread.id,
        operationId: request.operationId,
      }),
    );
  });
  post(routes.providerSwitchRecover, async (context, request) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    return context.json(
      await recoverProviderSwitch(deps, {
        threadId: thread.id,
        operationId: request.operationId,
      }),
    );
  });

  post(routes.cancelPlan, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    const activity = getThreadPromptBannerActivity(deps, thread);
    if (activity.activePlanModeCount === 0) {
      throw new ApiError(409, "invalid_request", "Plan mode is not active");
    }
    if (activity.activePlanTurnId === null) {
      throw new ApiError(
        409,
        "invalid_request",
        "The active Plan turn could not be identified",
      );
    }
    const environment = requireThreadHostCommandEnvironment({
      db: deps.db,
      thread,
    });
    await runLiveHostCommand(deps, {
      command: {
        type: "thread.plan.cancel",
        source: requireThreadProviderSessionSource(deps.db, thread.id),
        environmentId: environment.id,
        threadId: thread.id,
        expectedTurnId: activity.activePlanTurnId,
      },
      hostId: environment.hostId,
      timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    });
    const updatedThread = requirePublicThread(deps.db, thread.id);
    if (
      getThreadPromptBannerActivity(deps, updatedThread).activePlanModeCount > 0
    ) {
      throw new ApiError(
        409,
        "invalid_request",
        "The provider did not confirm that Plan mode exited",
      );
    }
    return context.json(operationComplete());
  });

  post(routes.clearGoal, async (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    if (!threadHasGoal(deps, thread)) {
      throw new ApiError(409, "invalid_request", "No Goal to clear");
    }
    const environment = await requireThreadCommandEnvironment(deps, {
      thread,
    });
    requireConnectedHostSession(deps, environment.hostId);
    const execution = await buildExecutionOptions(
      deps,
      {},
      { threadId: thread.id },
    );
    const preparedRuntimeCommand = await prepareTurnSubmitCommandPayload(deps, {
      environment,
      execution,
      input: [],
      permissionEscalation: "deny",
      target: { mode: "auto", expectedTurnId: null },
      thread,
    });
    const result = await runLiveHostCommand(deps, {
      command: {
        type: "thread.goal.clear",
        environmentId: environment.id,
        threadId: thread.id,
        options: preparedRuntimeCommand.options,
        resumeContext: preparedRuntimeCommand.resumeContext,
        bridgeLaunch: preparedRuntimeCommand.bridgeLaunch,
      },
      hostId: environment.hostId,
      timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    });
    const updatedThread = requirePublicThread(deps.db, thread.id);
    if (threadHasGoal(deps, updatedThread)) {
      throw new ApiError(
        409,
        "invalid_request",
        result.cleared
          ? "The provider did not confirm that the Goal was cleared"
          : "The provider did not clear the Goal",
      );
    }
    return context.json(operationComplete());
  });

  post(routes.open, (context, payload) => {
    const publicThread = requirePublicThread(deps.db, context.req.param("id"));
    if (
      payload.file !== null &&
      getRelativeHostPathSegments(payload.file.path) === null
    ) {
      throw new ApiError(400, "invalid_path", "Invalid file path");
    }
    const delivered = deps.hub.notifyThreadOpen(
      { projectId: publicThread.projectId, threadId: publicThread.id },
      { split: payload.split ?? "replace", file: payload.file },
    );
    return context.json({ delivered });
  });

  post(routes.paneAction, (context, payload) => {
    const publicThread = requirePublicThread(deps.db, context.req.param("id"));
    const delivered = deps.hub.notifyThreadPaneAction(
      { projectId: publicThread.projectId, threadId: publicThread.id },
      payload.action,
    );
    return context.json({ delivered });
  });

  post(routes.pin, (context) => {
    const publicThread = requirePublicThread(deps.db, context.req.param("id"));
    const thread = pinThread(deps.db, deps.hub, {
      threadId: publicThread.id,
    });
    if (!thread) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    return context.json(toThreadResponseFromThread(deps, { thread }));
  });

  post(routes.unpin, (context) => {
    const publicThread = requirePublicThread(deps.db, context.req.param("id"));
    const thread = unpinThread(deps.db, deps.hub, {
      threadId: publicThread.id,
    });
    if (!thread) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    return context.json(toThreadResponseFromThread(deps, { thread }));
  });

  post(routes.regenerateTitle, async (context) => {
    const current = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, current.id);
    const thread = await regenerateThreadTitle(deps, { thread: current });
    return context.json(toThreadResponseFromThread(deps, { thread }));
  });

  patch(routes.pinOrder, (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertPinnedThreadOrderResult(
      reorderPinnedThread({
        db: deps.db,
        notifier: deps.hub,
        threadId: thread.id,
        previousThreadId: payload.previousThreadId,
        nextThreadId: payload.nextThreadId,
      }),
    );
    return context.json(buildActivePinnedThreadRootListResponse(deps));
  });

  post(routes.archiveAll, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    const archivedThreadIds = archiveThreadAndChildren(deps, {
      parentThread: thread,
    });
    deps.logger.info(
      {
        threadId: thread.id,
        alreadyArchivedAt: thread.archivedAt,
        archivedThreadIds,
        source: resolveRequestSource(context, plugins.resolveRpcCaller),
      },
      thread.archivedAt === null
        ? "Thread archived"
        : "Archive requested for an already-archived thread",
    );
    return context.json({
      ok: true,
      archivedThreadIds,
    });
  });

  post(routes.unarchive, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    if (thread.archivedAt === null) return context.json(operationComplete());
    const providerThreadId = getLastProviderThreadId(deps, thread.id);
    if (!unarchiveThread(deps.db, deps.hub, thread.id)) {
      if (getThread(deps.db, thread.id)?.archivedAt === null)
        return context.json(operationComplete());
      throw new ApiError(
        409,
        "invalid_request",
        "Lifecycle owner must be unarchived first",
      );
    }
    deps.logger.info(
      {
        threadId: thread.id,
        archivedAt: thread.archivedAt,
        source: resolveRequestSource(context, plugins.resolveRpcCaller),
      },
      "Thread unarchived",
    );
    const unarchivedThread = getThread(deps.db, thread.id);
    if (unarchivedThread !== null) {
      if (unarchivedThread.environmentId !== null)
        refreshProviderRetirement(deps, unarchivedThread.environmentId);
      emitPluginThreadUnarchived(unarchivedThread);
    }
    const environment = thread.environmentId
      ? getEnvironment(deps.db, thread.environmentId)
      : null;
    if (providerThreadId && environment) {
      dispatchThreadUnarchiveCommand(deps, {
        environment,
        providerThreadId,
        thread,
      });
    }
    return context.json(operationComplete());
  });

  post(routes.restoreEnvironment, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    assertThreadIsNotAgentTeamGraphControl(deps.db, thread.id);
    ensureThreadIsWritable(thread);
    const resolution = resolveThreadEnvironmentRestore(deps, { thread });
    if (!resolution.restorable) {
      throwThreadEnvironmentRestoreRefusal(resolution.refusal, thread);
    }
    const started = requestThreadEnvironmentRestore(deps, {
      environment: resolution.target.environment,
      provider: {
        environmentProviderId: resolution.target.environmentProviderId,
        selection: resolution.target.selection,
      },
      thread,
    });
    if (started === null) {
      throw new ApiError(
        409,
        "invalid_request",
        "Thread is no longer idle, so its workspace cannot be restored",
      );
    }
    const restoringThread = requirePublicThread(deps.db, thread.id);
    deps.hub.notifyThread(
      thread.id,
      ["status-changed"],
      buildThreadStatusChangeMetadata(deps, restoringThread),
    );
    scheduleThreadProvisioningAdvance(deps, thread.id);
    return context.json(
      toThreadResponseFromThread(deps, { thread: restoringThread }),
    );
  });

  post(routes.read, (context) => {
    requirePublicThread(deps.db, context.req.param("id"));
    const thread = updateThread(deps.db, deps.hub, context.req.param("id"), {
      lastReadAt: Date.now(),
    });
    if (!thread) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    return context.json(toThreadResponseFromThread(deps, { thread }));
  });

  post(routes.unread, (context) => {
    requirePublicThread(deps.db, context.req.param("id"));
    const thread = updateThread(deps.db, deps.hub, context.req.param("id"), {
      lastReadAt: null,
    });
    if (!thread) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    return context.json(toThreadResponseFromThread(deps, { thread }));
  });
}
