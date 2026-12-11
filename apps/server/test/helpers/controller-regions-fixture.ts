import { agentTeamDefinitionSchema, isAgentTeamControllerGraphDefinition } from "@bb/domain";
import type { AgentTeamControllerGraphDefinition } from "@bb/domain";
type AgentTeamControllerGraphEdge = AgentTeamControllerGraphDefinition["execution"]["graph"]["edges"][number];

export function regionsDefinition(options: { nested?: boolean; cycle?: boolean; width?: 2 | 3; direct?: boolean; child?: boolean; bindingId?: string | null;
  projectId?: string; maxVisits?: number; maxReworks?: number; maxControlTurns?: number; maxTasks?: number } = {}) {
  const ids = options.nested ? ["D", "A", "B", "X", "Y", "J", "K"] : ["D", "A", "B", "K"];
  if (options.direct) ids.splice(ids.indexOf("B"), 1);
  if (options.width === 3) ids.push("L");
  const stage = (nodeId: string) => ({ kind: "stage" as const, nodeId });
  const control = { kind: "controller" as const, nodeId: "C" };
  const edges: AgentTeamControllerGraphEdge[] = [
    { id: "dispatch", producer: "controller-dispatch", from: control, to: stage("D") },
  ];
  const route = (from: string, trigger: "success" | "failure" | "rework", to: string) =>
    edges.push({ id: from + "-" + trigger + "-" + to, producer: "stage-outcome",
      trigger, from: stage(from), to: to === "C" ? control : stage(to) });
  route("D", "success", "A"); route("D", "success", options.direct ? "K" : "B"); route("D", "failure", "C");
  if (options.width === 3) route("D", "success", "L");
  for (const id of ids) {
    if (id === "D") continue;
    const target = id === "K" ? "C" : id === "X" || id === "Y" ? "J" : "K";
    if (id === "A" && options.nested) { route(id, "success", "X"); route(id, "success", "Y"); }
    else route(id, "success", id === "K" && options.cycle ? "D" : target);
    route(id, "failure", target);
  }
  for (const id of ids) route(id, "rework", id);
  const join = (nodeId: string, forkNodeId: string) => ({ nodeId, forkNodeId, forkTrigger: "success" as const,
    policy: "all-selected-arrivals", correlation: "fork-instance", onMemberCancelled: "cancel", onClosedBranchStop: "conflict" });
  const role = (id: string, chief: boolean) => ({ id, name: id, kind: chief ? "orchestrator" : "worker",
    providerId: "codex", model: "gpt-5", reasoningLevel: "medium", permissionMode: "accept-edits",
    accountBindingId: options.bindingId ?? null, instructions: { systemPrompt: "PROMPT_" + id, rules: "RULE_" + id, revision: 0 },
    delegation: options.child && id === "d" ? { enabled: true, allowedRoleIds: ["s"], maxChildren: 1, maxConcurrentChildren: 1 } :
      { enabled: false, allowedRoleIds: [], maxChildren: 0, maxConcurrentChildren: 0 } });
  const definition = agentTeamDefinitionSchema.parse({
    id: "regions-team", projectId: options.projectId ?? "project", revision: 1, name: "Structured regions", entryRoleId: "chief",
    instructions: { rules: "TEAM_RULE", revision: 0 },
    limits: { maxConcurrentExecutions: 2, maxTasks: options.maxTasks ?? 64, maxDepth: 3 },
    roles: [role("chief", true), ...ids.map((id) => role(id.toLowerCase(), false)), ...(options.child ? [role("s", false)] : [])], edges: [],
    execution: { mode: "graph-v1", graph: { version: 2, entryNodeId: "C",
      nodes: [{ id: "C", roleId: "chief", kind: "controller" }, ...ids.map((id) => ({ id, roleId: id.toLowerCase(), kind: "stage" }))],
      edges, fanout: "all-matching-edges", joins: [join("K", "D"), ...(options.nested ? [join("J", "A")] : [])],
      limits: { maxConcurrentStages: 2, maxTransitions: 100, maxVisitsPerNode: options.maxVisits ?? 4,
        maxTraversalsPerEdge: 8, maxReworksPerBranch: options.maxReworks ?? 2, maxControlTurns: options.maxControlTurns ?? 64, deadlineMs: 60000 },
      controllerPolicy: { dispatch: "explicit-command", arrival: "reuse-current-review",
        delegationAuthority: "accepted-request-ceiling", finalization: "same-review-or-explicit-final-input" } } },
  });
  if (!isAgentTeamControllerGraphDefinition(definition)) throw new Error("Expected controller definition");
  return definition;
}
