import { describe, expect, it } from "vitest";
import {
  acceptAgentTeamRequestInTransaction,
  enqueueAgentTeamTaskInTransaction,
  saveAgentTeamDefinition,
  setProjectAgentTeam,
} from "@bb/db";
import {
  agentTeamDefinitionSchema,
  encodeClientTurnRequestIdNumber,
} from "@bb/domain";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import { seedThread } from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
  prepareTurnSubmitCommandPayload,
} from "../../src/services/threads/thread-commands.js";

function fixture(
  harness: TestAppHarness,
  managed: boolean,
  providerId: string,
) {
  const data = seedProviderTransitionInput(harness);
  const definition = agentTeamDefinitionSchema.parse({
    id: "team-runtime-policy",
    name: "Team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 10, maxDepth: 1 },
    roles: [
      {
        id: "lead",
        name: "Lead",
        kind: "orchestrator",
        providerId,
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        accountBindingId: null,
        instructions: { systemPrompt: "Lead prompt", rules: "", revision: 0 },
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
  const thread = seedThread(harness.deps, {
    projectId: data.thread.projectId,
    environmentId: data.environment.id,
    parentThreadId: data.thread.id,
    providerId,
    status: "pending",
  });
  if (managed)
    harness.db.transaction((tx) => {
      const accepted = acceptAgentTeamRequestInTransaction(tx, {
        projectId: data.thread.projectId,
        originThreadId: data.thread.id,
        originRequestId: "runtime-request",
        idempotencyKey: "runtime-request",
        input: textInput("execute"),
        permissionCeiling: "accept-edits",
      });
      enqueueAgentTeamTaskInTransaction(tx, {
        taskId: accepted.task.id,
        taskGeneration: 0,
        requestGeneration: 0,
        threadId: thread.id,
      });
    });
  return { ...data, thread };
}

async function command(
  harness: TestAppHarness,
  data: ReturnType<typeof fixture>,
  kind: "start" | "resume",
) {
  const execution = await buildExecutionOptions(
    harness.deps,
    { model: "gpt-5" },
    { threadId: data.thread.id },
  );
  const common = {
    environment: data.environment,
    execution,
    permissionEscalation: "ask" as const,
    input: textInput("execute"),
    thread: data.thread,
  };
  return kind === "start"
    ? buildThreadStartCommand(harness.deps, {
        ...common,
        fork: null,
        projectId: data.thread.projectId,
        providerId: data.thread.providerId,
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        syncGeneratedTitle: false,
      })
    : prepareTurnSubmitCommandPayload(harness.deps, {
        ...common,
        providerThreadId: "native-existing",
        target: { mode: "start" },
      });
}

describe("managed native subagent policy on host commands", () => {
  it("overrides enabled defaults on both initial and resumed commands", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness, true, "codex");
      for (const kind of ["start", "resume"] as const) {
        const built = await command(harness, data, kind);
        expect(built.options.providerOptions).toMatchObject({
          providerSubagentsEnabled: false,
          managedNativeSubagentsDisabled: true,
        });
        expect(built.options.model).toBe("gpt-5");
        expect(built.bridgeLaunch.providerOptions).toMatchObject({
          managedNativeSubagentsPolicy: "disabled-v1",
        });
      }
    });
  });

  it("preserves ordinary native settings on both commands", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness, false, "codex");
      for (const kind of ["start", "resume"] as const) {
        const built = await command(harness, data, kind);
        expect(built.options.providerOptions).toMatchObject({
          providerSubagentsEnabled: true,
        });
        expect(built.options.providerOptions).not.toHaveProperty(
          "managedNativeSubagentsDisabled",
        );
      }
    });
  });

  it("rejects managed execution for a provider without supported isolation", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness, true, "claude-code");
      for (const kind of ["start", "resume"] as const)
        await expect(command(harness, data, kind)).rejects.toMatchObject({
          body: { code: "agent_team_native_policy_unsupported" },
        });
    });
  });

  it("rejects an older Codex adapter without the explicit policy declaration", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness, true, "codex");
      const registration = harness.deps.providerRegistry.get("codex");
      if (registration === null) throw new Error("Missing Codex registration");
      registration.bridgeOptions = {};
      for (const kind of ["start", "resume"] as const)
        await expect(command(harness, data, kind)).rejects.toMatchObject({
          body: { code: "agent_team_native_policy_unsupported" },
        });
    });
  });
});
