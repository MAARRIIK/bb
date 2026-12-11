import { expect, it } from "vitest";
import { agentTeamDefinitionSchema } from "../src/agent-team.js";
import { compileAgentTeamControllerRegions } from "../src/agent-team-controller-regions.js";
import { compileAgentTeamControllerFanoutVertical } from "../src/agent-team-controller-compiler.js";
import { regionsDefinition } from "./helpers/controller-regions-fixture.js";

function definition() {
  const d = regionsDefinition({ child: true });
  return { ...d, workspacePolicy: { version: 1, ownership: "exclusive-workspace",
    assignments: d.roles.map((role) => ({ roleId: role.id, environment: role.id === "chief"
      ? { type: "origin" } : { type: "reuse", environmentId: "worktree-" + role.id } })) } };
}
it("keeps ready workspace assignments in the accepted definition without widening old compiler contracts", () => {
  const d = agentTeamDefinitionSchema.parse(definition());
  expect(compileAgentTeamControllerRegions({ definition: d, requestPermissionCeiling: "full" }).version).toBe("controller-regions-v1");
  expect(() => compileAgentTeamControllerFanoutVertical({ definition: d, requestPermissionCeiling: "full" })).toThrow();
  expect(d).toHaveProperty("workspacePolicy.assignments");
});
it.each(["missing", "duplicate", "unknown", "chief", "new", "ownership"])("rejects ambiguous %s workspace policy", (mode) => {
  const d = definition();
  const raw = structuredClone(d);
  if (mode === "missing") raw.workspacePolicy.assignments.pop();
  if (mode === "duplicate") raw.workspacePolicy.assignments[1] = raw.workspacePolicy.assignments[0]!;
  if (mode === "unknown") raw.workspacePolicy.assignments[1]!.roleId = "foreign";
  if (mode === "chief") raw.workspacePolicy.assignments[0]!.environment = { type: "reuse", environmentId: "foreign" };
  const invalid = mode === "new" ? { ...raw, workspacePolicy: { ...raw.workspacePolicy,
    assignments: raw.workspacePolicy.assignments.map((item) => item.roleId === "chief" ? item : { ...item, environment: { type: "new" } }) } }
    : mode === "ownership" ? { ...raw, workspacePolicy: { ...raw.workspacePolicy, ownership: "implicit" } } : raw;
  expect(agentTeamDefinitionSchema.safeParse(invalid).success).toBe(false);
});
