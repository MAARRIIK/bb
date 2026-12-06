import { createHash } from "node:crypto";
import { nanoid } from "nanoid";
import {
  and,
  count,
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
  assertAgentTeamDelegation,
  buildAgentTeamRoleInstructions,
  permissionModeRank,
  promptInputSchema,
  type AgentTeamDefinition,
  type PermissionMode,
  type PromptInput,
} from "@bb/domain";
import type {
  DbConnection,
  DbQueryConnection,
  DbTransaction,
} from "../connection.js";
import { createQueuedThreadMessageInTransaction } from "./queued-thread-messages.js";
import { cancelQueuedTaskRunsInTransaction } from "./queued-task-runs.js";
import {
  agentTeams,
  projectAgentTeamBindings,
  agentTeamRequests,
  agentTeamTasks,
  agentTeamTaskExecutions,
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
  return row
    ? { ...row, snapshot: agentTeamDefinitionSchema.parse(row.snapshot) }
    : null;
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
    teamId: string;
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
      const team = getAgentTeam(tx, args.teamId);
      if (
        !team ||
        team.projectId !== args.projectId ||
        team.archivedAt !== null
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

export function acceptAgentTeamRequestInTransaction(
  tx: DbTransaction,
  args: {
    projectId: string;
    originThreadId: string;
    originRequestId: string;
    idempotencyKey: string;
    input: PromptInput[];
    permissionCeiling: PermissionMode;
  },
) {
  requireToken(args.originRequestId);
  requireToken(args.idempotencyKey);
  const input = args.input.map((item) => promptInputSchema.parse(item));
  if (input.length === 0)
    throw new AgentTeamStateError("invalid", "A team request needs input");
  const origin = tx
    .select()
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
    .get();
  if (!origin)
    throw new AgentTeamStateError("not_found", "Origin conversation not found");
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
  const binding = tx
    .select()
    .from(projectAgentTeamBindings)
    .where(eq(projectAgentTeamBindings.projectId, args.projectId))
    .get();
  const team = binding ? getAgentTeam(tx, binding.teamId) : null;
  if (!team || team.projectId !== args.projectId || team.archivedAt !== null) {
    throw new AgentTeamStateError(
      "not_found",
      "No team is attached to this project",
    );
  }
  const snapshot = team.definition;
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
  const now = Date.now();
  const requestId = "team_request_" + nanoid();
  tx.insert(agentTeamRequests)
    .values({
      id: requestId,
      projectId: args.projectId,
      teamId: team.id,
      originThreadId: args.originThreadId,
      originRequestId: args.originRequestId,
      idempotencyKey: args.idempotencyKey,
      input,
      payloadHash,
      snapshot,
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

function requireLiveAgentTeamTask(
  tx: DbTransaction,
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
  assertAgentTeamDelegation({
    definition: request.snapshot,
    parentRoleId: parent.roleId,
    childRoleId: args.roleId,
    depth: parent.depth + 1,
    permissionCeiling: parent.permissionCeiling,
  });
  buildAgentTeamRoleInstructions({
    definition: request.snapshot,
    roleId: args.roleId,
    ancestorRoleIds: [...ancestorRoleIds, parent.roleId],
  });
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

export function assertAgentTeamTaskQueueInTransaction(
  tx: DbTransaction,
  queuedMessageId: string,
) {
  const execution = tx
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.queuedMessageId, queuedMessageId))
    .get();
  if (!execution) return null;
  const { task, request } = requireLiveAgentTeamTask(tx, {
    taskId: execution.taskId,
    taskGeneration: execution.taskGeneration,
    requestGeneration: execution.requestGeneration,
  });
  const queue = tx
    .select()
    .from(queuedThreadMessages)
    .innerJoin(threads, eq(threads.id, queuedThreadMessages.threadId))
    .innerJoin(
      queuedTaskRuns,
      eq(queuedTaskRuns.queuedMessageId, queuedThreadMessages.id),
    )
    .where(eq(queuedThreadMessages.id, queuedMessageId))
    .get();
  const role = request.snapshot.roles.find(
    (candidate) => candidate.id === task.roleId,
  )!;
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
  const content = zodQueueContent(queue.queued_thread_messages.content);
  const hash = queuedExecutionHash({
    ...queue.queued_thread_messages,
    content,
  });
  if (hash !== execution.queuedContentHash) {
    throw new AgentTeamStateError(
      "conflict",
      "The queued team execution was modified",
    );
  }
  return { execution, task, request };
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
    if (
      args.queuedMessageIds.length > 0 &&
      tx
        .select({ id: agentTeamTaskExecutions.id })
        .from(agentTeamTaskExecutions)
        .where(
          inArray(agentTeamTaskExecutions.queuedMessageId, [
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
  if (
    args.queuedMessageIds.length !== 1 ||
    args.queuedMessageIds[0] !== owned.queuedMessageId
  ) {
    throw new AgentTeamStateError(
      "invalid",
      "Managed execution requires its exact queued input",
    );
  }
  const context = assertAgentTeamTaskQueueInTransaction(
    tx,
    owned.queuedMessageId,
  );
  if (!context) {
    throw new AgentTeamStateError(
      "invalid",
      "Managed execution is unavailable",
    );
  }
  if (
    args.effectiveExecution !== undefined &&
    queuedExecutionHash(args.effectiveExecution) !== owned.queuedContentHash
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
): "team" | "parent" | null {
  const context = assertAgentTeamDispatchInTransaction(tx, args);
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
    if (
      active.filter((row) => row.parentTaskId === context.task.parentTaskId)
        .length >= parentRole.delegation.maxConcurrentChildren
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
  const existing = tx
    .select()
    .from(agentTeamTaskExecutions)
    .where(eq(agentTeamTaskExecutions.taskId, task.id))
    .get();
  if (existing) {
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
  const content: PromptInput[] =
    task.parentTaskId === null
      ? request.input
      : [{ type: "text", text: task.prompt, mentions: [] }];
  const payload = {
    providerId: role.providerId,
    model: role.model,
    reasoningLevel: role.reasoningLevel,
    permissionMode: role.permissionMode,
    serviceTier: "default",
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
    payload: { kind: "inline" },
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
  tx.update(agentTeamTasks)
    .set({ status: "queued", updatedAt: Date.now() })
    .where(eq(agentTeamTasks.id, task.id))
    .run();
  return execution;
}

export function cancelAgentTeamTaskTree(
  db: DbConnection,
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
  return db.transaction(
    (tx) => {
      const root = getAgentTeamTask(tx, args.taskId);
      if (!root)
        throw new AgentTeamStateError("not_found", "Team task not found");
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
      tx.update(agentTeamTasks)
        .set({
          status: "cancelled",
          generation: sql`${agentTeamTasks.generation} + 1`,
          updatedAt: Date.now(),
        })
        .where(
          and(
            inArray(agentTeamTasks.id, ids),
            notInArray(agentTeamTasks.status, [
              "completed",
              "failed",
              "cancelled",
            ]),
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
          queuedMessageIds: [execution.queuedMessageId],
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
      args.beforeCommit?.({ tx, executions });
      return {
        taskIds: ids,
        threadIds: executions.map((execution) => execution.threadId),
        executions,
      };
    },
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
        isNull(agentTeamTaskExecutions.stopSettledAt),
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
