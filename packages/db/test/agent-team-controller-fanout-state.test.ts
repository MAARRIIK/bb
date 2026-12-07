import { describe, expect, it } from "vitest";
import {
  completeAgentTeamFanoutReviewDisposition,
  getAgentTeamFanoutReviewHashes,
  parseAgentTeamFanoutReviewDisposition,
  type AgentTeamFanoutReceiptDraft,
} from "../src/data/agent-team-controller-fanout-state.js";

type ForkDraft = Extract<
  AgentTeamFanoutReceiptDraft,
  { kind: "fork-reserved" }
>;
function componentForkDraft(): ForkDraft {
  const membershipHash = "a".repeat(64);
  return {
    version: 1,
    kind: "fork-reserved",
    verdict: "accepted",
    trigger: "failure",
    sourceStageDecisionId: "stage-d",
    sourceResultId: "raw-d",
    sourceInputId: "input-d",
    verifierInputId: "review-input-d",
    originalBusinessRootDecisionId: "stage-d",
    sourceBranchRootDecisionId: "stage-d",
    sourceBranchEpoch: 0,
    verificationSourceHash: "b".repeat(64),
    decidedAt: 1,
    selectedEdgeSetHash: "c".repeat(64),
    membershipHash,
    inheritedPrefixReworks: 0,
    charges: {
      transitions: 2,
      tasks: 2,
      controlHolds: 3,
      edgeTraversals: [
        { edgeId: "fork-a", units: 1 },
        { edgeId: "fork-b", units: 1 },
      ],
      nodeVisits: [
        { nodeId: "a", units: 1 },
        { nodeId: "b\u0000c", units: 1 },
      ],
    },
    members: ["a", "b\u0000c"].map((nodeId, ordinal) => ({
      edgeId: ordinal === 0 ? "fork-a" : "fork-b",
      ordinal,
      branchRootDecisionId: "decision-" + ordinal,
      targetDecisionId: "decision-" + ordinal,
      nodeId,
      roleId: "role-" + ordinal,
      roleHash: "d".repeat(64),
      taskId: "task-" + ordinal,
      taskGeneration: 0,
      threadId: "thread-" + ordinal,
      queuedMessageId: "queue-" + ordinal,
      payloadHash: "e".repeat(64),
    })),
    tokenSpecs: [
      {
        tokenKey: JSON.stringify(["fanout-control-v1", "review-d", "final"]),
        owner: { kind: "fork", forkReviewDecisionId: "review-d" },
        capacity: 1,
        membershipHash,
        scopeCancelEpoch: 0,
        kind: "final",
        branchRootDecisionId: null,
        branchEpoch: null,
      },
      ...[0, 1].map((ordinal) => ({
        tokenKey: JSON.stringify([
          "fanout-control-v1",
          "review-d",
          "review",
          "decision-" + ordinal,
        ]),
        owner: { kind: "fork" as const, forkReviewDecisionId: "review-d" },
        capacity: 1 as const,
        membershipHash,
        scopeCancelEpoch: 0,
        kind: "review" as const,
        stageDecisionId: "decision-" + ordinal,
        branchRootDecisionId: "decision-" + ordinal,
        branchEpoch: 0,
      })),
    ],
  };
}

describe("G3 pure parser component node-array identity", () => {
  it("round-trips an internally valid synthetic fork with literal control characters without claiming DB or native authority", () => {
    const draft = componentForkDraft();
    const completed = completeAgentTeamFanoutReviewDisposition(draft);
    expect(completed).toMatchObject({
      kind: "fork-reserved",
      members: [{ nodeId: "a" }, { nodeId: "b\u0000c" }],
    });
    expect(parseAgentTeamFanoutReviewDisposition(completed)).toEqual(completed);
    expect(getAgentTeamFanoutReviewHashes(completed)).toEqual(
      getAgentTeamFanoutReviewHashes(JSON.parse(JSON.stringify(completed))),
    );
  });

  it("rejects distinct node arrays with the same NUL-joined encoding through the strict draft builder", () => {
    const draft = componentForkDraft();
    const memberNodes = draft.members.map((member) => member.nodeId).sort();
    draft.charges.nodeVisits = [
      { nodeId: "a\u0000b", units: 1 },
      { nodeId: "c", units: 1 },
    ];
    const chargedNodes = draft.charges.nodeVisits.map((node) => node.nodeId);
    expect(chargedNodes).not.toEqual(memberNodes);
    expect(chargedNodes.join("\u0000")).toBe(memberNodes.join("\u0000"));
    expect(() => completeAgentTeamFanoutReviewDisposition(draft)).toThrow(
      "Fanout whole-set charges differ from membership",
    );
  });
});
