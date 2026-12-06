import { notifyComposerSubmitted } from "@/lib/composer-submissions";
import {
  mutationOptions,
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  isStandaloneBuiltinClearCommand,
  isStandaloneBuiltinCompactCommand,
  type PromptInput,
} from "@bb/domain";
import { withThreadMessageIdentity } from "@bb/sdk/browser";
import type {
  CreateQueuedMessageRequest,
  SendQueuedMessageMode,
  SendQueuedMessageResponse,
  ThreadQueuedMessageListResponse,
  UpdateQueuedMessageRequest,
  StopThreadRequest,
  DeleteQueuedMessageQuery,
  UpdateQueuedMessageResponse,
} from "@bb/server-contract";
import type { AppCreateThreadRequest } from "@bb/client-core";
import { BbHttpError, sdk } from "@/lib/sdk";
import { invalidateAgentTeamDestinationQuery } from "../cache-owners/agent-team-cache-owner";
import { wsManager } from "@/lib/ws";
import type { QueuedMessageReorderRequest } from "@/lib/queued-message-reorder";
import type {
  EditMessageMutationRequest,
  SendThreadMessageMutationRequest,
} from "./mutation-request-types";
import {
  applyCreateThreadResult,
  applyQueuedMessageDeleteResult,
  applyQueuedMessagesResult,
  applyQueuedMessageSendResult,
  applyQueuedMessageUpdateResult,
  applySendThreadMessageSuccess,
  applyThreadPlanCancellationResult,
  beginCreateThreadTransaction,
  captureQueueMutationTarget,
  getCapturedQueueMutationTarget,
  beginRemoveQueuedMessageTransaction,
  beginReorderQueuedMessageTransaction,
  beginSetQueuedMessageGroupBoundaryTransaction,
  beginSendQueuedMessageTransaction,
  beginSendThreadMessageTransaction,
  beginStopThreadTransaction,
  beginUpdateQueuedMessageTransaction,
  prefetchThreadQueuedMessages,
  rollbackRemoveQueuedMessageTransaction,
  rollbackReorderQueuedMessageTransaction,
  rollbackSendThreadMessageTransaction,
  rollbackStopThreadTransaction,
  rollbackUpdateQueuedMessageTransaction,
  settleStopThreadTransaction,
  type RemoveQueuedMessageTransaction,
  type ReorderQueuedMessageTransaction,
  type SendThreadMessageTransaction,
  type StopThreadTransaction,
  type UpdateQueuedMessageTransaction,
} from "../cache-owners/thread-runtime-cache-owner";
import {
  invalidateThreadBannerQueries,
  invalidateThreadHistoryRewriteQueries,
  invalidateThreadQueueQueries,
} from "../cache-owners/mutation-cache-effects";

interface UpdateThreadQueuedMessageMutationRequest extends UpdateQueuedMessageRequest {
  id: string;
  queuedMessageId: string;
}

interface SendThreadQueuedMessageMutationRequest {
  id: string;
  mode: SendQueuedMessageMode;
  queuedMessageId: string;
}

interface DeleteThreadQueuedMessageMutationRequest extends DeleteQueuedMessageQuery {
  id: string;
  queuedMessageId: string;
}

interface ReorderThreadQueuedMessageMutationRequest extends QueuedMessageReorderRequest {
  id: string;
}

interface SetThreadQueuedMessageGroupBoundaryMutationRequest {
  expectedGroupedPrefixQueuedMessageIds: string[];
  groupBoundaryQueuedMessageId: string;
  id: string;
}

function getHttpErrorBodyMessage(error: BbHttpError): string | null {
  const body = error.body;
  if (
    typeof body !== "object" ||
    body === null ||
    !("message" in body) ||
    typeof body.message !== "string"
  ) {
    return null;
  }
  return body.message;
}

function isQueuedMessageNotFoundError(error: unknown): boolean {
  return (
    error instanceof BbHttpError &&
    error.status === 404 &&
    error.code === "invalid_request" &&
    getHttpErrorBodyMessage(error) === "Queued message not found"
  );
}

async function deleteThreadQueuedMessageOrConfirmMissing({
  id,
  queuedMessageId,
  ...query
}: DeleteThreadQueuedMessageMutationRequest): Promise<void> {
  try {
    await sdk.threads.queuedMessages.delete({
      threadId: id,
      queuedMessageId,
      ...query,
    });
  } catch (error) {
    if (isQueuedMessageNotFoundError(error)) {
      return;
    }
    throw error;
  }
}

function withStableMessageIdentity<
  T extends {
    input: PromptInput[];
    clientMutationId?: string;
    clientMessageId?: string;
  },
>(request: T): T {
  return isStandaloneBuiltinClearCommand(request.input) ||
    isStandaloneBuiltinCompactCommand(request.input)
    ? request
    : withThreadMessageIdentity(request);
}

export function createThreadMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    meta: {
      errorMessage: "Failed to create thread.",
      lifecycleOperation: "create_thread",
    },
    mutationFn: (request: AppCreateThreadRequest) =>
      sdk.threads.spawn({
        ...withStableMessageIdentity(request),
        origin: "app",
        originKind: request.originKind ?? null,
        startedOnBehalfOf: request.startedOnBehalfOf ?? null,
      }),
    onMutate: async () => beginCreateThreadTransaction({ queryClient }),
    onSuccess: (thread, variables) => {
      notifyComposerSubmitted({
        kind: "new-thread",
        projectId: variables.projectId,
      });
      if (thread.queuedMessageCount > 0) {
        void prefetchThreadQueuedMessages({
          queryClient,
          threadId: thread.id,
          load: (signal) =>
            sdk.threads.queuedMessages.list({
              threadId: thread.id,
              signal,
            }),
        });
      }
      applyCreateThreadResult({
        queryClient,
        request: variables,
        thread,
      });
    },
  });
}

export function useCreateThread() {
  const queryClient = useQueryClient();
  return useMutation(createThreadMutationOptions(queryClient));
}

export function sendThreadMessageMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    meta: {
      errorMessage: "Failed to send message.",
      lifecycleOperation: "send_message",
      showErrorToast: false,
    },
    mutationFn: async (variables: SendThreadMessageMutationRequest) => {
      const { id, ...request } = withStableMessageIdentity(variables);
      return await sdk.threads.send({ threadId: id, ...request });
    },
    onMutate: async (variables): Promise<SendThreadMessageTransaction> =>
      beginSendThreadMessageTransaction({
        queryClient,
        request: variables,
      }),
    onError: (_error, variables, context) => {
      rollbackSendThreadMessageTransaction({
        queryClient,
        request: variables,
        transaction: context,
      });
    },
    onSuccess: (data, variables, context) => {
      notifyComposerSubmitted({ kind: "thread", threadId: variables.id });
      applySendThreadMessageSuccess({
        queryClient,
        realtimeConnected: wsManager.getConnectionState() === "connected",
        request: variables,
        result: data,
        transaction: context,
      });
    },
  });
}

export function useSendThreadMessage() {
  const queryClient = useQueryClient();
  return useMutation(sendThreadMessageMutationOptions(queryClient));
}

export function useCreateThreadQueuedMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    meta: {
      errorMessage: "Failed to queue message.",
      lifecycleOperation: "queue_message",
      showErrorToast: false,
    },
    mutationFn: (variables: CreateQueuedMessageRequest & { id: string }) => {
      const { id, ...request } = withThreadMessageIdentity(variables);
      return sdk.threads.queuedMessages.create({ threadId: id, ...request });
    },
    onSuccess: (_queuedMessage, variables) => {
      notifyComposerSubmitted({ kind: "thread", threadId: variables.id });
      invalidateThreadQueueQueries({ queryClient, threadId: variables.id });
    },
  });
}

export function editThreadMessageMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    meta: {
      errorMessage: "Failed to edit the message.",
      lifecycleOperation: "edit_message",
      showErrorToast: false,
    },
    mutationFn: ({ id, ...request }: EditMessageMutationRequest) =>
      sdk.threads.editMessage({ threadId: id, ...request }),
    onSuccess: (_result, variables) => {
      if (wsManager.getConnectionState() === "connected") {
        return;
      }
      invalidateThreadHistoryRewriteQueries({
        queryClient,
        threadId: variables.id,
      });
    },
  });
}

export function useEditThreadMessage() {
  const queryClient = useQueryClient();
  return useMutation(editThreadMessageMutationOptions(queryClient));
}

export function updateThreadQueuedMessageMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    meta: {
      errorMessage: "Failed to update queued message.",
      lifecycleOperation: "update_queued_message",
      showErrorToast: false,
    },
    mutationFn: (
      variables: UpdateThreadQueuedMessageMutationRequest,
    ): Promise<UpdateQueuedMessageResponse> => {
      const target = captureQueueMutationTarget(queryClient, variables);
      const { id, ...request } =
        target === null
          ? variables
          : { ...withThreadMessageIdentity(variables), ...target };
      return sdk.threads.queuedMessages.update({ ...request, threadId: id });
    },
    onMutate: async (variables): Promise<UpdateQueuedMessageTransaction> => {
      const target = captureQueueMutationTarget(queryClient, variables);
      return beginUpdateQueuedMessageTransaction({
        queryClient,
        request: target === null ? variables : { ...variables, ...target },
      });
    },
    onError: (_error, variables, context) => {
      rollbackUpdateQueuedMessageTransaction({
        queryClient,
        request: variables,
        transaction: context,
      });
    },
    onSuccess: (queuedMessage, variables, transaction) => {
      if ("kind" in queuedMessage) {
        invalidateThreadQueueQueries({ queryClient, threadId: variables.id });
        return;
      }
      applyQueuedMessageUpdateResult({
        queryClient,
        queuedMessage,
        threadId: variables.id,
        target: getCapturedQueueMutationTarget(variables),
        transaction,
      });
    },
  });
}

export function useUpdateThreadQueuedMessage() {
  const queryClient = useQueryClient();
  return useMutation(updateThreadQueuedMessageMutationOptions(queryClient));
}

export function sendThreadQueuedMessageMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    meta: {
      errorMessage: "Failed to send queued message.",
      lifecycleOperation: "send_queued_message",
      showErrorToast: false,
    },
    mutationFn: ({
      id,
      mode,
      queuedMessageId,
    }: SendThreadQueuedMessageMutationRequest): Promise<SendQueuedMessageResponse> =>
      sdk.threads.queuedMessages.send({ threadId: id, queuedMessageId, mode }),
    onMutate: async (variables): Promise<RemoveQueuedMessageTransaction> =>
      beginSendQueuedMessageTransaction({
        queryClient,
        request: variables,
      }),
    onError: (_error, variables, context) => {
      rollbackRemoveQueuedMessageTransaction({
        queryClient,
        request: variables,
        transaction: context,
      });
    },
    onSuccess: (data, variables, transaction) => {
      applyQueuedMessageSendResult({
        queryClient,
        request: variables,
        result: data,
        transaction,
      });
    },
  });
}

export function useSendThreadQueuedMessage() {
  const queryClient = useQueryClient();
  return useMutation(sendThreadQueuedMessageMutationOptions(queryClient));
}

export function useReorderThreadQueuedMessage() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to reorder queued message.",
      lifecycleOperation: "reorder_queued_message",
      showErrorToast: false,
    },
    mutationFn: ({
      id,
      nextQueuedMessageId,
      previousQueuedMessageId,
      groupBoundaryQueuedMessageId,
      queuedMessageId,
    }: ReorderThreadQueuedMessageMutationRequest): Promise<ThreadQueuedMessageListResponse> =>
      sdk.threads.queuedMessages.reorder({
        threadId: id,
        queuedMessageId,
        previousQueuedMessageId,
        nextQueuedMessageId,
        groupBoundaryQueuedMessageId,
      }),
    onMutate: async (variables): Promise<ReorderQueuedMessageTransaction> =>
      beginReorderQueuedMessageTransaction({
        queryClient,
        request: variables,
      }),
    onError: (_error, variables, context) => {
      rollbackReorderQueuedMessageTransaction({
        queryClient,
        request: variables,
        transaction: context,
      });
    },
    onSuccess: (queuedMessages, variables) => {
      applyQueuedMessagesResult({
        queryClient,
        queuedMessages,
        request: variables,
      });
    },
  });
}

export function setThreadQueuedMessageGroupBoundaryMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    meta: {
      errorMessage: "Failed to group queued messages.",
      lifecycleOperation: "set_queued_message_group_boundary",
      showErrorToast: false,
    },
    mutationFn: ({
      expectedGroupedPrefixQueuedMessageIds,
      groupBoundaryQueuedMessageId,
      id,
    }: SetThreadQueuedMessageGroupBoundaryMutationRequest): Promise<ThreadQueuedMessageListResponse> =>
      sdk.threads.queuedMessages.setGroupBoundary({
        threadId: id,
        expectedGroupedPrefixQueuedMessageIds,
        groupBoundaryQueuedMessageId,
      }),
    onMutate: async (variables): Promise<ReorderQueuedMessageTransaction> =>
      beginSetQueuedMessageGroupBoundaryTransaction({
        queryClient,
        request: variables,
      }),
    onError: (_error, variables, context) => {
      rollbackReorderQueuedMessageTransaction({
        queryClient,
        request: {
          ...variables,
          queuedMessageId: variables.groupBoundaryQueuedMessageId,
          previousQueuedMessageId: null,
          nextQueuedMessageId: null,
        },
        transaction: context,
      });
    },
    onSuccess: (queuedMessages, variables) => {
      applyQueuedMessagesResult({
        queryClient,
        queuedMessages,
        request: variables,
      });
    },
  });
}

export function useSetThreadQueuedMessageGroupBoundary() {
  const queryClient = useQueryClient();
  return useMutation(
    setThreadQueuedMessageGroupBoundaryMutationOptions(queryClient),
  );
}

export function deleteThreadQueuedMessageMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    meta: {
      errorMessage: "Failed to delete queued message.",
      showErrorToast: false,
    },
    mutationFn: (variables: DeleteThreadQueuedMessageMutationRequest) => {
      const target = captureQueueMutationTarget(queryClient, variables);
      return deleteThreadQueuedMessageOrConfirmMissing(
        target === null
          ? variables
          : {
              ...variables,
              ...target,
              clientMutationId:
                variables.clientMutationId ??
                withThreadMessageIdentity(variables).clientMutationId,
            },
      );
    },
    onMutate: async (variables): Promise<RemoveQueuedMessageTransaction> => {
      const target = captureQueueMutationTarget(queryClient, variables);
      return beginRemoveQueuedMessageTransaction({
        queryClient,
        request: target === null ? variables : { ...variables, ...target },
      });
    },
    onError: (_error, variables, context) => {
      rollbackRemoveQueuedMessageTransaction({
        queryClient,
        request: variables,
        transaction: context,
      });
    },
    onSuccess: (_data, variables) => {
      applyQueuedMessageDeleteResult({
        queryClient,
        threadId: variables.id,
      });
    },
  });
}

export function useDeleteThreadQueuedMessage() {
  const queryClient = useQueryClient();
  return useMutation(deleteThreadQueuedMessageMutationOptions(queryClient));
}

export function useStopThread() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to stop thread.",
      lifecycleOperation: "stop_thread",
    },
    mutationFn: async (
      request:
        | string
        | { threadId: string; team: NonNullable<StopThreadRequest["team"]> },
    ) => {
      await sdk.threads.stop(
        typeof request === "string" ? { threadId: request } : request,
      );
    },
    onMutate: async (request): Promise<StopThreadTransaction | undefined> =>
      typeof request !== "string"
        ? undefined
        : beginStopThreadTransaction({
            queryClient,
            requestedAt: Date.now(),
            threadId: request,
          }),
    onError: (_error, request, context) => {
      if (typeof request !== "string") return;
      rollbackStopThreadTransaction({
        queryClient,
        threadId: request,
        transaction: context,
      });
    },
    onSettled: (_data, _error, request, context) => {
      settleStopThreadTransaction({ queryClient, transaction: context });
      if (typeof request !== "string")
        void invalidateAgentTeamDestinationQuery(queryClient, request.threadId);
    },
  });
}

export function cancelThreadPlanMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    meta: { showErrorToast: false },
    mutationFn: async (threadId: string) => {
      await sdk.threads.cancelPlan({ threadId });
    },
    onSuccess: (_data, threadId) => {
      applyThreadPlanCancellationResult({ queryClient, threadId });
      invalidateThreadBannerQueries({ queryClient, threadId });
    },
  });
}

export function useCancelThreadPlan() {
  const queryClient = useQueryClient();
  return useMutation(cancelThreadPlanMutationOptions(queryClient));
}
