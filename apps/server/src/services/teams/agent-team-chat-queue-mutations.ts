import {
  AgentTeamStateError,
  deleteAgentTeamChatQueuedMessageInTransaction,
  getAgentTeamChatIntent,
  getAgentTeamChatQueueMutationReplay,
  getQueuedThreadMessage,
  getThread,
  replaceAgentTeamChatQueuedMessageInTransaction,
  type AgentTeamChatQueueMutationIdentity,
} from "@bb/db";
import { agentTeamChatInputSchema } from "@bb/domain";
import type { UpdateQueuedMessageRequest } from "@bb/server-contract";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  emitPluginMessageCancelled,
  emitPluginMessageQueued,
} from "../plugins/plugin-thread-events.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { ensureThreadQueueIsWritable } from "../threads/thread-send.js";
import { toThreadQueuedMessage } from "../threads/thread-queued-messages.js";
import {
  prepareAndWakeAgentTeamChatIntent,
  publicThreadMessageRequestIdentity,
  resolveAgentTeamChatCaptureRoute,
  resolveAgentTeamChatOriginCapturePlacement,
} from "./agent-team-chat-entry.js";

type Deps = LoggedPendingInteractionWorkSessionDeps;
type Target = { threadId: string; queuedMessageId: string };
export type CapturedTeamQueuePatch = UpdateQueuedMessageRequest & {
  clientMutationId?: string;
  clientMessageId?: string;
  expectedIntentId?: string;
};
export type CapturedTeamQueueDelete = {
  clientMutationId?: string;
  expectedIntentId?: string;
  expectedUpdatedAt?: number;
};

function translateError(error: unknown): never {
  if (error instanceof AgentTeamStateError)
    throw new ApiError(
      error.code === "not_found" ? 404 : error.code === "invalid" ? 400 : 409,
      "team_queue_" + error.code,
      error.message,
    );
  throw error;
}

function mutationArgs(
  args: Target,
  payload: CapturedTeamQueueDelete,
  operation: AgentTeamChatQueueMutationIdentity["operation"],
): AgentTeamChatQueueMutationIdentity {
  if (
    payload.clientMutationId === undefined ||
    payload.expectedIntentId === undefined ||
    payload.expectedUpdatedAt === undefined
  )
    throw new ApiError(
      400,
      "team_queue_identity_required",
      "Team queue mutations require clientMutationId, expectedIntentId and expectedUpdatedAt.",
    );
  return {
    operation,
    originThreadId: args.threadId,
    queuedMessageId: args.queuedMessageId,
    clientMutationId: payload.clientMutationId,
    expectedIntentId: payload.expectedIntentId,
    expectedUpdatedAt: payload.expectedUpdatedAt,
    requestIdentity: publicThreadMessageRequestIdentity(payload),
  };
}

function targetsCapturedTeam(
  deps: Pick<Deps, "db">,
  args: Target,
  expectedIntentId: string | undefined,
): boolean {
  const queued = getQueuedThreadMessage(deps.db, args.queuedMessageId);
  if (queued?.threadId === args.threadId && queued.targetKind === "team")
    return true;
  if (
    queued?.threadId === args.threadId &&
    queued.targetKind === "provider" &&
    expectedIntentId !== undefined
  )
    throw new ApiError(
      400,
      "native_queue_has_no_intent",
      "Native queued messages do not accept expectedIntentId.",
    );
  if (expectedIntentId === undefined) return false;
  const intent = getAgentTeamChatIntent(deps.db, expectedIntentId);
  if (
    intent === null ||
    intent.originThreadId !== args.threadId ||
    intent.queuedMessageId !== args.queuedMessageId
  )
    throw new ApiError(
      404,
      "team_queue_not_found",
      "The captured queue intent is unavailable or belongs to another target.",
    );
  return true;
}

function responseForMutation(
  result: NonNullable<ReturnType<typeof getAgentTeamChatQueueMutationReplay>>,
) {
  if (result.queuedMessage !== null)
    return toThreadQueuedMessage(result.queuedMessage);
  return {
    kind: "historical-team-mutation" as const,
    receipt: {
      clientMutationId: result.mutation.clientMutationId,
      clientMessageId: result.intent.clientMessageId,
      intentId: result.intent.id,
      queuedMessageId: result.intent.queuedMessageId,
      state: result.intent.state,
      cancelledReason: result.intent.cancelledReason,
    },
  };
}

export async function replaceCapturedTeamQueuedMessage(
  deps: Deps,
  args: Target & { payload: CapturedTeamQueuePatch },
) {
  try {
    const payload = args.payload;
    if (
      payload.clientMutationId !== undefined &&
      payload.expectedIntentId !== undefined
    ) {
      const replay = getAgentTeamChatQueueMutationReplay(
        deps.db,
        mutationArgs(args, payload, "queue-replace"),
      );
      if (replay !== null) return responseForMutation(replay);
    }
    if (!targetsCapturedTeam(deps, args, payload.expectedIntentId)) return null;
    const identity = mutationArgs(args, payload, "queue-replace");
    if (payload.clientMessageId === undefined)
      throw new ApiError(
        400,
        "team_queue_identity_required",
        "A replacement requires a new stable clientMessageId.",
      );
    const oldIntent = getAgentTeamChatIntent(
      deps.db,
      identity.expectedIntentId,
    );
    const oldQueue = getQueuedThreadMessage(deps.db, args.queuedMessageId);
    if (
      oldIntent === null ||
      oldIntent.state !== "accepted" ||
      oldQueue === null ||
      oldQueue.targetKind !== "team" ||
      oldQueue.teamIntentId !== oldIntent.id ||
      oldQueue.threadId !== args.threadId
    )
      throw new ApiError(
        409,
        "team_queue_changed",
        "The captured queue intent was admitted, replaced or deleted.",
      );
    const thread = getThread(deps.db, args.threadId);
    if (thread === null)
      throw new ApiError(404, "thread_not_found", "Thread not found");
    ensureThreadQueueIsWritable(thread);
    if (payload.sendAt != null && payload.sendAt <= Date.now())
      throw new ApiError(
        400,
        "invalid_request",
        "sendAt must be in the future; pass null to clear the send time",
      );
    const placement = resolveAgentTeamChatOriginCapturePlacement(deps, thread);
    const route = resolveAgentTeamChatCaptureRoute(deps, {
      projectId: thread.projectId,
      ...placement,
    });
    const entry = route.snapshot.roles.find(
      (role) => role.id === route.snapshot.entryRoleId,
    );
    if (entry === undefined)
      throw new ApiError(
        409,
        "project_team_unavailable",
        "The attached team has no entry role.",
      );
    if (
      (payload.providerId !== undefined &&
        payload.providerId !== entry.providerId) ||
      (payload.model !== undefined && payload.model !== entry.model) ||
      (payload.reasoningLevel !== undefined &&
        payload.reasoningLevel !== entry.reasoningLevel) ||
      (payload.providerSwitchPolicy !== undefined &&
        payload.providerSwitchPolicy !== "manual")
    )
      throw new ApiError(
        409,
        "team_execution_options_conflict",
        "Execution settings belong to the configured team roles.",
      );
    const input = agentTeamChatInputSchema.safeParse(
      payload.input ?? oldIntent.sourceInput,
    );
    if (!input.success)
      throw new ApiError(
        400,
        "invalid_team_input",
        "Team replacements require bounded visible source input.",
      );
    const result = deps.db.transaction(
      (tx) =>
        replaceAgentTeamChatQueuedMessageInTransaction(tx, {
          ...identity,
          projectId: thread.projectId,
          clientMessageId: payload.clientMessageId!,
          route,
          source: {
            input: input.data,
            deliveryMode: oldQueue.deliveryMode,
            sendAt:
              payload.sendAt === undefined ? oldQueue.sendAt : payload.sendAt,
            dependsOnQueuedMessageIds: [
              ...(payload.dependsOnQueuedMessageIds ??
                oldQueue.dependsOnQueuedMessageIds),
            ].sort(),
            clientLanguage: oldQueue.clientLanguage,
            permissionCeiling:
              payload.permissionMode ?? oldIntent.permissionCeiling,
            serviceTier: payload.serviceTier ?? oldQueue.serviceTier,
            requestedEnvironmentIntent: placement.originEnvironmentIntent,
          },
          now: Date.now(),
        }),
      { behavior: "immediate" },
    );
    if (result.kind === "created") {
      deps.hub.notifyThread(args.threadId, ["queue-changed"]);
      emitPluginMessageQueued(toThreadQueuedMessage(result.queuedMessage));
      await prepareAndWakeAgentTeamChatIntent(deps, {
        intentId: result.intent.id,
        originThreadId: args.threadId,
      });
    }
    const replay = getAgentTeamChatQueueMutationReplay(deps.db, identity);
    if (replay === null)
      throw new ApiError(
        409,
        "team_queue_receipt_unavailable",
        "The team queue mutation receipt is unavailable.",
      );
    return responseForMutation(replay);
  } catch (error) {
    return translateError(error);
  }
}

export function deleteCapturedTeamQueuedMessage(
  deps: Deps,
  args: Target & { payload: CapturedTeamQueueDelete },
): boolean {
  try {
    const payload = args.payload;
    if (
      payload.clientMutationId !== undefined &&
      payload.expectedIntentId !== undefined
    ) {
      const replay = getAgentTeamChatQueueMutationReplay(
        deps.db,
        mutationArgs(args, payload, "queue-delete"),
      );
      if (replay !== null) return true;
    }
    if (!targetsCapturedTeam(deps, args, payload.expectedIntentId))
      return false;
    const identity = mutationArgs(args, payload, "queue-delete");
    const result = deps.db.transaction(
      (tx) =>
        deleteAgentTeamChatQueuedMessageInTransaction(tx, {
          ...identity,
          now: Date.now(),
        }),
      { behavior: "immediate" },
    );
    if (result.kind === "created") {
      deps.hub.notifyThread(args.threadId, ["queue-changed"]);
      emitPluginMessageCancelled(
        toThreadQueuedMessage(result.previousQueuedMessage),
      );
      requestQueuedMessageDispatch(deps, {
        kind: "thread-ready",
        threadId: args.threadId,
      });
    }
    return true;
  } catch (error) {
    return translateError(error);
  }
}
