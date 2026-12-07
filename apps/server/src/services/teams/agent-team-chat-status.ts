import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { threadScope, systemOperationEventDataSchema } from "@bb/domain";
import {
  afterCommit,
  AgentTeamStateError,
  appendStoredThreadEventInTransaction,
  events,
  getThread,
  getAgentTeamControllerCurrentReworkDisposition,
  getAgentTeamControllerCurrentAcceptedOutcomeDisposition,
  requireAgentTeamControllerScopeContext,
  getAgentTeamChatLaunchByRequest,
  getAgentTeamExecutionByThread,
  getAgentTeamTask,
  projectAgentTeamChatLaunchStatusInTransaction,
  type DbNotifier,
  type DbTransaction,
} from "@bb/db";

export function projectAgentTeamChatLaunchStatus(
  tx: DbTransaction,
  notifier: DbNotifier | null,
  launchId: string,
): void {
  const projection = projectAgentTeamChatLaunchStatusInTransaction(tx, {
    launchId,
    now: Date.now(),
  });
  if (
    notifier === null ||
    projection === null ||
    !projection.changed ||
    projection.lastSequence === null
  )
    return;
  const sequence = projection.lastSequence;
  afterCommit(tx, () =>
    notifier.notifyThread(projection.originThreadId, ["events-appended"], {
      eventTypes: projection.eventTypes,
      timelineSequence: sequence,
    }),
  );
}

export function projectAgentTeamChatRequestStatus(
  tx: DbTransaction,
  notifier: DbNotifier | null,
  requestId: string,
): void {
  const launch = getAgentTeamChatLaunchByRequest(tx, requestId);
  if (launch !== null)
    projectAgentTeamChatLaunchStatus(tx, notifier, launch.id);
}

export function projectAgentTeamChatThreadStatus(
  tx: DbTransaction,
  notifier: DbNotifier | null,
  threadId: string,
): void {
  const execution = getAgentTeamExecutionByThread(tx, threadId);
  const task =
    execution === null ? null : getAgentTeamTask(tx, execution.taskId);
  if (task !== null)
    projectAgentTeamChatRequestStatus(tx, notifier, task.requestId);
}

export function projectAgentTeamReworkExhaustedDiagnostic(
  tx: DbTransaction,
  notifier: DbNotifier | null,
  args: { scopeId: string; inputId: string },
): void {
  const context = requireAgentTeamControllerScopeContext(tx, args.scopeId);
  const { scope, request, task } = context;
  if (
    scope.phase !== "blocked" ||
    scope.currentControlInputId !== args.inputId ||
    request.generation !== scope.requestGeneration ||
    task.generation !== scope.ownerGeneration ||
    request.originThreadId === null
  )
    return;
  const disposition = getAgentTeamControllerCurrentReworkDisposition(
    tx,
    scope.id,
  );
  if (disposition?.kind !== "budget-exhausted") return;
  const origin = getThread(tx, request.originThreadId);
  if (
    origin === null ||
    origin.archivedAt !== null ||
    origin.deletedAt !== null
  )
    return;
  const operationId =
    "agent-team-rework-exhausted:" +
    createHash("sha256")
      .update(
        JSON.stringify([
          scope.id,
          args.inputId,
          disposition.verificationSourceHash,
        ]),
      )
      .digest("hex");
  const data = {
    operation: "agent_team_rework_exhausted",
    status: "failed",
    operationId,
    message:
      "Rework budget exhausted: " +
      disposition.exceeded.join(", ") +
      ". No further stage was started; this team execution is closing without a root report.",
    metadata: {
      requestId: request.id,
      scopeId: scope.id,
      reviewInputId: args.inputId,
      sourceStageDecisionId: disposition.sourceStageDecisionId,
      branchRootDecisionId: disposition.branchRootDecisionId,
      edgeId: disposition.edgeId,
      nextReworkOrdinal: disposition.nextReworkOrdinal,
      verificationSourceHash: disposition.verificationSourceHash,
      decidedAt: disposition.decidedAt,
      exceeded: [...disposition.exceeded],
    },
  };
  const existing = tx
    .select({ data: events.data })
    .from(events)
    .where(
      and(
        eq(events.threadId, origin.id),
        eq(events.type, "system/operation"),
        sql`json_extract(${events.data}, '$.operationId') = ${operationId}`,
      ),
    )
    .limit(1)
    .get();
  if (existing !== undefined) {
    const parsed = systemOperationEventDataSchema.parse(
      JSON.parse(existing.data),
    );
    if (!isDeepStrictEqual(parsed, data))
      throw new AgentTeamStateError(
        "conflict",
        "Exhausted rework diagnostic differs from its immutable receipt",
      );
    return;
  }
  const sequence = appendStoredThreadEventInTransaction(tx, {
    threadId: origin.id,
    scope: threadScope(),
    type: "system/operation",
    data,
  });
  if (notifier !== null)
    afterCommit(tx, () =>
      notifier.notifyThread(origin.id, ["events-appended"], {
        eventTypes: ["system/operation"],
        timelineSequence: sequence,
      }),
    );
}

export function projectAgentTeamAcceptedOutcomeExhaustedDiagnostic(
  tx: DbTransaction,
  notifier: DbNotifier | null,
  args: { scopeId: string; inputId: string },
): void {
  const context = requireAgentTeamControllerScopeContext(tx, args.scopeId);
  const { scope, request, task } = context;
  if (
    scope.phase !== "blocked" ||
    scope.currentControlInputId !== args.inputId ||
    request.generation !== scope.requestGeneration ||
    task.generation !== scope.ownerGeneration ||
    request.originThreadId === null
  )
    return;
  const disposition = getAgentTeamControllerCurrentAcceptedOutcomeDisposition(
    tx,
    scope.id,
  );
  if (disposition?.kind !== "budget-exhausted") return;
  const origin = getThread(tx, request.originThreadId);
  if (
    origin === null ||
    origin.archivedAt !== null ||
    origin.deletedAt !== null
  )
    return;
  const operationId =
    "agent-team-accepted-outcome-exhausted:" +
    createHash("sha256")
      .update(
        JSON.stringify([
          scope.id,
          args.inputId,
          disposition.verificationSourceHash,
        ]),
      )
      .digest("hex");
  const data = {
    operation: "agent_team_accepted_outcome_exhausted",
    status: "failed",
    operationId,
    message:
      "Accepted outcome budget exhausted: " +
      disposition.exceeded.join(", ") +
      ". No further stage was started; this team execution is closing without a root report.",
    metadata: {
      requestId: request.id,
      scopeId: scope.id,
      reviewInputId: args.inputId,
      sourceStageDecisionId: disposition.sourceStageDecisionId,
      branchRootDecisionId: disposition.branchRootDecisionId,
      edgeId: disposition.edgeId,
      sourceResultId: disposition.sourceResultId,
      sourceInputId: disposition.sourceInputId,
      verifierInputId: disposition.verifierInputId,
      trigger: disposition.trigger,
      verificationSourceHash: disposition.verificationSourceHash,
      decidedAt: disposition.decidedAt,
      exceeded: [...disposition.exceeded],
    },
  };
  const existing = tx
    .select({ data: events.data })
    .from(events)
    .where(
      and(
        eq(events.threadId, origin.id),
        eq(events.type, "system/operation"),
        sql`json_extract(${events.data}, '$.operationId') = ${operationId}`,
      ),
    )
    .limit(1)
    .get();
  if (existing !== undefined) {
    const parsed = systemOperationEventDataSchema.parse(
      JSON.parse(existing.data),
    );
    if (!isDeepStrictEqual(parsed, data))
      throw new AgentTeamStateError(
        "conflict",
        "Exhausted accepted outcome diagnostic differs from its immutable receipt",
      );
    return;
  }
  const sequence = appendStoredThreadEventInTransaction(tx, {
    threadId: origin.id,
    scope: threadScope(),
    type: "system/operation",
    data,
  });
  if (notifier !== null)
    afterCommit(tx, () =>
      notifier.notifyThread(origin.id, ["events-appended"], {
        eventTypes: ["system/operation"],
        timelineSequence: sequence,
      }),
    );
}
