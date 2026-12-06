import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  acceptAgentTeamRequestInTransaction,
  getAgentTeamExecutionByTask,
  getAgentTeamRequest,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
} from "@bb/db";
import { agentTeamDefinitionSchema, type PromptInput } from "@bb/domain";
import { appendPluginMentionContext } from "../../src/services/threads/thread-send.js";
import { startAgentTeamRequest } from "../../src/services/teams/agent-team-launch.js";
import { sendNextQueuedMessageIfPresent } from "../../src/services/threads/queued-messages.js";
import {
  listQueuedThreadCommands,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { seedPrimaryHost } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const PLUGIN_ID = "team-input-normalization";
const SOURCE_TEXT = "Review @ISS-42";
const PRIVATE_CONTEXT = "PRIVATE_TEAM_CONTEXT_ISS-42_RESOLVE_1";
const PLUGIN_SOURCE = `
import type { BbPluginApi } from "@get-bb/plugin-sdk";
export default function plugin(bb: BbPluginApi) {
  let resolveCalls = 0;
  bb.ui.registerMentionProvider({
    id: "issues",
    label: "Local test issues",
    async search() {
      return [{ id: "ISS-42", title: "ISS-42" }];
    },
    async resolve(itemId) {
      resolveCalls += 1;
      return { context: "PRIVATE_TEAM_CONTEXT_" + itemId + "_RESOLVE_" + resolveCalls };
    },
  });
  bb.http.route("GET", "/count", context => context.json({ resolveCalls }));
}
`;

async function installMentionFixture(harness: TestAppHarness): Promise<void> {
  const root = join(
    harness.config.dataDir,
    "fixtures",
    "bb-plugin-" + PLUGIN_ID,
  );
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "bb-plugin-" + PLUGIN_ID,
      version: "0.1.0",
      bb: {
        name: "Team input normalization fixture",
        description: "Local mention context for managed launch tests",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(root, "server.ts"), PLUGIN_SOURCE);
  const installed = await harness.pluginService.installPath(root);
  expect(installed.statusDetail).toBeNull();
  expect(installed.status).toBe("running");
}

async function resolveCalls(harness: TestAppHarness): Promise<number> {
  const response = await harness.app.request(
    `/api/v1/plugins/${PLUGIN_ID}/http/count`,
  );
  expect(response.status).toBe(200);
  return z
    .object({ resolveCalls: z.number().int().nonnegative() })
    .parse(await response.json()).resolveCalls;
}

function sourceInput(): PromptInput[] {
  return [
    {
      type: "text",
      text: SOURCE_TEXT,
      mentions: [
        {
          start: 7,
          end: 14,
          resource: {
            kind: "plugin",
            pluginId: PLUGIN_ID,
            itemId: "issues:ISS-42",
            label: "ISS-42",
          },
        },
      ],
    },
  ];
}

function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  seedPrimaryHost(harness.deps, data.host.id);
  const definition = agentTeamDefinitionSchema.parse({
    id: "input-normalization-team",
    name: "Input normalization team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "TEAM_RULE", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 1, maxDepth: 0 },
    roles: [
      {
        id: "lead",
        name: "Lead",
        kind: "orchestrator",
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        accountBindingId: null,
        instructions: {
          systemPrompt: "LEAD_PROMPT",
          rules: "LEAD_RULE",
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
  return data;
}

describe("agent team frozen input normalization", () => {
  it("resolves private mention context once and reuses the accepted payload through launch and replay", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      await installMentionFixture(harness);
      const originalSource = sourceInput();
      const sourceBeforeResolution = structuredClone(originalSource);
      const { input: executionInput } = await appendPluginMentionContext({
        input: originalSource,
      });
      expect(originalSource).toEqual(sourceBeforeResolution);
      expect(
        executionInput.filter((item) => item.visibility !== "agent-only"),
      ).toEqual(originalSource);
      expect(
        executionInput.filter((item) => item.visibility === "agent-only"),
      ).toEqual([
        {
          type: "text",
          text: expect.stringContaining(PRIVATE_CONTEXT),
          mentions: [],
          visibility: "agent-only",
        },
      ]);
      expect(await resolveCalls(harness)).toBe(1);
      const args = {
        projectId: data.thread.projectId,
        originThreadId: data.thread.id,
        originRequestId: "normalization-request",
        idempotencyKey: "normalization-key",
        input: originalSource,
        permissionCeiling: "accept-edits" as const,
      };
      const accepted = harness.db.transaction(
        (tx) =>
          acceptAgentTeamRequestInTransaction(tx, { ...args, executionInput }),
        { behavior: "immediate" },
      );
      expect(
        getAgentTeamRequest(harness.db, accepted.request.id)?.input,
      ).toEqual(executionInput);
      expect(
        getAgentTeamRequest(harness.db, accepted.request.id)?.sourceInput,
      ).toEqual(originalSource);
      const launched = await startAgentTeamRequest(harness.deps, args).then(
        (result) => ({ result, error: null }),
        (error: unknown) => ({
          result: null,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      expect
        .soft(launched.error, launched.error ?? "expected launch success")
        .toBeNull();
      expect.soft(await resolveCalls(harness)).toBe(1);
      if (launched.result === null) return;
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: launched.result.threadId,
      });
      const native = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" &&
          command.threadId === launched.result?.threadId,
      );
      if (native.command.type !== "thread.start")
        throw new Error("Expected thread.start");
      expect(native.command.input).toEqual(executionInput);
      expect(
        native.command.input.filter((item) => item.visibility === "agent-only"),
      ).toHaveLength(1);
      expect(
        native.command.input.filter((item) => item.visibility !== "agent-only"),
      ).toEqual(originalSource);
      expect(await resolveCalls(harness)).toBe(1);
      const replay = await startAgentTeamRequest(harness.deps, args);
      expect(replay).toEqual({ ...launched.result, replayed: true });
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: replay.threadId,
      });
      expect(
        getAgentTeamExecutionByTask(harness.db, accepted.task.id)?.id,
      ).toBe(launched.result.executionId);
      expect(
        listQueuedThreadCommands(harness, "thread.start", replay.threadId),
      ).toHaveLength(1);
      expect(
        getAgentTeamRequest(harness.db, accepted.request.id)?.input,
      ).toEqual(executionInput);
      expect(
        getAgentTeamRequest(harness.db, accepted.request.id)?.sourceInput,
      ).toEqual(originalSource);
      expect(originalSource).toEqual(sourceBeforeResolution);
      expect(await resolveCalls(harness)).toBe(1);
    });
  });
});
