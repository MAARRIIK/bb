import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/browser";
import { jsonValueSchema, webProfileNativeResultSchema } from "@bb/domain";
import { startTestServer } from "./helpers/test-app.js";
import { seedThreadFixture } from "./helpers/seed.js";
import { registerHostRpcResponder } from "./helpers/host-rpc.js";
it.each([
  ["deepseek-web", "https://chat.deepseek.com/a/chat/s/controlled"],
  ["claude-web", "https://claude.ai/chat/controlled"],
  ["qwen-web", "https://chat.qwen.ai/c/controlled"],
  ["kimi-web", "https://www.kimi.com/chat/controlled"],
] as const)(
  "keeps the same private %s receipt across HTTP SDK, CLI and plugin reload, then fences local logout",
  async (providerId, conversationUrl) => {
    const server = await startTestServer();
    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const fixture = seedThreadFixture(server, {
        thread: { providerId },
      });
      const target = {
        hostId: fixture.host.id,
        instanceId: "controlled-window",
        generation: "current-native",
      };
      registerHostRpcResponder(server, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle: ({ command: c }) => {
          if (c.type === "desktop.browser.list_instances")
            return {
              ok: true,
              result: {
                instances: [
                  {
                    instanceId: target.instanceId,
                    generation: target.generation,
                    label: "Controlled native",
                  },
                ],
              },
            };
          if (c.type === "desktop.browser.web_profile")
            return {
              ok: true,
              result: webProfileNativeResultSchema.parse({
                profileId: c.profileId,
                storageGeneration:
                  c.operation === "logout"
                    ? c.nextStorageGeneration
                    : c.storageGeneration,
                sessionId: c.sessionId,
                sessionGeneration: c.sessionGeneration,
                state: (
                  {
                    login: "manual-login",
                    finish: "unverified",
                    status: "unverified",
                    cancel: "cancelled",
                    logout: "signed-out",
                  } as const
                )[c.operation],
                authentication: "unverified",
                windowOpen: c.operation === "login",
                expiresAt: c.operation === "login" ? c.expiresAt : null,
              }),
            };
          if (c.type === "desktop.browser.create_tab")
            return {
              ok: true,
              result: {
                tab: {
                  tabId: c.tabId,
                  threadId: c.threadId,
                  url: c.url,
                  title: "Controlled private",
                  presentation: c.presentation,
                  control: null,
                },
              },
            };
          throw Error("Unexpected controlled host command " + c.type);
        },
      });
      const browser = await server.pluginService.install(
        "builtin:browser-automation",
        { kind: "root" },
      );
      expect(browser.status, browser.statusDetail ?? "").toBe("running");
      let session: Record<string, unknown> | null = null,
        runs = 0;
      const responseText =
        "Persisted private answer\n\n" +
        "long text ".repeat(3000) +
        "\n  indented code\n";
      const methods = defineRpcContract({
        open: {
          input: z.object({
            threadId: z.string(),
            selection: z.object({
              hostId: z.string(),
              instanceId: z.string(),
              expectedGeneration: z.string(),
              tabId: z.string(),
            }),
          }),
          output: jsonValueSchema,
        },
        list: {
          input: z.object({ threadId: z.string() }),
          output: jsonValueSchema,
        },
        run: {
          input: z.object({
            threadId: z.string(),
            sessionId: z.string(),
            script: z.string(),
            timeoutMs: z.number(),
          }),
          output: jsonValueSchema,
        },
        close: {
          input: z.object({ threadId: z.string(), sessionId: z.string() }),
          output: jsonValueSchema,
        },
      });
      const controlledHandlers = {
        open: (raw: unknown) => {
          const input = methods.open.input.parse(raw);
          session = {
            id: randomUUID(),
            threadId: input.threadId,
            hostId: input.selection.hostId,
            backend: "desktop",
            state: "ready",
            createdAt: Date.now(),
            expiresAt: Date.now() + 60000,
            desktopTarget: {
              hostId: input.selection.hostId,
              instanceId: input.selection.instanceId,
              generation: input.selection.expectedGeneration,
              tabId: input.selection.tabId,
            },
          };
          return jsonValueSchema.parse(session);
        },
        list: () => jsonValueSchema.parse(session ? [session] : []),
        run: (raw: unknown) => {
          const input = methods.run.input.parse(raw);
          expect(input.threadId).toBe(fixture.thread.id);
          expect(input.sessionId).toBe(session?.id);
          expect(input.script).toContain(new URL(conversationUrl).origin);
          runs++;
          return {
            exitCode: 0,
            text: JSON.stringify({
              status: "reply",
              reply: { kind: "final", text: responseText },
              conversationUrl,
            }),
          };
        },
        close: () => ({ state: "closed" }),
      };
      const handlers = new Map(Object.entries(controlledHandlers));
      const contracts = new Map(Object.entries(methods));
      const lookup = server.pluginService.getRpcHandler.bind(
        server.pluginService,
      );
      vi.spyOn(server.pluginService, "getRpcHandler").mockImplementation(
        (id, method) => {
          const live = lookup(id, method),
            handler = handlers.get(method),
            contract = contracts.get(method);
          if (
            id === "browser-automation" &&
            live.outcome === "found" &&
            handler &&
            contract
          )
            return {
              ...live,
              value: {
                ...live.value,
                inputSchema: contract.input,
                outputSchema: contract.output,
                handler,
              },
            };
          return live;
        },
      );
      const provider = await server.pluginService.install(
        "builtin:provider-deepseek-web",
        { kind: "root" },
      );
      expect(provider.status, provider.statusDetail ?? "").toBe("running");
      const sdk = createBbSdk({
        transport: createHttpTransport({
          baseUrl: server.baseUrl,
          runtime: "node",
        }),
      });
      const catalog = await sdk.experimental_webConnections.catalog();
      expect(
        catalog.providers.filter((p) => p.route === "experimental"),
      ).toHaveLength(4);
      expect(catalog.providers.find((p) => p.id === providerId)).toMatchObject({
        route: "experimental",
        adapter: "provider-deepseek-web",
      });
      const created = await sdk.experimental_webConnections.create({
        hostId: target.hostId,
        providerId,
        label: "Controlled private",
      });
      const login = await sdk.experimental_webConnections.action({
        profileId: created.id,
        expectedRevision: created.revision,
        operation: "login",
        target,
      });
      const ready = await sdk.experimental_webConnections.action({
        profileId: login.id,
        expectedRevision: login.revision,
        operation: "finish",
        target: null,
      });
      const rpc = (method: string, input: unknown) =>
        sdk.plugins.callRpc({
          pluginId: "provider-deepseek-web",
          method,
          input: jsonValueSchema.parse(input),
          outputSchema: jsonValueSchema,
        });

      const turnKey = randomUUID(),
        text = "one common client exchange",
        input = {
          threadId: fixture.thread.id,
          turnKey,
          text,
          replyMode: "text",
        };
      const waiting = rpc("exchange", { ...input, offerConnection: true });
      const threadId = fixture.thread.id;
      const interaction = await vi.waitFor(
        async () => {
          const [request] = await sdk.threads.interactions.list({ threadId });
          if (!request) throw new Error("Missing browser setup");
          return request;
        },
        { timeout: 3000 },
      );
      expect(runs).toBe(0);
      const { routeBindingId } = z
        .object({ routeBindingId: z.uuid() })
        .parse(await rpc("connect", { threadId, target, profileId: ready.id }));
      await sdk.threads.interactions.respond({
        threadId,
        interactionId: interaction.id,
        value: { routeBindingId },
      });
      const first = await waiting;
      expect(first).toEqual({
        status: "reply",
        reply: { kind: "final", text: responseText },
      });
      const cli = await fetch(
        server.baseUrl + "/api/v1/plugins/provider-deepseek-web/cli",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            argv: [
              "exchange",
              "--thread",
              fixture.thread.id,
              "--turn",
              turnKey,
              "--text",
              text,
              "--format",
              "text",
            ],
          }),
        },
      );
      expect(cli.status).toBe(200);
      const cliResult = z
        .object({
          exitCode: z.number(),
          stdout: z.string(),
          stderr: z.string().optional(),
        })
        .parse(await cli.json());
      expect(cliResult.exitCode, cliResult.stderr ?? cliResult.stdout).toBe(0);
      expect(JSON.parse(cliResult.stdout)).toEqual(first);
      await server.pluginService.reload("provider-deepseek-web");
      expect(await rpc("exchange", input)).toEqual(first);
      expect(runs).toBe(1);
      await sdk.experimental_webConnections.action({
        profileId: ready.id,
        expectedRevision: ready.revision,
        operation: "logout",
        target: null,
      });
      expect(await rpc("exchange", input)).toMatchObject({
        status: "blocked",
        reason: expect.stringMatching(/private WEB profile/i),
      });
      expect(runs).toBe(1);
    } finally {
      vi.restoreAllMocks();
      await server.close();
    }
  },
  60000,
);
