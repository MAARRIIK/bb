import { describe, expect, it } from "vitest";
import {
  agentTeamDefinitionSchema,
  assertAgentTeamDelegation,
  buildAgentTeamRoleInstructions,
} from "../src/agent-team.js";

function role(
  id: string,
  kind: "orchestrator" | "worker",
  allowedRoleIds: string[],
) {
  return {
    id,
    name: id,
    kind,
    providerId: "codex",
    model: "selected-model",
    reasoningLevel: "high",
    permissionMode: "accept-edits",
    accountBindingId: null,
    instructions: {
      systemPrompt: `${id} prompt`,
      rules: `${id} rules`,
      revision: 1,
    },
    delegation: {
      enabled: allowedRoleIds.length > 0,
      allowedRoleIds,
      maxChildren: allowedRoleIds.length > 0 ? 2 : 0,
      maxConcurrentChildren: allowedRoleIds.length > 0 ? 1 : 0,
    },
  };
}

function definition() {
  return {
    id: "team-1",
    name: "Team",
    projectId: "project-1",
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "team rules", revision: 1 },
    limits: { maxConcurrentExecutions: 2, maxTasks: 10, maxDepth: 3 },
    roles: [
      role("lead", "orchestrator", ["worker"]),
      role("worker", "worker", ["reviewer"]),
      role("reviewer", "worker", []),
    ],
    edges: [
      {
        id: "edge-1",
        fromRoleId: "worker",
        toRoleId: "reviewer",
        trigger: "success",
      },
    ],
  };
}

describe("agent team definition", () => {
  it("keeps a deeply immutable snapshot detached from mutable draft input", () => {
    const draft = definition();
    const parsed = agentTeamDefinitionSchema.parse(draft);
    draft.roles[0]!.instructions.rules = "changed";
    draft.roles[0]!.delegation.allowedRoleIds.push("reviewer");
    expect(parsed.roles[0]!.instructions.rules).toBe("lead rules");
    expect(parsed.roles[0]!.delegation.allowedRoleIds).toEqual(["worker"]);
    expect(Reflect.set(parsed.roles[0]!.instructions, "rules", "changed")).toBe(
      false,
    );
    for (const value of [
      parsed,
      parsed.instructions,
      parsed.limits,
      parsed.roles,
      parsed.roles[0],
      parsed.roles[0]!.instructions,
      parsed.roles[0]!.delegation,
      parsed.roles[0]!.delegation.allowedRoleIds,
      parsed.edges,
      parsed.edges[0],
    ]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  it("accepts initial instruction revisions without allowing an unversioned definition", () => {
    const draft = definition();
    draft.instructions.revision = 0;
    draft.roles[0]!.instructions.revision = 0;
    expect(agentTeamDefinitionSchema.parse(draft).instructions.revision).toBe(
      0,
    );
    draft.revision = 0;
    expect(agentTeamDefinitionSchema.safeParse(draft).success).toBe(false);
  });

  it.each(["id", "projectId", "entryRoleId"])(
    "rejects surrounding whitespace in %s",
    (field) => {
      const draft = definition();
      expect(
        agentTeamDefinitionSchema.safeParse({
          ...draft,
          [field]: ` ${draft.id} `,
        }).success,
      ).toBe(false);
    },
  );

  it.each(["id", "providerId", "model", "accountBindingId"])(
    "rejects surrounding whitespace in role %s",
    (field) => {
      const draft = definition();
      expect(
        agentTeamDefinitionSchema.safeParse({
          ...draft,
          roles: [
            { ...draft.roles[0], [field]: " value " },
            ...draft.roles.slice(1),
          ],
        }).success,
      ).toBe(false);
    },
  );

  it("rejects worker delegation back to the orchestrator", () => {
    const draft = definition();
    draft.roles[1]!.delegation.allowedRoleIds = ["lead"];
    expect(agentTeamDefinitionSchema.safeParse(draft).success).toBe(false);
  });

  it.each([
    [
      "missing orchestrator",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[0]!.kind = "worker";
      },
    ],
    [
      "multiple orchestrators",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[1]!.kind = "orchestrator";
      },
    ],
    [
      "wrong entry",
      (draft: ReturnType<typeof definition>) => {
        draft.entryRoleId = "worker";
      },
    ],
    [
      "duplicate roles",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[2]!.id = "worker";
      },
    ],
    [
      "unknown delegate",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[0]!.delegation.allowedRoleIds = ["missing"];
      },
    ],
    [
      "self delegate",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[0]!.delegation.allowedRoleIds = ["lead"];
      },
    ],
    [
      "duplicate delegate",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[0]!.delegation.allowedRoleIds = ["worker", "worker"];
      },
    ],
    [
      "disabled policy with capacity",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[0]!.delegation.enabled = false;
      },
    ],
    [
      "enabled policy without targets",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[0]!.delegation.allowedRoleIds = [];
      },
    ],
    [
      "child capacity widens team limit",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[0]!.delegation.maxChildren = 11;
      },
    ],
    [
      "child concurrency widens team limit",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[0]!.delegation.maxChildren = 3;
        draft.roles[0]!.delegation.maxConcurrentChildren = 3;
      },
    ],
    [
      "unknown edge role",
      (draft: ReturnType<typeof definition>) => {
        draft.edges[0]!.toRoleId = "missing";
      },
    ],
    [
      "self edge",
      (draft: ReturnType<typeof definition>) => {
        draft.edges[0]!.toRoleId = "worker";
      },
    ],
    [
      "duplicate edge ID",
      (draft: ReturnType<typeof definition>) => {
        draft.edges.push({ ...draft.edges[0]!, trigger: "failure" });
      },
    ],
    [
      "duplicate transition",
      (draft: ReturnType<typeof definition>) => {
        draft.edges.push({ ...draft.edges[0]!, id: "edge-2" });
      },
    ],
    [
      "zero revision",
      (draft: ReturnType<typeof definition>) => {
        draft.revision = 0;
      },
    ],
    [
      "too deep",
      (draft: ReturnType<typeof definition>) => {
        draft.limits.maxDepth = 4;
      },
    ],
    [
      "too many tasks",
      (draft: ReturnType<typeof definition>) => {
        draft.limits.maxTasks = 1001;
      },
    ],
    [
      "too much concurrency",
      (draft: ReturnType<typeof definition>) => {
        draft.limits.maxConcurrentExecutions = 65;
      },
    ],
    [
      "role prompt too long",
      (draft: ReturnType<typeof definition>) => {
        draft.roles[0]!.instructions.systemPrompt = "x".repeat(20001);
      },
    ],
    [
      "rules too long",
      (draft: ReturnType<typeof definition>) => {
        draft.instructions.rules = "x".repeat(10001);
      },
    ],
    [
      "aggregate application prompt overflow",
      (draft: ReturnType<typeof definition>) => {
        draft.instructions.rules = "x".repeat(10000);
        draft.roles[0]!.instructions.systemPrompt = "x".repeat(20000);
        draft.roles[0]!.instructions.rules = "x".repeat(10000);
      },
    ],
  ])("rejects %s", (_, mutate) => {
    const draft = definition();
    mutate(draft);
    expect(agentTeamDefinitionSchema.safeParse(draft).success).toBe(false);
  });

  it("rejects undeclared native controls and omitted explicit account binding", () => {
    const draft = definition();
    expect(
      agentTeamDefinitionSchema.safeParse({ ...draft, nativeSubagents: true })
        .success,
    ).toBe(false);
    expect(
      agentTeamDefinitionSchema.safeParse({
        ...draft,
        roles: [
          {
            ...draft.roles[0],
            delegation: { ...draft.roles[0]!.delegation, native: true },
          },
          ...draft.roles.slice(1),
        ],
      }).success,
    ).toBe(false);
    expect(
      agentTeamDefinitionSchema.safeParse({
        ...draft,
        roles: [
          { ...draft.roles[0], accountBindingId: undefined },
          ...draft.roles.slice(1),
        ],
      }).success,
    ).toBe(false);
  });
});

describe("inherited team policy", () => {
  it("allows explicit managed delegation within the permission ceiling", () => {
    const parsed = agentTeamDefinitionSchema.parse(definition());
    expect(() =>
      assertAgentTeamDelegation({
        definition: parsed,
        parentRoleId: "lead",
        childRoleId: "worker",
        depth: 1,
        permissionCeiling: "accept-edits",
      }),
    ).not.toThrow();
  });

  it("rejects permission widening against either parent or inherited ceiling", () => {
    const draft = definition();
    draft.roles[1]!.permissionMode = "full";
    expect(() =>
      assertAgentTeamDelegation({
        definition: agentTeamDefinitionSchema.parse(draft),
        parentRoleId: "lead",
        childRoleId: "worker",
        depth: 1,
        permissionCeiling: "full",
      }),
    ).toThrow("permissions");
    draft.roles[0]!.permissionMode = "full";
    expect(() =>
      assertAgentTeamDelegation({
        definition: agentTeamDefinitionSchema.parse(draft),
        parentRoleId: "lead",
        childRoleId: "worker",
        depth: 1,
        permissionCeiling: "auto",
      }),
    ).toThrow("permissions");
  });

  it.each([0, -1, 4, 1.5, Number.NaN])(
    "rejects invalid child depth %s",
    (depth) => {
      expect(() =>
        assertAgentTeamDelegation({
          definition: agentTeamDefinitionSchema.parse(definition()),
          parentRoleId: "lead",
          childRoleId: "worker",
          depth,
          permissionCeiling: "full",
        }),
      ).toThrow("depth");
    },
  );

  it("rejects disabled, missing, self and unlisted target roles", () => {
    const parsed = agentTeamDefinitionSchema.parse(definition());
    for (const [parentRoleId, childRoleId] of [
      ["reviewer", "worker"],
      ["lead", "missing"],
      ["lead", "lead"],
      ["lead", "reviewer"],
    ]) {
      expect(() =>
        assertAgentTeamDelegation({
          definition: parsed,
          parentRoleId: parentRoleId!,
          childRoleId: childRoleId!,
          depth: 1,
          permissionCeiling: "full",
        }),
      ).toThrow();
    }
  });

  it("builds ordered inherited rules with only the current role system prompt", () => {
    const built = buildAgentTeamRoleInstructions({
      definition: agentTeamDefinitionSchema.parse(definition()),
      roleId: "reviewer",
      ancestorRoleIds: ["lead", "worker"],
    });
    expect(built.systemPrompt).toBe("reviewer prompt");
    expect(built.rules).toBe(
      "team rules\n\nlead rules\n\nworker rules\n\nreviewer rules",
    );
    expect(built.utf16Length).toBe(
      `${built.systemPrompt}\n\n${built.rules}`.length,
    );
    expect(built.rules).not.toContain("lead prompt");
  });

  it.each([
    { roleId: "worker", ancestorRoleIds: [] },
    { roleId: "worker", ancestorRoleIds: ["reviewer"] },
    { roleId: "reviewer", ancestorRoleIds: ["lead"] },
    {
      roleId: "worker",
      ancestorRoleIds: ["lead", "worker", "reviewer", "lead"],
    },
  ])(
    "rejects an invalid inherited path $roleId $ancestorRoleIds",
    ({ roleId, ancestorRoleIds }) => {
      expect(() =>
        buildAgentTeamRoleInstructions({
          definition: agentTeamDefinitionSchema.parse(definition()),
          roleId,
          ancestorRoleIds,
        }),
      ).toThrow();
    },
  );

  it("rejects inherited aggregate overflow in UTF-16 without truncating rules", () => {
    const draft = definition();
    draft.instructions.rules = "x".repeat(10000);
    draft.roles[0]!.instructions.rules = "a".repeat(10000);
    draft.roles[1]!.instructions.rules = "b".repeat(10000);
    draft.roles[2]!.instructions.rules = "😀".repeat(1500);
    const parsed = agentTeamDefinitionSchema.parse(draft);
    expect(() =>
      buildAgentTeamRoleInstructions({
        definition: parsed,
        roleId: "reviewer",
        ancestorRoleIds: ["lead", "worker"],
      }),
    ).toThrow("UTF-16 budget");
    expect(parsed.roles[2]!.instructions.rules).toHaveLength(3000);
  });
});
