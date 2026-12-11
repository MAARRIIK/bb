import {
  assertThreadIsNotAgentTeamGraphControl,
  getAgentTeamThreadOwner,
} from "./agent-team-thread-ownership.js";
import { buildThreadStatusChangeMetadata } from "../threads/thread-runtime-display.js";
import { preparePendingAgentTeamChatOriginInTransaction } from "./agent-team-chat-pending-origin.js";
import { NotificationBuffer } from "../lib/notification-buffer.js";
import { scheduleThreadProvisioningAdvance } from "../threads/thread-provisioning.js";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { eq, and, sql } from "drizzle-orm";
import {
  AgentTeamStateError,
  ProviderAccountBindingStateError,
  events,
  getAgentTeam,
  getAgentTeamChatIntent,
  getEnvironment,
  getPublicThreadMessageMutationReplay,
  getThread,
  listQueuedTaskRunsByIds,
  projectAgentTeamBindings,
  resolveAgentTeamRoleAccountBindings,
  reserveProviderThreadMessageMutationInTransaction,
  markProviderThreadMessageMutationUncertainInTransaction,
  type ProviderThreadMessageMutationClaim,
  type DbQueryConnection,
} from "@bb/db";
import {
  DEFAULT_SERVICE_TIER,
  agentTeamChatInputSchema,
  jsonObjectSchema,
  type AgentTeamDefinition,
  type Thread,
  type ThreadProvisionEnvironmentIntent,
} from "@bb/domain";
import type {
  CreateQueuedMessageRequest,
  SendMessageRequest,
  SendMessageResponse,
} from "@bb/server-contract";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { captureChatIntent, requireAgentTeamChatExecutionSupported } from "./agent-team-chat-capabilities.js";
import { prepareAgentTeamChatIntent } from "../agent-team-chat-preparation.js";
import {
  readPendingThreadStartContext,
  hostIdForEnvironmentIntent,
} from "../threads/dispatch-attempt.js";
import { getThreadProvisionContext } from "../threads/thread-startup-store.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { toThreadQueuedMessage } from "../threads/thread-queued-messages.js";
import { captureClientLanguage } from "../threads/thread-response-language.js";

type EntryDeps = LoggedPendingInteractionWorkSessionDeps;
type EntryPayload = SendMessageRequest | CreateQueuedMessageRequest;

export function getAttachedProjectChatTeam(
  db: DbQueryConnection,
  projectId: string,
  expected?: { teamId: string; revision: number },
): AgentTeamDefinition | null {
  const binding = db
    .select()
    .from(projectAgentTeamBindings)
    .where(eq(projectAgentTeamBindings.projectId, projectId))
    .get();
  if (binding === undefined || binding.teamId === null) {
    if (expected)
      throw new ApiError(
        409,
        "project_team_changed",
        "Assigned team is no longer attached",
      );
    return null;
  }
  const team = getAgentTeam(db, binding.teamId);
  if (team === null || team.archivedAt !== null || team.projectId !== projectId)
    throw new ApiError(
      409,
      "project_team_unavailable",
      "The attached project team is unavailable. Configure the project team before sending.",
    );
  if (
    expected &&
    (team.definition.id !== expected.teamId ||
      team.definition.revision !== expected.revision)
  )
    throw new ApiError(
      409,
      "project_team_changed",
      "Assigned team or revision changed",
    );
  requireAgentTeamChatExecutionSupported(team.definition);
  return team.definition;
}

export function resolveAgentTeamChatCaptureRoute(
  deps: Pick<EntryDeps, "db">,
  args: {
    projectId: string;
    originHostId: string;
    originEnvironmentIntent: ThreadProvisionEnvironmentIntent;
    expectedSnapshot?: AgentTeamDefinition;
  },
) {
  const snapshot = getAttachedProjectChatTeam(deps.db, args.projectId);
  if (
    snapshot === null ||
    (args.expectedSnapshot !== undefined &&
      !isDeepStrictEqual(args.expectedSnapshot, snapshot))
  )
    throw new ApiError(
      409,
      "project_team_changed",
      "The attached project team changed before the request was captured.",
    );
  try {
    return {
      snapshot,
      roleAccountBindings: resolveAgentTeamRoleAccountBindings(deps.db, {
        definition: snapshot,
        hostId: args.originHostId,
      }),
      originHostId: args.originHostId,
      originEnvironmentIntent: args.originEnvironmentIntent,
    };
  } catch (error) {
    if (error instanceof ProviderAccountBindingStateError)
      throw new ApiError(
        409,
        "account_binding_unavailable",
        "A team role account is unavailable on the selected host.",
      );
    throw error;
  }
}

export function publicThreadMessageRequestIdentity(payload: object) {
  return jsonObjectSchema.parse(JSON.parse(JSON.stringify(payload)));
}

export function resolveAgentTeamChatOriginCapturePlacement(
  deps: Pick<EntryDeps, "db">,
  thread: Thread,
) {
  const environment =
    thread.environmentId === null
      ? null
      : getEnvironment(deps.db, thread.environmentId);
  const originEnvironmentIntent =
    environment === null
      ? (readPendingThreadStartContext(deps, thread.id)?.environmentIntent ??
        getThreadProvisionContext(deps.db, thread.id)?.request
          .environmentIntent ??
        null)
      : { type: "reuse" as const, environmentId: environment.id };
  if (originEnvironmentIntent === null)
    throw new ApiError(
      409,
      "team_origin_environment_required",
      "Select an environment before submitting a team request.",
    );
  const originHostId =
    environment === null
      ? hostIdForEnvironmentIntent(deps, originEnvironmentIntent)
      : environment.hostId;
  if (originHostId === null)
    throw new ApiError(
      409,
      "team_origin_host_required",
      "Team requests need an existing selected host.",
    );
  return { originHostId, originEnvironmentIntent };
}

export function throwThreadMessageMutationError(error: unknown): never {
  if (error instanceof AgentTeamStateError)
    throw new ApiError(
      error.code === "not_found" ? 404 : error.code === "invalid" ? 400 : 409,
      error.code === "stopped"
        ? "message_submission_uncertain"
        : "message_submission_" + error.code,
      error.message,
    );
  throw error;
}

export function reserveProviderChatInput(
  deps: Pick<EntryDeps, "db">,
  args: {
    operation: "send" | "queue-create";
    thread: Thread;
    payload: EntryPayload;
  },
):
  | { claim: ProviderThreadMessageMutationClaim }
  | { response: SendMessageResponse }
  | null {
  const { clientMessageId, clientMutationId } = args.payload;
  if (clientMessageId === undefined || clientMutationId === undefined)
    return null;
  const now = Date.now();
  const result = deps.db.transaction(
    (tx) => {
      const existing = getPublicThreadMessageMutationReplay(tx, {
        operation: args.operation,
        projectId: args.thread.projectId,
        originThreadId: args.thread.id,
        clientMessageId,
        clientMutationId,
        requestIdentity: publicThreadMessageRequestIdentity(args.payload),
        now,
      });
      if (existing === null)
        assertThreadIsNotAgentTeamGraphControl(tx, args.thread.id);
      if (
        existing === null &&
        getAgentTeamThreadOwner(tx, args.thread.id) === null &&
        getAttachedProjectChatTeam(tx, args.thread.projectId) !== null
      )
        throw new ApiError(
          409,
          "project_team_changed",
          "The project team changed before submission. Retry the same message.",
        );
      return reserveProviderThreadMessageMutationInTransaction(tx, {
        operation: args.operation,
        projectId: args.thread.projectId,
        originThreadId: args.thread.id,
        clientMessageId,
        clientMutationId,
        requestIdentity: publicThreadMessageRequestIdentity(args.payload),
        now,
        leaseUntil: now + 300_000,
      });
    },
    { behavior: "immediate" },
  );
  if (result.kind === "reserved") return { claim: result.claim };
  if (result.kind !== "replayed")
    throw new ApiError(
      409,
      result.kind === "in-flight"
        ? "message_submission_in_progress"
        : "message_submission_uncertain",
      "This message has already been submitted. Inspect its existing outcome before creating another message.",
    );
  return { response: replayThreadMessageSendResponse(deps, result) };
}

export function markProviderChatInputUncertain(
  deps: Pick<EntryDeps, "db">,
  claim: ProviderThreadMessageMutationClaim,
): void {
  deps.db.transaction(
    (tx) =>
      markProviderThreadMessageMutationUncertainInTransaction(tx, {
        claim,
        reason: "failed",
        now: Date.now(),
      }),
    { behavior: "immediate" },
  );
}

export function readPublicThreadMessageReplay(
  deps: { db: DbQueryConnection },
  args: {
    operation: "send" | "queue-create";
    thread: Thread;
    payload: EntryPayload;
  },
): ReturnType<typeof getPublicThreadMessageMutationReplay> {
  const { clientMessageId, clientMutationId } = args.payload;
  if (clientMessageId === undefined || clientMutationId === undefined)
    return null;
  const replay = getPublicThreadMessageMutationReplay(deps.db, {
    operation: args.operation,
    projectId: args.thread.projectId,
    originThreadId: args.thread.id,
    clientMessageId,
    clientMutationId,
    requestIdentity: publicThreadMessageRequestIdentity(args.payload),
    now: Date.now(),
  });
  if (replay?.kind === "in-flight" || replay?.kind === "uncertain")
    throw new ApiError(
      409,
      replay.kind === "in-flight"
        ? "message_submission_in_progress"
        : "message_submission_uncertain",
      replay.kind === "in-flight"
        ? "This message is already being submitted."
        : "The previous submission has an uncertain outcome. Inspect the conversation before submitting a new message.",
    );
  return replay;
}

export function replayThreadMessageSendResponse(
  deps: Pick<EntryDeps, "db">,
  replay: NonNullable<ReturnType<typeof getPublicThreadMessageMutationReplay>>,
): SendMessageResponse {
  if (replay.queuedMessage !== null)
    return {
      ok: true,
      delivery: "queued",
      queuedMessage: toThreadQueuedMessage(replay.queuedMessage),
    };
  const mutation = replay.mutation;
  const queuedRun =
    mutation.targetKind === "provider" &&
    mutation.nativeRequestId === null &&
    mutation.queuedMessageId !== null
      ? listQueuedTaskRunsByIds(deps.db, {
          threadId: mutation.threadId,
          queuedMessageIds: [mutation.queuedMessageId],
        })[0]
      : undefined;
  const nativeRequestId =
    mutation.nativeRequestId ??
    (queuedRun?.targetKind === "provider" ? queuedRun.originalRequestId : null);
  const event = deps.db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, mutation.threadId),
        mutation.targetKind === "team"
          ? and(
              eq(events.type, "client/team/requested"),
              sql`json_extract(${events.data}, '$.intentId') = ${mutation.teamIntentId}`,
            )
          : and(
              eq(events.type, "client/turn/requested"),
              sql`json_extract(${events.data}, '$.requestId') = ${nativeRequestId}`,
            ),
      ),
    )
    .get();
  if (replay.intent?.state === "cancelled" && event === undefined)
    throw new ApiError(
      409,
      "team_message_cancelled",
      "The previously accepted team request was cancelled or replaced before dispatch. It has not been submitted again.",
    );
  if (
    mutation.targetKind === "provider" &&
    mutation.queuedMessageId !== null &&
    event === undefined
  )
    throw new ApiError(
      409,
      queuedRun?.state === "cancelled"
        ? "queued_message_cancelled"
        : "queued_message_receipt_unavailable",
      "The previous queued submission has no delivered message receipt. It has not been submitted again.",
    );
  return {
    ok: true,
    delivery: "sent",
    messageSequence: event?.sequence ?? null,
  };
}

export async function prepareAndWakeAgentTeamChatIntent(
  deps: EntryDeps,
  args: { intentId: string; originThreadId: string },
): Promise<void> {
  const intent = getAgentTeamChatIntent(deps.db, args.intentId);
  if (intent === null || intent.originThreadId !== args.originThreadId) return;
  const now = Date.now();
  await prepareAgentTeamChatIntent(
    { db: deps.db, dataDir: deps.config.dataDir, hub: deps.hub },
    {
      intentId: intent.id,
      expectedGeneration: intent.preparationGeneration,
      claimToken: "team_prepare_" + randomUUID(),
      now,
      leaseUntil: now + 300_000,
    },
  );
  deps.hub.notifyThread(args.originThreadId, ["queue-changed"]);
  requestQueuedMessageDispatch(deps, {
    kind: "thread-ready",
    threadId: args.originThreadId,
  });
}

export async function acceptProjectTeamChatInput(
  deps: EntryDeps,
  args: {
    operation: "send" | "queue-create";
    thread: Thread;
    payload: EntryPayload;
  },
): Promise<SendMessageResponse | null> {
  try {
    return await acceptProjectTeamChatInputImpl(deps, args);
  } catch (error) {
    if (error instanceof AgentTeamStateError)
      throw new ApiError(
        error.code === "not_found" ? 404 : error.code === "invalid" ? 400 : 409,
        "team_message_" + error.code,
        error.message,
      );
    throw error;
  }
}

async function acceptProjectTeamChatInputImpl(
  deps: EntryDeps,
  args: {
    operation: "send" | "queue-create";
    thread: Thread;
    payload: EntryPayload;
  },
): Promise<SendMessageResponse | null> {
  const replay = readPublicThreadMessageReplay(deps, args);
  if (replay !== null) return replayThreadMessageSendResponse(deps, replay);
  const owner = getAgentTeamThreadOwner(deps.db, args.thread.id);
  if (owner?.kind === "graph-control")
    throw new ApiError(
      409,
      "agent_team_control_input_required",
      "The team control conversation accepts only its scheduled managed input.",
    );
  if (owner !== null) return null;
  const snapshot = getAttachedProjectChatTeam(deps.db, args.thread.projectId);
  if (snapshot === null) {
    if (args.thread.executionKind === "team-origin")
      throw new ApiError(
        409,
        "project_team_required",
        "Attach a team to this project before sending another team request.",
      );
    return null;
  }
  const { clientMessageId, clientMutationId } = args.payload;
  if (clientMessageId === undefined || clientMutationId === undefined)
    throw new ApiError(
      400,
      "message_identity_required",
      "Team messages require both clientMutationId and clientMessageId.",
    );
  const input = agentTeamChatInputSchema.safeParse(args.payload.input);
  if (!input.success)
    throw new ApiError(
      400,
      "invalid_team_input",
      "Team messages must contain bounded visible source input.",
    );
  if (
    ("compactFirst" in args.payload && args.payload.compactFirst) ||
    args.payload.senderThreadId !== undefined ||
    ("pluginSubmission" in args.payload &&
      args.payload.pluginSubmission !== undefined) ||
    ("originPluginId" in args.payload &&
      args.payload.originPluginId !== undefined)
  )
    throw new ApiError(
      409,
      "team_message_options_unsupported",
      "This team submission does not support native compact, sender or plugin submission options.",
    );
  const currentThread = getThread(deps.db, args.thread.id);
  if (
    currentThread === null ||
    currentThread.archivedAt !== null ||
    currentThread.deletedAt !== null
  )
    throw new ApiError(
      409,
      "thread_unavailable",
      "The originating conversation is unavailable.",
    );
  const { originHostId, originEnvironmentIntent: environmentIntent } =
    resolveAgentTeamChatOriginCapturePlacement(deps, currentThread);
  const route = resolveAgentTeamChatCaptureRoute(deps, {
    projectId: currentThread.projectId,
    originHostId,
    originEnvironmentIntent: environmentIntent,
    expectedSnapshot: snapshot,
  });
  const entry = snapshot.roles.find((role) => role.id === snapshot.entryRoleId);
  if (entry === undefined)
    throw new ApiError(
      409,
      "project_team_unavailable",
      "The attached team has no entry role.",
    );
  if (
    (args.payload.model !== undefined && args.payload.model !== entry.model) ||
    (args.payload.reasoningLevel !== undefined &&
      args.payload.reasoningLevel !== entry.reasoningLevel) ||
    ("providerId" in args.payload &&
      args.payload.providerId !== undefined &&
      args.payload.providerId !== entry.providerId) ||
    Object.keys(args.payload.executionInputSources ?? {}).length > 0 ||
    ("providerSwitchPolicy" in args.payload &&
      args.payload.providerSwitchPolicy !== undefined &&
      args.payload.providerSwitchPolicy !== "manual")
  )
    throw new ApiError(
      409,
      "team_execution_options_conflict",
      "Execution settings belong to the configured team roles. Update the team settings or omit native conversation overrides.",
    );
  const notifications = new NotificationBuffer();
  let provisionEnvironment = false;
  const result = deps.db.transaction(
    (tx) => {
      const existing = readPublicThreadMessageReplay({ db: tx }, args);
      if (existing !== null)
        return { kind: "replayed" as const, intent: existing.intent };
      provisionEnvironment = preparePendingAgentTeamChatOriginInTransaction(
        { db: tx, hub: notifications, logger: deps.logger },
        {
          threadId: currentThread.id,
          expectedEnvironmentIntent: environmentIntent,
        },
      );
      const captured = captureChatIntent(tx, {
        projectId: currentThread.projectId,
        originThreadId: currentThread.id,
        identity: { operation: args.operation, clientMutationId },
        clientMessageId,
        requestIdentity: publicThreadMessageRequestIdentity(args.payload),
        source: {
          input: input.data,
          deliveryMode:
            args.operation === "send" &&
            "mode" in args.payload &&
            (args.payload.mode === "steer" ||
              args.payload.mode === "steer-if-active")
              ? "steer"
              : "queue",
          sendAt:
            "sendAt" in args.payload ? (args.payload.sendAt ?? null) : null,
          dependsOnQueuedMessageIds:
            "dependsOnQueuedMessageIds" in args.payload
              ? [...(args.payload.dependsOnQueuedMessageIds ?? [])].sort()
              : [],
          clientLanguage:
            captureClientLanguage(
              deps.db,
              args.payload.clientLanguage,
              currentThread.id,
            ) ?? null,
          permissionCeiling:
            args.payload.permissionMode ?? entry.permissionMode,
          serviceTier: args.payload.serviceTier ?? DEFAULT_SERVICE_TIER,
          requestedEnvironmentIntent: environmentIntent,
        },
        route,
        now: Date.now(),
      });
      if (provisionEnvironment) {
        const converted = getThread(tx, currentThread.id);
        if (converted === null)
          throw new ApiError(
            409,
            "thread_unavailable",
            "The originating conversation is unavailable.",
          );
        notifications.notifyThread(
          converted.id,
          ["status-changed"],
          buildThreadStatusChangeMetadata(deps, converted),
        );
      }
      return captured;
    },
    { behavior: "immediate" },
  );
  notifications.flushInto(deps.hub);
  if (provisionEnvironment)
    scheduleThreadProvisioningAdvance(deps, currentThread.id);
  if (result.intent !== null && result.kind === "created")
    await prepareAndWakeAgentTeamChatIntent(deps, {
      intentId: result.intent.id,
      originThreadId: currentThread.id,
    });
  const found = readPublicThreadMessageReplay(deps, args);
  if (found === null)
    throw new ApiError(
      409,
      "team_message_receipt_unavailable",
      "The team message receipt is unavailable.",
    );
  return replayThreadMessageSendResponse(deps, found);
}
