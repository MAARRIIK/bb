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

const reworkLiteralHash =
  "547312e542cf4a145633bf3a5232bf12d74f15b814eff69093e4fdd28c54a048";
function cyclesDraft() {
  const value = reworkDraft(1);
  value.execution.graph.edges.find((edge) => edge.id === "work-success")!.to = {
    kind: "stage",
    nodeId: "recover",
  };
  value.execution.graph.edges.find((edge) => edge.id === "work-failure")!.to = {
    kind: "controller",
    nodeId: "controller",
  };
  value.execution.graph.edges.find(
    (edge) => edge.id === "recover-success",
  )!.to = { kind: "stage", nodeId: "work" };
  return value;
}
function oneStageDraft() {
  const value = cyclesDraft();
  value.execution.graph.nodes = value.execution.graph.nodes.filter(
    (node) => node.id !== "recover",
  );
  value.execution.graph.edges = value.execution.graph.edges.filter(
    (edge) => edge.from.nodeId !== "recover",
  );
  value.execution.graph.edges.find((edge) => edge.id === "work-success")!.to = {
    kind: "stage",
    nodeId: "work",
  };
  return value;
}
function compileCycles(
  value = cyclesDraft(),
  requestPermissionCeiling: "full" | "accept-edits" = "full",
) {
  const implementation =
    compiler.compileAgentTeamControllerCyclesVertical ??
    compiler.compileAgentTeamControllerReworkVertical;
  const result = implementation({
    definition: agentTeamDefinitionSchema.parse(value),
    requestPermissionCeiling,
  });
  expect(result.version).toBe("controller-sequential-cycles-v1");
  if (result.version !== "controller-sequential-cycles-v1")
    throw new Error("Ordinary accepted cycle capability is unavailable");
  return result;
}
async function sha256(value: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

describe("versioned sequential accepted-outcome cycles compiler", () => {
  it("preserves both existing compiler literal hashes and input bytes", async () => {
    expect(JSON.stringify(compile())).toBe(legacyCompiledLiteral);
    expect(await sha256(JSON.stringify(compile()))).toBe(
      "dd8fa19c25266a69f121199ddb152931f1fc2da017757a08b78abad2b5bde128",
    );
    const definition = agentTeamDefinitionSchema.parse(reworkDraft());
    const bytes = JSON.stringify(definition);
    const old = compiler.compileAgentTeamControllerReworkVertical({
      definition,
      requestPermissionCeiling: "full",
    });
    expect(await sha256(JSON.stringify(old))).toBe(reworkLiteralHash);
    expect(JSON.stringify(definition)).toBe(bytes);
    expect(() =>
      compiler.compileAgentTeamControllerVertical({
        definition: agentTeamDefinitionSchema.parse(cyclesDraft()),
        requestPermissionCeiling: "full",
      }),
    ).toThrow("unsupported_topology");
    expect(() =>
      compiler.compileAgentTeamControllerReworkVertical({
        definition: agentTeamDefinitionSchema.parse(cyclesDraft()),
        requestPermissionCeiling: "full",
      }),
    ).toThrow("unsupported_topology");
  });
  it("compiles a well-formed ordinary accepted A→B→A cycle currently rejected by the old producer capability", () => {
    const value = cyclesDraft();
    const bytes = JSON.stringify(value);
    const result = compileCycles(value);
    expect(result.outcomes).toEqual([
      {
        edgeId: "recover-failure",
        sourceNodeId: "recover",
        trigger: "failure",
        target: { kind: "controller", nodeId: "controller", roleId: "chief" },
        verdict: "accepted",
      },
      {
        edgeId: "recover-success",
        sourceNodeId: "recover",
        trigger: "success",
        target: { kind: "stage", nodeId: "work", roleId: "dev" },
        verdict: "accepted",
      },
      {
        edgeId: "work-failure",
        sourceNodeId: "work",
        trigger: "failure",
        target: { kind: "controller", nodeId: "controller", roleId: "chief" },
        verdict: "accepted",
      },
      {
        edgeId: "work-success",
        sourceNodeId: "work",
        trigger: "success",
        target: { kind: "stage", nodeId: "recover", roleId: "recovery" },
        verdict: "accepted",
      },
    ]);
    expect(result.stages.map((stage) => stage.nodeId)).toEqual([
      "recover",
      "work",
    ]);
    expect(result.rework.routes.map((route) => route.edgeId)).toEqual([
      "recover-rework",
      "work-rework",
    ]);
    expect(result.flow).toEqual({
      outcomeAuthority: "explicit-verified-controller-business-outcome",
      branchRoot: "initial-dispatch-stage",
      businessSpecification: "exact-initial-dispatch-task-prompt",
      ordinaryActivation: "new-stage-task",
      incomingContext: "exact-verified-predecessor",
      reworkActivation: "preserve-source-ordinary-activation",
      maxConcurrentStages: 1,
      onAcceptedExhaustion: "immutable-accepted-budget-exhausted",
    });
    expect(JSON.stringify(value)).toBe(bytes);
    for (const part of [
      result,
      result.outcomes,
      ...result.outcomes,
      ...result.outcomes.map((route) => route.target),
      result.stages,
      ...result.stages,
      result.rework,
      result.rework.routes,
      ...result.rework.routes,
      result.flow,
      result.finalization,
    ])
      expect(Object.isFrozen(part)).toBe(true);
  });
  it("keeps accepted success and failure self-cycles distinct from rejected self-rework and permits closed bounded cycles", () => {
    const value = oneStageDraft();
    value.execution.graph.edges.find((edge) => edge.id === "work-failure")!.to =
      { kind: "stage", nodeId: "work" };
    const result = compileCycles(value);
    expect(
      result.outcomes.map((edge) => [
        edge.trigger,
        edge.target.nodeId,
        edge.verdict,
      ]),
    ).toEqual([
      ["failure", "work", "accepted"],
      ["success", "work", "accepted"],
    ]);
    expect(result.rework).toMatchObject({
      verdict: "rejected",
      branchRoot: "initial-dispatch-stage",
      maxReworksPerBranch: 1,
    });
    expect(result.rework.routes).toEqual([
      {
        edgeId: "work-rework",
        sourceNodeId: "work",
        targetNodeId: "work",
        targetRoleId: "dev",
      },
    ]);
  });
  it("uses arbitrary node and edge identities with stable output independent of declaration ordering", () => {
    const value = cyclesDraft();
    const names = new Map([
      ["controller", "chief-position"],
      ["work", "zeta-stage"],
      ["recover", "alpha-stage"],
    ]);
    for (const node of value.execution.graph.nodes)
      node.id = names.get(node.id)!;
    value.execution.graph.entryNodeId = "chief-position";
    for (const edge of value.execution.graph.edges) {
      edge.id = "id-" + edge.id;
      edge.from.nodeId = names.get(edge.from.nodeId)!;
      edge.to.nodeId = names.get(edge.to.nodeId)!;
    }
    const first = compileCycles(value);
    value.execution.graph.nodes.reverse();
    value.execution.graph.edges.reverse();
    expect(compileCycles(value)).toEqual(first);
    expect(first.dispatch.targetNodeId).toBe("zeta-stage");
    expect(
      first.outcomes.find((route) => route.edgeId === "id-work-success")!.target
        .nodeId,
    ).toBe("alpha-stage");
  });
  it.each([0, 1])(
    "freezes one shared rework budget max%s without resetting it on ordinary cycle routes",
    (maximum) => {
      const value = cyclesDraft();
      value.execution.graph.limits.maxReworksPerBranch = maximum;
      const result = compileCycles(value);
      expect(result.rework.maxReworksPerBranch).toBe(maximum);
      expect(result.flow.branchRoot).toBe(result.rework.branchRoot);
      expect(result).not.toHaveProperty("recovery");
      expect(result.finalization).not.toHaveProperty("reservedControlTurns");
    },
  );
  it("requires only actual initial admission floors rather than hypothetical all-stage or final headroom", () => {
    const value = cyclesDraft();
    value.limits.maxTasks = 2;
    value.execution.graph.limits.maxTransitions = 1;
    value.execution.graph.limits.maxControlTurns = 2;
    expect(compileCycles(value).stages).toHaveLength(2);
    value.limits.maxTasks = 1;
    expect(() => agentTeamDefinitionSchema.parse(value)).toThrow(
      "Graph execution requires one control task and at least one depth-one stage",
    );
    value.limits.maxTasks = 2;
    value.execution.graph.limits.maxControlTurns = 1;
    expect(() => compileCycles(value)).toThrow("budget");
  });
  it.each([
    "cap2",
    "missing-success",
    "missing-rework",
    "cross-rework",
    "controller-rework",
    "unreachable",
    "extra-stage",
    "redispatch",
  ])(
    "rejects %s instead of silently expanding the first cycle capability",
    (kind) => {
      const value = cyclesDraft();
      if (kind === "cap2") value.execution.graph.limits.maxConcurrentStages = 2;
      if (kind === "missing-success")
        value.execution.graph.edges = value.execution.graph.edges.filter(
          (edge) => edge.id !== "work-success",
        );
      if (kind === "missing-rework")
        value.execution.graph.edges = value.execution.graph.edges.filter(
          (edge) => edge.id !== "work-rework",
        );
      if (kind === "cross-rework")
        value.execution.graph.edges.find(
          (edge) => edge.id === "work-rework",
        )!.to = { kind: "stage", nodeId: "recover" };
      if (kind === "controller-rework")
        value.execution.graph.edges.find(
          (edge) => edge.id === "work-rework",
        )!.to = { kind: "controller", nodeId: "controller" };
      if (kind === "unreachable")
        value.execution.graph.edges.find(
          (edge) => edge.id === "work-success",
        )!.to = { kind: "stage", nodeId: "work" };
      if (kind === "extra-stage")
        value.execution.graph.nodes.push({
          id: "third",
          roleId: "subagent",
          kind: "stage",
        });
      if (kind === "redispatch")
        value.execution.graph.edges.push({
          id: "second-dispatch",
          producer: "controller-dispatch",
          from: { kind: "controller", nodeId: "controller" },
          to: { kind: "stage", nodeId: "recover" },
        });
      expect(() => compileCycles(value)).toThrow("unsupported_topology");
    },
  );
  it("preserves current transitive manual-producer and permission guards", () => {
    expect(() => compileCycles(cyclesDraft(), "accept-edits")).toThrow(
      "permission_ceiling",
    );
    const value = cyclesDraft();
    value.roles[3]!.delegation = {
      enabled: true,
      allowedRoleIds: ["recovery"],
      maxChildren: 1,
      maxConcurrentChildren: 1,
    };
    expect(() => compileCycles(value)).toThrow("manual_producer_conflict");
  });
  it("inherits current stage/descendant instructions without injecting user chat as a business specification", () => {
    compileCycles();
    const definition = agentTeamDefinitionSchema.parse(cyclesDraft());
    const implementation =
      compiler.buildAgentTeamControllerCyclesStageInstructions ??
      compiler.buildAgentTeamControllerReworkStageInstructions;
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
  it("keeps schema admission and defensive compiler depth guards for the first actual stage", () => {
    const value = cyclesDraft();
    const definition = agentTeamDefinitionSchema.parse(value);
    value.limits.maxDepth = 0;
    expect(() => agentTeamDefinitionSchema.parse(value)).toThrow(
      "Graph execution requires one control task and at least one depth-one stage",
    );
    const implementation =
      compiler.compileAgentTeamControllerCyclesVertical ??
      compiler.compileAgentTeamControllerReworkVertical;
    expect(() =>
      implementation({
        definition: {
          ...definition,
          limits: { ...definition.limits, maxDepth: 0 },
        },
        requestPermissionCeiling: "full",
      }),
    ).toThrow("budget");
  });
  it("reuses the existing classifier on the new compiled policy and one shared branch count", () => {
    const compiled = compileCycles();
    expect(
      compiler.classifyAgentTeamControllerReworkLimit({
        compiled,
        sourceNodeId: "work",
        committedReworks: 0,
      }),
    ).toEqual({
      kind: "within-rework-limit",
      route: compiled.rework.routes.find(
        (route) => route.sourceNodeId === "work",
      ),
      nextReworkOrdinal: 1,
    });
    for (const sourceNodeId of ["work", "recover"]) {
      const args = { compiled, sourceNodeId, committedReworks: 1 };
      const exhausted = compiler.classifyAgentTeamControllerReworkLimit(args);
      expect(exhausted).toMatchObject({
        kind: "budget-exhausted",
        reason: "max-reworks-per-branch",
        sourceNodeId,
        committedReworks: 1,
        maximum: 1,
      });
      expect(exhausted).not.toHaveProperty("route");
      expect(compiler.classifyAgentTeamControllerReworkLimit(args)).toEqual(
        exhausted,
      );
    }
    const value = cyclesDraft();
    value.execution.graph.limits.maxReworksPerBranch = 0;
    expect(
      compiler.classifyAgentTeamControllerReworkLimit({
        compiled: compileCycles(value),
        sourceNodeId: "recover",
        committedReworks: 0,
      }),
    ).toMatchObject({ kind: "budget-exhausted", maximum: 0 });
  });
});
