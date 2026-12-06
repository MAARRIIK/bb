import { MutationObserver, type QueryClient } from "@tanstack/react-query";
import type { ThreadQueuedMessage } from "@bb/domain";
import type {
  ExistingThreadExecutionInputSources,
  SendMessageResponse,
  ThreadResponse,
  ThreadTimelineResponse,
  UpdateQueuedMessageResponse,
} from "@bb/server-contract";
import { createDeferredPromise } from "@bb/test-helpers";
import { makeThreadQueuedMessage as makeThreadQueuedMessageFixture } from "@bb/test-helpers/domain-fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "@/lib/query-client";
import { BbHttpError, sdk } from "@/lib/sdk";
import { subscribeComposerSubmitted } from "@/lib/composer-submissions";
import { wsManager } from "@/lib/ws";
import {
  makeThreadResponse as makeThreadResponseFixture,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import {
  threadQueryKey,
  threadQueuedMessagesQueryKey,
  threadTimelineQueryKey,
} from "../queries/query-keys";
import {
  cancelThreadPlanMutationOptions,
  createThreadMutationOptions,
  deleteThreadQueuedMessageMutationOptions,
  editThreadMessageMutationOptions,
  sendThreadMessageMutationOptions,
  sendThreadQueuedMessageMutationOptions,
  setThreadQueuedMessageGroupBoundaryMutationOptions,
  updateThreadQueuedMessageMutationOptions,
} from "./thread-runtime-mutations";

vi.mock("@/lib/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sdk")>();
  return {
    ...actual,
    sdk: {
      threads: {
        cancelPlan: vi.fn(),
        clearGoal: vi.fn(),
        editMessage: vi.fn(),
        queuedMessages: {
          delete: vi.fn(),
          update: vi.fn(),
          list: vi.fn(),
          send: vi.fn(),
          setGroupBoundary: vi.fn(),
        },
        send: vi.fn(),
        spawn: vi.fn(),
      },
    },
  };
});

vi.mock("@/lib/ws", () => ({
  wsManager: {
    getConnectionState: vi.fn(() => "connected"),
  },
}));

function createTestQueryClient(): QueryClient {
  return createAppQueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { gcTime: Infinity, retry: false },
    },
    showMutationErrorToasts: false,
  });
}

function makeQueuedMessage(
  message: Partial<ThreadQueuedMessage> = {},
): ThreadQueuedMessage {
  return makeThreadQueuedMessageFixture({
    id: "qmsg-1",
    threadId: "thread-1",
    model: "codex-test",
    createdAt: 1,
    updatedAt: 1,
    ...message,
  });
}

function makeThreadResponse(
  thread: Partial<ThreadResponse> = {},
): ThreadResponse {
  return makeThreadResponseFixture({
    id: "thread-1",
    projectId: "project-1",
    createdAt: 1,
    status: "pending",
    updatedAt: 1,
    lastReadAt: null,
    latestAttentionAt: 1,
    environmentId: null,
    runtime: {
      displayStatus: "pending",
    },
    canSpawnChild: false,
    queuedMessageCount: 1,
    ...thread,
  });
}

function makeBannerTimeline(): ThreadTimelineResponse {
  return makeThreadTimelineResponse({
    activePromptMode: {
      mode: "plan",
      providerId: "codex",
      prompt: "Plan the work",
    },
    extensionStates: {
      "provider-codex/goal": {
        objective: "Finish the work",
        status: "active",
        tokenBudget: null,
        tokensUsed: 100,
        timeUsedSeconds: 10,
      },
    },
  });
}

const executionInputSources = {
  model: "explicit",
  serviceTier: "client-preference",
  reasoningLevel: "explicit",
  permissionMode: "client-preference",
} satisfies ExistingThreadExecutionInputSources;

beforeEach(() => {
  vi.mocked(wsManager.getConnectionState).mockReturnValue("connected");
  vi.mocked(sdk.threads.cancelPlan).mockResolvedValue({
    ok: true,
    progress: "complete",
  });
  vi.mocked(sdk.threads.editMessage).mockResolvedValue({
    ok: true,
    operationId: "edit-op-1",
    requestSequence: 42,
  });
  vi.mocked(sdk.threads.send).mockResolvedValue({
    ok: true,
    delivery: "sent",
    messageSequence: 1,
  });
  vi.mocked(sdk.threads.spawn).mockResolvedValue(makeThreadResponse());
  vi.mocked(sdk.threads.queuedMessages.delete).mockResolvedValue({
    ok: true,
    progress: "complete",
  });
  vi.mocked(sdk.threads.queuedMessages.update).mockResolvedValue(
    makeQueuedMessage(),
  );
  vi.mocked(sdk.threads.queuedMessages.list).mockResolvedValue([
    makeQueuedMessage(),
  ]);
  vi.mocked(sdk.threads.queuedMessages.send).mockResolvedValue({
    ok: true,
    delivery: "sent",
  });
  vi.mocked(sdk.threads.queuedMessages.setGroupBoundary).mockResolvedValue([]);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("thread runtime mutations", () => {
  it("prefetches queued message detail as soon as a queued thread is created", async () => {
    const queryClient = createTestQueryClient();
    const mutation = new MutationObserver(
      queryClient,
      createThreadMutationOptions(queryClient),
    );

    await mutation.mutate({
      projectId: "project-1",
      environment: { type: "project-default" },
      input: [{ type: "text", text: "Queued work", mentions: [] }],
    });

    await vi.waitFor(() =>
      expect(sdk.threads.queuedMessages.list).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: "thread-1" }),
      ),
    );
    await vi.waitFor(() =>
      expect(
        queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
      ).toEqual([makeQueuedMessage()]),
    );
  });

  it("keeps the existing timeline while an edit is pending and lets connected realtime own success", async () => {
    const queryClient = createTestQueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const edit = createDeferredPromise<{
      ok: true;
      operationId: string;
      requestSequence: number;
    }>();
    vi.mocked(sdk.threads.editMessage).mockReturnValueOnce(edit.promise);
    const timeline = makeBannerTimeline();
    queryClient.setQueryData(threadTimelineQueryKey("thread-1"), timeline);
    const mutation = new MutationObserver(
      queryClient,
      editThreadMessageMutationOptions(queryClient),
    );

    const editPromise = mutation.mutate({
      id: "thread-1",
      operationId: "edit-op-1",
      expectedRequestSequence: 41,
      input: [{ type: "text", text: "Replacement", mentions: [] }],
    });
    await vi.waitFor(() =>
      expect(sdk.threads.editMessage).toHaveBeenCalledOnce(),
    );
    expect(queryClient.getQueryData(threadTimelineQueryKey("thread-1"))).toBe(
      timeline,
    );
    expect(invalidateQueries).not.toHaveBeenCalled();

    edit.resolve({
      ok: true,
      operationId: "edit-op-1",
      requestSequence: 42,
    });
    await editPromise;
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  it("invalidates rewritten history after edit success when realtime is disconnected", async () => {
    vi.mocked(wsManager.getConnectionState).mockReturnValue("reconnecting");
    const queryClient = createTestQueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const mutation = new MutationObserver(
      queryClient,
      editThreadMessageMutationOptions(queryClient),
    );

    await mutation.mutate({
      id: "thread-1",
      operationId: "edit-op-disconnected",
      expectedRequestSequence: 41,
      input: [{ type: "text", text: "Replacement", mentions: [] }],
    });

    expect(invalidateQueries).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: threadTimelineQueryKey("thread-1") }),
    );
  });

  it("invalidates persisted banner state only after successful Plan cancellation", async () => {
    const getSdkMethod = () => sdk.threads.cancelPlan;
    const queryClient = createTestQueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const cancellation = createDeferredPromise<{
      ok: true;
      progress: "complete" | "in-progress";
    }>();
    vi.mocked(getSdkMethod()).mockReturnValueOnce(cancellation.promise);
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeBannerTimeline(),
    );
    const mutation = new MutationObserver(
      queryClient,
      cancelThreadPlanMutationOptions(queryClient),
    );

    const cancellationPromise = mutation.mutate("thread-1");
    await vi.waitFor(() => expect(getSdkMethod()).toHaveBeenCalledOnce());
    expect(
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      ),
    ).toMatchObject({
      activePromptMode: { mode: "plan" },
      extensionStates: { "provider-codex/goal": { status: "active" } },
    });

    cancellation.resolve({ ok: true, progress: "complete" });
    await cancellationPromise;
    expect(getSdkMethod()).toHaveBeenCalledWith({ threadId: "thread-1" });
    expect(invalidateQueries).toHaveBeenCalled();
    const timelineAfterSuccess =
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      );
    expect(timelineAfterSuccess?.activePromptMode).toBeNull();
    expect(timelineAfterSuccess?.extensionStates).toMatchObject({
      "provider-codex/goal": { status: "active" },
    });

    invalidateQueries.mockClear();
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeBannerTimeline(),
    );
    vi.mocked(getSdkMethod()).mockRejectedValueOnce(
      new Error("provider rejected cancellation"),
    );
    await expect(mutation.mutate("thread-1")).rejects.toThrow(
      "provider rejected cancellation",
    );
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      ),
    ).toMatchObject({
      activePromptMode: { mode: "plan" },
      extensionStates: { "provider-codex/goal": { status: "active" } },
    });
  });

  it("notifies composer submission only after the server accepts a message", async () => {
    const queryClient = createTestQueryClient();
    const mutation = new MutationObserver(
      queryClient,
      sendThreadMessageMutationOptions(queryClient),
    );
    const submitted = vi.fn();
    const dispose = subscribeComposerSubmitted(
      { kind: "thread", threadId: "thread-1" },
      submitted,
    );
    const request = {
      id: "thread-1",
      mode: "auto" as const,
      input: [{ type: "text" as const, text: "Run this", mentions: [] }],
    };
    try {
      vi.mocked(sdk.threads.send).mockRejectedValueOnce(new Error("offline"));
      await expect(mutation.mutate(request)).rejects.toThrow("offline");
      expect(submitted).not.toHaveBeenCalled();
      await mutation.mutate(request);
      expect(submitted).toHaveBeenCalledOnce();
    } finally {
      dispose();
    }
  });

  it("forwards execution input sources and compactFirst when sending a thread message", async () => {
    const queryClient = createTestQueryClient();
    const mutation = new MutationObserver(
      queryClient,
      sendThreadMessageMutationOptions(queryClient),
    );

    await mutation.mutate({
      id: "thread-1",
      mode: "auto",
      input: [{ type: "text", text: "Run this", mentions: [] }],
      executionInputSources,
      compactFirst: true,
    });

    expect(sdk.threads.send).toHaveBeenCalledWith(
      expect.objectContaining({
        executionInputSources,
        compactFirst: true,
        threadId: "thread-1",
      }),
    );
  });

  it("restores a queued-row steer when provisioning keeps it queued", async () => {
    const queuedMessage = makeQueuedMessage({
      waitingOn: { kind: "thread-busy" },
    });
    const provisioningQueuedMessage = makeQueuedMessage({
      waitingOn: { kind: "provisioning" },
      updatedAt: 2,
    });
    vi.mocked(sdk.threads.queuedMessages.send).mockResolvedValue({
      ok: true,
      delivery: "queued",
      queuedMessage: provisioningQueuedMessage,
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      queuedMessage,
    ]);
    queryClient.setQueryData(
      threadQueryKey("thread-1"),
      makeThreadResponse({
        status: "starting",
        runtime: {
          displayStatus: "provisioning",
        },
      }),
    );
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeBannerTimeline(),
    );
    const mutation = new MutationObserver(
      queryClient,
      sendThreadQueuedMessageMutationOptions(queryClient),
    );

    await mutation.mutate({
      id: "thread-1",
      mode: "steer",
      queuedMessageId: queuedMessage.id,
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual([provisioningQueuedMessage]);
    expect(
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      )?.rows,
    ).toEqual([]);
  });

  it("keeps an optimistically deleted queued message removed when the server says it is already gone", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      makeQueuedMessage({ id: "qmsg-1" }),
      makeQueuedMessage({ id: "qmsg-2" }),
    ]);
    vi.mocked(sdk.threads.queuedMessages.delete).mockRejectedValue(
      new BbHttpError({
        status: 404,
        code: "invalid_request",
        message: "Queued message not found",
        body: {
          code: "invalid_request",
          message: "Queued message not found",
        },
      }),
    );
    const mutation = new MutationObserver(
      queryClient,
      deleteThreadQueuedMessageMutationOptions(queryClient),
    );

    await expect(
      mutation.mutate({
        id: "thread-1",
        queuedMessageId: "qmsg-1",
      }),
    ).resolves.toBeUndefined();

    expect(
      queryClient
        .getQueryData<ThreadQueuedMessage[]>(
          threadQueuedMessagesQueryKey("thread-1"),
        )
        ?.map((queuedMessage) => queuedMessage.id),
    ).toEqual(["qmsg-2"]);
  });

  it("retains a deleted team's original target and mutation ID after optimistic removal and retry", async () => {
    const queryClient = createTestQueryClient();
    const key = threadQueuedMessagesQueryKey("thread-1");
    const original = makeQueuedMessage({
      targetKind: "team",
      teamIntentId: "intent-original",
      updatedAt: 10,
    });
    queryClient.setQueryData(key, [original]);
    const request = { id: "thread-1", queuedMessageId: original.id };
    vi.mocked(sdk.threads.queuedMessages.delete).mockImplementationOnce(
      async () => {
        expect(queryClient.getQueryData(key)).toEqual([]);
        throw new Error("lost delete response");
      },
    );
    const mutation = new MutationObserver(
      queryClient,
      deleteThreadQueuedMessageMutationOptions(queryClient),
    );
    await expect(mutation.mutate(request)).rejects.toThrow(
      "lost delete response",
    );
    const replacement = makeQueuedMessage({
      targetKind: "team",
      teamIntentId: "intent-newer",
      updatedAt: 20,
      content: [{ type: "text", text: "newer source", mentions: [] }],
    });
    queryClient.setQueryData(key, [replacement]);
    await mutation.mutate(request);
    const first = vi.mocked(sdk.threads.queuedMessages.delete).mock
      .calls[0]![0];
    const retry = vi.mocked(sdk.threads.queuedMessages.delete).mock
      .calls[1]![0];
    expect(first).toMatchObject({
      threadId: "thread-1",
      queuedMessageId: original.id,
      expectedIntentId: "intent-original",
      expectedUpdatedAt: 10,
      clientMutationId: expect.any(String),
    });
    expect(retry).toEqual(first);
    expect(queryClient.getQueryData(key)).toEqual([replacement]);
    queryClient.clear();
  });

  it("retries a team update with its original identity and target without overwriting a newer queue row", async () => {
    const queryClient = createTestQueryClient();
    const key = threadQueuedMessagesQueryKey("thread-1");
    const original = makeQueuedMessage({
      targetKind: "team",
      teamIntentId: "intent-original",
      updatedAt: 10,
    });
    queryClient.setQueryData(key, [original]);
    const request = {
      id: "thread-1",
      queuedMessageId: original.id,
      expectedUpdatedAt: original.updatedAt,
      input: [{ type: "text" as const, text: "edited original", mentions: [] }],
    };
    vi.mocked(sdk.threads.queuedMessages.update)
      .mockRejectedValueOnce(new Error("lost update response"))
      .mockResolvedValueOnce({
        kind: "historical-team-mutation",
        receipt: {
          clientMutationId: "original-mutation",
          clientMessageId: "original-message",
          intentId: "intent-original",
          queuedMessageId: original.id,
          state: "cancelled",
          cancelledReason: "replaced",
        },
      });
    const mutation = new MutationObserver(
      queryClient,
      updateThreadQueuedMessageMutationOptions(queryClient),
    );
    await expect(mutation.mutate(request)).rejects.toThrow(
      "lost update response",
    );
    const replacement = makeQueuedMessage({
      targetKind: "team",
      teamIntentId: "intent-newer",
      updatedAt: 20,
      content: [{ type: "text", text: "newer source", mentions: [] }],
    });
    queryClient.setQueryData(key, [replacement]);
    await mutation.mutate(request);
    const first = vi.mocked(sdk.threads.queuedMessages.update).mock
      .calls[0]![0];
    const retry = vi.mocked(sdk.threads.queuedMessages.update).mock
      .calls[1]![0];
    expect(first).toMatchObject({
      threadId: "thread-1",
      queuedMessageId: original.id,
      expectedIntentId: "intent-original",
      expectedUpdatedAt: 10,
      clientMutationId: expect.any(String),
      clientMessageId: expect.any(String),
    });
    expect(retry).toEqual(first);
    expect(queryClient.getQueryData(key)).toEqual([replacement]);
    queryClient.clear();
  });

  it.each(["historical", "canonical"] as const)(
    "handles a delayed %s team acknowledgement without overwriting a newer queue row",
    async (kind) => {
      const queryClient = createTestQueryClient();
      const key = threadQueuedMessagesQueryKey("thread-1");
      const original = makeQueuedMessage({
        targetKind: "team",
        teamIntentId: "intent-original",
        updatedAt: 10,
      });
      queryClient.setQueryData(key, [original]);
      const pending = createDeferredPromise<UpdateQueuedMessageResponse>();
      const started = createDeferredPromise<void>();
      vi.mocked(sdk.threads.queuedMessages.update).mockImplementationOnce(
        () => {
          started.resolve();
          return pending.promise;
        },
      );
      const mutation = new MutationObserver(
        queryClient,
        updateThreadQueuedMessageMutationOptions(queryClient),
      );
      const operation = mutation.mutate({
        id: "thread-1",
        queuedMessageId: original.id,
        expectedUpdatedAt: original.updatedAt,
        input: [{ type: "text", text: "edited original", mentions: [] }],
      });
      await started.promise;
      const replacement = makeQueuedMessage({
        targetKind: "team",
        teamIntentId: "intent-newer",
        updatedAt: 20,
        content: [{ type: "text", text: "newer source", mentions: [] }],
      });
      queryClient.setQueryData(key, [replacement]);
      const acknowledgement = {
        kind: "historical-team-mutation",
        receipt: {
          clientMutationId: "original-mutation",
          clientMessageId: "original-message",
          intentId: "intent-original",
          queuedMessageId: original.id,
          state: "cancelled",
          cancelledReason: "replaced",
        },
      } satisfies UpdateQueuedMessageResponse;
      const response =
        kind === "historical"
          ? acknowledgement
          : {
              ...original,
              content: [
                {
                  type: "text" as const,
                  text: "edited original",
                  mentions: [],
                },
              ],
              updatedAt: 11,
            };
      pending.resolve(response);
      await expect(operation).resolves.toEqual(response);
      expect(queryClient.getQueryData(key)).toEqual([replacement]);
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      queryClient.clear();
    },
  );

  it("preserves a newer team replacement when an initial send reply arrives after realtime", async () => {
    const queryClient = createTestQueryClient();
    const key = threadQueuedMessagesQueryKey("thread-1");
    queryClient.setQueryData(key, []);
    const pending = createDeferredPromise<SendMessageResponse>();
    const started = createDeferredPromise<void>();
    vi.mocked(sdk.threads.send).mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    const mutation = new MutationObserver(
      queryClient,
      sendThreadMessageMutationOptions(queryClient),
    );
    const operation = mutation.mutate({
      id: "thread-1",
      mode: "auto",
      input: [{ type: "text", text: "initial source", mentions: [] }],
    });
    await started.promise;
    const accepted = makeQueuedMessage({
      targetKind: "team",
      teamIntentId: "intent-accepted",
      updatedAt: 10,
      content: [{ type: "text", text: "initial source", mentions: [] }],
    });
    const replacement = makeQueuedMessage({
      targetKind: "team",
      teamIntentId: "intent-newer",
      updatedAt: 20,
      content: [{ type: "text", text: "newer source", mentions: [] }],
    });
    queryClient.setQueryData(key, [replacement]);
    pending.resolve({ ok: true, delivery: "queued", queuedMessage: accepted });
    await operation;
    expect(queryClient.getQueryData(key)).toEqual([replacement]);
    queryClient.clear();
  });

  it("sets the queued-message group boundary through the API", async () => {
    const queryClient = createTestQueryClient();
    const mutation = new MutationObserver(
      queryClient,
      setThreadQueuedMessageGroupBoundaryMutationOptions(queryClient),
    );

    await mutation.mutate({
      id: "thread-1",
      expectedGroupedPrefixQueuedMessageIds: ["qmsg-1", "qmsg-2"],
      groupBoundaryQueuedMessageId: "qmsg-2",
    });

    expect(sdk.threads.queuedMessages.setGroupBoundary).toHaveBeenCalledWith({
      expectedGroupedPrefixQueuedMessageIds: ["qmsg-1", "qmsg-2"],
      groupBoundaryQueuedMessageId: "qmsg-2",
      threadId: "thread-1",
    });
  });
});
