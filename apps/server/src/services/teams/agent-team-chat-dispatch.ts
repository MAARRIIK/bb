import {
  admitPreparedAgentTeamChatGroupInTransaction,
  admitPreparedAgentTeamControllerGraphChatGroupInTransaction,
  getAgentTeamControllerGraphChatRoutePin,
  getActiveAgentTeamChatLaunchForOrigin,
  getAgentTeamChatIntent,
  getEnvironment,
  getHost,
  getLatestThreadSequence,
  getQueuedThreadMessage,
  isAppUpdateSendHoldSet,
  recordQueuedThreadMessageWaitInTransaction,
  type ClaimedQueuedThreadMessageRow,
  type DbTransaction,
} from "@bb/db";
import {
  flattenPromptInputGroups,
  isAgentTeamControllerGraphDefinition,
  promptInputSchema,
  reasoningLevelSchema,
  serviceTierSchema,
  type QueuedMessageWaitingOn,
  type Thread,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  requireConnectedHostSession,
  requirePublicProject,
} from "../lib/entity-lookup.js";
import {
  dispatchExecutionSources,
  dispatchWaitReasonForPass,
  hasMessageDispatchHooks,
  runMessageDispatchHookPass,
} from "../threads/dispatch-hooks.js";
import { toThreadQueuedMessage } from "../threads/thread-queued-messages.js";
import { toThreadResponseFromThread } from "../threads/thread-runtime-display.js";
import type { DispatchAttemptOutcome } from "../threads/dispatch-attempt.js";
import { startAdmittedTeamChat } from "./agent-team-launch.js";

type Admission = ReturnType<
  typeof admitPreparedAgentTeamChatGroupInTransaction
>;

export async function dispatchClaimedAgentTeamChatGroup(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: {
    thread: Thread;
    queuedMessages: readonly ClaimedQueuedThreadMessageRow[];
    sendNow: boolean;
  },
): Promise<DispatchAttemptOutcome> {
  const lead = args.queuedMessages[0];
  if (
    lead === undefined ||
    lead.providerId === null ||
    args.queuedMessages.some(
      (row) => row.targetKind !== "team" || row.threadId !== args.thread.id,
    )
  )
    throw new ApiError(409, "invalid_request", "The team queue group changed");
  const intent =
    lead.teamIntentId === null
      ? null
      : getAgentTeamChatIntent(deps.db, lead.teamIntentId);
  if (intent === null)
    throw new ApiError(
      409,
      "invalid_request",
      "The captured team request is unavailable",
    );
  const queuedMessages = args.queuedMessages.map(toThreadQueuedMessage);
  const source = flattenPromptInputGroups(
    queuedMessages.map((row) => row.content),
  );
  const claimed = args.queuedMessages.map(({ id, claimToken }) => ({
    id,
    claimToken,
  }));
  const host = getHost(deps.db, intent.originHostId);
  const state: {
    outcome: DispatchAttemptOutcome | null;
    admitted: Extract<Admission, { kind: "admitted" | "replayed" }> | null;
  } = { outcome: null, admitted: null };
  const recordWait = (
    tx: DbTransaction,
    waitingOn: QueuedMessageWaitingOn,
    expectedClaim: boolean,
    recheckAt: number | null = null,
  ): DispatchAttemptOutcome => {
    for (const row of args.queuedMessages) {
      const current = getQueuedThreadMessage(tx, row.id);
      if (
        current === null ||
        current.teamIntentId !== row.teamIntentId ||
        current.routeHash !== row.routeHash ||
        current.content !== row.content
      )
        throw new ApiError(
          409,
          "queued_message_claim_lost",
          "The team queue group changed",
        );
      if (
        recordQueuedThreadMessageWaitInTransaction(tx, {
          id: row.id,
          threadId: args.thread.id,
          expectedClaimToken: expectedClaim ? row.claimToken : null,
          waitingOn,
          recheckAt,
          now: Date.now(),
        }) === null
      )
        throw new ApiError(
          409,
          "queued_message_claim_lost",
          "The team queue claim changed",
        );
    }
    const first = getQueuedThreadMessage(tx, lead.id);
    if (first === null)
      throw new ApiError(
        409,
        "queued_message_claim_lost",
        "The team queue group changed",
      );
    return { kind: "queued", entry: toThreadQueuedMessage(first) };
  };
  const continueAfterHooks = async (): Promise<void> => {
    if (isAppUpdateSendHoldSet(deps.db)) {
      state.outcome = deps.db.transaction(
        (tx) => recordWait(tx, { kind: "app-update" }, true),
        { behavior: "immediate" },
      );
      return;
    }
    if (
      host === null ||
      host.destroyedAt !== null ||
      host.phase !== "active" ||
      !deps.hub.hasDaemonForHost(intent.originHostId)
    ) {
      state.outcome = deps.db.transaction(
        (tx) =>
          recordWait(
            tx,
            {
              kind: "host-offline",
              hostName: host?.name ?? intent.originHostId,
            },
            true,
          ),
        { behavior: "immediate" },
      );
      return;
    }
    const session = requireConnectedHostSession(deps, intent.originHostId);
    deps.db.transaction(
      (tx) => {
        const options: Parameters<
          typeof admitPreparedAgentTeamChatGroupInTransaction
        >[1] = {
          originThreadId: args.thread.id,
          claimed,
          policy: args.sendNow ? "explicit-send" : "automatic",
          daemonSessionId: session.id,
          now: Date.now(),
        };
        const result = isAgentTeamControllerGraphDefinition(intent.snapshot)
          ? admitPreparedAgentTeamControllerGraphChatGroupInTransaction(tx, {
              ...options,
              compilerVersion: getAgentTeamControllerGraphChatRoutePin(
                intent,
                intent.routeHash,
              ).compilerVersion,
            })
          : admitPreparedAgentTeamChatGroupInTransaction(tx, options);
        if (result.kind === "admitted" || result.kind === "replayed") {
          state.admitted = result;
          state.outcome = { kind: "dispatched", messageSequence: null };
          return;
        }
        if (result.kind === "invalid")
          throw new ApiError(
            422,
            "invalid_request",
            "The team queue group cannot be admitted: " + result.code,
          );
        const active = getActiveAgentTeamChatLaunchForOrigin(
          tx,
          args.thread.id,
        );
        if (active !== null) {
          state.outcome = recordWait(
            tx,
            { kind: "team-busy", launchId: active.id },
            false,
          );
        } else if (result.reason === "origin-native-active") {
          state.outcome = recordWait(tx, { kind: "thread-busy" }, false);
        } else if (result.reason === "host") {
          state.outcome = recordWait(
            tx,
            { kind: "host-offline", hostName: host.name },
            false,
          );
        } else if (result.reason === "placement") {
          const environment =
            args.thread.environmentId === null
              ? null
              : getEnvironment(tx, args.thread.environmentId);
          if (environment?.status === "ready")
            throw new ApiError(
              409,
              "invalid_request",
              "The captured team environment changed; replace the queued request to select another environment",
            );
          state.outcome = recordWait(tx, { kind: "provisioning" }, false);
        } else {
          const current = getQueuedThreadMessage(tx, lead.id);
          if (current === null)
            throw new ApiError(
              409,
              "queued_message_claim_lost",
              "The team queue group changed",
            );
          state.outcome = {
            kind: "queued",
            entry: toThreadQueuedMessage(current),
          };
        }
      },
      { behavior: "immediate" },
    );
  };
  if (!args.sendNow && hasMessageDispatchHooks()) {
    const pass = await runMessageDispatchHookPass(deps, {
      thread: args.thread,
      threadResponse: toThreadResponseFromThread(deps, { thread: args.thread }),
      project: requirePublicProject(deps.db, args.thread.projectId),
      environmentId: args.thread.environmentId,
      intendedHostId: intent.originHostId,
      environmentIntent:
        args.thread.environmentId === null
          ? null
          : { kind: "environment", environmentId: args.thread.environmentId },
      input: promptInputSchema.array().parse(source),
      requestedExecution: {
        providerId: lead.providerId,
        model: lead.model,
        reasoningLevel: reasoningLevelSchema.parse(lead.reasoningLevel),
        serviceTier: serviceTierSchema.parse(lead.serviceTier),
        permissionMode: lead.permissionMode,
      },
      executionSources: dispatchExecutionSources({}),
      attempt: "start-turn",
      initiator: "user",
      senderThreadId: null,
      origin: null,
      originPluginId: null,
      startedOnBehalfOf: null,
      parentThreadId: args.thread.parentThreadId,
      queuedMessages,
      pluginSubmission: null,
      continueAfterHooks,
    });
    if (pass.kind === "wait")
      state.outcome = deps.db.transaction(
        (tx) =>
          recordWait(
            tx,
            {
              kind: "plugin",
              pluginId: pass.waiter.pluginId,
              reason: dispatchWaitReasonForPass(pass),
            },
            true,
            pass.waiter.recheckAt,
          ),
        { behavior: "immediate" },
      );
  }
  if (state.outcome === null) await continueAfterHooks();
  deps.hub.notifyThread(args.thread.id, ["queue-changed"]);
  const launch = state.admitted;
  if (launch !== null) {
    deps.hub.notifyThread(args.thread.id, ["events-appended"], {
      eventTypes: ["client/team/requested", "system/team/status"],
      timelineSequence: getLatestThreadSequence(deps.db, {
        threadId: args.thread.id,
      }),
    });
    try {
      await startAdmittedTeamChat(deps, launch.launch.id);
    } catch {
      deps.logger.warn(
        { launchId: launch.launch.id },
        "The accepted team request awaits launch recovery",
      );
    }
  }
  if (state.outcome === null)
    throw new ApiError(
      409,
      "queued_message_claim_lost",
      "The team queue group changed",
    );
  return state.outcome;
}
