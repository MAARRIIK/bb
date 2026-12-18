// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import {
  CodexChatAccount,
  submitFollowUp,
  stageChatGPT,
} from "./CodexChatAccount";
import { sdk } from "@/lib/sdk";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    threads: {
      get: async () => ({
        id: "t",
        environment: { hostId: "host" },
        environmentId: "env",
        providerId: "codex",
        codexBindingRef: null,
        status: "active",
        queuedMessageCount: 0,
      }),
      experimental_providerSwitch: { preview: vi.fn() },
    },
    providers: {
      experimental_accountRegistry: {
        list: async () => ({
          hostId: "host",
          providerId: "codex",
          entries: [
            {
              profileKind: "registered",
              removedAt: null,
              revokedAt: null,
              requiresSignIn: false,
              revision: 1,
              accountRef: "ref2",
              displayName: "Codex 2",
            },
          ],
        }),
      },
    },
  },
}));
vi.mock("@/hooks/queries/thread-queries", () => ({
  useThread: () => ({ data: { status: "active", queuedMessageCount: 0 } }),
}));
vi.mock("@/lib/interface-language", () => ({
  useResolvedInterfaceLanguage: () => "ru",
}));
vi.mock("./ThreadProviderSwitch", () => ({ storeOperationId: vi.fn() }));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

it("uses the chosen ChatGPT model once, retaining the choice on failure and keeping Codex settings separate", async () => {
  const send = { isPending: false, mutateAsync: vi.fn() },
    queue = vi
      .fn()
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValue({});
  const submit = (id: string) =>
    submitFollowUp(
      {
        id,
        input: [{ type: "text", text: "continue", mentions: [] }],
        mode: "queue-if-active",
        model: "codex-model",
        reasoningLevel: "high",
        permissionMode: "full",
        serviceTier: "priority",
      },
      async (request) => ({
        ...request,
        clientMessageId: "m",
        clientMutationId: "mu",
      }),
      send,
      queue,
    );
  stageChatGPT("t", "chat-model");
  await submit("other");
  await expect(submit("t")).rejects.toThrow("offline");
  await submit("t");
  expect(queue).toHaveBeenCalledTimes(2);
  expect(queue).toHaveBeenLastCalledWith({
    id: "t",
    input: [{ type: "text", text: "continue", mentions: [] }],
    providerId: "chatgpt",
    providerSwitchPolicy: "recent-messages",
    model: "chat-model",
    permissionMode: "accept-edits",
    serviceTier: "default",
    reasoningLevel: "medium",
    clientMessageId: "m",
    clientMutationId: "mu",
  });
  await submit("t");
  expect(send.mutateAsync).toHaveBeenCalledTimes(2);
  stageChatGPT("t", "chat-model");
  stageChatGPT("t", null);
  await submit("t");
  expect(send.mutateAsync).toHaveBeenCalledTimes(3);
});

it("confirms inline and pins a queued follow-up to the chosen account only in this chat", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CodexChatAccount
        threadId="t"
        execution={{
          provider: { selectedId: "codex" },
          model: {
            selected: "gpt-test",
            options: [],
            moreOptions: [],
            isLoading: false,
            loadFailed: false,
            onChange: vi.fn(),
          },
          reasoning: {
            value: "medium",
            options: [],
            isLoading: false,
            onChange: vi.fn(),
          },
        }}
        permission={{
          value: "accept-edits",
          options: [],
          supported: true,
          onChange: vi.fn(),
        }}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Аккаунт · Текущий CLI" }),
  );
  fireEvent.click(screen.getByRole("option", { name: "Codex 2" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Да" }));
  await screen.findByText("Далее · Codex 2");
  expect(
    sdk.threads.experimental_providerSwitch.preview,
  ).not.toHaveBeenCalled();
  cleanup();
  const send = { isPending: false, mutateAsync: vi.fn() },
    queue = vi.fn();
  const submit = (id: string) =>
    submitFollowUp(
      {
        id,
        input: [{ type: "text", text: "test", mentions: [] }],
        mode: "queue-if-active",
      },
      async (request) => ({
        ...request,
        clientMessageId: "message",
        clientMutationId: "mutation",
      }),
      send,
      queue,
    );
  await submit("t");
  expect(queue).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "t",
      model: "gpt-test",
      codexQueue: {
        to: "ref2",
        revision: 1,
        hostId: "host",
        environmentId: "env",
      },
    }),
  );
  expect(send.mutateAsync).not.toHaveBeenCalled();
  await submit("other");
  expect(send.mutateAsync).toHaveBeenCalledOnce();
  expect(queue).toHaveBeenCalledOnce();
});
