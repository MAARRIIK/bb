import { describe, expect, it } from "vitest";
import {
  agentTeamDefinitionSchema,
  agentTeamControllerDispatchInputSchema,
  agentTeamControllerFinalizeInputSchema,
  assertAgentTeamDelegation,
  getAgentTeamExecutionMode,
  isAgentTeamControllerGraphDefinition,
} from "../src/agent-team.js";
import {
  buildAgentTeamControllerStageInstructions,
  compileAgentTeamControllerVertical,
} from "../src/agent-team-controller-compiler.js";

function role(
  id: string,
  kind: "orchestrator" | "worker",
  permissionMode: "accept-edits" | "auto" | "full",
) {
  return {
    id,
    name: id,
    kind,
    providerId: "codex",
    model: "selected-model",
    reasoningLevel: "high",
    permissionMode,
    accountBindingId: null,
    instructions: {
      systemPrompt: id + " prompt",
      rules: id + " rules",
      revision: 0,
    },
    delegation: {
      enabled: false,
      allowedRoleIds: [] as string[],
      maxChildren: 0,
      maxConcurrentChildren: 0,
    },
  };
}
function draft() {
  const dev = role("dev", "worker", "auto");
  dev.delegation = {
    enabled: true,
    allowedRoleIds: ["subagent"],
    maxChildren: 1,
    maxConcurrentChildren: 1,
  };
  return {
    id: "controller-team",
    name: "Controller",
    projectId: "project",
    revision: 1,
    entryRoleId: "chief",
    instructions: { rules: "team rules", revision: 0 },
    limits: { maxConcurrentExecutions: 2, maxTasks: 10, maxDepth: 3 },
    roles: [
      role("chief", "orchestrator", "accept-edits"),
      dev,
      role("recovery", "worker", "auto"),
      role("subagent", "worker", "accept-edits"),
    ],
    edges: [],
    execution: {
      mode: "graph-v1",
      graph: {
        version: 2,
        entryNodeId: "controller",
        nodes: [
          { id: "controller", roleId: "chief", kind: "controller" },
          { id: "work", roleId: "dev", kind: "stage" },
          { id: "recover", roleId: "recovery", kind: "stage" },
        ],
        edges: [
          {
            id: "dispatch",
            producer: "controller-dispatch",
            from: { kind: "controller", nodeId: "controller" },
            to: { kind: "stage", nodeId: "work" },
          },
          {
            id: "work-success",
            producer: "stage-outcome",
            trigger: "success",
            from: { kind: "stage", nodeId: "work" },
            to: { kind: "controller", nodeId: "controller" },
          },
          {
            id: "work-failure",
            producer: "stage-outcome",
            trigger: "failure",
            from: { kind: "stage", nodeId: "work" },
            to: { kind: "stage", nodeId: "recover" },
          },
          {
            id: "recover-success",
            producer: "stage-outcome",
            trigger: "success",
            from: { kind: "stage", nodeId: "recover" },
            to: { kind: "controller", nodeId: "controller" },
          },
          {
            id: "recover-failure",
            producer: "stage-outcome",
            trigger: "failure",
            from: { kind: "stage", nodeId: "recover" },
            to: { kind: "controller", nodeId: "controller" },
          },
        ],
        fanout: "all-matching-edges",
        joins: [],
        limits: {
          maxConcurrentStages: 1,
          maxTransitions: 8,
          maxVisitsPerNode: 3,
          maxTraversalsPerEdge: 2,
          maxReworksPerBranch: 2,
          maxControlTurns: 8,
          deadlineMs: 60_000,
        },
        controllerPolicy: {
          dispatch: "explicit-command",
          arrival: "reuse-current-review",
          delegationAuthority: "accepted-request-ceiling",
          finalization: "same-review-or-explicit-final-input",
        },
      },
    },
  };
}
function compile(value = draft()) {
  return compileAgentTeamControllerVertical({
    definition: agentTeamDefinitionSchema.parse(value),
    requestPermissionCeiling: "full",
  });
}

describe("controller vertical compiler", () => {
  it("compiles one actual chief with typed dispatch and review arrivals, never a chief stage", () => {
    const parsed = agentTeamDefinitionSchema.parse(draft());
    expect(isAgentTeamControllerGraphDefinition(parsed)).toBe(true);
    expect(getAgentTeamExecutionMode(parsed)).toBe("graph-v1");
    const plan = compileAgentTeamControllerVertical({
      definition: parsed,
      requestPermissionCeiling: "full",
    });
    expect(plan.controller).toEqual({
      nodeId: "controller",
      roleId: "chief",
      permissionMode: "accept-edits",
    });
    expect(plan.dispatch).toEqual({
      edgeId: "dispatch",
      targetNodeId: "work",
      targetRoleId: "dev",
      producer: "controller-dispatch",
      activation: "bootstrap",
    });
    expect(plan.stages.map((item) => item.roleId)).toEqual(["dev", "recovery"]);
    expect(plan.returns).toEqual([
      {
        edgeId: "work-success",
        sourceNodeId: "work",
        effect: "reuse-current-review",
      },
      {
        edgeId: "recover-success",
        sourceNodeId: "recover",
        effect: "reuse-current-review",
      },
      {
        edgeId: "recover-failure",
        sourceNodeId: "recover",
        effect: "reuse-current-review",
      },
    ]);
    expect(plan.recovery).toEqual({
      edgeId: "work-failure",
      targetNodeId: "recover",
      targetRoleId: "recovery",
    });
    expect(plan.finalization).toEqual({
      preferred: "same-current-review",
      fallback: "explicit-final-input",
      authority: "exact-input-epoch-membership-quiescence",
      reservedControlTurns: 4,
    });
    for (const value of [
      plan,
      plan.controller,
      plan.dispatch,
      plan.stages,
      ...plan.stages,
      plan.returns,
      ...plan.returns,
      plan.finalization,
    ])
      expect(Object.isFrozen(value)).toBe(true);
  });

  it("also supports a single worker returning success or failure to its current chief review", () => {
    const value = draft();
    value.execution.graph.nodes = value.execution.graph.nodes.filter(
      (node) => node.id !== "recover",
    );
    value.execution.graph.edges = value.execution.graph.edges.filter(
      (edge) => edge.from.nodeId !== "recover",
    );
    value.execution.graph.edges[2]!.to = {
      kind: "controller",
      nodeId: "controller",
    };
    const plan = compile(value);
    expect(plan.recovery).toBeNull();
    expect(plan.stages).toHaveLength(1);
    expect(plan.finalization.reservedControlTurns).toBe(3);
  });

  it("preserves old graph draft bytes and refuses to reinterpret old success edges as dispatch", () => {
    const value = draft();
    const old = {
      ...value,
      execution: {
        mode: "graph-v1",
        graph: {
          version: 1,
          entryNodeId: "old-worker",
          nodes: [{ id: "old-worker", roleId: "dev" }],
          edges: [],
          fanout: "all-matching-edges",
          joins: [],
          limits: value.execution.graph.limits,
        },
      },
    };
    const before = JSON.stringify(old);
    const parsed = agentTeamDefinitionSchema.parse(old);
    expect(JSON.stringify(parsed)).toBe(before);
    expect(isAgentTeamControllerGraphDefinition(parsed)).toBe(false);
    expect(() =>
      compileAgentTeamControllerVertical({
        definition: parsed,
        requestPermissionCeiling: "full",
      }),
    ).toThrow("unsupported_definition");
    const { execution: _execution, ...manual } = value;
    expect(JSON.stringify(agentTeamDefinitionSchema.parse(manual))).toBe(
      JSON.stringify(manual),
    );
    expect(() =>
      compileAgentTeamControllerVertical({
        definition: agentTeamDefinitionSchema.parse(manual),
        requestPermissionCeiling: "full",
      }),
    ).toThrow("unsupported_definition");
  });

  it("uses the required request delegation ceiling independently from the chief actual mode", () => {
    const definition = agentTeamDefinitionSchema.parse(draft());
    expect(
      compileAgentTeamControllerVertical({
        definition,
        requestPermissionCeiling: "auto",
      }).requestPermissionCeiling,
    ).toBe("auto");
    expect(() =>
      compileAgentTeamControllerVertical({
        definition,
        requestPermissionCeiling: "accept-edits",
      }),
    ).toThrow("permission_ceiling");
    expect(() =>
      Reflect.apply(compileAgentTeamControllerVertical, null, [{ definition }]),
    ).toThrow("permission_ceiling");
    expect(() =>
      assertAgentTeamDelegation({
        definition,
        parentRoleId: "chief",
        childRoleId: "dev",
        depth: 1,
        permissionCeiling: "full",
      }),
    ).toThrow("does not allow");
  });

  it("builds graph stage and real subagent instructions without weakening manual subagent permissions", () => {
    const definition = agentTeamDefinitionSchema.parse(draft());
    const stage = buildAgentTeamControllerStageInstructions({
      definition,
      requestPermissionCeiling: "full",
      stageNodeId: "work",
      descendantRoleIds: [],
    });
    expect(stage.systemPrompt).toBe("dev prompt");
    expect(stage.rules).toBe("team rules\n\nchief rules\n\ndev rules");
    const subagent = buildAgentTeamControllerStageInstructions({
      definition,
      requestPermissionCeiling: "full",
      stageNodeId: "work",
      descendantRoleIds: ["subagent"],
    });
    expect(subagent.systemPrompt).toBe("subagent prompt");
    expect(subagent.rules).toBe(
      "team rules\n\nchief rules\n\ndev rules\n\nsubagent rules",
    );
    expect(() =>
      buildAgentTeamControllerStageInstructions({
        definition,
        requestPermissionCeiling: "full",
        stageNodeId: "work",
        descendantRoleIds: ["recovery"],
      }),
    ).toThrow("does not allow");
    const widened = draft();
    widened.roles[3]!.permissionMode = "full";
    expect(() =>
      buildAgentTeamControllerStageInstructions({
        definition: agentTeamDefinitionSchema.parse(widened),
        requestPermissionCeiling: "full",
        stageNodeId: "work",
        descendantRoleIds: ["subagent"],
      }),
    ).toThrow("permissions");
  });

  it.each([
    [
      "chief-role stage",
      (value: ReturnType<typeof draft>) => {
        value.execution.graph.nodes[1]!.roleId = "chief";
      },
    ],
    [
      "same-role stages",
      (value: ReturnType<typeof draft>) => {
        value.execution.graph.nodes[2]!.roleId = "dev";
      },
    ],
    [
      "stage cycle",
      (value: ReturnType<typeof draft>) => {
        value.execution.graph.edges[4]!.to = { kind: "stage", nodeId: "work" };
      },
    ],
    [
      "rework",
      (value: ReturnType<typeof draft>) => {
        value.execution.graph.edges[4]!.trigger = "rework";
      },
    ],
    [
      "success dispatch to recovery",
      (value: ReturnType<typeof draft>) => {
        value.execution.graph.edges[1]!.to = {
          kind: "stage",
          nodeId: "recover",
        };
      },
    ],
    [
      "controller fanout",
      (value: ReturnType<typeof draft>) => {
        value.execution.graph.edges.push({
          ...value.execution.graph.edges[0]!,
          id: "dispatch-again",
          to: { kind: "stage", nodeId: "recover" },
        });
      },
    ],
    [
      "unused stage",
      (value: ReturnType<typeof draft>) => {
        value.execution.graph.nodes.push({
          id: "hidden",
          roleId: "subagent",
          kind: "stage",
        });
      },
    ],
  ])(
    "rejects unsupported %s instead of silently executing a different graph",
    (_, mutate) => {
      const value = draft();
      mutate(value);
      expect(() => compile(value)).toThrow("unsupported_topology");
    },
  );

  it.each(["chief", "stage", "indirect"])(
    "rejects a second logical producer through %s delegation",
    (kind) => {
      const value = draft();
      const source =
        kind === "chief"
          ? value.roles[0]!
          : kind === "stage"
            ? value.roles[1]!
            : value.roles[3]!;
      source.delegation = {
        enabled: true,
        allowedRoleIds: [kind === "chief" ? "subagent" : "recovery"],
        maxChildren: 1,
        maxConcurrentChildren: 1,
      };
      expect(() => compile(value)).toThrow("manual_producer_conflict");
    },
  );

  it.each(["tasks", "transitions", "control"])(
    "reserves honest minimum %s including fallback finalization",
    (kind) => {
      const value = draft();
      if (kind === "tasks") value.limits.maxTasks = 2;
      else if (kind === "transitions")
        value.execution.graph.limits.maxTransitions = 2;
      else value.execution.graph.limits.maxControlTurns = 3;
      expect(() => compile(value)).toThrow("budget");
    },
  );

  it("accepts only bounded dispatch payload and caller-derived finalization authority", () => {
    expect(
      agentTeamControllerDispatchInputSchema.parse({
        edgeId: "dispatch",
        prompt: "work",
      }),
    ).toEqual({ edgeId: "dispatch", prompt: "work" });
    for (const payload of [
      { edgeId: "dispatch", prompt: "work", ownerTaskId: "forged" },
      { edgeId: "dispatch", prompt: "work", requestPermissionCeiling: "full" },
      { edgeId: "dispatch", prompt: " " },
      { edgeId: "dispatch", prompt: "x".repeat(100_001) },
    ])
      expect(
        agentTeamControllerDispatchInputSchema.safeParse(payload).success,
      ).toBe(false);
    expect(agentTeamControllerFinalizeInputSchema.parse({})).toEqual({});
    expect(
      agentTeamControllerFinalizeInputSchema.safeParse({
        inputId: "forged",
        quiescent: true,
      }).success,
    ).toBe(false);
  });

  it("rejects multiple controllers and a stage entry without reinterpretation", () => {
    const value = draft();
    value.execution.graph.nodes[1]!.kind = "controller";
    expect(agentTeamDefinitionSchema.safeParse(value).success).toBe(false);
    const other = draft();
    other.execution.graph.entryNodeId = "work";
    expect(agentTeamDefinitionSchema.safeParse(other).success).toBe(false);
  });

  it("does not accept an outcome trigger on a controller command or a controller source for stage outcome", () => {
    const value = draft();
    expect(
      agentTeamDefinitionSchema.safeParse({
        ...value,
        execution: {
          ...value.execution,
          graph: {
            ...value.execution.graph,
            edges: [
              { ...value.execution.graph.edges[0], trigger: "success" },
              ...value.execution.graph.edges.slice(1),
            ],
          },
        },
      }).success,
    ).toBe(false);
    value.execution.graph.edges[1]!.from = {
      kind: "controller",
      nodeId: "controller",
    };
    expect(agentTeamDefinitionSchema.safeParse(value).success).toBe(false);
  });
});
