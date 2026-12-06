import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  acceptAgentTeamRequestInTransaction,
  cancelAgentTeamTaskTree,
  enqueueAgentTeamTaskInTransaction,
  reserveAgentTeamChildTaskInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
  updateThread,
  environments,
  getThread,
} from "@bb/db";
import {
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
} from "@bb/domain";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
  prepareTurnSubmitCommandPayload,
} from "../../src/services/threads/thread-commands.js";
import {
  registerHostRpcResponder,
  EMPTY_WORKSPACE_AGENT_CONTEXT,
} from "../helpers/host-rpc.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { resolveThreadRuntimeCommandConfig } from "../../src/services/threads/thread-runtime-config.js";
import { AGENT_TEAM_TOOL_NAMES } from "../../src/services/teams/agent-team-tool-definitions.js";
import { handleUpdateEnvironmentDirectoryToolCall } from "../../src/services/threads/thread-environment-directory.js";
import { listQueuedCommands } from "../helpers/commands.js";

async function fixture(harness: TestAppHarness, emptyInstructions = false) {
  const workspacePath = join(harness.config.dataDir, "role-workspace");
  await mkdir(join(workspacePath, ".bb"), { recursive: true });
  await writeFile(
    join(workspacePath, ".bb", "AGENTS.md"),
    "WORKSPACE_RULE_FIXTURE",
    "utf8",
  );
  await writeFile(
    join(harness.config.dataDir, "AGENTS.md"),
    "GLOBAL_RULE_FIXTURE",
    "utf8",
  );
  const { host, session } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: workspacePath,
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: workspacePath,
  });
  const origin = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    providerId: "codex",
  });
  const definition = agentTeamDefinitionSchema.parse({
    id: "runtime-instructions-team",
    name: "Team",
    projectId: project.id,
    revision: 1,
    entryRoleId: "lead",
    instructions: {
      rules: emptyInstructions ? "" : "TEAM_RULE_FIXTURE",
      revision: 0,
    },
    limits: { maxConcurrentExecutions: 1, maxTasks: 10, maxDepth: 3 },
    roles: ["lead", "worker", "reviewer"].map((id, index) => {
      const next = ["worker", "reviewer"][index];
      return {
        id,
        name: id,
        kind: index === 0 ? "orchestrator" : "worker",
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        accountBindingId: null,
        instructions: {
          systemPrompt: emptyInstructions ? "" : "ROLE_" + id,
          rules: emptyInstructions ? "" : "RULE_" + id,
          revision: 0,
        },
        delegation: {
          enabled: next !== undefined,
          allowedRoleIds: next === undefined ? [] : [next],
          maxChildren: next === undefined ? 0 : 1,
          maxConcurrentChildren: next === undefined ? 0 : 1,
        },
      };
    }),
    edges: [],
  });
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: project.id,
    teamId: definition.id,
    expectedRevision: null,
  });
  const accepted = harness.db.transaction((tx) =>
    acceptAgentTeamRequestInTransaction(tx, {
      projectId: project.id,
      originThreadId: origin.id,
      originRequestId: "instruction-request",
      idempotencyKey: "instruction-request",
      input: textInput("Task"),
      permissionCeiling: "accept-edits",
    }),
  );
  function bind(taskId: string, parentThreadId: string) {
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      parentThreadId,
      providerId: "codex",
      status: "pending",
    });
    harness.db.transaction((tx) =>
      enqueueAgentTeamTaskInTransaction(tx, {
        taskId,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId: thread.id,
      }),
    );
    return thread;
  }
  function reserve(parentTaskId: string, roleId: string) {
    return harness.db.transaction((tx) =>
      reserveAgentTeamChildTaskInTransaction(tx, {
        parentTaskId,
        parentGeneration: 0,
        requestGeneration: 0,
        roleId,
        delegationKey: roleId,
        prompt: "Task for " + roleId,
      }),
    );
  }
  const lead = bind(accepted.task.id, origin.id);
  const workerTask = reserve(accepted.task.id, "worker");
  const worker = bind(workerTask.id, lead.id);
  const reviewerTask = reserve(workerTask.id, "reviewer");
  const reviewer = bind(reviewerTask.id, worker.id);
  return {
    definition,
    accepted,
    environment,
    origin,
    lead,
    worker,
    reviewer,
    host,
    session,
  };
}

async function commandInstructions(
  harness: TestAppHarness,
  data: Awaited<ReturnType<typeof fixture>>,
  thread: Awaited<ReturnType<typeof fixture>>["lead"],
  kind: "start" | "resume",
) {
  const execution = await buildExecutionOptions(
    harness.deps,
    {
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
    },
    { threadId: thread.id },
  );
  const common = {
    environment: data.environment,
    execution,
    permissionEscalation: "ask" as const,
    input: textInput("Task"),
    thread,
  };
  if (kind === "start")
    return (
      await buildThreadStartCommand(harness.deps, {
        ...common,
        fork: null,
        projectId: thread.projectId,
        providerId: thread.providerId,
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        syncGeneratedTitle: false,
      })
    ).instructions;
  return (
    await prepareTurnSubmitCommandPayload(harness.deps, {
      ...common,
      providerThreadId: "native-instructions",
      target: { mode: "start" },
    })
  ).resumeContext.instructions;
}

describe("accepted team role instructions on runtime commands", () => {
  it("offers managed tools only to an accepted execution even when the role has no additional instructions", async () => {
    await withTestHarness(async (harness) => {
      const data = await fixture(harness, true);
      saveAgentTeamDefinition(harness.db, {
        definition: agentTeamDefinitionSchema.parse({
          ...data.definition,
          revision: 2,
          roles: data.definition.roles.map((role) => ({
            ...role,
            delegation: {
              enabled: false,
              allowedRoleIds: [],
              maxChildren: 0,
              maxConcurrentChildren: 0,
            },
          })),
        }),
        expectedRevision: 1,
      });
      for (const thread of [data.origin, data.worker, data.reviewer]) {
        const config = await resolveThreadRuntimeCommandConfig(harness.deps, {
          thread,
          model: "gpt-5",
          environment: data.environment,
        });
        const managedTools = config.dynamicTools.filter((tool) =>
          Object.values(AGENT_TEAM_TOOL_NAMES).some(
            (name) => name === tool.name,
          ),
        );
        expect(managedTools.map((tool) => tool.name).sort()).toEqual(
          thread.id === data.origin.id
            ? []
            : Object.values(AGENT_TEAM_TOOL_NAMES)
                .filter(
                  (name) =>
                    name !== AGENT_TEAM_TOOL_NAMES.graphDispatch &&
                    (thread.id !== data.reviewer.id ||
                      name !== AGENT_TEAM_TOOL_NAMES.delegate),
                )
                .sort(),
        );
        if (thread.id === data.worker.id) {
          expect(
            managedTools.find(
              (tool) => tool.name === AGENT_TEAM_TOOL_NAMES.delegate,
            )?.inputSchema,
          ).toMatchObject({
            properties: {
              roleId: {
                enum: ["reviewer"],
                description: expect.stringContaining("reviewer: reviewer"),
              },
            },
          });
        }
        expect(config.instructions).not.toContain(
          "Accepted team role instructions:",
        );
        expect(config.instructions).toContain("WORKSPACE_RULE_FIXTURE");
        expect(
          config.dynamicTools.some(
            (tool) => tool.name === "update_environment_directory",
          ),
        ).toBe(thread.id === data.origin.id);
      }
    });
  });

  it("rejects a managed directory change before provisioning or changing persisted execution context", async () => {
    await withTestHarness(async (harness) => {
      const data = await fixture(harness);
      const beforeEnvironments = harness.db.select().from(environments).all();
      const beforeThread = getThread(harness.db, data.worker.id);
      const beforeCommands = listQueuedCommands(harness, "environment.attach");
      const result = await handleUpdateEnvironmentDirectoryToolCall(
        harness.deps,
        {
          currentEnvironment: data.environment,
          thread: data.worker,
          turnId: "managed-directory-change",
          input: { path: join(harness.config.dataDir, "another-workspace") },
        },
      );
      expect(result.success).toBe(false);
      expect(result.contentItems).toEqual([
        {
          type: "inputText",
          text: expect.stringContaining("original environment"),
        },
      ]);
      expect(harness.db.select().from(environments).all()).toEqual(
        beforeEnvironments,
      );
      expect(getThread(harness.db, data.worker.id)).toEqual(beforeThread);
      expect(listQueuedCommands(harness, "environment.attach")).toEqual(
        beforeCommands,
      );
    });
  });

  it("uses the immutable role path on cold and resumed commands while preserving global and workspace rules", async () => {
    await withTestHarness(async (harness) => {
      const data = await fixture(harness);
      saveAgentTeamDefinition(harness.db, {
        definition: agentTeamDefinitionSchema.parse({
          ...data.definition,
          revision: 2,
          instructions: { rules: "EDITED_TEAM_RULE", revision: 1 },
          roles: data.definition.roles.map((role) => ({
            ...role,
            instructions: {
              systemPrompt: "EDITED_ROLE",
              rules: "EDITED_RULE",
              revision: 1,
            },
          })),
        }),
        expectedRevision: 1,
      });
      updateThread(harness.db, harness.hub, data.reviewer.id, {
        parentThreadId: null,
      });
      const rolePaths = [
        { thread: data.lead, own: "lead", ancestors: [] },
        { thread: data.worker, own: "worker", ancestors: ["lead"] },
        {
          thread: data.reviewer,
          own: "reviewer",
          ancestors: ["lead", "worker"],
        },
      ];
      for (const { thread, own, ancestors } of rolePaths) {
        for (const kind of ["start", "resume"] as const) {
          const instructions = await commandInstructions(
            harness,
            data,
            thread,
            kind,
          );
          expect(instructions).toContain("ROLE_" + own);
          expect(instructions).toContain("TEAM_RULE_FIXTURE");
          expect(instructions).toContain("RULE_" + own);
          for (const ancestor of ancestors) {
            expect(instructions).toContain("RULE_" + ancestor);
            expect(instructions).not.toContain("ROLE_" + ancestor);
          }
          expect(instructions).toContain("GLOBAL_RULE_FIXTURE");
          expect(instructions).toContain("WORKSPACE_RULE_FIXTURE");
          expect(instructions).not.toContain("EDITED_");
        }
      }
      for (const kind of ["start", "resume"] as const) {
        const ordinary = await commandInstructions(
          harness,
          data,
          data.origin,
          kind,
        );
        expect(ordinary).not.toContain("ROLE_");
        expect(ordinary).not.toContain("TEAM_RULE_FIXTURE");
        expect(ordinary).toContain("GLOBAL_RULE_FIXTURE");
        expect(ordinary).toContain("WORKSPACE_RULE_FIXTURE");
      }
    });
  });

  it("rejects a stopped managed path instead of falling back to ordinary instructions", async () => {
    await withTestHarness(async (harness) => {
      const data = await fixture(harness);
      cancelAgentTeamTaskTree(harness.db, {
        taskId: data.accepted.task.id,
        expectedGeneration: 0,
      });
      for (const kind of ["start", "resume"] as const)
        await expect(
          commandInstructions(harness, data, data.reviewer, kind),
        ).rejects.toMatchObject({
          status: 409,
          body: { code: "agent_team_execution_unavailable" },
        });
    });
  });

  it("rechecks the accepted execution after asynchronous workspace configuration", async () => {
    await withTestHarness(async (harness) => {
      const data = await fixture(harness);
      const responder = registerHostRpcResponder(harness, {
        hostId: data.host.id,
        sessionId: data.session.id,
        handle: ({ command }) => {
          if (command.type !== "host.read_workspace_agent_context")
            throw new Error("Unexpected RPC " + command.type);
          cancelAgentTeamTaskTree(harness.db, {
            taskId: data.accepted.task.id,
            expectedGeneration: 0,
          });
          return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
        },
      });
      try {
        await expect(
          commandInstructions(harness, data, data.worker, "start"),
        ).rejects.toMatchObject({
          status: 409,
          body: { code: "agent_team_execution_unavailable" },
        });
      } finally {
        responder.unregister();
      }
    });
  });
});
