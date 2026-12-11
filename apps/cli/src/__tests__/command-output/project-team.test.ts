import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { agentTeamDefinitionSchema } from "@bb/domain";
import {
  collectLogPayloads,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import { registerProjectCommands } from "../../commands/project.js";

describe("team activity CLI", () => {
  setupCommandOutputTestEnvironment();
it("passes activity request and opaque cursor through the common SDK read path", async () => {
  const register: CommandRegistrar = (program) => registerProjectCommands(program, () => "http://server");
  const read = vi.fn(async () => null);
  stubServerApi({ "v1.threads.:id.team-activity.$get": read });
  const cursor = '["task","execution","input"]';
  await runCommand(["project", "team", "activity", "origin", "--request", "request", "--cursor", cursor, "--limit", "3"], register);
  expect(read).toHaveBeenCalledWith({ param: { id: "origin" }, query: { requestId: "request", cursor, limit: "3" } });
});
it("prints task titles and persisted activity time returned by the common SDK read", async () => {
  const projection = {
    version: 1,
    request: { id: "request", teamId: "team", projectId: "project", originThreadId: "origin", status: "running", generation: 0, definitionRevision: 1 },
    policy: { advisorActivation: "explicit-thread", memoryScope: "project", memoryProjectId: "project", globalMemory: "explicit-selection", advisorVerdict: "advice-only" },
    graph: null, nextCursor: null,
    items: [{ task: { id: "task", parentTaskId: null, roleId: "lead", status: "queued", generation: 0, title: "Проверить состояния и ошибки" }, activityAt: 1796845212000,
      configuredRole: null, execution: null, input: null, native: null, result: null, decision: null, branch: null, generationCurrent: true, diagnostic: "queued" }],
  };
  stubServerApi({ "v1.threads.:id.team-activity.$get": vi.fn(async () => projection) });
  await runCommand(["project", "team", "activity", "origin"], (program) => registerProjectCommands(program, () => "http://server"));
  expect(collectLogPayloads(vi.mocked(console.log)).map((value) => JSON.parse(value))).toContainEqual(projection);
});

});

const definition = agentTeamDefinitionSchema.parse({
  id: "cli-team",
  projectId: "project",
  name: "Team",
  revision: 1,
  entryRoleId: "lead",
  instructions: { rules: "", revision: 0 },
  limits: { maxConcurrentExecutions: 1, maxTasks: 1, maxDepth: 0 },
  roles: [
    {
      id: "lead",
      name: "Lead",
      kind: "orchestrator",
      providerId: "codex",
      model: "model",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      accountBindingId: null,
      instructions: { systemPrompt: "", rules: "", revision: 0 },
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

describe("bb project team", () => {
  setupCommandOutputTestEnvironment();
  const register: CommandRegistrar = (program) =>
    registerProjectCommands(program, () => "http://server");

  it("passes exact binding and team revisions through SDK attach and detach", async () => {
    const binding = {
      projectId: "project",
      teamId: "cli-team",
      revision: 2,
      updatedAt: 123,
    };
    const bind = vi.fn(async () => binding);
    stubServerApi({ "v1.projects.:id.agent-team.$post": bind });
    await runCommand(
      [
        "project",
        "team",
        "attach",
        "project",
        "cli-team",
        "--team-revision",
        "1",
        "--binding-revision",
        "none",
      ],
      register,
    );
    expect(bind).toHaveBeenLastCalledWith({
      param: { id: "project" },
      json: {
        teamId: "cli-team",
        expectedRevision: null,
        expectedTeamRevision: 1,
      },
    });
    expect(
      collectLogPayloads(vi.mocked(console.log)).map((value) =>
        JSON.parse(value),
      ),
    ).toContainEqual(binding);
    await runCommand(
      ["project", "team", "detach", "project", "--binding-revision", "2"],
      register,
    );
    expect(bind).toHaveBeenLastCalledWith({
      param: { id: "project" },
      json: { teamId: null, expectedRevision: 2, expectedTeamRevision: null },
    });
  });

  it("reads a strict definition request from the CLI machine", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bb-cli-team-"));
    try {
      const clientFile = join(directory, "team.json");
      const request = { definition, expectedRevision: null };
      await writeFile(clientFile, JSON.stringify(request));
      const save = vi.fn(async () => definition);
      stubServerApi({ "v1.projects.:id.agent-teams.$post": save });
      await runCommand(
        ["project", "team", "save", "project", "--client-file", clientFile],
        register,
      );
      expect(save).toHaveBeenCalledWith({
        param: { id: "project" },
        json: request,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("team archive CLI", () => {
  setupCommandOutputTestEnvironment();
  it("uses the exact revision through the shared SDK archive route", async () => {
    const archive = vi.fn(async () => ({ teamId: "team", revision: 7, archived: true }));
    stubServerApi({ "v1.projects.:id.agent-teams.:teamId.archive.$post": archive });
    await runCommand(["project", "team", "archive", "project", "team", "--team-revision", "7"], program => registerProjectCommands(program, () => "http://server"));
    expect(archive).toHaveBeenCalledWith({ param: { id: "project", teamId: "team" }, json: { expectedRevision: 7 } });
  });
});
