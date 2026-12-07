import {
  getAgentTeamGraphScopeByRequest,
  hashAgentTeamGraphPayload,
  listAgentTeamGraphCapacityReservations,
} from "./agent-team-graph.js";
import { createHash } from "node:crypto";
import { nanoid } from "nanoid";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  notInArray,
  sql,
} from "drizzle-orm";
import {
  agentTeamChatInputBudgetError,
  isAgentTeamGraphDefinition,
  flattenPromptInputGroups,
  isQueuedMessageFailedState,
  promptInputSchema,
  queuedMessageWaitingOnSchema,
  serviceTierSchema,
} from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import {
  agentTeamChatIntents,
  agentTeamRequests,
  agentTeamChatLaunches,
  agentTeamChatLaunchMembers,
  agentTeamTasks,
  agentTeamTaskExecutions,
  agentTeamTaskResults,
  agentTeamManagedInputs,
  environments,
  hostDaemonSessions,
  queuedTaskRuns,
  queuedThreadMessages,
  threads,
  threadTurnRequests,
  threadRunStates,
} from "../schema.js";
import {
  AgentTeamStateError,
  getAgentTeamRequest,
  getAgentTeamTask,
  requireAgentTeamRoleAccountBinding,
  materializeFrozenAgentTeamChatRequestInTransaction,
  materializeFrozenAgentTeamControllerGraphChatRequestInTransaction,
  cancelAgentTeamTaskTreeInTransaction,
  executionWasNeverAdmitted,
  listReadyCancellationsForTasks,
} from "./agent-teams.js";
import {
  getAgentTeamChatIntent,
  hashAgentTeamChatInput,
  getAgentTeamControllerGraphChatRoutePin,
  type AgentTeamControllerGraphChatCompilerVersion,
} from "./agent-team-chat-intents.js";
import {
  refreshQueuedTaskDependencyWaitsInTransaction,
  releaseQueuedMessageClaimsAfterHooksInTransaction,
  selectQueuedThreadMessageGroupInTransaction,
} from "./queued-thread-messages.js";
import {
  firstUnmetQueuedTaskDependency,
  ensureQueuedTaskRunInTransaction,
  cancelQueuedTaskRunsInTransaction,
  getStoredTurnCompletionForProviderSession,
} from "./queued-task-runs.js";
import {
  appendStoredThreadEventInTransaction,
  getActiveStoredTurnId,
} from "./events.js";

export type AgentTeamChatLaunchRow = typeof agentTeamChatLaunches.$inferSelect;

export function getAgentTeamChatLaunch(db: DbQueryConnection, id: string) {
  return (
    db
      .select()
      .from(agentTeamChatLaunches)
      .where(eq(agentTeamChatLaunches.id, id))
      .get() ?? null
  );
}
export function getAgentTeamChatLaunchByRequest(
  db: DbQueryConnection,
  requestId: string,
) {
  return (
    db
      .select()
      .from(agentTeamChatLaunches)
      .where(eq(agentTeamChatLaunches.requestId, requestId))
      .get() ?? null
  );
}
export function getAgentTeamChatLaunchByRootTask(
  db: DbQueryConnection,
  rootTaskId: string,
) {
  return (
    db
      .select()
      .from(agentTeamChatLaunches)
      .where(eq(agentTeamChatLaunches.rootTaskId, rootTaskId))
      .get() ?? null
  );
}
export function getActiveAgentTeamChatLaunchForOrigin(
  db: DbQueryConnection,
  originThreadId: string,
) {
  return (
    db
      .select()
      .from(agentTeamChatLaunches)
      .where(
        and(
          eq(agentTeamChatLaunches.originThreadId, originThreadId),
          isNull(agentTeamChatLaunches.settledAt),
        ),
      )
      .get() ?? null
  );
}
function launchList(
  db: DbQueryConnection,
  args: { limit: number; excludeLaunchIds?: readonly string[] },
  phase: "launch_ready" | "settling",
) {
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 1000)
    throw new AgentTeamStateError("invalid", "Invalid launch page limit");
  return db
    .select()
    .from(agentTeamChatLaunches)
    .where(
      and(
        eq(agentTeamChatLaunches.phase, phase),
        ...(args.excludeLaunchIds?.length
          ? [notInArray(agentTeamChatLaunches.id, [...args.excludeLaunchIds])]
          : []),
      ),
    )
    .orderBy(
      asc(agentTeamChatLaunches.admittedAt),
      asc(agentTeamChatLaunches.id),
    )
    .limit(args.limit)
    .all();
}
export function listAgentTeamChatLaunchesReady(
  db: DbQueryConnection,
  args: { limit: number; excludeLaunchIds?: readonly string[] },
) {
  return launchList(db, args, "launch_ready");
}
export function listAgentTeamChatLaunchesNeedingSettlement(
  db: DbQueryConnection,
  args: { limit: number; excludeLaunchIds?: readonly string[] },
) {
  return launchList(db, args, "settling");
}

function requireLaunchCompilerPin(
  tx: DbQueryConnection,
  launch: AgentTeamChatLaunchRow,
  compilerVersion: AgentTeamControllerGraphChatCompilerVersion | null,
) {
  const request = getAgentTeamRequest(tx, launch.requestId);
  if (request === null)
    throw new AgentTeamStateError(
      "not_found",
      "Team chat request is unavailable",
    );
  if (compilerVersion === null) {
    if (isAgentTeamGraphDefinition(request.snapshot))
      throw new AgentTeamStateError(
        "invalid",
        "Graph execution cannot use the manual root launcher",
      );
    return null;
  }
  if (!isAgentTeamGraphDefinition(request.snapshot))
    throw new AgentTeamStateError("invalid", "Controller graph chat requires a graph request");
  const members = tx
    .select()
    .from(agentTeamChatLaunchMembers)
    .where(eq(agentTeamChatLaunchMembers.launchId, launch.id))
    .orderBy(asc(agentTeamChatLaunchMembers.ordinal))
    .all();
  if (members.length === 0)
    throw new AgentTeamStateError(
      "invalid",
      "Graph chat launch has no captured members",
    );
  const intents = [];
  let pin: ReturnType<typeof getAgentTeamControllerGraphChatRoutePin> | null =
    null;
  for (const member of members) {
    const intent = getAgentTeamChatIntent(tx, member.intentId);
    if (
      intent === null ||
      intent.routeHash !== launch.routeHash ||
      intent.originThreadId !== launch.originThreadId ||
      intent.projectId !== launch.projectId ||
      intent.queuedMessageId !== member.queuedMessageId
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph chat launch differs from its captured members",
      );
    intents.push(intent);
    pin = getAgentTeamControllerGraphChatRoutePin(intent, intent.routeHash);
    if (pin.compilerVersion !== compilerVersion)
      throw new AgentTeamStateError(
        "invalid",
        "The frozen controller graph chat compiler pin differs",
      );
  }
  if (
    request.sourceInput === null ||
    request.executionHash === null ||
    request.permissionCeiling === null ||
    intents.some((intent) => intent.executionInput === null) ||
    hashAgentTeamChatInput(
      flattenPromptInputGroups(intents.map((intent) => intent.sourceInput)),
    ) !== hashAgentTeamChatInput(request.sourceInput) ||
    hashAgentTeamChatInput(
      flattenPromptInputGroups(intents.map((intent) => intent.executionInput!)),
    ) !== request.executionHash ||
    hashAgentTeamChatInput(request.input) !== request.executionHash
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph chat request differs from its frozen source",
    );
  const lead = intents[0]!;
  const requestPin = getAgentTeamControllerGraphChatRoutePin(
    {
      ...lead,
      snapshot: request.snapshot,
      roleAccountBindings: request.roleAccountBindings ?? {},
      permissionCeiling: request.permissionCeiling,
    },
    launch.routeHash,
  );
  if (
    request.originThreadId !== launch.originThreadId ||
    request.originHostId !== launch.originHostId ||
    request.originEnvironmentId !== launch.originEnvironmentId ||
    requestPin.compilerVersion !== compilerVersion
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph chat request differs from its captured route",
    );
  for (const role of request.snapshot.roles)
    requireAgentTeamRoleAccountBinding(tx, { request, roleId: role.id });
  const task = getAgentTeamTask(tx, launch.rootTaskId);
  const role = request.snapshot.roles.find((role) => role.id === task?.roleId);
  if (task === null || role === undefined)
    throw new AgentTeamStateError(
      "conflict",
      "Graph chat root role is unavailable",
    );
  const scope = getAgentTeamGraphScopeByRequest(tx, {
    requestId: request.id,
    requestGeneration: launch.admissionRequestGeneration,
  });
  if (
    scope !== null &&
    (scope.graphVersion !== 2 ||
      ["cancel_pending", "closed"].includes(scope.phase) ||
      scope.compilerVersion !== compilerVersion ||
      scope.compiledPlanHash !== pin!.compiledPlanHash ||
      scope.definitionHash !== hashAgentTeamGraphPayload(request.snapshot) ||
      scope.graphHash !==
        hashAgentTeamGraphPayload(request.snapshot.execution) ||
      scope.ownerRoleHash !==
        hashAgentTeamGraphPayload({
          role,
          account: request.roleAccountBindings?.[role.id] ?? null,
          permissionCeiling: task.permissionCeiling,
        }) ||
      scope.ownerTaskId !== launch.rootTaskId ||
      scope.ownerGeneration !== launch.rootTaskGeneration ||
      scope.originHostId !== launch.originHostId ||
      scope.originEnvironmentId !== launch.originEnvironmentId)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Graph chat scope differs from its captured compiler pin",
    );
  return { pin: pin!, scope };
}

function requireAgentTeamChatLaunchForStartCore(
  tx: DbQueryConnection,
  launchId: string,
  compilerVersion: AgentTeamControllerGraphChatCompilerVersion | null,
) {
  const launch = getAgentTeamChatLaunch(tx, launchId);
  if (launch === null)
    throw new AgentTeamStateError("not_found", "Team chat launch not found");
  const request = getAgentTeamRequest(tx, launch.requestId);
  const task = getAgentTeamTask(tx, launch.rootTaskId);
  const origin = tx
    .select()
    .from(threads)
    .where(eq(threads.id, launch.originThreadId))
    .get();
  const placement = tx
    .select()
    .from(environments)
    .where(eq(environments.id, launch.originEnvironmentId))
    .get();
  if (
    launch.workClosedAt !== null ||
    !["launch_ready", "running"].includes(launch.phase) ||
    request === null ||
    task === null ||
    request.generation !== launch.admissionRequestGeneration ||
    task.generation !== launch.rootTaskGeneration ||
    task.requestId !== request.id ||
    task.parentTaskId !== null ||
    ["completed", "failed", "cancelled"].includes(request.status) ||
    ["completed", "failed", "cancelled"].includes(task.status)
  )
    throw new AgentTeamStateError("stopped", "Team chat launch is fenced");
  requireLaunchCompilerPin(tx, launch, compilerVersion);
  if (
    origin === undefined ||
    origin.deletedAt !== null ||
    origin.archivedAt !== null ||
    origin.environmentId !== launch.originEnvironmentId ||
    placement === undefined ||
    placement.hostId !== launch.originHostId ||
    placement.projectId !== launch.projectId ||
    placement.status !== "ready"
  )
    throw new AgentTeamStateError(
      "stopped",
      "Team chat launch placement is unavailable",
    );
  return { launch, request, task };
}
export function requireAgentTeamChatLaunchForStartInTransaction(
  tx: DbQueryConnection,
  launchId: string,
) {
  return requireAgentTeamChatLaunchForStartCore(tx, launchId, null);
}

export function requireAgentTeamControllerGraphChatLaunchForStartInTransaction(
  tx: DbQueryConnection,
  launchId: string,
  compilerVersion: AgentTeamControllerGraphChatCompilerVersion,
) {
  return requireAgentTeamChatLaunchForStartCore(tx, launchId, compilerVersion);
}

function recordAgentTeamChatLaunchRunningCore(
  tx: DbTransaction,
  args: { launchId: string; executionId: string; now: number },
  compilerVersion: AgentTeamControllerGraphChatCompilerVersion | null,
) {
  const context = requireAgentTeamChatLaunchForStartCore(
    tx,
    args.launchId,
    compilerVersion,
  );
  const execution = tx
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, args.executionId))
    .get();
  if (
    execution === undefined ||
    execution.taskId !== context.task.id ||
    execution.taskGeneration !== context.launch.rootTaskGeneration ||
    execution.requestGeneration !== context.launch.admissionRequestGeneration ||
    execution.stopRequestedAt !== null ||
    (context.launch.rootExecutionId !== null &&
      context.launch.rootExecutionId !== execution.id)
  )
    throw new AgentTeamStateError(
      "conflict",
      "Team chat execution does not match launch",
    );
  if (compilerVersion !== null) {
    const pinned = requireLaunchCompilerPin(
      tx,
      context.launch,
      compilerVersion,
    );
    if (
      pinned?.scope === null ||
      pinned === null ||
      pinned.scope.controlThreadId !== execution.threadId
    )
      throw new AgentTeamStateError(
        "conflict",
        "Graph chat execution is not its original controller",
      );
    requireAgentTeamRoleAccountBinding(tx, {
      request: context.request,
      roleId: context.task.roleId,
      threadId: execution.threadId,
    });
  }
  tx.update(agentTeamChatLaunches)
    .set({ phase: "running", rootExecutionId: execution.id })
    .where(eq(agentTeamChatLaunches.id, args.launchId))
    .run();
  return getAgentTeamChatLaunch(tx, args.launchId)!;
}

export function recordAgentTeamChatLaunchRunningInTransaction(
  tx: DbTransaction,
  args: { launchId: string; executionId: string; now: number },
) {
  return recordAgentTeamChatLaunchRunningCore(tx, args, null);
}

export function recordAgentTeamControllerGraphChatLaunchRunningInTransaction(
  tx: DbTransaction,
  args: {
    launchId: string;
    executionId: string;
    now: number;
    compilerVersion: AgentTeamControllerGraphChatCompilerVersion;
  },
) {
  return recordAgentTeamChatLaunchRunningCore(tx, args, args.compilerVersion);
}

function automaticTeamGroupEligible(
  tx: DbTransaction,
  originThreadId: string,
  rows: readonly import("./queued-thread-messages.js").QueuedThreadMessageRow[],
  now: number,
) {
  return rows.every((row) => {
    if (
      isQueuedMessageFailedState(row.state) &&
      (row.nextAttemptAt === null || row.nextAttemptAt > now)
    )
      return false;
    if (
      firstUnmetQueuedTaskDependency(tx, {
        threadId: originThreadId,
        dependencyIds: row.dependsOnQueuedMessageIds,
      }) !== null
    )
      return false;
    if (row.sendAt !== null && row.sendAt > now) return false;
    const waitingOn =
      row.waitingOn === null
        ? null
        : queuedMessageWaitingOnSchema.parse(JSON.parse(row.waitingOn));
    switch (waitingOn?.kind) {
      case undefined:
      case "plugin":
      case "team-busy":
      case "thread-busy":
      case "turn-starting":
      case "stopping":
      case "host-offline":
        return true;
      case "time":
        return row.sendAt !== null && row.sendAt <= now;
      case "dependency":
        return true;
      case "team-capacity":
        return row.recheckAt !== null && row.recheckAt <= now;
      default:
        return false;
    }
  });
}

function admitPreparedAgentTeamChatGroupCore(
  tx: DbTransaction,
  args: {
    originThreadId: string;
    claimed: readonly { id: string; claimToken: string }[];
    policy: "automatic" | "explicit-send";
    daemonSessionId: string;
    now: number;
  },
  compilerVersion: AgentTeamControllerGraphChatCompilerVersion | null,
) {
  if (
    args.claimed.length === 0 ||
    new Set(args.claimed.map((row) => row.id)).size !== args.claimed.length
  )
    return { kind: "invalid", code: "queue-changed" } as const;
  for (const claimed of args.claimed) {
    const row = tx
      .select()
      .from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, claimed.id))
      .get();
    if (row?.teamIntentId == null) continue;
    const intent = getAgentTeamChatIntent(tx, row.teamIntentId);
    if (intent === null) continue;
    if (compilerVersion === null) {
      if (isAgentTeamGraphDefinition(intent.snapshot))
        throw new AgentTeamStateError(
          "invalid",
          "Graph execution cannot use the manual root launcher",
        );
    } else if (
      getAgentTeamControllerGraphChatRoutePin(intent, intent.routeHash)
        .compilerVersion !== compilerVersion
    )
      throw new AgentTeamStateError(
        "invalid",
        "The frozen controller graph chat compiler pin differs",
      );
  }
  const members = tx
    .select()
    .from(agentTeamChatLaunchMembers)
    .where(
      inArray(
        agentTeamChatLaunchMembers.queuedMessageId,
        args.claimed.map((row) => row.id),
      ),
    )
    .all();
  if (members.length > 0) {
    const launchId = members[0]!.launchId;
    const complete = tx
      .select()
      .from(agentTeamChatLaunchMembers)
      .where(eq(agentTeamChatLaunchMembers.launchId, launchId))
      .orderBy(asc(agentTeamChatLaunchMembers.ordinal))
      .all();
    if (
      members.length !== args.claimed.length ||
      complete.length !== args.claimed.length ||
      !complete.every(
        (member, index) => member.queuedMessageId === args.claimed[index]?.id,
      )
    )
      throw new AgentTeamStateError(
        "conflict",
        "Team launch membership changed",
      );
    const launch = getAgentTeamChatLaunch(tx, launchId);
    if (launch === null || launch.originThreadId !== args.originThreadId)
      throw new AgentTeamStateError("not_found", "Team launch is unavailable");
    requireLaunchCompilerPin(tx, launch, compilerVersion);
    const request = getAgentTeamRequest(tx, launch.requestId);
    const task = getAgentTeamTask(tx, launch.rootTaskId);
    if (request === null || task === null)
      throw new AgentTeamStateError("not_found", "Team launch was purged");
    return {
      kind: "replayed",
      launch,
      request,
      task,
      intentIds: complete.map((member) => member.intentId),
    } as const;
  }
  if (
    !releaseQueuedMessageClaimsAfterHooksInTransaction(tx, {
      threadId: args.originThreadId,
      claimed: args.claimed,
      now: args.now,
    })
  )
    return { kind: "invalid", code: "queue-changed" } as const;
  if (getActiveAgentTeamChatLaunchForOrigin(tx, args.originThreadId) !== null)
    return { kind: "waiting", reason: "origin-team-active" } as const;
  const group = selectQueuedThreadMessageGroupInTransaction(tx, {
    threadId: args.originThreadId,
    ...(args.policy === "explicit-send" ? { id: args.claimed[0]!.id } : {}),
    policy:
      args.policy === "explicit-send"
        ? { kind: "explicit-send" }
        : {
            kind: "automatic",
            retryingFailure: true,
            isGroupEligible: (rows) =>
              automaticTeamGroupEligible(
                tx,
                args.originThreadId,
                rows,
                args.now,
              ),
          },
    includeDue: true,
    now: args.now,
  });
  if (
    group === null ||
    group.length !== args.claimed.length ||
    !group.every((row, i) => row.id === args.claimed[i]?.id)
  )
    return { kind: "waiting", reason: "queue-changed" } as const;
  const lead = group[0]!;
  if (
    group.some(
      (row) =>
        row.targetKind !== "team" ||
        row.teamIntentId === null ||
        row.routeHash !== lead.routeHash,
    )
  )
    return { kind: "invalid", code: "mixed-route" } as const;
  if (
    group.some(
      (row) =>
        firstUnmetQueuedTaskDependency(tx, {
          threadId: row.threadId,
          dependencyIds: row.dependsOnQueuedMessageIds,
        }) !== null,
    )
  )
    return { kind: "waiting", reason: "dependency" } as const;
  const intents = group.map((row) =>
    getAgentTeamChatIntent(tx, row.teamIntentId!),
  );
  for (const [index, intent] of intents.entries()) {
    const row = group[index]!;
    if (
      intent === null ||
      intent.state !== "accepted" ||
      intent.preparationState !== "prepared" ||
      intent.originThreadId !== args.originThreadId ||
      intent.queuedMessageId !== row.id ||
      intent.routeHash !== row.routeHash ||
      intent.executionInput === null ||
      hashAgentTeamChatInput(intent.sourceInput) !== intent.sourceHash ||
      hashAgentTeamChatInput(intent.executionInput) !== intent.executionHash ||
      hashAgentTeamChatInput(
        promptInputSchema.array().parse(JSON.parse(row.content)),
      ) !== intent.sourceHash
    )
      throw new AgentTeamStateError(
        "conflict",
        "Frozen team queue input changed",
      );
  }
  const first = intents[0]!;
  if (first === null)
    throw new AgentTeamStateError("invalid", "Missing team intent");
  const source = flattenPromptInputGroups(
    intents.map((intent) => intent!.sourceInput),
  );
  const execution = flattenPromptInputGroups(
    intents.map((intent) => intent!.executionInput!),
  );
  if (
    agentTeamChatInputBudgetError(source) !== null ||
    agentTeamChatInputBudgetError(execution) !== null
  )
    return { kind: "invalid", code: "aggregate-input-budget" } as const;
  const origin = tx
    .select()
    .from(threads)
    .where(eq(threads.id, args.originThreadId))
    .get();
  if (origin?.environmentId == null)
    return { kind: "waiting", reason: "placement" } as const;
  const nativeState = tx
    .select()
    .from(threadRunStates)
    .where(eq(threadRunStates.threadId, args.originThreadId))
    .get();
  if (
    (origin.status !== "idle" &&
      !(
        origin.executionKind === "team-origin" && origin.status === "pending"
      )) ||
    tx
      .select({ id: threadTurnRequests.requestId })
      .from(threadTurnRequests)
      .where(eq(threadTurnRequests.threadId, args.originThreadId))
      .limit(1)
      .get() !== undefined ||
    getActiveStoredTurnId(tx, args.originThreadId) !== null ||
    nativeState?.heldTurnId != null ||
    (nativeState?.stopRequestedAt != null && nativeState.stopAckedAt === null)
  )
    return { kind: "waiting", reason: "origin-native-active" } as const;
  const placement = tx
    .select()
    .from(environments)
    .where(eq(environments.id, origin.environmentId))
    .get();
  if (
    (first.originEnvironmentIntent.type === "reuse" &&
      first.originEnvironmentIntent.environmentId !== origin.environmentId) ||
    placement === undefined ||
    (first.originEnvironmentIntent.type === "provider" &&
      placement?.environmentProviderId !==
        first.originEnvironmentIntent.environmentProviderId) ||
    intents.some(
      (intent) =>
        intent?.originEnvironmentIntent.type === "provider" &&
        intent.resolvedOriginEnvironmentId !== origin.environmentId,
    ) ||
    placement.status !== "ready" ||
    placement.hostId !== first.originHostId ||
    placement.projectId !== first.projectId
  )
    return { kind: "waiting", reason: "placement" } as const;
  const session = tx
    .select({ id: hostDaemonSessions.id })
    .from(hostDaemonSessions)
    .where(
      and(
        eq(hostDaemonSessions.id, args.daemonSessionId),
        eq(hostDaemonSessions.hostId, first.originHostId),
        eq(hostDaemonSessions.status, "active"),
        isNull(hostDaemonSessions.closedAt),
        gt(hostDaemonSessions.leaseExpiresAt, args.now),
      ),
    )
    .get();
  if (session === undefined)
    return { kind: "waiting", reason: "host" } as const;
  const launchId = "team_launch_" + nanoid();
  const intentIds = intents.map((intent) => intent!.id);
  const materializeArgs = {
    launchId,
    intentIds,
    originEnvironmentId: origin.environmentId,
    now: args.now,
  };
  const { request, task } =
    compilerVersion === null
      ? materializeFrozenAgentTeamChatRequestInTransaction(tx, materializeArgs)
      : materializeFrozenAgentTeamControllerGraphChatRequestInTransaction(tx, {
          ...materializeArgs,
          compilerVersion,
        });
  const initialStatus: LaunchStatusPayload = {
    requestId: request.id,
    generation: request.generation,
    phase: "starting",
    rootTaskId: task.id,
    executionId: null,
    resultId: null,
    rawStatus: null,
    verdict: null,
  };
  const statusHash = launchStatusHash(initialStatus);
  const launch = tx
    .insert(agentTeamChatLaunches)
    .values({
      id: launchId,
      projectId: first.projectId,
      originThreadId: args.originThreadId,
      requestId: request.id,
      rootTaskId: task.id,
      admissionRequestGeneration: request.generation,
      rootTaskGeneration: task.generation,
      originEnvironmentId: origin.environmentId,
      originHostId: first.originHostId,
      routeHash: first.routeHash,
      entryServiceTier: serviceTierSchema.parse(lead.serviceTier),
      clientLanguage: lead.clientLanguage,
      phase: "launch_ready",
      admittedAt: args.now,
      statusRevision: 1,
      lastStatusHash: statusHash,
    })
    .returning()
    .get();
  for (const [ordinal, intent] of intents.entries()) {
    if (intent === null)
      throw new AgentTeamStateError("invalid", "Missing team intent");
    const row = group[ordinal]!;
    const sequence = appendStoredThreadEventInTransaction(tx, {
      threadId: args.originThreadId,
      type: "client/team/requested",
      scope: { kind: "thread" },
      data: {
        intentId: intent.id,
        clientMessageId: intent.clientMessageId,
        teamId: intent.teamId,
        teamRevision: intent.teamRevision,
        input: intent.sourceInput,
      },
    });
    appendStoredThreadEventInTransaction(tx, {
      threadId: args.originThreadId,
      type: "system/team/status",
      scope: { kind: "thread" },
      data: {
        intentId: intent.id,
        clientMessageId: intent.clientMessageId,
        ...initialStatus,
        revision: 1,
      },
    });
    tx.insert(agentTeamChatLaunchMembers)
      .values({
        launchId,
        ordinal,
        intentId: intent.id,
        queuedMessageId: row.id,
        originUserEventSequence: sequence,
      })
      .run();
    ensureQueuedTaskRunInTransaction(tx, row);
    const changed = tx
      .update(queuedTaskRuns)
      .set({ state: "running", teamLaunchId: launchId, updatedAt: args.now })
      .where(
        and(
          eq(queuedTaskRuns.queuedMessageId, row.id),
          eq(queuedTaskRuns.targetKind, "team"),
          eq(queuedTaskRuns.state, "queued"),
        ),
      )
      .returning({ id: queuedTaskRuns.queuedMessageId })
      .get();
    if (changed === undefined)
      throw new AgentTeamStateError(
        "conflict",
        "Team queue task is no longer queued",
      );
    tx.update(agentTeamChatIntents)
      .set({ state: "admitted", updatedAt: args.now })
      .where(eq(agentTeamChatIntents.id, intent.id))
      .run();
  }
  tx.delete(queuedThreadMessages)
    .where(
      inArray(
        queuedThreadMessages.id,
        group.map((row) => row.id),
      ),
    )
    .run();
  return { kind: "admitted", launch, request, task, intentIds } as const;
}

export function admitPreparedAgentTeamChatGroupInTransaction(
  tx: DbTransaction,
  args: Parameters<typeof admitPreparedAgentTeamChatGroupCore>[1],
) {
  return admitPreparedAgentTeamChatGroupCore(tx, args, null);
}

export function admitPreparedAgentTeamControllerGraphChatGroupInTransaction(
  tx: DbTransaction,
  args: Parameters<typeof admitPreparedAgentTeamChatGroupCore>[1] & {
    compilerVersion: AgentTeamControllerGraphChatCompilerVersion;
  },
) {
  return admitPreparedAgentTeamChatGroupCore(tx, args, args.compilerVersion);
}

export function closeAgentTeamChatLaunchInTransaction(
  tx: DbTransaction,
  args: {
    launchId: string;
    reason: NonNullable<AgentTeamChatLaunchRow["closeReason"]>;
    now: number;
  },
) {
  let launch = getAgentTeamChatLaunch(tx, args.launchId);
  if (launch === null) return null;
  if (launch.settledAt !== null) return { launch, pendingExecutionStopIds: [] };
  const request = getAgentTeamRequest(tx, launch.requestId);
  const root = getAgentTeamTask(tx, launch.rootTaskId);
  if (request === null || root === null)
    throw new AgentTeamStateError(
      "not_found",
      "Team launch ownership is missing",
    );
  if (
    args.reason === "root-report" &&
    tx
      .select({ id: agentTeamTaskResults.id })
      .from(agentTeamTaskResults)
      .where(
        and(
          eq(agentTeamTaskResults.taskId, root.id),
          eq(agentTeamTaskResults.taskGeneration, launch.rootTaskGeneration),
          eq(
            agentTeamTaskResults.requestGeneration,
            launch.admissionRequestGeneration,
          ),
        ),
      )
      .get() === undefined
  )
    throw new AgentTeamStateError(
      "conflict",
      "Team root report is unavailable",
    );
  if (launch.workClosedAt === null) {
    tx.update(agentTeamChatLaunches)
      .set({
        phase: "settling",
        workClosedAt: args.now,
        closeReason: args.reason,
      })
      .where(eq(agentTeamChatLaunches.id, launch.id))
      .run();
    launch = getAgentTeamChatLaunch(tx, launch.id)!;
  }
  if (launch.closeReason === "root-report") {
    const children = tx
      .select()
      .from(agentTeamTasks)
      .where(
        and(
          eq(agentTeamTasks.requestId, request.id),
          notInArray(agentTeamTasks.id, [root.id]),
          notInArray(agentTeamTasks.status, [
            "completed",
            "failed",
            "cancelled",
          ]),
        ),
      )
      .all();
    for (const child of children) {
      const current = getAgentTeamTask(tx, child.id);
      if (
        current !== null &&
        !["completed", "failed", "cancelled"].includes(current.status)
      )
        cancelAgentTeamTaskTreeInTransaction(tx, {
          taskId: current.id,
          expectedGeneration: current.generation,
        });
    }
  } else if (!["completed", "failed", "cancelled"].includes(root.status)) {
    cancelAgentTeamTaskTreeInTransaction(tx, {
      taskId: root.id,
      expectedGeneration: root.generation,
    });
  }
  const executions = tx
    .select({
      execution: agentTeamTaskExecutions,
      roleId: agentTeamTasks.roleId,
      providerSessionId: threads.providerSessionId,
    })
    .from(agentTeamTaskExecutions)
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId),
    )
    .leftJoin(threads, eq(threads.id, agentTeamTaskExecutions.threadId))
    .where(eq(agentTeamTasks.requestId, request.id))
    .all();
  for (const { execution, roleId, providerSessionId } of executions) {
    const role = request.snapshot.roles.find(
      (candidate) => candidate.id === roleId,
    );
    if (role === undefined)
      throw new AgentTeamStateError(
        "invalid",
        "Team execution role is unavailable",
      );
    if (execution.stopRequestedAt === null)
      tx.update(agentTeamTaskExecutions)
        .set({
          stopRequestedAt: args.now,
          stopProviderId: role.providerId,
          stopProviderSessionId: providerSessionId,
        })
        .where(
          and(
            eq(agentTeamTaskExecutions.id, execution.id),
            isNull(agentTeamTaskExecutions.stopRequestedAt),
          ),
        )
        .run();
    const queuedIds = tx
      .select({ id: agentTeamManagedInputs.queuedMessageId })
      .from(agentTeamManagedInputs)
      .where(eq(agentTeamManagedInputs.executionId, execution.id))
      .all()
      .map((row) => row.id);
    const cancelled = cancelQueuedTaskRunsInTransaction(tx, {
      threadId: execution.threadId,
      queuedMessageIds: queuedIds,
    });
    if (cancelled.length > 0)
      tx.delete(queuedThreadMessages)
        .where(
          and(
            eq(queuedThreadMessages.threadId, execution.threadId),
            inArray(queuedThreadMessages.id, cancelled),
          ),
        )
        .run();
  }
  const pendingExecutionStopIds = tx
    .select({ id: agentTeamTaskExecutions.id })
    .from(agentTeamTaskExecutions)
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId),
    )
    .where(
      and(
        eq(agentTeamTasks.requestId, request.id),
        isNull(agentTeamTaskExecutions.stopSettledAt),
      ),
    )
    .all()
    .map((row) => row.id);
  return { launch, pendingExecutionStopIds };
}

export function settleAgentTeamChatLaunchInTransaction(
  tx: DbTransaction,
  args: { launchId: string; now: number },
) {
  const launch = getAgentTeamChatLaunch(tx, args.launchId);
  if (launch === null) return null;
  if (launch.settledAt !== null)
    return {
      kind: "settled",
      created: false,
      originThreadId: launch.originThreadId,
      launch,
    } as const;
  if (launch.workClosedAt === null) return { kind: "waiting", launch } as const;
  const tasks = tx
    .select()
    .from(agentTeamTasks)
    .where(eq(agentTeamTasks.requestId, launch.requestId))
    .all();
  const cancellations = listReadyCancellationsForTasks(
    tx,
    tasks.map((task) => task.id),
    launch.admissionRequestGeneration,
  );
  for (const task of tasks) {
    const executions = tx
      .select()
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.taskId, task.id))
      .all();
    if (
      executions.length === 0 &&
      !cancellations.some(
        (receipt) =>
          receipt.taskId === task.id &&
          receipt.delivery.kind === "not-admitted",
      )
    )
      return { kind: "waiting", launch } as const;
    if (
      task.id !== launch.rootTaskId &&
      !["completed", "failed", "cancelled"].includes(task.status)
    )
      return { kind: "waiting", launch } as const;
    for (const execution of executions) {
      const stopped =
        execution.stopRequestedAt !== null &&
        execution.stopSettledAt !== null &&
        execution.stopSettledAt >= execution.stopRequestedAt &&
        execution.stopOutcome !== null &&
        execution.stopProviderId !== null;
      const neverAdmitted = executionWasNeverAdmitted(
        tx,
        execution,
        execution.taskGeneration,
        execution.requestGeneration,
      );
      if (!stopped && !neverAdmitted)
        return { kind: "waiting", launch } as const;
      if (
        tx
          .select({ id: threadTurnRequests.requestId })
          .from(threadTurnRequests)
          .where(eq(threadTurnRequests.threadId, execution.threadId))
          .limit(1)
          .get() !== undefined
      )
        return { kind: "waiting", launch } as const;
      const runState = tx
        .select()
        .from(threadRunStates)
        .where(eq(threadRunStates.threadId, execution.threadId))
        .get();
      if (runState?.heldTurnId != null)
        return { kind: "waiting", launch } as const;
      const inputRuns = tx
        .select({
          input: agentTeamManagedInputs,
          run: queuedTaskRuns,
          queue: queuedThreadMessages.id,
        })
        .from(agentTeamManagedInputs)
        .leftJoin(
          queuedTaskRuns,
          eq(
            queuedTaskRuns.queuedMessageId,
            agentTeamManagedInputs.queuedMessageId,
          ),
        )
        .leftJoin(
          queuedThreadMessages,
          eq(queuedThreadMessages.id, agentTeamManagedInputs.queuedMessageId),
        )
        .where(eq(agentTeamManagedInputs.executionId, execution.id))
        .all();
      if (inputRuns.length === 0) return { kind: "waiting", launch } as const;
      for (const { input, run, queue } of inputRuns) {
        if (
          queue !== null ||
          run === null ||
          run.threadId !== execution.threadId ||
          run.targetKind !== "provider" ||
          input.taskGeneration !== execution.taskGeneration ||
          input.requestGeneration !== execution.requestGeneration
        )
          return { kind: "waiting", launch } as const;
        if (
          run.requestId === null &&
          run.providerId === null &&
          run.providerSessionId === null &&
          run.turnId === null &&
          run.state === "cancelled"
        )
          continue;
        if (
          !["succeeded", "failed", "cancelled"].includes(run.state) ||
          run.requestId === null ||
          run.providerId === null
        )
          return { kind: "waiting", launch } as const;
        if (
          run.turnId !== null &&
          getStoredTurnCompletionForProviderSession(tx, {
            threadId: execution.threadId,
            turnId: run.turnId,
            source: {
              providerId: run.providerId,
              providerSessionId: run.providerSessionId,
            },
          }) === null
        )
          return { kind: "waiting", launch } as const;
        if (run.turnId === null && !stopped)
          return { kind: "waiting", launch } as const;
      }
    }
  }
  const result = tx
    .select()
    .from(agentTeamTaskResults)
    .where(
      and(
        eq(agentTeamTaskResults.taskId, launch.rootTaskId),
        eq(agentTeamTaskResults.taskGeneration, launch.rootTaskGeneration),
        eq(
          agentTeamTaskResults.requestGeneration,
          launch.admissionRequestGeneration,
        ),
      ),
    )
    .get();
  if (launch.closeReason === "root-report" && result === undefined)
    return { kind: "waiting", launch } as const;
  const state =
    result?.terminalState ??
    (launch.closeReason === "launch-failed" ? "failed" : "cancelled");
  tx.update(queuedTaskRuns)
    .set({
      state,
      teamResultId: result?.id ?? null,
      failureReason: state === "failed" ? "Team execution failed" : null,
      updatedAt: args.now,
    })
    .where(
      and(
        eq(queuedTaskRuns.targetKind, "team"),
        eq(queuedTaskRuns.teamLaunchId, launch.id),
        eq(queuedTaskRuns.state, "running"),
      ),
    )
    .run();
  refreshQueuedTaskDependencyWaitsInTransaction(tx, launch.originThreadId);
  const updated = tx
    .update(agentTeamChatLaunches)
    .set({
      phase: "settled",
      settledAt: args.now,
      settlementKind:
        result !== undefined
          ? "report"
          : state === "failed"
            ? "failed"
            : "cancelled",
    })
    .where(
      and(
        eq(agentTeamChatLaunches.id, launch.id),
        isNull(agentTeamChatLaunches.settledAt),
      ),
    )
    .returning()
    .get();
  return {
    kind: "settled",
    created: updated !== undefined,
    originThreadId: launch.originThreadId,
    launch: updated ?? launch,
  } as const;
}

type LaunchStatusPayload = Omit<
  import("@bb/domain").AgentTeamChatStatusEventData,
  "intentId" | "clientMessageId" | "revision"
>;

function launchStatusHash(data: LaunchStatusPayload): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        data.requestId,
        data.generation,
        data.phase,
        data.rootTaskId,
        data.executionId,
        data.resultId,
        data.rawStatus,
        data.verdict,
      ]),
    )
    .digest("hex");
}

export function projectAgentTeamChatLaunchStatusInTransaction(
  tx: DbTransaction,
  args: { launchId: string; now: number },
): {
  changed: boolean;
  originThreadId: string;
  lastSequence: number | null;
  eventTypes: "system/team/status"[];
} | null {
  const launch = getAgentTeamChatLaunch(tx, args.launchId);
  if (launch === null) return null;
  const rootExecution = tx
    .select()
    .from(agentTeamTaskExecutions)
    .where(
      and(
        eq(agentTeamTaskExecutions.taskId, launch.rootTaskId),
        eq(agentTeamTaskExecutions.taskGeneration, launch.rootTaskGeneration),
        eq(
          agentTeamTaskExecutions.requestGeneration,
          launch.admissionRequestGeneration,
        ),
      ),
    )
    .get();
  const result = tx
    .select()
    .from(agentTeamTaskResults)
    .where(
      and(
        eq(agentTeamTaskResults.taskId, launch.rootTaskId),
        eq(agentTeamTaskResults.taskGeneration, launch.rootTaskGeneration),
        eq(
          agentTeamTaskResults.requestGeneration,
          launch.admissionRequestGeneration,
        ),
      ),
    )
    .get();
  const executionId = rootExecution?.id ?? null;
  let phase: import("@bb/domain").AgentTeamChatPhase = "starting";
  if (result !== undefined) {
    if (executionId === null)
      throw new AgentTeamStateError(
        "conflict",
        "Team root report execution is unavailable",
      );
    phase = "report_received";
  } else if (launch.settledAt !== null) {
    phase = launch.settlementKind === "failed" ? "failed" : "cancelled";
  } else if (launch.workClosedAt !== null) {
    phase = "stopping";
  } else if (executionId !== null) {
    const running = tx
      .select({ run: queuedTaskRuns, accepted: threadTurnRequests.phase })
      .from(agentTeamManagedInputs)
      .innerJoin(
        agentTeamTaskExecutions,
        and(
          eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId),
          eq(
            agentTeamTaskExecutions.taskGeneration,
            agentTeamManagedInputs.taskGeneration,
          ),
          eq(
            agentTeamTaskExecutions.requestGeneration,
            agentTeamManagedInputs.requestGeneration,
          ),
        ),
      )
      .innerJoin(
        agentTeamTasks,
        and(
          eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId),
          eq(agentTeamTasks.generation, agentTeamTaskExecutions.taskGeneration),
        ),
      )
      .innerJoin(
        queuedTaskRuns,
        and(
          eq(
            queuedTaskRuns.queuedMessageId,
            agentTeamManagedInputs.queuedMessageId,
          ),
          eq(queuedTaskRuns.threadId, agentTeamTaskExecutions.threadId),
          eq(queuedTaskRuns.targetKind, "provider"),
          eq(queuedTaskRuns.state, "running"),
        ),
      )
      .leftJoin(
        threadTurnRequests,
        and(
          eq(threadTurnRequests.threadId, agentTeamTaskExecutions.threadId),
          eq(threadTurnRequests.requestId, queuedTaskRuns.requestId),
        ),
      )
      .where(eq(agentTeamTasks.requestId, launch.requestId))
      .all();
    phase = running.some(
      ({ run, accepted }) =>
        run.requestId !== null &&
        run.providerId !== null &&
        (run.turnId !== null || accepted === "accepted"),
    )
      ? "running"
      : running.some(({ run }) => run.requestId !== null)
        ? "starting"
        : "queued";
  }
  const data: LaunchStatusPayload = {
    requestId: launch.requestId,
    generation: launch.admissionRequestGeneration,
    phase,
    rootTaskId: launch.rootTaskId,
    executionId,
    resultId: result?.id ?? null,
    rawStatus:
      result === undefined
        ? null
        : result.terminalState === "cancelled"
          ? "interrupted"
          : result.terminalState,
    verdict:
      result === undefined
        ? null
        : result.verdict === "unverified"
          ? "pending"
          : result.verdict,
  };
  const hash = launchStatusHash(data);
  if (hash === launch.lastStatusHash)
    return {
      changed: false,
      originThreadId: launch.originThreadId,
      lastSequence: null,
      eventTypes: [],
    };
  const members = tx
    .select({
      intentId: agentTeamChatLaunchMembers.intentId,
      clientMessageId: agentTeamChatIntents.clientMessageId,
    })
    .from(agentTeamChatLaunchMembers)
    .innerJoin(
      agentTeamChatIntents,
      eq(agentTeamChatIntents.id, agentTeamChatLaunchMembers.intentId),
    )
    .where(eq(agentTeamChatLaunchMembers.launchId, launch.id))
    .orderBy(asc(agentTeamChatLaunchMembers.ordinal))
    .all();
  if (members.length === 0)
    throw new AgentTeamStateError(
      "conflict",
      "Team launch has no durable members",
    );
  const revision = launch.statusRevision + 1;
  let lastSequence: number | null = null;
  for (const member of members)
    lastSequence = appendStoredThreadEventInTransaction(tx, {
      threadId: launch.originThreadId,
      scope: { kind: "thread" },
      type: "system/team/status",
      data: { ...member, ...data, revision },
    });
  tx.update(agentTeamChatLaunches)
    .set({ statusRevision: revision, lastStatusHash: hash })
    .where(eq(agentTeamChatLaunches.id, launch.id))
    .run();
  return {
    changed: true,
    originThreadId: launch.originThreadId,
    lastSequence,
    eventTypes: ["system/team/status"],
  };
}

export function listAgentTeamChatCapacityReservations(
  db: DbQueryConnection,
): { id: string; hostId: string }[] {
  const manual = db
    .select({
      id: sql<string>`coalesce(${agentTeamTaskExecutions.threadId}, ${agentTeamChatLaunches.originThreadId})`,
      hostId: agentTeamChatLaunches.originHostId,
    })
    .from(agentTeamChatLaunches)
    .innerJoin(
      agentTeamRequests,
      eq(agentTeamRequests.id, agentTeamChatLaunches.requestId),
    )
    .leftJoin(
      agentTeamTaskExecutions,
      and(
        eq(agentTeamTaskExecutions.taskId, agentTeamChatLaunches.rootTaskId),
        eq(
          agentTeamTaskExecutions.taskGeneration,
          agentTeamChatLaunches.rootTaskGeneration,
        ),
        eq(
          agentTeamTaskExecutions.requestGeneration,
          agentTeamChatLaunches.admissionRequestGeneration,
        ),
      ),
    )
    .where(
      and(
        isNull(agentTeamChatLaunches.settledAt),
        sql`json_extract(${agentTeamRequests.snapshot}, '$.execution.mode') IS NOT 'graph-v1'`,
      ),
    )
    .orderBy(asc(agentTeamChatLaunches.originThreadId))
    .all();
  return [
    ...new Map(
      [...manual, ...listAgentTeamGraphCapacityReservations(db)].map((row) => [
        row.id,
        row,
      ]),
    ).values(),
  ];
}
