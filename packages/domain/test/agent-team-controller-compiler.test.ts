/// <reference types="node" />
import { createHash } from "node:crypto";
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
  compileAgentTeamControllerReworkVertical,
  compileAgentTeamControllerCyclesVertical,
  compileAgentTeamControllerFanoutVertical,
  buildAgentTeamControllerFanoutStageInstructions,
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

function g3FanoutDraft(trigger: "success" | "failure" = "success") {
  const value = draft();
  value.roles.push(role("sibling-b", "worker", "auto"));
  value.execution.graph.nodes.push({
    id: "sibling-b",
    roleId: "sibling-b",
    kind: "stage",
  });
  const outcome = (
    id: string,
    from: string,
    outcomeTrigger: "success" | "failure" | "rework",
    kind: "stage" | "controller",
    to: string,
  ) => ({
    id,
    producer: "stage-outcome",
    trigger: outcomeTrigger,
    from: { kind: "stage", nodeId: from },
    to: { kind, nodeId: to },
  });
  value.execution.graph.edges = [
    value.execution.graph.edges[0]!,
    outcome("fork-b", "work", trigger, "stage", "sibling-b"),
    outcome("fork-a", "work", trigger, "stage", "recover"),
    outcome(
      "primary-return",
      "work",
      trigger === "success" ? "failure" : "success",
      "controller",
      "controller",
    ),
    ...["work", "recover", "sibling-b"].map((id) =>
      outcome(`${id}-rework`, id, "rework", "stage", id),
    ),
    ...["recover", "sibling-b"].flatMap((id) => [
      outcome(`${id}-success`, id, "success", "controller", "controller"),
      outcome(`${id}-failure`, id, "failure", "controller", "controller"),
    ]),
  ];
  return value;
}
function g3LegacyPlans() {
  const value = draft();
  const definition = agentTeamDefinitionSchema.parse(value);
  const rework = agentTeamDefinitionSchema.parse({
    ...value,
    execution: {
      ...value.execution,
      graph: {
        ...value.execution.graph,
        edges: [
          ...value.execution.graph.edges,
          ...["work", "recover"].map((id) => ({
            id: `${id}-rework`,
            producer: "stage-outcome",
            trigger: "rework",
            from: { kind: "stage", nodeId: id },
            to: { kind: "stage", nodeId: id },
          })),
        ],
      },
    },
  });
  return [
    compileAgentTeamControllerVertical({
      definition,
      requestPermissionCeiling: "full",
    }),
    compileAgentTeamControllerReworkVertical({
      definition: rework,
      requestPermissionCeiling: "full",
    }),
    compileAgentTeamControllerCyclesVertical({
      definition: rework,
      requestPermissionCeiling: "full",
    }),
  ];
}
function compileG3(value: unknown = g3FanoutDraft()) {
  return compileAgentTeamControllerFanoutVertical({
    definition: agentTeamDefinitionSchema.parse(value),
    requestPermissionCeiling: "full",
  });
}
function deepFrozen(value: unknown): void {
  if (value !== null && typeof value === "object") {
    expect(Object.isFrozen(value)).toBe(true);
    Object.values(value).forEach(deepFrozen);
  }
}
describe("G3 private fanout compiler", () => {
  it("preserves actual old3 serialized plan hashes and explicit API identities", () => {
    const serialized = g3LegacyPlans().map((plan) => JSON.stringify(plan));
    expect(
      serialized.map((value) =>
        createHash("sha256").update(value).digest("hex"),
      ),
    ).toEqual([
      "dd8fa19c25266a69f121199ddb152931f1fc2da017757a08b78abad2b5bde128",
      "79b766503cbfeb2a23050eff35147cc9af75b76f93eb2edd98f07a71480a8039",
      "e1dc6760c6c5999f8e8cdadea87d1c9db53e95beb66e9f17eeb88ffc593357fd",
    ]);
    for (const compile of [
      compileAgentTeamControllerVertical,
      compileAgentTeamControllerReworkVertical,
      compileAgentTeamControllerCyclesVertical,
    ])
      expect(() =>
        compile({
          definition: agentTeamDefinitionSchema.parse(g3FanoutDraft()),
          requestPermissionCeiling: "full",
        }),
      ).toThrow("unsupported_topology");
  });
  it.each(["success", "failure"] as const)(
    "compiles only the accepted D %s split into two canonical distinct siblings",
    (trigger) => {
      const definition = agentTeamDefinitionSchema.parse(
        g3FanoutDraft(trigger),
      );
      const before = JSON.stringify(definition);
      const plan = compileAgentTeamControllerFanoutVertical({
        definition,
        requestPermissionCeiling: "full",
      });
      expect(plan).toMatchObject({
        version: "controller-fanout-v1",
        graphVersion: 2,
        requestPermissionCeiling: "full",
        controller: { roleId: "chief", permissionMode: "accept-edits" },
        dispatch: {
          edgeId: "dispatch",
          targetNodeId: "work",
          activation: "bootstrap",
        },
        fanout: {
          trigger,
          sourceNodeId: "work",
          memberCount: 2,
          activation: "dormant-until-producing-chief-native-success",
        },
        flow: { maxConcurrentStages: 1 },
        finalization: {
          afterFork: { activation: "explicit-final-input-same-chief" },
        },
      });
      expect(plan.fanout.members).toEqual([
        {
          edgeId: "fork-a",
          ordinal: 0,
          targetNodeId: "recover",
          targetRoleId: "recovery",
        },
        {
          edgeId: "fork-b",
          ordinal: 1,
          targetNodeId: "sibling-b",
          targetRoleId: "sibling-b",
        },
      ]);
      expect(plan.stages.map((stage) => stage.roleId)).not.toContain("chief");
      expect(
        plan.outcomes
          .filter((edge) => edge.sourceNodeId !== "work")
          .every(
            (edge) =>
              edge.target.kind === "controller" &&
              edge.target.roleId === "chief" &&
              edge.verdict === "accepted",
          ),
      ).toBe(true);
      expect(JSON.stringify(definition)).toBe(before);
      deepFrozen(plan);
    },
  );
  it("requires a separate prefix final input and conditional hold after the non-fork return", () => {
    const plan = compileG3();
    expect(
      plan.outcomes.find(
        (edge) =>
          edge.sourceNodeId === plan.dispatch.targetNodeId &&
          edge.trigger !== plan.fanout.trigger,
      ),
    ).toMatchObject({
      edgeId: "primary-return",
      target: { kind: "controller", roleId: "chief" },
    });
    expect(plan.controlBudget.forkReservation.when).toBe(
      "accepted-primary-fanout-outcome",
    );
    expect(plan.finalization.withoutFork).toEqual({
      activation: "explicit-final-input-same-chief",
      when: "accepted-primary-controller-return",
      authority: "prefix-work-and-producing-chief-terminal-quiescence",
      snapshot: "strict-prefix-final-snapshot",
      reservation: "protected-prefix-final-hold-on-accepted-controller-return",
      additionalTransitions: 1,
      admission: "atomic-controller-return-and-prefix-final-hold",
      reservedControlTurns: 1,
      futureForkControlHolds: 0,
      charge: "actual-request-issued-admission-only",
      onExhaustion:
        "immutable-accepted-budget-exhausted-zero-successors-failed-settle",
    });
    expect(plan.finalization.afterFork.reservedControlTurns).toBe(1);
    expect(plan.finalization).not.toHaveProperty("reservedControlTurns");
  });
  it("keeps canonical membership hashes and every compiled byte stable under input permutations", () => {
    const value = g3FanoutDraft();
    const initial = compileG3(value);
    value.roles.reverse();
    value.execution.graph.nodes.reverse();
    value.execution.graph.edges.reverse();
    const next = compileG3(value);
    expect(JSON.stringify(next)).toBe(JSON.stringify(initial));
    expect(
      createHash("sha256")
        .update(JSON.stringify(next.fanout.members))
        .digest("hex"),
    ).toBe(
      createHash("sha256")
        .update(JSON.stringify(initial.fanout.members))
        .digest("hex"),
    );
  });
  it.each([0, 2])(
    "disables absent rework routes even with global cap %i",
    (cap) => {
      const value = g3FanoutDraft();
      value.execution.graph.edges = value.execution.graph.edges.filter(
        (edge) => edge.trigger !== "rework",
      );
      value.execution.graph.limits.maxReworksPerBranch = cap;
      const plan = compileG3(value);
      expect(plan.rework.routes).toEqual(
        ["recover", "sibling-b", "work"].map((sourceNodeId) => ({
          sourceNodeId,
          edgeId: null,
          effectiveMaxReworksPerBranch: 0,
        })),
      );
      expect(plan.rework.onDisabled).toBe("immutable-rejected-rework-disabled");
    },
  );
  it("retains only explicitly selected self-rework routes and the immutable inherited-prefix policy", () => {
    const value = g3FanoutDraft();
    value.execution.graph.edges = value.execution.graph.edges.filter(
      (edge) => edge.trigger !== "rework" || edge.from.nodeId === "recover",
    );
    const plan = compileG3(value);
    expect(plan.rework.routes).toEqual([
      {
        sourceNodeId: "recover",
        edgeId: "recover-rework",
        effectiveMaxReworksPerBranch: 2,
      },
      {
        sourceNodeId: "sibling-b",
        edgeId: null,
        effectiveMaxReworksPerBranch: 0,
      },
      { sourceNodeId: "work", edgeId: null, effectiveMaxReworksPerBranch: 0 },
    ]);
    expect(plan.rework).toMatchObject({
      inheritance: "parent-spent-prefix-once",
      continuation: "independent-sibling-remainder",
      futureReviewHold: "new-owned-hold-never-steal-sibling-or-final",
    });
  });
  it("rejects executing a present rework edge at zero budget without widening the existing v2 draft schema", () => {
    const value = g3FanoutDraft();
    value.execution.graph.limits.maxReworksPerBranch = 0;
    const definition = agentTeamDefinitionSchema.parse(value);
    expect(() =>
      compileAgentTeamControllerFanoutVertical({
        definition,
        requestPermissionCeiling: "full",
      }),
    ).toThrow("budget");
  });
  it("requires only the actual initial floor and models future fork holds without charging fake work", () => {
    const value = g3FanoutDraft();
    value.limits = { maxConcurrentExecutions: 1, maxTasks: 2, maxDepth: 1 };
    value.execution.graph.limits.maxTransitions = 1;
    value.execution.graph.limits.maxControlTurns = 2;
    const plan = compileG3(value);
    expect(plan.controlBudget).toEqual({
      initialMinimum: { tasks: 2, transitions: 1, controlTurns: 2 },
      forkReservation: {
        when: "accepted-primary-fanout-outcome",
        additionalTasks: 2,
        additionalTransitions: 2,
        memberReviewHolds: 2,
        finalHold: 1,
        totalControlHolds: 3,
        allocation: "atomic-all-selected-or-zero",
        currentReview: "already-admitted-never-charge-again",
        charge: "actual-request-issued-admission-only",
        onExhaustion: "immutable-accepted-budget-exhausted-zero-successors",
      },
      binding: "does-not-consume-control-budget",
      transportRetry: "same-admission-zero-new-spend",
    });
    expect(plan.controlBudget).not.toHaveProperty("controlTurnCount");
    value.execution.graph.limits.maxControlTurns = 1;
    expect(() => compileG3(value)).toThrow("budget");
  });
  it("requires the accepted request ceiling without inferring the chief mode", () => {
    const definition = agentTeamDefinitionSchema.parse(g3FanoutDraft());
    expect(() =>
      compileAgentTeamControllerFanoutVertical({
        definition,
        requestPermissionCeiling: "accept-edits",
      }),
    ).toThrow("permission_ceiling");
    expect(() =>
      Reflect.apply(compileAgentTeamControllerFanoutVertical, null, [
        { definition },
      ]),
    ).toThrow("permission_ceiling");
    expect(
      compileAgentTeamControllerFanoutVertical({
        definition,
        requestPermissionCeiling: "auto",
      }).controller.permissionMode,
    ).toBe("accept-edits");
  });
  it.each([
    [
      "missing fork member",
      (value: ReturnType<typeof g3FanoutDraft>) => {
        value.execution.graph.edges = value.execution.graph.edges.filter(
          (edge) => edge.id !== "fork-b",
        );
      },
    ],
    [
      "nested sibling fanout",
      (value: ReturnType<typeof g3FanoutDraft>) => {
        value.execution.graph.edges.push({
          ...value.execution.graph.edges.find(
            (edge) => edge.id === "recover-success",
          )!,
          id: "nested",
          to: { kind: "stage", nodeId: "sibling-b" },
        });
      },
    ],
    [
      "sibling cycle",
      (value: ReturnType<typeof g3FanoutDraft>) => {
        value.execution.graph.edges.find(
          (edge) => edge.id === "recover-success",
        )!.to = { kind: "stage", nodeId: "sibling-b" };
      },
    ],
    [
      "ordinary sibling self-loop",
      (value: ReturnType<typeof g3FanoutDraft>) => {
        value.execution.graph.edges.find(
          (edge) => edge.id === "recover-failure",
        )!.to = { kind: "stage", nodeId: "recover" };
      },
    ],
    [
      "non-self rework",
      (value: ReturnType<typeof g3FanoutDraft>) => {
        value.execution.graph.edges.find(
          (edge) => edge.id === "work-rework",
        )!.to = { kind: "stage", nodeId: "recover" };
      },
    ],
    [
      "mixed fork/return",
      (value: ReturnType<typeof g3FanoutDraft>) => {
        value.execution.graph.edges.find((edge) => edge.id === "fork-b")!.to = {
          kind: "controller",
          nodeId: "controller",
        };
      },
    ],
    [
      "fork back to D",
      (value: ReturnType<typeof g3FanoutDraft>) => {
        value.execution.graph.edges.find((edge) => edge.id === "fork-b")!.to = {
          kind: "stage",
          nodeId: "work",
        };
      },
    ],
    [
      "graph-role alias",
      (value: ReturnType<typeof g3FanoutDraft>) => {
        value.execution.graph.nodes.find(
          (node) => node.id === "sibling-b",
        )!.roleId = "dev";
      },
    ],
    [
      "initial fanout",
      (value: ReturnType<typeof g3FanoutDraft>) => {
        value.execution.graph.edges.push({
          id: "dispatch-extra",
          producer: "controller-dispatch",
          from: { kind: "controller", nodeId: "controller" },
          to: { kind: "stage", nodeId: "recover" },
        });
      },
    ],
    [
      "extra outcome",
      (value: ReturnType<typeof g3FanoutDraft>) => {
        value.execution.graph.edges.push({
          ...value.execution.graph.edges.find((edge) => edge.id === "fork-b")!,
          id: "extra-fork",
          to: { kind: "stage", nodeId: "work" },
        });
      },
    ],
  ] as const)(
    "rejects %s instead of selecting a partial route",
    (_label, mutate) => {
      const value = g3FanoutDraft();
      mutate(value);
      expect(() => compileG3(value)).toThrow("unsupported_topology");
    },
  );
  it("rejects explicit joins and stage concurrency beyond two", () => {
    const value = g3FanoutDraft();
    expect(() =>
      compileG3({
        ...value,
        execution: {
          ...value.execution,
          graph: {
            ...value.execution.graph,
            joins: [
              {
                nodeId: "recover",
                forkNodeId: "work",
                forkTrigger: "success",
                policy: "all-selected-arrivals",
                correlation: "fork-instance",
                onMemberCancelled: "cancel",
                onClosedBranchStop: "conflict",
              },
            ],
          },
        },
      }),
    ).toThrow("unsupported_topology");
    value.execution.graph.limits.maxConcurrentStages = 3;
    value.limits.maxConcurrentExecutions = 3;
    expect(() => compileG3(value)).toThrow("unsupported_topology");
  });
  it("does not reinterpret duplicate source routes or caller-controlled policy", () => {
    const value = g3FanoutDraft();
    expect(
      agentTeamDefinitionSchema.safeParse({
        ...value,
        execution: {
          ...value.execution,
          graph: {
            ...value.execution.graph,
            edges: [
              ...value.execution.graph.edges,
              {
                ...value.execution.graph.edges.find(
                  (edge) => edge.id === "fork-a",
                ),
                id: "duplicate-target",
              },
            ],
          },
        },
      }).success,
    ).toBe(false);
    expect(
      agentTeamDefinitionSchema.safeParse({
        ...value,
        execution: {
          ...value.execution,
          graph: {
            ...value.execution.graph,
            controllerPolicy: {
              ...value.execution.graph.controllerPolicy,
              delegationAuthority: "chief-mode",
            },
          },
        },
      }).success,
    ).toBe(false);
    const { execution: _execution, ...manual } = value;
    expect(() => compileG3(manual)).toThrow("unsupported_definition");
  });
  it("rejects manual producer conflicts through descendants without dropping graph-role fences", () => {
    const value = g3FanoutDraft();
    value.roles[0]!.delegation = {
      enabled: true,
      allowedRoleIds: ["subagent"],
      maxChildren: 1,
      maxConcurrentChildren: 1,
    };
    expect(() => compileG3(value)).toThrow("manual_producer_conflict");
    const transitive = g3FanoutDraft();
    transitive.roles.find((entry) => entry.id === "subagent")!.delegation = {
      enabled: true,
      allowedRoleIds: ["sibling-b"],
      maxChildren: 1,
      maxConcurrentChildren: 1,
    };
    expect(() => compileG3(transitive)).toThrow("manual_producer_conflict");
  });
  it("builds real stage/manual-descendant instructions without a synthetic controller task or permission widening", () => {
    const definition = agentTeamDefinitionSchema.parse(g3FanoutDraft());
    const sibling = buildAgentTeamControllerFanoutStageInstructions({
      definition,
      requestPermissionCeiling: "full",
      stageNodeId: "recover",
      descendantRoleIds: [],
    });
    expect(sibling).toEqual({
      systemPrompt: "recovery prompt",
      rules: "team rules\n\nchief rules\n\nrecovery rules",
      utf16Length: 56,
    });
    expect(
      buildAgentTeamControllerFanoutStageInstructions({
        definition,
        requestPermissionCeiling: "full",
        stageNodeId: "work",
        descendantRoleIds: ["subagent"],
      }).rules,
    ).toBe("team rules\n\nchief rules\n\ndev rules\n\nsubagent rules");
    expect(() =>
      buildAgentTeamControllerFanoutStageInstructions({
        definition,
        requestPermissionCeiling: "full",
        stageNodeId: "controller",
        descendantRoleIds: [],
      }),
    ).toThrow("unsupported_topology");
    const wider = g3FanoutDraft();
    wider.roles.find((entry) => entry.id === "subagent")!.permissionMode =
      "full";
    expect(() =>
      buildAgentTeamControllerFanoutStageInstructions({
        definition: agentTeamDefinitionSchema.parse(wider),
        requestPermissionCeiling: "full",
        stageNodeId: "work",
        descendantRoleIds: ["subagent"],
      }),
    ).toThrow("permissions");
    const large = g3FanoutDraft();
    large.instructions.rules = "t".repeat(10000);
    large.roles.forEach((entry) => {
      entry.instructions.rules = entry.id[0]!.repeat(10000);
    });
    expect(() =>
      buildAgentTeamControllerFanoutStageInstructions({
        definition: agentTeamDefinitionSchema.parse(large),
        requestPermissionCeiling: "full",
        stageNodeId: "work",
        descendantRoleIds: ["subagent"],
      }),
    ).toThrow("budget");
  });
});

describe("G3 cap2 separate feature gate", () => {
  it("pins the explicitly rebaselined R4 cap1 metadata hash after the prefix final contract correction", () => {
    const plan = compileG3();
    expect(plan.flow.maxConcurrentStages).toBe(1);
    expect(
      createHash("sha256").update(JSON.stringify(plan)).digest("hex"),
    ).toBe("a621b6b8ea21be74f82ea835f710b4d84422db66e35506d0bdb20cdd28553b90");
  });
  it("does not raise the request concurrency ceiling to admit a configured cap2", () => {
    const value = g3FanoutDraft();
    value.execution.graph.limits.maxConcurrentStages = 2;
    value.limits.maxConcurrentExecutions = 1;
    expect(agentTeamDefinitionSchema.safeParse(value).success).toBe(false);
    expect(value.limits.maxConcurrentExecutions).toBe(1);
  });
  it.each(["success", "failure"] as const)(
    "accepts configured cap2 with the same atomic %s membership and no third stage slot",
    (trigger) => {
      const value = g3FanoutDraft(trigger);
      value.execution.graph.limits.maxConcurrentStages = 2;
      const plan = compileG3(value);
      expect(plan.version).toBe("controller-fanout-v1");
      expect(plan.flow.maxConcurrentStages).toBe(2);
      expect(plan.fanout.members).toEqual(
        compileG3(g3FanoutDraft(trigger)).fanout.members,
      );
      expect(plan.controlBudget.forkReservation.totalControlHolds).toBe(3);
      expect(plan.controller.roleId).toBe("chief");
      expect(plan.fanout.memberCount).toBe(2);
    },
  );
});
