import { assertThreadIsNotAgentTeamGraphControl } from "./agent-team-thread-ownership.js";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { requireAgentTeamWorkspace } from "@bb/db";
import {
  AgentTeamStateError,
  afterCommit,
  verifyAgentTeamControllerResultInTransaction,
  agentTeamTaskResults,
  getAgentTeamTask,
  getAgentTeamGraphInputDisposition,
  getAgentTeamGraphScope,
  getAgentTeamControllerReworkSourceResult,
  getAgentTeamControllerStageSourceContext,
  getAgentTeamControllerFinalSourceContext,
  listAgentTeamControllerFinalSourceResults,
  listAgentTeamControllerStageSourceResults,
  getAgentTeamExecutionByTask,
  getThread,
  listAgentTeamCancellationsForInput,
  listAgentTeamResultsForInput,
  recordManagedYieldInTransaction,
  recordAgentTeamControllerDispatchInTransaction,
  requireCurrentAgentTeamToolCallerInTransaction,
  requireAgentTeamRoleAccountBinding,
  reserveAgentTeamChildTaskInTransaction,
  verifyAgentTeamResultInTransaction,
  type DbTransaction,
} from "@bb/db";
import {
  agentTeamControllerDispatchInputSchema,
  DEFAULT_SERVICE_TIER,
  type AgentTeamDefinition,
} from "@bb/domain";
import { isCompatibleHostDaemonProtocolVersion } from "@bb/host-daemon-contract";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { createThreadFromRequest } from "../threads/thread-create.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";

import {
  AGENT_TEAM_TOOL_NAMES,
  agentTeamDelegateInputSchema,
  agentTeamYieldInputSchema,
  agentTeamVerifyInputSchema,
  agentTeamCyclesVerifyInputSchema,
  agentTeamResultsInputSchema,
} from "./agent-team-tool-definitions.js";
export {
  AGENT_TEAM_TOOL_NAMES,
  agentTeamDelegateInputSchema,
  agentTeamYieldInputSchema,
  agentTeamVerifyInputSchema,
  agentTeamResultsInputSchema,
};

import { projectAgentTeamChatRequestStatus } from "./agent-team-chat-status.js";
import { requestAgentTeamGraphMaterialization } from "./agent-team-graph-materialize.js";
import { dispatchAgentTeamContinuations } from "./agent-team-continuations.js";

export type AgentTeamOperation = keyof typeof AGENT_TEAM_TOOL_NAMES;
type OperationDeps = LoggedPendingInteractionWorkSessionDeps;
type CallerArgs = Parameters<
  typeof requireCurrentAgentTeamToolCallerInTransaction
>[1];
type Caller = ReturnType<typeof requireCurrentAgentTeamToolCallerInTransaction>;
type ChildTask = ReturnType<typeof reserveAgentTeamChildTaskInTransaction>;
type Execution = NonNullable<ReturnType<typeof getAgentTeamExecutionByTask>>;
type Role = AgentTeamDefinition["roles"][number];

function requireAcceptedAccount(
  tx: DbTransaction,
  request: Caller["context"]["request"],
  role: Role,
): void {
  requireAgentTeamRoleAccountBinding(tx, { request, roleId: role.id });
}

function requireCaller(tx: DbTransaction, args: CallerArgs): Caller {
  const caller = requireCurrentAgentTeamToolCallerInTransaction(tx, args);
  if (!isCompatibleHostDaemonProtocolVersion(caller.daemonProtocolVersion))
    throw new ApiError(
      409,
      "agent_team_daemon_unsupported",
      "Managed team tools require an updated host daemon",
    );
  const role = caller.context.request.snapshot.roles.find(
    (entry) => entry.id === caller.context.task.roleId,
  );
  if (role === undefined)
    throw new AgentTeamStateError(
      "invalid",
      "Accepted caller role is unavailable",
    );
  requireAcceptedAccount(tx, caller.context.request, role);
  return caller;
}

function requireSameCaller(
  tx: DbTransaction,
  args: CallerArgs,
  original: Caller,
): Caller {
  const current = requireCaller(tx, args);
  if (
    current.input.id !== original.input.id ||
    current.actualRequestId !== original.actualRequestId ||
    current.turnId !== original.turnId ||
    current.source.providerId !== original.source.providerId ||
    current.source.providerSessionId !== original.source.providerSessionId ||
    current.context.execution.id !== original.context.execution.id ||
    current.context.task.id !== original.context.task.id ||
    current.context.request.id !== original.context.request.id
  )
    throw new AgentTeamStateError(
      "stopped",
      "The originating managed input is no longer current",
    );
  return current;
}

function delegationKey(caller: Caller, callId: string): string {
  return (
    "native:" +
    createHash("sha256")
      .update(JSON.stringify([caller.input.id, callId]))
      .digest("hex")
  );
}

function delegateResult(
  task: ChildTask,
  execution: Execution,
  replayed: boolean,
) {
  if (execution.taskId !== task.id)
    throw new AgentTeamStateError(
      "conflict",
      "Delegation execution does not match its reservation",
    );
  return {
    operation: "delegate" as const,
    taskId: task.id,
    executionId: execution.id,
    threadId: execution.threadId,
    queuedMessageId: execution.queuedMessageId,
    replayed,
  };
}

async function delegateOperation(
  deps: OperationDeps,
  callerArgs: CallerArgs,
  callId: string,
  input: z.infer<typeof agentTeamDelegateInputSchema>,
) {
  const prepared = deps.db.transaction(
    (tx) => {
      const caller = requireCaller(tx, callerArgs);
      assertThreadIsNotAgentTeamGraphControl(
        tx,
        caller.context.execution.threadId,
      );
      const role = caller.context.request.snapshot.roles.find(
        (entry) => entry.id === input.roleId,
      );
      if (role === undefined)
        throw new AgentTeamStateError(
          "invalid",
          "The delegated role is not in the accepted team",
        );
      requireAcceptedAccount(tx, caller.context.request, role);
      const key = delegationKey(caller, callId);
      const task = reserveAgentTeamChildTaskInTransaction(tx, {
        parentTaskId: caller.context.task.id,
        parentGeneration: caller.context.task.generation,
        requestGeneration: caller.context.request.generation,
        delegationKey: key,
        roleId: input.roleId,
        prompt: input.prompt,
      });
      const existing = getAgentTeamExecutionByTask(tx, task.id);
      if (existing !== null)
        return { caller, task, role, existing, environmentId: null };
      if (caller.input.yieldRequestedAt !== null)
        throw new AgentTeamStateError(
          "stopped",
          "A yielded managed input cannot create a new delegation",
        );
      const parent = getThread(tx, caller.context.execution.threadId);
      if (parent?.environmentId == null)
        throw new AgentTeamStateError(
          "stopped",
          "The parent environment is unavailable",
        );
      return {
        caller,
        task,
        role,
        existing,
        environmentId: requireAgentTeamWorkspace(tx, caller.context.request, role.id).environmentId,
      };
    },
    { behavior: "immediate" },
  );
  if (prepared.existing !== null)
    return delegateResult(prepared.task, prepared.existing, true);
  const environmentId = prepared.environmentId;
  if (environmentId === null)
    throw new AgentTeamStateError(
      "stopped",
      "The parent environment is unavailable",
    );
  try {
    await createThreadFromRequest(
      deps,
      {
        projectId: prepared.caller.context.request.projectId,
        parentThreadId: prepared.caller.context.execution.threadId,
        parentNotifications: "off",
        environment: { type: "reuse", environmentId },
        providerId: prepared.role.providerId,
        accountBindingId: prepared.role.accountBindingId,
        model: prepared.role.model,
        reasoningLevel: prepared.role.reasoningLevel,
        permissionMode: prepared.role.permissionMode,
        serviceTier: DEFAULT_SERVICE_TIER,
        input: [{ type: "text", text: prepared.task.prompt, mentions: [] }],
        origin: null,
        startedOnBehalfOf: null,
      },
      {
        managedTask: {
          taskId: prepared.task.id,
          taskGeneration: prepared.task.generation,
          requestGeneration: prepared.caller.context.request.generation,
          beforeCommit: (tx) => {
            const current = requireSameCaller(tx, callerArgs, prepared.caller);
            if (
              current.input.yieldRequestedAt !== null ||
              requireAgentTeamWorkspace(tx, current.context.request, prepared.role.id).environmentId !== environmentId
            )
              throw new AgentTeamStateError(
                "stopped",
                "The originating managed delegation is no longer available",
              );
          },
        },
      },
    );
  } catch (error) {
    const replay = deps.db.transaction(
      (tx) => {
        const current = requireSameCaller(tx, callerArgs, prepared.caller);
        const task = reserveAgentTeamChildTaskInTransaction(tx, {
          parentTaskId: current.context.task.id,
          parentGeneration: current.context.task.generation,
          requestGeneration: current.context.request.generation,
          delegationKey: delegationKey(current, callId),
          roleId: input.roleId,
          prompt: input.prompt,
        });
        if (task.id !== prepared.task.id)
          throw new AgentTeamStateError(
            "conflict",
            "Delegation reservation changed",
          );
        const execution = getAgentTeamExecutionByTask(tx, task.id);
        return execution === null
          ? null
          : delegateResult(task, execution, true);
      },
      { behavior: "immediate" },
    );
    if (replay !== null) return replay;
    throw error;
  }
  return deps.db.transaction(
    (tx) => {
      requireSameCaller(tx, callerArgs, prepared.caller);
      const execution = getAgentTeamExecutionByTask(tx, prepared.task.id);
      if (execution === null)
        throw new AgentTeamStateError(
          "conflict",
          "The delegated execution was not committed",
        );
      return delegateResult(prepared.task, execution, false);
    },
    { behavior: "immediate" },
  );
}

function yieldOperation(
  tx: DbTransaction,
  callerArgs: CallerArgs,
  input: z.infer<typeof agentTeamYieldInputSchema>,
) {
  const caller = requireCaller(tx, callerArgs);
  assertThreadIsNotAgentTeamGraphControl(tx, caller.context.execution.threadId);
  const yielded = recordManagedYieldInTransaction(tx, {
    inputId: caller.input.id,
    requestId: caller.actualRequestId,
    turnId: caller.turnId,
    source: caller.source,
    awaitedTaskIds: input.awaitedTaskIds,
  });
  if (yielded.yieldRequestedAt === null)
    throw new AgentTeamStateError(
      "conflict",
      "The managed yield was not recorded",
    );
  return {
    operation: "yield" as const,
    taskId: caller.context.task.id,
    inputId: caller.input.id,
    awaitedTaskIds: [...yielded.awaitedTaskIds],
    yieldRequestedAt: yielded.yieldRequestedAt,
  };
}

function verifyOperation(
  tx: DbTransaction,
  deps: OperationDeps,
  callerArgs: CallerArgs,
  rawInput: unknown,
) {
  const caller = requireCaller(tx, callerArgs);
  const disposition = getAgentTeamGraphInputDisposition(tx, caller.input.id);
  const scope =
    disposition === null
      ? null
      : getAgentTeamGraphScope(tx, disposition.scopeId);
  if (disposition !== null && scope === null)
    throw new AgentTeamStateError(
      "conflict",
      "Managed verification compiler scope is unavailable",
    );
  const businessOutcomeReview =
    disposition?.kind === "controller-review" &&
    (scope?.compilerVersion === "controller-sequential-cycles-v1" ||
      scope?.compilerVersion === "controller-fanout-v1" || scope?.compilerVersion === "controller-regions-v1");
  const suppliedOutcome =
    typeof rawInput === "object" &&
    rawInput !== null &&
    Object.hasOwn(rawInput, "outcome");
  if (!businessOutcomeReview && suppliedOutcome)
    throw new AgentTeamStateError(
      "invalid",
      "outcome is forbidden outside an accepted business-outcome controller review",
    );
  const input = businessOutcomeReview
    ? agentTeamCyclesVerifyInputSchema.parse(rawInput)
    : agentTeamVerifyInputSchema.parse(rawInput);
  if (businessOutcomeReview && input.verdict === "accepted" && !suppliedOutcome)
    throw new AgentTeamStateError(
      "invalid",
      "Accepted business-outcome verification requires its own explicit outcome field",
    );
  if (
    disposition?.kind === "controller-bootstrap" ||
    disposition?.kind === "controller-wait"
  )
    throw new AgentTeamStateError(
      "invalid",
      "A controller planning input cannot verify a stage report",
    );
  if (disposition?.kind === "controller-finalize")
    throw new AgentTeamStateError(
      "invalid",
      "A controller final input cannot verify reports",
    );
  if (disposition?.kind === "controller-review") {
    const verified = verifyAgentTeamControllerResultInTransaction(tx, {
      ...input,
      inputId: caller.input.id,
      requestId: caller.actualRequestId,
      turnId: caller.turnId,
      source: caller.source,
      now: Date.now(),
    });
    projectAgentTeamChatRequestStatus(tx, deps.hub, caller.context.request.id);
    afterCommit(tx, () => {
      if (verified.decisionIds.length > 0)
        requestAgentTeamGraphMaterialization(deps);
      dispatchAgentTeamContinuations(deps, verified.wakeThreadIds);
    });
    const fanoutDisposition =
      "fanoutDisposition" in verified ? verified.fanoutDisposition : null;
    const regionDisposition = "regionDisposition" in verified ? verified.regionDisposition : null;
    const acceptedOutcomeDisposition = verified.acceptedOutcomeDisposition;
    const reworkDisposition = verified.reworkDisposition;
    const diagnostic =
      acceptedOutcomeDisposition?.kind === "budget-exhausted"
        ? {
            code: "accepted_outcome_budget_exhausted" as const,
            message:
              "Accepted outcome budget exhausted: " +
              acceptedOutcomeDisposition.exceeded.join(", ") +
              ". No successor was created. End this review turn; no root report is authorized.",
          }
        : reworkDisposition === null
          ? null
          : reworkDisposition.kind === "reserved"
            ? {
                code: "rework_reserved" as const,
                message:
                  "One rework stage is reserved. End this review turn so the new stage can run. This report remains rejected.",
              }
            : {
                code: "rework_budget_exhausted" as const,
                message:
                  "Rework budget exhausted: " +
                  reworkDisposition.exceeded.join(", ") +
                  ". No stage was created. End this review turn; no root report is authorized.",
              };
    return {
      reworkDisposition,
      ...(businessOutcomeReview
        ? {
            businessOutcome:
              fanoutDisposition?.verdict === "accepted"
                ? fanoutDisposition.trigger
                : regionDisposition?.outcome !== undefined && regionDisposition.outcome !== "rework"
                  ? regionDisposition.outcome : acceptedOutcomeDisposition?.trigger ?? null,
            acceptedOutcomeDisposition,
          }
        : {}),
      ...(scope?.compilerVersion === "controller-fanout-v1"
        ? { fanoutDisposition }
        : {}),
      ...(scope?.compilerVersion === "controller-regions-v1" ? { regionDisposition } : {}),
      diagnostic,
      operation: "verify" as const,
      taskId: verified.result.taskId,
      resultId: verified.result.id,
      verdict: verified.result.verdict,
      terminalState: verified.result.terminalState,
      verifiedAt: verified.result.verifiedAt,
    };
  }
  if (
    caller.input.kind !== "child-results" ||
    !caller.input.resultIds.includes(input.resultId)
  )
    throw new AgentTeamStateError(
      "invalid",
      "The result does not belong to this parent continuation",
    );
  const result = verifyAgentTeamResultInTransaction(tx, {
    ...input,
    verifier: { kind: "managed-input", inputId: caller.input.id },
  });
  if (result.verifiedAt === null || result.verdict !== input.verdict)
    throw new AgentTeamStateError(
      "conflict",
      "The result verdict was not recorded",
    );
  projectAgentTeamChatRequestStatus(tx, deps.hub, caller.context.request.id);
  return {
    operation: "verify" as const,
    taskId: result.taskId,
    resultId: result.id,
    verdict: result.verdict,
    terminalState: result.terminalState,
    verifiedAt: result.verifiedAt,
  };
}

function resultsOperation(
  tx: DbTransaction,
  callerArgs: CallerArgs,
  input: z.infer<typeof agentTeamResultsInputSchema>,
) {
  const caller = requireCaller(tx, callerArgs);
  const stageSourceContext = getAgentTeamControllerStageSourceContext(
    tx,
    caller.input.id,
  );
  const reworkSource = getAgentTeamControllerReworkSourceResult(
    tx,
    caller.input.id,
  );
  const finalSourceContext = getAgentTeamControllerFinalSourceContext(
    tx,
    caller.input.id,
  );
  if (
    caller.input.kind !== "child-results" &&
    reworkSource === null &&
    stageSourceContext === null &&
    finalSourceContext === null
  )
    throw new AgentTeamStateError(
      "invalid",
      "Reports require the current child-results continuation or its exact admitted stage, rework or final source",
    );
  if (
    (input.afterResultId !== undefined &&
      !caller.input.resultIds.includes(input.afterResultId) &&
      reworkSource?.result.id !== input.afterResultId &&
      !stageSourceContext?.ancestry.some(
        (entry) => entry.resultId === input.afterResultId,
      ) &&
      !finalSourceContext?.sourceResultIds.includes(input.afterResultId)) ||
    (input.afterCancellationId !== undefined &&
      !caller.input.cancellationIds.includes(input.afterCancellationId))
  )
    throw new AgentTeamStateError(
      "invalid",
      "The report cursor does not belong to this managed input",
    );
  const stageSourceResults =
    stageSourceContext === null
      ? []
      : listAgentTeamControllerStageSourceResults(tx, {
          inputId: caller.input.id,
          limit: input.limit + 1,
          ...(input.afterResultId === undefined
            ? {}
            : { afterResultId: input.afterResultId }),
        });
  const finalSourceResults =
    finalSourceContext === null
      ? []
      : listAgentTeamControllerFinalSourceResults(tx, {
          inputId: caller.input.id,
          limit: input.limit + 1,
          ...(input.afterResultId === undefined
            ? {}
            : { afterResultId: input.afterResultId }),
        });
  const ownedResults = listAgentTeamResultsForInput(tx, {
    inputId: caller.input.id,
    limit: input.limit + 1,
    ...(input.afterResultId === undefined
      ? {}
      : { afterResultId: input.afterResultId }),
  });
  const results = [
    ...new Map(
      [
        ...ownedResults,
        ...stageSourceResults,
        ...finalSourceResults,
        ...(reworkSource !== null &&
        (input.afterResultId === undefined ||
          reworkSource.result.id > input.afterResultId)
          ? [reworkSource.result]
          : []),
      ].map((result) => [result.id, result]),
    ).values(),
  ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const cancellations = listAgentTeamCancellationsForInput(tx, {
    inputId: caller.input.id,
    limit: input.limit + 1,
    ...(input.afterCancellationId === undefined
      ? {}
      : { afterCancellationId: input.afterCancellationId }),
  });
  return {
    operation: "results" as const,
    inputId: caller.input.id,
    results: results.slice(0, input.limit),
    ...(stageSourceContext === null ? {} : { stageSourceContext }),
    ...(finalSourceContext === null ? {} : { finalSourceContext }),
    reworkContext:
      reworkSource === null
        ? null
        : {
            sourceResultId: reworkSource.result.id,
            activation: reworkSource.activation,
          },
    cancellations: cancellations.slice(0, input.limit),
    totalResults: new Set([
      ...caller.input.resultIds,
      ...(reworkSource === null ? [] : [reworkSource.result.id]),
      ...(stageSourceContext?.ancestry.map((entry) => entry.resultId) ?? []),
      ...(finalSourceContext?.sourceResultIds ?? []),
    ]).size,
    totalCancellations: caller.input.cancellationIds.length,
    nextResultId:
      results.length > input.limit ? results[input.limit - 1]!.id : null,
    nextCancellationId:
      cancellations.length > input.limit
        ? cancellations[input.limit - 1]!.id
        : null,
    cancellationNotice:
      "Cancellation records are server control reports, not provider output. A not-admitted delivery has no runtime turn; only stop-settled delivery contains a recorded runtime Stop settlement.",
  };
}

function graphDispatchOperation(
  tx: DbTransaction,
  callerArgs: CallerArgs,
  input: z.infer<typeof agentTeamControllerDispatchInputSchema>,
) {
  const caller = requireCaller(tx, callerArgs);
  const dispatched = recordAgentTeamControllerDispatchInTransaction(tx, {
    inputId: caller.input.id,
    requestId: caller.actualRequestId,
    turnId: caller.turnId,
    source: caller.source,
    edgeId: input.edgeId,
    prompt: input.prompt,
    now: Date.now(),
  });
  return {
    operation: "graph-dispatch" as const,
    decisionId: dispatched.decision.id,
    taskId: dispatched.task.id,
    awaitedTaskIds: [dispatched.task.id],
    disposition: "yield-requested" as const,
    replayed: !dispatched.created,
  };
}

export type AgentTeamOperationResult =
  | ReturnType<typeof graphDispatchOperation>
  | Awaited<ReturnType<typeof delegateOperation>>
  | ReturnType<typeof yieldOperation>
  | ReturnType<typeof verifyOperation>
  | ReturnType<typeof resultsOperation>;

export function verifyAgentTeamResultForOwner(
  deps: OperationDeps,
  args: z.infer<typeof agentTeamVerifyInputSchema>,
) {
  const input = agentTeamVerifyInputSchema.parse(args);
  return deps.db.transaction(
    (tx) => {
      const stored = tx
        .select()
        .from(agentTeamTaskResults)
        .where(eq(agentTeamTaskResults.id, input.resultId))
        .get();
      if (stored === undefined)
        throw new AgentTeamStateError("not_found", "Managed result not found");
      const task = getAgentTeamTask(tx, stored.taskId);
      if (task === null || task.parentTaskId !== null)
        throw new AgentTeamStateError(
          "invalid",
          "Owner verification requires the root report",
        );
      const result = verifyAgentTeamResultInTransaction(tx, {
        ...input,
        verifier: { kind: "owner" },
      });
      projectAgentTeamChatRequestStatus(tx, deps.hub, task.requestId);
      return result;
    },
    { behavior: "immediate" },
  );
}

export async function executeAgentTeamOperation(
  deps: OperationDeps,
  args: {
    callerArgs: CallerArgs;
    callId: string;
    operation: AgentTeamOperation;
    input: unknown;
  },
): Promise<AgentTeamOperationResult> {
  const callId = z.string().min(1).max(1024).parse(args.callId);
  switch (args.operation) {
    case "graphDispatch": {
      const input = agentTeamControllerDispatchInputSchema.parse(args.input);
      return deps.db.transaction(
        (tx) => graphDispatchOperation(tx, args.callerArgs, input),
        { behavior: "immediate" },
      );
    }
    case "delegate": {
      const input = agentTeamDelegateInputSchema.parse(args.input);
      const result = await delegateOperation(
        deps,
        args.callerArgs,
        callId,
        input,
      );
      deps.hub.notifyThread(result.threadId, ["queue-changed"]);
      requestQueuedMessageDispatch(deps, {
        kind: "thread-ready",
        threadId: result.threadId,
      });
      return result;
    }
    case "yield": {
      const input = agentTeamYieldInputSchema.parse(args.input);
      return deps.db.transaction(
        (tx) => yieldOperation(tx, args.callerArgs, input),
        { behavior: "immediate" },
      );
    }
    case "verify": {
      return deps.db.transaction(
        (tx) => verifyOperation(tx, deps, args.callerArgs, args.input),
        { behavior: "immediate" },
      );
    }
    case "results": {
      const input = agentTeamResultsInputSchema.parse(args.input);
      return deps.db.transaction(
        (tx) => resultsOperation(tx, args.callerArgs, input),
        { behavior: "immediate" },
      );
    }
  }
}
