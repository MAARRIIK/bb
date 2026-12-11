import { z } from "zod";
import { systemThreadInterruptedReasonSchema } from "@bb/domain";
import type {
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
} from "../schema.js";
import { AgentTeamStateError } from "./agent-teams.js";
import { hashAgentTeamGraphPayload } from "./agent-team-graph.js";

type Scope = typeof agentTeamGraphScopes.$inferSelect;
type Decision = typeof agentTeamGraphDecisions.$inferSelect;
export type AgentTeamFanoutState = NonNullable<Scope["fanoutState"]>;
export type AgentTeamFanoutReceipt = NonNullable<
  Decision["reviewFanoutDisposition"]
>;
type Token = AgentTeamFanoutState["tokens"][number];
type TokenSpec = Token["spec"];

const id = z.string().min(1).max(128);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const safe = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positive = safe.min(1);
const tokenKey = z.string().min(1).max(512);
const outcome = z.enum(["success", "failure"]);
const budgetOrder = [
  "reworks-per-branch",
  "transitions",
  "traversals-per-edge",
  "visits-per-node",
  "tasks",
  "control-turns",
] as const;
const budgetReason = z.enum(budgetOrder);
const failure = z.strictObject({
  version: z.literal(1),
  reason: z.enum([
    "branch-cancelled",
    "rework_disabled",
    "budget-exhausted",
    "chief-native-failed",
    "chief-native-cancelled",
    "chief-native-uncertain",
    "final-native-failed",
  ]),
  sourceDecisionId: id,
  sourceInputId: id.nullable(),
  sourceProofHash: hash,
  branchRootDecisionId: id.nullable(),
  scopeCancelEpoch: safe,
  branchEpoch: safe.nullable(),
  decidedAt: safe,
});
const native = {
  originalRequestId: id,
  requestId: id,
  turnId: id,
  providerId: id,
  providerSessionId: id.nullable(),
  proofHash: hash,
};
const rawNative = z.strictObject({
  ...native,
  eventSequence: safe,
  outputHash: hash,
  outputTruncated: z.boolean(),
});
const reviewNative = z.strictObject({
  ...native,
  reviewDecisionId: id,
  inputId: id,
});
const arrivalFields = {
  branchRootDecisionId: id,
  branchEpoch: safe,
  currentVisitDecisionId: id,
  nodeId: id,
  roleId: id,
  rawResultId: id,
  rawInputId: id,
  verdict: z.literal("accepted"),
  businessOutcome: outcome,
  selectedReturnEdgeId: id,
  rawNativeSource: rawNative,
  reviewNativeSource: reviewNative,
};
const arrivalDraft = z.strictObject(arrivalFields);
const arrival = z.strictObject({ ...arrivalFields, arrivalReceiptHash: hash });
const tokenOwner = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fork"), forkReviewDecisionId: id }),
  z.strictObject({ kind: z.literal("prefix"), ownerReviewDecisionId: id }),
]);
const tokenBase = {
  tokenKey,
  owner: tokenOwner,
  capacity: z.literal(1),
  membershipHash: hash.nullable(),
  scopeCancelEpoch: safe,
};
const reviewTokenFields = {
  kind: z.literal("review"),
  stageDecisionId: id,
  branchRootDecisionId: id,
  branchEpoch: safe,
};
const finalTokenFields = {
  kind: z.literal("final"),
  branchRootDecisionId: z.null(),
  branchEpoch: z.null(),
};
const tokenSpecDraft = z.discriminatedUnion("kind", [
  z.strictObject({ ...tokenBase, ...reviewTokenFields }),
  z.strictObject({ ...tokenBase, ...finalTokenFields }),
]);
const tokenSpec = z.discriminatedUnion("kind", [
  z.strictObject({
    ...tokenBase,
    ...reviewTokenFields,
    sourceReceiptHash: hash,
  }),
  z.strictObject({
    ...tokenBase,
    ...finalTokenFields,
    sourceReceiptHash: hash,
  }),
]);
const member = z.strictObject({
  edgeId: id,
  ordinal: safe,
  branchRootDecisionId: id,
  targetDecisionId: id,
  nodeId: id,
  roleId: id,
  roleHash: hash,
  taskId: id,
  taskGeneration: z.literal(0),
  threadId: id,
  queuedMessageId: id,
  payloadHash: hash,
});
const charges = z.strictObject({
  transitions: safe,
  tasks: safe,
  controlHolds: safe,
  edgeTraversals: z
    .array(z.strictObject({ edgeId: id, units: positive }))
    .max(1000),
  nodeVisits: z
    .array(z.strictObject({ nodeId: id, units: positive }))
    .max(1000),
});
const receiptBase = {
  version: z.literal(1),
  sourceStageDecisionId: id,
  sourceResultId: id,
  sourceInputId: id,
  verifierInputId: id,
  originalBusinessRootDecisionId: id,
  sourceBranchRootDecisionId: id,
  sourceBranchEpoch: safe,
  verificationSourceHash: hash,
  decidedAt: safe,
  charges,
};
const accepted = {
  ...receiptBase,
  verdict: z.literal("accepted"),
  trigger: outcome,
};
const rejected = { ...receiptBase, verdict: z.literal("rejected") };
const forkFields = {
  ...accepted,
  kind: z.literal("fork-reserved"),
  selectedEdgeSetHash: hash,
  membershipHash: hash,
  inheritedPrefixReworks: safe,
  members: z.array(member).length(2),
};
const arrivedFields = {
  ...accepted,
  kind: z.literal("branch-arrived"),
  edgeId: id,
  forkReviewDecisionId: id,
  membershipHash: hash,
};
const returnFields = {
  ...accepted,
  kind: z.literal("controller-return"),
  edgeId: id,
};
const reworkFields = {
  ...rejected,
  kind: z.literal("rework-reserved"),
  edgeId: id,
  targetDecisionId: id,
  nextReworkOrdinal: positive,
};
const exhaustedAccepted = z.strictObject({
  ...accepted,
  kind: z.literal("exhausted"),
  selectedEdgeSetHash: hash,
  exhaustion: z.strictObject({
    kind: z.literal("budgets"),
    reasons: z.array(budgetReason).min(1).max(6),
  }),
});
const exhaustedDisabled = z.strictObject({
  ...rejected,
  kind: z.literal("exhausted"),
  route: z.null(),
  exhaustion: z.strictObject({ kind: z.literal("rework_disabled") }),
});
const exhaustedRejected = z.strictObject({
  ...rejected,
  kind: z.literal("exhausted"),
  edgeId: id,
  exhaustion: z.strictObject({
    kind: z.literal("budgets"),
    reasons: z.array(budgetReason).min(1).max(6),
  }),
});
const receiptDraftSchema = z.union([
  z.strictObject({
    ...forkFields,
    tokenSpecs: z.array(tokenSpecDraft).length(3),
  }),
  z.strictObject({ ...arrivedFields, arrival: arrivalDraft }),
  z.strictObject({ ...returnFields, tokenSpec: tokenSpecDraft }),
  z.strictObject({ ...reworkFields, tokenSpec: tokenSpecDraft }),
  exhaustedAccepted,
  exhaustedDisabled,
  exhaustedRejected,
]);
const receiptSchema = z.union([
  z.strictObject({ ...forkFields, tokenSpecs: z.array(tokenSpec).length(3) }),
  z.strictObject({ ...arrivedFields, arrival }),
  z.strictObject({ ...returnFields, tokenSpec }),
  z.strictObject({ ...reworkFields, tokenSpec }),
  exhaustedAccepted,
  exhaustedDisabled,
  exhaustedRejected,
]);
export type AgentTeamFanoutReceiptDraft = z.infer<typeof receiptDraftSchema>;
const admissionBase = {
  queuedMessageId: id,
  inputId: id,
  executionId: id,
  originalRequestId: id,
  requestId: id,
  providerId: id,
  providerSessionId: id.nullable(),
  requestGeneration: safe,
  scopeCancelEpoch: safe,
  readyOrdinal: positive,
  issuedAt: safe,
};
const admission = z.discriminatedUnion("kind", [
  z.strictObject({
    ...admissionBase,
    kind: z.literal("control"),
    controlDecisionId: id,
    chiefEpoch: safe,
    branchEpoch: safe.nullable(),
  }),
  z.strictObject({
    ...admissionBase,
    kind: z.literal("stage"),
    stageDecisionId: id,
    branchEpoch: safe,
  }),
]);
const binding = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("decision"), controlDecisionId: id }),
  z.strictObject({
    kind: z.literal("input"),
    controlDecisionId: id,
    inputId: id,
    queuedMessageId: id,
  }),
]);
const release = z.strictObject({
  kind: z.enum([
    "not-admitted-owned-review",
    "worker-stop-ack",
    "input-stop-ack",
    "all-members-settled-final",
    "all-branches-settled-failure",
  ]),
  operationId: id,
  sourceProofHash: hash,
  scopeCancelEpoch: safe,
  branchEpoch: safe.nullable(),
  ownedDecisionId: id,
  ownedInputId: id.nullable(),
  settledAt: safe,
});
const controlToken = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("reserved"),
    spec: tokenSpec,
    binding: binding.nullable(),
  }),
  z.strictObject({ state: z.literal("consumed"), spec: tokenSpec, admission }),
  z.strictObject({ state: z.literal("released"), spec: tokenSpec, release }),
]);
const scopeState = z.strictObject({
  version: z.literal(1),
  revision: safe,
  nextReadyOrdinal: positive,
  forkReviewDecisionId: id.nullable(),
  fairness: z.strictObject({
    lastAdmitted: z
      .strictObject({
        readyOrdinal: positive,
        kind: z.enum(["bootstrap", "stage", "review", "final"]),
        inputId: id,
        admissionProofHash: hash,
      })
      .nullable(),
    controlPreferenceUsed: z.boolean(),
  }),
  aggregateFailure: failure.nullable(),
  closeWorkIntent: z
    .strictObject({
      version: z.literal(1),
      kind: z.enum(["launch-failed", "branch-failed"]),
      operationId: id,
      cause: failure,
      chiefLeaseProofHash: hash,
      requestedAt: safe,
      scopeFence: z.strictObject({
        oldRequestGeneration: safe,
        newRequestGeneration: safe,
        oldOwnerGeneration: safe,
        newOwnerGeneration: safe,
        oldScopeCancelEpoch: safe,
        newScopeCancelEpoch: safe,
      }),
    })
    .nullable(),
  tokens: z.array(controlToken).max(1001),
});

function conflict(message: string): never {
  throw new AgentTeamStateError("conflict", message);
}
function parse<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  if (!result.success) conflict("Malformed fanout " + label);
  return result.data;
}
function orderedUnique(values: readonly string[], label: string): void {
  if (values.some((value, index) => index > 0 && values[index - 1]! >= value))
    conflict("Noncanonical fanout " + label);
}
function unique(values: readonly string[], label: string): void {
  if (new Set(values).size !== values.length)
    conflict("Duplicate fanout " + label);
}
export function agentTeamFanoutControlTokenKey(
  spec: Pick<TokenSpec, "owner" | "kind"> & { stageDecisionId?: string },
): string {
  const owner = spec.owner;
  const prefix =
    owner.kind === "fork" ? "fanout-control-v1" : "prefix-control-v1";
  const decisionId =
    owner.kind === "fork"
      ? owner.forkReviewDecisionId
      : owner.ownerReviewDecisionId;
  if (spec.kind === "review") {
    if (spec.stageDecisionId === undefined)
      conflict("Fanout review token has no stage");
    return JSON.stringify([prefix, decisionId, "review", spec.stageDecisionId]);
  }
  return JSON.stringify([prefix, decisionId, "final"]);
}
function validateTokenSpec(spec: z.infer<typeof tokenSpecDraft>): void {
  if (spec.tokenKey !== agentTeamFanoutControlTokenKey(spec))
    conflict("Fanout token key differs from immutable owner");
  if ((spec.owner.kind === "prefix") !== (spec.membershipHash === null))
    conflict("Fanout token lexical membership differs from owner");
}
function validateCharges(receipt: AgentTeamFanoutReceiptDraft): void {
  orderedUnique(
    receipt.charges.edgeTraversals.map((edge) => edge.edgeId),
    "edge charges",
  );
  orderedUnique(
    receipt.charges.nodeVisits.map((node) => node.nodeId),
    "node charges",
  );
  if (
    receipt.charges.edgeTraversals.reduce(
      (sum, edge) => sum + edge.units,
      0,
    ) !== receipt.charges.transitions ||
    receipt.charges.nodeVisits.reduce((sum, node) => sum + node.units, 0) !==
      receipt.charges.tasks
  )
    conflict("Fanout charge sums differ from actual allocations");
  if (receipt.kind === "exhausted") {
    if (
      receipt.charges.tasks !== 0 ||
      receipt.charges.transitions !== 0 ||
      receipt.charges.controlHolds !== 0 ||
      receipt.charges.edgeTraversals.length !== 0 ||
      receipt.charges.nodeVisits.length !== 0
    )
      conflict("Exhausted fanout receipt spends capacity");
    if (receipt.exhaustion.kind === "budgets") {
      const ranks = receipt.exhaustion.reasons.map((reason) =>
        budgetOrder.indexOf(reason),
      );
      if (ranks.some((rank, index) => index > 0 && ranks[index - 1]! >= rank))
        conflict("Noncanonical fanout exhaustion reasons");
    }
    return;
  }
  const count = receipt.kind === "fork-reserved" ? 2 : 1;
  const tasks =
    receipt.kind === "fork-reserved"
      ? 2
      : receipt.kind === "rework-reserved"
        ? 1
        : 0;
  const holds =
    receipt.kind === "fork-reserved"
      ? 3
      : receipt.kind === "branch-arrived"
        ? 0
        : 1;
  if (
    receipt.charges.transitions !== count ||
    receipt.charges.tasks !== tasks ||
    receipt.charges.controlHolds !== holds ||
    receipt.charges.edgeTraversals.some((edge) => edge.units !== 1) ||
    receipt.charges.nodeVisits.some((node) => node.units !== 1)
  )
    conflict("Fanout receipt charges differ from typed outcome");
  if (
    receipt.kind !== "fork-reserved" &&
    (receipt.charges.edgeTraversals.length !== 1 ||
      receipt.charges.edgeTraversals[0]!.edgeId !== receipt.edgeId)
  )
    conflict("Fanout selected edge differs from charge");
}
function validateDraft(receipt: AgentTeamFanoutReceiptDraft): void {
  validateCharges(receipt);
  if (receipt.kind === "fork-reserved") {
    orderedUnique(
      receipt.members.map((member) => member.edgeId),
      "member edges",
    );
    for (const field of [
      "branchRootDecisionId",
      "targetDecisionId",
      "nodeId",
      "roleId",
      "taskId",
      "threadId",
      "queuedMessageId",
    ] as const)
      unique(
        receipt.members.map((member) => member[field]),
        "member " + field,
      );
    if (
      receipt.members.some(
        (member, index) =>
          member.ordinal !== index ||
          member.branchRootDecisionId !== member.targetDecisionId,
      )
    )
      conflict("Fanout member ordinal or initial root differs");
    const memberNodes = receipt.members.map((member) => member.nodeId).sort();
    if (
      receipt.charges.edgeTraversals.some(
        (edge, index) => edge.edgeId !== receipt.members[index]?.edgeId,
      ) ||
      receipt.charges.nodeVisits.length !== memberNodes.length ||
      receipt.charges.nodeVisits.some(
        (node, index) => node.nodeId !== memberNodes[index],
      )
    )
      conflict("Fanout whole-set charges differ from membership");
    orderedUnique(
      receipt.tokenSpecs.map((spec) => spec.tokenKey),
      "receipt token specs",
    );
    const forkOwners = receipt.tokenSpecs.map((spec) =>
      spec.owner.kind === "fork" ? spec.owner.forkReviewDecisionId : null,
    );
    if (new Set(forkOwners).size !== 1 || forkOwners[0] === null)
      conflict("Fanout token specs do not share one producing review");
    unique(
      receipt.tokenSpecs
        .filter((spec) => spec.kind === "review")
        .map((spec) => spec.stageDecisionId),
      "member review token stages",
    );
    for (const spec of receipt.tokenSpecs) {
      validateTokenSpec(spec);
      if (
        spec.owner.kind !== "fork" ||
        spec.membershipHash !== receipt.membershipHash
      )
        conflict("Fanout token owner differs from fork membership");
      if (
        spec.kind === "review" &&
        !receipt.members.some(
          (member) =>
            member.targetDecisionId === spec.stageDecisionId &&
            member.branchRootDecisionId === spec.branchRootDecisionId,
        )
      )
        conflict("Fanout review token differs from selected member");
    }
    if (
      receipt.tokenSpecs.filter((spec) => spec.kind === "final").length !== 1 ||
      receipt.tokenSpecs.filter((spec) => spec.kind === "review").length !== 2
    )
      conflict("Fanout requires N review and one final token");
  } else if (receipt.kind === "controller-return") {
    validateTokenSpec(receipt.tokenSpec);
    if (
      receipt.tokenSpec.kind !== "final" ||
      receipt.tokenSpec.owner.kind !== "prefix"
    )
      conflict("Fanout prefix return lacks protected final token");
  } else if (receipt.kind === "rework-reserved") {
    validateTokenSpec(receipt.tokenSpec);
    if (
      receipt.tokenSpec.kind !== "review" ||
      receipt.tokenSpec.stageDecisionId !== receipt.targetDecisionId ||
      receipt.tokenSpec.branchRootDecisionId !==
        receipt.sourceBranchRootDecisionId ||
      receipt.tokenSpec.branchEpoch !== receipt.sourceBranchEpoch
    )
      conflict("Fanout rework review token differs from new owned visit");
  } else if (receipt.kind === "branch-arrived") {
    const fact = receipt.arrival;
    if (
      fact.branchRootDecisionId !== receipt.sourceBranchRootDecisionId ||
      fact.branchEpoch !== receipt.sourceBranchEpoch ||
      fact.currentVisitDecisionId !== receipt.sourceStageDecisionId ||
      fact.rawResultId !== receipt.sourceResultId ||
      fact.rawInputId !== receipt.sourceInputId ||
      fact.businessOutcome !== receipt.trigger ||
      fact.selectedReturnEdgeId !== receipt.edgeId ||
      fact.reviewNativeSource.inputId !== receipt.verifierInputId
    )
      conflict("Fanout arrival differs from verified source tuple");
  }
}
function projectReceipt(
  receipt: AgentTeamFanoutReceipt,
): AgentTeamFanoutReceiptDraft {
  switch (receipt.kind) {
    case "fork-reserved":
      return {
        ...receipt,
        tokenSpecs: receipt.tokenSpecs.map((spec) => {
          const { sourceReceiptHash, ...projection } = spec;
          void sourceReceiptHash;
          return projection;
        }),
      };
    case "controller-return":
    case "rework-reserved": {
      const { sourceReceiptHash, ...projection } = receipt.tokenSpec;
      void sourceReceiptHash;
      return { ...receipt, tokenSpec: projection };
    }
    case "branch-arrived": {
      const { arrivalReceiptHash, ...projection } = receipt.arrival;
      void arrivalReceiptHash;
      return { ...receipt, arrival: projection };
    }
    case "exhausted":
      return receipt;
  }
}
function authorityHash(receipt: AgentTeamFanoutReceiptDraft): string {
  return hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-review-authority",
    version: 1,
    receipt,
  });
}
export function parseAgentTeamFanoutReviewDisposition(
  value: unknown,
): AgentTeamFanoutReceipt {
  const receipt: AgentTeamFanoutReceipt = parse(
    receiptSchema,
    value,
    "review disposition",
  );
  const projection = projectReceipt(receipt);
  validateDraft(projection);
  const authority = authorityHash(projection);
  const specs =
    receipt.kind === "fork-reserved"
      ? receipt.tokenSpecs
      : receipt.kind === "controller-return" ||
          receipt.kind === "rework-reserved"
        ? [receipt.tokenSpec]
        : [];
  if (
    specs.some((spec) => spec.sourceReceiptHash !== authority) ||
    (receipt.kind === "branch-arrived" &&
      receipt.arrival.arrivalReceiptHash !== authority)
  )
    conflict("Fanout receipt self-reference hash differs from authority");
  return receipt;
}
export function completeAgentTeamFanoutReviewDisposition(
  value: AgentTeamFanoutReceiptDraft,
): AgentTeamFanoutReceipt {
  const draft = parse(receiptDraftSchema, value, "review draft");
  validateDraft(draft);
  const sourceReceiptHash = authorityHash(draft);
  switch (draft.kind) {
    case "fork-reserved":
      return parseAgentTeamFanoutReviewDisposition({
        ...draft,
        tokenSpecs: draft.tokenSpecs.map((spec) => ({
          ...spec,
          sourceReceiptHash,
        })),
      });
    case "controller-return":
    case "rework-reserved":
      return parseAgentTeamFanoutReviewDisposition({
        ...draft,
        tokenSpec: { ...draft.tokenSpec, sourceReceiptHash },
      });
    case "branch-arrived":
      return parseAgentTeamFanoutReviewDisposition({
        ...draft,
        arrival: { ...draft.arrival, arrivalReceiptHash: sourceReceiptHash },
      });
    case "exhausted":
      return parseAgentTeamFanoutReviewDisposition(draft);
  }
}
export function getAgentTeamFanoutReviewHashes(value: unknown): {
  receipt: AgentTeamFanoutReceipt;
  authorityHash: string;
  payloadHash: string;
} {
  const receipt = parseAgentTeamFanoutReviewDisposition(value);
  return {
    receipt,
    authorityHash: authorityHash(projectReceipt(receipt)),
    payloadHash: hashAgentTeamGraphPayload({
      domain: "agent-team-fanout-review-stored-payload",
      version: 1,
      receipt,
    }),
  };
}
export function parseAgentTeamFanoutScopeState(
  value: unknown,
  compilerVersion: "controller-fanout-v1",
): AgentTeamFanoutState;
export function parseAgentTeamFanoutScopeState(
  value: unknown,
  compilerVersion: string | null,
): AgentTeamFanoutState | null;
export function parseAgentTeamFanoutScopeState(
  value: unknown,
  compilerVersion: string | null,
): AgentTeamFanoutState | null {
  if (compilerVersion !== "controller-fanout-v1") {
    if (value !== null) conflict("Old compiler has fanout state");
    return null;
  }
  const state: AgentTeamFanoutState = parse(scopeState, value, "scope state");
  orderedUnique(
    state.tokens.map((token) => token.spec.tokenKey),
    "scope tokens",
  );
  for (const token of state.tokens) {
    validateTokenSpec(token.spec);
    if (
      token.spec.owner.kind === "fork" &&
      token.spec.owner.forkReviewDecisionId !== state.forkReviewDecisionId
    )
      conflict("Fanout scope token belongs to another fork");
    if (
      token.state === "consumed" &&
      (token.admission.kind !== "control" ||
        token.admission.branchEpoch !== token.spec.branchEpoch ||
        token.admission.scopeCancelEpoch !== token.spec.scopeCancelEpoch ||
        token.admission.readyOrdinal >= state.nextReadyOrdinal)
    )
      conflict("Consumed fanout token has no exact control admission shape");
    if (
      token.state === "released" &&
      (token.release.branchEpoch !== token.spec.branchEpoch ||
        token.release.scopeCancelEpoch !== token.spec.scopeCancelEpoch)
    )
      conflict("Released fanout token differs from owned epoch");
  }
  if (
    state.fairness.lastAdmitted !== null &&
    state.fairness.lastAdmitted.readyOrdinal >= state.nextReadyOrdinal
  )
    conflict("Fanout admission exceeds allocated readiness ordinals");
  if (state.closeWorkIntent !== null && state.aggregateFailure === null)
    conflict("Fanout work closure has no aggregate failure");
  if (state.closeWorkIntent?.kind === "branch-failed" &&
    (state.closeWorkIntent.scopeFence.newRequestGeneration !== state.closeWorkIntent.scopeFence.oldRequestGeneration + 1 ||
      state.closeWorkIntent.scopeFence.newOwnerGeneration !== state.closeWorkIntent.scopeFence.oldOwnerGeneration + 1 ||
      state.closeWorkIntent.scopeFence.newScopeCancelEpoch !== state.closeWorkIntent.scopeFence.oldScopeCancelEpoch + 1 ||
      state.closeWorkIntent.cause.reason !== "branch-cancelled" ||
      hashAgentTeamGraphPayload(state.closeWorkIntent.cause) !== hashAgentTeamGraphPayload(state.aggregateFailure)))
    conflict("Branch failure closure differs from its durable branch cancellation cause");
  return state;
}

const provenanceBase = {
  version: z.literal(1),
  originalBusinessRootDecisionId: id,
  parentBranchRootDecisionId: z.null(),
  capturedBranchCancelEpoch: safe,
  inheritedPrefixReworks: safe,
};
const provenance = z.discriminatedUnion("kind", [
  z.strictObject({
    ...provenanceBase,
    kind: z.literal("prefix"),
    inheritedPrefixReworks: z.literal(0),
  }),
  z.strictObject({
    ...provenanceBase,
    kind: z.literal("fork-member"),
    forkReviewDecisionId: id,
    ordinal: safe.max(1),
    membershipHash: hash,
  }),
]);
const branchState = z.strictObject({
  version: z.literal(1),
  revision: safe,
  branchCancelEpoch: safe,
  currentVisitDecisionId: id,
  phase: z.enum(["open", "arrived", "cancel-pending", "settled"]),
  arrival: z
    .strictObject({
      fact: arrival,
      successfulReviewSettlementProofHash: hash.nullable(),
    })
    .nullable(),
  failure: failure.nullable(),
  stop: z
    .strictObject({
      version: z.literal(1),
      purpose: z.literal("graph-branch"),
      operationId: id,
      branchRootDecisionId: id,
      retiredBranchEpoch: safe,
      newBranchEpoch: safe,
      sourceProofHash: hash,
      targetVisitDecisionIds: z.array(id).min(1).max(1000),
      reviewStopOperationId: id.nullable(),
      requestedAt: safe,
      state: z.enum(["requested", "settled"]),
    })
    .nullable(),
});
export function parseAgentTeamFanoutBranchMetadata(
  decision: Pick<
    Decision,
    | "id"
    | "kind"
    | "targetKind"
    | "branchRootDecisionId"
    | "branchProvenance"
    | "branchState"
  >,
) {
  if (
    decision.branchRootDecisionId === null ||
    decision.branchProvenance === null
  )
    conflict("Fanout visit has no immutable branch provenance");
  const parsedProvenance: NonNullable<Decision["branchProvenance"]> = parse(
    provenance,
    decision.branchProvenance,
    "branch provenance",
  );
  const root = decision.branchRootDecisionId === decision.id;
  if (
    root &&
    (decision.targetKind !== "stage" ||
      !["controller-dispatch", "result-edge"].includes(decision.kind))
  )
    conflict("Fanout branch state owner is not a real stage root");
  const parsedState: Decision["branchState"] = root
    ? parse(branchState, decision.branchState, "branch state")
    : null;
  if (!root && decision.branchState !== null)
    conflict("Fanout nonroot visit owns mutable branch state");
  if (
    parsedProvenance.kind === "prefix" &&
    parsedProvenance.originalBusinessRootDecisionId !==
      decision.branchRootDecisionId
  )
    conflict("Fanout prefix root differs from original business activation");
  if (
    parsedState?.stop !== null &&
    parsedState?.stop !== undefined &&
    (parsedState.stop.branchRootDecisionId !== decision.id ||
      parsedState.stop.newBranchEpoch !==
        parsedState.stop.retiredBranchEpoch + 1 ||
      parsedState.stop.newBranchEpoch !== parsedState.branchCancelEpoch)
  )
    conflict("Fanout branch Stop epoch differs from its owned root");
  return {
    rootDecisionId: decision.branchRootDecisionId,
    provenance: parsedProvenance,
    state: parsedState,
  };
}

type Snapshot = Extract<Extract<
  NonNullable<Decision["admissionLease"]>["intent"], { kind: "final" }
>["snapshot"], { version: 1 }>;
type WithoutSnapshotHash<T> = T extends unknown
  ? Omit<T, "snapshotHash">
  : never;
type FinalSnapshotDraft = WithoutSnapshotHash<Snapshot>;

const settledReviewNativeSchema = z.strictObject({
  ...native,
  reviewDecisionId: id,
  inputId: id,
  successfulSettlementProofHash: hash,
});

const settledArrivalSchema = z.strictObject({
  ...arrivalFields,
  arrivalReceiptHash: hash,
  rawNativeSource: rawNative,
  reviewNativeSource: settledReviewNativeSchema,
});

const settledMemberSchema = z.strictObject({
  ...arrivalFields,
  arrivalReceiptHash: hash,
  rawNativeSource: rawNative,
  reviewNativeSource: settledReviewNativeSchema,
  ordinal: safe,
});

const snapshotShape = {
  version: z.literal(1),
  businessSpecificationRootDecisionId: id,
  businessSpecificationHash: hash,
};
const forkShape = {
  ...snapshotShape,
  kind: z.literal("fork"),
  forkReviewDecisionId: id,
  membershipHash: hash,
  members: z.array(settledMemberSchema),
};
const prefixShape = {
  ...snapshotShape,
  kind: z.literal("prefix"),
  ownerReviewDecisionId: id,
  source: settledArrivalSchema,
};
const finalDraftSchema = z.discriminatedUnion("kind", [
  z.strictObject(forkShape),
  z.strictObject(prefixShape),
]);
const finalFullSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...forkShape, snapshotHash: hash }),
  z.strictObject({ ...prefixShape, snapshotHash: hash }),
]);

function enforceForkCanonicalMembers(
  members: readonly {
    branchRootDecisionId: string;
    rawResultId: string;
    rawInputId: string;
    currentVisitDecisionId: string;
    ordinal: number;
  }[],
): void {
  unique(
    members.map((member) => member.branchRootDecisionId),
    "fork branch root decision id",
  );
  unique(members.map((member) => member.rawResultId), "fork raw result id");
  unique(members.map((member) => member.rawInputId), "fork raw input id");
  unique(
    members.map((member) => member.currentVisitDecisionId),
    "fork current visit decision id",
  );
  if (members.some((member, index) => member.ordinal !== index))
    conflict("Noncanonical fanout fork member ordinal");
}

function selfHash(snapshot: FinalSnapshotDraft): string {
  return hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-final-snapshot",
    version: 1,
    snapshot,
  });
}

export function completeAgentTeamFanoutFinalSnapshot(
  value: FinalSnapshotDraft,
): Snapshot {
  const draft = parse(finalDraftSchema, value, "final snapshot draft");
  if (draft.kind === "fork") enforceForkCanonicalMembers(draft.members);
  return { ...draft, snapshotHash: selfHash(draft) };
}

export function parseAgentTeamFanoutFinalSnapshot(value: unknown): Snapshot {
  const snapshot = parse(finalFullSchema, value, "final snapshot");
  const { snapshotHash, ...rawDraft } = snapshot;
  const draft = parse(finalDraftSchema, rawDraft, "final snapshot draft");
  if (draft.kind === "fork") enforceForkCanonicalMembers(draft.members);
  if (selfHash(draft) !== snapshotHash)
    conflict("Fanout final snapshot self hash mismatch");
  return snapshot;
}

type FinalEnvelope = Extract<Extract<NonNullable<Decision["admissionLease"]>["intent"], { kind: "final" }>["snapshot"], { version: 2 }>;
type FinalManifest = FinalEnvelope["sourceManifest"];
type FinalManifestDraft = Omit<FinalManifest, "manifestHash">;
type FinalEnvelopeDraft = Omit<FinalEnvelope, "snapshotHash">;

const finalManifestOwner = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fork"), forkReviewDecisionId: id,
    forkReceiptAuthorityHash: hash, forkReceiptPayloadHash: hash, membershipHash: hash }),
  z.strictObject({ kind: z.literal("prefix"), ownerReviewDecisionId: id,
    ownerReceiptAuthorityHash: hash, ownerReceiptPayloadHash: hash }),
]);
const finalPrefixSource = z.strictObject({
  sourceStageDecisionId: id, sourceTaskId: id, sourceInputId: id, sourceResultId: id,
  sourceQueuedMessageId: id, sourceExecutionId: id, taskGeneration: safe, requestGeneration: safe,
  rawReviewSourceHash: hash, verificationSourceHash: hash, rawNativeSource: rawNative,
  reviewNativeSource: settledReviewNativeSchema,
});
const finalManifestFields = { version: z.literal(1), owner: finalManifestOwner, prefixSource: finalPrefixSource };
const finalManifestDraftSchema = z.strictObject(finalManifestFields);
const finalManifestSchema = z.strictObject({ ...finalManifestFields, manifestHash: hash });
const finalEnvelopeFields = { version: z.literal(2), settledSnapshot: finalFullSchema, sourceManifest: finalManifestSchema };
const finalEnvelopeDraftSchema = z.strictObject(finalEnvelopeFields);
const finalEnvelopeSchema = z.strictObject({ ...finalEnvelopeFields, snapshotHash: hash });

function finalManifestHash(manifest: FinalManifestDraft): string {
  return hashAgentTeamGraphPayload({ domain: "agent-team-fanout-final-source-manifest", version: 1, manifest });
}
function validateFinalManifest(manifest: FinalManifest): void {
  const ownerId = manifest.owner.kind === "fork" ? manifest.owner.forkReviewDecisionId : manifest.owner.ownerReviewDecisionId;
  if (manifest.prefixSource.reviewNativeSource.reviewDecisionId !== ownerId)
    conflict("Final source manifest review differs from its immutable owner");
}
export function completeAgentTeamFanoutFinalSourceManifest(value: FinalManifestDraft): FinalManifest {
  const manifest = parse(finalManifestDraftSchema, value, "final source manifest draft");
  const completed = { ...manifest, manifestHash: finalManifestHash(manifest) };
  validateFinalManifest(completed);
  return completed;
}
export function parseAgentTeamFanoutFinalSourceManifest(value: unknown): FinalManifest {
  const manifest = parse(finalManifestSchema, value, "final source manifest");
  const { manifestHash, ...draft } = manifest;
  if (manifestHash !== finalManifestHash(draft)) conflict("Final source manifest self hash mismatch");
  validateFinalManifest(manifest);
  return manifest;
}
function validateFinalEnvelope(envelope: FinalEnvelope): void {
  const snapshot = parseAgentTeamFanoutFinalSnapshot(envelope.settledSnapshot);
  const manifest = parseAgentTeamFanoutFinalSourceManifest(envelope.sourceManifest);
  const source = manifest.prefixSource;
  if (snapshot.kind === "fork") {
    if (manifest.owner.kind !== "fork" || snapshot.forkReviewDecisionId !== manifest.owner.forkReviewDecisionId ||
      snapshot.membershipHash !== manifest.owner.membershipHash ||
      snapshot.members.some((member) => member.rawResultId === source.sourceResultId))
      conflict("Final fork snapshot differs from its explicit prefix source manifest");
  } else if (manifest.owner.kind !== "prefix" || snapshot.ownerReviewDecisionId !== manifest.owner.ownerReviewDecisionId ||
    snapshot.source.rawResultId !== source.sourceResultId || snapshot.source.rawInputId !== source.sourceInputId ||
    snapshot.source.currentVisitDecisionId !== source.sourceStageDecisionId ||
    hashAgentTeamGraphPayload(snapshot.source.rawNativeSource) !== hashAgentTeamGraphPayload(source.rawNativeSource) ||
    hashAgentTeamGraphPayload(snapshot.source.reviewNativeSource) !== hashAgentTeamGraphPayload(source.reviewNativeSource))
    conflict("Final prefix snapshot differs from its exact source manifest");
}
function finalEnvelopeHash(envelope: FinalEnvelopeDraft): string {
  return hashAgentTeamGraphPayload({ domain: "agent-team-fanout-final-snapshot-envelope", version: 2, envelope });
}
export function completeAgentTeamFanoutFinalEnvelope(value: FinalEnvelopeDraft): FinalEnvelope {
  const draft = parse(finalEnvelopeDraftSchema, value, "final snapshot envelope draft");
  const envelope = { ...draft, snapshotHash: finalEnvelopeHash(draft) };
  validateFinalEnvelope(envelope);
  return envelope;
}
export function parseAgentTeamFanoutFinalEnvelope(value: unknown): FinalEnvelope {
  const envelope = parse(finalEnvelopeSchema, value, "final snapshot envelope");
  const { snapshotHash, ...draft } = envelope;
  if (snapshotHash !== finalEnvelopeHash(draft)) conflict("Final snapshot envelope self hash mismatch");
  validateFinalEnvelope(envelope);
  return envelope;
}

const activationBase = {
  decisionId: id,
  queuedMessageId: id,
  payloadHash: hash,
  ownerSourceHash: hash,
  readyOrdinal: positive,
};
const activationIntent = z.discriminatedUnion("kind", [
  z.strictObject({
    ...activationBase,
    kind: z.literal("bootstrap"),
    chiefEpoch: safe,
  }),
  z.strictObject({
    ...activationBase,
    kind: z.literal("stage"),
    branchRootDecisionId: id,
    branchEpoch: safe,
    stageDecisionId: id,
  }),
  z.strictObject({
    ...activationBase,
    kind: z.literal("review"),
    branchRootDecisionId: id,
    branchEpoch: safe,
    chiefEpoch: safe,
    tokenKey: tokenKey.nullable(),
  }),
  z.strictObject({
    ...activationBase, kind: z.literal("final"), chiefEpoch: safe, tokenKey,
    snapshot: finalEnvelopeSchema, currentChiefSourceProofHash: hash,
    currentChiefInputId: id, currentChiefResultId: id,
  }),
]);
const stopOperationId = z.string().min(1).refine((value) => Buffer.byteLength(value, "utf8") <= 256);
const branchReviewStop = z.strictObject({
  version: z.literal(1), purpose: z.literal("graph-branch-review"),
  stopOperationId, scopeId: id, forkReviewDecisionId: id.nullable(),
  branchRootDecisionId: id, retiredBranchEpoch: safe, newBranchEpoch: positive,
  reviewDecisionId: id, inputId: id, queuedMessageId: id, queuedContentHash: hash,
  chiefExecutionId: id, chiefEpoch: safe, originalRequestId: id, currentRequestId: id,
  turnId: id.nullable(), providerId: id, providerSessionId: id.nullable(),
  aimedAt: z.strictObject({ turnId: id.nullable(), requestIds: z.array(id).min(1).max(1) }),
  requestedAt: safe,
  coreStopMarker: z.strictObject({ requestedAt: safe, reason: systemThreadInterruptedReasonSchema, purposeOwnerHash: hash }),
  state: z.enum(["requested", "settled"]),
  settlement: z.strictObject({
    commandExecutionId: stopOperationId, sourceProofHash: hash, providerCheckpointId: id.nullable(), settledAt: safe,
  }).nullable(),
});
export function parseAgentTeamFanoutBranchReviewStopReceipt(value: unknown) {
  const receipt = parse(branchReviewStop, value, "branch review Stop receipt");
  if (receipt.newBranchEpoch !== receipt.retiredBranchEpoch + 1 ||
    receipt.aimedAt.turnId !== receipt.turnId ||
    receipt.aimedAt.requestIds[0] !== receipt.currentRequestId ||
    receipt.coreStopMarker.requestedAt !== receipt.requestedAt ||
    (receipt.state === "requested") !== (receipt.settlement === null) ||
    receipt.settlement !== null && (receipt.settlement.commandExecutionId !== receipt.stopOperationId ||
      receipt.settlement.settledAt < receipt.requestedAt))
    conflict("Branch review Stop receipt differs from its frozen target or settlement");
  return receipt;
}

const admissionLease = z.strictObject({
  version: z.literal(1),
  intent: activationIntent,
  intentHash: hash,
  binding: z.strictObject({
    inputId: id.nullable(),
    queuedMessageId: id.nullable(),
    executionId: id,
    readyOrdinal: positive,
  }),
  admission: admission.nullable(),
  stop: branchReviewStop.nullable(),
});
export function hashAgentTeamFanoutActivationIntent(
  intent: z.infer<typeof activationIntent>,
): string {
  const parsed = parse(activationIntent, intent, "activation intent");
  return hashAgentTeamGraphPayload({
    domain: "agent-team-fanout-activation-intent",
    version: 1,
    intent: parsed,
  });
}
export type AgentTeamFanoutLiveAdmissionLease = z.infer<typeof admissionLease>;
export function parseAgentTeamFanoutAdmissionLease(
  value: unknown,
): AgentTeamFanoutLiveAdmissionLease {
  const lease = parse(admissionLease, value, "admission lease");
  if (
    lease.intentHash !== hashAgentTeamFanoutActivationIntent(lease.intent) ||
    lease.binding.readyOrdinal !== lease.intent.readyOrdinal ||
    (lease.binding.inputId === null) !==
      (lease.binding.queuedMessageId === null) ||
    (lease.binding.queuedMessageId !== null &&
      lease.binding.queuedMessageId !== lease.intent.queuedMessageId)
  )
    conflict("Fanout lease differs from its immutable intent and real binding");
  if (lease.intent.kind === "final") parseAgentTeamFanoutFinalEnvelope(lease.intent.snapshot);
  if (lease.admission !== null) {
    const proof = lease.admission;
    if (
      proof.inputId !== lease.binding.inputId ||
      proof.queuedMessageId !== lease.binding.queuedMessageId ||
      proof.executionId !== lease.binding.executionId ||
      proof.readyOrdinal !== lease.binding.readyOrdinal ||
      (lease.intent.kind === "stage"
        ? proof.kind !== "stage" ||
          proof.stageDecisionId !== lease.intent.stageDecisionId ||
          proof.branchEpoch !== lease.intent.branchEpoch
        : proof.kind !== "control" ||
          proof.controlDecisionId !== lease.intent.decisionId ||
          proof.chiefEpoch !== lease.intent.chiefEpoch ||
          proof.branchEpoch !==
            (lease.intent.kind === "review" ? lease.intent.branchEpoch : null))
    )
      conflict("Fanout issued proof differs from its exact activation lease");
  }
  if (lease.stop !== null) {
    const stop = parseAgentTeamFanoutBranchReviewStopReceipt(lease.stop);
    if (lease.intent.kind !== "review" || lease.admission === null ||
      stop.branchRootDecisionId !== lease.intent.branchRootDecisionId ||
      stop.retiredBranchEpoch !== lease.intent.branchEpoch ||
      stop.reviewDecisionId !== lease.intent.decisionId || stop.inputId !== lease.binding.inputId ||
      stop.queuedMessageId !== lease.binding.queuedMessageId || stop.chiefExecutionId !== lease.binding.executionId ||
      stop.chiefEpoch !== lease.intent.chiefEpoch || stop.originalRequestId !== lease.admission.requestId ||
      stop.providerId !== lease.admission.providerId || stop.providerSessionId !== lease.admission.providerSessionId)
      conflict("Branch review Stop receipt differs from its issued review lease");
  }
  return lease;
}
