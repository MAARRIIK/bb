import {
  AgentTeamStateError,
  bindAgentTeamGraphDecisionInTransaction,
  getAgentTeamGraphScopeByRequest,
  getThread,
  registerAgentTeamControllerGraphScopeInTransaction,
  registerAgentTeamControllerFanoutGraphScopeInTransaction,
  registerAgentTeamControllerRegionsGraphScopeInTransaction,
  registerAgentTeamControllerCyclesGraphScopeInTransaction,
  registerAgentTeamControllerReworkGraphScopeInTransaction,
  requireAgentTeamControllerGraphChatLaunchForStartInTransaction,
  recordAgentTeamControllerGraphChatLaunchRunningInTransaction,
  requireAgentTeamTaskExecutionContext,
  reserveAgentTeamControllerBootstrapInTransaction,
  setThreadStartupContext,
  type DbTransaction,
} from "@bb/db";
import {
  compileAgentTeamControllerVertical,
  compileAgentTeamControllerFanoutVertical,
  compileAgentTeamControllerRegions,
  compileAgentTeamControllerCyclesVertical,
  compileAgentTeamControllerReworkVertical,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { createThreadRecord } from "../threads/thread-create-helpers.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { deriveTitleFallback } from "../threads/title-generation.js";
import type { PendingThreadStartContext } from "../threads/dispatch-attempt.js";

type GraphDeps = LoggedPendingInteractionWorkSessionDeps;
type BootstrapArgs = Parameters<typeof requireAgentTeamTaskExecutionContext>[1];

type CompilerVersion = Parameters<
  typeof requireAgentTeamControllerGraphChatLaunchForStartInTransaction
>[2];
type BootstrapAdmission = {
  compilerVersion: CompilerVersion;
  launchId: string | null;
};

function contextForBootstrap(
  tx: DbTransaction,
  args: BootstrapArgs,
  admission: BootstrapAdmission,
) {
  const context = requireAgentTeamTaskExecutionContext(tx, args);
  if (context.request.permissionCeiling === null)
    throw new AgentTeamStateError(
      "invalid",
      "Controller execution needs its accepted request permission ceiling",
    );
  const previous = getAgentTeamGraphScopeByRequest(tx, {
    requestId: context.request.id,
    requestGeneration: context.request.generation,
  });
  if (
    previous !== null &&
    previous.compilerVersion !== admission.compilerVersion
  )
    throw new AgentTeamStateError(
      "conflict",
      "An existing controller scope cannot change its stored compiler",
    );
  if (admission.launchId !== null) {
    const launch =
      requireAgentTeamControllerGraphChatLaunchForStartInTransaction(
        tx,
        admission.launchId,
        admission.compilerVersion,
      );
    if (
      launch.request.id !== context.request.id ||
      launch.task.id !== context.task.id ||
      launch.launch.rootTaskGeneration !== context.task.generation ||
      launch.launch.admissionRequestGeneration !== context.request.generation
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph chat bootstrap differs from its admitted root",
      );
  }
  const compile =
    admission.compilerVersion === "controller-regions-v1"
      ? compileAgentTeamControllerRegions
      : admission.compilerVersion === "controller-fanout-v1"
      ? compileAgentTeamControllerFanoutVertical
      : admission.compilerVersion === "controller-sequential-cycles-v1"
        ? compileAgentTeamControllerCyclesVertical
        : admission.compilerVersion === "controller-sequential-rework-v1"
          ? compileAgentTeamControllerReworkVertical
          : compileAgentTeamControllerVertical;
  const compiled = compile({
    definition: context.request.snapshot,
    requestPermissionCeiling: context.request.permissionCeiling,
  });
  if (compiled.version !== admission.compilerVersion)
    throw new AgentTeamStateError(
      "conflict",
      "Graph bootstrap compiler differs from its explicit admission",
    );
  if (
    context.task.parentTaskId !== null ||
    context.task.roleId !== context.request.snapshot.entryRoleId
  )
    throw new AgentTeamStateError(
      "invalid",
      "Controller bootstrap requires the accepted root task",
    );
  const role = context.request.snapshot.roles.find(
    (entry) => entry.id === context.task.roleId,
  );
  if (role === undefined || context.request.originEnvironmentId === null)
    throw new AgentTeamStateError(
      "stopped",
      "Controller bootstrap has no accepted placement or role",
    );
  return {
    ...context,
    role,
    environmentId: context.request.originEnvironmentId,
  };
}

function bindBootstrap(
  tx: DbTransaction,
  args: BootstrapArgs,
  admission: BootstrapAdmission,
  controlThreadId?: string,
) {
  const context = contextForBootstrap(tx, args, admission);
  const previous = getAgentTeamGraphScopeByRequest(tx, {
    requestId: context.request.id,
    requestGeneration: context.request.generation,
  });
  if (
    previous !== null &&
    controlThreadId !== undefined &&
    previous.controlThreadId !== controlThreadId
  )
    throw new AgentTeamStateError(
      "conflict",
      "The accepted request already owns another controller conversation",
    );
  const scope =
    previous ??
    (controlThreadId === undefined
      ? null
      : (admission.compilerVersion === "controller-regions-v1"
          ? registerAgentTeamControllerRegionsGraphScopeInTransaction
          : admission.compilerVersion === "controller-fanout-v1"
          ? registerAgentTeamControllerFanoutGraphScopeInTransaction
          : admission.compilerVersion === "controller-sequential-cycles-v1"
          ? registerAgentTeamControllerCyclesGraphScopeInTransaction
          : admission.compilerVersion === "controller-sequential-rework-v1"
            ? registerAgentTeamControllerReworkGraphScopeInTransaction
            : registerAgentTeamControllerGraphScopeInTransaction)(tx, {
          requestId: context.request.id,
          requestGeneration: context.request.generation,
          ownerTaskId: context.task.id,
          ownerGeneration: context.task.generation,
          controlThreadId,
          now: Date.now(),
        }).scope);
  if (scope === null)
    throw new AgentTeamStateError(
      "not_found",
      "Controller scope is not registered",
    );
  const prepared = reserveAgentTeamControllerBootstrapInTransaction(tx, {
    scopeId: scope.id,
    now: Date.now(),
  });
  const bound = bindAgentTeamGraphDecisionInTransaction(tx, {
    decisionId: prepared.decision.id,
    now: Date.now(),
  });
  if (admission.launchId !== null)
    recordAgentTeamControllerGraphChatLaunchRunningInTransaction(tx, {
      launchId: admission.launchId,
      executionId: bound.execution.id,
      now: Date.now(),
      compilerVersion: admission.compilerVersion,
    });
  if (bound.created) {
    const thread = getThread(tx, bound.execution.threadId);
    if (thread?.status !== "pending")
      throw new AgentTeamStateError(
        "conflict",
        "The initial controller input requires a pending conversation",
      );
    const pending: PendingThreadStartContext = {
      environmentIntent: {
        type: "reuse",
        environmentId: scope.originEnvironmentId,
      },
      fork: null,
      startedOnBehalfOf: null,
      titleProvided: false,
    };
    setThreadStartupContext(tx, {
      threadId: thread.id,
      startupContext: JSON.stringify({ kind: "pending", ...pending }),
    });
  }
  return {
    requestId: context.request.id,
    taskId: context.task.id,
    scopeId: scope.id,
    decisionId: bound.decision.id,
    executionId: bound.execution.id,
    threadId: bound.execution.threadId,
    queuedMessageId: bound.execution.queuedMessageId,
  };
}

function bootstrapControllerGraph(
  deps: GraphDeps,
  args: BootstrapArgs,
  admission: BootstrapAdmission,
) {
  const prepared = deps.db.transaction(
    (tx) => {
      const context = contextForBootstrap(tx, args, admission);
      const existing = getAgentTeamGraphScopeByRequest(tx, {
        requestId: context.request.id,
        requestGeneration: context.request.generation,
      });
      return { ...context, existing };
    },
    { behavior: "immediate" },
  );
  let replayed = prepared.existing !== null;
  if (prepared.existing === null) {
    try {
      createThreadRecord(deps, {
        environmentId: prepared.environmentId,
        request: {
          projectId: prepared.request.projectId,
          parentThreadId: prepared.request.originThreadId,
          parentNotifications: "off",
          environment: { type: "reuse", environmentId: prepared.environmentId },
          providerId: prepared.role.providerId,
          model: prepared.role.model,
          reasoningLevel: prepared.role.reasoningLevel,
          permissionMode: prepared.role.permissionMode,
          input: prepared.request.input,
          origin: null,
          originKind: null,
          pluginMetadata: null,
          startedOnBehalfOf: null,
          titleFallback: deriveTitleFallback(
            prepared.request.sourceInput ?? prepared.request.input,
          ),
          visibility: "visible",
        },
        beforeCommit: ({ tx, threadId }) => {
          bindBootstrap(tx, args, admission, threadId);
        },
      });
    } catch (error) {
      const existing = getAgentTeamGraphScopeByRequest(deps.db, {
        requestId: prepared.request.id,
        requestGeneration: prepared.request.generation,
      });
      if (existing === null) throw error;
      replayed = true;
    }
  }
  const result = deps.db.transaction(
    (tx) => bindBootstrap(tx, args, admission),
    {
      behavior: "immediate",
    },
  );
  deps.hub.notifyThread(result.threadId, ["queue-changed"]);
  requestQueuedMessageDispatch(deps, {
    kind: "thread-ready",
    threadId: result.threadId,
  });
  return { ...result, replayed };
}

export function bootstrapAgentTeamControllerGraph(
  deps: GraphDeps,
  args: BootstrapArgs,
) {
  return bootstrapControllerGraph(deps, args, {
    compilerVersion: "controller-sequential-v1",
    launchId: null,
  });
}

export function bootstrapAgentTeamControllerReworkGraph(
  deps: GraphDeps,
  args: BootstrapArgs,
) {
  return bootstrapControllerGraph(deps, args, {
    compilerVersion: "controller-sequential-rework-v1",
    launchId: null,
  });
}

export function bootstrapAgentTeamControllerCyclesGraph(
  deps: GraphDeps,
  args: BootstrapArgs,
) {
  return bootstrapControllerGraph(deps, args, {
    compilerVersion: "controller-sequential-cycles-v1",
    launchId: null,
  });
}

export function bootstrapAgentTeamControllerGraphChatLaunch(
  deps: GraphDeps,
  args: { launchId: string; compilerVersion: CompilerVersion },
) {
  const admitted = deps.db.transaction(
    (tx) =>
      requireAgentTeamControllerGraphChatLaunchForStartInTransaction(
        tx,
        args.launchId,
        args.compilerVersion,
      ),
    { behavior: "immediate" },
  );
  return bootstrapControllerGraph(
    deps,
    {
      taskId: admitted.task.id,
      taskGeneration: admitted.launch.rootTaskGeneration,
      requestGeneration: admitted.launch.admissionRequestGeneration,
    },
    { compilerVersion: args.compilerVersion, launchId: args.launchId },
  );
}
