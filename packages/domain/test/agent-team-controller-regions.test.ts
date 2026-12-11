import { describe, expect, it } from "vitest";
import { agentTeamDefinitionSchema, isAgentTeamControllerGraphDefinition } from "../src/agent-team.js";
import { compileAgentTeamControllerFanoutVertical } from "../src/agent-team-controller-compiler.js";
import { advanceAgentTeamRegion, cancelAgentTeamRegionBranch, compileAgentTeamControllerRegions,
  createAgentTeamRegionState, requireAgentTeamRegionVisit, agentTeamRegionStateSchema } from "../src/agent-team-controller-regions.js";
import { regionsDefinition } from "./helpers/controller-regions-fixture.js";

function run(options: Parameters<typeof regionsDefinition>[0] = {}, definition = regionsDefinition(options)) {
  const compiled = compileAgentTeamControllerRegions({ definition, requestPermissionCeiling: "accept-edits" });
  let state = createAgentTeamRegionState("v0", "D", "dispatch"), index = 1;
  const step = (nodeId: string, outcome: "success" | "failure" | "rework" = "success") => {
    const visit = state.visits.find((visit) => visit.nodeId === nodeId && visit.phase === "open");
    if (!visit) throw new Error("Missing open visit: " + nodeId);
    const args = { compiled, state, visitId: visit.id, resultId: "raw-" + visit.id,
      reviewInputId: "review-" + visit.id, sourceHash: "a".repeat(64), outcome, createVisitId: () => "v" + index++ };
    const result = advanceAgentTeamRegion(args);
    state = result.state;
    return { ...result, args };
  };
  return { compiled, definition, step, get state() { return state; } };
}

describe("controller structured regions", () => {

  it("pins a locale-independent edge order across reordered definitions", () => {
    const source = regionsDefinition();
    const edges = source.execution.graph.edges.map((edge) => ({
      ...edge, id: edge.id === "D-success-A" ? "a" : edge.id === "D-success-B" ? "Z" : edge.id,
    }));
    const compile = (reversed: boolean) => compileAgentTeamControllerRegions({
      definition: agentTeamDefinitionSchema.parse({ ...source, execution: { ...source.execution,
        graph: { ...source.execution.graph, edges: reversed ? [...edges].reverse() : edges } } }),
      requestPermissionCeiling: "accept-edits",
    });
    const first = compile(false);
    expect(first).toEqual(compile(true));
    expect(first.outcomes.map((edge) => edge.edgeId)).toEqual(edges.filter((edge) => edge.producer === "stage-outcome").map((edge) => edge.id).sort());
  });

  it("counts already allocated managed descendants against the same immutable task budget", () => {
    const flow = run({ maxTasks: 5 });
    const result = advanceAgentTeamRegion({ compiled: flow.compiled, state: flow.state,
      visitId: "v0", resultId: "raw-v0", reviewInputId: "review-v0", sourceHash: "a".repeat(64),
      outcome: "success", taskCount: 4, createVisitId: () => "unused" });
    expect(result.receipt).toMatchObject({ disposition: "failed", reason: "tasks", successorIds: [] });
    expect(result.state.visits).toHaveLength(1);
    expect(result.state.forks).toEqual([]);
  });

  it("requires all three selected branches and keeps node identity when roles are reused", () => {
    const source = regionsDefinition({ width: 3 });
    const definition = agentTeamDefinitionSchema.parse({ ...source, execution: { ...source.execution,
      graph: { ...source.execution.graph, nodes: source.execution.graph.nodes.map((node) =>
        node.id === "B" ? { ...node, roleId: "a" } : node) } } });
    if (!isAgentTeamControllerGraphDefinition(definition)) throw new Error("Missing controller graph");
    const flow = run({}, definition);
    flow.step("D");
    expect(flow.state.forks[0]?.memberBranchIds).toHaveLength(3);
    flow.step("B"); flow.step("A", "failure");
    expect(flow.state.visits.some((visit) => visit.nodeId === "K")).toBe(false);
    expect(flow.step("L").visits.map((visit) => visit.nodeId)).toEqual(["K"]);
    flow.step("K");
    expect(flow.state.phase).toBe("complete");
  });
  it("rolls back join closure when its one continuation exceeds the task budget", () => {
    const flow = run({ maxTasks: 4 });
    flow.step("D"); flow.step("A");
    expect(flow.step("B").receipt).toMatchObject({ disposition: "failed", reason: "tasks", successorIds: [] });
    expect(flow.state.forks[0]?.phase).toBe("cancelled");
    expect(flow.state.branches.some((branch) => branch.phase === "closed")).toBe(false);
    expect(flow.state.visits.some((visit) => visit.nodeId === "K")).toBe(false);
  });
  it("rejects duplicated membership and receipts in a persisted state envelope", () => {
    const flow = run(); flow.step("D"); flow.step("A");
    expect(() => agentTeamRegionStateSchema.parse({ ...flow.state,
      branches: [...flow.state.branches, flow.state.branches[1]] })).toThrow("Invalid region state membership");
    const fork = flow.state.forks[0]!;
    expect(() => agentTeamRegionStateSchema.parse({ ...flow.state,
      forks: [{ ...fork, arrivals: [...fork.arrivals, fork.arrivals[0]] }] })).toThrow("Invalid region state membership");
  });
  it("adds a separately pinned compiler without widening the old fanout subset", () => {
    const { compiled, definition } = run({ nested: true });
    expect(compiled.version).toBe("controller-regions-v1");
    expect(compiled.joins).toHaveLength(2);
    expect(() => compileAgentTeamControllerFanoutVertical({ definition, requestPermissionCeiling: "accept-edits" })).toThrow("unsupported_topology");
    expect(() => compileAgentTeamControllerRegions({ definition: agentTeamDefinitionSchema.parse({ ...definition,
      roles: definition.roles.map((role) => ({ ...role, permissionMode: "full" })) }), requestPermissionCeiling: "accept-edits" })).toThrow("permission_ceiling");
  });
  it.each([["A", "B"], ["B", "A"]])("fires one correlated join after reordered arrivals %s/%s", (first, second) => {
    const flow = run(); flow.step("D");
    expect(flow.step(first).receipt.disposition).toBe("waiting-join");
    expect(flow.state.visits.some((visit) => visit.nodeId === "K")).toBe(false);
    const last = flow.step(second, "failure");
    expect(last.visits.map((visit) => visit.nodeId)).toEqual(["K"]);
    const replay = advanceAgentTeamRegion({ ...last.args, state: flow.state });
    expect(replay.replayed).toBe(true);
    expect(replay.state).toEqual(flow.state);
    expect(() => advanceAgentTeamRegion({ ...last.args, state: flow.state, resultId: "foreign" })).toThrow("receipt_conflict");
    expect(flow.state.branches.filter((branch) => branch.phase === "closed")).toHaveLength(2);
    expect(() => cancelAgentTeamRegionBranch(flow.state, 1, 0)).toThrow("branch_closed");
    flow.step("K");
    expect(flow.state.phase).toBe("complete");
  });
  it("closes a nested fork in its parent branch before the outer join and admits each join once", () => {
    const flow = run({ nested: true }); flow.step("D"); flow.step("A"); flow.step("B"); flow.step("Y", "failure");
    expect(flow.state.visits.some((visit) => visit.nodeId === "J")).toBe(false);
    expect(flow.step("X").visits.map((visit) => visit.nodeId)).toEqual(["J"]);
    expect(flow.state.visits.some((visit) => visit.nodeId === "K")).toBe(false);
    expect(flow.step("J").visits.map((visit) => visit.nodeId)).toEqual(["K"]);
    flow.step("K"); expect(flow.state.phase).toBe("complete");
    expect(flow.state.forks.map((fork) => fork.phase)).toEqual(["fired", "fired"]);
  });
  it("isolates successive fork instances through an ordinary bounded cycle", () => {
    const flow = run({ cycle: true, maxVisits: 2 }); flow.step("D"); flow.step("A"); flow.step("B"); flow.step("K");
    flow.step("D"); flow.step("B");
    const old = flow.state.visits.find((visit) => visit.nodeId === "A" && visit.phase === "settled")!;
    expect(() => requireAgentTeamRegionVisit(flow.state, old.id)).toThrow("stale_visit");
    flow.step("A");
    expect(flow.state.forks).toHaveLength(2);
    const exhausted = flow.step("K");
    expect(exhausted.receipt).toMatchObject({ disposition: "failed", reason: "visits-per-node", successorIds: [] });
    expect(flow.state.phase).toBe("failed");
  });
  it("inherits spent rework once and preserves the sibling remainder", () => {
    const flow = run({ maxReworks: 2 }); flow.step("D", "rework"); flow.step("D"); flow.step("A", "rework");
    const b = flow.state.visits.find((visit) => visit.nodeId === "B")!;
    expect(flow.state.branches.find((branch) => branch.id === b.branchId)?.reworks).toBe(1);
    expect(flow.step("A", "rework").receipt).toMatchObject({ disposition: "failed", reason: "reworks-per-branch", successorIds: [] });
  });
  it("cancels the fork before its last arrival without synthesizing a join/final", () => {
    const flow = run(); flow.step("D"); flow.step("A");
    const state = cancelAgentTeamRegionBranch(flow.state, 2, 0);
    expect(state.phase).toBe("failed"); expect(state.forks[0]?.phase).toBe("cancelled");
    expect(state.visits.some((visit) => visit.nodeId === "K")).toBe(false);
    const b = state.visits.find((visit) => visit.nodeId === "B")!;
    expect(() => advanceAgentTeamRegion({ compiled: flow.compiled, state, visitId: b.id, resultId: "late",
      reviewInputId: "late-review", sourceHash: "a".repeat(64), outcome: "success", createVisitId: () => "unused" })).toThrow("stale_visit");
  });
  it("reserves all selected work or emits an immutable budget failure with zero successors", () => {
    const flow = run({ maxTasks: 3 });
    const result = flow.step("D");
    expect(result.visits).toEqual([]);
    expect(result.receipt).toMatchObject({ disposition: "failed", reason: "tasks", successorIds: [] });
    expect(flow.state.forks).toEqual([]);
    expect(flow.state.branches).toHaveLength(1);
    expect(advanceAgentTeamRegion({ ...result.args, state: flow.state }).state).toEqual(flow.state);
  });
  it("rejects escaping, crossing, missing or uncorrelated join policies before execution", () => {
    const definition = regionsDefinition({ nested: true });
    const changed = (graph: Partial<typeof definition.execution.graph>) => agentTeamDefinitionSchema.parse({
      ...definition, execution: { ...definition.execution, graph: { ...definition.execution.graph, ...graph } } });
    for (const candidate of [
      changed({ joins: [] }),
      changed({ joins: definition.execution.graph.joins.filter((join) => join.nodeId !== "J") }),
      changed({ edges: definition.execution.graph.edges.map((edge) => edge.producer === "stage-outcome" && edge.id === "X-failure-J" ? { ...edge, to: { kind: "controller", nodeId: "C" } } : edge) }),
    ]) expect(() => compileAgentTeamControllerRegions({ definition: candidate, requestPermissionCeiling: "accept-edits" })).toThrow("unsupported_topology");
  });
});
