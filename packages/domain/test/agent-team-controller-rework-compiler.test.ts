import { describe, expect, it } from "vitest";
import { agentTeamDefinitionSchema } from "../src/agent-team.js";
import * as compiler from "../src/agent-team-controller-compiler.js";
const { compileAgentTeamControllerVertical } = compiler;
function role(
  id: string,
  kind: "orchestrator" | "worker",
  permissionMode: "accept-edits" | "auto" | "full",
) {
  const allowedRoleIds: string[] = [];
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
      allowedRoleIds,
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

const legacyCompiledLiteral =
  '{"version":"controller-sequential-v1","graphVersion":2,"controller":{"nodeId":"controller","roleId":"chief","permissionMode":"accept-edits"},"requestPermissionCeiling":"full","dispatch":{"edgeId":"dispatch","targetNodeId":"work","targetRoleId":"dev","producer":"controller-dispatch","activation":"bootstrap"},"stages":[{"nodeId":"work","roleId":"dev","permissionMode":"auto","successEdgeId":"work-success","failureEdgeId":"work-failure"},{"nodeId":"recover","roleId":"recovery","permissionMode":"auto","successEdgeId":"recover-success","failureEdgeId":"recover-failure"}],"returns":[{"edgeId":"work-success","sourceNodeId":"work","effect":"reuse-current-review"},{"edgeId":"recover-success","sourceNodeId":"recover","effect":"reuse-current-review"},{"edgeId":"recover-failure","sourceNodeId":"recover","effect":"reuse-current-review"}],"recovery":{"edgeId":"work-failure","targetNodeId":"recover","targetRoleId":"recovery"},"finalization":{"preferred":"same-current-review","fallback":"explicit-final-input","authority":"exact-input-epoch-membership-quiescence","reservedControlTurns":4}}';
function reworkDraft(maxReworks = 1) {
  const value = draft();
  value.execution.graph.limits.maxReworksPerBranch = maxReworks;
  for (const nodeId of ["work", "recover"])
    value.execution.graph.edges.push({
      id: nodeId + "-rework",
      producer: "stage-outcome",
      trigger: "rework",
      from: { kind: "stage", nodeId },
      to: { kind: "stage", nodeId },
    });
  return value;
}
function compileRework(value = reworkDraft()) {
  const definition = agentTeamDefinitionSchema.parse(value);
  const implementation =
    compiler.compileAgentTeamControllerReworkVertical ??
    compiler.compileAgentTeamControllerVertical;
  const plan = implementation({ definition, requestPermissionCeiling: "full" });
  expect(plan.version).toBe("controller-sequential-rework-v1");
  if (plan.version !== "controller-sequential-rework-v1")
    throw new Error(
      "Explicit rejected-review compiler capability is unavailable",
    );
  return plan;
}
describe("versioned sequential rejected-report rework compiler", () => {
  it("preserves literal v1 compiled output and hash without reinterpreting accepted snapshots", async () => {
    const plan = compile();
    expect(JSON.stringify(plan)).toBe(legacyCompiledLiteral);
    const hash = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(plan)),
    );
    expect(
      [...new Uint8Array(hash)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
    ).toBe("dd8fa19c25266a69f121199ddb152931f1fc2da017757a08b78abad2b5bde128");
    const input = agentTeamDefinitionSchema.parse(draft());
    const bytes = JSON.stringify(input);
    compileAgentTeamControllerVertical({
      definition: input,
      requestPermissionCeiling: "full",
    });
    expect(JSON.stringify(input)).toBe(bytes);
    expect(() =>
      compiler.compileAgentTeamControllerVertical({
        definition: agentTeamDefinitionSchema.parse(reworkDraft()),
        requestPermissionCeiling: "full",
      }),
    ).toThrow("unsupported_topology");
  });
  it("compiles explicit D/F self-rework routes under a distinct capability and one initial-D flow branch", () => {
    const value = agentTeamDefinitionSchema.parse(reworkDraft());
    const bytes = JSON.stringify(value);
    const plan = compileRework();
    expect(plan.rework).toEqual({
      producer: "explicit-rejected-review",
      verdict: "rejected",
      terminalStates: ["succeeded", "failed"],
      branchRoot: "initial-dispatch-stage",
      activation: "new-stage-task",
      maxConcurrentStages: 1,
      maxReworksPerBranch: 1,
      onExhaustion: "immutable-rejected-budget-exhausted",
      routes: [
        {
          edgeId: "work-rework",
          sourceNodeId: "work",
          targetNodeId: "work",
          targetRoleId: "dev",
        },
        {
          edgeId: "recover-rework",
          sourceNodeId: "recover",
          targetNodeId: "recover",
          targetRoleId: "recovery",
        },
      ],
    });
    expect(plan.dispatch).toEqual(compile().dispatch);
    expect(plan.stages).toEqual(compile().stages);
    expect(plan.returns).toEqual(compile().returns);
    expect(plan.recovery).toEqual(compile().recovery);
    expect(plan.finalization).toEqual(compile().finalization);
    expect(JSON.stringify(value)).toBe(bytes);
    for (const value of [
      plan,
      plan.rework,
      plan.rework.terminalStates,
      plan.rework.routes,
      ...plan.rework.routes,
    ])
      expect(Object.isFrozen(value)).toBe(true);
  });
  it.each([0, 1])(
    "freezes maxReworksPerBranch=%s as a real rework policy rather than changing old graph limits",
    (maximum) => {
      const value = reworkDraft(maximum);
      const plan = compileRework(value);
      expect(plan.rework.maxReworksPerBranch).toBe(maximum);
      expect(value.execution.graph.limits.maxVisitsPerNode).toBe(3);
      expect(value.execution.graph.limits.maxTraversalsPerEdge).toBe(2);
      expect(value.execution.graph.limits.maxControlTurns).toBe(8);
    },
  );
  it("classifies max0 as exhausted without proposing a stage target", () => {
    const plan = compileRework(reworkDraft(0));
    const result = compiler.classifyAgentTeamControllerReworkLimit?.({
      compiled: plan,
      sourceNodeId: "work",
      committedReworks: 0,
    });
    expect(result).toEqual({
      kind: "budget-exhausted",
      reason: "max-reworks-per-branch",
      edgeId: "work-rework",
      sourceNodeId: "work",
      committedReworks: 0,
      maximum: 0,
    });
    expect(result).not.toHaveProperty("route");
    expect(result).not.toHaveProperty("targetTaskId");
  });
  it("allows the first max1 rework and exhausts both D and later F against the same committed branch count", () => {
    const plan = compileRework(reworkDraft(1));
    const first = compiler.classifyAgentTeamControllerReworkLimit?.({
      compiled: plan,
      sourceNodeId: "work",
      committedReworks: 0,
    });
    expect(first).toEqual({
      kind: "within-rework-limit",
      route: plan.rework.routes[0],
      nextReworkOrdinal: 1,
    });
    for (const sourceNodeId of ["work", "recover"]) {
      const args = { compiled: plan, sourceNodeId, committedReworks: 1 };
      const exhausted = compiler.classifyAgentTeamControllerReworkLimit?.(args);
      expect(exhausted).toMatchObject({
        kind: "budget-exhausted",
        reason: "max-reworks-per-branch",
        sourceNodeId,
        committedReworks: 1,
        maximum: 1,
      });
      expect(compiler.classifyAgentTeamControllerReworkLimit?.(args)).toEqual(
        exhausted,
      );
      expect(exhausted).not.toHaveProperty("route");
    }
  });
  it.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects malformed observed count %s instead of treating it as fresh branch capacity",
    (committedReworks) => {
      const plan = compileRework();
      expect(() =>
        compiler.classifyAgentTeamControllerReworkLimit?.({
          compiled: plan,
          sourceNodeId: "work",
          committedReworks,
        }),
      ).toThrow("budget");
    },
  );
  it.each([
    "partial",
    "cross-stage",
    "controller-target",
    "multiple",
    "cap2",
    "missing-all",
  ])(
    "rejects unsupported %s instead of manufacturing a rework route",
    (kind) => {
      const value = reworkDraft();
      if (kind === "partial")
        value.execution.graph.edges = value.execution.graph.edges.filter(
          (edge) => edge.id !== "recover-rework",
        );
      if (kind === "cross-stage")
        value.execution.graph.edges.find(
          (edge) => edge.id === "work-rework",
        )!.to = { kind: "stage", nodeId: "recover" };
      if (kind === "controller-target")
        value.execution.graph.edges.find(
          (edge) => edge.id === "work-rework",
        )!.to = { kind: "controller", nodeId: "controller" };
      if (kind === "multiple")
        value.execution.graph.edges.push({
          id: "second-rework",
          producer: "stage-outcome",
          trigger: "rework",
          from: { kind: "stage", nodeId: "work" },
          to: { kind: "stage", nodeId: "recover" },
        });
      if (kind === "cap2") value.execution.graph.limits.maxConcurrentStages = 2;
      if (kind === "missing-all")
        value.execution.graph.edges = value.execution.graph.edges.filter(
          (edge) => edge.trigger !== "rework",
        );
      expect(() => compileRework(value)).toThrow("unsupported_topology");
    },
  );
  it("preserves transitive manual-producer and permission-ceiling guards in the explicit new capability", () => {
    const conflicting = reworkDraft();
    conflicting.roles[3]!.delegation = {
      enabled: true,
      allowedRoleIds: ["recovery"],
      maxChildren: 1,
      maxConcurrentChildren: 1,
    };
    expect(() => compileRework(conflicting)).toThrow(
      "manual_producer_conflict",
    );
    const implementation =
      compiler.compileAgentTeamControllerReworkVertical ??
      compiler.compileAgentTeamControllerVertical;
    expect(() =>
      implementation({
        definition: agentTeamDefinitionSchema.parse(reworkDraft()),
        requestPermissionCeiling: "accept-edits",
      }),
    ).toThrow("permission_ceiling");
  });
  it("builds explicit new-version D/S instructions through the existing inherited role and permission path", () => {
    compileRework();
    const definition = agentTeamDefinitionSchema.parse(reworkDraft());
    const implementation =
      compiler.buildAgentTeamControllerReworkStageInstructions ??
      compiler.buildAgentTeamControllerStageInstructions;
    expect(
      implementation({
        definition,
        requestPermissionCeiling: "full",
        stageNodeId: "work",
        descendantRoleIds: ["subagent"],
      }),
    ).toMatchObject({
      systemPrompt: "subagent prompt",
      rules: "team rules\n\nchief rules\n\ndev rules\n\nsubagent rules",
    });
    expect(() =>
      implementation({
        definition,
        requestPermissionCeiling: "full",
        stageNodeId: "work",
        descendantRoleIds: ["recovery"],
      }),
    ).toThrow("does not allow");
  });
});
