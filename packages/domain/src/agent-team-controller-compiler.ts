import {
  assertAgentTeamDelegation,
  isAgentTeamControllerGraphDefinition,
  type AgentTeamDefinition,
  type AgentTeamControllerGraphDefinition,
  type AgentTeamRole,
} from "./agent-team.js";
import {
  permissionModeRank,
  permissionModeSchema,
  type PermissionMode,
} from "./shared-types.js";

type CompileCode =
  | "unsupported_definition"
  | "unsupported_topology"
  | "manual_producer_conflict"
  | "permission_ceiling"
  | "budget";
export class AgentTeamControllerCompileError extends Error {
  constructor(readonly code: CompileCode) {
    super("Agent team controller vertical: " + code);
    this.name = "AgentTeamControllerCompileError";
  }
}
function fail(code: CompileCode): never {
  throw new AgentTeamControllerCompileError(code);
}
function role(definition: AgentTeamDefinition, id: string): AgentTeamRole {
  const found = definition.roles.find((candidate) => candidate.id === id);
  return found ?? fail("unsupported_topology");
}

export function compileAgentTeamControllerVertical(args: {
  definition: AgentTeamDefinition;
  requestPermissionCeiling: PermissionMode;
}) {
  const definition = args.definition;
  const ceiling = permissionModeSchema.safeParse(args.requestPermissionCeiling);
  if (!ceiling.success) fail("permission_ceiling");
  if (!isAgentTeamControllerGraphDefinition(definition) || definition.workspacePolicy !== undefined)
    fail("unsupported_definition");
  const graph = definition.execution.graph;
  const controllers = graph.nodes.filter((node) => node.kind === "controller");
  const controller = controllers[0];
  if (
    controllers.length !== 1 ||
    controller === undefined ||
    controller.id !== graph.entryNodeId ||
    controller.roleId !== definition.entryRoleId
  )
    fail("unsupported_topology");
  const chief = role(definition, controller.roleId);
  if (chief.delegation.enabled) fail("manual_producer_conflict");
  if (graph.joins.length > 0) fail("unsupported_topology");
  if (
    permissionModeRank(chief.permissionMode) > permissionModeRank(ceiling.data)
  )
    fail("permission_ceiling");
  const dispatches = graph.edges.filter(
    (edge) => edge.producer === "controller-dispatch",
  );
  if (dispatches.length !== 1) fail("unsupported_topology");
  const dispatch = dispatches[0]!;
  if (dispatch.from.nodeId !== controller.id) fail("unsupported_topology");
  const primary = graph.nodes.find((node) => node.id === dispatch.to.nodeId);
  if (primary?.kind !== "stage" || primary.roleId === chief.id)
    fail("unsupported_topology");
  const outcomes = graph.edges.filter(
    (edge) => edge.producer === "stage-outcome",
  );
  if (outcomes.some((edge) => edge.trigger === "rework"))
    fail("unsupported_topology");
  const outcome = (nodeId: string, trigger: "success" | "failure") => {
    const matching = outcomes.filter(
      (edge) => edge.from.nodeId === nodeId && edge.trigger === trigger,
    );
    if (matching.length !== 1) fail("unsupported_topology");
    return matching[0]!;
  };
  const primarySuccess = outcome(primary.id, "success");
  const primaryFailure = outcome(primary.id, "failure");
  if (
    primarySuccess.to.kind !== "controller" ||
    primarySuccess.to.nodeId !== controller.id
  )
    fail("unsupported_topology");
  const recovery =
    primaryFailure.to.kind === "stage"
      ? graph.nodes.find((node) => node.id === primaryFailure.to.nodeId)
      : null;
  if (recovery === undefined || recovery?.id === primary.id)
    fail("unsupported_topology");
  const selected = recovery === null ? [primary] : [primary, recovery];
  if (
    graph.nodes.length !== selected.length + 1 ||
    graph.edges.length !== (recovery === null ? 3 : 5)
  )
    fail("unsupported_topology");
  const selectedRoles = new Set([chief.id]);
  for (const stage of selected) {
    if (stage.kind !== "stage" || selectedRoles.has(stage.roleId))
      fail("unsupported_topology");
    selectedRoles.add(stage.roleId);
    const target = role(definition, stage.roleId);
    if (target.kind !== "worker") fail("unsupported_topology");
    if (
      permissionModeRank(target.permissionMode) >
      permissionModeRank(ceiling.data)
    )
      fail("permission_ceiling");
  }
  const stages = selected.map((stage) => {
    const success = outcome(stage.id, "success");
    const failure = outcome(stage.id, "failure");
    if (stage.id !== primary.id) {
      for (const edge of [success, failure])
        if (edge.to.kind !== "controller" || edge.to.nodeId !== controller.id)
          fail("unsupported_topology");
    } else if (
      recovery === null &&
      (failure.to.kind !== "controller" || failure.to.nodeId !== controller.id)
    ) {
      fail("unsupported_topology");
    }
    return Object.freeze({
      nodeId: stage.id,
      roleId: stage.roleId,
      permissionMode: role(definition, stage.roleId).permissionMode,
      successEdgeId: success.id,
      failureEdgeId: failure.id,
    });
  });
  const pendingRoles = selected.map((stage) => stage.roleId);
  const visited = new Set<string>();
  while (pendingRoles.length > 0) {
    const id = pendingRoles.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const target of role(definition, id).delegation.allowedRoleIds) {
      if (selectedRoles.has(target)) fail("manual_producer_conflict");
      pendingRoles.push(target);
    }
  }
  const fallbackControlTurns = recovery === null ? 3 : 4;
  if (
    definition.limits.maxTasks < selected.length + 1 ||
    graph.limits.maxTransitions < (recovery === null ? 2 : 3) ||
    graph.limits.maxControlTurns < fallbackControlTurns
  )
    fail("budget");
  return Object.freeze({
    version: "controller-sequential-v1" as const,
    graphVersion: 2 as const,
    controller: Object.freeze({
      nodeId: controller.id,
      roleId: chief.id,
      permissionMode: chief.permissionMode,
    }),
    requestPermissionCeiling: ceiling.data,
    dispatch: Object.freeze({
      edgeId: dispatch.id,
      targetNodeId: primary.id,
      targetRoleId: primary.roleId,
      producer: "controller-dispatch" as const,
      activation: "bootstrap" as const,
    }),
    stages: Object.freeze(stages),
    returns: Object.freeze(
      outcomes
        .filter((edge) => edge.to.kind === "controller")
        .map((edge) =>
          Object.freeze({
            edgeId: edge.id,
            sourceNodeId: edge.from.nodeId,
            effect: "reuse-current-review" as const,
          }),
        ),
    ),
    recovery:
      recovery === null
        ? null
        : Object.freeze({
            edgeId: primaryFailure.id,
            targetNodeId: recovery.id,
            targetRoleId: recovery.roleId,
          }),
    finalization: Object.freeze({
      preferred: "same-current-review" as const,
      fallback: "explicit-final-input" as const,
      authority: "exact-input-epoch-membership-quiescence" as const,
      reservedControlTurns: fallbackControlTurns,
    }),
  });
}
export type AgentTeamCompiledControllerVertical = ReturnType<
  typeof compileAgentTeamControllerVertical
>;

export function buildAgentTeamControllerStageInstructions(args: {
  definition: AgentTeamDefinition;
  requestPermissionCeiling: PermissionMode;
  stageNodeId: string;
  descendantRoleIds: readonly string[];
}): { systemPrompt: string; rules: string; utf16Length: number } {
  const compiled = compileAgentTeamControllerVertical(args);
  const stage = compiled.stages.find(
    (candidate) => candidate.nodeId === args.stageNodeId,
  );
  if (stage === undefined) fail("unsupported_topology");
  if (args.descendantRoleIds.length + 1 > args.definition.limits.maxDepth)
    fail("budget");
  const path = [compiled.controller.roleId, stage.roleId];
  let parent = stage.roleId;
  let ceiling = stage.permissionMode;
  for (const [index, child] of args.descendantRoleIds.entries()) {
    assertAgentTeamDelegation({
      definition: args.definition,
      parentRoleId: parent,
      childRoleId: child,
      depth: index + 2,
      permissionCeiling: ceiling,
    });
    path.push(child);
    parent = child;
    ceiling = role(args.definition, child).permissionMode;
  }
  const target = role(args.definition, parent);
  const rules = [
    args.definition.instructions.rules,
    ...path.map((id) => role(args.definition, id).instructions.rules),
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
  const utf16Length = [target.instructions.systemPrompt, rules]
    .filter((part) => part.length > 0)
    .join("\n\n").length;
  if (utf16Length > 32_768) fail("budget");
  return Object.freeze({
    systemPrompt: target.instructions.systemPrompt,
    rules,
    utf16Length,
  });
}

function withoutControllerReworkEdges(
  definition: AgentTeamControllerGraphDefinition,
): AgentTeamControllerGraphDefinition {
  return {
    ...definition,
    execution: {
      ...definition.execution,
      graph: {
        ...definition.execution.graph,
        edges: definition.execution.graph.edges.filter(
          (edge) =>
            edge.producer !== "stage-outcome" || edge.trigger !== "rework",
        ),
      },
    },
  };
}

export function compileAgentTeamControllerReworkVertical(args: {
  definition: AgentTeamDefinition;
  requestPermissionCeiling: PermissionMode;
}) {
  const definition = args.definition;
  if (!isAgentTeamControllerGraphDefinition(definition) || definition.workspacePolicy !== undefined)
    fail("unsupported_definition");
  const graph = definition.execution.graph;
  const reworks = graph.edges.filter(
    (edge) => edge.producer === "stage-outcome" && edge.trigger === "rework",
  );
  if (graph.limits.maxConcurrentStages !== 1 || reworks.length === 0)
    fail("unsupported_topology");
  const base = compileAgentTeamControllerVertical({
    definition: withoutControllerReworkEdges(definition),
    requestPermissionCeiling: args.requestPermissionCeiling,
  });
  if (reworks.length !== base.stages.length) fail("unsupported_topology");
  const routes = base.stages.map((stage) => {
    const matching = reworks.filter(
      (edge) => edge.from.nodeId === stage.nodeId,
    );
    const edge = matching[0];
    if (
      matching.length !== 1 ||
      edge === undefined ||
      edge.to.kind !== "stage" ||
      edge.to.nodeId !== stage.nodeId
    )
      fail("unsupported_topology");
    return Object.freeze({
      edgeId: edge.id,
      sourceNodeId: stage.nodeId,
      targetNodeId: stage.nodeId,
      targetRoleId: stage.roleId,
    });
  });
  return Object.freeze({
    ...base,
    version: "controller-sequential-rework-v1" as const,
    rework: Object.freeze({
      producer: "explicit-rejected-review" as const,
      verdict: "rejected" as const,
      terminalStates: Object.freeze(["succeeded", "failed"] as const),
      branchRoot: "initial-dispatch-stage" as const,
      activation: "new-stage-task" as const,
      maxConcurrentStages: 1 as const,
      maxReworksPerBranch: graph.limits.maxReworksPerBranch,
      onExhaustion: "immutable-rejected-budget-exhausted" as const,
      routes: Object.freeze(routes),
    }),
  });
}

export type AgentTeamCompiledControllerReworkVertical = ReturnType<
  typeof compileAgentTeamControllerReworkVertical
>;

export function classifyAgentTeamControllerReworkLimit(args: {
  compiled: Pick<AgentTeamCompiledControllerReworkVertical, "rework">;
  sourceNodeId: string;
  committedReworks: number;
}) {
  if (!Number.isSafeInteger(args.committedReworks) || args.committedReworks < 0)
    fail("budget");
  const route = args.compiled.rework.routes.find(
    (candidate) => candidate.sourceNodeId === args.sourceNodeId,
  );
  if (route === undefined) fail("unsupported_topology");
  const maximum = args.compiled.rework.maxReworksPerBranch;
  if (args.committedReworks >= maximum)
    return Object.freeze({
      kind: "budget-exhausted" as const,
      reason: "max-reworks-per-branch" as const,
      edgeId: route.edgeId,
      sourceNodeId: route.sourceNodeId,
      committedReworks: args.committedReworks,
      maximum,
    });
  return Object.freeze({
    kind: "within-rework-limit" as const,
    route,
    nextReworkOrdinal: args.committedReworks + 1,
  });
}

export function buildAgentTeamControllerReworkStageInstructions(args: {
  definition: AgentTeamDefinition;
  requestPermissionCeiling: PermissionMode;
  stageNodeId: string;
  descendantRoleIds: readonly string[];
}): { systemPrompt: string; rules: string; utf16Length: number } {
  if (!isAgentTeamControllerGraphDefinition(args.definition))
    fail("unsupported_definition");
  compileAgentTeamControllerReworkVertical(args);
  return buildAgentTeamControllerStageInstructions({
    ...args,
    definition: withoutControllerReworkEdges(args.definition),
  });
}
export function compileAgentTeamControllerCyclesVertical(args: {
  definition: AgentTeamDefinition;
  requestPermissionCeiling: PermissionMode;
}) {
  const definition = args.definition;
  const ceiling = permissionModeSchema.safeParse(args.requestPermissionCeiling);
  if (!ceiling.success) fail("permission_ceiling");
  if (!isAgentTeamControllerGraphDefinition(definition) || definition.workspacePolicy !== undefined)
    fail("unsupported_definition");
  const graph = definition.execution.graph;
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const controllers = graph.nodes.filter((node) => node.kind === "controller");
  const controller = controllers[0];
  const stages = graph.nodes
    .filter((node) => node.kind === "stage")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (
    controllers.length !== 1 ||
    controller === undefined ||
    controller.id !== graph.entryNodeId ||
    controller.roleId !== definition.entryRoleId ||
    stages.length < 1 ||
    stages.length > 2 ||
    graph.limits.maxConcurrentStages !== 1 ||
    graph.joins.length !== 0
  )
    fail("unsupported_topology");
  const chief = role(definition, controller.roleId);
  if (chief.delegation.enabled) fail("manual_producer_conflict");
  const dispatches = graph.edges.filter(
    (edge) => edge.producer === "controller-dispatch",
  );
  const dispatch = dispatches[0];
  if (
    dispatches.length !== 1 ||
    dispatch === undefined ||
    dispatch.from.nodeId !== controller.id ||
    nodes.get(dispatch.to.nodeId)?.kind !== "stage"
  )
    fail("unsupported_topology");
  const stageIds = new Set(stages.map((node) => node.id));
  const selectedRoles = new Set([chief.id]);
  for (const stage of stages) {
    if (selectedRoles.has(stage.roleId)) fail("unsupported_topology");
    selectedRoles.add(stage.roleId);
    if (role(definition, stage.roleId).kind !== "worker")
      fail("unsupported_topology");
  }
  for (const id of selectedRoles)
    if (
      permissionModeRank(role(definition, id).permissionMode) >
      permissionModeRank(ceiling.data)
    )
      fail("permission_ceiling");
  const outcomes = graph.edges
    .filter((edge) => edge.producer === "stage-outcome")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (graph.edges.length !== 1 + stages.length * 3)
    fail("unsupported_topology");
  const route = (nodeId: string, trigger: "success" | "failure" | "rework") => {
    const matching = outcomes.filter(
      (edge) => edge.from.nodeId === nodeId && edge.trigger === trigger,
    );
    const edge = matching[0];
    if (matching.length !== 1 || edge === undefined)
      fail("unsupported_topology");
    if (
      (edge.to.kind === "controller" && edge.to.nodeId !== controller.id) ||
      (edge.to.kind === "stage" && !stageIds.has(edge.to.nodeId)) ||
      (trigger === "rework" &&
        (edge.to.kind !== "stage" || edge.to.nodeId !== nodeId))
    )
      fail("unsupported_topology");
    return edge;
  };
  const compiledStages = stages.map((stage) =>
    Object.freeze({
      nodeId: stage.id,
      roleId: stage.roleId,
      permissionMode: role(definition, stage.roleId).permissionMode,
      successEdgeId: route(stage.id, "success").id,
      failureEdgeId: route(stage.id, "failure").id,
    }),
  );
  const reworks = stages.map((stage) =>
    Object.freeze({
      edgeId: route(stage.id, "rework").id,
      sourceNodeId: stage.id,
      targetNodeId: stage.id,
      targetRoleId: stage.roleId,
    }),
  );
  const reachable = new Set<string>();
  const pending = [dispatch.to.nodeId];
  while (pending.length > 0) {
    const nodeId = pending.pop()!;
    if (reachable.has(nodeId)) continue;
    reachable.add(nodeId);
    for (const trigger of ["success", "failure"] as const) {
      const edge = route(nodeId, trigger);
      if (edge.to.kind === "stage") pending.push(edge.to.nodeId);
    }
  }
  if (reachable.size !== stages.length) fail("unsupported_topology");
  const pendingRoles = stages.map((stage) => stage.roleId);
  const visited = new Set<string>();
  while (pendingRoles.length > 0) {
    const id = pendingRoles.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const target of role(definition, id).delegation.allowedRoleIds) {
      if (selectedRoles.has(target)) fail("manual_producer_conflict");
      pendingRoles.push(target);
    }
  }
  if (
    definition.limits.maxTasks < 2 ||
    definition.limits.maxDepth < 1 ||
    graph.limits.maxTransitions < 1 ||
    graph.limits.maxControlTurns < 2
  )
    fail("budget");
  return Object.freeze({
    version: "controller-sequential-cycles-v1" as const,
    graphVersion: 2 as const,
    controller: Object.freeze({
      nodeId: controller.id,
      roleId: chief.id,
      permissionMode: chief.permissionMode,
    }),
    requestPermissionCeiling: ceiling.data,
    dispatch: Object.freeze({
      edgeId: dispatch.id,
      targetNodeId: dispatch.to.nodeId,
      targetRoleId: nodes.get(dispatch.to.nodeId)!.roleId,
      producer: "controller-dispatch" as const,
      activation: "bootstrap" as const,
    }),
    stages: Object.freeze(compiledStages),
    outcomes: Object.freeze(
      outcomes
        .filter((edge) => edge.trigger !== "rework")
        .map((edge) =>
          Object.freeze({
            edgeId: edge.id,
            sourceNodeId: edge.from.nodeId,
            trigger: edge.trigger,
            target: Object.freeze({
              kind: edge.to.kind,
              nodeId: edge.to.nodeId,
              roleId: nodes.get(edge.to.nodeId)!.roleId,
            }),
            verdict: "accepted" as const,
          }),
        ),
    ),
    flow: Object.freeze({
      outcomeAuthority: "explicit-verified-controller-business-outcome" as const,
      branchRoot: "initial-dispatch-stage" as const,
      businessSpecification: "exact-initial-dispatch-task-prompt" as const,
      ordinaryActivation: "new-stage-task" as const,
      incomingContext: "exact-verified-predecessor" as const,
      reworkActivation: "preserve-source-ordinary-activation" as const,
      maxConcurrentStages: 1 as const,
      onAcceptedExhaustion: "immutable-accepted-budget-exhausted" as const,
    }),
    rework: Object.freeze({
      producer: "explicit-rejected-review" as const,
      verdict: "rejected" as const,
      terminalStates: Object.freeze(["succeeded", "failed"] as const),
      branchRoot: "initial-dispatch-stage" as const,
      activation: "new-stage-task" as const,
      maxConcurrentStages: 1 as const,
      maxReworksPerBranch: graph.limits.maxReworksPerBranch,
      onExhaustion: "immutable-rejected-budget-exhausted" as const,
      routes: Object.freeze(reworks),
    }),
    finalization: Object.freeze({
      preferred: "same-current-review" as const,
      fallback: "explicit-final-input" as const,
      authority: "exact-input-epoch-membership-quiescence" as const,
    }),
  });
}

export type AgentTeamCompiledControllerCyclesVertical = ReturnType<
  typeof compileAgentTeamControllerCyclesVertical
>;

export function buildAgentTeamControllerCyclesStageInstructions(args: {
  definition: AgentTeamDefinition;
  requestPermissionCeiling: PermissionMode;
  stageNodeId: string;
  descendantRoleIds: readonly string[];
}): { systemPrompt: string; rules: string; utf16Length: number } {
  const compiled = compileAgentTeamControllerCyclesVertical(args);
  const stage = compiled.stages.find(
    (candidate) => candidate.nodeId === args.stageNodeId,
  );
  if (stage === undefined) fail("unsupported_topology");
  if (args.descendantRoleIds.length + 1 > args.definition.limits.maxDepth)
    fail("budget");
  const path = [compiled.controller.roleId, stage.roleId];
  let parent = stage.roleId;
  let ceiling = stage.permissionMode;
  for (const [index, child] of args.descendantRoleIds.entries()) {
    assertAgentTeamDelegation({
      definition: args.definition,
      parentRoleId: parent,
      childRoleId: child,
      depth: index + 2,
      permissionCeiling: ceiling,
    });
    path.push(child);
    parent = child;
    ceiling = role(args.definition, child).permissionMode;
  }
  const target = role(args.definition, parent);
  const rules = [
    args.definition.instructions.rules,
    ...path.map((id) => role(args.definition, id).instructions.rules),
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
  const utf16Length = [target.instructions.systemPrompt, rules]
    .filter((part) => part.length > 0)
    .join("\n\n").length;
  if (utf16Length > 32_768) fail("budget");
  return Object.freeze({
    systemPrompt: target.instructions.systemPrompt,
    rules,
    utf16Length,
  });
}

export function compileAgentTeamControllerFanoutVertical(args: {
  definition: AgentTeamDefinition;
  requestPermissionCeiling: PermissionMode;
}) {
  const ceiling = permissionModeSchema.safeParse(args.requestPermissionCeiling);
  if (!ceiling.success) fail("permission_ceiling");
  const definition = args.definition;
  if (!isAgentTeamControllerGraphDefinition(definition) || definition.workspacePolicy !== undefined)
    fail("unsupported_definition");
  const graph = definition.execution.graph;
  const cap = graph.limits.maxConcurrentStages;
  const controllers = graph.nodes.filter((node) => node.kind === "controller");
  const controller = controllers[0];
  const stages = graph.nodes
    .filter((node) => node.kind === "stage")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (
    controllers.length !== 1 ||
    !controller ||
    controller.id !== graph.entryNodeId ||
    controller.roleId !== definition.entryRoleId ||
    stages.length !== 3 ||
    graph.joins.length !== 0 ||
    definition.edges.length !== 0 ||
    (cap !== 1 && cap !== 2)
  )
    fail("unsupported_topology");
  const chief = role(definition, controller.roleId);
  if (chief.kind !== "orchestrator") fail("unsupported_topology");
  if (chief.delegation.enabled) fail("manual_producer_conflict");
  const selectedRoles = new Set([chief.id]);
  for (const stage of stages) {
    const target = role(definition, stage.roleId);
    if (target.kind !== "worker" || selectedRoles.has(target.id))
      fail("unsupported_topology");
    selectedRoles.add(target.id);
  }
  for (const id of selectedRoles)
    if (
      permissionModeRank(role(definition, id).permissionMode) >
      permissionModeRank(ceiling.data)
    )
      fail("permission_ceiling");
  const dispatches = graph.edges.filter(
    (edge) => edge.producer === "controller-dispatch",
  );
  const dispatch = dispatches[0];
  if (
    dispatches.length !== 1 ||
    !dispatch ||
    dispatch.from.nodeId !== controller.id
  )
    fail("unsupported_topology");
  const primary = stages.find((stage) => stage.id === dispatch.to.nodeId);
  if (!primary) fail("unsupported_topology");
  const outcomes = graph.edges
    .filter((edge) => edge.producer === "stage-outcome")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const matching = (
    nodeId: string,
    trigger: "success" | "failure" | "rework",
  ) =>
    outcomes.filter(
      (edge) => edge.from.nodeId === nodeId && edge.trigger === trigger,
    );
  const primarySuccess = matching(primary.id, "success"),
    primaryFailure = matching(primary.id, "failure");
  const trigger =
    primarySuccess.length === 2 && primaryFailure.length === 1
      ? "success"
      : primaryFailure.length === 2 && primarySuccess.length === 1
        ? "failure"
        : fail("unsupported_topology");
  const selected = trigger === "success" ? primarySuccess : primaryFailure;
  const other = (trigger === "success" ? primaryFailure : primarySuccess)[0]!;
  if (other.to.kind !== "controller" || other.to.nodeId !== controller.id)
    fail("unsupported_topology");
  const siblings = stages.filter((stage) => stage.id !== primary.id);
  const targetIds = new Set(selected.map((edge) => edge.to.nodeId));
  if (
    targetIds.size !== 2 ||
    selected.some(
      (edge) =>
        edge.to.kind !== "stage" ||
        !siblings.some((stage) => stage.id === edge.to.nodeId),
    )
  )
    fail("unsupported_topology");
  for (const sibling of siblings)
    for (const outcome of ["success", "failure"] as const) {
      const edges = matching(sibling.id, outcome),
        edge = edges[0];
      if (
        edges.length !== 1 ||
        !edge ||
        edge.to.kind !== "controller" ||
        edge.to.nodeId !== controller.id
      )
        fail("unsupported_topology");
    }
  const reworks = stages.map((stage) => {
    const edges = matching(stage.id, "rework"),
      edge = edges[0];
    if (
      edges.length > 1 ||
      (edge && (edge.to.kind !== "stage" || edge.to.nodeId !== stage.id))
    )
      fail("unsupported_topology");
    if (edge && graph.limits.maxReworksPerBranch < 1) fail("budget");
    return Object.freeze({
      sourceNodeId: stage.id,
      edgeId: edge?.id ?? null,
      effectiveMaxReworksPerBranch: edge ? graph.limits.maxReworksPerBranch : 0,
    });
  });
  if (
    graph.edges.length !==
    8 + reworks.filter((route) => route.edgeId !== null).length
  )
    fail("unsupported_topology");
  const pending = stages.map((stage) => stage.roleId),
    visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const target of role(definition, id).delegation.allowedRoleIds) {
      if (selectedRoles.has(target)) fail("manual_producer_conflict");
      pending.push(target);
    }
  }
  if (
    definition.limits.maxTasks < 2 ||
    definition.limits.maxDepth < 1 ||
    graph.limits.maxTransitions < 1 ||
    graph.limits.maxControlTurns < 2
  )
    fail("budget");
  const members = selected.map((edge, ordinal) => {
    const target = siblings.find((stage) => stage.id === edge.to.nodeId)!;
    return Object.freeze({
      edgeId: edge.id,
      ordinal,
      targetNodeId: target.id,
      targetRoleId: target.roleId,
    });
  });
  return Object.freeze({
    version: "controller-fanout-v1" as const,
    graphVersion: 2 as const,
    controller: Object.freeze({
      nodeId: controller.id,
      roleId: chief.id,
      permissionMode: chief.permissionMode,
    }),
    requestPermissionCeiling: ceiling.data,
    dispatch: Object.freeze({
      edgeId: dispatch.id,
      targetNodeId: primary.id,
      targetRoleId: primary.roleId,
      producer: "controller-dispatch" as const,
      activation: "bootstrap" as const,
    }),
    stages: Object.freeze(
      stages.map((stage) =>
        Object.freeze({
          nodeId: stage.id,
          roleId: stage.roleId,
          permissionMode: role(definition, stage.roleId).permissionMode,
          successEdgeIds: Object.freeze(
            matching(stage.id, "success").map((edge) => edge.id),
          ),
          failureEdgeIds: Object.freeze(
            matching(stage.id, "failure").map((edge) => edge.id),
          ),
        }),
      ),
    ),
    outcomes: Object.freeze(
      outcomes
        .filter((edge) => edge.trigger !== "rework")
        .map((edge) =>
          Object.freeze({
            edgeId: edge.id,
            sourceNodeId: edge.from.nodeId,
            trigger: edge.trigger,
            target: Object.freeze({
              kind: edge.to.kind,
              nodeId: edge.to.nodeId,
              roleId: graph.nodes.find((node) => node.id === edge.to.nodeId)!
                .roleId,
            }),
            verdict: "accepted" as const,
          }),
        ),
    ),
    fanout: Object.freeze({
      sourceNodeId: primary.id,
      trigger,
      producer: "explicit-accepted-business-outcome" as const,
      policy: "all-matching-edges" as const,
      memberCount: 2 as const,
      ordering: "edge-id-ascending" as const,
      members: Object.freeze(members),
      activation: "dormant-until-producing-chief-native-success" as const,
    }),
    controlBudget: Object.freeze({
      initialMinimum: Object.freeze({
        tasks: 2 as const,
        transitions: 1 as const,
        controlTurns: 2 as const,
      }),
      forkReservation: Object.freeze({
        when: "accepted-primary-fanout-outcome" as const,
        additionalTasks: 2 as const,
        additionalTransitions: 2 as const,
        memberReviewHolds: 2 as const,
        finalHold: 1 as const,
        totalControlHolds: 3 as const,
        allocation: "atomic-all-selected-or-zero" as const,
        currentReview: "already-admitted-never-charge-again" as const,
        charge: "actual-request-issued-admission-only" as const,
        onExhaustion:
          "immutable-accepted-budget-exhausted-zero-successors" as const,
      }),
      binding: "does-not-consume-control-budget" as const,
      transportRetry: "same-admission-zero-new-spend" as const,
    }),
    flow: Object.freeze({
      outcomeAuthority:
        "explicit-verified-controller-business-outcome" as const,
      branchRoot: "frozen-selected-member-decision" as const,
      businessSpecification: "exact-initial-dispatch-task-prompt" as const,
      incomingContext: "exact-verified-predecessor" as const,
      ordinaryActivation: "new-stage-task" as const,
      chiefReview: "serial-same-chief-inputs" as const,
      branchAuthority: "independent-of-current-chief-wait-epoch" as const,
      maxConcurrentStages: cap,
      onMemberCancellationOrExhaustion:
        "irreversible-aggregate-failure" as const,
    }),
    rework: Object.freeze({
      producer: "explicit-rejected-review" as const,
      verdict: "rejected" as const,
      inheritance: "parent-spent-prefix-once" as const,
      continuation: "independent-sibling-remainder" as const,
      activation: "new-stage-task" as const,
      futureReviewHold: "new-owned-hold-never-steal-sibling-or-final" as const,
      onDisabled: "immutable-rejected-rework-disabled" as const,
      onExhaustion: "immutable-rejected-budget-exhausted" as const,
      routes: Object.freeze(reworks),
    }),
    finalization: Object.freeze({
      withoutFork: Object.freeze({
        activation: "explicit-final-input-same-chief" as const,
        when: "accepted-primary-controller-return" as const,
        authority: "prefix-work-and-producing-chief-terminal-quiescence" as const,
        snapshot: "strict-prefix-final-snapshot" as const,
        reservation: "protected-prefix-final-hold-on-accepted-controller-return" as const,
        additionalTransitions: 1 as const,
        admission: "atomic-controller-return-and-prefix-final-hold" as const,
        reservedControlTurns: 1 as const,
        futureForkControlHolds: 0 as const,
        charge: "actual-request-issued-admission-only" as const,
        onExhaustion:
          "immutable-accepted-budget-exhausted-zero-successors-failed-settle" as const,
      }),
      afterFork: Object.freeze({
        activation: "explicit-final-input-same-chief" as const,
        authority:
          "all-selected-members-and-chief-terminal-quiescence" as const,
        reservedControlTurns: 1 as const,
        onMemberCancellationOrExhaustion:
          "failed-real-root-queue-no-fabricated-result" as const,
      }),
    }),
  });
}

export type AgentTeamCompiledControllerFanoutVertical = ReturnType<
  typeof compileAgentTeamControllerFanoutVertical
>;

export function buildAgentTeamControllerFanoutStageInstructions(args: {
  definition: AgentTeamDefinition;
  requestPermissionCeiling: PermissionMode;
  stageNodeId: string;
  descendantRoleIds: readonly string[];
}): { systemPrompt: string; rules: string; utf16Length: number } {
  const compiled = compileAgentTeamControllerFanoutVertical(args);
  const stage = compiled.stages.find(
    (candidate) => candidate.nodeId === args.stageNodeId,
  );
  if (!stage) fail("unsupported_topology");
  if (args.descendantRoleIds.length + 1 > args.definition.limits.maxDepth)
    fail("budget");
  const path = [compiled.controller.roleId, stage.roleId];
  let parent = stage.roleId,
    ceiling = stage.permissionMode;
  for (const [index, child] of args.descendantRoleIds.entries()) {
    assertAgentTeamDelegation({
      definition: args.definition,
      parentRoleId: parent,
      childRoleId: child,
      depth: index + 2,
      permissionCeiling: ceiling,
    });
    path.push(child);
    parent = child;
    ceiling = role(args.definition, child).permissionMode;
  }
  const target = role(args.definition, parent);
  const rules = [
    args.definition.instructions.rules,
    ...path.map((id) => role(args.definition, id).instructions.rules),
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
  const utf16Length = [target.instructions.systemPrompt, rules]
    .filter((part) => part.length > 0)
    .join("\n\n").length;
  if (utf16Length > 32768) fail("budget");
  return Object.freeze({
    systemPrompt: target.instructions.systemPrompt,
    rules,
    utf16Length,
  });
}
