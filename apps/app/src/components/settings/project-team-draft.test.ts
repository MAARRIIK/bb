import { expect, it } from "vitest";
import { agentTeamDefinitionSchema } from "@bb/domain";
import { teamGraphExecution } from "./project-team-graph-draft";
import {
  addProjectTeamWorker,
  buildProjectTeamDefinition,
  createProjectTeamDraft,
  getProjectTeamDraftIssues,
  getProjectTeamRemovalBlockers,
  removeProjectTeamWorker,
} from "./project-team-draft";

function team() {
  const role = (id: string, kind: "orchestrator" | "worker") => ({
    id,
    kind,
    name: id,
    providerId: "codex",
    model: "model",
    reasoningLevel: "medium",
    permissionMode: "accept-edits",
    accountBindingId: null,
    instructions: {
      systemPrompt: `${id} prompt`,
      rules: `${id} rules`,
      revision: 3,
    },
    delegation: {
      enabled: false,
      allowedRoleIds: [],
      maxChildren: 0,
      maxConcurrentChildren: 0,
    },
  });
  return agentTeamDefinitionSchema.parse({
    id: "team",
    projectId: "project",
    name: "Team",
    revision: 4,
    entryRoleId: "lead",
    instructions: { rules: "team rules", revision: 2 },
    limits: { maxTasks: 2, maxDepth: 1, maxConcurrentExecutions: 1 },
    roles: [role("lead", "orchestrator"), role("worker", "worker")],
    edges: [],
  });
}
it("does not persist incomplete workers or mutate the accepted baseline", () => {
  const original = team();
  const draft = addProjectTeamWorker(
    original,
    createProjectTeamDraft(original),
    "new-worker",
  );
  expect(draft.roles["new-worker"]!.routing).toBeNull();
  expect(() => buildProjectTeamDefinition(original, draft)).toThrow(
    "Explicitly configure",
  );
  expect(original.roles).toHaveLength(2);
  expect(original.limits.maxTasks).toBe(2);
  expect(() => addProjectTeamWorker(original, draft, "lead")).toThrow();
});
it("preserves stable IDs and untouched instruction revisions through rename and policy edits", () => {
  const original = team();
  const draft = createProjectTeamDraft(original);
  draft.roles.worker!.name = "Builder";
  draft.roles.lead!.delegation = {
    enabled: true,
    allowedRoleIds: ["worker"],
    maxChildren: "1",
    maxConcurrentChildren: "1",
  };
  const saved = buildProjectTeamDefinition(original, draft);
  expect(saved.revision).toBe(5);
  expect(saved.roles[1]!.id).toBe("worker");
  expect(saved.roles[1]!.instructions).toEqual(original.roles[1]!.instructions);
  expect(saved.roles[0]!.instructions).toEqual(original.roles[0]!.instructions);
  expect(saved.instructions).toEqual(original.instructions);
  expect(original.roles[1]!.name).toBe("worker");
  draft.roles.worker!.rules = "Updated worker rules";
  expect(
    buildProjectTeamDefinition(original, draft).roles[1]!.instructions.revision,
  ).toBe(4);
});
it("blocks incoming and outgoing policy references without deleting them", () => {
  const original = team();
  let draft = createProjectTeamDraft(original);
  draft.roles.lead!.delegation = {
    enabled: true,
    allowedRoleIds: ["worker"],
    maxChildren: "1",
    maxConcurrentChildren: "1",
  };
  expect(getProjectTeamRemovalBlockers(original, draft, "worker")).toEqual([
    "lead",
  ]);
  expect(() => removeProjectTeamWorker(original, draft, "worker")).toThrow(
    "explicitly",
  );
  expect(draft.roles.lead!.delegation.allowedRoleIds).toEqual(["worker"]);
  draft.roles.lead!.delegation = {
    enabled: false,
    allowedRoleIds: [],
    maxChildren: "0",
    maxConcurrentChildren: "0",
  };
  draft.roles.worker!.delegation = {
    enabled: true,
    allowedRoleIds: [],
    maxChildren: "1",
    maxConcurrentChildren: "1",
  };
  expect(getProjectTeamRemovalBlockers(original, draft, "worker")).toEqual([
    "worker",
  ]);
  draft.roles.worker!.delegation = {
    enabled: false,
    allowedRoleIds: [],
    maxChildren: "0",
    maxConcurrentChildren: "0",
  };
  draft = removeProjectTeamWorker(original, draft, "worker");
  expect(draft.roleOrder).toEqual(["lead"]);
  expect(draft.limits).toEqual(createProjectTeamDraft(original).limits);
  expect(() => removeProjectTeamWorker(original, draft, "lead")).toThrow();
});
it.each(["", "-1", "2.5", "1e2", "1001"])(
  "keeps invalid request budget %s as a local draft error",
  (value) => {
    const original = team();
    const draft = createProjectTeamDraft(original);
    draft.limits.maxTasks = value;
    expect(
      getProjectTeamDraftIssues(original, draft).some(
        (issue) => issue.code === "integer" && issue.field === "maxTasks",
      ),
    ).toBe(true);
    expect(() => buildProjectTeamDefinition(original, draft)).toThrow();
    expect(draft.limits.maxConcurrentExecutions).toBe("1");
  },
);
it("rejects unknown, self and worker-to-chief targets without silently rewriting them", () => {
  const original = team();
  const draft = createProjectTeamDraft(original);
  draft.roles.worker!.delegation = {
    enabled: true,
    allowedRoleIds: ["lead", "worker", "missing"],
    maxChildren: "1",
    maxConcurrentChildren: "1",
  };
  expect(
    getProjectTeamDraftIssues(original, draft).some(
      (issue) => issue.code === "targets",
    ),
  ).toBe(true);
  expect(draft.roles.worker!.delegation.allowedRoleIds).toEqual([
    "lead",
    "worker",
    "missing",
  ]);
});
it("does not widen budgets or permissions to repair delegation", () => {
  const original = team();
  const draft = createProjectTeamDraft(original);
  draft.roles.lead!.delegation = {
    enabled: true,
    allowedRoleIds: ["worker"],
    maxChildren: "3",
    maxConcurrentChildren: "2",
  };
  draft.roles.worker!.routing = {
    ...draft.roles.worker!.routing!,
    permissionMode: "full",
  };
  expect(
    getProjectTeamDraftIssues(original, draft).map((issue) => issue.code),
  ).toEqual(expect.arrayContaining(["capacity", "permission"]));
  expect(draft.limits).toEqual({
    maxTasks: "2",
    maxDepth: "1",
    maxConcurrentExecutions: "1",
  });
  expect(draft.roles.lead!.routing!.permissionMode).toBe("accept-edits");
});
it("preserves schema-valid legacy policies during instruction-only changes", () => {
  const original = team();
  const allowed = agentTeamDefinitionSchema.parse({
    ...original,
    roles: [
      {
        ...original.roles[0],
        delegation: {
          enabled: true,
          allowedRoleIds: ["worker"],
          maxChildren: 1,
          maxConcurrentChildren: 1,
        },
      },
      { ...original.roles[1], permissionMode: "full" },
    ],
  });
  const draft = createProjectTeamDraft(allowed);
  draft.rules = "New team rules";
  expect(buildProjectTeamDefinition(allowed, draft).roles).toEqual(
    allowed.roles,
  );
});
it("keeps dormant manual role policies valid without claiming execution capacity", () => {
  const original = team();
  const draft = createProjectTeamDraft(original);
  draft.limits.maxDepth = "0";
  draft.limits.maxTasks = "1";
  draft.roles.lead!.delegation = {
    enabled: true,
    allowedRoleIds: ["worker"],
    maxChildren: "1",
    maxConcurrentChildren: "1",
  };
  expect(buildProjectTeamDefinition(original, draft).limits).toEqual({
    maxDepth: 0,
    maxTasks: 1,
    maxConcurrentExecutions: 1,
  });
});
it("does not allow entry chief mutation or ID replacement", () => {
  const original = team();
  const draft = createProjectTeamDraft(original);
  draft.roles.worker!.id = "replacement";
  expect(() => buildProjectTeamDefinition(original, draft)).toThrow(
    "unique IDs",
  );
  draft.roles.worker!.id = "worker";
  draft.roles.lead!.kind = "worker";
  expect(() => buildProjectTeamDefinition(original, draft)).toThrow(
    "orchestrator",
  );
});
it.each([1, 2])(
  "edits graph-v%s role policies and budgets while preserving graph references",
  (version) => {
    const original = team();
    const limits = {
      maxConcurrentStages: 1,
      maxTransitions: 10,
      maxVisitsPerNode: 2,
      maxTraversalsPerEdge: 2,
      maxReworksPerBranch: 0,
      maxControlTurns: 10,
      deadlineMs: 10000,
    };
    const graph = agentTeamDefinitionSchema.parse({
      ...original,
      execution: {
        mode: "graph-v1",
        graph:
          version === 1
            ? {
                version: 1,
                entryNodeId: "stage",
                nodes: [{ id: "stage", roleId: "worker" }],
                edges: [],
                fanout: "all-matching-edges",
                joins: [],
                limits,
              }
            : {
                version: 2,
                entryNodeId: "control",
                nodes: [
                  { id: "control", roleId: "lead", kind: "controller" },
                  { id: "stage", roleId: "worker", kind: "stage" },
                ],
                edges: [
                  {
                    id: "dispatch",
                    producer: "controller-dispatch",
                    from: { kind: "controller", nodeId: "control" },
                    to: { kind: "stage", nodeId: "stage" },
                  },
                ],
                fanout: "all-matching-edges",
                joins: [],
                limits,
                controllerPolicy: {
                  dispatch: "explicit-command",
                  arrival: "reuse-current-review",
                  delegationAuthority: "accepted-request-ceiling",
                  finalization: "same-review-or-explicit-final-input",
                },
              },
      },
    });
    if (!("execution" in graph)) throw new Error("Expected a graph fixture");
    const draft = createProjectTeamDraft(graph);
    expect(
      addProjectTeamWorker(graph, draft, "new-worker").roles["new-worker"],
    ).toBeTruthy();
    expect(() => removeProjectTeamWorker(graph, draft, "worker")).toThrow();
    draft.rules = "Changed instructions";
    expect(buildProjectTeamDefinition(graph, draft)).toHaveProperty(
      "execution",
      graph.execution,
    );
    draft.limits.maxTasks = "3";
    expect(buildProjectTeamDefinition(graph, draft).limits.maxTasks).toBe(3);
    draft.execution = teamGraphExecution({
      ...graph.execution.graph,
      entryNodeId: "missing",
    });
    expect(() => buildProjectTeamDefinition(graph, draft)).toThrow();
  },
);

it.each(["success", "failure"] as const)(
  "preserves %s arrows and protects both directions while editing roles",
  (trigger) => {
    const baseline = team();
    const linked = agentTeamDefinitionSchema.parse({
      ...baseline,
      edges: [
        { id: "forward", fromRoleId: "lead", toRoleId: "worker", trigger },
        { id: "back", fromRoleId: "worker", toRoleId: "lead", trigger },
      ],
    });
    const draft = createProjectTeamDraft(linked);
    draft.roles.worker!.name = "Reviewer";
    draft.limits.maxTasks = "5";
    expect(getProjectTeamRemovalBlockers(linked, draft, "worker")).toEqual([
      "lead → Reviewer",
      "Reviewer → lead",
    ]);
    expect(() => removeProjectTeamWorker(linked, draft, "worker")).toThrow();
    const added = addProjectTeamWorker(linked, draft, "extra");
    const next = buildProjectTeamDefinition(
      linked,
      removeProjectTeamWorker(linked, added, "extra"),
    );
    expect(next.edges).toEqual(linked.edges);
    expect(next.roles[1]).toEqual({ ...linked.roles[1], name: "Reviewer" });
    expect(next.limits.maxTasks).toBe(5);
    expect(next.revision).toBe(linked.revision + 1);
  },
);

it("round-trips the specialty without changing worker instructions or privileges", () => {
  const base = team();
  const draft = createProjectTeamDraft(base);
  draft.roles.worker!.specialty = "tester";
  const next = buildProjectTeamDefinition(base, draft);
  expect(next.roles[1]).toEqual({ ...base.roles[1], specialty: "tester" });
  expect(createProjectTeamDraft(next).roles.worker!.specialty).toBe("tester");
  expect(
    agentTeamDefinitionSchema.safeParse({
      ...base,
      roles: [{ ...base.roles[0], specialty: "tester" }, base.roles[1]],
    }).success,
  ).toBe(false);
});
