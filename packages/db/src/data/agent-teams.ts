import { freezeAgentTeamWorkspaces, requireAgentTeamWorkspace, agentTeamWorkspaceCapacityWait } from "./agent-team-workspaces.js";
import {
  assertAgentTeamControllerManagedInputInTransaction,
  assertAgentTeamControllerVerificationAuthority,
  recordAgentTeamControllerVerificationInTransaction,
  closeAgentTeamControllerFinalResultInTransaction,
  getAgentTeamGraphInputDisposition,
  getAgentTeamControllerStageConcurrencyLimit,
  settleAgentTeamControllerStageTransportInTransaction,
  bindAgentTeamControllerStageContinuationInTransaction,
  requireAgentTeamControllerStageTaskContext,
  requireAgentTeamControllerManagedInputChain,
  assertAgentTeamControllerYieldChildrenQuiescent,
} from "./agent-team-controller-graph.js";
import { fenceCancelledAgentTeamGraphScopeInTransaction } from "./agent-team-graph.js";
import { assertThreadIsNotAgentTeamGraphControl } from "./agent-team-graph.js";
import {
  getAgentTeamChatIntent,
  getAgentTeamControllerGraphChatRoutePin,
  type AgentTeamControllerGraphChatCompilerVersion,
} from "./agent-team-chat-intents.js";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { nanoid } from "nanoid";
import {
  and,
  count,
  desc,
  exists,
  gt,
  eq,
  inArray,
  isNull,
  notInArray,
  isNotNull,
  or,
  sql,
} from "drizzle-orm";
import {
  agentTeamDefinitionSchema,
  isAgentTeamGraphDefinition,
  isAgentTeamControllerGraphDefinition,
  assertAgentTeamDelegation,
  buildAgentTeamRoleInstructions,
  buildAgentTeamControllerStageInstructions,
  buildAgentTeamControllerReworkStageInstructions,
  buildAgentTeamControllerCyclesStageInstructions,
  buildAgentTeamControllerFanoutStageInstructions,
  buildAgentTeamControllerRegionsStageInstructions,
  permissionModeRank,
  promptInputSchema,
  providerAccountBindingSnapshotSchema,
  agentTeamChatInputBudgetError,
  flattenPromptInputGroups,
  type AgentTeamDefinition,
  type PermissionMode,
  type PromptInput,
  type ProviderSessionSource,
  type ClientTurnRequestId,
} from "@bb/domain";
import {
  rootConnectionOf,
  type DbConnection,
  type DbQueryConnection,
  type DbTransaction,
} from "../connection.js";
import { getThread } from "./threads.js";
import {
  assertProviderAccountBindingCurrent,
  bindThreadProviderAccountInTransaction,
  getThreadProviderAccountBinding,
  ProviderAccountBindingStateError,
  resolveAgentTeamRoleAccountBindings,
} from "./provider-account-bindings.js";
import { createQueuedThreadMessageInTransaction } from "./queued-thread-messages.js";
import { cancelQueuedTaskRunsInTransaction } from "./queued-task-runs.js";
import {
  agentTeamGraphScopes,
  agentTeamGraphDecisions,
  agentTeamChatLaunches,
  agentTeams,
  projectAgentTeamBindings,
  agentTeamRequests,
  agentTeamTasks,
  agentTeamTaskExecutions,
  agentTeamManagedInputs,
  agentTeamTaskResults,
  agentTeamTaskCancellations,
  events,
  environments,
  projects,
  threads,
  queuedTaskRuns,
  queuedThreadMessages,
} from "../schema.js";

export class AgentTeamStateError extends Error {
  constructor(
    public readonly code:
      | "not_found"
      | "conflict"
      | "invalid"
      | "stopped"
      | "limit",
    message: string,
  ) {
    super(message);
    this.name = "AgentTeamStateError";
  }
}

function requireToken(value: string): void {
  if (value.length < 1 || value.length > 128 || value.trim() !== value) {
    throw new AgentTeamStateError("invalid", "Invalid team operation identity");
  }
}

export function getAgentTeam(db: DbQueryConnection, id: string) {
  const row = db.select().from(agentTeams).where(eq(agentTeams.id, id)).get();
  return row
    ? { ...row, definition: agentTeamDefinitionSchema.parse(row.definition) }
    : null;
}

export function getAgentTeamRequest(db: DbQueryConnection, id: string) {
  const row = db
    .select()
    .from(agentTeamRequests)
    .where(eq(agentTeamRequests.id, id))
    .get();
  if (row !== undefined && row.executionHash !== null) {
    const execution = row.input.map((item) => promptInputSchema.parse(item));
    if (row.sourceInput === null || inputHash(execution) !== row.executionHash)
      throw new AgentTeamStateError(
        "invalid",
        "The frozen team input is inconsistent",
      );
  }
  return row
    ? {
        ...row,
        snapshot: agentTeamDefinitionSchema.parse(row.snapshot),
        sourceInput:
          row.sourceInput === null
            ? null
            : row.sourceInput.map((item) => promptInputSchema.parse(item)),
        roleAccountBindings:
          row.roleAccountBindings === null
            ? null
            : parseRoleAccountBindings(row.roleAccountBindings),
      }
    : null;
}

function inputHash(input: readonly PromptInput[]) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export function getAgentTeamRequestByOriginKey(
  db: DbQueryConnection,
  args: { originThreadId: string; idempotencyKey: string },
) {
  const row = db
    .select({ id: agentTeamRequests.id })
    .from(agentTeamRequests)
    .where(
      and(
        eq(agentTeamRequests.originThreadId, args.originThreadId),
        eq(agentTeamRequests.idempotencyKey, args.idempotencyKey),
      ),
    )
    .get();
  return row === undefined ? null : getAgentTeamRequest(db, row.id);
}

function parseRoleAccountBindings(value: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(value).map(
      ([roleId, snapshot]) =>
        [roleId, providerAccountBindingSnapshotSchema.parse(snapshot)] as const,
    ),
  );
}

export function requireAgentTeamRoleAccountBinding(
  db: DbQueryConnection,
  args: {
    request: NonNullable<ReturnType<typeof getAgentTeamRequest>>;
    roleId: string;
    threadId?: string;
  },
) {
  const role = args.request.snapshot.roles.find(
    (candidate) => candidate.id === args.roleId,
  );
  if (!role)
    throw new AgentTeamStateError("invalid", "Accepted role is unavailable");
  const bindings = args.request.roleAccountBindings;
  const snapshot =
    bindings !== null && Object.hasOwn(bindings, role.id)
      ? bindings[role.id]
      : undefined;
  if (
    (role.accountBindingId === null && snapshot !== undefined) ||
    (role.accountBindingId !== null &&
      (snapshot === undefined ||
        snapshot.bindingId !== role.accountBindingId ||
        snapshot.providerId !== role.providerId ||
        snapshot.hostId !== args.request.originHostId))
  )
    throw new AgentTeamStateError(
      "stopped",
      "The accepted role account binding is unavailable",
    );
  const expected = snapshot ?? null;
  try {
    if (expected !== null) assertProviderAccountBindingCurrent(db, expected);
    if (
      args.threadId !== undefined &&
      !isDeepStrictEqual(
        getThreadProviderAccountBinding(db, args.threadId),
        expected,
      )
    )
      throw new AgentTeamStateError(
        "stopped",
        "The execution account binding differs from the accepted role",
      );
  } catch (error) {
    if (error instanceof ProviderAccountBindingStateError)
      throw new AgentTeamStateError(
        "stopped",
        "The accepted account binding is no longer available",
      );
    throw error;
  }
  return expected;
}

export function getAgentTeamTask(db: DbQueryConnection, id: string) {
  return (
    db.select().from(agentTeamTasks).where(eq(agentTeamTasks.id, id)).get() ??
    null
  );
}

export function saveAgentTeamDefinition(
  db: DbConnection,
  args: {
    definition: AgentTeamDefinition;
    expectedRevision: number | null;
  },
) {
  const definition = agentTeamDefinitionSchema.parse(args.definition);
  return db.transaction(
    (tx) => {
      const project = tx
        .select()
        .from(projects)
        .where(
          and(
            eq(projects.id, definition.projectId),
            isNull(projects.deletedAt),
          ),
        )
        .get();
      if (!project)
        throw new AgentTeamStateError("not_found", "Project not found");
      const previous = getAgentTeam(tx, definition.id);
      if (previous === null) {
        if (args.expectedRevision !== null || definition.revision !== 1) {
          throw new AgentTeamStateError("conflict", "Team revision changed");
        }
        const now = Date.now();
        tx.insert(agentTeams)
          .values({
            id: definition.id,
            projectId: definition.projectId,
            name: definition.name,
            revision: 1,
            definition,
            archivedAt: null,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      } else {
        if (
          previous.archivedAt !== null ||
          previous.projectId !== definition.projectId ||
          previous.revision !== args.expectedRevision ||
          definition.revision !== previous.revision + 1
        ) {
          throw new AgentTeamStateError("conflict", "Team revision changed");
        }
        tx.update(agentTeams)
          .set({
            name: definition.name,
            revision: definition.revision,
            definition,
            updatedAt: Date.now(),
          })
          .where(
            and(
              eq(agentTeams.id, definition.id),
              eq(agentTeams.revision, previous.revision),
            ),
          )
          .run();
      }
      return getAgentTeam(tx, definition.id)!;
    },
    { behavior: "immediate" },
  );
}

export function setProjectAgentTeam(
  db: DbConnection,
  args: {
    projectId: string;
    teamId: string | null;
    expectedRevision: number | null;
  },
) {
  return db.transaction(
    (tx) => {
      const project = tx
        .select()
        .from(projects)
        .where(and(eq(projects.id, args.projectId), isNull(projects.deletedAt)))
        .get();
      if (!project)
        throw new AgentTeamStateError("not_found", "Project not found");
      const team = args.teamId === null ? null : getAgentTeam(tx, args.teamId);
      if (
        args.teamId !== null &&
        (!team || team.projectId !== args.projectId || team.archivedAt !== null)
      ) {
        throw new AgentTeamStateError(
          "invalid",
          "The team is not available in this project",
        );
      }
      const previous = tx
        .select()
        .from(projectAgentTeamBindings)
        .where(eq(projectAgentTeamBindings.projectId, args.projectId))
        .get();
      if ((previous?.revision ?? null) !== args.expectedRevision) {
        throw new AgentTeamStateError(
          "conflict",
          "Project team binding changed",
        );
      }
      const value = {
        projectId: args.projectId,
        teamId: args.teamId,
        revision: (previous?.revision ?? 0) + 1,
        updatedAt: Date.now(),
      };
      tx.insert(projectAgentTeamBindings)
        .values(value)
        .onConflictDoUpdate({
          target: projectAgentTeamBindings.projectId,
          set: value,
        })
        .run();
      return value;
    },
    { behavior: "immediate" },
  );
}

function assertManualAgentTeamExecution(definition: AgentTeamDefinition): void {
  if (isAgentTeamGraphDefinition(definition))
    throw new AgentTeamStateError(
      "invalid",
      "Graph execution requires its persisted graph decision",
    );
}

export function acceptAgentTeamRequestInTransaction(
  tx: DbTransaction,
  args: {
    projectId: string;
    originThreadId: string;
    originRequestId: string;
    idempotencyKey: string;
    input: PromptInput[];
    executionInput?: PromptInput[];
    permissionCeiling: PermissionMode;
  },
) {
  requireToken(args.originRequestId);
  requireToken(args.idempotencyKey);
  const input = args.input.map((item) => promptInputSchema.parse(item));
  const executionInput = args.executionInput?.map((item) =>
    promptInputSchema.parse(item),
  );
  if (input.length === 0)
    throw new AgentTeamStateError("invalid", "A team request needs input");
  const origin = tx
    .select()
    .from(threads)
    .innerJoin(projects, eq(projects.id, threads.projectId))
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        eq(threads.id, args.originThreadId),
        eq(threads.projectId, args.projectId),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
        isNull(projects.deletedAt),
      ),
    )
    .get();
  if (!origin)
    throw new AgentTeamStateError("not_found", "Origin conversation not found");
  const originEnvironmentId = origin.environments?.id ?? null;
  const originHostId = origin.environments?.hostId ?? null;
  const payloadHash = createHash("sha256")
    .update(
      JSON.stringify([
        args.projectId,
        args.originThreadId,
        input,
        args.permissionCeiling,
      ]),
    )
    .digest("hex");
  const previous = tx
    .select()
    .from(agentTeamRequests)
    .where(
      and(
        eq(agentTeamRequests.originThreadId, args.originThreadId),
        or(
          eq(agentTeamRequests.idempotencyKey, args.idempotencyKey),
          eq(agentTeamRequests.originRequestId, args.originRequestId),
        ),
      ),
    )
    .all();
  if (previous.length > 0) {
    if (
      previous.length !== 1 ||
      previous[0]!.payloadHash !== payloadHash ||
      previous[0]!.idempotencyKey !== args.idempotencyKey ||
      previous[0]!.originRequestId !== args.originRequestId
    ) {
      throw new AgentTeamStateError(
        "conflict",
        "The team request identity has already been used",
      );
    }
    const request = getAgentTeamRequest(tx, previous[0]!.id)!;
    if (
      executionInput !== undefined &&
      (request.executionHash === null ||
        request.executionHash !== inputHash(executionInput))
    )
      throw new AgentTeamStateError(
        "conflict",
        "The accepted execution input cannot be replaced",
      );
    if (
      request.originEnvironmentId !== null &&
      (request.originEnvironmentId !== originEnvironmentId ||
        request.originHostId !== originHostId)
    )
      throw new AgentTeamStateError(
        "conflict",
        "The accepted team request origin placement has changed",
      );
    const task = tx
      .select()
      .from(agentTeamTasks)
      .where(
        and(
          eq(agentTeamTasks.requestId, request.id),
          isNull(agentTeamTasks.parentTaskId),
        ),
      )
      .get();
    if (!task)
      throw new AgentTeamStateError("conflict", "The root task is missing");
    return { request, task, created: false };
  }
  if (
    agentTeamChatInputBudgetError(input) !== null ||
    (executionInput !== undefined &&
      agentTeamChatInputBudgetError(executionInput) !== null)
  )
    throw new AgentTeamStateError(
      "invalid",
      "The team input exceeds the supported input budget",
    );
  const binding = tx
    .select()
    .from(projectAgentTeamBindings)
    .where(eq(projectAgentTeamBindings.projectId, args.projectId))
    .get();
  const team =
    binding?.teamId == null ? null : getAgentTeam(tx, binding.teamId);
  if (!team || team.projectId !== args.projectId || team.archivedAt !== null) {
    throw new AgentTeamStateError(
      "not_found",
      "No team is attached to this project",
    );
  }
  const snapshot = team.definition;
  let roleAccountBindings;
  try {
    roleAccountBindings = resolveAgentTeamRoleAccountBindings(tx, {
      definition: snapshot,
      hostId: originHostId,
    });
  } catch (error) {
    if (error instanceof ProviderAccountBindingStateError)
      throw new AgentTeamStateError(
        error.code,
        "A selected role account is unavailable for the originating host",
      );
    throw error;
  }
  const entry = snapshot.roles.find(
    (role) => role.id === snapshot.entryRoleId,
  )!;
  if (
    permissionModeRank(entry.permissionMode) >
    permissionModeRank(args.permissionCeiling)
  ) {
    throw new AgentTeamStateError(
      "invalid",
      "The entry role exceeds the request permission ceiling",
    );
  }
  buildAgentTeamRoleInstructions({
    definition: snapshot,
    roleId: entry.id,
    ancestorRoleIds: [],
  });
  return insertAgentTeamRequestAndRootInTransaction(tx, {
    ...args,
    input,
    executionInput: executionInput ?? null,
    originEnvironmentId,
    originHostId,
    teamId: team.id,
    snapshot,
    roleAccountBindings,
    payloadHash,
    now: Date.now(),
  });
}

export function insertAgentTeamRequestAndRootInTransaction(
  tx: DbTransaction,
  args: {
    projectId: string;
    originThreadId: string;
    originRequestId: string;
    idempotencyKey: string;
    input: PromptInput[];
    executionInput: PromptInput[] | null;
    permissionCeiling: PermissionMode;
    originEnvironmentId: string | null;
    originHostId: string | null;
    teamId: string;
    snapshot: AgentTeamDefinition;
    roleAccountBindings: Record<
      string,
      import("@bb/domain").ProviderAccountBindingSnapshot
    >;
    payloadHash: string;
    now: number;
  },
) {
  const {
    input,
    executionInput,
    snapshot,
    roleAccountBindings,
    originEnvironmentId,
    originHostId,
    payloadHash,
    now,
  } = args;
  const entry = snapshot.roles.find((role) => role.id === snapshot.entryRoleId);
  if (entry === undefined)
    throw new AgentTeamStateError("invalid", "Root role is unavailable");
  const requestId = "team_request_" + nanoid();
  tx.insert(agentTeamRequests)
    .values({
      id: requestId,
      projectId: args.projectId,
      teamId: args.teamId,
      originThreadId: args.originThreadId,
      originEnvironmentId,
      originHostId,
      workspaceSnapshot: freezeAgentTeamWorkspaces(tx, { snapshot, originEnvironmentId, originHostId, projectId: args.projectId }),
      originRequestId: args.originRequestId,
      idempotencyKey: args.idempotencyKey,
      input: executionInput ?? input,
      sourceInput: executionInput === null ? null : input,
      executionHash: executionInput === null ? null : inputHash(executionInput),
      payloadHash,
      permissionCeiling: args.permissionCeiling,
      snapshot,
      roleAccountBindings,
      status: "accepted",
      generation: 0,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const task = tx
    .insert(agentTeamTasks)
    .values({
      id: "team_task_" + nanoid(),
      requestId,
      parentTaskId: null,
      roleId: entry.id,
      delegationKey: "root",
      prompt: input
        .filter((item) => item.type === "text")
        .map((item) => item.text)
        .join("\n"),
      depth: 0,
      permissionCeiling: entry.permissionMode,
      status: "accepted",
      generation: 0,
      result: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  return { request: getAgentTeamRequest(tx, requestId)!, task, created: true };
}

export function assertAgentTeamRequestAcceptsWork(
  db: DbQueryConnection,
  requestId: string,
): void {
  const launch = db
    .select()
    .from(agentTeamChatLaunches)
    .where(eq(agentTeamChatLaunches.requestId, requestId))
    .get();
  if (launch !== undefined && launch.workClosedAt !== null)
    throw new AgentTeamStateError(
      "stopped",
      "The team chat launch no longer accepts work",
    );
}

function materializeFrozenAgentTeamChatRequestCore(
  tx: DbTransaction,
  args: {
    launchId: string;
    intentIds: readonly string[];
    originEnvironmentId: string;
    now: number;
  },
  compilerVersion: AgentTeamControllerGraphChatCompilerVersion | null,
) {
  if (
    args.intentIds.length === 0 ||
    new Set(args.intentIds).size !== args.intentIds.length
  )
    throw new AgentTeamStateError(
      "invalid",
      "Invalid frozen team intent group",
    );
  const intents = args.intentIds.map((id) => getAgentTeamChatIntent(tx, id));
  const lead = intents[0];
  if (
    lead == null ||
    intents.some(
      (intent) =>
        intent === null ||
        intent.state !== "accepted" ||
        intent.preparationState !== "prepared" ||
        intent.routeHash !== lead.routeHash ||
        intent.originThreadId !== lead.originThreadId ||
        intent.executionInput === null,
    )
  )
    throw new AgentTeamStateError(
      "conflict",
      "Frozen team intents are unavailable",
    );
  if (compilerVersion === null) assertManualAgentTeamExecution(lead.snapshot);
  else
    for (const intent of intents) {
      if (
        intent === null ||
        getAgentTeamControllerGraphChatRoutePin(intent, intent.routeHash)
          .compilerVersion !== compilerVersion
      )
        throw new AgentTeamStateError(
          "invalid",
          "The frozen controller graph chat compiler pin differs",
        );
    }
  const source: PromptInput[][] = [];
  const execution: PromptInput[][] = [];
  for (const intent of intents) {
    if (intent === null || intent.executionInput === null)
      throw new AgentTeamStateError("invalid", "Frozen input missing");
    source.push(intent.sourceInput);
    execution.push(intent.executionInput);
  }
  const input = flattenPromptInputGroups(source);
  const executionInput = flattenPromptInputGroups(execution);
  if (
    agentTeamChatInputBudgetError(input) !== null ||
    agentTeamChatInputBudgetError(executionInput) !== null
  )
    throw new AgentTeamStateError(
      "limit",
      "The aggregated team input exceeds its budget",
    );
  if (
    intents.some(
      (intent) =>
        intent?.originEnvironmentIntent.type === "provider" &&
        intent.resolvedOriginEnvironmentId !== args.originEnvironmentId,
    )
  )
    throw new AgentTeamStateError(
      "stopped",
      "The provider environment is not durably bound to every team intent",
    );
  const origin = getThread(tx, lead.originThreadId);
  if (
    origin === null ||
    origin.environmentId !== args.originEnvironmentId ||
    (lead.originEnvironmentIntent.type === "reuse" &&
      lead.originEnvironmentIntent.environmentId !==
        args.originEnvironmentId) ||
    origin.deletedAt !== null ||
    origin.archivedAt !== null
  )
    throw new AgentTeamStateError(
      "stopped",
      "The frozen team origin is unavailable",
    );
  const environment = tx
    .select()
    .from(environments)
    .where(eq(environments.id, args.originEnvironmentId))
    .get();
  if (
    environment === undefined ||
    environment.hostId !== lead.originHostId ||
    environment.projectId !== lead.projectId ||
    (lead.originEnvironmentIntent.type === "provider" &&
      environment.environmentProviderId !==
        lead.originEnvironmentIntent.environmentProviderId) ||
    environment.status !== "ready"
  )
    throw new AgentTeamStateError(
      "stopped",
      "The frozen team placement is unavailable",
    );
  for (const role of lead.snapshot.roles) {
    const binding = lead.roleAccountBindings[role.id];
    if (binding !== undefined) assertProviderAccountBindingCurrent(tx, binding);
  }
  const payloadHash = createHash("sha256")
    .update(
      JSON.stringify([
        lead.projectId,
        lead.originThreadId,
        input,
        lead.permissionCeiling,
      ]),
    )
    .digest("hex");
  return insertAgentTeamRequestAndRootInTransaction(tx, {
    projectId: lead.projectId,
    originThreadId: lead.originThreadId,
    originRequestId: "chat-launch:" + args.launchId,
    idempotencyKey: "chat-launch:" + args.launchId,
    input,
    executionInput,
    permissionCeiling: lead.permissionCeiling,
    originEnvironmentId: args.originEnvironmentId,
    originHostId: lead.originHostId,
    teamId: lead.teamId,
    snapshot: lead.snapshot,
    roleAccountBindings: lead.roleAccountBindings,
    payloadHash,
    now: args.now,
  });
}

export function materializeFrozenAgentTeamChatRequestInTransaction(
  tx: DbTransaction,
  args: Parameters<typeof materializeFrozenAgentTeamChatRequestCore>[1],
) {
  return materializeFrozenAgentTeamChatRequestCore(tx, args, null);
}

export function materializeFrozenAgentTeamControllerGraphChatRequestInTransaction(
  tx: DbTransaction,
  args: Parameters<typeof materializeFrozenAgentTeamChatRequestCore>[1] & {
    compilerVersion: AgentTeamControllerGraphChatCompilerVersion;
  },
) {
  return materializeFrozenAgentTeamChatRequestCore(
    tx,
    args,
    args.compilerVersion,
  );
}

function requireLiveAgentTeamTask(
  tx: DbQueryConnection,
  args: {
    taskId: string;
    taskGeneration: number;
    requestGeneration: number;
  },
) {
  const task = getAgentTeamTask(tx, args.taskId);
  const request = task ? getAgentTeamRequest(tx, task.requestId) : null;
  if (!task || !request)
    throw new AgentTeamStateError("not_found", "Team task not found");
  if (
    task.generation !== args.taskGeneration ||
    request.generation !== args.requestGeneration ||
    ["completed", "failed", "cancelled"].includes(task.status) ||
    ["completed", "failed", "cancelled"].includes(request.status)
  ) {
    throw new AgentTeamStateError(
      "stopped",
      "Team task is no longer available for execution",
    );
  }
  const ancestors = [];
  let parentId = task.parentTaskId;
  while (parentId !== null) {
    const parent = getAgentTeamTask(tx, parentId);
    if (
      !parent ||
      parent.requestId !== request.id ||
      ancestors.length >= request.snapshot.limits.maxDepth ||
      ["completed", "failed", "cancelled"].includes(parent.status)
    ) {
      throw new AgentTeamStateError(
        "stopped",
        "The parent task is no longer available",
      );
    }
    ancestors.unshift(parent.roleId);
    parentId = parent.parentTaskId;
  }
  return { request, task, ancestorRoleIds: ancestors };
}

export function requireAgentTeamTaskExecutionContext(
  db: DbQueryConnection,
  args: {
    taskId: string;
    taskGeneration: number;
    requestGeneration: number;
  },
) {
  const context = requireLiveAgentTeamTask(db, args);
  requireAgentTeamRoleAccountBinding(db, {
    request: context.request,
    roleId: context.task.roleId,
  });
  return context;
}

function graphWorkerContext(
  db: DbQueryConnection,
  task: typeof agentTeamTasks.$inferSelect,
  request: NonNullable<ReturnType<typeof getAgentTeamRequest>>,
) {
  return isAgentTeamControllerGraphDefinition(request.snapshot)
    ? requireAgentTeamControllerStageTaskContext(db, task.id, Date.now())
    : null;
}
export function reserveAgentTeamChildTaskInTransaction(
  tx: DbTransaction,
  args: {
    parentTaskId: string;
    parentGeneration: number;
    requestGeneration: number;
    delegationKey: string;
    roleId: string;
    prompt: string;
  },
) {
  requireToken(args.delegationKey);
  if (args.prompt.trim().length === 0 || args.prompt.length > 100_000) {
    throw new AgentTeamStateError("invalid", "Invalid delegated task prompt");
  }
  const {
    task: parent,
    request,
    ancestorRoleIds,
  } = requireLiveAgentTeamTask(tx, {
    taskId: args.parentTaskId,
    taskGeneration: args.parentGeneration,
    requestGeneration: args.requestGeneration,
  });
  const graph = graphWorkerContext(tx, parent, request);
  if (graph === null) assertManualAgentTeamExecution(request.snapshot);
  else requireAgentTeamRoleAccountBinding(tx, { request, roleId: args.roleId });
  assertAgentTeamRequestAcceptsWork(tx, request.id);
  const delegationKey = JSON.stringify([parent.id, args.delegationKey]);
  const existing = tx
    .select()
    .from(agentTeamTasks)
    .where(
      and(
        eq(agentTeamTasks.requestId, request.id),
        eq(agentTeamTasks.delegationKey, delegationKey),
      ),
    )
    .get();
  if (existing) {
    if (
      existing.parentTaskId !== parent.id ||
      existing.roleId !== args.roleId ||
      existing.prompt !== args.prompt
    ) {
      throw new AgentTeamStateError(
        "conflict",
        "Delegation identity has already been used",
      );
    }
    return existing;
  }
  try {
    assertAgentTeamDelegation({
      definition: request.snapshot,
      parentRoleId: parent.roleId,
      childRoleId: args.roleId,
      depth: parent.depth + 1,
      permissionCeiling: parent.permissionCeiling,
    });
    if (graph === null)
      buildAgentTeamRoleInstructions({
        definition: request.snapshot,
        roleId: args.roleId,
        ancestorRoleIds: [...ancestorRoleIds, parent.roleId],
      });
    else
      (graph.compiled.version === "controller-regions-v1"
        ? buildAgentTeamControllerRegionsStageInstructions
        : graph.compiled.version === "controller-fanout-v1"
        ? buildAgentTeamControllerFanoutStageInstructions
        : graph.compiled.version === "controller-sequential-cycles-v1"
          ? buildAgentTeamControllerCyclesStageInstructions
          : graph.compiled.version === "controller-sequential-rework-v1"
            ? buildAgentTeamControllerReworkStageInstructions
            : buildAgentTeamControllerStageInstructions)({
        definition: graph.definition,
        requestPermissionCeiling: graph.compiled.requestPermissionCeiling,
        stageNodeId: graph.decision.targetNodeId!,
        descendantRoleIds: [...graph.descendantRoleIds, args.roleId],
      });
  } catch (error) {
    if (error instanceof Error && error.constructor === Error)
      throw new AgentTeamStateError("invalid", error.message);
    throw error;
  }
  const role = request.snapshot.roles.find(
    (candidate) => candidate.id === args.roleId,
  )!;
  const parentRole = request.snapshot.roles.find(
    (candidate) => candidate.id === parent.roleId,
  )!;
  const total = tx
    .select({ count: count() })
    .from(agentTeamTasks)
    .where(eq(agentTeamTasks.requestId, request.id))
    .get()!.count;
  const children = tx
    .select({ count: count() })
    .from(agentTeamTasks)
    .where(eq(agentTeamTasks.parentTaskId, parent.id))
    .get()!.count;
  if (
    total >= request.snapshot.limits.maxTasks ||
    children >= parentRole.delegation.maxChildren
  ) {
    throw new AgentTeamStateError(
      "limit",
      "Team task capacity has been exhausted",
    );
  }
  const now = Date.now();
  return tx
    .insert(agentTeamTasks)
    .values({
      id: "team_task_" + nanoid(),
      requestId: request.id,
      parentTaskId: parent.id,
      roleId: role.id,
      delegationKey,
      prompt: args.prompt,
      depth: parent.depth + 1,
      permissionCeiling: role.permissionMode,
      status: "accepted",
      generation: 0,
      result: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

function queuedExecutionHash(args: {
  providerId: string | null;
  model: string;
  reasoningLevel: string;
  permissionMode: PermissionMode;
  serviceTier: string;
  providerSwitchPolicy: string;
  content: PromptInput[];
}) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        args.providerId,
        args.model,
        args.reasoningLevel,
        args.permissionMode,
        args.serviceTier,
        args.providerSwitchPolicy,
        args.content.map((item) => promptInputSchema.parse(item)),
      ]),
    )
    .digest("hex");
}

export { queuedExecutionHash as hashAgentTeamQueuedExecution };

export function assertAgentTeamTaskQueueInTransaction(
  tx: DbTransaction,
  queuedMessageId: string,
) {
  const input = getAgentTeamManagedInputByQueue(tx, queuedMessageId);
  if (!input) return null;
  const { execution, task, request } = requireManagedInputLive(tx, input);
  if (isAgentTeamControllerGraphDefinition(request.snapshot))
    assertAgentTeamControllerManagedInputInTransaction(tx, input.id);
  else assertManualAgentTeamExecution(request.snapshot);
  assertAgentTeamRequestAcceptsWork(tx, request.id);
  const queue = tx
    .select()
    .from(queuedThreadMessages)
    .innerJoin(threads, eq(threads.id, queuedThreadMessages.threadId))
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .innerJoin(
      queuedTaskRuns,
      eq(queuedTaskRuns.queuedMessageId, queuedThreadMessages.id),
    )
    .where(eq(queuedThreadMessages.id, queuedMessageId))
    .get();
  const role = request.snapshot.roles.find(
    (candidate) => candidate.id === task.roleId,
  )!;
  requireAgentTeamRoleAccountBinding(tx, {
    request,
    roleId: role.id,
    threadId: execution.threadId,
  });
  if (
    !queue ||
    queue.threads.id !== execution.threadId ||
    queue.threads.projectId !== request.projectId ||
    queue.threads.providerId !== role.providerId ||
    queue.threads.archivedAt !== null ||
    queue.threads.deletedAt !== null ||
    queue.queued_thread_messages.payloadKind !== "inline" ||
    queue.queued_thread_messages.systemNotice !== null
  ) {
    throw new AgentTeamStateError(
      "invalid",
      "The queued execution does not match the task snapshot",
    );
  }
  assertAgentTeamExecutionPlacement(tx, request, task.roleId, {
    environmentId: queue.threads.environmentId,
    hostId: queue.environments?.hostId ?? null,
  });
  const content = zodQueueContent(queue.queued_thread_messages.content);
  const hash = queuedExecutionHash({
    ...queue.queued_thread_messages,
    content,
  });
  if (hash !== input.queuedContentHash) {
    throw new AgentTeamStateError(
      "conflict",
      "The queued team execution was modified",
    );
  }
  return { execution, task, request, input };
}

function zodQueueContent(content: string): PromptInput[] {
  const parsed: unknown = JSON.parse(content);
  if (!Array.isArray(parsed))
    throw new AgentTeamStateError("invalid", "Invalid queued team input");
  return parsed.map((item) => promptInputSchema.parse(item));
}

export function assertAgentTeamDispatchInTransaction(
  tx: DbTransaction,
  args: {
    threadId: string;
    queuedMessageIds: readonly string[];
    effectiveExecution?: Parameters<typeof queuedExecutionHash>[0];
  },
) {
  const owned = tx
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.threadId, args.threadId))
    .get();
  if (!owned) {
    assertThreadIsNotAgentTeamGraphControl(tx, args.threadId);
    if (
      args.queuedMessageIds.length > 0 &&
      tx
        .select({ id: agentTeamManagedInputs.id })
        .from(agentTeamManagedInputs)
        .where(
          inArray(agentTeamManagedInputs.queuedMessageId, [
            ...args.queuedMessageIds,
          ]),
        )
        .get()
    ) {
      throw new AgentTeamStateError(
        "invalid",
        "Team execution belongs to another conversation",
      );
    }
    return null;
  }
  const input =
    args.queuedMessageIds.length === 1
      ? getAgentTeamManagedInputByQueue(tx, args.queuedMessageIds[0]!)
      : null;
  if (input === null || input.executionId !== owned.id) {
    throw new AgentTeamStateError(
      "invalid",
      "Managed execution requires its exact queued input",
    );
  }
  const context = assertAgentTeamTaskQueueInTransaction(
    tx,
    input.queuedMessageId,
  );
  if (!context) {
    throw new AgentTeamStateError(
      "invalid",
      "Managed execution is unavailable",
    );
  }
  if (
    args.effectiveExecution !== undefined &&
    queuedExecutionHash(args.effectiveExecution) !== input.queuedContentHash
  ) {
    throw new AgentTeamStateError(
      "conflict",
      "Effective team execution differs from its accepted input",
    );
  }
  return context;
}

export function agentTeamCapacityWaitInTransaction(
  tx: DbTransaction,
  args: { threadId: string; queuedMessageIds: readonly string[] },
): "team" | "parent" | "workspace" | null {
  const context = assertAgentTeamDispatchInTransaction(tx, args);
  if (agentTeamWorkspaceCapacityWait(tx, args.threadId)) return "workspace";
  if (!context) return null;
  const active = tx
    .select({
      threadId: agentTeamTaskExecutions.threadId,
      parentTaskId: agentTeamTasks.parentTaskId,
      snapshot: agentTeamRequests.snapshot,
    })
    .from(agentTeamTaskExecutions)
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId),
    )
    .innerJoin(
      agentTeamRequests,
      eq(agentTeamRequests.id, agentTeamTasks.requestId),
    )
    .innerJoin(threads, eq(threads.id, agentTeamTaskExecutions.threadId))
    .where(
      and(
        eq(agentTeamRequests.teamId, context.request.teamId),
        inArray(threads.status, ["starting", "active", "stopping"]),
      ),
    )
    .all()
    .filter((row) => row.threadId !== args.threadId);
  const teamLimit = Math.min(
    context.request.snapshot.limits.maxConcurrentExecutions,
    ...active.map(
      (row) =>
        agentTeamDefinitionSchema.parse(row.snapshot).limits
          .maxConcurrentExecutions,
    ),
  );
  if (active.length >= teamLimit) return "team";
  if (context.task.parentTaskId !== null) {
    const parent = getAgentTeamTask(tx, context.task.parentTaskId);
    const parentRole = context.request.snapshot.roles.find(
      (role) => role.id === parent?.roleId,
    );
    if (!parentRole) {
      throw new AgentTeamStateError(
        "invalid",
        "Managed execution parent is unavailable",
      );
    }
    const graphStageLimit = isAgentTeamControllerGraphDefinition(
      context.request.snapshot,
    )
      ? getAgentTeamControllerStageConcurrencyLimit(tx, context.input.id)
      : null;
    if (
      active.filter((row) => row.parentTaskId === context.task.parentTaskId)
        .length >=
      (graphStageLimit ?? parentRole.delegation.maxConcurrentChildren)
    )
      return "parent";
  }
  return null;
}

export function enqueueAgentTeamTaskInTransaction(
  tx: DbTransaction,
  args: {
    taskId: string;
    taskGeneration: number;
    requestGeneration: number;
    threadId: string;
  },
) {
  const { task, request } = requireLiveAgentTeamTask(tx, args);
  const graph = graphWorkerContext(tx, task, request);
  if (graph !== null && graph.stage.id === task.id)
    throw new AgentTeamStateError(
      "invalid",
      "A compiler stage cannot be enqueued by generic delegation",
    );
  if (graph === null) assertManualAgentTeamExecution(request.snapshot);
  assertAgentTeamRequestAcceptsWork(tx, request.id);
  const accountBinding = requireAgentTeamRoleAccountBinding(tx, {
    request,
    roleId: task.roleId,
  });
  const existing = tx
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.taskId, task.id))
    .get();
  if (existing) {
    requireAgentTeamRoleAccountBinding(tx, {
      request,
      roleId: task.roleId,
      threadId: existing.threadId,
    });
    if (existing.threadId !== args.threadId)
      throw new AgentTeamStateError(
        "conflict",
        "The task already has an execution",
      );
    const queued = tx
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, existing.queuedMessageId))
      .get();
    if (queued) {
      assertAgentTeamTaskQueueInTransaction(tx, existing.queuedMessageId);
    } else {
      const receipt = tx
        .select()
        .from(queuedTaskRuns)
        .where(eq(queuedTaskRuns.queuedMessageId, existing.queuedMessageId))
        .get();
      const thread = tx
        .select()
        .from(threads)
        .where(eq(threads.id, existing.threadId))
        .get();
      const role = request.snapshot.roles.find(
        (candidate) => candidate.id === task.roleId,
      )!;
      if (
        !receipt ||
        receipt.state === "queued" ||
        receipt.threadId !== existing.threadId ||
        (receipt.providerId !== null &&
          receipt.providerId !== role.providerId) ||
        !thread ||
        thread.projectId !== request.projectId ||
        thread.providerId !== role.providerId ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null
      ) {
        throw new AgentTeamStateError(
          "conflict",
          "The previous team execution needs reconciliation",
        );
      }
    }
    return existing;
  }
  const thread = tx
    .select()
    .from(threads)
    .where(eq(threads.id, args.threadId))
    .get();
  const role = request.snapshot.roles.find(
    (candidate) => candidate.id === task.roleId,
  )!;
  const parentExecution =
    task.parentTaskId === null
      ? null
      : tx
          .select()
          .from(agentTeamTaskExecutions)
          .where(eq(agentTeamTaskExecutions.taskId, task.parentTaskId))
          .get();
  const expectedParent =
    task.parentTaskId === null
      ? request.originThreadId
      : parentExecution?.threadId;
  const existingQueue = tx
    .select({ id: queuedThreadMessages.id })
    .from(queuedThreadMessages)
    .where(eq(queuedThreadMessages.threadId, args.threadId))
    .limit(1)
    .get();
  const usedThread = tx
    .select({ id: agentTeamTaskExecutions.id })
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.threadId, args.threadId))
    .get();
  if (
    !thread ||
    thread.projectId !== request.projectId ||
    thread.providerId !== role.providerId ||
    thread.status !== "pending" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.providerSessionId !== null ||
    expectedParent === undefined ||
    thread.parentThreadId !== expectedParent ||
    existingQueue ||
    usedThread
  ) {
    throw new AgentTeamStateError(
      "invalid",
      "A team execution needs its own unstarted child conversation",
    );
  }
  if (accountBinding !== null) {
    try {
      bindThreadProviderAccountInTransaction(tx, {
        threadId: thread.id,
        snapshot: accountBinding,
      });
    } catch (error) {
      if (error instanceof ProviderAccountBindingStateError)
        throw new AgentTeamStateError(
          "stopped",
          "The execution account binding cannot be applied",
        );
      throw error;
    }
  }
  requireAgentTeamRoleAccountBinding(tx, {
    request,
    roleId: role.id,
    threadId: thread.id,
  });
  const launch =
    task.parentTaskId === null
      ? tx
          .select()
          .from(agentTeamChatLaunches)
          .where(eq(agentTeamChatLaunches.requestId, request.id))
          .get()
      : undefined;
  const content: PromptInput[] =
    task.parentTaskId === null
      ? request.input
      : [{ type: "text", text: task.prompt, mentions: [] }];
  const payload = {
    providerId: role.providerId,
    model: role.model,
    reasoningLevel: role.reasoningLevel,
    permissionMode: role.permissionMode,
    serviceTier: launch?.entryServiceTier ?? "default",
    providerSwitchPolicy: "manual" as const,
    content,
  };
  const queue = createQueuedThreadMessageInTransaction(tx, {
    ...payload,
    threadId: thread.id,
    providerSessionId: null,
    dependsOnQueuedMessageIds: [],
    waitingOn: null,
    sendAt: null,
    payload: {
      kind: "inline",
      ...(launch === undefined
        ? {}
        : { clientLanguage: launch.clientLanguage }),
    },
    systemNotice: null,
    deliveryMode: "queue",
  });
  const execution = tx
    .insert(agentTeamTaskExecutions)
    .values({
      id: "team_execution_" + nanoid(),
      taskId: task.id,
      attempt: 1,
      taskGeneration: task.generation,
      requestGeneration: request.generation,
      threadId: thread.id,
      queuedMessageId: queue.id,
      queuedContentHash: queuedExecutionHash(payload),
      createdAt: Date.now(),
    })
    .returning()
    .get();
  tx.insert(agentTeamManagedInputs)
    .values({
      id: "team_input_" + nanoid(),
      executionId: execution.id,
      queuedMessageId: queue.id,
      kind: "initial",
      idempotencyKey: "initial",
      taskGeneration: execution.taskGeneration,
      requestGeneration: execution.requestGeneration,
      queuedContentHash: execution.queuedContentHash,
      awaitedTaskIds: [],
      resultIds: [],
      cancellationIds: [],
      yieldRequestedAt: null,
      createdAt: Date.now(),
    })
    .run();
  tx.update(agentTeamTasks)
    .set({ status: "queued", updatedAt: Date.now() })
    .where(eq(agentTeamTasks.id, task.id))
    .run();
  return execution;
}

function insertAgentTeamTaskCancellationInTransaction(
  tx: DbTransaction,
  args: {
    taskId: string;
    taskGeneration: number;
    cancelledGeneration: number;
    requestGeneration: number;
    execution: Readonly<typeof agentTeamTaskExecutions.$inferSelect> | null;
    requestedAt: number;
  },
) {
  const { execution } = args;
  if (execution !== null && execution.stopRequestedAt === null)
    throw new AgentTeamStateError(
      "invalid",
      "Cancellation has no captured Stop intent",
    );
  tx.insert(agentTeamTaskCancellations)
    .values({
      id: "team_cancellation_" + nanoid(),
      taskId: args.taskId,
      taskGeneration: args.taskGeneration,
      cancelledGeneration: args.cancelledGeneration,
      requestGeneration: args.requestGeneration,
      executionId: execution?.id ?? null,
      stopRequestedAt: execution?.stopRequestedAt ?? null,
      admissionProof:
        execution === null ||
        executionWasNeverAdmitted(
          tx,
          execution,
          args.taskGeneration,
          args.requestGeneration,
        )
          ? "not-admitted"
          : "requires-stop",
      requestedAt: args.requestedAt,
    })
    .run();
}

export function cancelAgentTeamTaskTreeInTransaction(
  tx: DbTransaction,
  args: {
    taskId: string;
    expectedGeneration: number;
    beforeCommit?: (args: {
      tx: DbTransaction;
      executions: readonly Readonly<
        typeof agentTeamTaskExecutions.$inferSelect
      >[];
    }) => void;
  },
) {
  const root = getAgentTeamTask(tx, args.taskId);
  if (!root) throw new AgentTeamStateError("not_found", "Team task not found");
  if (
    root.generation !== args.expectedGeneration &&
    !(
      root.status === "cancelled" &&
      args.expectedGeneration === root.generation - 1
    )
  ) {
    throw new AgentTeamStateError("conflict", "Task generation changed");
  }
  const ids = tx
    .all<{ id: string }>(sql`WITH RECURSIVE tree(id) AS (
      SELECT id FROM agent_team_tasks WHERE id = ${args.taskId}
      UNION ALL SELECT child.id FROM agent_team_tasks child JOIN tree ON child.parent_task_id = tree.id
      WHERE child.request_id = ${root.requestId}
    ) SELECT id FROM tree`)
    .map((row) => row.id);
  const cancellationRequest = getAgentTeamRequest(tx, root.requestId);
  if (!cancellationRequest)
    throw new AgentTeamStateError("not_found", "Team request not found");
  const transitioning = tx
    .select()
    .from(agentTeamTasks)
    .where(
      and(
        inArray(agentTeamTasks.id, ids),
        notInArray(agentTeamTasks.status, ["completed", "failed", "cancelled"]),
      ),
    )
    .all();
  const alreadyCancelled = tx
    .select()
    .from(agentTeamTasks)
    .where(
      and(
        inArray(agentTeamTasks.id, ids),
        eq(agentTeamTasks.status, "cancelled"),
        gt(agentTeamTasks.generation, 0),
      ),
    )
    .all();
  const requestedAt = Date.now();
  tx.update(agentTeamTasks)
    .set({
      status: "cancelled",
      generation: sql`${agentTeamTasks.generation} + 1`,
      updatedAt: Date.now(),
    })
    .where(
      and(
        inArray(agentTeamTasks.id, ids),
        notInArray(agentTeamTasks.status, ["completed", "failed", "cancelled"]),
      ),
    )
    .run();
  if (root.parentTaskId === null) {
    tx.update(agentTeamRequests)
      .set({
        status: "cancelled",
        generation: sql`${agentTeamRequests.generation} + 1`,
        updatedAt: Date.now(),
      })
      .where(
        and(
          eq(agentTeamRequests.id, root.requestId),
          notInArray(agentTeamRequests.status, [
            "completed",
            "failed",
            "cancelled",
          ]),
        ),
      )
      .run();
  }
  const request = getAgentTeamRequest(tx, root.requestId);
  if (!request)
    throw new AgentTeamStateError("not_found", "Team request not found");
  const stopTargets = tx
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
    .where(inArray(agentTeamTasks.id, ids))
    .all();
  const stopRequestedAt = Date.now();
  for (const target of stopTargets) {
    if (target.execution.stopRequestedAt !== null) continue;
    const role = request.snapshot.roles.find(
      (candidate) => candidate.id === target.roleId,
    );
    if (!role)
      throw new AgentTeamStateError(
        "invalid",
        "Team execution role is unavailable",
      );
    tx.update(agentTeamTaskExecutions)
      .set({
        stopRequestedAt,
        stopProviderId: role.providerId,
        stopProviderSessionId: target.providerSessionId,
      })
      .where(
        and(
          eq(agentTeamTaskExecutions.id, target.execution.id),
          isNull(agentTeamTaskExecutions.stopRequestedAt),
        ),
      )
      .run();
  }
  const executions = Object.freeze(
    tx
      .select()
      .from(agentTeamTaskExecutions)
      .where(inArray(agentTeamTaskExecutions.taskId, ids))
      .orderBy(agentTeamTaskExecutions.id)
      .all()
      .map((execution) => Object.freeze(execution)),
  );
  for (const execution of executions) {
    const cancelledQueueIds = cancelQueuedTaskRunsInTransaction(tx, {
      threadId: execution.threadId,
      queuedMessageIds: tx
        .select({ id: agentTeamManagedInputs.queuedMessageId })
        .from(agentTeamManagedInputs)
        .where(eq(agentTeamManagedInputs.executionId, execution.id))
        .all()
        .map((row) => row.id),
    });
    if (cancelledQueueIds.length > 0) {
      tx.delete(queuedThreadMessages)
        .where(
          and(
            eq(queuedThreadMessages.threadId, execution.threadId),
            inArray(queuedThreadMessages.id, cancelledQueueIds),
          ),
        )
        .run();
    }
  }
  for (const task of transitioning) {
    insertAgentTeamTaskCancellationInTransaction(tx, {
      taskId: task.id,
      taskGeneration: task.generation,
      cancelledGeneration: task.generation + 1,
      requestGeneration: cancellationRequest.generation,
      execution:
        executions.find((candidate) => candidate.taskId === task.id) ?? null,
      requestedAt,
    });
  }
  if (!["completed", "failed", "cancelled"].includes(request.status)) {
    for (const task of alreadyCancelled) {
      if (
        task.parentTaskId === null ||
        tx
          .select({ id: agentTeamTaskCancellations.id })
          .from(agentTeamTaskCancellations)
          .where(
            and(
              eq(agentTeamTaskCancellations.taskId, task.id),
              eq(
                agentTeamTaskCancellations.cancelledGeneration,
                task.generation,
              ),
            ),
          )
          .get()
      )
        continue;
      const parent = getAgentTeamTask(tx, task.parentTaskId);
      if (!parent || parent.requestId !== request.id) continue;
      try {
        requireLiveAgentTeamTask(tx, {
          taskId: parent.id,
          taskGeneration: parent.generation,
          requestGeneration: request.generation,
        });
      } catch (error) {
        if (
          error instanceof AgentTeamStateError &&
          (error.code === "stopped" || error.code === "not_found")
        )
          continue;
        throw error;
      }
      const taskExecutions = executions.filter(
        (candidate) => candidate.taskId === task.id,
      );
      if (taskExecutions.length > 1) continue;
      const execution = taskExecutions[0] ?? null;
      const taskGeneration = task.generation - 1;
      if (
        execution !== null &&
        (execution.taskGeneration !== taskGeneration ||
          execution.requestGeneration !== request.generation ||
          execution.stopRequestedAt === null)
      )
        continue;
      insertAgentTeamTaskCancellationInTransaction(tx, {
        taskId: task.id,
        taskGeneration,
        cancelledGeneration: task.generation,
        requestGeneration: request.generation,
        execution,
        requestedAt: task.updatedAt,
      });
    }
  }
  const cancellations = tx
    .select()
    .from(agentTeamTaskCancellations)
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskCancellations.taskId),
    )
    .where(
      and(
        inArray(agentTeamTasks.id, ids),
        eq(
          agentTeamTaskCancellations.cancelledGeneration,
          agentTeamTasks.generation,
        ),
      ),
    )
    .orderBy(agentTeamTaskCancellations.id)
    .all()
    .map((row) => row.agent_team_task_cancellations);
  const affectedYieldInputIds = [
    ...new Set(
      cancellations.flatMap((cancellation) =>
        listAgentTeamYieldsWaitingForTask(tx, cancellation.taskId),
      ),
    ),
  ];
  const cancelledRequest =
    root.parentTaskId === null ? getAgentTeamRequest(tx, root.requestId) : null;
  if (cancelledRequest?.status === "cancelled") {
    const controllerScope = tx
      .select()
      .from(agentTeamGraphScopes)
      .where(
        and(
          eq(agentTeamGraphScopes.requestId, root.requestId),
          eq(
            agentTeamGraphScopes.requestGeneration,
            cancelledRequest.generation - 1,
          ),
          eq(agentTeamGraphScopes.graphVersion, 2),
        ),
      )
      .get();
    if (controllerScope !== undefined)
      fenceCancelledAgentTeamGraphScopeInTransaction(tx, {
        scopeId: controllerScope.id,
        now: Date.now(),
      });
  }
  args.beforeCommit?.({ tx, executions });
  return {
    taskIds: ids,
    threadIds: executions.map((execution) => execution.threadId),
    executions,
    cancellationIds: cancellations.map((cancellation) => cancellation.id),
    affectedYieldInputIds,
  };
}

export function cancelAgentTeamTaskTree(
  db: DbConnection,
  args: Parameters<typeof cancelAgentTeamTaskTreeInTransaction>[1],
) {
  return db.transaction(
    (tx) => cancelAgentTeamTaskTreeInTransaction(tx, args),
    { behavior: "immediate" },
  );
}

export function getAgentTeamExecutionStop(
  db: DbQueryConnection,
  executionId: string,
) {
  const row = db
    .select()
    .from(agentTeamTaskExecutions)
    .where(
      and(
        eq(agentTeamTaskExecutions.id, executionId),
        isNotNull(agentTeamTaskExecutions.stopRequestedAt),
      ),
    )
    .get();
  if (!row || row.stopRequestedAt === null || row.stopProviderId === null)
    return null;
  return {
    ...row,
    stopRequestedAt: row.stopRequestedAt,
    stopProviderId: row.stopProviderId,
  };
}

export function getAgentTeamExecutionStopByThread(
  db: DbQueryConnection,
  threadId: string,
) {
  const row = db
    .select()
    .from(agentTeamTaskExecutions)
    .where(
      and(
        eq(agentTeamTaskExecutions.threadId, threadId),
        isNotNull(agentTeamTaskExecutions.stopRequestedAt),
      ),
    )
    .get();
  if (!row || row.stopRequestedAt === null || row.stopProviderId === null)
    return null;
  return {
    ...row,
    stopRequestedAt: row.stopRequestedAt,
    stopProviderId: row.stopProviderId,
  };
}

export function listPendingAgentTeamExecutionStops(
  db: DbQueryConnection,
  args: { limit: number; excludeExecutionIds?: readonly string[] },
) {
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 1000)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid pending Stop receipt limit",
    );
  return db
    .select()
    .from(agentTeamTaskExecutions)
    .where(
      and(
        isNotNull(agentTeamTaskExecutions.stopRequestedAt),
        or(
          isNull(agentTeamTaskExecutions.stopSettledAt),
          and(
            isNotNull(agentTeamTaskExecutions.stopSettledAt),
            exists(
              db.select({ id: agentTeamGraphDecisions.id })
                .from(agentTeamGraphDecisions)
                .innerJoin(agentTeamGraphScopes,
                  eq(agentTeamGraphScopes.id, agentTeamGraphDecisions.scopeId))
                .innerJoin(agentTeamManagedInputs,
                  eq(agentTeamManagedInputs.id, agentTeamGraphDecisions.targetInputId))
                .innerJoin(agentTeamTasks,
                  eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId))
                .where(and(
                  eq(agentTeamGraphScopes.graphVersion, 2),
                  isNotNull(agentTeamGraphScopes.compilerVersion),
                  eq(agentTeamGraphDecisions.targetKind, "stage"),
                  or(eq(agentTeamGraphDecisions.capacityState, "held"),
                    sql`EXISTS (SELECT 1 FROM agent_team_graph_decisions branch WHERE branch.id = ${agentTeamGraphDecisions.branchRootDecisionId} AND json_extract(branch.branch_state, '$.stop.reviewStopOperationId') IS NULL AND (json_extract(branch.branch_state, '$.stop.state') = 'requested' OR (json_extract(branch.branch_state, '$.stop.state') = 'settled' AND EXISTS (SELECT 1 FROM agent_team_graph_decisions sibling WHERE sibling.scope_id = branch.scope_id AND sibling.target_kind = 'stage' AND sibling.state = 'bound' AND sibling.capacity_state = 'dormant'))))`),
                  inArray(agentTeamGraphDecisions.state, ["bound", "cancel_pending", "cancelled"]),
                  eq(agentTeamGraphDecisions.targetTaskId, agentTeamTaskExecutions.taskId),
                  eq(agentTeamGraphDecisions.targetThreadId, agentTeamTaskExecutions.threadId),
                  eq(agentTeamGraphDecisions.targetTaskGeneration, agentTeamTaskExecutions.taskGeneration),
                  eq(agentTeamGraphDecisions.requestGeneration, agentTeamTaskExecutions.requestGeneration),
                  eq(agentTeamGraphScopes.requestGeneration, agentTeamGraphDecisions.requestGeneration),
                  eq(agentTeamTasks.requestId, agentTeamGraphScopes.requestId),
                  eq(agentTeamManagedInputs.executionId, agentTeamTaskExecutions.id),
                  eq(agentTeamManagedInputs.kind, "initial"),
                  eq(agentTeamManagedInputs.taskGeneration, agentTeamTaskExecutions.taskGeneration),
                  eq(agentTeamManagedInputs.requestGeneration, agentTeamTaskExecutions.requestGeneration),
                  eq(agentTeamManagedInputs.queuedMessageId, agentTeamGraphDecisions.targetQueuedMessageId),
                  eq(agentTeamManagedInputs.queuedMessageId, agentTeamTaskExecutions.queuedMessageId),
                )),
            ),
          ),
        ),
        ...(args.excludeExecutionIds === undefined ||
        args.excludeExecutionIds.length === 0
          ? []
          : [
              notInArray(agentTeamTaskExecutions.id, [
                ...args.excludeExecutionIds,
              ]),
            ]),
      ),
    )
    .orderBy(
      sql`CASE WHEN ${agentTeamTaskExecutions.stopSettledAt} IS NULL THEN 0 ELSE 1 END`,
      agentTeamTaskExecutions.stopRequestedAt,
      agentTeamTaskExecutions.id,
    )
    .limit(args.limit)
    .all();
}

export function settleAgentTeamExecutionStopInTransaction(
  tx: DbTransaction,
  args: {
    executionId: string;
    stopRequestedAt: number;
    providerId: string;
    providerSessionId: string | null;
    outcome: NonNullable<
      typeof agentTeamTaskExecutions.$inferSelect.stopOutcome
    >;
    settledAt: number;
  },
): boolean {
  if (
    !Number.isSafeInteger(args.stopRequestedAt) ||
    args.stopRequestedAt < 0 ||
    !Number.isSafeInteger(args.settledAt) ||
    args.settledAt < args.stopRequestedAt
  )
    throw new AgentTeamStateError("invalid", "Invalid Stop receipt timestamps");
  return (
    tx
      .update(agentTeamTaskExecutions)
      .set({ stopSettledAt: args.settledAt, stopOutcome: args.outcome })
      .where(
        and(
          eq(agentTeamTaskExecutions.id, args.executionId),
          eq(agentTeamTaskExecutions.stopRequestedAt, args.stopRequestedAt),
          eq(agentTeamTaskExecutions.stopProviderId, args.providerId),
          args.providerSessionId === null
            ? isNull(agentTeamTaskExecutions.stopProviderSessionId)
            : eq(
                agentTeamTaskExecutions.stopProviderSessionId,
                args.providerSessionId,
              ),
          isNull(agentTeamTaskExecutions.stopSettledAt),
        ),
      )
      .returning({ id: agentTeamTaskExecutions.id })
      .get() !== undefined
  );
}

export function getAgentTeamManagedInput(
  db: DbQueryConnection,
  inputId: string,
) {
  return (
    db
      .select()
      .from(agentTeamManagedInputs)
      .where(eq(agentTeamManagedInputs.id, inputId))
      .get() ?? null
  );
}

export function getAgentTeamManagedInputByQueue(
  db: DbQueryConnection,
  queuedMessageId: string,
) {
  return (
    db
      .select()
      .from(agentTeamManagedInputs)
      .where(eq(agentTeamManagedInputs.queuedMessageId, queuedMessageId))
      .get() ?? null
  );
}

export function getAgentTeamResultByInput(
  db: DbQueryConnection,
  inputId: string,
) {
  return (
    db
      .select()
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.inputId, inputId))
      .get() ?? null
  );
}

function requireManagedInputLive(
  tx: DbTransaction,
  input: typeof agentTeamManagedInputs.$inferSelect,
) {
  const execution = tx
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, input.executionId))
    .get();
  if (
    !execution ||
    execution.taskGeneration !== input.taskGeneration ||
    execution.requestGeneration !== input.requestGeneration
  )
    throw new AgentTeamStateError(
      "stopped",
      "Managed input execution is unavailable",
    );
  const context = requireLiveAgentTeamTask(tx, {
    taskId: execution.taskId,
    taskGeneration: input.taskGeneration,
    requestGeneration: input.requestGeneration,
  });
  return { ...context, execution };
}

function exactManagedRun(
  tx: DbTransaction,
  input: typeof agentTeamManagedInputs.$inferSelect,
  args: {
    requestId: string;
    turnId: string | null;
    source: ProviderSessionSource;
  },
) {
  const run = tx
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
    .get();
  const execution = tx
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, input.executionId))
    .get();
  if (
    !run ||
    !execution ||
    run.threadId !== execution.threadId ||
    run.requestId !== args.requestId ||
    run.turnId !== args.turnId ||
    run.providerId !== args.source.providerId ||
    run.providerSessionId !== args.source.providerSessionId
  )
    throw new AgentTeamStateError(
      "conflict",
      "Managed turn does not match its admitted request and provider source",
    );
  return run;
}

export function requireAgentTeamManagedInputRunInTransaction(
  tx: DbTransaction,
  args: {
    inputId: string;
    requestId: ClientTurnRequestId;
    turnId: string | null;
    source: ProviderSessionSource;
  },
) {
  const input = getAgentTeamManagedInput(tx, args.inputId);
  if (input === null)
    throw new AgentTeamStateError("not_found", "Managed input is unavailable");
  const context = requireManagedInputLive(tx, input);
  return {
    ...context,
    input,
    run: exactManagedRun(tx, input, args),
    thread: getThread(tx, context.execution.threadId),
  };
}

export function recordManagedYieldInTransaction(
  tx: DbTransaction,
  args: {
    inputId: string;
    requestId: ClientTurnRequestId;
    turnId: string;
    source: ProviderSessionSource;
    awaitedTaskIds: readonly string[];
  },
) {
  const input = getAgentTeamManagedInput(tx, args.inputId);
  if (!input)
    throw new AgentTeamStateError("not_found", "Managed input not found");
  const { execution, task, request } = requireManagedInputLive(tx, input);
  assertAgentTeamRequestAcceptsWork(tx, request.id);
  const ids = [...args.awaitedTaskIds].sort();
  if (ids.length === 0 || ids.length > 1000 || new Set(ids).size !== ids.length)
    throw new AgentTeamStateError(
      "invalid",
      "Yield needs a bounded unique child task set",
    );
  const role = request.snapshot.roles.find(
    (candidate) => candidate.id === task.roleId,
  )!;
  if (ids.length > role.delegation.maxChildren)
    throw new AgentTeamStateError(
      "limit",
      "Yield child set exceeds delegation capacity",
    );
  const children = tx
    .select()
    .from(agentTeamTasks)
    .where(
      and(
        inArray(agentTeamTasks.id, ids),
        eq(agentTeamTasks.parentTaskId, task.id),
        eq(agentTeamTasks.requestId, request.id),
      ),
    )
    .all();
  if (children.length !== ids.length)
    throw new AgentTeamStateError(
      "invalid",
      "Yield targets must be direct children of the same request",
    );
  const run = exactManagedRun(tx, input, args);
  if (input.yieldRequestedAt !== null) {
    if (JSON.stringify(input.awaitedTaskIds) !== JSON.stringify(ids))
      throw new AgentTeamStateError(
        "conflict",
        "Yield identity has already been used",
      );
    return input;
  }
  const thread = getThread(tx, execution.threadId);
  if (
    run.state !== "running" ||
    !thread ||
    thread.status !== "active" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.providerId !== args.source.providerId ||
    thread.providerSessionId !== args.source.providerSessionId ||
    getAgentTeamResultByInput(tx, input.id)
  )
    throw new AgentTeamStateError(
      "stopped",
      "Only the current admitted managed turn can yield",
    );
  return tx
    .update(agentTeamManagedInputs)
    .set({ awaitedTaskIds: ids, yieldRequestedAt: Date.now() })
    .where(
      and(
        eq(agentTeamManagedInputs.id, input.id),
        isNull(agentTeamManagedInputs.yieldRequestedAt),
      ),
    )
    .returning()
    .get()!;
}

export function getAgentTeamTurnFinalMessage(
  db: DbQueryConnection,
  args: { threadId: string; turnId: string; source: ProviderSessionSource },
) {
  return (
    db
      .select({ data: events.data, sequence: events.sequence })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.turnId, args.turnId),
          eq(events.scopeKind, "turn"),
          eq(events.providerId, args.source.providerId),
          args.source.providerSessionId === null
            ? isNull(events.providerSessionId)
            : eq(events.providerSessionId, args.source.providerSessionId),
          eq(events.type, "item/completed"),
          eq(events.itemKind, "agentMessage"),
          isNull(events.parentToolCallId),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null
  );
}

export function listAgentTeamYieldsWaitingForTask(
  db: DbQueryConnection,
  taskId: string,
) {
  const child = getAgentTeamTask(db, taskId);
  if (!child || child.parentTaskId === null) return [];
  return db
    .select({ id: agentTeamManagedInputs.id })
    .from(agentTeamManagedInputs)
    .innerJoin(
      agentTeamTaskExecutions,
      eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId),
    )
    .where(
      and(
        eq(agentTeamTaskExecutions.taskId, child.parentTaskId),
        isNotNull(agentTeamManagedInputs.yieldRequestedAt),
        sql`EXISTS (SELECT 1 FROM json_each(${agentTeamManagedInputs.awaitedTaskIds}) WHERE value = ${taskId})`,
      ),
    )
    .all()
    .map((row) => row.id);
}

export function normalizeAgentTeamResultOutput(output: string): {
  output: string;
  outputTruncated: boolean;
} {
  const limit = 64_000;
  const marker =
    "\n\n[Output excerpt truncated; inspect the recorded source turn for the complete result.]";
  return output.length <= limit
    ? { output, outputTruncated: false }
    : {
        output: output.slice(0, limit - marker.length) + marker,
        outputTruncated: true,
      };
}

export function recordAgentTeamResultInTransaction(
  tx: DbTransaction,
  args: {
    queuedMessageId: string;
    requestId: ClientTurnRequestId;
    turnId: string | null;
    source: ProviderSessionSource;
    terminalState: "succeeded" | "failed" | "cancelled";
    output: string;
    outputEventSequence: number | null;
    outputTruncated: boolean;
  },
) {
  if (
    args.output.length > 65_536 ||
    (args.outputEventSequence !== null &&
      (!Number.isSafeInteger(args.outputEventSequence) ||
        args.outputEventSequence < 0)) ||
    (args.terminalState === "succeeded" && args.turnId === null)
  )
    throw new AgentTeamStateError("invalid", "Invalid bounded managed result");
  const input = getAgentTeamManagedInputByQueue(tx, args.queuedMessageId);
  if (!input)
    throw new AgentTeamStateError("not_found", "Managed input not found");
  const existing = getAgentTeamResultByInput(tx, input.id);
  if (existing) {
    if (
      existing.actualRequestId !== args.requestId ||
      existing.turnId !== args.turnId ||
      existing.providerId !== args.source.providerId ||
      existing.providerSessionId !== args.source.providerSessionId ||
      existing.terminalState !== args.terminalState ||
      existing.output !== args.output ||
      existing.outputEventSequence !== args.outputEventSequence ||
      existing.outputTruncated !== args.outputTruncated
    )
      throw new AgentTeamStateError(
        "conflict",
        "Managed result cannot be replaced",
      );
    closeAgentTeamControllerFinalResultInTransaction(tx, input.id, Date.now());
    settleAgentTeamControllerStageTransportInTransaction(tx, {
      inputId: input.id,
      now: Date.now(),
    });
    return {
      result: existing,
      created: false,
      affectedYieldInputIds: listAgentTeamYieldsWaitingForTask(
        tx,
        existing.taskId,
      ),
    };
  }
  const { task, execution } = requireManagedInputLive(tx, input);
  const disposition = getAgentTeamGraphInputDisposition(tx, input.id);
  if (
    disposition?.kind === "controller-bootstrap" ||
    disposition?.kind === "controller-wait" ||
    disposition?.kind === "controller-review"
  )
    throw new AgentTeamStateError(
      "invalid",
      "Controller planning and review inputs cannot produce the root report",
    );
  const run = exactManagedRun(tx, input, args);
  if (run.state !== args.terminalState)
    throw new AgentTeamStateError(
      "conflict",
      "Managed result requires the exact terminal transport receipt",
    );
  if (input.yieldRequestedAt !== null && args.terminalState === "succeeded")
    return { result: null, created: false, affectedYieldInputIds: [input.id] };
  if (args.outputEventSequence !== null) {
    if (args.turnId === null)
      throw new AgentTeamStateError(
        "invalid",
        "A pre-turn result cannot cite a provider message",
      );
    const message = getAgentTeamTurnFinalMessage(tx, {
      threadId: execution.threadId,
      turnId: args.turnId,
      source: args.source,
    });
    if (!message || message.sequence !== args.outputEventSequence)
      throw new AgentTeamStateError(
        "conflict",
        "Managed output provenance does not match the final provider message",
      );
  } else if (args.output !== "" || args.outputTruncated) {
    const failure =
      run.failureReason === null
        ? null
        : normalizeAgentTeamResultOutput(run.failureReason);
    if (
      args.terminalState === "succeeded" ||
      failure === null ||
      args.output !== failure.output ||
      args.outputTruncated !== failure.outputTruncated
    )
      throw new AgentTeamStateError(
        "invalid",
        "Managed provider output needs its source event or exact transport failure excerpt",
      );
  }
  if (
    tx
      .select({ id: agentTeamTaskResults.id })
      .from(agentTeamTaskResults)
      .where(
        and(
          eq(agentTeamTaskResults.taskId, task.id),
          eq(agentTeamTaskResults.taskGeneration, input.taskGeneration),
        ),
      )
      .get()
  )
    throw new AgentTeamStateError(
      "conflict",
      "This task generation already has a final result",
    );
  const result = tx
    .insert(agentTeamTaskResults)
    .values({
      id: "team_result_" + nanoid(),
      inputId: input.id,
      taskId: task.id,
      taskGeneration: input.taskGeneration,
      requestGeneration: input.requestGeneration,
      actualRequestId: args.requestId,
      turnId: args.turnId,
      providerId: args.source.providerId,
      providerSessionId: args.source.providerSessionId,
      terminalState: args.terminalState,
      output: args.output,
      outputEventSequence: args.outputEventSequence,
      outputTruncated: args.outputTruncated,
      verdict: "unverified",
      evidence: null,
      verifierKind: null,
      verifierInputId: null,
      verifiedAt: null,
      createdAt: Date.now(),
    })
    .returning()
    .get();
  tx.update(agentTeamTasks)
    .set({
      status: "awaiting_review",
      result: result.output,
      updatedAt: Date.now(),
    })
    .where(eq(agentTeamTasks.id, task.id))
    .run();
  closeAgentTeamControllerFinalResultInTransaction(tx, input.id, Date.now());
  settleAgentTeamControllerStageTransportInTransaction(tx, {
    inputId: input.id,
    now: Date.now(),
  });
  return {
    result,
    created: true,
    affectedYieldInputIds: listAgentTeamYieldsWaitingForTask(tx, task.id),
  };
}

type CancellationRow = typeof agentTeamTaskCancellations.$inferSelect;

export type AgentTeamTaskCancellationObservation = CancellationRow & {
  delivery:
    | { kind: "not-admitted" }
    | {
        kind: "stop-settled";
        executionId: string;
        stopRequestedAt: number;
        settledAt: number;
        outcome: NonNullable<
          typeof agentTeamTaskExecutions.$inferSelect.stopOutcome
        >;
      };
};

export function executionWasNeverAdmitted(
  db: DbQueryConnection,
  execution: Readonly<typeof agentTeamTaskExecutions.$inferSelect>,
  taskGeneration: number,
  requestGeneration: number,
): boolean {
  const inputs = db
    .select({ input: agentTeamManagedInputs, run: queuedTaskRuns })
    .from(agentTeamManagedInputs)
    .leftJoin(
      queuedTaskRuns,
      eq(
        queuedTaskRuns.queuedMessageId,
        agentTeamManagedInputs.queuedMessageId,
      ),
    )
    .where(eq(agentTeamManagedInputs.executionId, execution.id))
    .all();
  return (
    execution.taskGeneration === taskGeneration &&
    execution.requestGeneration === requestGeneration &&
    inputs.some(({ input }) => input.kind === "initial") &&
    inputs.every(
      ({ run }) =>
        run !== null &&
        run.threadId === execution.threadId &&
        run.requestId === null &&
        run.providerId === null &&
        run.providerSessionId === null &&
        run.turnId === null &&
        (run.state === "queued" || run.state === "cancelled"),
    )
  );
}

export function getAgentTeamTaskCancellation(
  db: DbQueryConnection,
  cancellationId: string,
) {
  return (
    db
      .select()
      .from(agentTeamTaskCancellations)
      .where(eq(agentTeamTaskCancellations.id, cancellationId))
      .get() ?? null
  );
}

function readyCancellationWhere() {
  return or(
    eq(agentTeamTaskCancellations.admissionProof, "not-admitted"),
    and(
      eq(agentTeamTaskCancellations.admissionProof, "requires-stop"),
      eq(agentTeamTaskCancellations.taskId, agentTeamTaskExecutions.taskId),
      eq(
        agentTeamTaskCancellations.taskGeneration,
        agentTeamTaskExecutions.taskGeneration,
      ),
      eq(
        agentTeamTaskCancellations.requestGeneration,
        agentTeamTaskExecutions.requestGeneration,
      ),
      eq(
        agentTeamTaskCancellations.stopRequestedAt,
        agentTeamTaskExecutions.stopRequestedAt,
      ),
      isNotNull(agentTeamTaskExecutions.stopSettledAt),
      isNotNull(agentTeamTaskExecutions.stopOutcome),
    ),
  );
}

function cancellationObservation(
  cancellation: CancellationRow,
  execution: typeof agentTeamTaskExecutions.$inferSelect | null,
): AgentTeamTaskCancellationObservation | null {
  if (cancellation.admissionProof === "not-admitted")
    return { ...cancellation, delivery: { kind: "not-admitted" } };
  if (
    execution === null ||
    execution.id !== cancellation.executionId ||
    execution.taskId !== cancellation.taskId ||
    execution.taskGeneration !== cancellation.taskGeneration ||
    execution.requestGeneration !== cancellation.requestGeneration ||
    cancellation.stopRequestedAt === null ||
    execution.stopRequestedAt !== cancellation.stopRequestedAt ||
    execution.stopSettledAt === null ||
    execution.stopOutcome === null
  )
    return null;
  return {
    ...cancellation,
    delivery: {
      kind: "stop-settled",
      executionId: execution.id,
      stopRequestedAt: cancellation.stopRequestedAt,
      settledAt: execution.stopSettledAt,
      outcome: execution.stopOutcome,
    },
  };
}

export function listReadyCancellationsForTasks(
  db: DbQueryConnection,
  taskIds: readonly string[],
  requestGeneration: number,
) {
  if (taskIds.length === 0) return [];
  return db
    .select({
      cancellation: agentTeamTaskCancellations,
      execution: agentTeamTaskExecutions,
    })
    .from(agentTeamTaskCancellations)
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskCancellations.taskId),
    )
    .leftJoin(
      agentTeamTaskExecutions,
      eq(agentTeamTaskExecutions.id, agentTeamTaskCancellations.executionId),
    )
    .where(
      and(
        inArray(agentTeamTaskCancellations.taskId, [...taskIds]),
        eq(
          agentTeamTaskCancellations.cancelledGeneration,
          agentTeamTasks.generation,
        ),
        eq(agentTeamTaskCancellations.requestGeneration, requestGeneration),
        eq(agentTeamTasks.status, "cancelled"),
        readyCancellationWhere(),
      ),
    )
    .orderBy(agentTeamTaskCancellations.id)
    .all()
    .flatMap(({ cancellation, execution }) => {
      const observation = cancellationObservation(cancellation, execution);
      return observation === null ? [] : [observation];
    });
}

export function listAgentTeamCancellationsForInput(
  db: DbQueryConnection,
  args: { inputId: string; afterCancellationId?: string; limit: number },
): AgentTeamTaskCancellationObservation[] {
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 100)
    throw new AgentTeamStateError("invalid", "Invalid cancellation page limit");
  const input = getAgentTeamManagedInput(db, args.inputId);
  if (!input || input.cancellationIds.length === 0) return [];
  return db
    .select({
      cancellation: agentTeamTaskCancellations,
      execution: agentTeamTaskExecutions,
    })
    .from(agentTeamTaskCancellations)
    .leftJoin(
      agentTeamTaskExecutions,
      eq(agentTeamTaskExecutions.id, agentTeamTaskCancellations.executionId),
    )
    .where(
      and(
        inArray(agentTeamTaskCancellations.id, input.cancellationIds),
        args.afterCancellationId === undefined
          ? undefined
          : gt(agentTeamTaskCancellations.id, args.afterCancellationId),
        readyCancellationWhere(),
      ),
    )
    .orderBy(agentTeamTaskCancellations.id)
    .limit(args.limit)
    .all()
    .flatMap(({ cancellation, execution }) => {
      const observation = cancellationObservation(cancellation, execution);
      return observation === null ? [] : [observation];
    });
}

export function getAgentTeamReadyYieldOutcomes(
  db: DbQueryConnection,
  input: typeof agentTeamManagedInputs.$inferSelect,
) {
  if (input.yieldRequestedAt === null || input.awaitedTaskIds.length === 0)
    return null;
  const run = db
    .select()
    .from(queuedTaskRuns)
    .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
    .get();
  if (
    run?.state !== "succeeded" ||
    run.requestId === null ||
    run.turnId === null ||
    run.providerId === null
  )
    return null;
  const parentExecution = db
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.id, input.executionId))
    .get();
  if (!parentExecution) return null;
  const children = db
    .select()
    .from(agentTeamTasks)
    .where(
      and(
        inArray(agentTeamTasks.id, input.awaitedTaskIds),
        eq(agentTeamTasks.parentTaskId, parentExecution.taskId),
      ),
    )
    .all();
  if (children.length !== input.awaitedTaskIds.length) return null;
  const cancellations = listReadyCancellationsForTasks(
    db,
    input.awaitedTaskIds,
    input.requestGeneration,
  );
  const cancellationByTask = new Map(
    cancellations.map((observation) => [observation.taskId, observation]),
  );
  const candidates = db
    .select({
      id: agentTeamTaskResults.id,
      taskId: agentTeamTaskResults.taskId,
      taskGeneration: agentTeamTaskResults.taskGeneration,
      terminalState: agentTeamTaskResults.terminalState,
      verdict: agentTeamTaskResults.verdict,
    })
    .from(agentTeamTaskResults)
    .where(
      and(
        inArray(agentTeamTaskResults.taskId, input.awaitedTaskIds),
        eq(agentTeamTaskResults.requestGeneration, input.requestGeneration),
      ),
    )
    .orderBy(agentTeamTaskResults.id)
    .all();
  const childById = new Map(children.map((child) => [child.id, child]));
  const results = candidates.filter((result) => {
    const child = childById.get(result.taskId)!;
    return (
      result.taskGeneration === child.generation ||
      result.taskGeneration ===
        cancellationByTask.get(result.taskId)?.taskGeneration
    );
  });
  const resultTasks = new Set(
    results
      .filter(
        (result) =>
          result.taskGeneration === childById.get(result.taskId)!.generation,
      )
      .map((result) => result.taskId),
  );
  return children.every(
    (child) => resultTasks.has(child.id) || cancellationByTask.has(child.id),
  )
    ? { results, cancellations, childCount: children.length }
    : null;
}

export function enqueueAgentTeamContinuationInTransaction(
  tx: DbTransaction,
  args: { yieldInputId: string },
) {
  const yieldInput = getAgentTeamManagedInput(tx, args.yieldInputId);
  if (!yieldInput)
    throw new AgentTeamStateError("not_found", "Managed yield not found");
  const { execution, task, request, ancestorRoleIds } = requireManagedInputLive(
    tx,
    yieldInput,
  );
  if (
    isAgentTeamControllerGraphDefinition(request.snapshot) &&
    task.parentTaskId === null
  )
    return null;
  const graph = graphWorkerContext(tx, task, request);
  if (graph === null) assertManualAgentTeamExecution(request.snapshot);
  else requireAgentTeamControllerManagedInputChain(tx, yieldInput.id);
  assertAgentTeamRequestAcceptsWork(tx, request.id);
  requireAgentTeamRoleAccountBinding(tx, {
    request,
    roleId: task.roleId,
    threadId: execution.threadId,
  });
  const key = "yield:" + yieldInput.id;
  const previous = tx
    .select()
    .from(agentTeamManagedInputs)
    .where(
      and(
        eq(agentTeamManagedInputs.executionId, execution.id),
        eq(agentTeamManagedInputs.idempotencyKey, key),
      ),
    )
    .get();
  if (previous) return { input: previous, execution, created: false };
  const outcomes = getAgentTeamReadyYieldOutcomes(tx, yieldInput);
  if (!outcomes) return null;
  if (graph !== null) {
    assertAgentTeamControllerYieldChildrenQuiescent(tx, yieldInput.id);
    if (graph.stage.id === task.id)
      settleAgentTeamControllerStageTransportInTransaction(tx, {
        inputId: yieldInput.id,
        now: Date.now(),
      });
  }
  const { results, cancellations, childCount } = outcomes;
  const thread = getThread(tx, execution.threadId);
  if (
    !thread ||
    thread.deletedAt !== null ||
    thread.archivedAt !== null ||
    thread.providerId !==
      request.snapshot.roles.find((role) => role.id === task.roleId)
        ?.providerId ||
    execution.stopRequestedAt !== null
  )
    throw new AgentTeamStateError(
      "stopped",
      "Parent execution is unavailable for continuation",
    );
  const id = "team_input_" + nanoid();
  if (graph === null)
    buildAgentTeamRoleInstructions({
      definition: request.snapshot,
      roleId: task.roleId,
      ancestorRoleIds,
    });
  const header = `Child result set ${id} covers ${childCount} awaited tasks and contains ${results.length} raw reports and ${cancellations.length} core cancellation observations. Cancellation takes precedence for cancelled tasks; preserved reports are historical and are not accepted automatically. Raw reports are not verified completion. Inspect every stored result before accepting it.\n`;
  const budget = 16_384 - header.length - 512;
  let excerpts = "";
  let shown = 0;
  for (const result of results) {
    const label = `\nResult ${result.id} (${result.terminalState}; ${result.verdict}):\n`;
    if (excerpts.length + label.length + 80 > budget) break;
    const output = tx
      .select({ output: agentTeamTaskResults.output })
      .from(agentTeamTaskResults)
      .where(eq(agentTeamTaskResults.id, result.id))
      .get()!.output;
    const remaining = budget - excerpts.length - label.length - 80;
    excerpts +=
      label +
      output.slice(0, remaining) +
      (output.length > remaining
        ? "\n[Excerpt truncated; inspect stored result.]"
        : "");
    shown += 1;
  }
  let shownCancellations = 0;
  for (const cancellation of cancellations) {
    const label = `\nCore cancellation ${cancellation.id} for task ${cancellation.taskId}: ${cancellation.delivery.kind === "not-admitted" ? "cancelled before any owned input was admitted; this is not a runtime Stop acknowledgement" : "captured runtime Stop settled with " + cancellation.delivery.outcome}.\n`;
    if (excerpts.length + label.length > budget) break;
    excerpts += label;
    shownCancellations += 1;
  }
  const text =
    header +
    excerpts +
    `\nInline excerpts: ${shown}/${results.length}. Remaining reports are omitted here and preserved in result set ${id}. Inline cancellations: ${shownCancellations}/${cancellations.length}; all cancellation IDs are preserved in this result set.`;
  const role = request.snapshot.roles.find(
    (candidate) => candidate.id === task.roleId,
  )!;
  const content: PromptInput[] = [{ type: "text", text, mentions: [] }];
  const launch =
    task.parentTaskId === null
      ? tx
          .select()
          .from(agentTeamChatLaunches)
          .where(eq(agentTeamChatLaunches.requestId, request.id))
          .get()
      : undefined;
  const payload = {
    providerId: role.providerId,
    providerSessionId: thread.providerSessionId,
    model: role.model,
    reasoningLevel: role.reasoningLevel,
    permissionMode: role.permissionMode,
    serviceTier: launch?.entryServiceTier ?? "default",
    providerSwitchPolicy: "manual" as const,
    content,
  };
  const queue = createQueuedThreadMessageInTransaction(tx, {
    ...payload,
    threadId: thread.id,
    dependsOnQueuedMessageIds: [],
    waitingOn: null,
    sendAt: null,
    payload: {
      kind: "inline",
      ...(launch === undefined
        ? {}
        : { clientLanguage: launch.clientLanguage }),
    },
    systemNotice: null,
    deliveryMode: "queue",
  });
  const input = tx
    .insert(agentTeamManagedInputs)
    .values({
      id,
      executionId: execution.id,
      queuedMessageId: queue.id,
      kind: "child-results",
      idempotencyKey: key,
      taskGeneration: yieldInput.taskGeneration,
      requestGeneration: yieldInput.requestGeneration,
      queuedContentHash: queuedExecutionHash(payload),
      awaitedTaskIds: [],
      resultIds: results.map((result) => result.id),
      cancellationIds: cancellations.map((cancellation) => cancellation.id),
      yieldRequestedAt: null,
      createdAt: Date.now(),
    })
    .returning()
    .get();
  tx.update(agentTeamTasks)
    .set({ status: "queued", updatedAt: Date.now() })
    .where(eq(agentTeamTasks.id, task.id))
    .run();
  if (graph?.compiled.version === "controller-fanout-v1")
    bindAgentTeamControllerStageContinuationInTransaction(tx, input.id);
  return { input, execution, created: true };
}

export function listAgentTeamResultsForInput(
  db: DbQueryConnection,
  args: { inputId: string; afterResultId?: string; limit: number },
) {
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 100)
    throw new AgentTeamStateError("invalid", "Invalid result page limit");
  const input = getAgentTeamManagedInput(db, args.inputId);
  if (!input || input.resultIds.length === 0) return [];
  return db
    .select()
    .from(agentTeamTaskResults)
    .where(
      and(
        inArray(agentTeamTaskResults.id, input.resultIds),
        args.afterResultId === undefined
          ? undefined
          : gt(agentTeamTaskResults.id, args.afterResultId),
      ),
    )
    .orderBy(agentTeamTaskResults.id)
    .limit(args.limit)
    .all();
}

function parseResultEvidence(evidence: {
  summary: string;
  references: string[];
}) {
  if (
    typeof evidence.summary !== "string" ||
    evidence.summary.length < 1 ||
    evidence.summary.length > 4000 ||
    !Array.isArray(evidence.references) ||
    evidence.references.length < 1 ||
    evidence.references.length > 100 ||
    evidence.references.some(
      (reference) =>
        typeof reference !== "string" ||
        reference.length < 1 ||
        reference.length > 1000,
    ) ||
    Object.keys(evidence).some(
      (key) => key !== "summary" && key !== "references",
    )
  )
    throw new AgentTeamStateError(
      "invalid",
      "Invalid result verification evidence",
    );
  return { summary: evidence.summary, references: [...evidence.references] };
}

export function verifyAgentTeamResultInTransaction(
  tx: DbTransaction,
  args: {
    resultId: string;
    verdict: "accepted" | "rejected";
    outcome?: "success" | "failure";
    evidence: { summary: string; references: string[] };
    verifier: { kind: "owner" } | { kind: "managed-input"; inputId: string };
  },
) {
  const evidence = parseResultEvidence(args.evidence);
  const result = tx
    .select()
    .from(agentTeamTaskResults)
    .where(eq(agentTeamTaskResults.id, args.resultId))
    .get();
  if (!result)
    throw new AgentTeamStateError("not_found", "Managed result not found");
  assertAgentTeamControllerVerificationAuthority(tx, args);
  if (result.verdict !== "unverified") {
    if (
      result.verdict !== args.verdict ||
      JSON.stringify(result.evidence) !== JSON.stringify(evidence) ||
      result.verifierKind !== args.verifier.kind ||
      result.verifierInputId !==
        (args.verifier.kind === "owner" ? null : args.verifier.inputId)
    )
      throw new AgentTeamStateError(
        "conflict",
        "Result verdict cannot be replaced",
      );
    return result;
  }
  const original = getAgentTeamManagedInput(tx, result.inputId)!;
  const target = requireManagedInputLive(tx, original);
  if (args.verifier.kind === "managed-input") {
    const input = getAgentTeamManagedInput(tx, args.verifier.inputId);
    if (!input)
      throw new AgentTeamStateError("not_found", "Verifier input not found");
    const parent = requireManagedInputLive(tx, input);
    const run = tx
      .select()
      .from(queuedTaskRuns)
      .where(eq(queuedTaskRuns.queuedMessageId, input.queuedMessageId))
      .get();
    if (
      input.kind !== "child-results" ||
      !input.resultIds.includes(result.id) ||
      target.task.parentTaskId !== parent.task.id ||
      target.request.id !== parent.request.id ||
      run?.state !== "running" ||
      run.requestId === null ||
      run.turnId === null ||
      run.providerId === null
    )
      throw new AgentTeamStateError(
        "invalid",
        "Only the admitted immediate parent continuation can verify this result",
      );
    const parentThread = getThread(tx, parent.execution.threadId);
    if (
      !parentThread ||
      parentThread.status !== "active" ||
      parentThread.archivedAt !== null ||
      parentThread.deletedAt !== null ||
      parentThread.providerId !== run?.providerId ||
      parentThread.providerSessionId !== run.providerSessionId
    )
      throw new AgentTeamStateError(
        "stopped",
        "Verifier provider session is no longer current",
      );
  }
  recordAgentTeamControllerVerificationInTransaction(tx, args);
  const updated = tx
    .update(agentTeamTaskResults)
    .set({
      verdict: args.verdict,
      evidence,
      verifierKind: args.verifier.kind,
      verifierInputId:
        args.verifier.kind === "owner" ? null : args.verifier.inputId,
      verifiedAt: Date.now(),
    })
    .where(
      and(
        eq(agentTeamTaskResults.id, result.id),
        eq(agentTeamTaskResults.verdict, "unverified"),
      ),
    )
    .returning()
    .get();
  if (!updated)
    throw new AgentTeamStateError("conflict", "Result verdict changed");
  const status =
    args.verdict === "rejected"
      ? "failed"
      : result.terminalState === "succeeded"
        ? "completed"
        : result.terminalState === "failed"
          ? "failed"
          : "cancelled";
  tx.update(agentTeamTasks)
    .set({ status, updatedAt: Date.now() })
    .where(eq(agentTeamTasks.id, target.task.id))
    .run();
  if (target.task.parentTaskId === null)
    tx.update(agentTeamRequests)
      .set({ status, updatedAt: Date.now() })
      .where(eq(agentTeamRequests.id, target.request.id))
      .run();
  return updated;
}

function managedTerminalRows(db: DbQueryConnection) {
  return db
    .select({
      input: agentTeamManagedInputs,
      execution: agentTeamTaskExecutions,
      task: agentTeamTasks,
      run: queuedTaskRuns,
    })
    .from(agentTeamManagedInputs)
    .innerJoin(
      agentTeamTaskExecutions,
      eq(agentTeamTaskExecutions.id, agentTeamManagedInputs.executionId),
    )
    .innerJoin(
      agentTeamTasks,
      eq(agentTeamTasks.id, agentTeamTaskExecutions.taskId),
    )
    .innerJoin(
      agentTeamRequests,
      eq(agentTeamRequests.id, agentTeamTasks.requestId),
    )
    .innerJoin(
      queuedTaskRuns,
      and(
        eq(
          queuedTaskRuns.queuedMessageId,
          agentTeamManagedInputs.queuedMessageId,
        ),
        eq(queuedTaskRuns.threadId, agentTeamTaskExecutions.threadId),
      ),
    );
}

function managedTerminalWhere() {
  return and(
    inArray(queuedTaskRuns.state, ["succeeded", "failed", "cancelled"]),
    isNotNull(queuedTaskRuns.requestId),
    isNotNull(queuedTaskRuns.providerId),
    or(
      isNotNull(queuedTaskRuns.turnId),
      inArray(queuedTaskRuns.state, ["failed", "cancelled"]),
    ),
    eq(agentTeamManagedInputs.taskGeneration, agentTeamTasks.generation),
    eq(agentTeamManagedInputs.requestGeneration, agentTeamRequests.generation),
  );
}

export function listAgentTeamTerminalInputsForThread(
  db: DbQueryConnection,
  args: { threadId: string },
) {
  return managedTerminalRows(db)
    .where(
      and(
        eq(agentTeamTaskExecutions.threadId, args.threadId),
        managedTerminalWhere(),
      ),
    )
    .orderBy(agentTeamManagedInputs.createdAt, agentTeamManagedInputs.id)
    .all();
}

type ManagedReconciliationPosition = { at: number; id: string };
const managedReconciliationScans = new WeakMap<
  DbQueryConnection,
  {
    after: ManagedReconciliationPosition | null;
    through: ManagedReconciliationPosition;
  }
>();
export function listAgentTeamInputsNeedingReconciliation(
  db: DbQueryConnection,
  args: { limit: number; excludeInputIds?: readonly string[] },
) {
  if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 1000)
    throw new AgentTeamStateError(
      "invalid",
      "Invalid managed reconciliation limit",
    );
  const connection = rootConnectionOf(db) ?? db;
  let range = managedReconciliationScans.get(connection);
  const load = (
    after: ManagedReconciliationPosition | null,
    through: ManagedReconciliationPosition | null,
    last: boolean,
  ) =>
    managedTerminalRows(db)
      .leftJoin(
        events,
        and(
          eq(events.threadId, agentTeamTaskExecutions.threadId),
          eq(events.turnId, queuedTaskRuns.turnId),
          eq(events.scopeKind, "turn"),
          eq(events.providerId, queuedTaskRuns.providerId),
          sql`${events.providerSessionId} IS ${queuedTaskRuns.providerSessionId}`,
          eq(events.type, "item/completed"),
          eq(events.itemKind, "agentMessage"),
          isNull(events.parentToolCallId),
          eq(queuedTaskRuns.state, "succeeded"),
          isNull(agentTeamManagedInputs.yieldRequestedAt),
        ),
      )
      .where(
        and(
          managedTerminalWhere(),
          after === null
            ? undefined
            : sql`(${agentTeamManagedInputs.createdAt} > ${after.at} OR (${agentTeamManagedInputs.createdAt} = ${after.at} AND ${agentTeamManagedInputs.id} > ${after.id}))`,
          through === null
            ? undefined
            : sql`(${agentTeamManagedInputs.createdAt} < ${through.at} OR (${agentTeamManagedInputs.createdAt} = ${through.at} AND ${agentTeamManagedInputs.id} <= ${through.id}))`,
          sql`NOT EXISTS (SELECT 1 FROM agent_team_graph_decisions handled JOIN agent_team_graph_scopes scope ON scope.id = handled.scope_id WHERE scope.graph_version = 2 AND handled.target_kind = 'control' AND handled.kind <> 'finalize' AND handled.state = 'bound' AND handled.capacity_state = 'released' AND handled.target_input_id = ${agentTeamManagedInputs.id} AND handled.target_task_id = ${agentTeamTasks.id} AND handled.target_task_generation = ${agentTeamManagedInputs.taskGeneration} AND handled.request_generation = ${agentTeamManagedInputs.requestGeneration} AND handled.target_thread_id = ${agentTeamTaskExecutions.threadId} AND handled.target_queued_message_id = ${agentTeamManagedInputs.queuedMessageId})`,
          notInArray(agentTeamTasks.status, [
            "completed",
            "failed",
            "cancelled",
          ]),
          notInArray(agentTeamRequests.status, [
            "completed",
            "failed",
            "cancelled",
          ]),
          args.excludeInputIds === undefined ||
            args.excludeInputIds.length === 0
            ? undefined
            : notInArray(agentTeamManagedInputs.id, [...args.excludeInputIds]),
          or(
            sql`EXISTS (SELECT 1 FROM agent_team_graph_decisions held JOIN agent_team_graph_scopes scope ON scope.id = held.scope_id LEFT JOIN agent_team_task_results result ON result.input_id = ${agentTeamManagedInputs.id} JOIN threads quiet ON quiet.id = held.target_thread_id WHERE scope.graph_version = 2 AND ((held.target_kind = 'control' AND held.kind IN ('bootstrap','review','finalize')) OR (held.target_kind = 'stage' AND (result.input_id IS NOT NULL OR ${agentTeamManagedInputs.yieldRequestedAt} IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM agent_team_managed_inputs next WHERE next.execution_id = ${agentTeamManagedInputs.executionId} AND next.idempotency_key = 'yield:' || ${agentTeamManagedInputs.id}))) AND held.state = 'bound' AND held.capacity_state = 'held' AND ((held.target_kind = 'control' AND held.target_input_id = ${agentTeamManagedInputs.id}) OR (held.target_kind = 'stage' AND held.target_task_id = ${agentTeamTaskExecutions.taskId} AND held.target_thread_id = ${agentTeamTaskExecutions.threadId})) AND quiet.status IN ('idle','pending') AND NOT EXISTS (SELECT 1 FROM queued_thread_messages queued WHERE queued.thread_id = quiet.id) AND NOT EXISTS (SELECT 1 FROM thread_turn_requests request WHERE request.thread_id = quiet.id) AND NOT EXISTS (SELECT 1 FROM thread_run_dispatches dispatch WHERE dispatch.thread_id = quiet.id AND dispatch.state = 'uncertain') AND NOT EXISTS (SELECT 1 FROM thread_run_states state WHERE state.thread_id = quiet.id AND (state.held_turn_id IS NOT NULL OR (state.stop_requested_at IS NOT NULL AND state.stop_acked_at IS NULL))) AND NOT EXISTS (SELECT 1 FROM queued_task_runs active WHERE active.thread_id = quiet.id AND active.state NOT IN ('succeeded','failed','cancelled')))`,
            and(
              or(
                isNull(agentTeamManagedInputs.yieldRequestedAt),
                inArray(queuedTaskRuns.state, ["failed", "cancelled"]),
              ),
              or(
                inArray(queuedTaskRuns.state, ["failed", "cancelled"]),
                isNotNull(events.id),
              ),
              sql`NOT EXISTS (SELECT 1 FROM agent_team_task_results result WHERE result.task_id = ${agentTeamTasks.id} AND result.task_generation = ${agentTeamManagedInputs.taskGeneration})`,
            ),
            and(
              isNotNull(agentTeamManagedInputs.yieldRequestedAt),
              eq(queuedTaskRuns.state, "succeeded"),
              sql`json_array_length(${agentTeamManagedInputs.awaitedTaskIds}) > 0`,
              sql`NOT EXISTS (SELECT 1 FROM agent_team_managed_inputs continuation WHERE continuation.execution_id = ${agentTeamManagedInputs.executionId} AND continuation.idempotency_key = 'yield:' || ${agentTeamManagedInputs.id})`,
              sql`NOT EXISTS (SELECT 1 FROM json_each(${agentTeamManagedInputs.awaitedTaskIds}) awaited WHERE NOT EXISTS (SELECT 1 FROM agent_team_task_results result JOIN agent_team_tasks child ON child.id = result.task_id WHERE result.task_id = awaited.value AND result.task_generation = child.generation AND result.request_generation = ${agentTeamManagedInputs.requestGeneration}) AND NOT EXISTS (SELECT 1 FROM agent_team_task_cancellations cancellation JOIN agent_team_tasks child ON child.id = cancellation.task_id LEFT JOIN agent_team_task_executions stopped ON stopped.id = cancellation.execution_id WHERE cancellation.task_id = awaited.value AND child.status = 'cancelled' AND cancellation.cancelled_generation = child.generation AND cancellation.request_generation = ${agentTeamManagedInputs.requestGeneration} AND (cancellation.admission_proof = 'not-admitted' OR (stopped.task_id = cancellation.task_id AND stopped.task_generation = cancellation.task_generation AND stopped.request_generation = cancellation.request_generation AND stopped.stop_requested_at = cancellation.stop_requested_at AND stopped.stop_settled_at IS NOT NULL AND stopped.stop_outcome IS NOT NULL))))`,
            ),
          ),
        ),
      )
      .groupBy(agentTeamManagedInputs.id)
      .orderBy(
        last
          ? desc(agentTeamManagedInputs.createdAt)
          : agentTeamManagedInputs.createdAt,
        last ? desc(agentTeamManagedInputs.id) : agentTeamManagedInputs.id,
      )
      .limit(last ? 1 : args.limit)
      .all();
  const begin = () => {
    const last = load(null, null, true)[0]?.input;
    return last === undefined
      ? undefined
      : { after: null, through: { at: last.createdAt, id: last.id } };
  };
  range ??= begin();
  if (range === undefined) {
    managedReconciliationScans.delete(connection);
    return [];
  }
  let rows = load(range.after, range.through, false);
  if (rows.length === 0 && range.after !== null) {
    range = begin();
    if (range === undefined) {
      managedReconciliationScans.delete(connection);
      return [];
    }
    rows = load(null, range.through, false);
  }
  const last = rows.at(-1)?.input;
  if (
    last === undefined ||
    rows.length < args.limit ||
    (last.createdAt === range.through.at && last.id === range.through.id)
  )
    managedReconciliationScans.delete(connection);
  else
    managedReconciliationScans.set(connection, {
      after: { at: last.createdAt, id: last.id },
      through: range.through,
    });
  return rows;
}

export function getAgentTeamExecutionByThread(
  db: DbQueryConnection,
  threadId: string,
) {
  return (
    db
      .select()
      .from(agentTeamTaskExecutions)
      .where(eq(agentTeamTaskExecutions.threadId, threadId))
      .get() ?? null
  );
}

function assertAgentTeamExecutionPlacement(
  db: DbQueryConnection,
  request: typeof agentTeamRequests.$inferSelect,
  roleId: string,
  placement:
    | { environmentId: string | null; hostId: string | null }
    | undefined,
) {
  const expected = requireAgentTeamWorkspace(db, request, roleId);
  if (
    request.originEnvironmentId !== null &&
    (placement?.environmentId !== expected.environmentId ||
      placement?.hostId !== expected.hostId)
  )
    throw new AgentTeamStateError(
      "invalid",
      "The team execution moved from the accepted origin placement",
    );
}

export function getAgentTeamRuntimeContext(
  db: DbQueryConnection,
  threadId: string,
) {
  const execution = getAgentTeamExecutionByThread(db, threadId);
  if (execution === null) return null;
  if (execution.stopRequestedAt !== null)
    throw new AgentTeamStateError(
      "stopped",
      "Managed execution has a Stop intent",
    );
  const context = requireLiveAgentTeamTask(db, {
    taskId: execution.taskId,
    taskGeneration: execution.taskGeneration,
    requestGeneration: execution.requestGeneration,
  });
  requireAgentTeamRoleAccountBinding(db, {
    request: context.request,
    roleId: context.task.roleId,
    threadId,
  });
  if (context.request.originEnvironmentId !== null) {
    const placement = db
      .select({
        environmentId: threads.environmentId,
        hostId: environments.hostId,
      })
      .from(threads)
      .leftJoin(environments, eq(environments.id, threads.environmentId))
      .where(eq(threads.id, execution.threadId))
      .get();
    assertAgentTeamExecutionPlacement(db, context.request, context.task.roleId, placement);
  }
  return { execution, ...context };
}

export function getAgentTeamExecutionByTask(
  db: DbQueryConnection,
  taskId: string,
) {
  const executions = db
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.taskId, taskId))
    .limit(2)
    .all();
  const execution = executions[0] ?? null;
  if (executions.length > 1 || (execution !== null && execution.attempt !== 1))
    throw new AgentTeamStateError(
      "conflict",
      "Team task has ambiguous execution history",
    );
  return execution;
}

export function archiveAgentTeamDefinition(db: DbConnection, args: { projectId: string; teamId: string; expectedRevision: number }) {
  return db.transaction((tx) => {
    const team = getAgentTeam(tx, args.teamId);
    if (!team || team.projectId !== args.projectId || team.archivedAt !== null)
      throw new AgentTeamStateError("not_found", "Team not found");
    if (team.revision !== args.expectedRevision)
      throw new AgentTeamStateError("conflict", "Team revision changed");
    const binding = tx.select().from(projectAgentTeamBindings).where(eq(projectAgentTeamBindings.projectId, args.projectId)).get();
    if (binding?.teamId === args.teamId)
      throw new AgentTeamStateError("conflict", "Detach the team before archiving it");
    tx.update(agentTeams).set({ archivedAt: Date.now(), updatedAt: Date.now() }).where(and(eq(agentTeams.id, args.teamId), eq(agentTeams.revision, args.expectedRevision), isNull(agentTeams.archivedAt))).run();
    return { teamId: args.teamId, revision: team.revision, archived: true as const };
  }, { behavior: "immediate" });
}
