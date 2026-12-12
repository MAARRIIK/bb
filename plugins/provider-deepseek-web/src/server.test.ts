import { createHash, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { bindingSchema } from "./contracts.js";
import plugin from "../server.js";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { handleLine } from "./bridge.js";
import { hostActionInputSchema, webReplySchema } from "./vocabulary.js";

const hosts: ReturnType<typeof createFakePluginHost>[] = [];
const threadId = "thr_deepseek";
const profileId = "33333333-3333-4333-8333-333333333330";
const profileRef = {
  profileId,
  storageGeneration: "33333333-3333-4333-8333-333333333331",
  sessionGeneration: 1,
  sessionId: "33333333-3333-4333-8333-333333333332",
};
const turnKey = "12345678-1234-4234-8234-123456789abc";
const write = {
  id: "write-1",
  kind: "write",
  path: "file.txt",
  content: "approved content",
} as const;

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(hosts.splice(0).map((host) => host.harness.dispose()));
});

type BrowserSessionFixture = {
  id: string;
  threadId: string;
  hostId: string;
  backend: "desktop" | "local";
  state: "ready" | "stopped" | "closed";
  createdAt: number;
  expiresAt: number;
  desktopTarget?: {
    hostId: string;
    instanceId: string;
    generation: string;
    tabId: string;
  };
};

async function setup(
  executeHost?: (call: {
    input: unknown;
    signal?: AbortSignal;
  }) => unknown | Promise<unknown>,
) {
  let providerId = "deepseek-web";
  let profileProvider = "deepseek-web";
  let answerUrl = "https://chat.deepseek.com/a/chat/s/preserved";
  let target = {
    id: "env-workspace",
    hostId: "host-workspace",
    path: "/workspace",
    status: "ready",
  };
  let hostFailure = false;
  let browserFailure = false;
  let browserRuns = 0;
  const browserScripts: string[] = [];
  let browserReply: z.infer<typeof webReplySchema> = {
    kind: "final",
    text: "Web result",
  };
  const sessionId = randomUUID();
  let openCount = 0;
  const browserSessions = new Map<string, BrowserSessionFixture>();
  let browserListOverride: BrowserSessionFixture[] | null = null;
  let browserListFailure = false;
  const host = createFakePluginHost({
    pluginId: "provider-deepseek-web",
    experimental_callHostRpc: (call) => {
      if (hostFailure) throw new Error("Connection lost after dispatch");
      if (executeHost) return executeHost(call);
      const input = hostActionInputSchema.parse(call.input);
      return { id: input.action.id, output: "executed", exitCode: 0 };
    },
    sdk: {
      experimental_webConnections: {
        list: async () => ({
          profiles: [
            {
              id: profileId,
              hostId: "host-workspace",
              providerId: profileProvider,
              label: "Account A",
              revision: 1,
              storageGeneration: profileRef.storageGeneration,
              sessionGeneration: 1,
              sessionId: profileRef.sessionId,
              state: "unverified",
              target: null,
              expiresAt: null,
              pendingStorageGeneration: null,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        }),
      },
      threads: {
        get: async () =>
          makeThreadResponse({
            id: threadId,
            providerId,
            environmentId: target.id,
          }),
      },
      environments: {
        get: async () => target,
      },
      experimental_desktopBrowsers: {
        listInstances: async () => ({
          instances: [
            {
              instanceId: "desktop-one",
              generation: "generation-one",
              label: "Desktop",
              hostId: "host-workspace",
            },
          ],
        }),
        createTab: async () => ({ tab: { tabId: "tab-dedicated" } }),
        closeTab: async () => ({ ok: true }),
        listTabs: async () => ({
          tabs: [
            {
              tabId: "tab-dedicated",
              threadId,
              url: "https://chat.deepseek.com/a/chat/s/preserved",
              title: "Existing conversation",
              control: null,
              presentation: "reveal",
            },
          ],
        }),
      },
      plugins: {
        callRpc: async (input) => {
          if (input.pluginId === "provider-deepseek-web")
            return host.harness.callRpc(input.method, input.input, {
              signal: input.signal,
            });
          if (input.method === "open") {
            const opened = browserOpenReply(
              ++openCount === 1 ? sessionId : randomUUID(),
              input.input,
            );
            const { desktopTarget: _omitted, ...persisted } = opened;
            browserSessions.set(opened.id, persisted);
            return opened;
          }
          if (input.method === "list") {
            if (browserListFailure) throw new Error("Browser list failed");
            const { threadId: listThreadId } = z
              .object({ threadId: z.string() })
              .parse(input.input);
            const source = browserListOverride ?? [...browserSessions.values()];
            return source
              .filter((item) => item.threadId === listThreadId)
              .slice(0, 64);
          }
          if (input.method === "close") {
            const closedInput = z
              .object({ sessionId: z.string().optional() })
              .safeParse(input.input);
            if (closedInput.success && closedInput.data.sessionId) {
              const existing = browserSessions.get(closedInput.data.sessionId);
              if (existing) {
                browserSessions.set(existing.id, {
                  ...existing,
                  state: "closed",
                });
              }
            }
            return { state: "closed" };
          }
          if (input.method === "run") {
            browserRuns += 1;
            browserScripts.push(
              z.object({ script: z.string() }).parse(input.input).script,
            );
            if (browserFailure)
              throw new Error("Browser timed out after submission");
            return {
              exitCode: 0,
              text: JSON.stringify({
                status: "reply",
                reply: browserReply,
                conversationUrl: answerUrl,
              }),
            };
          }
          throw new Error("Unexpected browser operation");
        },
      },
    },
  });
  hosts.push(host);
  plugin(host.bb);
  return {
    ...host,
    sessionId,
    setWorkspace(
      change: Partial<{ id: string; hostId: string; path: string }>,
    ) {
      target = { ...target, ...change };
    },
    useWebsite(id: string, url: string) {
      providerId = profileProvider = id;
      answerUrl = url;
    },
    setProvider(value: string) {
      providerId = value;
    },
    failHost() {
      hostFailure = true;
    },
    failBrowser() {
      browserFailure = true;
    },
    browserRuns: () => browserRuns,
    browserScripts: () => browserScripts,
    setBrowserReply(value: z.infer<typeof webReplySchema>) {
      browserReply = value;
    },
    setBrowserList(sessions: BrowserSessionFixture[] | null) {
      browserListOverride = sessions;
    },
    failBrowserList(value = true) {
      browserListFailure = value;
    },
    browserSessions: () => [...browserSessions.values()],
  };
}

async function pendingApproval(host: ReturnType<typeof createFakePluginHost>) {
  await vi.waitFor(() =>
    expect(host.harness.pendingInteractions).toHaveLength(1),
  );
  const request = host.harness.pendingInteractions[0];
  if (!request) throw new Error("Approval was not created");
  return request;
}

function browserOpenReply(id: string, value: unknown) {
  const input = z
    .object({
      threadId: z.string(),
      selection: z.object({
        hostId: z.string(),
        instanceId: z.string(),
        expectedGeneration: z.string(),
        tabId: z.string(),
      }),
    })
    .parse(value);
  return {
    id,
    threadId: input.threadId,
    hostId: input.selection.hostId,
    backend: "desktop" as const,
    state: "ready" as const,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    desktopTarget: {
      hostId: input.selection.hostId,
      instanceId: input.selection.instanceId,
      generation: input.selection.expectedGeneration,
      tabId: input.selection.tabId,
    },
  };
}

const frozenTarget = {
  hostId: "host-workspace",
  instanceId: "desktop-one",
  generation: "generation-one",
};
async function connect(
  host: ReturnType<typeof createFakePluginHost>,
  connectThreadId = threadId,
) {
  return host.harness.callRpc("connect", {
    profileId,
    threadId: connectThreadId,
    target: frozenTarget,
  });
}

describe("DeepSeek Web server policy", () => {
  it("offers a new route after switching sites and only releases the confirmed binding", async () => {
    const host = await setup();
    const old = bindingSchema.parse(await connect(host));
    host.useWebsite("claude-web", "https://claude.ai/chat/one");
    const result = host.harness.callRpc("exchange", {
      threadId,
      turnKey,
      text: "test",
      replyMode: "text",
      offerConnection: true,
    });
    const request = await pendingApproval(host);
    expect(await host.harness.callRpc("status", { threadId })).toMatchObject({
      binding: null,
      recovery: {
        reason: "provider_changed",
        routeBindingId: old.routeBindingId,
      },
    });
    await expect(
      host.harness.callRpc("disconnect", {
        threadId,
        expectedRouteBindingId: turnKey,
      }),
    ).rejects.toThrow(/changed/);
    await expect(
      host.harness.callRpc("disconnect", { threadId }),
    ).rejects.toThrow();
    await host.harness.callRpc("disconnect", {
      threadId,
      expectedRouteBindingId: old.routeBindingId,
    });
    const next = bindingSchema.parse(await connect(host));
    expect(next.providerId).toBe("claude-web");
    expect(host.browserRuns()).toBe(0);
    host.harness.submitInteraction(request.id, {
      routeBindingId: next.routeBindingId,
    });
    expect(await result).toMatchObject({ status: "reply" });
    expect(host.browserRuns()).toBe(1);
  });
  it("offers explicit local detachment after a move without touching the old host", async () => {
    const host = await setup();
    const old = bindingSchema.parse(await connect(host));
    const detach = { threadId, expectedRouteBindingId: old.routeBindingId, forgetMovedHost: true };
    await expect(host.harness.callRpc("disconnect", detach)).rejects.toThrow(/changed/);
    host.setWorkspace({ hostId: "different-host" });
    const result = host.harness.callRpc("exchange", {
      threadId, turnKey, text: "test", offerConnection: true,
    });
    const request = await pendingApproval(host);
    expect(await host.harness.callRpc("status", { threadId })).toMatchObject({
      binding: null, recovery: { target: null, reason: "host_changed", routeBindingId: old.routeBindingId },
    });
    await expect(host.harness.callRpc("disconnect", { ...detach, expectedRouteBindingId: turnKey })).rejects.toThrow(/changed/);
    await expect(host.harness.callRpc("disconnect", { threadId })).rejects.toThrow(/another workspace/);
    await host.harness.callRpc("disconnect", detach);
    expect(await host.harness.callRpc("status", { threadId })).toMatchObject({ binding: null, recovery: null });
    host.harness.cancelInteraction(request.id);
    expect(await result).toMatchObject({ status: "blocked" });
    expect(host.browserRuns()).toBe(0);
    expect(host.browserSessions()).toHaveLength(1);
  });
  it("holds a stopped browser turn until explicit recovery and supports cancellation", async () => {
    const host = await setup();
    await connect(host);
    host.setBrowserList(
      host.browserSessions().map((s) => ({ ...s, state: "stopped" as const })),
    );
    const result = host.harness.callRpc("exchange", {
      threadId,
      turnKey,
      text: "test",
      offerConnection: true,
    });
    const request = await pendingApproval(host);
    host.harness.cancelInteraction(request.id);
    expect(await result).toMatchObject({ status: "blocked" });
    expect(host.browserRuns()).toBe(0);
  });
  it.each(["send", "cancel", "mismatch"])(
    "holds a first turn for explicit browser setup: %s",
    async (mode) => {
      const host = await setup();
      const input = {
        threadId,
        turnKey,
        text: "First message",
        offerConnection: true,
      };
      const result = host.harness.callRpc("exchange", input);
      const request = await pendingApproval(host);
      expect(request.rendererId).toBe("connect-before-send");
      expect(host.browserRuns()).toBe(0);
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
      ).toEqual([]);
      if (mode === "cancel") host.harness.cancelInteraction(request.id);
      else {
        const bound = (await connect(host)) as { routeBindingId: string };
        host.harness.submitInteraction(request.id, {
          routeBindingId: mode === "send" ? bound.routeBindingId : turnKey,
        });
      }
      expect(await result).toMatchObject({
        status: mode === "send" ? "reply" : "blocked",
      });
      if (mode === "send")
        expect(await host.harness.callRpc("exchange", input)).toMatchObject({
          status: "reply",
        });
      expect(host.browserRuns()).toBe(mode === "send" ? 1 : 0);
    },
  );

  it("requires explicit connection before the first exchange and then preserves the chosen conversation", async () => {
    const host = await setup();
    expect(await host.harness.callRpc("status", { threadId })).toEqual({
      binding: null,
      inspection: null,
      recovery: null,
    });
    const input = { threadId, turnKey, text: "First request in a new chat" };
    expect(await host.harness.callRpc("exchange", input)).toMatchObject({
      status: "blocked",
    });
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([]);
    expect(host.browserRuns()).toBe(0);
    await connect(host);
    expect(await host.harness.callRpc("exchange", input)).toMatchObject({
      status: "reply",
      reply: { kind: "final", text: "Web result" },
    });
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([
      [
        {
          ...frozenTarget,
          threadId,
          url: "https://chat.deepseek.com",
          presentation: "reveal",
          webProfileId: profileId,
        },
      ],
    ]);
    await host.harness.callRpc("exchange", {
      ...input,
      turnKey: randomUUID(),
      text: "Continue the same chat",
    });
    expect(host.browserRuns()).toBe(2);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toHaveLength(1);
    const browserCalls = host.harness.sdk
      .callsTo("plugins.callRpc")
      .map(([value]) => z.object({ method: z.string() }).parse(value));
    expect(browserCalls.filter((call) => call.method === "open")).toHaveLength(
      1,
    );
    expect(browserCalls.filter((call) => call.method === "close")).toEqual([]);
  });

  it("opens a separate tab for a new thread and preserves the existing thread binding", async () => {
    const host = await setup();
    const secondThreadId = "thr_deepseek_new";
    host.harness.sdk.stub("threads.get", async (input: { threadId: string }) =>
      makeThreadResponse({
        id: input.threadId,
        providerId: "deepseek-web",
        environmentId: "env-workspace",
      }),
    );
    host.harness.sdk.stub(
      "experimental_desktopBrowsers.createTab",
      async (input: { threadId: string }) => ({
        tab: {
          tabId:
            input.threadId === threadId ? "tab-original" : "tab-new-thread",
        },
      }),
    );
    await connect(host);
    await host.harness.callRpc("exchange", {
      threadId,
      turnKey,
      text: "Original chat",
    });
    await connect(host, secondThreadId);
    expect(
      await host.harness.callRpc("exchange", {
        threadId: secondThreadId,
        turnKey,
        text: "New chat",
      }),
    ).toMatchObject({ status: "reply" });
    expect(await host.harness.callRpc("status", { threadId })).toMatchObject({
      binding: { sessionId: host.sessionId, tabId: "tab-original" },
    });
    expect(
      await host.harness.callRpc("status", { threadId: secondThreadId }),
    ).toMatchObject({
      binding: {
        sessionId: expect.not.stringMatching(host.sessionId),
        tabId: "tab-new-thread",
      },
    });
    const opens = host.harness.sdk
      .callsTo("plugins.callRpc")
      .map(([value]) =>
        z.object({ method: z.string(), input: z.unknown() }).parse(value),
      )
      .filter((call) => call.method === "open");
    expect(opens.map((call) => call.input)).toEqual([
      {
        threadId,
        selection: {
          backend: "desktop",
          hostId: "host-workspace",
          instanceId: "desktop-one",
          expectedGeneration: "generation-one",
          tabId: "tab-original",
        },
      },
      {
        threadId: secondThreadId,
        selection: {
          backend: "desktop",
          hostId: "host-workspace",
          instanceId: "desktop-one",
          expectedGeneration: "generation-one",
          tabId: "tab-new-thread",
        },
      },
    ]);
  });

  it.each([0, 2])(
    "blocks a fresh exchange with setup guidance when %s desktops are available",
    async (count) => {
      const host = await setup();
      host.harness.sdk.stub(
        "experimental_desktopBrowsers.listInstances",
        async () => ({
          instances: Array.from({ length: count }, (_, index) => ({
            instanceId: `desktop-${index}`,
            generation: "generation-one",
            label: `Desktop ${index}`,
            hostId: "host-workspace",
          })),
        }),
      );
      expect(
        await host.harness.callRpc("exchange", {
          threadId,
          turnKey,
          text: "First request without a chosen desktop",
        }),
      ).toMatchObject({
        status: "blocked",
        reason: expect.stringContaining("Connect explicitly"),
      });
      expect(await host.harness.callRpc("status", { threadId })).toEqual({
        binding: null,
        inspection: null,
        recovery: null,
      });
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
      ).toEqual([]);
      expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
    },
  );

  it.each(["connect"])(
    "rolls back a new tab when %s is cancelled during creation and permits a clean retry",
    async (operation) => {
      const host = await setup();
      const controller = new AbortController();
      host.harness.sdk.stub(
        "experimental_desktopBrowsers.createTab",
        async () => {
          controller.abort();
          return { tab: { tabId: "tab-cancelled" } };
        },
      );
      const input = { threadId, target: frozenTarget, profileId };
      await expect(
        host.harness.callRpc(operation, input, { signal: controller.signal }),
      ).rejects.toThrow(/aborted/i);
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.closeTab"),
      ).toEqual([
        [
          {
            hostId: "host-workspace",
            instanceId: "desktop-one",
            generation: "generation-one",
            threadId,
            tabId: "tab-cancelled",
          },
        ],
      ]);
      expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
      expect(await host.harness.callRpc("status", { threadId })).toEqual({
        binding: null,
        inspection: null,
        recovery: null,
      });
      host.harness.sdk.stub(
        "experimental_desktopBrowsers.createTab",
        async () => ({ tab: { tabId: "tab-retried" } }),
      );
      await connect(host);
      expect(
        await host.harness.callRpc("exchange", {
          threadId,
          turnKey,
          text: "Cancelled before browser attachment",
        }),
      ).toMatchObject({ status: "reply" });
      expect(host.browserRuns()).toBe(1);
    },
  );

  it("rejects an already cancelled unbound exchange without opening any window", async () => {
    const host = await setup();
    const controller = new AbortController();
    controller.abort();
    await expect(
      host.harness.callRpc(
        "exchange",
        { threadId, turnKey, text: "cancelled" },
        { signal: controller.signal },
      ),
    ).rejects.toThrow(/aborted/i);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([]);
    expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
  });

  it("opens only a dedicated desktop tab on the actual workspace host", async () => {
    const host = await setup();
    expect(await host.harness.callRpc("desktops", { threadId })).toEqual([
      { target: frozenTarget, label: "Desktop" },
    ]);
    expect(await connect(host)).toMatchObject({
      sessionId: host.sessionId,
      hostId: "host-workspace",
      tabId: "tab-dedicated",
    });
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([
      [
        {
          hostId: "host-workspace",
          instanceId: "desktop-one",
          generation: "generation-one",
          threadId,
          url: "https://chat.deepseek.com",
          presentation: "reveal",
          webProfileId: profileId,
        },
      ],
    ]);
    expect(host.harness.sdk.callsTo("plugins.callRpc")[0]).toEqual([
      expect.objectContaining({
        pluginId: "browser-automation",
        method: "open",
        input: {
          threadId,
          selection: {
            backend: "desktop",
            hostId: "host-workspace",
            instanceId: "desktop-one",
            expectedGeneration: "generation-one",
            tabId: "tab-dedicated",
          },
        },
      }),
    ]);
    await host.harness.callRpc("disconnect", { threadId });
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.closeTab"),
    ).toEqual([]);
  });

  it("reconnects a stopped session on the same owned tab while preserving completed journals", async () => {
    const host = await setup();
    await connect(host);
    const exchangeInput = { threadId, turnKey, text: "sent exactly once" };
    const exchangeResult = await host.harness.callRpc(
      "exchange",
      exchangeInput,
    );
    const actionInput = {
      threadId,
      turnKey,
      actions: [{ id: "read-preserved", kind: "read", path: "file" }],
    };
    const actionResult = await host.harness.callRpc("execute", actionInput);
    const reconnected = z
      .object({
        sessionId: z.string(),
        tabId: z.string(),
        generation: z.string(),
      })
      .parse(await connect(host));
    expect(reconnected.sessionId).not.toBe(host.sessionId);
    expect(reconnected).toMatchObject({
      tabId: "tab-dedicated",
      generation: "generation-one",
    });
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toHaveLength(1);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.listTabs"),
    ).toEqual([
      [
        {
          hostId: "host-workspace",
          instanceId: "desktop-one",
          generation: "generation-one",
          threadId,
        },
      ],
    ]);
    const browserCalls = host.harness.sdk
      .callsTo("plugins.callRpc")
      .map(([input]) =>
        z.object({ method: z.string(), input: z.unknown() }).parse(input),
      );
    expect(browserCalls.filter((call) => call.method === "open")).toHaveLength(
      2,
    );
    expect(
      browserCalls.filter((call) => call.method === "open")[1]?.input,
    ).toEqual({
      threadId,
      selection: {
        backend: "desktop",
        hostId: "host-workspace",
        instanceId: "desktop-one",
        expectedGeneration: "generation-one",
        tabId: "tab-dedicated",
      },
    });
    expect(browserCalls).toContainEqual({
      method: "close",
      input: { threadId, sessionId: host.sessionId },
    });
    expect(await host.harness.callRpc("exchange", exchangeInput)).toEqual(
      exchangeResult,
    );
    expect(await host.harness.callRpc("execute", actionInput)).toEqual(
      actionResult,
    );
    expect(host.browserRuns()).toBe(1);
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
  });

  it.each(["generation", "missing tab", "another owner"])(
    "requires explicit disconnect after %s changes instead of creating another chat",
    async (change) => {
      const host = await setup();
      await connect(host);
      if (change === "generation")
        host.harness.sdk.stub(
          "experimental_desktopBrowsers.listInstances",
          async () => ({
            instances: [
              {
                instanceId: "desktop-one",
                generation: "restarted",
                label: "Desktop",
                hostId: "host-workspace",
              },
            ],
          }),
        );
      else
        host.harness.sdk.stub(
          "experimental_desktopBrowsers.listTabs",
          async () => ({
            tabs:
              change === "missing tab"
                ? []
                : [{ tabId: "tab-dedicated", threadId: "thr_someone_else" }],
          }),
        );
      await expect(connect(host)).rejects.toThrow("Disconnect explicitly");
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
      ).toHaveLength(1);
      expect(host.harness.sdk.callsTo("plugins.callRpc")).toHaveLength(1);
      expect(await host.harness.callRpc("status", { threadId })).toMatchObject({
        binding: { sessionId: host.sessionId, tabId: "tab-dedicated" },
      });
    },
  );

  it.each([false, true])(
    "opens another automation session after a close error only when closure is verified (%s)",
    async (closed) => {
      const host = await setup();
      await connect(host);
      const nextSession = randomUUID();
      host.harness.sdk.stub(
        "plugins.callRpc",
        async (input: { method: string; input: unknown }) => {
          if (input.method === "close") throw new Error("Close response lost");
          if (input.method === "list")
            return [
              { id: host.sessionId, state: closed ? "closed" : "stopped" },
            ];
          if (input.method === "open")
            return browserOpenReply(nextSession, input.input);
          if (input.method === "run") throw new Error("Session stopped");
          throw new Error("Unexpected operation");
        },
      );
      if (closed)
        expect(await connect(host)).toMatchObject({
          sessionId: nextSession,
          tabId: "tab-dedicated",
        });
      else {
        await expect(connect(host)).rejects.toThrow("Could not verify closure");
        expect(
          await host.harness.callRpc("status", { threadId }),
        ).toMatchObject({ binding: { sessionId: host.sessionId } });
      }
      const openCalls = host.harness.sdk
        .callsTo("plugins.callRpc")
        .filter(
          ([input]) =>
            z.object({ method: z.string() }).parse(input).method === "open",
        );
      expect(openCalls).toHaveLength(closed ? 2 : 1);
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
      ).toHaveLength(1);
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.closeTab"),
      ).toEqual([]);
    },
  );

  it("retains the original receipt when reopening the same tab fails after close", async () => {
    const host = await setup();
    await connect(host);
    host.harness.sdk.stub(
      "plugins.callRpc",
      async (input: { method: string }) => {
        if (input.method === "close") return { state: "closed" };
        if (input.method === "open")
          throw new Error("Could not acquire browser control");
        if (input.method === "run") throw new Error("Session closed");
        throw new Error("Unexpected operation");
      },
    );
    await expect(connect(host)).rejects.toThrow(
      "Could not acquire browser control",
    );
    expect(await host.harness.callRpc("status", { threadId })).toMatchObject({
      binding: { sessionId: host.sessionId, tabId: "tab-dedicated" },
    });
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toHaveLength(1);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.closeTab"),
    ).toEqual([]);
  });

  it("keeps the binding visible when inspection fails so the same tab can be reconnected", async () => {
    const host = await setup();
    await connect(host);
    host.failBrowser();
    expect(await host.harness.callRpc("status", { threadId })).toMatchObject({
      binding: {
        sessionId: host.sessionId,
        instanceId: "desktop-one",
        tabId: "tab-dedicated",
      },
      inspection: {
        status: "layout_changed",
        hint: expect.stringContaining("Reconnect the same dedicated tab"),
      },
    });
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toHaveLength(1);
  });

  it("reports a different active conversation without replacing the pinned chat", async () => {
    const host = await setup();
    await connect(host);
    await host.harness.callRpc("exchange", {
      threadId,
      turnKey,
      text: "Pin this chat",
    });
    host.harness.sdk.stub(
      "plugins.callRpc",
      async (input: { method: string }) => {
        if (input.method !== "run")
          throw new Error("Unexpected browser operation");
        return {
          exitCode: 0,
          text: JSON.stringify({
            status: "ready",
            hint: "Ready",
            url: "https://chat.deepseek.com/a/chat/s/other",
          }),
        };
      },
    );
    expect(await host.harness.callRpc("status", { threadId })).toMatchObject({
      binding: {
        conversationUrl: "https://chat.deepseek.com/a/chat/s/preserved",
      },
      inspection: {
        status: "layout_changed",
        hint: expect.stringMatching(/original.*(chat|conversation)/i),
      },
    });
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toHaveLength(1);
    expect(
      host.harness.sdk
        .callsTo("plugins.callRpc")
        .map(([input]) => z.object({ method: z.string() }).parse(input).method),
    ).toEqual(["open", "list", "run", "run"]);
  });

  it.each([
    {
      status: "login_required",
      hint: "Sign in manually in the dedicated DeepSeek tab.",
      url: "https://chat.deepseek.com/sign_in",
    },
    {
      status: "verification_required",
      hint: "Complete the verification manually in the dedicated DeepSeek tab.",
      url: "https://chat.deepseek.com/verify",
    },
  ])(
    "preserves $status guidance when the pinned conversation is redirected",
    async (inspection) => {
      const host = await setup();
      await connect(host);
      await host.harness.callRpc("exchange", {
        threadId,
        turnKey,
        text: "Pin the existing conversation",
      });
      host.harness.sdk.stub(
        "plugins.callRpc",
        async (input: { method: string }) => {
          if (input.method !== "run")
            throw new Error("Unexpected browser operation");
          return { exitCode: 0, text: JSON.stringify(inspection) };
        },
      );
      expect(await host.harness.callRpc("status", { threadId })).toEqual({
        binding: expect.objectContaining({
          sessionId: host.sessionId,
          tabId: "tab-dedicated",
          conversationUrl: "https://chat.deepseek.com/a/chat/s/preserved",
        }),
        inspection,
        recovery: null,
      });
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
      ).toHaveLength(1);
    },
  );

  it("journals an uncertain website exchange and refuses to dispatch it again", async () => {
    const host = await setup();
    await connect(host);
    host.failBrowser();
    const input = { threadId, turnKey, text: "Submit exactly once" };
    const first = await host.harness.callRpc("exchange", input);
    expect(first).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("uncertain"),
    });
    expect(await host.harness.callRpc("exchange", input)).toEqual(first);
    expect(host.browserRuns()).toBe(1);
  });

  it("stops the existing browser session and awaits cleanup when an exchange is cancelled", async () => {
    const host = await setup();
    await connect(host);
    let started = false;
    let settled = false;
    let finishRun = () => {};
    let finishStop = () => {};
    let outcome = Promise.resolve<unknown>(null);
    const stopSignals: AbortSignal[] = [];
    host.harness.sdk.stub("plugins.callRpc", async (raw: unknown) => {
      const input = z
        .object({
          pluginId: z.string(),
          method: z.string(),
          input: z.unknown(),
          signal: z.instanceof(AbortSignal).optional(),
        })
        .parse(raw);
      expect(input.pluginId).toBe("browser-automation");
      if (input.method === "list") return host.browserSessions();
      if (input.method === "run") {
        started = true;
        return new Promise((_resolve, reject) => {
          finishRun = () => reject(new Error("Browser caller aborted"));
          input.signal?.addEventListener("abort", finishRun, { once: true });
        });
      }
      if (input.method === "stop") {
        expect(input.input).toEqual({ threadId, sessionId: host.sessionId });
        if (input.signal === undefined)
          throw new Error("Stop needs a deadline");
        stopSignals.push(input.signal);
        return new Promise((resolve) => {
          finishStop = () => resolve({ state: "stopped" });
        });
      }
      throw new Error("Unexpected browser operation");
    });
    const input = { threadId, turnKey, text: "Cancel this exchange" };
    try {
      const controller = new AbortController();
      outcome = host.harness
        .callRpc("exchange", input, { signal: controller.signal })
        .then((result) => {
          settled = true;
          return result;
        });
      await vi.waitFor(() => expect(started).toBe(true));
      controller.abort();
      await vi.waitFor(() => expect(stopSignals).toHaveLength(1));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stopSignals[0]!.aborted).toBe(false);
      expect(settled).toBe(false);
      finishStop();
      expect(await outcome).toMatchObject({ status: "blocked" });
      expect(await host.harness.callRpc("exchange", input)).toMatchObject({
        status: "blocked",
      });
      expect(stopSignals).toHaveLength(1);
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
      ).toHaveLength(1);
    } finally {
      finishRun();
      finishStop();
      await outcome;
    }
  });

  it("does not reject a website exchange just because page inspection is still in flight", async () => {
    const host = await setup();
    await connect(host);
    let inspecting = false;
    let finishInspection = () => {};
    host.harness.sdk.stub("plugins.callRpc", async (raw: unknown) => {
      const input = z.object({ method: z.string() }).parse(raw);
      if (input.method === "list") return host.browserSessions();
      if (input.method !== "run") throw new Error("Unexpected browser method");
      if (!inspecting) {
        inspecting = true;
        return new Promise((resolve) => {
          finishInspection = () =>
            resolve({
              exitCode: 0,
              text: JSON.stringify({
                status: "ready",
                hint: "Ready",
                url: "https://chat.deepseek.com/a/chat/s/preserved",
              }),
            });
        });
      }
      return {
        exitCode: 0,
        text: JSON.stringify({
          status: "reply",
          reply: { kind: "final", text: "accepted" },
          conversationUrl: "https://chat.deepseek.com/a/chat/s/preserved",
        }),
      };
    });
    const status = host.harness.callRpc("status", { threadId });
    try {
      await vi.waitFor(() => expect(inspecting).toBe(true));
      expect(
        await host.harness.callRpc("exchange", {
          threadId,
          turnKey,
          text: "real request",
        }),
      ).toMatchObject({ status: "reply", reply: { text: "accepted" } });
    } finally {
      finishInspection();
      await status;
    }
  });

  it("requires explicit approval and caches the completed result through reload", async () => {
    const host = await setup();
    const completeWrite = {
      ...write,
      content: "x".repeat(4_100) + "visible tail",
    };
    const input = { threadId, turnKey, actions: [completeWrite] };
    const execution = host.harness.callRpc("execute", input);
    const approval = await pendingApproval(host);
    expect(approval).toMatchObject({
      rendererId: "approve-actions",
      payload: { actions: [completeWrite] },
    });
    expect(host.harness.experimental_hostRpcCalls).toEqual([]);
    expect(await host.harness.callRpc("status", { threadId })).toMatchObject({
      binding: null,
      inspection: null,
    });
    await expect(
      host.harness.callRpc("disconnect", { threadId }),
    ).rejects.toThrow("Resolve any pending workspace approval");
    host.harness.submitInteraction(approval.id, { approved: true });
    const result = await execution;
    expect(result).toEqual({
      results: [{ id: write.id, output: "executed", exitCode: 0 }],
    });
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([]);
    expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
    expect(host.harness.experimental_hostRpcCalls[0]).toMatchObject({
      hostId: "host-workspace",
      input: { cwd: "/workspace", action: completeWrite },
    });
    const reloaded = await host.harness.reload(plugin);
    hosts.splice(
      hosts.findIndex((candidate) => candidate.harness === host.harness),
      1,
      reloaded,
    );
    expect(await reloaded.harness.callRpc("execute", input)).toEqual(result);
    expect(reloaded.harness.experimental_hostRpcCalls).toEqual([]);
    expect(reloaded.harness.pendingInteractions).toEqual([]);
  });

  it.each([
    { name: "environment", change: { id: "env-replacement" } },
    { name: "host", change: { hostId: "host-replacement" } },
    { name: "path", change: { path: "/replacement/workspace" } },
  ])(
    "refuses a completed action receipt after the workspace $name changes",
    async ({ change }) => {
      const host = await setup();
      const input = {
        threadId,
        turnKey,
        actions: [{ id: "workspace-read", kind: "read", path: "file" }],
      };
      expect(await host.harness.callRpc("execute", input)).toMatchObject({
        results: [{ exitCode: 0 }],
      });
      host.setWorkspace(change);
      await expect(host.harness.callRpc("execute", input)).rejects.toThrow(
        "another workspace",
      );
      expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
      expect(host.harness.pendingInteractions).toEqual([]);
    },
  );

  it("refuses legacy action journals without silently deleting their receipts", async () => {
    const host = await setup();
    const key = `actions/${threadId}/${turnKey}/legacy`;
    const previous = {
      state: "completed",
      hash: "legacy-hash",
      result: { id: "legacy", output: "old receipt", exitCode: 0 },
    };
    await host.bb.storage.kv.set(key, previous);
    await expect(
      host.harness.callRpc("execute", {
        threadId,
        turnKey,
        actions: [{ id: "legacy", kind: "read", path: "file" }],
      }),
    ).rejects.toThrow("no supported workspace identity");
    expect(await host.bb.storage.kv.get(key)).toEqual(previous);
    expect(host.harness.experimental_hostRpcCalls).toEqual([]);
  });

  it("does not run an uncertain action again when a new workspace is attached", async () => {
    const host = await setup();
    host.failHost();
    const input = {
      threadId,
      turnKey,
      actions: [{ id: "uncertain-read", kind: "read", path: "file" }],
    };
    await expect(host.harness.callRpc("execute", input)).rejects.toThrow(
      "Connection lost",
    );
    host.setWorkspace({ id: "env-replacement", path: "/another/workspace" });
    await expect(host.harness.callRpc("execute", input)).rejects.toThrow(
      "another workspace",
    );
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
  });

  it("does not execute denied actions or accept changed arguments for a reused ID", async () => {
    const host = await setup();
    const input = { threadId, turnKey, actions: [write] };
    const execution = host.harness.callRpc("execute", input);
    const approval = await pendingApproval(host);
    host.harness.submitInteraction(approval.id, { approved: false });
    expect(await execution).toMatchObject({ results: [{ exitCode: 1 }] });
    await expect(
      host.harness.callRpc("execute", {
        ...input,
        actions: [{ ...write, content: "changed" }],
      }),
    ).rejects.toThrow("changed arguments");
    expect(host.harness.experimental_hostRpcCalls).toEqual([]);
  });

  it("does not replay an approved action after an uncertain host response", async () => {
    const host = await setup();
    host.failHost();
    const input = { threadId, turnKey, actions: [write] };
    const execution = host.harness.callRpc("execute", input);
    const rejected = expect(execution).rejects.toThrow("Connection lost");
    const approval = await pendingApproval(host);
    host.harness.submitInteraction(approval.id, { approved: true });
    await rejected;
    await expect(host.harness.callRpc("execute", input)).rejects.toThrow(
      "uncertain previous attempt",
    );
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
    expect(host.harness.pendingInteractions).toEqual([]);
  });

  it("revalidates the provider after approval before any workspace effect", async () => {
    const host = await setup();
    const execution = host.harness.callRpc("execute", {
      threadId,
      turnKey,
      actions: [write],
    });
    const rejected = expect(execution).rejects.toThrow("DeepSeek Web provider");
    const approval = await pendingApproval(host);
    host.setProvider("codex");
    host.harness.submitInteraction(approval.id, { approved: true });
    await rejected;
    expect(host.harness.experimental_hostRpcCalls).toEqual([]);
  });

  it("cancels a pending approval without execution or implicit approval on retry", async () => {
    const host = await setup();
    const controller = new AbortController();
    const input = { threadId, turnKey, actions: [write] };
    const execution = host.harness.callRpc("execute", input, {
      signal: controller.signal,
    });
    const rejected = expect(execution).rejects.toThrow();
    await pendingApproval(host);
    controller.abort();
    await rejected;
    await expect(host.harness.callRpc("execute", input)).rejects.toThrow(
      /uncertain previous attempt|aborted/,
    );
    expect(host.harness.experimental_hostRpcCalls).toEqual([]);
  });

  it("acknowledges a job before approval and keeps it running after the start signal aborts", async () => {
    const host = await setup();
    const requestId = randomUUID();
    const controller = new AbortController();
    const input = { threadId, requestId, turnKey, actions: [write] };
    expect(
      await host.harness.callRpc("executionStart", input, {
        signal: controller.signal,
      }),
    ).toEqual({ requestId, state: "running" });
    const approval = await pendingApproval(host);
    controller.abort();
    expect(
      await host.harness.callRpc("executionStatus", { threadId, requestId }),
    ).toEqual({ requestId, state: "running" });
    expect(host.harness.experimental_hostRpcCalls).toEqual([]);
    host.harness.submitInteraction(approval.id, { approved: true });
    const expected = {
      requestId,
      state: "completed",
      output: { results: [{ id: write.id, output: "executed", exitCode: 0 }] },
    };
    await vi.waitFor(async () =>
      expect(
        await host.harness.callRpc("executionStatus", { threadId, requestId }),
      ).toEqual(expected),
    );
    expect(await host.harness.callRpc("executionStart", input)).toEqual(
      expected,
    );
    await expect(
      host.harness.callRpc("executionStart", {
        ...input,
        actions: [{ ...write, content: "changed" }],
      }),
    ).rejects.toThrow(/changed arguments/);
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
    expect(host.harness.experimental_hostRpcCalls[0]).toMatchObject({
      input: { cwd: "/workspace", action: write },
    });
    await expect(
      host.harness.callRpc("executionStatus", {
        threadId: "thr_other",
        requestId,
      }),
    ).rejects.toThrow(/another thread/);
    const reloaded = await host.harness.reload(plugin);
    hosts.splice(
      hosts.findIndex((candidate) => candidate.harness === host.harness),
      1,
      reloaded,
    );
    await expect(
      reloaded.harness.callRpc("executionStatus", { threadId, requestId }),
    ).rejects.toThrow(/unknown|expired/i);
    await expect(
      reloaded.harness.callRpc("executionStart", input),
    ).rejects.toThrow(/uncertain.*restart/i);
    expect(reloaded.harness.experimental_hostRpcCalls).toEqual([]);
    expect(reloaded.harness.pendingInteractions).toEqual([]);
  });

  it("returns a failed action receipt on denial without calling the host", async () => {
    const host = await setup();
    const requestId = randomUUID();
    await host.harness.callRpc("executionStart", {
      threadId,
      requestId,
      turnKey,
      actions: [write],
    });
    const approval = await pendingApproval(host);
    host.harness.submitInteraction(approval.id, { approved: false });
    await vi.waitFor(async () =>
      expect(
        await host.harness.callRpc("executionStatus", { threadId, requestId }),
      ).toMatchObject({
        requestId,
        state: "completed",
        output: { results: [{ id: write.id, exitCode: 1 }] },
      }),
    );
    expect(host.harness.experimental_hostRpcCalls).toEqual([]);
  });

  it("keeps a cancellation before start as a tombstone", async () => {
    const host = await setup();
    const requestId = randomUUID();
    const key = { threadId, requestId };
    expect(await host.harness.callRpc("executionCancel", key)).toEqual({
      requestId,
      state: "cancelled",
    });
    expect(
      await host.harness.callRpc("executionStart", {
        ...key,
        turnKey,
        actions: [write],
      }),
    ).toEqual({ requestId, state: "cancelled" });
    expect(host.harness.pendingInteractions).toEqual([]);
    expect(host.harness.experimental_hostRpcCalls).toEqual([]);
  });

  it("waits for an active host operation to stop before acknowledging cancellation", async () => {
    let started = false;
    let aborted = false;
    let release = () => {};
    const host = await setup(
      (call) =>
        new Promise((_resolve, reject) => {
          started = true;
          call.signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
            },
            { once: true },
          );
          release = () => reject(new Error("Host operation stopped"));
        }),
    );
    const requestId = randomUUID();
    const key = { threadId, requestId };
    let settled = false;
    let cancellation: Promise<unknown> = Promise.resolve();
    try {
      await host.harness.callRpc("executionStart", {
        ...key,
        turnKey,
        actions: [{ id: "read-active", kind: "read", path: "file" }],
      });
      await vi.waitFor(() => expect(started).toBe(true));
      cancellation = host.harness
        .callRpc("executionCancel", key)
        .then((value) => {
          settled = true;
          return value;
        });
      await vi.waitFor(() => expect(aborted).toBe(true));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      release();
      expect(await cancellation).toEqual({ requestId, state: "cancelled" });
      expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
    } finally {
      release();
      await cancellation;
    }
  });

  it("uses one policy path for native tool, SDK RPC and CLI execution", async () => {
    const host = await setup();
    const action = { id: "read-one", kind: "read", path: "file.txt" };
    const result = await host.harness.callAgentTool(
      "deepseek_web_execute",
      { turnKey, actions: [action] },
      { threadId, projectId: "project-test" },
    );
    expect(z.string().parse(result)).toContain("executed");
    const cli = await host.harness.runCli([
      "execute",
      "--thread",
      threadId,
      "--turn",
      turnKey,
      "--actions",
      JSON.stringify([action]),
    ]);
    expect(cli.exitCode).toBe(0);
    const { requestId } = z
      .object({ requestId: z.string().uuid() })
      .parse(JSON.parse(cli.stdout));
    await vi.waitFor(async () => {
      const status = await host.harness.runCli([
        "execution-status",
        "--thread",
        threadId,
        "--request",
        requestId,
      ]);
      expect(status.exitCode).toBe(0);
      expect(JSON.parse(status.stdout)).toEqual({
        requestId,
        state: "completed",
        output: {
          results: [{ id: action.id, output: "executed", exitCode: 0 }],
        },
      });
    });
    expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
  });
});

describe("MW2A explicit manual policy on the known exchange API", () => {
  async function legacyReceipt(host: Awaited<ReturnType<typeof setup>>) {
    const text = "synthetic old route receipt";
    const key = `exchanges/${encodeURIComponent(threadId)}/${turnKey}/${createHash("sha256").update(text).digest("hex")}`;
    const journal = {
      state: "completed",
      output: {
        status: "reply",
        reply: { kind: "final", text: "synthetic previous scoped content" },
      },
    };
    await host.bb.storage.kv.set(`bindings/${encodeURIComponent(threadId)}`, {
      sessionId: host.sessionId,
      hostId: "host-workspace",
      instanceId: "desktop-one",
      generation: "generation-one",
      tabId: "tab-dedicated",
      conversationUrl: "https://chat.deepseek.com/a/chat/s/preserved",
    });
    await host.bb.storage.kv.set(key, journal);
    return { key, journal, input: { threadId, turnKey, text } };
  }
  function expectNoBrowserEffects(host: Awaited<ReturnType<typeof setup>>) {
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([]);
    expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
    expect(host.browserRuns()).toBe(0);
  }
  it("blocks an unbound exchange even when there is exactly one available window", async () => {
    const host = await setup();
    const result = z.object({ status: z.string() }).parse(
      await host.harness.callRpc("exchange", {
        threadId,
        turnKey,
        text: "no explicit manual connect yet",
      }),
    );
    expect({
      status: result.status,
      created: host.harness.sdk.callsTo(
        "experimental_desktopBrowsers.createTab",
      ),
      runs: host.browserRuns(),
    }).toEqual({ status: "blocked", created: [], runs: 0 });
    expectNoBrowserEffects(host);
    expect(
      await host.bb.storage.kv.get(`bindings/${encodeURIComponent(threadId)}`),
    ).toBeUndefined();
  });
  it("does not return an old completed exchange after the workspace moves to another host", async () => {
    const host = await setup();
    const previous = await legacyReceipt(host);
    host.setWorkspace({ hostId: "different-host" });
    const result = await host.harness.callRpc("exchange", previous.input);
    expect(result).toMatchObject({ status: "blocked" });
    expect(JSON.stringify(result)).not.toContain(
      "synthetic previous scoped content",
    );
    expect(await host.bb.storage.kv.get(previous.key)).toEqual(
      previous.journal,
    );
    expectNoBrowserEffects(host);
  });
  it("validates the actual thread provider before returning a cached exchange", async () => {
    const host = await setup();
    const previous = await legacyReceipt(host);
    host.setProvider("codex");
    await expect(
      host.harness.callRpc("exchange", previous.input),
    ).rejects.toThrow(/provider/i);
    expect(await host.bb.storage.kv.get(previous.key)).toEqual(
      previous.journal,
    );
    expectNoBrowserEffects(host);
  });
  it("preserves an unknown legacy exchange without returning its body or dispatching it again", async () => {
    const host = await setup();
    const previous = await legacyReceipt(host);
    const result = await host.harness.callRpc("exchange", previous.input);
    expect(result).toMatchObject({ status: "blocked" });
    expect(JSON.stringify(result)).not.toContain(
      "synthetic previous scoped content",
    );
    expect(await host.bb.storage.kv.get(previous.key)).toEqual(
      previous.journal,
    );
    expectNoBrowserEffects(host);
  });
  it("keeps reading an unbound status free of browser or connection side effects", async () => {
    const host = await setup();
    expect(await host.harness.callRpc("status", { threadId })).toMatchObject({
      binding: null,
      inspection: null,
    });
    expectNoBrowserEffects(host);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.listInstances"),
    ).toEqual([]);
  });
});

describe("MW2A frozen v2 manual routes", () => {
  const bindingKey = `bindings/${encodeURIComponent(threadId)}`;
  async function seedLegacy(host: Awaited<ReturnType<typeof setup>>) {
    const value = {
      sessionId: host.sessionId,
      ...frozenTarget,
      tabId: "tab-dedicated",
      conversationUrl: "https://chat.deepseek.com/a/chat/s/preserved",
    };
    await host.bb.storage.kv.set(bindingKey, value);
    return value;
  }
  it("returns the exact window snapshot and persists an explicit v2 route only after client connect", async () => {
    const host = await setup();
    expect(await host.harness.callRpc("desktops", { threadId })).toEqual([
      { target: frozenTarget, label: "Desktop" },
    ]);
    expect(await host.bb.storage.kv.get(bindingKey)).toBeUndefined();
    const route = await connect(host);
    expect(route).toMatchObject({
      version: 3,
      providerId: "deepseek-web",
      routeBindingId: expect.any(String),
      ...frozenTarget,
      tabId: "tab-dedicated",
      conversationUrl: null,
    });
    expect(
      z.object({ routeBindingId: z.uuid() }).safeParse(route).success,
    ).toBe(true);
    expect(await host.bb.storage.kv.get(bindingKey)).toEqual(route);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([
      [
        {
          ...frozenTarget,
          threadId,
          url: "https://chat.deepseek.com",
          presentation: "reveal",
          webProfileId: profileId,
        },
      ],
    ]);
  });
  it.each(["hostId", "instanceId", "generation"] as const)(
    "refuses a mismatched selected %s before creating a route",
    async (field) => {
      const host = await setup();
      await expect(
        host.harness.callRpc("connect", {
          profileId,
          threadId,
          target: { ...frozenTarget, [field]: "different" },
        }),
      ).rejects.toThrow();
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
      ).toEqual([]);
      expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
      expect(await host.bb.storage.kv.get(bindingKey)).toBeUndefined();
    },
  );
  it("rejects a generation that rotates after the selection snapshot without substituting the latest target", async () => {
    const host = await setup();
    host.harness.sdk.stub(
      "experimental_desktopBrowsers.listInstances",
      async () => ({
        instances: [
          {
            ...frozenTarget,
            generation: "new-generation",
            label: "Same window",
          },
        ],
      }),
    );
    await expect(
      host.harness.callRpc("connect", {
        profileId,
        threadId,
        target: frozenTarget,
      }),
    ).rejects.toThrow(/generation|unavailable/i);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([]);
    expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
  });
  it.each(["unrelated-plugin", "provider-deepseek-web"])(
    "does not let plugin caller %s select a manual route",
    async (pluginId) => {
      const host = await setup();
      await expect(
        host.harness.callRpc(
          "connect",
          { profileId, threadId, target: frozenTarget },
          { experimental_caller: { kind: "plugin", pluginId } },
        ),
      ).rejects.toThrow(/explicit client/i);
      expect(host.harness.sdk.callsTo("threads.get")).toEqual([]);
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
      ).toEqual([]);
    },
  );
  it.each([
    undefined,
    { kind: "plugin" as const, pluginId: "unrelated-plugin" },
  ])(
    "requires original client provenance for CLI connect (%j)",
    async (experimental_caller) => {
      const host = await setup();
      const result = await host.harness.runCli(
        [
          "connect",
          "--thread",
          threadId,
          "--host",
          frozenTarget.hostId,
          "--desktop",
          frozenTarget.instanceId,
          "--generation",
          frozenTarget.generation,
          "--profile",
          profileId,
        ],
        { experimental_caller },
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(/explicit client/i);
      expect(host.harness.sdk.callsTo("threads.get")).toEqual([]);
      expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
    },
  );
  it("maps the same complete frozen target from a real client CLI context", async () => {
    const host = await setup();
    const result = await host.harness.runCli(
      [
        "connect",
        "--thread",
        threadId,
        "--host",
        frozenTarget.hostId,
        "--desktop",
        frozenTarget.instanceId,
        "--generation",
        frozenTarget.generation,
        "--profile",
        profileId,
      ],
      { experimental_caller: { kind: "client" } },
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      version: 3,
      providerId: "deepseek-web",
      ...frozenTarget,
    });
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([
      [
        {
          ...frozenTarget,
          threadId,
          url: "https://chat.deepseek.com",
          presentation: "reveal",
          webProfileId: profileId,
        },
      ],
    ]);
  });
  it("keeps an existing route ID when an explicit same-target reconnect renews the automation session", async () => {
    const host = await setup();
    const original = z
      .object({ routeBindingId: z.uuid(), sessionId: z.uuid() })
      .parse(await connect(host));
    const renewed = z
      .object({ routeBindingId: z.uuid(), sessionId: z.uuid() })
      .parse(await connect(host));
    expect(renewed.routeBindingId).toBe(original.routeBindingId);
    expect(renewed.sessionId).not.toBe(original.sessionId);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toHaveLength(1);
  });
  it("exposes legacy recovery without rewriting its bytes or contacting the browser", async () => {
    const host = await setup();
    const legacy = await seedLegacy(host);
    expect(await host.harness.callRpc("status", { threadId })).toEqual({
      binding: null,
      inspection: null,
      recovery: { target: frozenTarget, reason: "legacy_manual_reconnect" },
    });
    expect(await host.bb.storage.kv.get(bindingKey)).toEqual(legacy);
    expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([]);
  });
  it("preserves a shared legacy route and requires explicit disconnection before private reconnect", async () => {
    const host = await setup(),
      legacy = await seedLegacy(host);
    await expect(connect(host)).rejects.toThrow(/shared-session.*preserved/i);
    expect(await host.bb.storage.kv.get(bindingKey)).toEqual(legacy);
    expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([]);
  });
  it("does not migrate a legacy tab showing another conversation or silently replace it", async () => {
    const host = await setup();
    const legacy = await seedLegacy(host);
    host.harness.sdk.stub(
      "experimental_desktopBrowsers.listTabs",
      async () => ({
        tabs: [
          {
            tabId: legacy.tabId,
            threadId,
            url: "https://chat.deepseek.com/a/chat/s/other",
            title: "Other",
            control: null,
            presentation: "reveal" as const,
          },
        ],
      }),
    );
    await expect(connect(host)).rejects.toThrow(/shared-session.*preserved/i);
    expect(await host.bb.storage.kv.get(bindingKey)).toEqual(legacy);
    expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([]);
  });
  it("preserves unsupported records without exposing private fields, closing sessions or selecting another window", async () => {
    const host = await setup();
    const unknown = {
      ...frozenTarget,
      sessionId: host.sessionId,
      tabId: "tab-dedicated",
      conversationUrl: null,
      futureFormat: "synthetic-private-marker",
    };
    await host.bb.storage.kv.set(bindingKey, unknown);
    const result = await host.harness.callRpc("status", { threadId });
    expect(result).toEqual({
      binding: null,
      inspection: null,
      recovery: { target: null, reason: "unsupported_binding" },
    });
    expect(JSON.stringify(result)).not.toContain("synthetic-private-marker");
    await expect(connect(host)).rejects.toThrow(/unsupported/i);
    await expect(
      host.harness.callRpc("disconnect", { threadId }),
    ).rejects.toThrow(/unsupported/i);
    expect(await host.bb.storage.kv.get(bindingKey)).toEqual(unknown);
    expect(host.harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
    ).toEqual([]);
  });
  it("does not reuse a completed exchange after explicit release creates a new route with the same window and tab IDs", async () => {
    const host = await setup();
    const original = z
      .object({ routeBindingId: z.uuid() })
      .parse(await connect(host));
    const input = {
      threadId,
      turnKey,
      text: "same window and tab, different explicit route",
    };
    await host.harness.callRpc("exchange", input);
    await host.harness.callRpc("disconnect", { threadId });
    const replacement = z
      .object({ routeBindingId: z.uuid() })
      .parse(await connect(host));
    expect(replacement.routeBindingId).not.toBe(original.routeBindingId);
    const before = host.harness.sdk.callsTo("plugins.callRpc").length;
    expect(await host.harness.callRpc("exchange", input)).toMatchObject({
      status: "blocked",
    });
    expect(host.harness.sdk.callsTo("plugins.callRpc")).toHaveLength(before);
    expect(host.browserRuns()).toBe(1);
  });
  it.each([{ id: "other-env" }, { path: "/other-workspace" }])(
    "does not return a v2 receipt across a same-host workspace change %j",
    async (change) => {
      const host = await setup();
      await connect(host);
      const input = { threadId, turnKey, text: "workspace-bound receipt" };
      await host.harness.callRpc("exchange", input);
      const before = host.harness.sdk.callsTo("plugins.callRpc").length;
      host.setWorkspace(change);
      expect(await host.harness.callRpc("exchange", input)).toMatchObject({
        status: "blocked",
      });
      expect(host.harness.sdk.callsTo("plugins.callRpc")).toHaveLength(before);
      expect(host.browserRuns()).toBe(1);
    },
  );
});

describe("MW2A unsupported v2 records and in-flight context changes", () => {
  it.each(["version", "providerId", "routeBindingId", "profile"])(
    "does not synthesize missing v2 %s or reinterpret the record as legacy",
    async (field) => {
      const host = await setup();
      const current = z
        .record(z.string(), z.unknown())
        .parse(await connect(host));
      const incomplete = Object.fromEntries(
        Object.entries(current).filter(([key]) => key !== field),
      );
      const key = `bindings/${encodeURIComponent(threadId)}`;
      await host.bb.storage.kv.set(key, incomplete);
      const before = host.harness.sdk.callsTo("plugins.callRpc").length;
      expect(await host.harness.callRpc("status", { threadId })).toEqual({
        binding: null,
        inspection: null,
        recovery: { target: null, reason: "unsupported_binding" },
      });
      expect(await host.bb.storage.kv.get(key)).toEqual(incomplete);
      expect(host.harness.sdk.callsTo("plugins.callRpc")).toHaveLength(before);
    },
  );
  it("withholds a fresh browser reply when the workspace changes while the exchange is pending", async () => {
    const host = await setup();
    await connect(host);
    let release!: (value: { exitCode: number; text: string }) => void;
    const pending = new Promise<{ exitCode: number; text: string }>(
      (resolve) => {
        release = resolve;
      },
    );
    const entered = vi.fn();
    host.harness.sdk.stub(
      "plugins.callRpc",
      async (input: { method: string }) => {
        if (input.method === "list") return host.browserSessions();
        if (input.method !== "run")
          throw new Error("Unexpected browser operation");
        entered();
        return pending;
      },
    );
    const exchange = host.harness.callRpc("exchange", {
      threadId,
      turnKey,
      text: "pending workspace receipt",
    });
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    host.setWorkspace({ path: "/changed-during-exchange" });
    release({
      exitCode: 0,
      text: JSON.stringify({
        status: "reply",
        reply: { kind: "final", text: "synthetic stale response body" },
        conversationUrl: "https://chat.deepseek.com/a/chat/s/preserved",
      }),
    });
    const result = await exchange;
    expect(result).toMatchObject({ status: "blocked" });
    expect(JSON.stringify(result)).not.toContain(
      "synthetic stale response body",
    );
    const keys = await host.bb.storage.kv.list(
      `exchanges/${encodeURIComponent(threadId)}/`,
    );
    expect(keys).toHaveLength(1);
    expect(
      JSON.stringify(await host.bb.storage.kv.get(keys[0]!)),
    ).not.toContain("synthetic stale response body");
    expect(
      await host.bb.storage.kv.get(`bindings/${encodeURIComponent(threadId)}`),
    ).toMatchObject({ conversationUrl: null });
  });
});

describe("MW2A cached v2 receipt post-await scope", () => {
  it.each(["provider", "host", "route"])(
    "revalidates %s after the actual cached journal read resumes",
    async (change) => {
      const host = await setup();
      await connect(host);
      const input = {
        threadId,
        turnKey,
        text: "pause actual valid v2 cached receipt",
      };
      await host.harness.callRpc("exchange", input);
      const receiptKey = `exchanges/${encodeURIComponent(threadId)}/${turnKey}/${createHash("sha256").update(input.text).digest("hex")}`;
      const routeKey = `bindings/${encodeURIComponent(threadId)}`;
      const originalGet = host.bb.storage.kv.get;
      const previousReceipt = await originalGet<unknown>(receiptKey);
      const beforeBrowserCalls =
        host.harness.sdk.callsTo("plugins.callRpc").length;
      let release!: () => void;
      const pause = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = vi.fn();
      let hold = true;
      const read = vi
        .spyOn(host.bb.storage.kv, "get")
        .mockImplementation(async <T>(key: string) => {
          const value = await originalGet<T>(key);
          if (key === receiptKey && hold) {
            hold = false;
            entered();
            await pause;
          }
          return value;
        });
      const outcome = host.harness.callRpc("exchange", input).then(
        (value) => ({ kind: "value" as const, value }),
        (error: unknown) => ({ kind: "error" as const, error }),
      );
      try {
        await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
        if (change === "provider") host.setProvider("codex");
        else if (change === "host")
          host.setWorkspace({ hostId: "host-after-journal-await" });
        else {
          const route = z
            .record(z.string(), z.unknown())
            .parse(await originalGet<unknown>(routeKey));
          await host.bb.storage.kv.set(routeKey, {
            ...route,
            routeBindingId: randomUUID(),
          });
        }
        release();
        const result = await outcome;
        if (change === "provider")
          expect(result).toMatchObject({
            kind: "error",
            error: expect.objectContaining({
              message: expect.stringMatching(/provider/i),
            }),
          });
        else
          expect(result).toMatchObject({
            kind: "value",
            value: { status: "blocked" },
          });
        expect(JSON.stringify(result)).not.toContain("Web result");
        expect(await originalGet<unknown>(receiptKey)).toEqual(previousReceipt);
        expect(host.harness.sdk.callsTo("plugins.callRpc")).toHaveLength(
          beforeBrowserCalls,
        );
        expect(host.browserRuns()).toBe(1);
      } finally {
        release();
        read.mockRestore();
      }
    },
  );
});

describe("MW2A cached action receipt post-await scope", () => {
  it.each(["provider", "host", "path"])(
    "refuses %s changes while an actual completed action receipt is read",
    async (change) => {
      const host = await setup();
      const input = {
        threadId,
        turnKey,
        actions: [{ id: "paused-action", kind: "read", path: "file" }],
      };
      await host.harness.callRpc("execute", input);
      const key = `actions/${encodeURIComponent(threadId)}/${turnKey}/paused-action`;
      const originalGet = host.bb.storage.kv.get;
      const receipt = await originalGet<unknown>(key);
      let release!: () => void;
      const pause = new Promise<void>((resolve) => {
        release = resolve;
      });
      let hold = true;
      const entered = vi.fn();
      const read = vi
        .spyOn(host.bb.storage.kv, "get")
        .mockImplementation(async <T>(requested: string) => {
          const value = await originalGet<T>(requested);
          if (requested === key && hold) {
            hold = false;
            entered();
            await pause;
          }
          return value;
        });
      const outcome = host.harness.callRpc("execute", input).then(
        (value) => ({ kind: "value" as const, value }),
        (error: unknown) => ({ kind: "error" as const, error }),
      );
      try {
        await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
        if (change === "provider") host.setProvider("codex");
        else if (change === "host")
          host.setWorkspace({ hostId: "changed-host" });
        else host.setWorkspace({ path: "/changed-path" });
        release();
        expect(await outcome).toMatchObject({
          kind: "error",
          error: expect.objectContaining({
            message: expect.stringMatching(/provider|workspace/i),
          }),
        });
        expect(await originalGet<unknown>(key)).toEqual(receipt);
        expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
        expect(host.harness.pendingInteractions).toEqual([]);
      } finally {
        release();
        read.mockRestore();
      }
    },
  );
});

describe("MW2A Browser Automation reply identity", () => {
  it.each(["thread", "host", "generation", "tab"])(
    "preserves the prior route when a well-formed open reply has another %s identity",
    async (change) => {
      const host = await setup();
      await connect(host);
      const key = `bindings/${encodeURIComponent(threadId)}`;
      const previous = await host.bb.storage.kv.get<unknown>(key);
      host.harness.sdk.stub(
        "plugins.callRpc",
        async (input: { method: string }) => {
          if (input.method === "close") return { state: "closed" };
          if (input.method !== "open") throw new Error("Unexpected operation");
          return {
            id: randomUUID(),
            threadId: change === "thread" ? "another-thread" : threadId,
            hostId: change === "host" ? "another-host" : frozenTarget.hostId,
            backend: "desktop",
            state: "ready",
            createdAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            desktopTarget: {
              ...frozenTarget,
              generation:
                change === "generation"
                  ? "another-generation"
                  : frozenTarget.generation,
              tabId: change === "tab" ? "another-tab" : "tab-dedicated",
            },
          };
        },
      );
      await expect(connect(host)).rejects.toThrow(
        /session|target|identity|thread|generation|host|tab/i,
      );
      expect(await host.bb.storage.kv.get<unknown>(key)).toEqual(previous);
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
      ).toHaveLength(1);
      expect(
        host.harness.sdk.callsTo("experimental_desktopBrowsers.closeTab"),
      ).toEqual([]);
    },
  );
});

describe("MW2A connect cancellation during final workspace validation", () => {
  it.each([false, true])(
    "preserves binding state after aborting the final workspace await (reconnect %s)",
    async (reconnect) => {
      const host = await setup();
      if (reconnect) await connect(host);
      const key = `bindings/${encodeURIComponent(threadId)}`;
      const previous = await host.bb.storage.kv.get<unknown>(key);
      let release!: () => void;
      const pause = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = vi.fn();
      let reads = 0;
      host.harness.sdk.stub("environments.get", async () => {
        if (++reads === 2) {
          entered();
          await pause;
        }
        return {
          id: "env-workspace",
          hostId: "host-workspace",
          path: "/workspace",
          status: "ready",
        };
      });
      const controller = new AbortController();
      const outcome = host.harness
        .callRpc(
          "connect",
          { profileId, threadId, target: frozenTarget },
          { signal: controller.signal },
        )
        .then(
          (value) => ({ kind: "value" as const, value }),
          (error: unknown) => ({ kind: "error" as const, error }),
        );
      try {
        await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
        const opens = host.harness.sdk
          .callsTo("plugins.callRpc")
          .filter(
            ([input]) =>
              z.object({ method: z.string() }).parse(input).method === "open",
          );
        expect(opens).toHaveLength(reconnect ? 2 : 1);
        controller.abort();
        release();
        const result = await outcome;
        expect(await host.bb.storage.kv.get<unknown>(key)).toEqual(previous);
        expect(result).toMatchObject({
          kind: "error",
          error: expect.objectContaining({
            message: expect.stringMatching(/abort/i),
          }),
        });
      } finally {
        release();
      }
    },
  );
});

it("fails closed against an older strict Browser Automation plugin without retrying unguarded", async () => {
  const host = await setup();
  const legacyOpen = z
    .object({
      threadId: z.string().min(1).max(160),
      selection: z
        .object({
          backend: z.literal("desktop"),
          hostId: z.string().min(1).max(160),
          instanceId: z.string().min(1).max(160),
          tabId: z.string().min(1).max(160).optional(),
        })
        .strict(),
    })
    .strict();
  host.harness.sdk.stub(
    "plugins.callRpc",
    async (input: { method: string; input: unknown }) => {
      if (input.method !== "open")
        throw new Error("Unexpected legacy operation");
      legacyOpen.parse(input.input);
      throw new Error(
        "An incompatible guarded request must never reach old admission",
      );
    },
  );
  await expect(connect(host)).rejects.toThrow(
    /expectedGeneration|Unrecognized key/i,
  );
  expect(host.harness.sdk.callsTo("plugins.callRpc")).toHaveLength(1);
  expect(host.harness.sdk.callsTo("plugins.callRpc")[0]).toMatchObject([
    {
      method: "open",
      input: { selection: { expectedGeneration: "generation-one" } },
    },
  ]);
  expect(
    await host.bb.storage.kv.get(`bindings/${encodeURIComponent(threadId)}`),
  ).toBeUndefined();
  expect(
    host.harness.sdk.callsTo("experimental_desktopBrowsers.closeTab"),
  ).toEqual([[{ ...frozenTarget, threadId, tabId: "tab-dedicated" }]]);
});

describe("MW2A admitted session cleanup before binding publication", () => {
  it.each([
    { reconnect: false, failure: "abort" },
    { reconnect: true, failure: "abort" },
    { reconnect: false, failure: "provider" },
    { reconnect: true, failure: "provider" },
    { reconnect: false, failure: "host" },
    { reconnect: true, failure: "host" },
    { reconnect: false, failure: "write" },
    { reconnect: true, failure: "write" },
  ])(
    "closes only the admitted new session after $failure (reconnect $reconnect)",
    async ({ reconnect, failure }) => {
      const host = await setup();
      if (reconnect) await connect(host);
      const key = `bindings/${encodeURIComponent(threadId)}`;
      const previous = await host.bb.storage.kv.get<unknown>(key);
      const journalKey = `exchanges/${encodeURIComponent(threadId)}/preserved-cleanup-receipt`;
      const journal = { previousReceipt: "preserve byte-for-byte" };
      await host.bb.storage.kv.set(journalKey, journal);
      const nextSession = randomUUID();
      const live = new Set<string>();
      const closes: {
        id: string;
        signal: AbortSignal | undefined;
        abortedAtCall: boolean | undefined;
      }[] = [];
      let opened: ReturnType<typeof browserOpenReply> | undefined;
      const controller = new AbortController();
      let release!: () => void;
      const pause = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = vi.fn();
      if (failure === "abort") {
        let reads = 0;
        host.harness.sdk.stub("environments.get", async () => {
          if (++reads === 2) {
            entered();
            await pause;
          }
          return {
            id: "env-workspace",
            hostId: "host-workspace",
            path: "/workspace",
            status: "ready",
          };
        });
      }
      host.harness.sdk.stub(
        "plugins.callRpc",
        async (input: {
          method: string;
          input: unknown;
          signal?: AbortSignal;
        }) => {
          if (input.method === "close") {
            const { sessionId } = z
              .object({ threadId: z.literal(threadId), sessionId: z.uuid() })
              .parse(input.input);
            closes.push({
              id: sessionId,
              signal: input.signal,
              abortedAtCall: input.signal?.aborted,
            });
            live.delete(sessionId);
            return { state: "closed" };
          }
          if (input.method !== "open")
            throw new Error("Unexpected cleanup test operation");
          opened = browserOpenReply(nextSession, input.input);
          live.add(nextSession);
          if (failure === "provider") host.setProvider("codex");
          if (failure === "host")
            host.setWorkspace({ hostId: "changed-after-admission" });
          return opened;
        },
      );
      const originalSet = host.bb.storage.kv.set;
      const writes = vi
        .spyOn(host.bb.storage.kv, "set")
        .mockImplementation(async (requested: string, value: unknown) => {
          if (failure === "write" && requested === key)
            throw new Error("Synthetic binding commit failure");
          await originalSet(requested, value);
        });
      const outcome = host.harness
        .callRpc(
          "connect",
          { profileId, threadId, target: frozenTarget },
          { signal: controller.signal },
        )
        .then(
          (value) => ({ kind: "value" as const, value }),
          (error: unknown) => ({ kind: "error" as const, error }),
        );
      try {
        if (failure === "abort") {
          await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
          expect(live.has(nextSession)).toBe(true);
          controller.abort();
          release();
        }
        expect(await outcome).toMatchObject({ kind: "error" });
        expect(opened).toMatchObject({
          id: nextSession,
          threadId,
          hostId: frozenTarget.hostId,
          backend: "desktop",
          state: "ready",
          desktopTarget: { ...frozenTarget, tabId: "tab-dedicated" },
        });
        expect(await host.bb.storage.kv.get<unknown>(key)).toEqual(previous);
        expect(await host.bb.storage.kv.get(journalKey)).toEqual(journal);
        expect(live.has(nextSession)).toBe(false);
        expect(closes.map((entry) => entry.id)).toEqual(
          reconnect ? [host.sessionId, nextSession] : [nextSession],
        );
        const cleanup = closes.find((entry) => entry.id === nextSession);
        expect(cleanup?.signal).toBeInstanceOf(AbortSignal);
        expect(cleanup?.abortedAtCall).toBe(false);
        expect(cleanup?.signal).not.toBe(controller.signal);
        expect(
          host.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
        ).toHaveLength(1);
        expect(
          host.harness.sdk.callsTo("experimental_desktopBrowsers.closeTab"),
        ).toEqual(
          reconnect
            ? []
            : [[{ ...frozenTarget, threadId, tabId: "tab-dedicated" }]],
        );
      } finally {
        release();
        writes.mockRestore();
      }
    },
  );

  it("does not close an arbitrary foreign session ID from a rejected admission reply", async () => {
    const host = await setup();
    await connect(host);
    const key = `bindings/${encodeURIComponent(threadId)}`;
    const previous = await host.bb.storage.kv.get<unknown>(key);
    const foreign = randomUUID();
    const closed: string[] = [];
    host.harness.sdk.stub(
      "plugins.callRpc",
      async (input: { method: string; input: unknown }) => {
        if (input.method === "close") {
          closed.push(
            z.object({ sessionId: z.uuid() }).parse(input.input).sessionId,
          );
          return { state: "closed" };
        }
        if (input.method !== "open")
          throw new Error("Unexpected foreign admission operation");
        return {
          ...browserOpenReply(foreign, input.input),
          threadId: "foreign-thread",
        };
      },
    );
    await expect(connect(host)).rejects.toThrow(/identity|thread/);
    expect(closed).toEqual([host.sessionId]);
    expect(closed).not.toContain(foreign);
    expect(await host.bb.storage.kv.get<unknown>(key)).toEqual(previous);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.closeTab"),
    ).toEqual([]);
  });

  it("reports unconfirmed cleanup while preserving the original route when the admitted-session close fails", async () => {
    const host = await setup();
    await connect(host);
    const key = `bindings/${encodeURIComponent(threadId)}`;
    const previous = await host.bb.storage.kv.get<unknown>(key);
    const nextSession = randomUUID();
    const closed: string[] = [];
    host.harness.sdk.stub(
      "plugins.callRpc",
      async (input: {
        method: string;
        input: unknown;
        signal?: AbortSignal;
      }) => {
        if (input.method === "close") {
          const id = z
            .object({ sessionId: z.uuid() })
            .parse(input.input).sessionId;
          closed.push(id);
          if (id === nextSession) {
            expect(input.signal?.aborted).toBe(false);
            throw new Error("Synthetic cleanup unavailable");
          }
          return { state: "closed" };
        }
        if (input.method !== "open")
          throw new Error("Unexpected unconfirmed cleanup operation");
        const reply = browserOpenReply(nextSession, input.input);
        host.setWorkspace({ hostId: "changed-after-admission" });
        return reply;
      },
    );
    await expect(connect(host)).rejects.toThrow(
      /cleanup.*confirm|confirm.*cleanup/i,
    );
    expect(closed).toEqual([host.sessionId, nextSession]);
    expect(await host.bb.storage.kv.get<unknown>(key)).toEqual(previous);
    expect(
      host.harness.sdk.callsTo("experimental_desktopBrowsers.closeTab"),
    ).toEqual([]);
  });
});

describe("DeepSeek reply mode receipts", () => {
  it("uses explicit text mode in the browser script and refuses mode changes on the same recorded exchange", async () => {
    const host = await setup();
    await connect(host);
    const input = {
      threadId,
      turnKey,
      text: "literal text response",
      replyMode: "text",
    };
    const first = await host.harness.callRpc("exchange", input);
    expect(first).toMatchObject({
      status: "reply",
      reply: { kind: "final", text: "Web result" },
    });
    expect(host.browserScripts().at(-1)).toContain('const replyMode = "text";');
    expect(await host.harness.callRpc("exchange", input)).toEqual(first);
    expect(
      await host.harness.callRpc("exchange", {
        ...input,
        replyMode: "workspace",
      }),
    ).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("another reply mode"),
    });
    expect(host.browserRuns()).toBe(1);
  });

  it("keeps older workspace receipts readable but never reinterprets them as text-mode receipts", async () => {
    const host = await setup();
    await connect(host);
    const input = { threadId, turnKey, text: "legacy receipt" };
    const first = await host.harness.callRpc("exchange", input);
    const key =
      "exchanges/" +
      encodeURIComponent(threadId) +
      "/" +
      turnKey +
      "/" +
      createHash("sha256").update(input.text).digest("hex");
    const legacy = {
      ...z
        .record(z.string(), z.unknown())
        .parse(await host.bb.storage.kv.get(key)),
    };
    delete legacy.replyMode;
    await host.bb.storage.kv.set(key, legacy);
    expect(await host.harness.callRpc("exchange", input)).toEqual(first);
    expect(
      await host.harness.callRpc("exchange", { ...input, replyMode: "text" }),
    ).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("another reply mode"),
    });
    expect(await host.bb.storage.kv.get(key)).toEqual(legacy);
    expect(host.browserRuns()).toBe(1);
  });

  it("refuses an actions-shaped live response when text mode was requested", async () => {
    const host = await setup();
    await connect(host);
    host.setBrowserReply({
      kind: "actions",
      text: "Unexpected actions",
      actions: [{ id: "disallowed", kind: "read", path: "README.md" }],
    });
    expect(
      await host.harness.callRpc("exchange", {
        threadId,
        turnKey,
        text: "text only",
        replyMode: "text",
      }),
    ).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("text-only"),
    });
    expect(host.browserRuns()).toBe(1);
  });

  it("refuses an actions-shaped persisted text receipt without replay or rewrite", async () => {
    const host = await setup();
    await connect(host);
    const input = {
      threadId,
      turnKey,
      text: "cached text only",
      replyMode: "text",
    };
    await host.harness.callRpc("exchange", input);
    const key =
      "exchanges/" +
      encodeURIComponent(threadId) +
      "/" +
      turnKey +
      "/" +
      createHash("sha256").update(input.text).digest("hex");
    const stored = z
      .record(z.string(), z.unknown())
      .parse(await host.bb.storage.kv.get(key));
    const malformed = {
      ...stored,
      output: {
        status: "reply",
        reply: {
          kind: "actions",
          text: "Unexpected actions",
          actions: [
            { id: "cached_disallowed", kind: "read", path: "README.md" },
          ],
        },
      },
    };
    await host.bb.storage.kv.set(key, malformed);
    expect(await host.harness.callRpc("exchange", input)).toMatchObject({
      status: "blocked",
    });
    expect(await host.bb.storage.kv.get(key)).toEqual(malformed);
    expect(host.browserRuns()).toBe(1);
  });

  it("never resubmits an uncertain text exchange, including after a mode change", async () => {
    const host = await setup();
    await connect(host);
    host.failBrowser();
    const input = {
      threadId,
      turnKey,
      text: "uncertain text",
      replyMode: "text",
    };
    const first = await host.harness.callRpc("exchange", input);
    expect(first).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("uncertain"),
    });
    expect(await host.harness.callRpc("exchange", input)).toEqual(first);
    expect(
      await host.harness.callRpc("exchange", {
        ...input,
        replyMode: "workspace",
      }),
    ).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("another reply mode"),
    });
    expect(host.browserRuns()).toBe(1);
  });
});

it("bounds UTF-8 text receipts independently of character count and never resubmits them", async () => {
  const host = await setup();
  await connect(host);
  host.setBrowserReply({ kind: "final", text: "я".repeat(100001) });
  const input = {
    threadId,
    turnKey,
    text: "bounded unicode",
    replyMode: "text",
  };
  const first = await host.harness.callRpc("exchange", input);
  expect(first).toMatchObject({
    status: "blocked",
    reason: expect.stringContaining("journal size limit"),
  });
  expect(await host.harness.callRpc("exchange", input)).toEqual(first);
  expect(host.browserRuns()).toBe(1);
});

describe("DeepSeek Web exchange browser session preflight", () => {
  const fixedNow = 1_700_000_000_000;
  const exchangeKey = (text: string) =>
    `exchanges/${encodeURIComponent(threadId)}/${turnKey}/${createHash("sha256").update(text).digest("hex")}`;

  it.each([
    { name: "ready", mode: "ready" as const, expectedStatus: "reply" as const },
    {
      name: "ready with unrelated local session omitting desktopTarget",
      mode: "ready-with-unrelated-local" as const,
      expectedStatus: "reply" as const,
    },
    {
      name: "stopped",
      mode: "stopped" as const,
      expectedStatus: "blocked" as const,
    },
    {
      name: "closed",
      mode: "closed" as const,
      expectedStatus: "blocked" as const,
    },
    {
      name: "expired",
      mode: "expired" as const,
      expectedStatus: "blocked" as const,
    },
    {
      name: "absent",
      mode: "absent" as const,
      expectedStatus: "blocked" as const,
    },
    {
      name: "wrongtarget",
      mode: "wrongtarget" as const,
      expectedStatus: "blocked" as const,
    },
    {
      name: "listfailure",
      mode: "listfailure" as const,
      expectedStatus: "blocked" as const,
    },
  ])(
    "handles new exchange preflight for $name",
    async ({ mode, expectedStatus }) => {
      vi.useFakeTimers();
      vi.setSystemTime(fixedNow);
      const host = await setup();
      await connect(host);
      const opened = host.browserSessions()[0];
      if (!opened) throw new Error("Expected opened browser session");

      if (mode === "ready-with-unrelated-local") {
        host.setBrowserList([
          {
            id: randomUUID(),
            threadId,
            hostId: "host-local",
            backend: "local",
            state: "ready",
            createdAt: fixedNow,
            expiresAt: fixedNow + 60_000,
          },
          opened,
        ]);
      } else if (mode === "stopped") {
        host.setBrowserList([{ ...opened, state: "stopped" }]);
      } else if (mode === "closed") {
        host.setBrowserList([{ ...opened, state: "closed" }]);
      } else if (mode === "expired") {
        vi.setSystemTime(opened.expiresAt + 1);
      } else if (mode === "absent") {
        host.setBrowserList([]);
      } else if (mode === "wrongtarget") {
        host.setBrowserList([
          {
            ...opened,
            desktopTarget: {
              hostId: opened.hostId,
              instanceId: "desktop-one",
              generation: "generation-one",
              tabId: "tab-other",
            },
          },
        ]);
      } else if (mode === "listfailure") {
        host.failBrowserList(true);
      }

      const text = `preflight-${mode}`;
      const result = await host.harness.callRpc("exchange", {
        threadId,
        turnKey,
        text,
        replyMode: "text",
      });

      expect(result).toMatchObject({ status: expectedStatus });
      if (expectedStatus === "blocked") {
        expect(result).toMatchObject({
          status: "blocked",
          reason: expect.stringMatching(/no message was sent/i),
        });
        expect(host.browserRuns()).toBe(0);
        expect(await host.bb.storage.kv.get(exchangeKey(text))).toBeUndefined();
      } else {
        expect(host.browserRuns()).toBe(1);
      }
    },
  );

  it("prioritizes an existing completed exchange receipt even when session metadata is expired or list fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);
    const host = await setup();
    await connect(host);
    const opened = host.browserSessions()[0];
    if (!opened) throw new Error("Expected opened browser session");

    const input = {
      threadId,
      turnKey,
      text: "cached-before-expiry",
      replyMode: "text" as const,
    };
    const first = await host.harness.callRpc("exchange", input);
    expect(first).toMatchObject({ status: "reply" });
    const savedBefore = await host.bb.storage.kv.get(exchangeKey(input.text));
    expect(host.browserRuns()).toBe(1);

    vi.setSystemTime(opened.expiresAt + 1);
    expect(await host.harness.callRpc("exchange", input)).toEqual(first);
    expect(host.browserRuns()).toBe(1);
    expect(await host.bb.storage.kv.get(exchangeKey(input.text))).toEqual(
      savedBefore,
    );

    host.failBrowserList(true);
    expect(await host.harness.callRpc("exchange", input)).toEqual(first);
    expect(host.browserRuns()).toBe(1);
    expect(await host.bb.storage.kv.get(exchangeKey(input.text))).toEqual(
      savedBefore,
    );
  });

  it("prioritizes an existing uncertain exchange receipt even when session metadata is expired or list fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);
    const host = await setup();
    await connect(host);
    const opened = host.browserSessions()[0];
    if (!opened) throw new Error("Expected opened browser session");

    host.failBrowser();
    const input = {
      threadId,
      turnKey,
      text: "uncertain-before-expiry",
      replyMode: "text" as const,
    };
    const first = await host.harness.callRpc("exchange", input);
    expect(first).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("uncertain"),
    });
    const savedBefore = await host.bb.storage.kv.get(exchangeKey(input.text));
    expect(host.browserRuns()).toBe(1);

    vi.setSystemTime(opened.expiresAt + 1);
    expect(await host.harness.callRpc("exchange", input)).toEqual(first);
    expect(host.browserRuns()).toBe(1);
    expect(await host.bb.storage.kv.get(exchangeKey(input.text))).toEqual(
      savedBefore,
    );

    host.failBrowserList(true);
    expect(await host.harness.callRpc("exchange", input)).toEqual(first);
    expect(host.browserRuns()).toBe(1);
    expect(await host.bb.storage.kv.get(exchangeKey(input.text))).toEqual(
      savedBefore,
    );
  });
});
describe("connected WEB provider delivery", () => {
  async function beginBridge(bridge: ReturnType<typeof createBridgeHarness>) {
    const options = {
      model: "website-current",
      reasoningLevel: "medium",
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
      instructions: "Follow explicit project rules.",
      sessionOptions: { "workspace-actions": false },
    };
    const start = randomUUID();
    bridge.sendRequest(start, "thread/start", {
      threadId,
      cwd: "/workspace",
      instructionMode: "append",
      options,
      dynamicTools: [
        {
          name: "web_exchange",
          description: "exchange",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    const response = await bridge.waitForResponse(start);
    expect(response.error).toBeUndefined();
    const identity = z
      .object({ providerThreadId: z.string() })
      .parse(response.result);
    const turn = randomUUID();
    bridge.sendRequest(turn, "turn/start", {
      threadId,
      ...identity,
      options,
      clientRequestId: "creq_23456789ab",
      input: [
        { type: "text", text: "Return a long formatted answer.", mentions: [] },
      ],
    });
    expect((await bridge.waitForResponse(turn)).error).toBeUndefined();
    const call = z
      .object({
        id: z.string(),
        params: z.object({
          tool: z.string(),
          arguments: z.record(z.string(), z.unknown()),
        }),
      })
      .parse(bridge.messages.find((x) => x.method === "item/tool/call"));
    return { ...identity, call };
  }
  function answer(id: string, content: string) {
    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: {
          success: true,
          contentItems: [{ type: "inputText", text: content }],
        },
      }),
    );
  }
  function deltas(bridge: ReturnType<typeof createBridgeHarness>) {
    return bridge.messages
      .filter((x) => x.method === "thread/delta")
      .flatMap((x) => {
        const parsed = z
          .object({
            threadId: z.literal(threadId),
            deltas: z.array(z.object({ kind: z.string() }).passthrough()),
          })
          .parse(x.params);
        return parsed.deltas;
      });
  }
  it("uses the bridge's exact turn identity through tool/service/journal and delivers one formatted answer only to its origin", async () => {
    const host = await setup();
    await connect(host);
    const text =
      "# Result\n\n" +
      "Paragraph. ".repeat(6000) +
      "\n\n```ts\n  const value = 1;\n    value++;\n```";
    host.setBrowserReply({ kind: "final", text });
    const bridge = createBridgeHarness(handleLine);
    let providerThreadId: string | undefined;
    try {
      const started = await beginBridge(bridge);
      providerThreadId = started.providerThreadId;
      const { call } = started;
      expect(call.params.arguments).toMatchObject({
        replyMode: "text",
        text: "Return a long formatted answer.",
      });
      const result = z
        .string()
        .parse(
          await host.harness.callAgentTool(
            call.params.tool,
            call.params.arguments,
            { threadId, projectId: "project-test" },
          ),
        );
      answer(call.id, result);
      expect(
        deltas(bridge).filter((d) => d.kind === "item.textClose"),
      ).toMatchObject([{ text }]);
      expect(
        deltas(bridge).filter((d) => d.kind === "turn.boundary"),
      ).toMatchObject([{ status: "completed" }]);
      const count = bridge.messages.length;
      answer(call.id, result);
      expect(bridge.messages).toHaveLength(count);
      const replay = await host.harness.callRpc("exchange", {
        threadId,
        ...call.params.arguments,
      });
      expect(JSON.parse(result)).toEqual(replay);
      expect(host.browserRuns()).toBe(1);
      expect(host.browserScripts()[0]).not.toContain(
        "Follow explicit project rules.",
      );
      expect(host.browserScripts()[0]).toContain(
        "Return a long formatted answer.",
      );
    } finally {
      if (providerThreadId) {
        const id = randomUUID();
        bridge.sendRequest(id, "thread/stop", {
          threadId,
          providerThreadId,
          intent: "release",
          activeTurnId: null,
        });
        await bridge.waitForResponse(id);
      }
      bridge.restore();
    }
  });
  it("awaits exact browser cancellation and ignores the prior tool reply after Stop", async () => {
    const host = await setup();
    await connect(host);
    let finish!: (value: unknown) => void;
    let entered = false,
      stops = 0;
    host.harness.sdk.stub(
      "plugins.callRpc",
      async (input: {
        method: string;
        pluginId: string;
        input: unknown;
        signal?: AbortSignal;
      }) => {
        if (input.pluginId === "provider-deepseek-web")
          return host.harness.callRpc(input.method, input.input, {
            signal: input.signal,
          });
        if (input.method === "list") return host.browserSessions();
        if (input.method === "run") {
          entered = true;
          return new Promise((resolve) => (finish = resolve));
        }
        if (input.method === "stop") {
          stops++;
          return { state: "stopped" };
        }
        throw Error("Unexpected browser operation");
      },
    );
    const bridge = createBridgeHarness(handleLine);
    const controller = new AbortController();
    let providerThreadId: string | undefined;
    try {
      const started = await beginBridge(bridge);
      providerThreadId = started.providerThreadId;
      const pending = host.harness.callAgentTool(
        started.call.params.tool,
        started.call.params.arguments,
        { threadId, projectId: "project-test", signal: controller.signal },
      );
      await vi.waitFor(() => expect(entered).toBe(true));
      const stop = randomUUID();
      bridge.sendRequest(stop, "thread/stop", {
        threadId,
        providerThreadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      expect((await bridge.waitForResponse(stop)).error).toBeUndefined();
      controller.abort();
      await vi.waitFor(() => expect(stops).toBe(1));
      finish({
        exitCode: 0,
        text: JSON.stringify({
          status: "reply",
          reply: { kind: "final", text: "LATE PRIVATE ANSWER" },
          conversationUrl: "https://chat.deepseek.com/a/chat/s/preserved",
        }),
      });
      const receipt = z.string().parse(await pending);
      expect(JSON.parse(receipt)).toMatchObject({
        status: "blocked",
        diagnostic: { code: "cancelled", automaticRetry: false },
      });
      const count = bridge.messages.length;
      answer(started.call.id, receipt);
      expect(bridge.messages).toHaveLength(count);
      expect(deltas(bridge).filter((d) => d.kind === "item.textClose")).toEqual(
        [],
      );
      expect(
        deltas(bridge).filter((d) => d.kind === "turn.boundary"),
      ).toMatchObject([{ status: "interrupted" }]);
      expect(
        await host.harness.callRpc("exchange", {
          threadId,
          ...started.call.params.arguments,
        }),
      ).toMatchObject({ status: "blocked" });
      expect(stops).toBe(1);
    } finally {
      controller.abort();
      if (providerThreadId) {
        const id = randomUUID();
        bridge.sendRequest(id, "thread/stop", {
          threadId,
          providerThreadId,
          intent: "release",
          activeTurnId: null,
        });
        await bridge.waitForResponse(id);
      }
      bridge.restore();
    }
  });
});
describe("WEB terminal delivery fences", () => {
  it("withholds and replaces a reply if logout changes the private session during the receipt write", async () => {
    const host = await setup();
    await connect(host);
    const set = host.bb.storage.kv.set.bind(host.bb.storage.kv);
    const spy = vi
      .spyOn(host.bb.storage.kv, "set")
      .mockImplementation(async (key, value) => {
        await set(key, value);
        if (
          key.startsWith("exchanges/") &&
          z
            .object({
              state: z.literal("completed"),
              output: z.object({ status: z.literal("reply") }),
            })
            .safeParse(value).success
        )
          host.harness.sdk.stub(
            "experimental_webConnections.list",
            async () => ({ profiles: [] }),
          );
      });
    try {
      const input = { threadId, turnKey, text: "logout during receipt write" };
      expect(await host.harness.callRpc("exchange", input)).toMatchObject({
        status: "blocked",
      });
      const journal = await host.bb.storage.kv.get(
        `exchanges/${encodeURIComponent(threadId)}/${turnKey}/${createHash("sha256").update(input.text).digest("hex")}`,
      );
      expect(JSON.stringify(journal)).not.toContain("Web result");
      expect(host.browserRuns()).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
  it("replaces a reply receipt with a cancellation tombstone when Stop arrives during the final journal write", async () => {
    const host = await setup();
    await connect(host);
    const controller = new AbortController();
    const set = host.bb.storage.kv.set.bind(host.bb.storage.kv);
    const spy = vi
      .spyOn(host.bb.storage.kv, "set")
      .mockImplementation(async (key, value) => {
        await set(key, value);
        if (
          key.startsWith("exchanges/") &&
          z
            .object({
              state: z.literal("completed"),
              output: z.object({ status: z.literal("reply") }),
            })
            .safeParse(value).success
        )
          controller.abort();
      });
    try {
      const input = { threadId, turnKey, text: "stop during receipt write" };
      const result = await host.harness.callRpc("exchange", input, {
        signal: controller.signal,
      });
      expect(result).toMatchObject({
        status: "blocked",
        diagnostic: { code: "cancelled" },
      });
      expect(await host.harness.callRpc("exchange", input)).toEqual(result);
      const journal = await host.bb.storage.kv.get(
        `exchanges/${encodeURIComponent(threadId)}/${turnKey}/${createHash("sha256").update(input.text).digest("hex")}`,
      );
      expect(JSON.stringify(journal)).not.toContain("Web result");
      expect(host.browserRuns()).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
  it("does not submit when the private generation becomes unavailable during browser preflight", async () => {
    const host = await setup();
    await connect(host);
    host.harness.sdk.stub(
      "plugins.callRpc",
      async (input: { method: string }) => {
        if (input.method === "list") {
          host.harness.sdk.stub(
            "experimental_webConnections.list",
            async () => ({ profiles: [] }),
          );
          return host.browserSessions();
        }
        throw Error("No browser run allowed");
      },
    );
    const output = await host.harness.callRpc("exchange", {
      threadId,
      turnKey,
      text: "do not send stale private profile",
    });
    expect(output).toMatchObject({
      status: "blocked",
      reason: expect.stringMatching(/No message was sent/),
    });
    expect(host.browserRuns()).toBe(0);
  });
  it("does not journal or return a reply when Stop arrives during the final private-profile lookup", async () => {
    const host = await setup();
    await connect(host);
    const snapshot = await host.bb.sdk.experimental_webConnections.list({
      hostId: frozenTarget.hostId,
    });
    let checkingReply = false;
    let resume!: () => void;
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    host.harness.sdk.stub("experimental_webConnections.list", async () => {
      if (host.browserRuns() === 1 && !checkingReply) {
        checkingReply = true;
        await pending;
      }
      return snapshot;
    });
    const abort = new AbortController();
    const input = {
      threadId,
      turnKey,
      text: "stop during final identity lookup",
    };
    const result = host.harness.callRpc("exchange", input, {
      signal: abort.signal,
    });
    await vi.waitFor(() => expect(checkingReply).toBe(true));
    abort.abort();
    resume();
    const output = await result;
    expect(output).toMatchObject({ status: "blocked" });
    expect(JSON.stringify(output)).not.toContain("Web result");
    const journal = await host.bb.storage.kv.get(
      `exchanges/${encodeURIComponent(threadId)}/${turnKey}/${createHash("sha256").update(input.text).digest("hex")}`,
    );
    expect(JSON.stringify(journal)).not.toContain("Web result");
    expect(await host.harness.callRpc("exchange", input)).toMatchObject({
      status: "blocked",
    });
    expect(host.browserRuns()).toBe(1);
  });
  it("does not expose raw browser errors in exchange diagnostics or its stored receipt", async () => {
    const host = await setup();
    await connect(host);
    host.harness.sdk.stub(
      "plugins.callRpc",
      async (input: { method: string }) => {
        if (input.method === "list") return host.browserSessions();
        throw Error(
          "Cookie: secret-cookie; Authorization: Bearer secret-token /Users/private/account",
        );
      },
    );
    const input = { threadId, turnKey, text: "private error" };
    const output = await host.harness.callRpc("exchange", input);
    expect(output).toMatchObject({
      status: "blocked",
      reason: expect.stringMatching(/uncertain/),
    });
    expect(JSON.stringify(output)).not.toMatch(
      /secret-cookie|secret-token|Users\/private/,
    );
  });
});
describe("private WEB profile fencing", () => {
  it("withholds a stored receipt after the native profile generation changes", async () => {
    const host = await setup();
    await connect(host);
    const input = {
      threadId,
      turnKey,
      text: "private receipt",
      replyMode: "text",
    };
    await host.harness.callRpc("exchange", input);
    const count = host.browserRuns();
    host.harness.sdk.stub("experimental_webConnections.list", async () => ({
      profiles: [
        {
          id: profileId,
          hostId: "host-workspace",
          providerId: "deepseek-web",
          label: "Account A",
          revision: 2,
          storageGeneration: profileRef.storageGeneration,
          sessionGeneration: 2,
          sessionId: randomUUID(),
          state: "unverified",
          target: null,
          expiresAt: null,
          pendingStorageGeneration: null,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    }));
    expect(await host.harness.callRpc("exchange", input)).toMatchObject({
      status: "blocked",
      reason: expect.stringMatching(/private WEB profile/i),
    });
    expect(host.browserRuns()).toBe(count);
    await expect(connect(host)).rejects.toThrow(
      /another private profile|session generation/,
    );
  });
  it("does not deliver a late response from the prior profile generation", async () => {
    const host = await setup();
    await connect(host);
    let deliver!: (value: unknown) => void;
    const response = new Promise((resolve) => (deliver = resolve));
    const entered = vi.fn();
    host.harness.sdk.stub(
      "plugins.callRpc",
      async (input: { method: string }) => {
        if (input.method === "list") return host.browserSessions();
        if (input.method === "run") {
          entered();
          return response;
        }
        throw Error("Unexpected request");
      },
    );
    const result = host.harness.callRpc("exchange", {
      threadId,
      turnKey,
      text: "late private reply",
    });
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    host.harness.sdk.stub("experimental_webConnections.list", async () => ({
      profiles: [],
    }));
    deliver({
      exitCode: 0,
      text: JSON.stringify({
        status: "reply",
        reply: { kind: "final", text: "old private output" },
        conversationUrl: "https://chat.deepseek.com/a/chat/s/exact",
      }),
    });
    expect(await result).toMatchObject({
      status: "blocked",
      reason: expect.stringMatching(/private WEB profile/),
    });
  });
});

describe("shared WEB provider routing", () => {
  it.each([
    ["kimi-web", "https://www.kimi.com", "/chat/one"],
    ["qwen-web", "https://chat.qwen.ai", "/c/one"],
    ["claude-web", "https://claude.ai/new", "/chat/one"],
  ])(
    "pins %s to the matching private profile and conversation",
    async (id, start, path) => {
      const h = await setup();
      h.setProvider(id);
      expect(await h.harness.callRpc("profiles", { threadId })).toEqual([]);
      await expect(connect(h)).rejects.toThrow(/profile/);
      const url = new URL(path, start).href;
      h.useWebsite(id, url);
      expect(await h.harness.callRpc("website", { threadId })).toBe(id);
      expect(await connect(h)).toMatchObject({
        providerId: id,
        profile: { profileId },
      });
      expect(
        h.harness.sdk.callsTo("experimental_desktopBrowsers.createTab"),
      ).toMatchObject([[{ url: start, webProfileId: profileId }]]);
      const input = { threadId, turnKey, text: "test" };
      expect(await h.harness.callRpc("exchange", input)).toMatchObject({
        status: "blocked",
      });
      expect(h.browserRuns()).toBe(0);
      expect(
        await h.harness.callRpc("exchange", { ...input, replyMode: "text" }),
      ).toMatchObject({ status: "reply" });
      expect(h.browserScripts()[0]).toContain(new URL(start).origin);
      h.setProvider("deepseek-web");
      expect(
        await h.harness.callRpc("exchange", { ...input, replyMode: "text" }),
      ).toMatchObject({ status: "blocked" });
      expect(h.browserRuns()).toBe(1);
    },
  );
  it("rejects a reply from another website", async () => {
    const h = await setup();
    h.useWebsite("kimi-web", "https://chat.qwen.ai/c/wrong");
    await connect(h);
    expect(
      await h.harness.callRpc("exchange", {
        threadId,
        turnKey,
        text: "test",
        replyMode: "text",
      }),
    ).toMatchObject({ status: "blocked" });
  });
});
