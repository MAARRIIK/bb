import { describe, expect, it } from "vitest";
import {
  agentTeamDefinitionSchema,
  assertAgentTeamDelegation,
  getAgentTeamExecutionMode,
  isAgentTeamGraphDefinition,
} from "../src/agent-team.js";

function role(id: string, kind: "orchestrator" | "worker") {
  return {
    id,
    name: id,
    kind,
    providerId: "codex",
    model: "selected-model",
    reasoningLevel: "high",
    permissionMode: "accept-edits",
    accountBindingId: null,
    instructions: { systemPrompt: `${id} prompt`, rules: "", revision: 0 },
    delegation: {
      enabled: false,
      allowedRoleIds: [],
      maxChildren: 0,
      maxConcurrentChildren: 0,
    },
  };
}

function legacyDefinition() {
  return {
    id: "graph-team",
    name: "Graph team",
    projectId: "project-1",
    revision: 1,
    entryRoleId: "chief",
    instructions: { rules: "team rules", revision: 0 },
    limits: { maxConcurrentExecutions: 2, maxTasks: 10, maxDepth: 3 },
    roles: [role("chief", "orchestrator"), role("worker", "worker")],
    edges: [],
  };
}

function graphDefinition() {
  return {
    ...legacyDefinition(),
    execution: {
      mode: "graph-v1",
      graph: {
        version: 1,
        entryNodeId: "entry",
        nodes: [{ id: "entry", roleId: "worker" }],
        edges: [
          {
            id: "rework",
            fromNodeId: "entry",
            toNodeId: "entry",
            trigger: "rework",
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
      },
    },
  };
}

function forkJoinDefinition() {
  const draft = graphDefinition();
  return {
    ...draft,
    execution: {
      ...draft.execution,
      graph: {
        ...draft.execution.graph,
        nodes: [
          { id: "entry", roleId: "worker" },
          { id: "left", roleId: "worker" },
          { id: "right", roleId: "chief" },
          { id: "join", roleId: "worker" },
        ],
        edges: [
          {
            id: "a",
            fromNodeId: "entry",
            toNodeId: "left",
            trigger: "success",
          },
          {
            id: "b",
            fromNodeId: "entry",
            toNodeId: "right",
            trigger: "success",
          },
          { id: "c", fromNodeId: "left", toNodeId: "join", trigger: "success" },
          {
            id: "d",
            fromNodeId: "right",
            toNodeId: "join",
            trigger: "success",
          },
        ],
        joins: [
          {
            nodeId: "join",
            forkNodeId: "entry",
            forkTrigger: "success",
            policy: "all-selected-arrivals",
            correlation: "fork-instance",
            onMemberCancelled: "cancel",
            onClosedBranchStop: "conflict",
          },
        ],
      },
    },
  };
}

describe("agent team graph drafts", () => {
  it("preserves legacy JSON and its hash without injecting an execution mode", async () => {
    const draft = legacyDefinition();
    const before = JSON.stringify(draft);
    const parsed = agentTeamDefinitionSchema.parse(draft);
    expect(JSON.stringify(parsed)).toBe(before);
    const hash = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(parsed)),
    );
    expect(
      [...new Uint8Array(hash)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
    ).toBe("452357988179d6ef76fd9bb7b18b4bcf6122953ca49ff7dd157001719de39a86");
    expect(Object.hasOwn(parsed, "execution")).toBe(false);
    expect(getAgentTeamExecutionMode(parsed)).toBe("manual-v0");
    expect(isAgentTeamGraphDefinition(parsed)).toBe(false);
    expect(
      JSON.stringify(agentTeamDefinitionSchema.parse(JSON.parse(before))),
    ).toBe(before);
  });

  it("preserves a finite rework self-loop as explicit frozen graph data", () => {
    const draft = graphDefinition();
    const parsed = agentTeamDefinitionSchema.parse(draft);
    expect(getAgentTeamExecutionMode(parsed)).toBe("graph-v1");
    expect(isAgentTeamGraphDefinition(parsed)).toBe(true);
    if (!isAgentTeamGraphDefinition(parsed)) throw new Error("Expected graph");
    expect(parsed.execution).toEqual(draft.execution);
    expect(parsed.edges).toEqual([]);
    draft.execution.graph.nodes[0]!.roleId = "chief";
    draft.execution.graph.limits.maxControlTurns = 100;
    expect(parsed.execution.graph.nodes[0]!.roleId).toBe("worker");
    expect(parsed.execution.graph.limits.maxControlTurns).toBe(8);
    for (const value of [
      parsed,
      parsed.execution,
      parsed.execution.graph,
      parsed.execution.graph.nodes,
      parsed.execution.graph.nodes[0],
      parsed.execution.graph.edges,
      parsed.execution.graph.edges[0],
      parsed.execution.graph.joins,
      parsed.execution.graph.limits,
    ])
      expect(Object.isFrozen(value)).toBe(true);
  });

  it("allows role aliases and arrows back to the chief role without widening manual delegation", () => {
    const parsed = agentTeamDefinitionSchema.parse(forkJoinDefinition());
    expect(() =>
      assertAgentTeamDelegation({
        definition: parsed,
        parentRoleId: "chief",
        childRoleId: "chief",
        depth: 1,
        permissionCeiling: "accept-edits",
      }),
    ).toThrow("does not allow");
    expect(() =>
      assertAgentTeamDelegation({
        definition: parsed,
        parentRoleId: "worker",
        childRoleId: "chief",
        depth: 2,
        permissionCeiling: "accept-edits",
      }),
    ).toThrow("does not allow");
  });

  it("accepts a new bounded fork occurrence after a completed join", () => {
    const draft = forkJoinDefinition();
    draft.execution.graph.edges.push({
      id: "again",
      fromNodeId: "join",
      toNodeId: "entry",
      trigger: "rework",
    });
    expect(agentTeamDefinitionSchema.safeParse(draft).success).toBe(true);
  });

  it("rejects serial joins consuming the same fork outcome twice", () => {
    const draft = forkJoinDefinition();
    draft.execution.graph.nodes.push({ id: "second-join", roleId: "worker" });
    draft.execution.graph.edges.push({
      id: "serial-join",
      fromNodeId: "join",
      toNodeId: "second-join",
      trigger: "success",
    });
    draft.execution.graph.joins.push({
      ...draft.execution.graph.joins[0]!,
      nodeId: "second-join",
    });
    const parsed = agentTeamDefinitionSchema.safeParse(draft);
    expect(parsed.success).toBe(false);
    if (!parsed.success)
      expect(parsed.error.message).toContain(
        "A fork outcome can have only one closing join",
      );
  });

  it("allows different outcomes of one fork to close in separate join regions", () => {
    const draft = forkJoinDefinition();
    draft.execution.graph.nodes.push(
      { id: "failure-left", roleId: "worker" },
      { id: "failure-right", roleId: "worker" },
      { id: "failure-join", roleId: "worker" },
    );
    draft.execution.graph.edges.push(
      {
        id: "failure-a",
        fromNodeId: "entry",
        toNodeId: "failure-left",
        trigger: "failure",
      },
      {
        id: "failure-b",
        fromNodeId: "entry",
        toNodeId: "failure-right",
        trigger: "failure",
      },
      {
        id: "failure-c",
        fromNodeId: "failure-left",
        toNodeId: "failure-join",
        trigger: "success",
      },
      {
        id: "failure-d",
        fromNodeId: "failure-right",
        toNodeId: "failure-join",
        trigger: "success",
      },
    );
    draft.execution.graph.joins.push({
      ...draft.execution.graph.joins[0]!,
      nodeId: "failure-join",
      forkTrigger: "failure",
    });
    expect(agentTeamDefinitionSchema.safeParse(draft).success).toBe(true);
  });

  it("requires a nested fork to close its own frame before the outer join", () => {
    const draft = forkJoinDefinition();
    draft.execution.graph.nodes.push(
      { id: "inner-left", roleId: "worker" },
      { id: "inner-right", roleId: "worker" },
      { id: "inner-join", roleId: "worker" },
    );
    draft.execution.graph.edges = draft.execution.graph.edges
      .filter((edge) => edge.id !== "c")
      .concat([
        {
          id: "inner-a",
          fromNodeId: "left",
          toNodeId: "inner-left",
          trigger: "success",
        },
        {
          id: "inner-b",
          fromNodeId: "left",
          toNodeId: "inner-right",
          trigger: "success",
        },
        {
          id: "inner-c",
          fromNodeId: "inner-left",
          toNodeId: "inner-join",
          trigger: "success",
        },
        {
          id: "inner-d",
          fromNodeId: "inner-right",
          toNodeId: "inner-join",
          trigger: "success",
        },
        {
          id: "inner-out",
          fromNodeId: "inner-join",
          toNodeId: "join",
          trigger: "success",
        },
      ]);
    expect(agentTeamDefinitionSchema.safeParse(draft).success).toBe(false);
    draft.execution.graph.joins.push({
      ...draft.execution.graph.joins[0]!,
      nodeId: "inner-join",
      forkNodeId: "left",
    });
    expect(agentTeamDefinitionSchema.safeParse(draft).success).toBe(true);
  });

  it.each([
    [
      "unknown version",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.version = 2;
      },
    ],
    [
      "unknown mode",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.mode = "graph-v2";
      },
    ],
    [
      "missing entry",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.entryNodeId = "missing";
      },
    ],
    [
      "unknown node role",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.nodes[0]!.roleId = "missing";
      },
    ],
    [
      "duplicate node",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.nodes.push({
          ...draft.execution.graph.nodes[0]!,
        });
      },
    ],
    [
      "unknown edge target",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.edges[0]!.toNodeId = "missing";
      },
    ],
    [
      "duplicate edge ID",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.edges.push({
          ...draft.execution.graph.edges[0]!,
          trigger: "failure",
        });
      },
    ],
    [
      "duplicate transition",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.edges.push({
          ...draft.execution.graph.edges[0]!,
          id: "other",
        });
      },
    ],
    [
      "unknown outcome",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.edges[0]!.trigger = "looks-successful";
      },
    ],
    [
      "implicit first-match fanout",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.fanout = "first-match";
      },
    ],
    [
      "unbudgeted rework",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.limits.maxReworksPerBranch = 0;
      },
    ],
    [
      "zero transitions",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.limits.maxTransitions = 0;
      },
    ],
    [
      "unbounded visits",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.limits.maxVisitsPerNode =
          Number.POSITIVE_INFINITY;
      },
    ],
    [
      "fractional traversals",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.limits.maxTraversalsPerEdge = 1.5;
      },
    ],
    [
      "missing deadline",
      (draft: ReturnType<typeof graphDefinition>) => {
        Object.assign(draft.execution.graph.limits, { deadlineMs: undefined });
      },
    ],
    [
      "control turns without bound",
      (draft: ReturnType<typeof graphDefinition>) => {
        Object.assign(draft.execution.graph.limits, { maxControlTurns: null });
      },
    ],
    [
      "stage widens concurrency",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.limits.maxConcurrentStages = 3;
      },
    ],
    [
      "no room for entry depth",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.limits.maxDepth = 0;
      },
    ],
    [
      "no room for entry task",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.limits.maxTasks = 1;
        draft.limits.maxConcurrentExecutions = 1;
      },
    ],
    [
      "control character alias",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.nodes[0]!.id = "bad\u0000node";
      },
    ],
    [
      "trimmed alias",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.nodes[0]!.id = " entry ";
      },
    ],
    [
      "oversized alias",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.nodes[0]!.id = "x".repeat(129);
      },
    ],
    [
      "unreachable node",
      (draft: ReturnType<typeof graphDefinition>) => {
        draft.execution.graph.nodes.push({
          id: "unreachable",
          roleId: "worker",
        });
      },
    ],
  ])("rejects %s without execution", (_, mutate) => {
    const draft = graphDefinition();
    mutate(draft);
    expect(agentTeamDefinitionSchema.safeParse(draft).success).toBe(false);
  });

  it("rejects ambiguous legacy edges instead of silently ignoring them", () => {
    const draft = graphDefinition();
    expect(
      agentTeamDefinitionSchema.safeParse({
        ...draft,
        edges: [
          {
            id: "legacy",
            fromRoleId: "chief",
            toRoleId: "worker",
            trigger: "success",
          },
        ],
      }).success,
    ).toBe(false);
  });

  it.each([
    [
      "unknown fork",
      (draft: ReturnType<typeof forkJoinDefinition>) => {
        draft.execution.graph.joins[0]!.forkNodeId = "missing";
      },
    ],
    [
      "same-node fork",
      (draft: ReturnType<typeof forkJoinDefinition>) => {
        draft.execution.graph.joins[0]!.forkNodeId = "join";
      },
    ],
    [
      "wrong fork outcome",
      (draft: ReturnType<typeof forkJoinDefinition>) => {
        draft.execution.graph.joins[0]!.forkTrigger = "failure";
      },
    ],
    [
      "duplicate join policy",
      (draft: ReturnType<typeof forkJoinDefinition>) => {
        draft.execution.graph.joins.push({
          ...draft.execution.graph.joins[0]!,
        });
      },
    ],
    [
      "implicit role correlation",
      (draft: ReturnType<typeof forkJoinDefinition>) => {
        draft.execution.graph.joins[0]!.correlation = "role-id";
      },
    ],
    [
      "partial cancellation",
      (draft: ReturnType<typeof forkJoinDefinition>) => {
        draft.execution.graph.joins[0]!.onMemberCancelled = "ignore";
      },
    ],
    [
      "late child Stop cancels shared target",
      (draft: ReturnType<typeof forkJoinDefinition>) => {
        draft.execution.graph.joins[0]!.onClosedBranchStop = "cancel-parent";
      },
    ],
    [
      "loop bypasses open join",
      (draft: ReturnType<typeof forkJoinDefinition>) => {
        draft.execution.graph.edges.push({
          id: "loop",
          fromNodeId: "left",
          toNodeId: "entry",
          trigger: "rework",
        });
      },
    ],
    [
      "branch exits before join",
      (draft: ReturnType<typeof forkJoinDefinition>) => {
        draft.execution.graph.nodes.push({ id: "exit", roleId: "worker" });
        draft.execution.graph.edges.push({
          id: "exit",
          fromNodeId: "left",
          toNodeId: "exit",
          trigger: "failure",
        });
      },
    ],
  ])("rejects %s", (_, mutate) => {
    const draft = forkJoinDefinition();
    mutate(draft);
    expect(agentTeamDefinitionSchema.safeParse(draft).success).toBe(false);
  });

  it("rejects missing graph budgets and undeclared configuration rather than applying defaults", () => {
    const draft = graphDefinition();
    for (const key of Object.keys(draft.execution.graph.limits)) {
      expect(
        agentTeamDefinitionSchema.safeParse({
          ...draft,
          execution: {
            ...draft.execution,
            graph: {
              ...draft.execution.graph,
              limits: Object.fromEntries(
                Object.entries(draft.execution.graph.limits).filter(
                  ([name]) => name !== key,
                ),
              ),
            },
          },
        }).success,
      ).toBe(false);
    }
    expect(
      agentTeamDefinitionSchema.safeParse({
        ...draft,
        execution: { ...draft.execution, automatic: true },
      }).success,
    ).toBe(false);
    expect(
      agentTeamDefinitionSchema.safeParse({
        ...legacyDefinition(),
        execution: undefined,
      }).success,
    ).toBe(false);
  });
});
