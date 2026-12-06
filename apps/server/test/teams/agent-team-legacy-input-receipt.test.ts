import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  acceptAgentTeamRequestInTransaction,
  agentTeamRequests,
  agentTeamTasks,
  agentTeamTaskExecutions,
  createThread,
  enqueueAgentTeamTaskInTransaction,
  queuedThreadMessages,
  threads,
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

const PLUGIN_ID = "team-legacy-input-receipt";
const SOURCE_TEXT = "Review @ISS-42";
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

function seedExecution(
  harness: TestAppHarness,
  data: ReturnType<typeof fixture>,
  args: Parameters<typeof acceptAgentTeamRequestInTransaction>[1],
  historicalInput?: PromptInput[],
) {
  const accepted = harness.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, args),
  );
  if (historicalInput !== undefined) {
    harness.db
      .update(agentTeamRequests)
      .set({
        input: historicalInput,
        payloadHash: createHash("sha256")
          .update(
            JSON.stringify([
              args.projectId,
              args.originThreadId,
              historicalInput,
              args.permissionCeiling,
            ]),
          )
          .digest("hex"),
      })
      .where(eq(agentTeamRequests.id, accepted.request.id))
      .run();
    harness.db
      .update(agentTeamTasks)
      .set({
        prompt: historicalInput
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n"),
      })
      .where(eq(agentTeamTasks.id, accepted.task.id))
      .run();
  }
  const thread = createThread(harness.db, harness.hub, {
    projectId: data.thread.projectId,
    environmentId: data.environment.id,
    parentThreadId: data.thread.id,
    providerId: "codex",
    status: "pending",
  });
  const execution = harness.db.transaction((tx) =>
    enqueueAgentTeamTaskInTransaction(tx, {
      taskId: accepted.task.id,
      taskGeneration: accepted.task.generation,
      requestGeneration: accepted.request.generation,
      threadId: thread.id,
    }),
  );
  return { accepted, thread, execution };
}
function snapshot(harness: TestAppHarness) {
  return {
    requests: harness.db.select().from(agentTeamRequests).all(),
    tasks: harness.db.select().from(agentTeamTasks).all(),
    executions: harness.db.select().from(agentTeamTaskExecutions).all(),
    threads: harness.db.select().from(threads).all(),
    queue: harness.db.select().from(queuedThreadMessages).all(),
  };
}
function requestArgs(data: ReturnType<typeof fixture>) {
  return {
    projectId: data.thread.projectId,
    originThreadId: data.thread.id,
    originRequestId: "legacy-input-receipt",
    idempotencyKey: "legacy-input-receipt",
    input: sourceInput(),
    permissionCeiling: "accept-edits" as const,
  };
}

describe("agent team legacy input receipts", () => {
  it("returns the pre-0182 rich-input receipt without adopting input, resolving again or waking native work", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      await installMentionFixture(harness);
      const prepared = await appendPluginMentionContext({
        input: sourceInput(),
      });
      const args = { ...requestArgs(data), input: prepared.input };
      const { accepted, thread, execution } = seedExecution(
        harness,
        data,
        args,
      );
      const request = getAgentTeamRequest(harness.db, accepted.request.id)!;
      expect(request.originEnvironmentId).toBe(data.environment.id);
      expect(request.originHostId).toBe(data.host.id);
      expect(request.sourceInput).toBeNull();
      expect(request.executionHash).toBeNull();
      expect(
        request.input.some((part) => part.visibility === "agent-only"),
      ).toBe(true);
      expect(await resolveCalls(harness)).toBe(1);
      const before = snapshot(harness);
      const notify = vi.spyOn(harness.hub, "notifyThread");
      const dispatch = vi.spyOn(
        harness.deps.lifecycleDedupers.queuedMessageDispatch,
        "run",
      );
      try {
        expect(await startAgentTeamRequest(harness.deps, args)).toEqual({
          requestId: request.id,
          taskId: accepted.task.id,
          executionId: execution.id,
          threadId: thread.id,
          queuedMessageId: execution.queuedMessageId,
          replayed: true,
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(notify).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
        expect(snapshot(harness)).toEqual(before);
        expect(
          listQueuedThreadCommands(harness, "thread.start", thread.id),
        ).toHaveLength(0);
        expect(await resolveCalls(harness)).toBe(1);
      } finally {
        notify.mockRestore();
        dispatch.mockRestore();
      }
    });
  });

  it("rejects fresh unresolved rich input atomically without accepting or starting work", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      await installMentionFixture(harness);
      const before = snapshot(harness);
      await expect(
        startAgentTeamRequest(harness.deps, requestArgs(data)),
      ).rejects.toMatchObject({
        body: { code: "agent_team_input_preparation_required" },
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(snapshot(harness)).toEqual(before);
      expect(await resolveCalls(harness)).toBe(0);
    });
  });

  it("still wakes a prepared existing execution and dispatches its exact frozen input once", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      await installMentionFixture(harness);
      const args = requestArgs(data);
      const { input: executionInput } = await appendPluginMentionContext({
        input: args.input,
      });
      const accepted = harness.db.transaction((tx) =>
        acceptAgentTeamRequestInTransaction(tx, { ...args, executionInput }),
      );
      const first = await startAgentTeamRequest(harness.deps, args);
      expect(
        getAgentTeamRequest(harness.db, accepted.request.id)?.executionHash,
      ).not.toBeNull();
      const notify = vi.spyOn(harness.hub, "notifyThread");
      try {
        const replay = await startAgentTeamRequest(harness.deps, args);
        expect(replay.executionId).toBe(first.executionId);
        expect(replay.replayed).toBe(true);
        expect(notify).toHaveBeenCalledWith(first.threadId, ["queue-changed"]);
        await sendNextQueuedMessageIfPresent(harness.deps, {
          threadId: first.threadId,
        });
        const native = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.start" &&
            command.threadId === first.threadId,
        );
        if (native.command.type !== "thread.start")
          throw new Error("Expected thread.start");
        expect(native.command.input).toEqual(executionInput);
        expect(await resolveCalls(harness)).toBe(1);
        expect(
          listQueuedThreadCommands(harness, "thread.start", first.threadId),
        ).toHaveLength(1);
      } finally {
        notify.mockRestore();
      }
    });
  });
});

it("returns a historical 129-part receipt without applying fresh-admission limits or waking work", async () => {
  await withTestHarness(async (harness) => {
    const data = fixture(harness);
    await installMentionFixture(harness);
    const input: PromptInput[] = Array.from({ length: 129 }, () => ({
      type: "text",
      text: "Historical part",
      mentions: [],
    }));
    const args = { ...requestArgs(data), input };
    const { accepted, thread, execution } = seedExecution(
      harness,
      data,
      { ...args, input: input.slice(0, 1) },
      input,
    );
    const request = getAgentTeamRequest(harness.db, accepted.request.id)!;
    expect(request.input).toHaveLength(129);
    expect(request.executionHash).toBeNull();
    expect(request.sourceInput).toBeNull();
    const before = snapshot(harness);
    const notify = vi.spyOn(harness.hub, "notifyThread");
    const dispatch = vi.spyOn(
      harness.deps.lifecycleDedupers.queuedMessageDispatch,
      "run",
    );
    try {
      expect(await startAgentTeamRequest(harness.deps, args)).toEqual({
        requestId: request.id,
        taskId: accepted.task.id,
        executionId: execution.id,
        threadId: thread.id,
        queuedMessageId: execution.queuedMessageId,
        replayed: true,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(notify).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(snapshot(harness)).toEqual(before);
      expect(await resolveCalls(harness)).toBe(0);
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(0);
    } finally {
      notify.mockRestore();
      dispatch.mockRestore();
    }
  });
});
