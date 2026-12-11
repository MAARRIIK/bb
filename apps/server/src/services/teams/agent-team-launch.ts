import { bootstrapAgentTeamControllerGraphChatLaunch } from "./agent-team-graph-launch.js";
import { isAgentTeamControllerGraphDefinition } from "@bb/domain";
import { getAgentTeamThreadOwner } from "./agent-team-thread-ownership.js";
import { and, eq, isNull } from "drizzle-orm";
import {
  AgentTeamStateError,
  acceptAgentTeamRequestInTransaction,
  afterCommit,
  closeAgentTeamChatLaunchInTransaction,
  getAgentTeamChatLaunch,
  getAgentTeamRequest,
  getAgentTeamChatIntent,
  getAgentTeamControllerGraphChatRoutePin,
  agentTeamChatLaunchMembers,
  getThread,
  getAgentTeamExecutionByTask,
  getAgentTeamRequestByOriginKey,
  getEnvironment,
  getHost,
  getSessionById,
  projects,
  listAgentTeamChatLaunchesReady,
  recordAgentTeamChatLaunchRunningInTransaction,
  requireAgentTeamChatLaunchForStartInTransaction,
  requireAgentTeamTaskExecutionContext,
  threads,
  type DbTransaction,
} from "@bb/db";
import {
  DEFAULT_SERVICE_TIER,
  getAgentTeamExecutionMode,
  agentTeamChatInputBudgetError,
} from "@bb/domain";
import { isCompatibleHostDaemonProtocolVersion } from "@bb/host-daemon-contract";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { createThreadFromRequest } from "../threads/thread-create.js";
import { defineItemSweep } from "../system/item-sweep.js";
import { requestAgentTeamChatLaunchReconciliation } from "./agent-team-chat-lifecycle.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";

import { projectAgentTeamChatLaunchStatus } from "./agent-team-chat-status.js";

type LaunchDeps = LoggedPendingInteractionWorkSessionDeps;
type DirectStartAgentTeamRequestArgs = Parameters<
  typeof acceptAgentTeamRequestInTransaction
>[1];
export type StartAgentTeamRequestArgs =
  | DirectStartAgentTeamRequestArgs
  | { admittedLaunchId: string };
type TaskContext = ReturnType<typeof requireAgentTeamTaskExecutionContext>;
type Execution = NonNullable<ReturnType<typeof getAgentTeamExecutionByTask>>;

function requireLaunchOrigin(
  deps: Pick<LaunchDeps, "hub">,
  tx: DbTransaction,
  args: Pick<DirectStartAgentTeamRequestArgs, "projectId" | "originThreadId">,
) {
  const origin = tx
    .select({ thread: threads })
    .from(threads)
    .innerJoin(projects, eq(projects.id, threads.projectId))
    .where(
      and(
        eq(threads.id, args.originThreadId),
        eq(threads.projectId, args.projectId),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
        isNull(projects.deletedAt),
      ),
    )
    .get()?.thread;
  if (origin === undefined || origin.status === "stopping")
    throw new AgentTeamStateError(
      "stopped",
      "The originating conversation is unavailable",
    );
  if (getAgentTeamThreadOwner(tx, origin.id) !== null)
    throw new AgentTeamStateError(
      "invalid",
      "A managed execution cannot bootstrap a root team request",
    );
  const environment =
    origin.environmentId === null
      ? null
      : getEnvironment(tx, origin.environmentId);
  if (
    environment === null ||
    environment.projectId !== args.projectId ||
    environment.status !== "ready" ||
    !environment.path ||
    environment.teardownStatus !== null
  )
    throw new AgentTeamStateError(
      "stopped",
      "The originating environment is not ready",
    );
  const host = getHost(tx, environment.hostId);
  const sessionId = deps.hub.getDaemonSessionIdForHost(environment.hostId);
  const session = sessionId === null ? null : getSessionById(tx, { sessionId });
  if (
    host === null ||
    host.destroyedAt !== null ||
    host.phase !== "active" ||
    session === null ||
    session.status !== "active" ||
    session.hostId !== host.id
  )
    throw new AgentTeamStateError(
      "stopped",
      "The originating host is not currently available",
    );
  if (!isCompatibleHostDaemonProtocolVersion(session.protocolVersion))
    throw new ApiError(
      409,
      "agent_team_daemon_unsupported",
      "Managed team execution requires an updated host daemon",
    );
  return { origin, environment, host };
}

type LaunchOrigin = ReturnType<typeof requireLaunchOrigin>;

function requireEntryRole(context: TaskContext) {
  if (getAgentTeamExecutionMode(context.request.snapshot) === "graph-v1")
    throw new ApiError(
      409,
      "agent_team_graph_unsupported",
      "A graph cannot use the manual root launcher",
    );
  const role = context.request.snapshot.roles.find(
    (entry) => entry.id === context.request.snapshot.entryRoleId,
  );
  if (
    role === undefined ||
    context.task.requestId !== context.request.id ||
    context.task.parentTaskId !== null ||
    context.task.depth !== 0 ||
    context.task.roleId !== role.id
  )
    throw new AgentTeamStateError(
      "conflict",
      "The accepted request does not own its root role",
    );
  return role;
}

function requirePinnedOrigin(context: TaskContext, origin: LaunchOrigin): void {
  if (
    context.request.originEnvironmentId === null ||
    context.request.originHostId === null
  )
    throw new AgentTeamStateError(
      "conflict",
      "The accepted request has no durable origin environment binding",
    );
  if (
    context.request.originEnvironmentId !== origin.environment.id ||
    context.request.originHostId !== origin.host.id
  )
    throw new AgentTeamStateError(
      "conflict",
      "The originating environment no longer matches the accepted request",
    );
}

function requireAcceptedContext(tx: DbTransaction, original: TaskContext) {
  const current = requireAgentTeamTaskExecutionContext(tx, {
    taskId: original.task.id,
    taskGeneration: original.task.generation,
    requestGeneration: original.request.generation,
  });
  if (
    current.request.id !== original.request.id ||
    current.request.projectId !== original.request.projectId ||
    current.request.originThreadId !== original.request.originThreadId ||
    current.request.payloadHash !== original.request.payloadHash ||
    current.request.originEnvironmentId !==
      original.request.originEnvironmentId ||
    current.request.originHostId !== original.request.originHostId
  )
    throw new AgentTeamStateError(
      "conflict",
      "The accepted root request identity changed",
    );
  requireEntryRole(current);
  return current;
}

function rootLaunchResult(
  context: TaskContext,
  execution: Execution,
  replayed: boolean,
) {
  if (
    execution.taskId !== context.task.id ||
    execution.taskGeneration !== context.task.generation ||
    execution.requestGeneration !== context.request.generation ||
    execution.stopRequestedAt !== null
  )
    throw new AgentTeamStateError(
      "stopped",
      "The root execution does not match the live accepted request",
    );
  return {
    requestId: context.request.id,
    taskId: context.task.id,
    executionId: execution.id,
    threadId: execution.threadId,
    queuedMessageId: execution.queuedMessageId,
    replayed,
  };
}

export type StartAgentTeamRequestResult = ReturnType<typeof rootLaunchResult>;

function wakeRootExecution(
  deps: LaunchDeps,
  result: StartAgentTeamRequestResult,
): void {
  deps.hub.notifyThread(result.threadId, ["queue-changed"]);
  requestQueuedMessageDispatch(deps, {
    kind: "thread-ready",
    threadId: result.threadId,
  });
}

function prepareDirectLaunch(
  deps: LaunchDeps,
  args: DirectStartAgentTeamRequestArgs,
) {
  const previous = getAgentTeamRequestByOriginKey(deps.db, args);
  const needsPreparation = args.input.some(
    (item) => item.type !== "text" || item.mentions.length > 0,
  );
  const acceptedArgs =
    args.executionInput !== undefined || needsPreparation || previous !== null
      ? args
      : { ...args, executionInput: args.input };
  return deps.db.transaction(
    (tx) => {
      const origin = requireLaunchOrigin(deps, tx, args);
      const accepted = acceptAgentTeamRequestInTransaction(tx, acceptedArgs);
      const context = requireAgentTeamTaskExecutionContext(tx, {
        taskId: accepted.task.id,
        taskGeneration: accepted.task.generation,
        requestGeneration: accepted.request.generation,
      });
      const role = requireEntryRole(context);
      const existing = getAgentTeamExecutionByTask(tx, context.task.id);
      const unprepared =
        context.request.executionHash === null &&
        (needsPreparation ||
          agentTeamChatInputBudgetError(context.request.input) !== null);
      if (unprepared && existing === null)
        throw new ApiError(
          409,
          "agent_team_input_preparation_required",
          "Resolve the team execution input once before accepting this request",
        );
      const legacy =
        context.request.originEnvironmentId === null &&
        context.request.originHostId === null;
      if (!legacy || existing === null) requirePinnedOrigin(context, origin);
      return {
        context,
        role,
        origin,
        existing,
        dispatchAllowed: !legacy && !unprepared,
        admittedLaunchId: null,
        serviceTier: DEFAULT_SERVICE_TIER,
        clientLanguage: null,
      };
    },
    { behavior: "immediate" },
  );
}

function prepareAdmittedLaunch(deps: LaunchDeps, admittedLaunchId: string) {
  return deps.db.transaction(
    (tx) => {
      const admitted = requireAgentTeamChatLaunchForStartInTransaction(
        tx,
        admittedLaunchId,
      );
      const context = requireAgentTeamTaskExecutionContext(tx, {
        taskId: admitted.task.id,
        taskGeneration: admitted.launch.rootTaskGeneration,
        requestGeneration: admitted.launch.admissionRequestGeneration,
      });
      const origin = requireLaunchOrigin(deps, tx, context.request);
      requirePinnedOrigin(context, origin);
      if (
        admitted.launch.originEnvironmentId !== origin.environment.id ||
        admitted.launch.originHostId !== origin.host.id
      )
        throw new AgentTeamStateError(
          "conflict",
          "The admitted origin placement changed",
        );
      return {
        context,
        role: requireEntryRole(context),
        origin,
        existing: getAgentTeamExecutionByTask(tx, context.task.id),
        dispatchAllowed: true,
        admittedLaunchId,
        serviceTier: admitted.launch.entryServiceTier,
        clientLanguage: admitted.launch.clientLanguage,
      };
    },
    { behavior: "immediate" },
  );
}

type PreparedLaunch =
  | ReturnType<typeof prepareDirectLaunch>
  | ReturnType<typeof prepareAdmittedLaunch>;

function requirePreparedLaunch(tx: DbTransaction, prepared: PreparedLaunch) {
  if (prepared.admittedLaunchId !== null) {
    const admitted = requireAgentTeamChatLaunchForStartInTransaction(
      tx,
      prepared.admittedLaunchId,
    );
    if (
      admitted.request.id !== prepared.context.request.id ||
      admitted.task.id !== prepared.context.task.id ||
      admitted.launch.originEnvironmentId !== prepared.origin.environment.id ||
      admitted.launch.originHostId !== prepared.origin.host.id ||
      admitted.launch.entryServiceTier !== prepared.serviceTier ||
      admitted.launch.clientLanguage !== prepared.clientLanguage
    )
      throw new AgentTeamStateError(
        "conflict",
        "The admitted root launch identity changed",
      );
  }
  return requireAcceptedContext(tx, prepared.context);
}

function bindAdmittedLaunch(
  deps: LaunchDeps,
  tx: DbTransaction,
  prepared: PreparedLaunch,
  execution: Execution,
) {
  if (prepared.admittedLaunchId !== null) {
    recordAgentTeamChatLaunchRunningInTransaction(tx, {
      launchId: prepared.admittedLaunchId,
      executionId: execution.id,
      now: Date.now(),
    });
    projectAgentTeamChatLaunchStatus(tx, deps.hub, prepared.admittedLaunchId);
  }
}

async function launchAgentTeamRequest(
  deps: LaunchDeps,
  args: StartAgentTeamRequestArgs,
): Promise<StartAgentTeamRequestResult> {
  const prepared =
    "admittedLaunchId" in args
      ? prepareAdmittedLaunch(deps, args.admittedLaunchId)
      : prepareDirectLaunch(deps, args);
  if (prepared.existing !== null) {
    const existing = prepared.existing;
    const result = deps.db.transaction(
      (tx) => {
        requirePreparedLaunch(tx, prepared);
        bindAdmittedLaunch(deps, tx, prepared, existing);
        return rootLaunchResult(prepared.context, existing, true);
      },
      { behavior: "immediate" },
    );
    if (prepared.dispatchAllowed) wakeRootExecution(deps, result);
    return result;
  }
  try {
    await createThreadFromRequest(
      deps,
      {
        projectId: prepared.context.request.projectId,
        parentThreadId: prepared.context.request.originThreadId,
        parentNotifications: "off",
        environment: {
          type: "reuse",
          environmentId: prepared.origin.environment.id,
        },
        providerId: prepared.role.providerId,
        accountBindingId: prepared.role.accountBindingId,
        model: prepared.role.model,
        reasoningLevel: prepared.role.reasoningLevel,
        permissionMode: prepared.role.permissionMode,
        serviceTier: prepared.serviceTier,
        ...(prepared.clientLanguage === null
          ? {}
          : { clientLanguage: prepared.clientLanguage }),
        input: prepared.context.request.input,
        origin: null,
        startedOnBehalfOf: null,
      },
      {
        managedTask: {
          taskId: prepared.context.task.id,
          taskGeneration: prepared.context.task.generation,
          requestGeneration: prepared.context.request.generation,
          beforeCommit: (tx) => {
            const current = requirePreparedLaunch(tx, prepared);
            const origin = requireLaunchOrigin(deps, tx, current.request);
            requirePinnedOrigin(current, origin);
          },
        },
      },
    );
  } catch (error) {
    const replay = deps.db.transaction(
      (tx) => {
        const current = requirePreparedLaunch(tx, prepared);
        const origin = requireLaunchOrigin(deps, tx, current.request);
        requirePinnedOrigin(current, origin);
        const execution = getAgentTeamExecutionByTask(tx, current.task.id);
        if (execution === null) return null;
        bindAdmittedLaunch(deps, tx, prepared, execution);
        return rootLaunchResult(current, execution, true);
      },
      { behavior: "immediate" },
    );
    if (replay !== null) {
      wakeRootExecution(deps, replay);
      return replay;
    }
    throw error;
  }
  const result = deps.db.transaction(
    (tx) => {
      const current = requirePreparedLaunch(tx, prepared);
      const origin = requireLaunchOrigin(deps, tx, current.request);
      requirePinnedOrigin(current, origin);
      const execution = getAgentTeamExecutionByTask(tx, current.task.id);
      if (execution === null)
        throw new AgentTeamStateError(
          "conflict",
          "The accepted root execution was not committed",
        );
      bindAdmittedLaunch(deps, tx, prepared, execution);
      return rootLaunchResult(current, execution, false);
    },
    { behavior: "immediate" },
  );
  wakeRootExecution(deps, result);
  return result;
}

function closeUnavailableAdmittedLaunch(
  deps: LaunchDeps,
  launchId: string,
): boolean {
  return deps.db.transaction(
    (tx) => {
      const launch = getAgentTeamChatLaunch(tx, launchId);
      if (launch === null || launch.workClosedAt !== null) return false;
      const origin = getThread(tx, launch.originThreadId);
      if (
        origin !== null &&
        origin.deletedAt === null &&
        origin.archivedAt === null
      )
        return false;
      closeAgentTeamChatLaunchInTransaction(tx, {
        launchId,
        reason: "origin-unavailable",
        now: Date.now(),
      });
      projectAgentTeamChatLaunchStatus(tx, deps.hub, launchId);
      afterCommit(tx, () =>
        requestAgentTeamChatLaunchReconciliation(deps, launchId),
      );
      return true;
    },
    { behavior: "immediate" },
  );
}

export async function startAgentTeamRequest(
  deps: LaunchDeps,
  args: StartAgentTeamRequestArgs,
): Promise<StartAgentTeamRequestResult> {
  try {
    if (
      "admittedLaunchId" in args &&
      closeUnavailableAdmittedLaunch(deps, args.admittedLaunchId)
    )
      throw new AgentTeamStateError(
        "stopped",
        "The originating conversation is permanently unavailable",
      );
    return await launchAgentTeamRequest(deps, args);
  } catch (error) {
    if ("admittedLaunchId" in args)
      closeUnavailableAdmittedLaunch(deps, args.admittedLaunchId);
    throw error;
  }
}

export async function startAdmittedTeamChat(
  deps: LaunchDeps,
  launchId: string,
) {
  const launch = getAgentTeamChatLaunch(deps.db, launchId);
  const request = launch && getAgentTeamRequest(deps.db, launch.requestId);
  if (!request || !isAgentTeamControllerGraphDefinition(request.snapshot)) {
    await startAgentTeamRequest(deps, { admittedLaunchId: launchId });
    return;
  }
  if (closeUnavailableAdmittedLaunch(deps, launchId)) return;
  const member = deps.db
    .select({ intentId: agentTeamChatLaunchMembers.intentId })
    .from(agentTeamChatLaunchMembers)
    .where(eq(agentTeamChatLaunchMembers.launchId, launchId))
    .get();
  const intent = member && getAgentTeamChatIntent(deps.db, member.intentId);
  if (!intent || intent.routeHash !== launch.routeHash)
    throw new AgentTeamStateError("invalid", "Missing frozen controller route");
  const { compilerVersion } = getAgentTeamControllerGraphChatRoutePin(
    intent,
    intent.routeHash,
  );
  bootstrapAgentTeamControllerGraphChatLaunch(deps, {
    launchId,
    compilerVersion,
  });
}

export function agentTeamChatLaunchRecoverySweep(deps: LaunchDeps) {
  return defineItemSweep({
    name: "agent-team-chat-launch-recovery",
    concurrency: 2,
    list: ({ excludedKeys }) =>
      listAgentTeamChatLaunchesReady(deps.db, {
        limit: 128,
        excludeLaunchIds: [...excludedKeys],
      }),
    key: (launch) => launch.id,
    process: async (launch) => {
      if (closeUnavailableAdmittedLaunch(deps, launch.id)) return;
      try {
        await startAdmittedTeamChat(deps, launch.id);
      } catch (error) {
        if (
          error instanceof AgentTeamStateError &&
          error.code === "stopped" &&
          getAgentTeamChatLaunch(deps.db, launch.id)?.closeReason ===
            "origin-unavailable"
        )
          return;
        throw error;
      }
    },
  });
}
