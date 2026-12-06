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
