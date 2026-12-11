import { sql, type SQL } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import type { PromptInput, AgentTeamRegionState } from "@bb/domain";
import { threads } from "./schema.js";
import {
  agentTeamManagedInputs,
  agentTeamRequests,
  agentTeamTaskResults,
  agentTeamTasks,
} from "./agent-team-schema.js";

type AgentTeamFanoutBudgetReason =
  | "reworks-per-branch"
  | "transitions"
  | "traversals-per-edge"
  | "visits-per-node"
  | "tasks"
  | "control-turns";
type AgentTeamFanoutFailureFactV1 = {
  version: 1;
  reason:
    | "branch-cancelled"
    | "rework_disabled"
    | "budget-exhausted"
    | "chief-native-failed"
    | "chief-native-cancelled"
    | "chief-native-uncertain"
    | "final-native-failed";
  sourceDecisionId: string;
  sourceInputId: string | null;
  sourceProofHash: string;
  branchRootDecisionId: string | null;
  scopeCancelEpoch: number;
  branchEpoch: number | null;
  decidedAt: number;
};
type AgentTeamFanoutCloseWorkIntentV1 = {
  version: 1;
  kind: "launch-failed" | "branch-failed";
  operationId: string;
  cause: AgentTeamFanoutFailureFactV1;
  chiefLeaseProofHash: string;
  requestedAt: number;
  scopeFence: {
    oldRequestGeneration: number;
    newRequestGeneration: number;
    oldOwnerGeneration: number;
    newOwnerGeneration: number;
    oldScopeCancelEpoch: number;
    newScopeCancelEpoch: number;
  };
};
type AgentTeamFanoutNativeSourceV1 = {
  originalRequestId: string;
  requestId: string;
  turnId: string;
  providerId: string;
  providerSessionId: string | null;
  proofHash: string;
};
type AgentTeamFanoutRawNativeSourceV1 = AgentTeamFanoutNativeSourceV1 & {
  eventSequence: number;
  outputHash: string;
  outputTruncated: boolean;
};
type AgentTeamFanoutReviewNativeSourceV1 = AgentTeamFanoutNativeSourceV1 & {
  reviewDecisionId: string;
  inputId: string;
};
type AgentTeamFanoutArrivalFactV1 = {
  branchRootDecisionId: string;
  branchEpoch: number;
  currentVisitDecisionId: string;
  nodeId: string;
  roleId: string;
  rawResultId: string;
  rawInputId: string;
  verdict: "accepted";
  businessOutcome: "success" | "failure";
  selectedReturnEdgeId: string;
  arrivalReceiptHash: string;
  rawNativeSource: AgentTeamFanoutRawNativeSourceV1;
  reviewNativeSource: AgentTeamFanoutReviewNativeSourceV1;
};
type AgentTeamFanoutSettledArrivalV1 = Omit<
  AgentTeamFanoutArrivalFactV1,
  "reviewNativeSource"
> & {
  reviewNativeSource: AgentTeamFanoutReviewNativeSourceV1 & {
    successfulSettlementProofHash: string;
  };
};
type AgentTeamFanoutFinalSnapshotV1 = {
  version: 1;
  businessSpecificationRootDecisionId: string;
  businessSpecificationHash: string;
  snapshotHash: string;
} & (
  | {
      kind: "fork";
      forkReviewDecisionId: string;
      membershipHash: string;
      members: (AgentTeamFanoutSettledArrivalV1 & { ordinal: number })[];
    }
  | {
      kind: "prefix";
      ownerReviewDecisionId: string;
      source: AgentTeamFanoutSettledArrivalV1;
    }
);
type AgentTeamFanoutFinalSourceManifestV1 = {
  version: 1;
  manifestHash: string;
  owner:
    | { kind: "fork"; forkReviewDecisionId: string; forkReceiptAuthorityHash: string;
        forkReceiptPayloadHash: string; membershipHash: string }
    | { kind: "prefix"; ownerReviewDecisionId: string; ownerReceiptAuthorityHash: string;
        ownerReceiptPayloadHash: string };
  prefixSource: {
    sourceStageDecisionId: string;
    sourceTaskId: string;
    sourceInputId: string;
    sourceResultId: string;
    sourceQueuedMessageId: string;
    sourceExecutionId: string;
    taskGeneration: number;
    requestGeneration: number;
    rawReviewSourceHash: string;
    verificationSourceHash: string;
    rawNativeSource: AgentTeamFanoutRawNativeSourceV1;
    reviewNativeSource: AgentTeamFanoutReviewNativeSourceV1 & { successfulSettlementProofHash: string };
  };
};
type AgentTeamFanoutFinalEnvelopeV2 = {
  version: 2;
  snapshotHash: string;
  settledSnapshot: AgentTeamFanoutFinalSnapshotV1;
  sourceManifest: AgentTeamFanoutFinalSourceManifestV1;
};
type AgentTeamFanoutControlTokenSpecV1 = {
  tokenKey: string;
  owner:
    | { kind: "fork"; forkReviewDecisionId: string }
    | { kind: "prefix"; ownerReviewDecisionId: string };
  capacity: 1;
  sourceReceiptHash: string;
  membershipHash: string | null;
  scopeCancelEpoch: number;
} & (
  | {
      kind: "review";
      stageDecisionId: string;
      branchRootDecisionId: string;
      branchEpoch: number;
    }
  | { kind: "final"; branchRootDecisionId: null; branchEpoch: null }
);
type AgentTeamFanoutRequestIssuedAdmissionProofV1 = {
  queuedMessageId: string;
  inputId: string;
  executionId: string;
  originalRequestId: string;
  requestId: string;
  providerId: string;
  providerSessionId: string | null;
  requestGeneration: number;
  scopeCancelEpoch: number;
  readyOrdinal: number;
  issuedAt: number;
} & (
  | {
      kind: "control";
      controlDecisionId: string;
      chiefEpoch: number;
      branchEpoch: number | null;
    }
  | { kind: "stage"; stageDecisionId: string; branchEpoch: number }
);
type AgentTeamFanoutControlBindingV1 =
  | { kind: "decision"; controlDecisionId: string }
  | {
      kind: "input";
      controlDecisionId: string;
      inputId: string;
      queuedMessageId: string;
    };
type AgentTeamFanoutReleaseProofV1 = {
  kind:
    | "not-admitted-owned-review"
    | "worker-stop-ack"
    | "input-stop-ack"
    | "all-members-settled-final"
    | "all-branches-settled-failure";
  operationId: string;
  sourceProofHash: string;
  scopeCancelEpoch: number;
  branchEpoch: number | null;
  ownedDecisionId: string;
  ownedInputId: string | null;
  settledAt: number;
};
type AgentTeamFanoutControlTokenV1 = {
  spec: AgentTeamFanoutControlTokenSpecV1;
} & (
  | {
      state: "reserved";
      binding: AgentTeamFanoutControlBindingV1 | null;
    }
  | {
      state: "consumed";
      admission: AgentTeamFanoutRequestIssuedAdmissionProofV1;
    }
  | { state: "released"; release: AgentTeamFanoutReleaseProofV1 }
);
type AgentTeamFanoutScopeStateV1 = {
  version: 1;
  revision: number;
  nextReadyOrdinal: number;
  forkReviewDecisionId: string | null;
  fairness: {
    lastAdmitted: {
      readyOrdinal: number;
      kind: "bootstrap" | "stage" | "review" | "final";
      inputId: string;
      admissionProofHash: string;
    } | null;
    controlPreferenceUsed: boolean;
  };
  aggregateFailure: AgentTeamFanoutFailureFactV1 | null;
  closeWorkIntent: AgentTeamFanoutCloseWorkIntentV1 | null;
  tokens: AgentTeamFanoutControlTokenV1[];
};
type AgentTeamFanoutBranchProvenanceV1 = {
  version: 1;
  originalBusinessRootDecisionId: string;
  parentBranchRootDecisionId: null;
  capturedBranchCancelEpoch: number;
  inheritedPrefixReworks: number;
} & (
  | { kind: "prefix" }
  | {
      kind: "fork-member";
      forkReviewDecisionId: string;
      ordinal: number;
      membershipHash: string;
    }
);
type AgentTeamFanoutBranchStopOperationV1 = {
  version: 1;
  purpose: "graph-branch";
  operationId: string;
  branchRootDecisionId: string;
  retiredBranchEpoch: number;
  newBranchEpoch: number;
  sourceProofHash: string;
  targetVisitDecisionIds: string[];
  reviewStopOperationId: string | null;
  requestedAt: number;
  state: "requested" | "settled";
};
type AgentTeamFanoutBranchStateV1 = {
  version: 1;
  revision: number;
  branchCancelEpoch: number;
  currentVisitDecisionId: string;
  phase: "open" | "arrived" | "cancel-pending" | "settled";
  arrival: {
    fact: AgentTeamFanoutArrivalFactV1;
    successfulReviewSettlementProofHash: string | null;
  } | null;
  failure: AgentTeamFanoutFailureFactV1 | null;
  stop: AgentTeamFanoutBranchStopOperationV1 | null;
};
type AgentTeamFanoutBranchReviewStopReceiptV1 = {
  version: 1;
  purpose: "graph-branch-review";
  stopOperationId: string;
  scopeId: string;
  forkReviewDecisionId: string | null;
  branchRootDecisionId: string;
  retiredBranchEpoch: number;
  newBranchEpoch: number;
  reviewDecisionId: string;
  inputId: string;
  queuedMessageId: string;
  queuedContentHash: string;
  chiefExecutionId: string;
  chiefEpoch: number;
  originalRequestId: string;
  currentRequestId: string;
  turnId: string | null;
  providerId: string;
  providerSessionId: string | null;
  aimedAt: { turnId: string | null; requestIds: string[] };
  requestedAt: number;
  coreStopMarker: {
    requestedAt: number;
    reason: string;
    purposeOwnerHash: string;
  };
  state: "requested" | "settled";
  settlement: {
    commandExecutionId: string;
    sourceProofHash: string;
    providerCheckpointId: string | null;
    settledAt: number;
  } | null;
};
type AgentTeamFanoutActivationIntentV1 = {
  decisionId: string;
  queuedMessageId: string;
  payloadHash: string;
  ownerSourceHash: string;
  readyOrdinal: number;
} & (
  | { kind: "bootstrap"; chiefEpoch: number }
  | {
      kind: "stage";
      branchRootDecisionId: string;
      branchEpoch: number;
      stageDecisionId: string;
    }
  | {
      kind: "review";
      branchRootDecisionId: string;
      branchEpoch: number;
      chiefEpoch: number;
      tokenKey: string | null;
    }
  | {
      kind: "final";
      chiefEpoch: number;
      tokenKey: string;
      snapshot: AgentTeamFanoutFinalSnapshotV1 | AgentTeamFanoutFinalEnvelopeV2;
      currentChiefSourceProofHash: string;
      currentChiefInputId: string;
      currentChiefResultId: string;
    }
);
type AgentTeamFanoutAdmissionLeaseV1 = {
  version: 1;
  intent: AgentTeamFanoutActivationIntentV1;
  intentHash: string;
  binding: {
    inputId: string | null;
    queuedMessageId: string | null;
    executionId: string;
    readyOrdinal: number;
  };
  admission: AgentTeamFanoutRequestIssuedAdmissionProofV1 | null;
  stop: AgentTeamFanoutBranchReviewStopReceiptV1 | null;
};
type AgentTeamFanoutChargesV1 = {
  transitions: number;
  tasks: number;
  controlHolds: number;
  edgeTraversals: { edgeId: string; units: number }[];
  nodeVisits: { nodeId: string; units: number }[];
};
type AgentTeamFanoutMemberV1 = {
  edgeId: string;
  ordinal: number;
  branchRootDecisionId: string;
  targetDecisionId: string;
  nodeId: string;
  roleId: string;
  roleHash: string;
  taskId: string;
  taskGeneration: 0;
  threadId: string;
  queuedMessageId: string;
  payloadHash: string;
};
type AgentTeamFanoutReviewDispositionV1 = {
  version: 1;
  sourceStageDecisionId: string;
  sourceResultId: string;
  sourceInputId: string;
  verifierInputId: string;
  originalBusinessRootDecisionId: string;
  sourceBranchRootDecisionId: string;
  sourceBranchEpoch: number;
  verificationSourceHash: string;
  decidedAt: number;
  charges: AgentTeamFanoutChargesV1;
} & (
  | {
      kind: "fork-reserved";
      verdict: "accepted";
      trigger: "success" | "failure";
      selectedEdgeSetHash: string;
      membershipHash: string;
      inheritedPrefixReworks: number;
      members: AgentTeamFanoutMemberV1[];
      tokenSpecs: AgentTeamFanoutControlTokenSpecV1[];
    }
  | {
      kind: "branch-arrived";
      verdict: "accepted";
      trigger: "success" | "failure";
      edgeId: string;
      forkReviewDecisionId: string;
      membershipHash: string;
      arrival: AgentTeamFanoutArrivalFactV1;
    }
  | {
      kind: "controller-return";
      verdict: "accepted";
      trigger: "success" | "failure";
      edgeId: string;
      tokenSpec: AgentTeamFanoutControlTokenSpecV1;
    }
  | {
      kind: "rework-reserved";
      verdict: "rejected";
      edgeId: string;
      targetDecisionId: string;
      nextReworkOrdinal: number;
      tokenSpec: AgentTeamFanoutControlTokenSpecV1;
    }
  | {
      kind: "exhausted";
      verdict: "accepted";
      trigger: "success" | "failure";
      selectedEdgeSetHash: string;
      exhaustion: { kind: "budgets"; reasons: AgentTeamFanoutBudgetReason[] };
    }
  | {
      kind: "exhausted";
      verdict: "rejected";
      route: null;
      exhaustion: { kind: "rework_disabled" };
    }
  | {
      kind: "exhausted";
      verdict: "rejected";
      edgeId: string;
      exhaustion: { kind: "budgets"; reasons: AgentTeamFanoutBudgetReason[] };
    }
);

type FanoutJsonRule =
  | "id"
  | "token"
  | "hash"
  | "safe"
  | "ordinal"
  | "one"
  | "null"
  | "nullable-id"
  | "nullable-token"
  | "nullable-safe"
  | "boolean"
  | "object"
  | "nullable-object"
  | { array: [number, number] }
  | readonly string[];
function fanoutJsonPath(path: string) {
  return sql.raw("'" + path.replaceAll("'", "''") + "'");
}
function fanoutJsonField(
  column: AnySQLiteColumn,
  path: string,
  rule: FanoutJsonRule,
): SQL {
  const key = fanoutJsonPath(path);
  const type = sql`json_type(${column}, ${key})`;
  const value = sql`json_extract(${column}, ${key})`;
  const text = (max: number) =>
    sql`${type} IS 'text' AND length(${value}) BETWEEN 1 AND ${sql.raw(String(max))}`;
  const safe = sql`${type} IS 'integer' AND ${value} BETWEEN 0 AND 9007199254740991`;
  if (typeof rule === "object") {
    if ("array" in rule)
      return sql`${type} IS 'array' AND json_array_length(${column}, ${key}) BETWEEN ${sql.raw(String(rule.array[0]))} AND ${sql.raw(String(rule.array[1]))}`;
    return sql.join(
      [
        sql`${type} IS 'text'`,
        sql`(${sql.join(
          rule.map((item) => sql`${value} IS ${fanoutJsonPath(item)}`),
          sql.raw(" OR "),
        )})`,
      ],
      sql.raw(" AND "),
    );
  }
  if (rule === "id") return text(128);
  if (rule === "token") return text(512);
  if (rule === "hash")
    return sql`${type} IS 'text' AND length(${value}) = 64 AND ${value} NOT GLOB '*[^0-9a-f]*'`;
  if (rule === "safe") return safe;
  if (rule === "ordinal")
    return sql`${type} IS 'integer' AND ${value} BETWEEN 1 AND 9007199254740991`;
  if (rule === "one") return sql`${type} IS 'integer' AND ${value} IS 1`;
  if (rule === "null") return sql`${type} IS 'null'`;
  if (rule === "nullable-id") return sql`(${type} IS 'null' OR (${text(128)}))`;
  if (rule === "nullable-token")
    return sql`(${type} IS 'null' OR (${text(512)}))`;
  if (rule === "nullable-safe") return sql`(${type} IS 'null' OR (${safe}))`;
  if (rule === "boolean") return sql`(${type} IS 'true' OR ${type} IS 'false')`;
  if (rule === "object") return sql`${type} IS 'object'`;
  return sql`(${type} IS 'null' OR ${type} IS 'object')`;
}
function fanoutJsonObject(
  column: AnySQLiteColumn,
  path: string,
  fields: Record<string, FanoutJsonRule>,
): SQL {
  const key = fanoutJsonPath(path);
  const checks = Object.entries(fields).map(([field, rule]) =>
    fanoutJsonField(column, path + "." + field, rule),
  );
  const keys = Object.keys(fields).map((field) => fanoutJsonPath("$." + field));
  return sql`CASE WHEN json_type(${column}, ${key}) IS 'object' THEN ${sql.join(checks, sql.raw(" AND "))} AND json_remove(json_extract(${column}, ${key}), ${sql.join(keys, sql.raw(", "))}) = '{}' ELSE 0 END`;
}
function fanoutNullableObject(
  column: AnySQLiteColumn,
  path: string,
  fields: Record<string, FanoutJsonRule>,
): SQL {
  return sql`(json_type(${column}, ${fanoutJsonPath(path)}) IS 'null' OR (${fanoutJsonObject(column, path, fields)}))`;
}
function fanoutJsonColumn(column: AnySQLiteColumn, check: SQL): SQL {
  return sql`${column} IS NULL OR CASE WHEN json_valid(${column}) THEN ${check} ELSE 0 END`;
}
const fanoutFailureFields = {
  version: "one",
  reason: [
    "branch-cancelled",
    "rework_disabled",
    "budget-exhausted",
    "chief-native-failed",
    "chief-native-cancelled",
    "chief-native-uncertain",
    "final-native-failed",
  ],
  sourceDecisionId: "id",
  sourceInputId: "nullable-id",
  sourceProofHash: "hash",
  branchRootDecisionId: "nullable-id",
  scopeCancelEpoch: "safe",
  branchEpoch: "nullable-safe",
  decidedAt: "safe",
} satisfies Record<string, FanoutJsonRule>;
const fanoutReceiptFields = {
  version: "one",
  sourceStageDecisionId: "id",
  sourceResultId: "id",
  sourceInputId: "id",
  verifierInputId: "id",
  originalBusinessRootDecisionId: "id",
  sourceBranchRootDecisionId: "id",
  sourceBranchEpoch: "safe",
  verificationSourceHash: "hash",
  decidedAt: "safe",
  charges: "object",
} satisfies Record<string, FanoutJsonRule>;
function fanoutReceiptShape(column: AnySQLiteColumn): SQL {
  const accepted = {
    ...fanoutReceiptFields,
    verdict: ["accepted"],
    trigger: ["success", "failure"],
  } satisfies Record<string, FanoutJsonRule>;
  const rejected = {
    ...fanoutReceiptFields,
    verdict: ["rejected"],
  } satisfies Record<string, FanoutJsonRule>;
  const budgets = fanoutJsonObject(column, "$.exhaustion", {
    kind: ["budgets"],
    reasons: { array: [1, 6] },
  });
  const variants = [
    fanoutJsonObject(column, "$", {
      ...accepted,
      kind: ["fork-reserved"],
      selectedEdgeSetHash: "hash",
      membershipHash: "hash",
      inheritedPrefixReworks: "safe",
      members: { array: [2, 1000] },
      tokenSpecs: { array: [3, 1001] },
    }),
    fanoutJsonObject(column, "$", {
      ...accepted,
      kind: ["branch-arrived"],
      edgeId: "id",
      forkReviewDecisionId: "id",
      membershipHash: "hash",
      arrival: "object",
    }),
    fanoutJsonObject(column, "$", {
      ...accepted,
      kind: ["controller-return"],
      edgeId: "id",
      tokenSpec: "object",
    }),
    fanoutJsonObject(column, "$", {
      ...rejected,
      kind: ["rework-reserved"],
      edgeId: "id",
      targetDecisionId: "id",
      nextReworkOrdinal: "ordinal",
      tokenSpec: "object",
    }),
    sql`(${fanoutJsonObject(column, "$", { ...accepted, kind: ["exhausted"], selectedEdgeSetHash: "hash", exhaustion: "object" })}) AND (${budgets})`,
    sql`(${fanoutJsonObject(column, "$", { ...rejected, kind: ["exhausted"], route: "null", exhaustion: "object" })}) AND (${fanoutJsonObject(column, "$.exhaustion", { kind: ["rework_disabled"] })})`,
    sql`(${fanoutJsonObject(column, "$", { ...rejected, kind: ["exhausted"], edgeId: "id", exhaustion: "object" })}) AND (${budgets})`,
  ];
  return sql`(${sql.join(
    variants.map((variant) => sql`(${variant})`),
    sql.raw(" OR "),
  )}) AND ${fanoutJsonObject(column, "$.charges", { transitions: "safe", tasks: "safe", controlHolds: "safe", edgeTraversals: { array: [0, 1000] }, nodeVisits: { array: [0, 1000] } })} AND (json_extract(${column}, '$.kind') IS NOT 'exhausted' OR (json_extract(${column}, '$.charges.transitions') IS 0 AND json_extract(${column}, '$.charges.tasks') IS 0 AND json_extract(${column}, '$.charges.controlHolds') IS 0 AND json_array_length(${column}, '$.charges.edgeTraversals') IS 0 AND json_array_length(${column}, '$.charges.nodeVisits') IS 0))`;
}
function fanoutProvenanceShape(column: AnySQLiteColumn): SQL {
  const common = {
    version: "one",
    originalBusinessRootDecisionId: "id",
    parentBranchRootDecisionId: "null",
    capturedBranchCancelEpoch: "safe",
    inheritedPrefixReworks: "safe",
  } satisfies Record<string, FanoutJsonRule>;
  return sql`((${fanoutJsonObject(column, "$", { ...common, kind: ["prefix"] })}) AND json_extract(${column}, '$.inheritedPrefixReworks') IS 0) OR (${fanoutJsonObject(column, "$", { ...common, kind: ["fork-member"], forkReviewDecisionId: "id", ordinal: "safe", membershipHash: "hash" })})`;
}
function fanoutAdmissionShape(column: AnySQLiteColumn): SQL {
  const common = {
    decisionId: "id",
    queuedMessageId: "id",
    payloadHash: "hash",
    ownerSourceHash: "hash",
    readyOrdinal: "ordinal",
  } satisfies Record<string, FanoutJsonRule>;
  const intents = [
    fanoutJsonObject(column, "$.intent", {
      ...common,
      kind: ["bootstrap"],
      chiefEpoch: "safe",
    }),
    fanoutJsonObject(column, "$.intent", {
      ...common,
      kind: ["stage"],
      branchRootDecisionId: "id",
      branchEpoch: "safe",
      stageDecisionId: "id",
    }),
    fanoutJsonObject(column, "$.intent", {
      ...common,
      kind: ["review"],
      branchRootDecisionId: "id",
      branchEpoch: "safe",
      chiefEpoch: "safe",
      tokenKey: "nullable-token",
    }),
    fanoutJsonObject(column, "$.intent", {
      ...common,
      kind: ["final"],
      chiefEpoch: "safe",
      tokenKey: "token",
      snapshot: "object",
      currentChiefSourceProofHash: "hash",
      currentChiefInputId: "id",
      currentChiefResultId: "id",
    }),
  ];
  return sql`${fanoutJsonObject(column, "$", { version: "one", intent: "object", intentHash: "hash", binding: "object", admission: "nullable-object", stop: "nullable-object" })} AND (${sql.join(
    intents.map((intent) => sql`(${intent})`),
    sql.raw(" OR "),
  )}) AND ${fanoutJsonObject(column, "$.binding", { inputId: "nullable-id", queuedMessageId: "nullable-id", executionId: "id", readyOrdinal: "ordinal" })} AND ((json_type(${column}, '$.binding.inputId') IS 'null') = (json_type(${column}, '$.binding.queuedMessageId') IS 'null'))`;
}
function fanoutScopeShape(column: AnySQLiteColumn): SQL {
  return sql`${fanoutJsonObject(column, "$", { version: "one", revision: "safe", nextReadyOrdinal: "ordinal", forkReviewDecisionId: "nullable-id", fairness: "object", aggregateFailure: "nullable-object", closeWorkIntent: "nullable-object", tokens: { array: [0, 1001] } })} AND ${fanoutJsonObject(column, "$.fairness", { lastAdmitted: "nullable-object", controlPreferenceUsed: "boolean" })} AND ${fanoutNullableObject(column, "$.fairness.lastAdmitted", { readyOrdinal: "ordinal", kind: ["bootstrap", "stage", "review", "final"], inputId: "id", admissionProofHash: "hash" })} AND ${fanoutNullableObject(column, "$.aggregateFailure", fanoutFailureFields)} AND ${fanoutNullableObject(column, "$.closeWorkIntent", { version: "one", kind: ["launch-failed", "branch-failed"], operationId: "id", cause: "object", chiefLeaseProofHash: "hash", requestedAt: "safe", scopeFence: "object" })}`;
}
function fanoutBranchStateShape(column: AnySQLiteColumn): SQL {
  return fanoutJsonObject(column, "$", {
    version: "one",
    revision: "safe",
    branchCancelEpoch: "safe",
    currentVisitDecisionId: "id",
    phase: ["open", "arrived", "cancel-pending", "settled"],
    arrival: "nullable-object",
    failure: "nullable-object",
    stop: "nullable-object",
  });
}

export const agentTeamGraphScopes = sqliteTable(
  "agent_team_graph_scopes",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id")
      .notNull()
      .references(() => agentTeamRequests.id, { onDelete: "cascade" }),
    requestGeneration: integer("request_generation").notNull(),
    ownerTaskId: text("owner_task_id")
      .notNull()
      .references(() => agentTeamTasks.id, { onDelete: "cascade" }),
    ownerGeneration: integer("owner_generation").notNull(),
    parentScopeId: text("parent_scope_id").references(
      (): AnySQLiteColumn => agentTeamGraphScopes.id,
      { onDelete: "cascade" },
    ),
    controlThreadId: text("control_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    originEnvironmentId: text("origin_environment_id").notNull(),
    originHostId: text("origin_host_id").notNull(),
    graphVersion: integer("graph_version").notNull(),
    compilerVersion: text("compiler_version", {
      enum: [
        "controller-sequential-v1",
        "controller-sequential-rework-v1",
        "controller-sequential-cycles-v1",
        "controller-fanout-v1",
        "controller-regions-v1",
      ],
    }),
    compiledPlanHash: text("compiled_plan_hash"),
    regionState: text("region_state", { mode: "json" }).$type<AgentTeamRegionState>(),
    fanoutState: text("fanout_state", {
      mode: "json",
    }).$type<AgentTeamFanoutScopeStateV1>(),
    currentControlInputId: text("current_control_input_id").references(
      () => agentTeamManagedInputs.id,
      { onDelete: "no action" },
    ),
    definitionHash: text("definition_hash").notNull(),
    graphHash: text("graph_hash").notNull(),
    ownerRoleHash: text("owner_role_hash").notNull(),
    phase: text("phase", {
      enum: [
        "parked",
        "active",
        "blocked",
        "finalizing",
        "cancel_pending",
        "closed",
      ],
    }).notNull(),
    waitEpoch: integer("wait_epoch").notNull(),
    cancelEpoch: integer("cancel_epoch").notNull(),
    transitionCount: integer("transition_count").notNull(),
    controlTurnCount: integer("control_turn_count").notNull(),
    deadlineAt: integer("deadline_at").notNull(),
    closedAt: integer("closed_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_graph_scopes_control_idx").on(t.controlThreadId),
    uniqueIndex("agent_team_graph_scopes_owner_idx").on(
      t.ownerTaskId,
      t.ownerGeneration,
    ),
    uniqueIndex("agent_team_graph_scopes_root_idx")
      .on(t.requestId, t.requestGeneration)
      .where(sql`${t.parentScopeId} IS NULL`),
    index("agent_team_graph_scopes_settlement_idx").on(
      t.phase,
      t.updatedAt,
      t.id,
    ),
    index("agent_team_graph_scopes_request_idx").on(t.requestId, t.phase, t.id),
    check(
      "agent_team_graph_scopes_generation_check",
      sql`${t.requestGeneration} >= 0 AND ${t.ownerGeneration} >= 0 AND ${t.graphVersion} IN (1,2) AND ${t.waitEpoch} >= 0 AND ${t.cancelEpoch} >= 0 AND ${t.transitionCount} >= 0 AND ${t.controlTurnCount} >= 0`,
    ),
    check(
      "agent_team_graph_scopes_compiler_check",
      sql`(${t.graphVersion} = 1 AND ${t.compilerVersion} IS NULL AND ${t.compiledPlanHash} IS NULL AND ${t.currentControlInputId} IS NULL) OR (${t.graphVersion} = 2 AND ${t.compilerVersion} IS NOT NULL AND ${t.compiledPlanHash} IS NOT NULL AND ${t.compilerVersion} IN ('controller-sequential-v1','controller-sequential-rework-v1','controller-sequential-cycles-v1','controller-fanout-v1','controller-regions-v1') AND length(${t.compiledPlanHash}) = 64 AND ${t.compiledPlanHash} NOT GLOB '*[^0-9a-f]*')`,
    ),
    check(
      "agent_team_graph_scopes_fanout_mode_check",
      sql`(${t.compilerVersion} IS 'controller-fanout-v1' AND ${t.fanoutState} IS NOT NULL) OR (${t.compilerVersion} IS NOT 'controller-fanout-v1' AND ${t.fanoutState} IS NULL)`,
    ),
    check(
      "agent_team_graph_scopes_fanout_state_check",
      fanoutJsonColumn(t.fanoutState, fanoutScopeShape(t.fanoutState)),
    ),
    check(
      "agent_team_graph_scopes_hash_check",
      sql`length(${t.definitionHash}) = 64 AND ${t.definitionHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.graphHash}) = 64 AND ${t.graphHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.ownerRoleHash}) = 64 AND ${t.ownerRoleHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "agent_team_graph_scopes_phase_check",
      sql`${t.phase} IN ('parked','active','blocked','finalizing','cancel_pending','closed') AND (${t.phase} = 'closed') = (${t.closedAt} IS NOT NULL)`,
    ),
    check(
      "agent_team_graph_scopes_time_check",
      sql`${t.createdAt} >= 0 AND ${t.updatedAt} >= ${t.createdAt} AND ${t.deadlineAt} > ${t.createdAt} AND (${t.closedAt} IS NULL OR ${t.closedAt} >= ${t.createdAt})`,
    ),
  ],
);

type AgentTeamGraphReviewReworkDisposition = {
  version: 1;
  sourceStageDecisionId: string;
  branchRootDecisionId: string;
  edgeId: string;
  nextReworkOrdinal: number;
  verificationSourceHash: string;
  decidedAt: number;
} & (
  | { kind: "reserved"; stageDecisionId: string }
  | {
      kind: "budget-exhausted";
      exceeded: (
        | "reworks-per-branch"
        | "transitions"
        | "traversals-per-edge"
        | "visits-per-node"
        | "tasks"
        | "control-turns"
      )[];
    }
);

type AgentTeamGraphReviewAcceptedOutcomeDisposition = {
  version: 1;
  sourceStageDecisionId: string;
  sourceResultId: string;
  sourceInputId: string;
  verifierInputId: string;
  branchRootDecisionId: string;
  edgeId: string;
  trigger: "success" | "failure";
  verificationSourceHash: string;
  decidedAt: number;
} & (
  | { kind: "stage-reserved"; targetDecisionId: string }
  | { kind: "controller-return"; targetDecisionId: string }
  | {
      kind: "budget-exhausted";
      exceeded: (
        | "transitions"
        | "traversals-per-edge"
        | "visits-per-node"
        | "tasks"
        | "control-turns"
      )[];
    }
);

export const agentTeamGraphDecisions = sqliteTable(
  "agent_team_graph_decisions",
  {
    id: text("id").primaryKey(),
    scopeId: text("scope_id")
      .notNull()
      .references(() => agentTeamGraphScopes.id, { onDelete: "cascade" }),
    decisionKey: text("decision_key").notNull(),
    reviewReworkDisposition: text("review_rework_disposition", {
      mode: "json",
    }).$type<AgentTeamGraphReviewReworkDisposition>(),
    reviewAcceptedOutcomeDisposition: text(
      "review_accepted_outcome_disposition",
      {
        mode: "json",
      },
    ).$type<AgentTeamGraphReviewAcceptedOutcomeDisposition>(),
    reviewFanoutDisposition: text("review_fanout_disposition", {
      mode: "json",
    }).$type<AgentTeamFanoutReviewDispositionV1>(),
    branchRootDecisionId: text("branch_root_decision_id").references(
      (): AnySQLiteColumn => agentTeamGraphDecisions.id,
      { onDelete: "no action" },
    ),
    branchProvenance: text("branch_provenance", {
      mode: "json",
    }).$type<AgentTeamFanoutBranchProvenanceV1>(),
    branchState: text("branch_state", {
      mode: "json",
    }).$type<AgentTeamFanoutBranchStateV1>(),
    readyOrdinal: integer("ready_ordinal"),
    admissionLease: text("admission_lease", {
      mode: "json",
    }).$type<AgentTeamFanoutAdmissionLeaseV1>(),
    kind: text("kind", {
      enum: [
        "bootstrap",
        "controller-dispatch",
        "result-edge",
        "review",
        "finalize",
        "retry",
      ],
    }).notNull(),
    targetKind: text("target_kind", { enum: ["stage", "control"] }).notNull(),
    state: text("state", {
      enum: ["pending", "reserved", "bound", "cancel_pending", "cancelled"],
    }).notNull(),
    capacityState: text("capacity_state", {
      enum: ["dormant", "held", "released"],
    }).notNull(),
    requestGeneration: integer("request_generation").notNull(),
    ownerGeneration: integer("owner_generation").notNull(),
    waitEpoch: integer("wait_epoch").notNull(),
    cancelEpoch: integer("cancel_epoch").notNull(),
    graphHash: text("graph_hash").notNull(),
    sourceInputId: text("source_input_id").references(
      () => agentTeamManagedInputs.id,
      { onDelete: "cascade" },
    ),
    sourceResultId: text("source_result_id").references(
      () => agentTeamTaskResults.id,
      { onDelete: "cascade" },
    ),
    verifierInputId: text("verifier_input_id").references(
      () => agentTeamManagedInputs.id,
      { onDelete: "cascade" },
    ),
    edgeId: text("edge_id"),
    sourceHash: text("source_hash").notNull(),
    targetNodeId: text("target_node_id"),
    targetRoleId: text("target_role_id").notNull(),
    targetRoleHash: text("target_role_hash").notNull(),
    targetTaskId: text("target_task_id")
      .notNull()
      .references(() => agentTeamTasks.id, { onDelete: "cascade" }),
    targetTaskGeneration: integer("target_task_generation").notNull(),
    targetThreadId: text("target_thread_id").notNull(),
    targetQueuedMessageId: text("target_queued_message_id"),
    targetInputId: text("target_input_id").references(
      () => agentTeamManagedInputs.id,
      { onDelete: "cascade" },
    ),
    input: text("input", { mode: "json" }).$type<PromptInput[]>().notNull(),
    payloadHash: text("payload_hash").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_team_graph_decisions_dispatch_idx")
      .on(t.scopeId, t.sourceInputId, t.edgeId)
      .where(sql`${t.kind} = 'controller-dispatch'`),
    uniqueIndex("agent_team_graph_decisions_target_queue_idx")
      .on(t.targetQueuedMessageId)
      .where(sql`${t.targetQueuedMessageId} IS NOT NULL`),
    index("agent_team_graph_decisions_target_input_idx")
      .on(t.targetInputId, t.id)
      .where(sql`${t.targetInputId} IS NOT NULL`),
    index("agent_team_graph_decisions_ready_idx").on(
      t.state,
      t.capacityState,
      t.createdAt,
      t.id,
    ),
    uniqueIndex("agent_team_graph_decisions_bootstrap_idx")
      .on(t.scopeId)
      .where(sql`${t.kind} = 'bootstrap'`),
    uniqueIndex("agent_team_graph_decisions_result_edge_idx")
      .on(t.scopeId, t.sourceResultId, t.edgeId)
      .where(sql`${t.kind} = 'result-edge'`),
    uniqueIndex("agent_team_graph_decisions_key_idx").on(
      t.scopeId,
      t.decisionKey,
    ),
    uniqueIndex("agent_team_graph_decisions_stage_task_idx")
      .on(t.targetTaskId)
      .where(sql`${t.targetKind} = 'stage'`),
    uniqueIndex("agent_team_graph_decisions_stage_thread_idx")
      .on(t.targetThreadId)
      .where(sql`${t.targetKind} = 'stage'`),
    uniqueIndex("agent_team_graph_decisions_held_thread_idx")
      .on(t.targetThreadId)
      .where(sql`${t.capacityState} = 'held'`),
    index("agent_team_graph_decisions_capacity_idx").on(
      t.capacityState,
      t.scopeId,
      t.id,
    ),
    index("agent_team_graph_decisions_source_idx").on(
      t.sourceResultId,
      t.edgeId,
    ),
    check(
      "agent_team_graph_decisions_kind_check",
      sql`${t.kind} IN ('bootstrap','controller-dispatch','result-edge','review','finalize','retry') AND ${t.targetKind} IN ('stage','control') AND ((${t.kind} = 'bootstrap' AND ${t.targetKind} IN ('stage','control') AND ${t.targetNodeId} IS NOT NULL AND ${t.sourceResultId} IS NULL AND ${t.edgeId} IS NULL) OR (${t.kind} = 'controller-dispatch' AND ${t.targetKind} = 'stage' AND ${t.targetNodeId} IS NOT NULL AND ${t.sourceInputId} IS NOT NULL AND ${t.sourceResultId} IS NULL AND ${t.verifierInputId} IS NULL AND ${t.edgeId} IS NOT NULL) OR (${t.kind} = 'result-edge' AND ${t.targetKind} = 'stage' AND ${t.targetNodeId} IS NOT NULL AND ${t.sourceResultId} IS NOT NULL AND ${t.verifierInputId} IS NOT NULL AND ${t.edgeId} IS NOT NULL) OR (${t.kind} IN ('review','finalize') AND ${t.targetKind} = 'control' AND ${t.targetNodeId} IS NULL AND ${t.edgeId} IS NULL) OR ${t.kind} = 'retry')`,
    ),
    check(
      "agent_team_graph_decisions_state_check",
      sql`${t.state} IN ('pending','reserved','bound','cancel_pending','cancelled') AND ${t.capacityState} IN ('dormant','held','released') AND (${t.state} <> 'cancelled' OR ${t.capacityState} = 'released') AND (${t.capacityState} <> 'held' OR ${t.state} IN ('reserved','bound','cancel_pending'))`,
    ),
    check(
      "agent_team_graph_decisions_review_rework_check",
      sql`${t.reviewReworkDisposition} IS NULL OR CASE WHEN json_valid(${t.reviewReworkDisposition}) THEN ${t.kind} = 'review' AND json_type(${t.reviewReworkDisposition}) IS 'object' AND json_type(${t.reviewReworkDisposition}, '$.version') IS 'integer' AND json_extract(${t.reviewReworkDisposition}, '$.version') = 1 AND json_type(${t.reviewReworkDisposition}, '$.sourceStageDecisionId') IS 'text' AND length(json_extract(${t.reviewReworkDisposition}, '$.sourceStageDecisionId')) > 0 AND json_type(${t.reviewReworkDisposition}, '$.branchRootDecisionId') IS 'text' AND length(json_extract(${t.reviewReworkDisposition}, '$.branchRootDecisionId')) > 0 AND json_type(${t.reviewReworkDisposition}, '$.edgeId') IS 'text' AND length(json_extract(${t.reviewReworkDisposition}, '$.edgeId')) > 0 AND json_type(${t.reviewReworkDisposition}, '$.nextReworkOrdinal') IS 'integer' AND json_extract(${t.reviewReworkDisposition}, '$.nextReworkOrdinal') BETWEEN 1 AND 9007199254740991 AND json_type(${t.reviewReworkDisposition}, '$.verificationSourceHash') IS 'text' AND length(json_extract(${t.reviewReworkDisposition}, '$.verificationSourceHash')) = 64 AND json_extract(${t.reviewReworkDisposition}, '$.verificationSourceHash') NOT GLOB '*[^0-9a-f]*' AND json_type(${t.reviewReworkDisposition}, '$.decidedAt') IS 'integer' AND json_extract(${t.reviewReworkDisposition}, '$.decidedAt') BETWEEN 0 AND 9007199254740991 AND ((json_extract(${t.reviewReworkDisposition}, '$.kind') IS 'reserved' AND json_type(${t.reviewReworkDisposition}, '$.stageDecisionId') IS 'text' AND length(json_extract(${t.reviewReworkDisposition}, '$.stageDecisionId')) > 0 AND json_remove(${t.reviewReworkDisposition}, '$.version', '$.kind', '$.sourceStageDecisionId', '$.branchRootDecisionId', '$.edgeId', '$.nextReworkOrdinal', '$.verificationSourceHash', '$.decidedAt', '$.stageDecisionId') = '{}') OR (json_extract(${t.reviewReworkDisposition}, '$.kind') IS 'budget-exhausted' AND json_type(${t.reviewReworkDisposition}, '$.exceeded') IS 'array' AND json_array_length(${t.reviewReworkDisposition}, '$.exceeded') > 0 AND json_remove(${t.reviewReworkDisposition}, '$.version', '$.kind', '$.sourceStageDecisionId', '$.branchRootDecisionId', '$.edgeId', '$.nextReworkOrdinal', '$.verificationSourceHash', '$.decidedAt', '$.exceeded') = '{}')) ELSE 0 END`,
    ),
    check(
      "agent_team_graph_decisions_accepted_outcome_check",
      sql`${t.reviewAcceptedOutcomeDisposition} IS NULL OR CASE WHEN json_valid(${t.reviewAcceptedOutcomeDisposition}) THEN ${t.kind} = 'review' AND json_type(${t.reviewAcceptedOutcomeDisposition}) IS 'object' AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.kind') IS 'text' AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.version') IS 'integer' AND json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.version') = 1 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.sourceStageDecisionId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.sourceStageDecisionId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.sourceResultId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.sourceResultId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.sourceInputId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.sourceInputId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.verifierInputId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.verifierInputId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.branchRootDecisionId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.branchRootDecisionId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.edgeId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.edgeId')) BETWEEN 1 AND 128 AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.trigger') IS 'text' AND json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.trigger') IN ('success','failure') AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.verificationSourceHash') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.verificationSourceHash')) = 64 AND json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.verificationSourceHash') NOT GLOB '*[^0-9a-f]*' AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.decidedAt') IS 'integer' AND json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.decidedAt') BETWEEN 0 AND 9007199254740991 AND ((json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.kind') IN ('stage-reserved','controller-return') AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.targetDecisionId') IS 'text' AND length(json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.targetDecisionId')) BETWEEN 1 AND 128 AND json_remove(${t.reviewAcceptedOutcomeDisposition}, '$.version', '$.sourceStageDecisionId', '$.sourceResultId', '$.sourceInputId', '$.verifierInputId', '$.branchRootDecisionId', '$.edgeId', '$.trigger', '$.verificationSourceHash', '$.decidedAt', '$.kind', '$.targetDecisionId') = '{}') OR (json_extract(${t.reviewAcceptedOutcomeDisposition}, '$.kind') IS 'budget-exhausted' AND json_type(${t.reviewAcceptedOutcomeDisposition}, '$.exceeded') IS 'array' AND json_array_length(${t.reviewAcceptedOutcomeDisposition}, '$.exceeded') BETWEEN 1 AND 5 AND json_remove(${t.reviewAcceptedOutcomeDisposition}, '$.version', '$.sourceStageDecisionId', '$.sourceResultId', '$.sourceInputId', '$.verifierInputId', '$.branchRootDecisionId', '$.edgeId', '$.trigger', '$.verificationSourceHash', '$.decidedAt', '$.kind', '$.exceeded') = '{}')) ELSE 0 END`,
    ),
    check(
      "agent_team_graph_decisions_review_dispositions_exclusive_check",
      sql`${t.reviewReworkDisposition} IS NULL OR ${t.reviewAcceptedOutcomeDisposition} IS NULL`,
    ),
    check(
      "agent_team_graph_decisions_fanout_receipt_check",
      sql`${t.reviewFanoutDisposition} IS NULL OR (${t.kind} = 'review' AND ${t.reviewReworkDisposition} IS NULL AND ${t.reviewAcceptedOutcomeDisposition} IS NULL AND ${t.branchRootDecisionId} IS NOT NULL AND ${t.branchProvenance} IS NOT NULL AND (${fanoutJsonColumn(t.reviewFanoutDisposition, fanoutReceiptShape(t.reviewFanoutDisposition))}))`,
    ),
    check(
      "agent_team_graph_decisions_fanout_provenance_check",
      sql`((${t.branchRootDecisionId} IS NULL) = (${t.branchProvenance} IS NULL)) AND (${fanoutJsonColumn(t.branchProvenance, fanoutProvenanceShape(t.branchProvenance))})`,
    ),
    check(
      "agent_team_graph_decisions_fanout_branch_state_check",
      sql`${t.branchState} IS NULL OR (${t.branchRootDecisionId} IS ${t.id} AND ${t.targetKind} = 'stage' AND ${t.kind} IN ('controller-dispatch','result-edge') AND (${fanoutJsonColumn(t.branchState, fanoutBranchStateShape(t.branchState))}))`,
    ),
    check(
      "agent_team_graph_decisions_fanout_ready_check",
      sql`${t.readyOrdinal} IS NULL OR (typeof(${t.readyOrdinal}) IS 'integer' AND ${t.readyOrdinal} BETWEEN 1 AND 9007199254740991)`,
    ),
    check(
      "agent_team_graph_decisions_fanout_admission_check",
      fanoutJsonColumn(
        t.admissionLease,
        fanoutAdmissionShape(t.admissionLease),
      ),
    ),
    check(
      "agent_team_graph_decisions_generation_check",
      sql`${t.requestGeneration} >= 0 AND ${t.ownerGeneration} >= 0 AND ${t.targetTaskGeneration} >= 0 AND ${t.waitEpoch} >= 0 AND ${t.cancelEpoch} >= 0`,
    ),
    check(
      "agent_team_graph_decisions_hash_check",
      sql`length(${t.graphHash}) = 64 AND ${t.graphHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.sourceHash}) = 64 AND ${t.sourceHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.targetRoleHash}) = 64 AND ${t.targetRoleHash} NOT GLOB '*[^0-9a-f]*' AND length(${t.payloadHash}) = 64 AND ${t.payloadHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "agent_team_graph_decisions_input_check",
      sql`json_valid(${t.input}) AND json_type(${t.input}) = 'array'`,
    ),
    check(
      "agent_team_graph_decisions_time_check",
      sql`${t.createdAt} >= 0 AND ${t.updatedAt} >= ${t.createdAt}`,
    ),
  ],
);
