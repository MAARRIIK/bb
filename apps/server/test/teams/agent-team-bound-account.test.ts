import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  agentTeamDefinitionSchema,
  threadScope,
  turnScope,
  turnRequestEventDataSchema,
  type ProviderCurrentAccountIdentity,
  type ThreadEvent,
} from "@bb/domain";
import {
  captureProviderAccountBindingInTransaction,
  getProviderAccountBindingSnapshot,
  getThreadProviderAccountBinding,
  providerAccountBindings,
  queuedThreadMessages,
  agentTeamTaskExecutions,
  threads,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import { startAgentTeamRequest } from "../../src/services/teams/agent-team-launch.js";
import { sendNextQueuedMessageIfPresent } from "../../src/services/threads/queued-messages.js";
import {
  internalAuthHeaders,
  listQueuedThreadCommands,
} from "../helpers/commands.js";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  registerHostRpcResponder,
} from "../helpers/host-rpc.js";
import {
  modelList,
  requireRegistration,
} from "../helpers/provider-model-catalogs.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const PROVIDER = "codex";
const source = { providerId: PROVIDER, providerSessionId: null } as const;
const identity = (id: string): ProviderCurrentAccountIdentity => ({
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "b".repeat(64) },
  account: { id, userId: "user" },
});
function fixture(harness: TestAppHarness) {
  const original = requireRegistration(harness, "codex");
  original.info.maintenance.experimental_currentAccount = true;
  const data = seedProviderTransitionInput(harness);
  harness.db
    .update(threads)
    .set({ providerId: PROVIDER })
    .where(eq(threads.id, data.thread.id))
    .run();
  const lead = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: data.host.id,
      providerId: PROVIDER,
      identity: identity("lead"),
    }),
  ).binding;
  const worker = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: data.host.id,
      providerId: PROVIDER,
      identity: identity("worker"),
    }),
  ).binding;
  const role = (id: string, bindingId: string, parent: boolean) => ({
    id,
    name: id,
    kind: parent ? "orchestrator" : "worker",
    providerId: PROVIDER,
    model: "gpt-5",
    reasoningLevel: "medium",
    permissionMode: "accept-edits",
    accountBindingId: bindingId,
    instructions: { systemPrompt: id, rules: "", revision: 0 },
    delegation: {
      enabled: parent,
      allowedRoleIds: parent ? ["worker"] : [],
      maxChildren: parent ? 1 : 0,
      maxConcurrentChildren: parent ? 1 : 0,
    },
  });
  const definition = agentTeamDefinitionSchema.parse({
    id: "bound-team",
    name: "Bound",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 2, maxDepth: 1 },
    roles: [role("lead", lead.id, true), role("worker", worker.id, false)],
    edges: [],
  });
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  harness.db.$client.exec(
    "CREATE TEMP TRIGGER require_team_account_before_queue BEFORE INSERT ON queued_thread_messages WHEN NEW.provider_id = 'codex' AND NOT EXISTS (SELECT 1 FROM thread_provider_account_bindings WHERE thread_id = NEW.thread_id) BEGIN SELECT RAISE(ABORT, 'queue preceded account binding'); END",
  );
  const args = {
    projectId: data.thread.projectId,
    originThreadId: data.thread.id,
    originRequestId: "req",
    idempotencyKey: "key",
    input: textInput("Lead"),
    permissionCeiling: "accept-edits" as const,
  };
  return { ...data, lead, worker, args };
}
function respond(
  harness: TestAppHarness,
  data: ReturnType<typeof fixture>,
  observed: ProviderCurrentAccountIdentity,
  beforeResult?: () => void,
) {
  return registerHostRpcResponder(harness, {
    hostId: data.host.id,
    sessionId: data.session.id,
    handle: ({ command }) => {
      if (command.type === "provider.list_models") {
        beforeResult?.();
        return {
          ok: true,
          result: {
            accountIdentity: observed,
            models: modelList("gpt-5"),
            selectedOnlyModels: [],
          },
        };
      }
      if (command.type === "host.read_workspace_agent_context")
        return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
      if (command.type === "thread.start")
        return {
          ok: true,
          result: {
            accountIdentity: observed,
            providerThreadId: `native-${command.threadId}`,
          },
        };
      throw new Error(`Unexpected RPC ${command.type}`);
    },
  });
}

function requests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}

async function post(
  harness: TestAppHarness,
  sessionId: string,
  threadId: string,
  events: ThreadEvent[],
) {
  const response = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId,
      eventGroups: groupHostDaemonEvents(
        events.map((event) => ({ threadId, source, event })),
      ),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

type ToolEnvelope = {
  success: boolean;
  contentItems: { type: string; text?: string }[];
};
async function tool(
  harness: TestAppHarness,
  args: {
    sessionId: string;
    threadId: string;
    turnId: string;
    name: string;
    input: unknown;
    callId: string;
    providerThreadId?: string;
    source?: { providerId: string; providerSessionId: string | null } | null;
  },
) {
  const response = await harness.app.request("/internal/session/tool-call", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId: args.sessionId,
      threadId: args.threadId,
      providerThreadId: args.providerThreadId ?? `native-${args.threadId}`,
      turnId: args.turnId,
      callId: args.callId,
      tool: args.name,
      arguments: args.input,
      source: args.source === undefined ? source : args.source,
    }),
  });
  const body: ToolEnvelope = await response.json();
  return { status: response.status, body };
}
function result<T>(response: { status: number; body: ToolEnvelope }): T {
  expect(response.status).toBe(200);
  expect(response.body.success).toBe(true);
  return JSON.parse(response.body.contentItems[0]!.text!) as T;
}

describe("team roles with bound accounts", () => {
  it("creates root and child using their own snapshots before queueing", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const leadSnapshot = getProviderAccountBindingSnapshot(
        harness.db,
        data.lead.id,
        { hostId: data.host.id, providerId: PROVIDER },
      );
      const childSnapshot = getProviderAccountBindingSnapshot(
        harness.db,
        data.worker.id,
        { hostId: data.host.id, providerId: PROVIDER },
      );
      const leadRpc = respond(harness, data, identity("lead"));
      const root = await startAgentTeamRequest(harness.deps, data.args);
      expect(
        leadRpc.requests.find(
          (request) => request.command.type === "provider.list_models",
        )?.command,
      ).toMatchObject({
        type: "provider.list_models",
        accountBinding: leadSnapshot,
      });
      expect(
        getThreadProviderAccountBinding(harness.db, root.threadId),
      ).toEqual(leadSnapshot);
      expect(await startAgentTeamRequest(harness.deps, data.args)).toEqual({
        ...root,
        replayed: true,
      });
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: root.threadId,
      });
      await expect
        .poll(() =>
          leadRpc.requests.some(
            (request) => request.command.type === "thread.start",
          ),
        )
        .toBe(true);
      expect(
        leadRpc.requests.find(
          (request) => request.command.type === "thread.start",
        )?.command,
      ).toMatchObject({ type: "thread.start", accountBinding: leadSnapshot });
      const requestId = requests(harness, root.threadId).at(-1)!.requestId;
      await post(harness, data.session.id, root.threadId, [
        {
          type: "thread/identity",
          threadId: root.threadId,
          providerThreadId: `native-${root.threadId}`,
          scope: threadScope(),
        },
        {
          type: "turn/started",
          threadId: root.threadId,
          providerThreadId: `native-${root.threadId}`,
          scope: turnScope("root-turn"),
        },
        {
          type: "turn/input/accepted",
          threadId: root.threadId,
          providerThreadId: `native-${root.threadId}`,
          scope: turnScope("root-turn"),
          clientRequestId: requestId,
        },
      ]);
      const childRpc = respond(harness, data, identity("worker"));
      const child = result<{
        threadId: string;
        queuedMessageId: string;
        taskId: string;
      }>(
        await tool(harness, {
          sessionId: data.session.id,
          threadId: root.threadId,
          turnId: "root-turn",
          name: "managed_delegate",
          input: { roleId: "worker", prompt: "Work" },
          callId: "child",
        }),
      );
      expect(childRpc.requests[0]?.command).toMatchObject({
        type: "provider.list_models",
        accountBinding: childSnapshot,
      });
      expect(
        getThreadProviderAccountBinding(harness.db, child.threadId),
      ).toEqual(childSnapshot);
      expect(
        harness.db
          .select()
          .from(queuedThreadMessages)
          .where(eq(queuedThreadMessages.id, child.queuedMessageId))
          .get(),
      ).toBeDefined();
      expect(
        listQueuedThreadCommands(harness, "thread.start", child.threadId),
      ).toEqual([]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      await harness.deps.lifecycleDedupers.queuedMessageDispatch.run(
        child.threadId,
        async () => {},
      );
    });
  });
  it("rejects revocation during catalog resolution without an execution or queue", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      respond(harness, data, identity("lead"), () =>
        harness.db
          .update(providerAccountBindings)
          .set({ revokedAt: Date.now() })
          .where(eq(providerAccountBindings.id, data.lead.id))
          .run(),
      );
      await expect(
        startAgentTeamRequest(harness.deps, data.args),
      ).rejects.toThrow();
      expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
        [],
      );
      expect(harness.db.select().from(queuedThreadMessages).all()).toEqual([]);
      expect(
        harness.db
          .select()
          .from(threads)
          .where(eq(threads.parentThreadId, data.thread.id))
          .all(),
      ).toEqual([]);
    });
  });
  it("rejects a mismatched observed account before root queue creation", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      respond(harness, data, identity("other"));
      await expect(
        startAgentTeamRequest(harness.deps, data.args),
      ).rejects.toThrow();
      expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual(
        [],
      );
      expect(harness.db.select().from(queuedThreadMessages).all()).toEqual([]);
    });
  });
});
