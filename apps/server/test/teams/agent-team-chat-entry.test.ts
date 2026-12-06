import { describe, expect, it } from "vitest";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import { eq } from "drizzle-orm";
import {
  agentTeamChatIntents,
  agentTeamChatLaunches,
  events,
  getThread,
  projectAgentTeamBindings,
  queuedThreadMessages,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  threadMessageMutations,
  threadTurnRequests,
  threads,
} from "@bb/db";
import { agentTeamDefinitionSchema } from "@bb/domain";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { textInput } from "../helpers/prompt-input.js";

function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  const definition = agentTeamDefinitionSchema.parse({
    id: "ordinary-chat-team",
    projectId: data.thread.projectId,
    name: "Ordinary chat team",
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Frozen team rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 3, maxDepth: 0 },
    roles: [
      {
        id: "lead",
        name: "Lead",
        kind: "orchestrator",
        providerId: "codex",
        model: "configured-team-model",
        reasoningLevel: "high",
        permissionMode: "accept-edits",
        accountBindingId: null,
        instructions: {
          systemPrompt: "Frozen system prompt",
          rules: "",
          revision: 0,
        },
        delegation: {
          enabled: false,
          allowedRoleIds: [],
          maxChildren: 0,
          maxConcurrentChildren: 0,
        },
      },
    ],
    edges: [],
  });
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  const sdk = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (input, init) => harness.app.fetch(new Request(input, init)),
    }),
  });
  return { ...data, definition, sdk };
}

describe("ordinary project chat routes to its attached team", () => {
  it("captures a scheduled SDK send once before mutable defaults and returns the same queue on retry", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const request = {
        threadId: data.thread.id,
        input: textInput("Ordinary project objective"),
        mode: "auto" as const,
        sendAt: Date.now() + 3_600_000,
        clientLanguage: "ru" as const,
      };
      const first = await data.sdk.threads.send(request);
      expect(first.delivery).toBe("queued");
      if (first.delivery !== "queued") throw new Error("Expected queue");
      const [intent] = harness.db.select().from(agentTeamChatIntents).all();
      expect(intent).toMatchObject({
        sourceInput: request.input,
        preparationState: "prepared",
        snapshot: data.definition,
        originHostId: data.host.id,
      });
      expect(intent?.executionInput).toEqual(request.input);
      harness.db.delete(projectAgentTeamBindings).run();
      harness.db
        .update(threads)
        .set({ modelOverride: "changed-native-default" })
        .where(eq(threads.id, data.thread.id))
        .run();
      const retry = await data.sdk.threads.send(request);
      expect(retry).toEqual(first);
      expect(harness.db.select().from(agentTeamChatIntents).all()).toHaveLength(
        1,
      );
      expect(
        harness.db.select().from(threadMessageMutations).all(),
      ).toHaveLength(1);
      expect(harness.db.select().from(queuedThreadMessages).all()).toHaveLength(
        1,
      );
      expect(harness.db.select().from(agentTeamChatLaunches).all()).toEqual([]);
      expect(harness.db.select().from(threadTurnRequests).all()).toEqual([]);
      expect(
        harness.db
          .select()
          .from(events)
          .all()
          .filter((event) => event.type === "client/turn/requested"),
      ).toEqual([]);
      expect(getThread(harness.db, data.thread.id)?.status).toBe("idle");
    });
  });

  it("rejects a changed raw body under the same identity without replacing the accepted snapshot", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const request = {
        threadId: data.thread.id,
        clientMutationId: "scheduled-mutation",
        clientMessageId: "scheduled-message",
        input: textInput("Original"),
        mode: "auto" as const,
        sendAt: Date.now() + 3_600_000,
      };
      await data.sdk.threads.send(request);
      const updated = agentTeamDefinitionSchema.parse({
        ...data.definition,
        revision: 2,
        instructions: { rules: "Changed after capture", revision: 1 },
      });
      saveAgentTeamDefinition(harness.db, {
        definition: updated,
        expectedRevision: 1,
      });
      await expect(
        data.sdk.threads.send({ ...request, input: textInput("Changed") }),
      ).rejects.toMatchObject({ status: 409 });
      expect(harness.db.select().from(agentTeamChatIntents).all()).toHaveLength(
        1,
      );
      expect(
        harness.db.select().from(agentTeamChatIntents).get()?.snapshot,
      ).toEqual(data.definition);
    });
  });

  it("validates paired identities at the HTTP boundary and requires them for a fresh team send", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const post = (body: object) =>
        harness.app.request("/api/v1/threads/" + data.thread.id + "/send", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      expect(
        (
          await post({
            input: textInput("Missing pair"),
            mode: "auto",
            clientMessageId: "partial",
          })
        ).status,
      ).toBe(400);
      expect(
        (await post({ input: textInput("Missing identity"), mode: "auto" }))
          .status,
      ).toBe(400);
      expect(harness.db.select().from(agentTeamChatIntents).all()).toEqual([]);
      expect(harness.db.select().from(threadMessageMutations).all()).toEqual(
        [],
      );
    });
  });

  it("refuses private source and unsupported native compact before accepting team work", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      await expect(
        data.sdk.threads.send({
          threadId: data.thread.id,
          input: [
            {
              type: "text",
              text: "Private",
              mentions: [],
              visibility: "agent-only",
            },
          ],
          mode: "auto",
        }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        data.sdk.threads.send({
          threadId: data.thread.id,
          input: textInput("Compact then objective"),
          mode: "auto",
          compactFirst: true,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(harness.db.select().from(agentTeamChatIntents).all()).toEqual([]);
      expect(harness.db.select().from(threadMessageMutations).all()).toEqual(
        [],
      );
      expect(harness.db.select().from(threadTurnRequests).all()).toEqual([]);
    });
  });
});
