import {
  isStandaloneBuiltinClearCommand,
  isStandaloneBuiltinCompactCommand,
  type Thread,
} from "@bb/domain";
import type {
  SendMessageRequest,
  SendMessageResponse,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import type { ProviderThreadMessageMutationClaim } from "@bb/db";
import {
  acceptProjectTeamChatInput,
  reserveProviderChatInput,
  markProviderChatInputUncertain,
  throwThreadMessageMutationError,
} from "../teams/agent-team-chat-entry.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { attemptDispatch } from "./dispatch-attempt.js";
import { requireThreadCommandEnvironment } from "./thread-command-environment.js";
import { assertThreadHostAcceptsWork } from "./thread-host-admission.js";
import { runWithTurnTrace } from "../system/turn-trace.js";
import { assertProviderAcceptsPromptActions } from "../providers/provider-plan-command.js";

interface AcceptThreadSendRequestArgs {
  payload: SendMessageRequest;
  thread: Thread;
}

export async function acceptThreadSendRequest(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: AcceptThreadSendRequestArgs,
): Promise<SendMessageResponse> {
  try {
    return await acceptThreadSendRequestImpl(deps, args);
  } catch (error) {
    throwThreadMessageMutationError(error);
  }
}

async function acceptThreadSendRequestImpl(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: AcceptThreadSendRequestArgs,
): Promise<SendMessageResponse> {
  const teamResponse = await acceptProjectTeamChatInput(deps, {
    ...args,
    operation: "send",
  });
  if (teamResponse !== null) return teamResponse;
  if (
    (isStandaloneBuiltinClearCommand(args.payload.input) ||
      isStandaloneBuiltinCompactCommand(args.payload.input)) &&
    args.payload.clientMutationId !== undefined
  )
    throw new ApiError(
      400,
      "message_identity_unsupported",
      "Standalone context commands do not support message mutation identities.",
    );
  const reservation = reserveProviderChatInput(deps, {
    ...args,
    operation: "send",
  });
  if (reservation !== null && "response" in reservation)
    return reservation.response;
  try {
    return await acceptProviderThreadSendRequest(
      deps,
      args,
      reservation?.claim,
    );
  } catch (error) {
    if (reservation?.claim !== undefined)
      markProviderChatInputUncertain(deps, reservation.claim);
    throw error;
  }
}

async function acceptProviderThreadSendRequest(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: AcceptThreadSendRequestArgs,
  mutationClaim: ProviderThreadMessageMutationClaim | undefined,
): Promise<SendMessageResponse> {
  assertThreadHostAcceptsWork(deps.db, args.thread);
  assertProviderAcceptsPromptActions(deps.providerRegistry, {
    input: args.payload.input,
    providerId: args.thread.providerId,
  });
  const { compactFirst, ...request } = args.payload;
  if (isStandaloneBuiltinClearCommand(request.input)) {
    if (compactFirst) throwInvalidCompactFirst("cannot clear the context");
    const environment = await requireThreadCommandEnvironment(deps, {
      thread: args.thread,
    });
    const outcome = await attemptDispatch(deps, {
      thread: args.thread,
      payload: request,
      source: { kind: "operation", environment },
      queuePayload: { kind: "inline" },
      pluginSubmission: null,
      systemNotice: null,
      origin: null,
      originPluginId: null,
      startedOnBehalfOf: null,
      trigger: "user",
    });
    return {
      ok: true,
      delivery: "sent",
      messageSequence:
        outcome.kind === "dispatched" ? outcome.messageSequence : null,
    };
  }

  if (compactFirst) {
    if (isStandaloneBuiltinCompactCommand(request.input)) {
      throwInvalidCompactFirst("needs a message to send after compacting");
    }
    if (request.sendAt !== undefined) {
      throwInvalidCompactFirst("cannot be scheduled with sendAt");
    }
    if (request.mode === "steer") {
      throwInvalidCompactFirst("cannot steer a turn");
    }
  }
  const payload: SendMessageRequest = compactFirst
    ? { ...request, mode: "queue-if-active", compactFirst }
    : request;

  const outcome = await runWithTurnTrace(
    deps,
    { threadId: args.thread.id },
    () =>
      attemptDispatch(deps, {
        thread: args.thread,
        ...(mutationClaim === undefined ? {} : { mutationClaim }),
        payload,
        source: { kind: "inline" },
        queuePayload: { kind: "inline" },
        pluginSubmission: payload.pluginSubmission ?? null,
        systemNotice: null,
        origin: payload.originPluginId === undefined ? null : "plugin",
        originPluginId: payload.originPluginId ?? null,
        startedOnBehalfOf: null,
        trigger: "user",
      }),
  );
  if (outcome.kind === "dispatched") {
    return {
      ok: true,
      delivery: "sent",
      messageSequence: outcome.messageSequence,
    };
  }
  return {
    ok: true,
    delivery: "queued",
    queuedMessage: outcome.entry,
  };
}

function throwInvalidCompactFirst(reason: string): never {
  throw new ApiError(400, "invalid_request", `compactFirst ${reason}`);
}
