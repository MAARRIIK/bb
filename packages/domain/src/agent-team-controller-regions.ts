import { z } from "zod";
import { agentTeamGraphExecutionSchema } from "./agent-team-graph.js";
import { AgentTeamControllerCompileError } from "./agent-team-controller-compiler.js";
import { assertAgentTeamDelegation, isAgentTeamControllerGraphDefinition, type AgentTeamDefinition } from "./agent-team.js";
import { permissionModeRank, permissionModeSchema, type PermissionMode } from "./shared-types.js";

export function compileAgentTeamControllerRegions(args: {
  definition: AgentTeamDefinition; requestPermissionCeiling: PermissionMode;
}) {
  const definition = args.definition;
  const ceiling = permissionModeSchema.parse(args.requestPermissionCeiling);
  const fail = (code: ConstructorParameters<typeof AgentTeamControllerCompileError>[0]): never => {
    throw new AgentTeamControllerCompileError(code);
  };
  if (!isAgentTeamControllerGraphDefinition(definition)) throw new AgentTeamControllerCompileError("unsupported_definition");
  const graph = definition.execution.graph;
  const controller = graph.nodes.find((node) => node.kind === "controller")!;
  const chief = definition.roles.find((role) => role.id === controller.roleId)!;
  const dispatches = graph.edges.filter((edge) => edge.producer === "controller-dispatch");
  const dispatch = dispatches[0];
  const stages = graph.nodes.filter((node) => node.kind === "stage").sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const outcomes = graph.edges.filter((edge) => edge.producer === "stage-outcome").sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (definition.edges.length || chief.kind !== "orchestrator" || controller.roleId !== definition.entryRoleId ||
    dispatches.length !== 1 || !dispatch || dispatch.from.nodeId !== controller.id) fail("unsupported_topology");
  if (chief.delegation.enabled) fail("manual_producer_conflict");
  const roleIds = new Set([chief.id]);
  for (const stage of stages) {
    const role = definition.roles.find((item) => item.id === stage.roleId)!;
    if (role.kind !== "worker" || role.id === chief.id) fail("unsupported_topology");
    roleIds.add(role.id);
    for (const trigger of ["success", "failure"] as const) {
      const edges = outcomes.filter((edge) => edge.from.nodeId === stage.id && edge.trigger === trigger);
      if (!edges.length) fail("unsupported_topology");
      if (edges.length > 1 && !graph.joins.some((join) => join.forkNodeId === stage.id && join.forkTrigger === trigger))
        fail("unsupported_topology");
    }
    const reworks = outcomes.filter((edge) => edge.from.nodeId === stage.id && edge.trigger === "rework");
    if (reworks.length > 1 || reworks.some((edge) => edge.to.kind !== "stage" || edge.to.nodeId !== stage.id))
      fail("unsupported_topology");
    if (reworks.length && graph.limits.maxReworksPerBranch === 0) fail("budget");
  }
  for (const id of roleIds) {
    const role = definition.roles.find((item) => item.id === id)!;
    if (permissionModeRank(role.permissionMode) > permissionModeRank(ceiling)) fail("permission_ceiling");
  }
  const pending = stages.map((node) => node.roleId), visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const child of definition.roles.find((role) => role.id === id)!.delegation.allowedRoleIds) {
      if (roleIds.has(child)) fail("manual_producer_conflict");
      pending.push(child);
    }
  }
  const projected = agentTeamGraphExecutionSchema.safeParse({
    mode: "graph-v1", graph: { version: 1, entryNodeId: graph.entryNodeId, fanout: graph.fanout,
      joins: graph.joins, limits: graph.limits,
      nodes: graph.nodes.map(({ id, roleId }) => ({ id, roleId })),
      edges: graph.edges.filter((edge) => edge.producer !== "stage-outcome" || edge.trigger !== "rework")
        .map((edge) => ({ id: edge.id, fromNodeId: edge.from.nodeId, toNodeId: edge.to.nodeId,
          trigger: edge.producer === "controller-dispatch" ? "success" : edge.trigger })),
    },
  });
  if (!projected.success) fail("unsupported_topology");
  const reached = new Set([controller.id]), queue = [controller.id];
  while (queue.length) {
    const id = queue.pop()!;
    for (const edge of graph.edges.filter((edge) => edge.from.nodeId === id))
      if (!reached.has(edge.to.nodeId)) { reached.add(edge.to.nodeId); queue.push(edge.to.nodeId); }
  }
  if (reached.size !== graph.nodes.length) fail("unsupported_topology");
  if (definition.limits.maxTasks < 2 || definition.limits.maxDepth < 1 || graph.limits.maxControlTurns < 3)
    fail("budget");
  return Object.freeze({
    version: "controller-regions-v1" as const, graphVersion: 2 as const,
    controller: Object.freeze({ nodeId: controller.id, roleId: chief.id, permissionMode: chief.permissionMode }),
    requestPermissionCeiling: ceiling,
    dispatch: Object.freeze({ edgeId: dispatch!.id, targetNodeId: dispatch!.to.nodeId,
      targetRoleId: graph.nodes.find((node) => node.id === dispatch!.to.nodeId)!.roleId,
      producer: "controller-dispatch" as const, activation: "bootstrap" as const }),
    stages: Object.freeze(stages.map((node) => Object.freeze({ nodeId: node.id, roleId: node.roleId,
      permissionMode: definition.roles.find((role) => role.id === node.roleId)!.permissionMode }))),
    outcomes: Object.freeze(outcomes.map((edge) => Object.freeze({ edgeId: edge.id,
      sourceNodeId: edge.from.nodeId, trigger: edge.trigger,
      target: Object.freeze({ kind: edge.to.kind, nodeId: edge.to.nodeId,
        roleId: graph.nodes.find((node) => node.id === edge.to.nodeId)!.roleId }) }))),
    joins: Object.freeze([...graph.joins].sort((a, b) => a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0)),
    limits: Object.freeze({ ...graph.limits, maxTasks: definition.limits.maxTasks }),
    recovery: null,
  });
}
export type AgentTeamCompiledControllerRegions = ReturnType<typeof compileAgentTeamControllerRegions>;

export function buildAgentTeamControllerRegionsStageInstructions(args: {
  definition: AgentTeamDefinition; requestPermissionCeiling: PermissionMode; stageNodeId: string; descendantRoleIds: readonly string[];
}) {
  const compiled = compileAgentTeamControllerRegions(args);
  const stage = compiled.stages.find((node) => node.nodeId === args.stageNodeId);
  if (!stage) throw new AgentTeamControllerCompileError("unsupported_topology");
  const roles = [stage.roleId, ...args.descendantRoleIds];
  for (let index = 1; index < roles.length; index++)
    assertAgentTeamDelegation({ definition: args.definition, parentRoleId: roles[index - 1]!,
      childRoleId: roles[index]!, depth: index + 1,
      permissionCeiling: args.definition.roles.find((role) => role.id === roles[index - 1])!.permissionMode });
  const selected = roles.map((id) => args.definition.roles.find((role) => role.id === id)!);
  const systemPrompt = selected.at(-1)!.instructions.systemPrompt;
  const rules = [args.definition.instructions.rules, ...selected.map((role) => role.instructions.rules)].filter(Boolean).join("\n\n");
  const utf16Length = [systemPrompt, rules].filter(Boolean).join("\n\n").length;
  if (utf16Length > 32768) throw new AgentTeamControllerCompileError("budget");
  return Object.freeze({ systemPrompt, rules, utf16Length });
}

const id = z.string().min(1).max(128);
const ordinal = z.number().int().min(0).max(10000);
const branchSchema = z.strictObject({
  id: ordinal, parentForkId: ordinal.nullable(), epoch: ordinal, reworks: ordinal,
  phase: z.enum(["open", "suspended", "arrived", "closed", "cancelled"]),
  currentVisitId: id.nullable(),
});
const visitSchema = z.strictObject({
  id, nodeId: id, branchId: ordinal, branchEpoch: ordinal,
  phase: z.enum(["open", "settled"]), sourceVisitIds: z.array(id).max(128),
});
const receiptSchema = z.strictObject({
  visitId: id, resultId: id, reviewInputId: id, sourceHash: z.string().regex(/^[0-9a-f]{64}$/),
  outcome: z.enum(["success", "failure", "rework"]), successorIds: z.array(id).max(128),
  disposition: z.enum(["advanced", "waiting-join", "complete", "failed"]), reason: z.string().max(128).nullable(),
});
const forkSchema = z.strictObject({
  id: ordinal, sourceVisitId: id, nodeId: id, trigger: z.enum(["success", "failure"]),
  parentBranchId: ordinal, joinNodeId: id, memberBranchIds: z.array(ordinal).min(2).max(128),
  arrivals: z.array(z.strictObject({ branchId: ordinal, visitId: id, resultId: id })).max(128),
  phase: z.enum(["open", "fired", "cancelled"]),
});
export const agentTeamRegionStateSchema = z.strictObject({
  version: z.literal(1), revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), phase: z.enum(["open", "complete", "failed"]),
  controls: z.array(z.strictObject({ decisionId: id, kind: z.enum(["review", "finalize"]),
    previousInputId: id, sourceVisitId: id })).max(10000),
  branches: z.array(branchSchema).min(1).max(10000),
  visits: z.array(visitSchema).min(1).max(10000),
  forks: z.array(forkSchema).max(10000),
  receipts: z.array(receiptSchema).max(10000),
  traversals: z.record(id, ordinal), transitions: ordinal, failure: z.string().max(128).nullable(),
}).superRefine((state, context) => {
  const branchIds = new Set(state.branches.map((item) => item.id));
  const visitIds = new Set(state.visits.map((item) => item.id));
  const forkIds = new Set(state.forks.map((item) => item.id));
  const issue = () => context.addIssue({ code: "custom", message: "Invalid region state membership" });
  if (branchIds.size !== state.branches.length || visitIds.size !== state.visits.length || forkIds.size !== state.forks.length ||
    new Set(state.receipts.map((item) => item.visitId)).size !== state.receipts.length ||
    new Set(state.controls.map((item) => item.decisionId)).size !== state.controls.length) issue();
  for (const branch of state.branches) {
    if ((branch.parentForkId !== null && !forkIds.has(branch.parentForkId)) ||
      (branch.currentVisitId !== null && !visitIds.has(branch.currentVisitId))) issue();
    if (branch.currentVisitId !== null) {
      const current = state.visits.find((visit) => visit.id === branch.currentVisitId);
      if (current?.branchId !== branch.id || current.branchEpoch !== branch.epoch || current.phase !== "open" || branch.phase !== "open") issue();
    }
  }
  for (const visit of state.visits) {
    if (!branchIds.has(visit.branchId) || visit.sourceVisitIds.some((id) => !visitIds.has(id)) ||
      new Set(visit.sourceVisitIds).size !== visit.sourceVisitIds.length) issue();
    const receipt = state.receipts.find((item) => item.visitId === visit.id);
    if ((visit.phase === "settled") !== (receipt !== undefined)) issue();
  }
  for (const receipt of state.receipts) {
    if (!visitIds.has(receipt.visitId) || receipt.successorIds.some((id) => !visitIds.has(id)) ||
      new Set(receipt.successorIds).size !== receipt.successorIds.length) issue();
  }
  for (const fork of state.forks) {
    if (!branchIds.has(fork.parentBranchId) || !visitIds.has(fork.sourceVisitId) ||
      new Set(fork.memberBranchIds).size !== fork.memberBranchIds.length ||
      new Set(fork.arrivals.map((item) => item.branchId)).size !== fork.arrivals.length) issue();
    for (const memberId of fork.memberBranchIds) {
      const branch = state.branches.find((item) => item.id === memberId);
      if (!branch || branch.parentForkId !== fork.id || (fork.phase === "fired" && branch.phase !== "closed")) issue();
    }
    for (const arrival of fork.arrivals) {
      const visit = state.visits.find((item) => item.id === arrival.visitId);
      const receipt = state.receipts.find((item) => item.visitId === arrival.visitId);
      if (!fork.memberBranchIds.includes(arrival.branchId) ||
        (visit?.branchId !== arrival.branchId && arrival.visitId !== fork.sourceVisitId) ||
        receipt?.resultId !== arrival.resultId) issue();
    }
    if (fork.phase === "fired" && fork.arrivals.length !== fork.memberBranchIds.length) issue();
  }
  for (const control of state.controls) if (!visitIds.has(control.sourceVisitId)) issue();
});
export type AgentTeamRegionState = z.infer<typeof agentTeamRegionStateSchema>;
export type AgentTeamRegionVisit = AgentTeamRegionState["visits"][number];

export function createAgentTeamRegionState(visitId: string, nodeId: string, dispatchEdgeId: string): AgentTeamRegionState {
  return agentTeamRegionStateSchema.parse({
    version: 1, revision: 0, phase: "open", failure: null,
    branches: [{ id: 0, parentForkId: null, epoch: 0, reworks: 0, phase: "open", currentVisitId: visitId }],
    visits: [{ id: visitId, nodeId, branchId: 0, branchEpoch: 0, phase: "open", sourceVisitIds: [] }],
    forks: [], receipts: [], controls: [], traversals: { [dispatchEdgeId]: 1 }, transitions: 1,
  });
}
function regionError(code: string): never { throw new Error("Controller region: " + code); }
export function requireAgentTeamRegionVisit(state: AgentTeamRegionState, visitId: string) {
  const visit = state.visits.find((item) => item.id === visitId);
  const branch = visit && state.branches.find((item) => item.id === visit.branchId);
  if (!visit || !branch || state.phase !== "open" || visit.phase !== "open" ||
    branch.phase !== "open" || branch.currentVisitId !== visit.id || branch.epoch !== visit.branchEpoch)
    regionError("stale_visit");
  return { visit: visit!, branch: branch! };
}
export function advanceAgentTeamRegion(args: {
  compiled: AgentTeamCompiledControllerRegions; state: AgentTeamRegionState;
  visitId: string; resultId: string; reviewInputId: string; sourceHash: string;
  outcome: "success" | "failure" | "rework"; createVisitId: () => string;
  taskCount?: number;
}) {
  const state = structuredClone(agentTeamRegionStateSchema.parse(args.state));
  const previous = state.receipts.find((receipt) => receipt.visitId === args.visitId);
  if (previous) {
    if (previous.resultId !== args.resultId || previous.reviewInputId !== args.reviewInputId ||
      previous.sourceHash !== args.sourceHash || previous.outcome !== args.outcome) regionError("receipt_conflict");
    return { state, receipt: previous, visits: state.visits.filter((visit) => previous.successorIds.includes(visit.id)), replayed: true };
  }
  const before = structuredClone(state);
  const taskCount = args.taskCount ?? state.visits.length + 1;
  if (!Number.isSafeInteger(taskCount) || taskCount < state.visits.length + 1) regionError("task_count_conflict");
  const { visit, branch } = requireAgentTeamRegionVisit(state, args.visitId);
  const compiled = args.compiled;
  const selected = compiled.outcomes.filter((edge) => edge.sourceNodeId === visit.nodeId && edge.trigger === args.outcome);
  const receipt: AgentTeamRegionState["receipts"][number] = {
    visitId: visit.id, resultId: args.resultId, reviewInputId: args.reviewInputId,
    sourceHash: args.sourceHash, outcome: args.outcome, successorIds: [], disposition: "advanced", reason: null,
  };
  const failed = (reason: string) => {
    state.phase = "failed"; state.failure = reason; receipt.disposition = "failed"; receipt.reason = reason;
  };
  if (!selected.length) failed(args.outcome === "rework" ? "rework_disabled" : "missing_route");
  if (args.outcome === "rework" && branch.reworks >= compiled.limits.maxReworksPerBranch) failed("reworks-per-branch");
  const targets: { nodeId: string; branchId: number; sourceVisitIds: string[] }[] = [];
  if (state.phase !== "failed") {
    if (args.outcome === "rework") branch.reworks++;
    if (selected.length > 1) {
      if (args.outcome === "rework") regionError("unsupported_rework_fork");
      const join = compiled.joins.find((item) => item.forkNodeId === visit.nodeId && item.forkTrigger === args.outcome);
      if (!join) regionError("missing_join");
      const fork: AgentTeamRegionState["forks"][number] = { id: state.forks.length,
        sourceVisitId: visit.id, nodeId: visit.nodeId, trigger: args.outcome, parentBranchId: branch.id,
        joinNodeId: join!.nodeId, memberBranchIds: [], arrivals: [], phase: "open" };
      for (const edge of selected) {
        const child: AgentTeamRegionState["branches"][number] = { id: state.branches.length,
          parentForkId: fork.id, epoch: 0, reworks: branch.reworks, phase: "open", currentVisitId: null };
        state.branches.push(child); fork.memberBranchIds.push(child.id);
        if (edge.target.nodeId === join!.nodeId) {
          child.phase = "arrived";
          fork.arrivals.push({ branchId: child.id, visitId: visit.id, resultId: args.resultId });
        } else targets.push({ nodeId: edge.target.nodeId, branchId: child.id, sourceVisitIds: [visit.id] });
      }
      branch.phase = "suspended"; branch.currentVisitId = null; state.forks.push(fork);
    } else {
      const edge = selected[0]!;
      const fork = branch.parentForkId === null ? null : state.forks.find((item) => item.id === branch.parentForkId);
      if (fork && edge.target.nodeId === fork.joinNodeId) {
        if (fork.phase !== "open" || !fork.memberBranchIds.includes(branch.id) ||
          fork.arrivals.some((arrival) => arrival.branchId === branch.id)) regionError("arrival_conflict");
        fork.arrivals.push({ branchId: branch.id, visitId: visit.id, resultId: args.resultId });
        branch.phase = "arrived"; branch.currentVisitId = null; receipt.disposition = "waiting-join";
        if (fork.arrivals.length === fork.memberBranchIds.length) {
          fork.phase = "fired";
          for (const memberId of fork.memberBranchIds) {
            const member = state.branches.find((item) => item.id === memberId)!;
            if (member.phase !== "arrived") regionError("join_membership_conflict");
            member.phase = "closed"; member.epoch++;
          }
          const parent = state.branches.find((item) => item.id === fork.parentBranchId)!;
          if (parent.phase !== "suspended") regionError("join_parent_conflict");
          parent.phase = "open";
          targets.push({ nodeId: fork.joinNodeId, branchId: parent.id,
            sourceVisitIds: fork.memberBranchIds.map((memberId) => fork.arrivals.find((item) => item.branchId === memberId)!.visitId) });
          receipt.disposition = "advanced";
        }
      } else if (edge.target.kind === "controller") {
        if (branch.parentForkId !== null) regionError("open_region_exit");
        branch.phase = "arrived"; branch.currentVisitId = null; state.phase = "complete"; receipt.disposition = "complete";
      } else targets.push({ nodeId: edge.target.nodeId, branchId: branch.id, sourceVisitIds: [visit.id] });
    }
    const limits = compiled.limits;
    if (state.transitions + selected.length > limits.maxTransitions) failed("transitions");
    if (selected.some((edge) => (state.traversals[edge.edgeId] ?? 0) + 1 > limits.maxTraversalsPerEdge)) failed("traversals-per-edge");
    if (taskCount + targets.length > limits.maxTasks) failed("tasks");
    if (state.visits.length + targets.length + 2 > limits.maxControlTurns) failed("control-turns");
    for (const target of targets)
      if (state.visits.filter((item) => item.nodeId === target.nodeId).length +
        targets.filter((item) => item.nodeId === target.nodeId).length > limits.maxVisitsPerNode) failed("visits-per-node");
  }
  const created: AgentTeamRegionVisit[] = [];
  if (state.phase !== "failed") {
    state.transitions += selected.length;
    for (const edge of selected) state.traversals[edge.edgeId] = (state.traversals[edge.edgeId] ?? 0) + 1;
    for (const target of targets) {
      const owner = state.branches.find((item) => item.id === target.branchId)!;
      const next = { id: args.createVisitId(), nodeId: target.nodeId, branchId: owner.id,
        branchEpoch: owner.epoch, phase: "open" as const, sourceVisitIds: target.sourceVisitIds };
      if (state.visits.some((item) => item.id === next.id)) regionError("duplicate_visit_id");
      owner.currentVisitId = next.id; state.visits.push(next); created.push(next); receipt.successorIds.push(next.id);
    }
  } else {
    state.branches = before.branches; state.forks = before.forks; state.visits = before.visits;
    state.traversals = before.traversals; state.transitions = before.transitions;
    for (const owner of state.branches) if (owner.phase !== "closed") { owner.phase = "cancelled"; owner.epoch++; owner.currentVisitId = null; }
    for (const fork of state.forks) if (fork.phase === "open") fork.phase = "cancelled";
  }
  state.visits.find((item) => item.id === visit.id)!.phase = "settled"; state.receipts.push(receipt); state.revision++;
  return { state: agentTeamRegionStateSchema.parse(state), receipt, visits: created, replayed: false };
}
export function cancelAgentTeamRegionBranch(stateInput: AgentTeamRegionState, branchId: number, epoch: number) {
  const state = structuredClone(agentTeamRegionStateSchema.parse(stateInput));
  const branch = state.branches.find((item) => item.id === branchId);
  if (!branch || branch.epoch !== epoch || branch.phase === "closed") regionError("branch_closed");
  if (state.phase === "failed") return state;
  state.phase = "failed"; state.failure = "branch-cancelled"; state.revision++;
  for (const owner of state.branches) if (owner.phase !== "closed") { owner.phase = "cancelled"; owner.epoch++; owner.currentVisitId = null; }
  for (const fork of state.forks) if (fork.phase === "open") fork.phase = "cancelled";
  return agentTeamRegionStateSchema.parse(state);
}

export function supportsTeamChatDefinition(
  definition: AgentTeamDefinition,
): boolean {
  if (definition.edges.length > 0) return false;
  if (!("execution" in definition)) return true;
  if (
    !isAgentTeamControllerGraphDefinition(definition) ||
    definition.roles.some((role) => role.accountBindingId === null)
  )
    return false;
  const entry = definition.roles.find(
    (role) => role.id === definition.entryRoleId,
  );
  if (!entry) return false;
  try {
    compileAgentTeamControllerRegions({
      definition,
      requestPermissionCeiling: entry.permissionMode,
    });
    return true;
  } catch (error) {
    if (error instanceof AgentTeamControllerCompileError) return false;
    throw error;
  }
}
