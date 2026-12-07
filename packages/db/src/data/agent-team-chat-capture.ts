import { getManagedAgentTeamThreadOwner } from "./agent-team-graph.js";
import { getAgentTeamChatOriginProvisioningIdForCapture } from "./agent-team-chat-environments.js";
import { getPublicThreadMessageMutationIdentity } from "./thread-message-mutations.js";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { nanoid } from "nanoid";
import { and, eq, isNull } from "drizzle-orm";
import {
  agentTeamChatIdentifierSchema,
  agentTeamChatInputSchema,
  agentTeamDefinitionSchema,
  isAgentTeamGraphDefinition,
  buildAgentTeamRoleInstructions,
  canonicalProjectAttachmentPath,
  isStandaloneBuiltinClearCommand,
  pathLooksRuntimeReadable,
  type JsonObject,
  permissionModeSchema,
  providerAccountBindingSnapshotSchema,
  queuedMessageDeliveryModeSchema,
  queuedMessageDependencyIdsSchema,
  resolvedInterfaceLanguageSchema,
  threadProvisionEnvironmentIntentSchema,
  type AgentTeamChatVisiblePromptInput,
  type AgentTeamDefinition,
  type PermissionMode,
  type ProviderAccountBindingSnapshot,
  type QueuedMessageDeliveryMode,
  type ResolvedInterfaceLanguage,
  type ThreadProvisionEnvironmentIntent,
} from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import { createQueuedThreadMessageId } from "../ids.js";
import {
  agentTeamChatIntents,
  agentTeamChatSourceAttachmentRefs,
  environments,
  hosts,
  projectAgentTeamBindings,
  projects,
  threadMessageMutations,
  threads,
} from "../schema.js";
import {
  getAgentTeamChatIntent,
  getThreadMessageMutationReplay,
  hashAgentTeamChatInput,
  hashAgentTeamChatRoute,
  hashAgentTeamControllerGraphChatRoute,
  getAgentTeamControllerGraphChatRoutePin,
  type AgentTeamControllerGraphChatCompilerVersion,
  type AgentTeamChatIntentRow,
  type ThreadMessageMutationRow,
} from "./agent-team-chat-intents.js";
import { AgentTeamStateError, getAgentTeam } from "./agent-teams.js";
import { getProjectAttachmentBackfill } from "./project-attachment-backfill.js";
import { getProjectAttachment } from "./project-attachments.js";
import {
  assertProviderAccountBindingCurrent,
  ProviderAccountBindingStateError,
} from "./provider-account-bindings.js";
import {
  createQueuedThreadMessageInTransaction,
  getQueuedThreadMessage,
  type QueuedThreadMessageRow,
} from "./queued-thread-messages.js";

export type CaptureSource = {
  input: AgentTeamChatVisiblePromptInput[];
  deliveryMode: QueuedMessageDeliveryMode;
  sendAt: number | null;
  dependsOnQueuedMessageIds: string[];
  clientLanguage: ResolvedInterfaceLanguage | null;
  permissionCeiling: PermissionMode;
  serviceTier: string;
  requestedEnvironmentIntent: ThreadProvisionEnvironmentIntent | null;
};

type CaptureCommand = {
  requestIdentity?: JsonObject;
  identity: {
    operation: "create" | "send" | "queue-create";
    clientMutationId: string;
  };
  projectId: string;
  originThreadId: string;
  clientMessageId: string;
  source: CaptureSource;
};

export type CaptureRoute = {
  snapshot: AgentTeamDefinition;
  roleAccountBindings: Record<string, ProviderAccountBindingSnapshot>;
  originHostId: string;
  originEnvironmentIntent: ThreadProvisionEnvironmentIntent;
};

type CaptureReplay = {
  kind: "replayed";
  mutation: ThreadMessageMutationRow;
  intent: AgentTeamChatIntentRow | null;
  queuedMessage: QueuedThreadMessageRow | null;
};

type CaptureResult =
  | CaptureReplay
  | {
      kind: "created";
      mutation: ThreadMessageMutationRow;
      intent: AgentTeamChatIntentRow;
      queuedMessage: QueuedThreadMessageRow;
    };

function invalid(message: string): never {
  throw new AgentTeamStateError("invalid", message);
}

function requireIdentifier(value: string): void {
  if (!agentTeamChatIdentifierSchema.safeParse(value).success)
    invalid("Invalid team chat capture identity");
}

function parseSource(source: CaptureSource): CaptureSource {
  const input = agentTeamChatInputSchema.safeParse(source.input);
  const deliveryMode = queuedMessageDeliveryModeSchema.safeParse(
    source.deliveryMode,
  );
  const permissionCeiling = permissionModeSchema.safeParse(
    source.permissionCeiling,
  );
  const clientLanguage = resolvedInterfaceLanguageSchema
    .nullable()
    .safeParse(source.clientLanguage);
  if (
    !input.success ||
    !deliveryMode.success ||
    !permissionCeiling.success ||
    !clientLanguage.success
  )
    invalid("Invalid team chat capture source");
  requireIdentifier(source.serviceTier);
  if (
    source.sendAt !== null &&
    (!Number.isSafeInteger(source.sendAt) || source.sendAt < 0)
  )
    invalid("Invalid team chat capture schedule");
  const dependencies = queuedMessageDependencyIdsSchema.safeParse(
    source.dependsOnQueuedMessageIds,
  );
  if (!dependencies.success) invalid("Invalid team chat capture dependencies");
  for (const id of dependencies.data) requireIdentifier(id);
  let requestedEnvironmentIntent: ThreadProvisionEnvironmentIntent | null = null;
  if (source.requestedEnvironmentIntent !== null) {
    const environment = threadProvisionEnvironmentIntentSchema.safeParse(
      source.requestedEnvironmentIntent,
    );
    if (!environment.success)
      invalid("Invalid team chat requested environment");
    requestedEnvironmentIntent = environment.data;
  }
  return {
    input: input.data,
    deliveryMode: deliveryMode.data,
    sendAt: source.sendAt,
    dependsOnQueuedMessageIds: dependencies.data,
    clientLanguage: clientLanguage.data,
    permissionCeiling: permissionCeiling.data,
    serviceTier: source.serviceTier,
    requestedEnvironmentIntent,
  };
}

function captureIdentity(command: CaptureCommand) {
  requireIdentifier(command.identity.clientMutationId);
  requireIdentifier(command.projectId);
  requireIdentifier(command.clientMessageId);
  if (!["create", "send", "queue-create"].includes(command.identity.operation))
    invalid("Invalid team chat capture operation");
  if (command.identity.operation !== "create")
    requireIdentifier(command.originThreadId);
  if (command.requestIdentity !== undefined)
    return getPublicThreadMessageMutationIdentity({
      operation: command.identity.operation,
      projectId: command.projectId,
      originThreadId: command.originThreadId,
      clientMutationId: command.identity.clientMutationId,
      clientMessageId: command.clientMessageId,
      requestIdentity: command.requestIdentity,
    });
  const source = parseSource(command.source);
  const scopeKey =
    command.identity.operation === "create"
      ? "project:" + command.projectId
      : "thread:" + command.originThreadId;
  const mutationHash = createHash("sha256")
    .update(
      JSON.stringify(
        {
          operation: command.identity.operation,
          projectId: command.projectId,
          originThreadId:
            command.identity.operation === "create"
              ? null
              : command.originThreadId,
          clientMessageId: command.clientMessageId,
          source,
        },
        (_key, value: unknown) => {
          if (
            value !== null &&
            typeof value === "object" &&
            !Array.isArray(value)
          )
            return Object.fromEntries(
              Object.entries(value).sort(([left], [right]) =>
                left < right ? -1 : left > right ? 1 : 0,
              ),
            );
          return value;
        },
      ),
    )
    .digest("hex");
  return { scopeKey, mutationHash };
}

function findCaptureReplay(
  db: DbQueryConnection,
  command: CaptureCommand,
  identity: ReturnType<typeof captureIdentity>,
): CaptureReplay | null {
  const replay = getThreadMessageMutationReplay(db, {
    scopeKey: identity.scopeKey,
    clientMutationId: command.identity.clientMutationId,
    operation: command.identity.operation,
    mutationHash: identity.mutationHash,
  });
  if (replay === null) return null;
  if (
    replay.mutation.targetKind === "provider" &&
    replay.mutation.reservationState !== null &&
    replay.mutation.reservationState !== "committed"
  )
    throw new AgentTeamStateError(
      "stopped",
      "Provider mutation reservation is still pending or uncertain",
    );
  const intent = replay.intent;
  if (intent === null)
    return {
      kind: "replayed",
      mutation: replay.mutation,
      intent: null,
      queuedMessage: null,
    };
  const queued = getQueuedThreadMessage(db, intent.queuedMessageId);
  const queuedMessage = queued?.targetKind === "team" && queued.teamIntentId === intent.id
    ? queued
    : null;
  if (queuedMessage !== null && (
    queuedMessage.threadId !== intent.originThreadId ||
    queuedMessage.routeHash !== intent.routeHash ||
    queuedMessage.content !== JSON.stringify(intent.sourceInput)
  ))
    invalid("The captured team queue payload is inconsistent");
  return { kind: "replayed", mutation: replay.mutation, intent, queuedMessage };
}

export function getAgentTeamChatCaptureReplay(
  db: DbQueryConnection,
  command: CaptureCommand,
): CaptureReplay | null {
  const replay = findCaptureReplay(db, command, captureIdentity(command));
  if (
    replay?.intent !== null &&
    replay?.intent !== undefined &&
    isAgentTeamGraphDefinition(replay.intent.snapshot)
  )
    invalid("Graph capture requires its persisted graph admission");
  return replay;
}

function requireLiveProject(db: DbQueryConnection, projectId: string): void {
  requireIdentifier(projectId);
  const project = db.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .get();
  if (project === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Team chat source project is unavailable",
    );
}

function sourceAttachmentRefs(
  tx: DbTransaction,
  source: CaptureSource,
  projectId: string,
  originHostId: string,
) {
  const refs = new Map<string, { sourceProjectId: string; storedPath: string }>();
  for (const input of source.input) {
    if (input.type !== "localFile" && input.type !== "localImage") continue;
    if (pathLooksRuntimeReadable(input.path)) {
      if (input.sourceProjectId !== undefined)
        invalid("A runtime file cannot specify a source project");
      if (input.hostId !== undefined) {
        requireIdentifier(input.hostId);
        if (input.hostId !== originHostId)
          invalid("The runtime file belongs to another host");
      }
      continue;
    }
    if (input.hostId !== undefined)
      invalid("An uploaded attachment cannot specify a runtime host");
    const sourceProjectId = input.sourceProjectId ?? projectId;
    requireLiveProject(tx, sourceProjectId);
    let storedPath: string;
    try {
      storedPath = canonicalProjectAttachmentPath(input.path);
    } catch {
      invalid("Invalid team chat attachment path");
    }
    const attachment = getProjectAttachment(tx, sourceProjectId, storedPath);
    if (
      (attachment !== undefined && (attachment.deletionClaimedAt !== null || attachment.readyAt === null)) ||
      (attachment === undefined && getProjectAttachmentBackfill(tx, sourceProjectId)?.phase === "done")
    )
      throw new AgentTeamStateError(
        "invalid",
        "A team chat source attachment is unavailable",
      );
    refs.set(sourceProjectId + "\0" + storedPath, {
      sourceProjectId,
      storedPath,
    });
  }
  return [...refs.values()];
}

function frozenRoute(
  tx: DbTransaction,
  command: Pick<CaptureCommand, "projectId">,
  source: CaptureSource,
  supplied: CaptureRoute,
  compilerVersion: AgentTeamControllerGraphChatCompilerVersion | null,
) {
  const snapshot = agentTeamDefinitionSchema.safeParse(supplied.snapshot);
  const environment = threadProvisionEnvironmentIntentSchema.safeParse(
    supplied.originEnvironmentIntent,
  );
  requireIdentifier(supplied.originHostId);
  if (!snapshot.success || !environment.success)
    invalid("Invalid team chat capture route");
  if (compilerVersion === null && isAgentTeamGraphDefinition(snapshot.data))
    invalid("Graph capture requires its persisted graph admission");
  if (snapshot.data.projectId !== command.projectId)
    invalid("The selected team belongs to another project");
  const entries: [string, ProviderAccountBindingSnapshot][] = [];
  if (supplied.roleAccountBindings === null || typeof supplied.roleAccountBindings !== "object" || Array.isArray(supplied.roleAccountBindings))
    invalid("Invalid team chat capture role accounts");
  for (const [roleId, value] of Object.entries(supplied.roleAccountBindings)) {
    const parsed = providerAccountBindingSnapshotSchema.safeParse(value);
    if (!parsed.success) invalid("Invalid team chat capture role account");
    entries.push([roleId, parsed.data]);
  }
  const roleAccountBindings: Record<string, ProviderAccountBindingSnapshot> = Object.fromEntries(entries);
  const route = {
    projectId: command.projectId,
    teamId: snapshot.data.id,
    teamRevision: snapshot.data.revision,
    snapshot: snapshot.data,
    roleAccountBindings,
    originHostId: supplied.originHostId,
    originEnvironmentIntent: environment.data,
    permissionCeiling: source.permissionCeiling,
  };
  const routeHash =
    compilerVersion === null
      ? hashAgentTeamChatRoute(route)
      : hashAgentTeamControllerGraphChatRoute(route, compilerVersion).routeHash;
  const binding = tx
    .select()
    .from(projectAgentTeamBindings)
    .where(eq(projectAgentTeamBindings.projectId, command.projectId))
    .get();
  const team =
    binding?.teamId == null ? null : getAgentTeam(tx, binding.teamId);
  if (
    team === null ||
    team.archivedAt !== null ||
    !isDeepStrictEqual(team.definition, route.snapshot)
  )
    throw new AgentTeamStateError(
      "conflict",
      "The attached team changed before capture",
    );
  for (const value of Object.values(roleAccountBindings)) {
    try {
      assertProviderAccountBindingCurrent(tx, value);
    } catch (error) {
      if (error instanceof ProviderAccountBindingStateError)
        throw new AgentTeamStateError(
          error.code,
          "A selected team role account is unavailable",
        );
      throw error;
    }
  }
  if (
    source.requestedEnvironmentIntent !== null &&
    !isDeepStrictEqual(
      source.requestedEnvironmentIntent,
      route.originEnvironmentIntent,
    )
  )
    throw new AgentTeamStateError(
      "conflict",
      "The requested environment differs from the frozen route",
    );
  return { route, routeHash };
}

function requirePlacement(
  tx: DbTransaction,
  originEnvironmentId: string | null,
  route: Parameters<typeof hashAgentTeamChatRoute>[0],
): void {
  const host = tx
    .select()
    .from(hosts)
    .where(eq(hosts.id, route.originHostId))
    .get();
  if (
    host === undefined ||
    host.destroyedAt !== null ||
    host.phase === "destroyed" ||
    host.phase === "removing"
  )
    throw new AgentTeamStateError(
      "conflict",
      "The selected team chat host is unavailable",
    );
  const intent = route.originEnvironmentIntent;
  if (
    originEnvironmentId !== null &&
    (intent.type !== "reuse" || intent.environmentId !== originEnvironmentId)
  )
    throw new AgentTeamStateError(
      "conflict",
      "The team chat origin placement changed",
    );
  if (intent.type === "reuse") {
    const environment = tx
      .select()
      .from(environments)
      .where(eq(environments.id, intent.environmentId))
      .get();
    if (
      environment === undefined ||
      environment.projectId !== route.projectId ||
      environment.hostId !== route.originHostId ||
      environment.status === "destroyed" ||
      environment.retireAt !== null ||
      environment.teardownStatus === "running" ||
      environment.teardownStatus === "removed"
    )
      throw new AgentTeamStateError(
        "conflict",
        "The selected team chat environment is unavailable",
      );
  } else if (
    intent.machine.type !== "existing" ||
    intent.machine.hostId !== route.originHostId
  ) {
    throw new AgentTeamStateError(
      "conflict",
      "Team chat capture requires an existing reserved host",
    );
  }
}

function insertCapturedAgentTeamChatIntentCore(
  tx: DbTransaction,
  args: Omit<CaptureCommand, "identity" | "requestIdentity"> & {
    route: CaptureRoute;
    queuedMessageId: string;
    replacesIntentId: string | null;
    now: number;
  },
  compilerVersion: AgentTeamControllerGraphChatCompilerVersion | null,
) {
  const source = parseSource(args.source);
  requireIdentifier(args.originThreadId);
  requireIdentifier(args.clientMessageId);
  if (!Number.isSafeInteger(args.now) || args.now < 0)
    invalid("Invalid team chat capture timestamp");
  requireLiveProject(tx, args.projectId);
  const origin = tx
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.id, args.originThreadId),
        eq(threads.projectId, args.projectId),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
      ),
    )
    .get();
  if (origin === undefined)
    throw new AgentTeamStateError(
      "not_found",
      "Team chat origin is unavailable",
    );
  if (getManagedAgentTeamThreadOwner(tx, origin.id) !== null)
    throw new AgentTeamStateError(
      "invalid",
      "Managed executions cannot capture project team input",
    );
  if (isStandaloneBuiltinClearCommand(source.input))
    invalid("A conversation clear command cannot become a team request");
  if (args.replacesIntentId !== null) {
    const replaced = getAgentTeamChatIntent(tx, args.replacesIntentId);
    if (
      replaced === null ||
      replaced.state !== "cancelled" ||
      replaced.cancelledReason !== "replaced" ||
      replaced.originThreadId !== args.originThreadId ||
      replaced.queuedMessageId !== args.queuedMessageId
    )
      throw new AgentTeamStateError(
        "conflict",
        "The replaced team intent is unavailable",
      );
  }
  const existing = tx
    .select({ id: agentTeamChatIntents.id })
    .from(agentTeamChatIntents)
    .where(
      and(
        eq(agentTeamChatIntents.originThreadId, origin.id),
        eq(agentTeamChatIntents.clientMessageId, args.clientMessageId),
      ),
    )
    .get();
  if (existing !== undefined)
    throw new AgentTeamStateError(
      "conflict",
      "The team chat message identity has already been used",
    );
  const { route, routeHash } = frozenRoute(
    tx,
    args,
    source,
    args.route,
    compilerVersion,
  );
  requirePlacement(tx, origin.environmentId, route);
  const refs = sourceAttachmentRefs(
    tx,
    source,
    args.projectId,
    route.originHostId,
  );
  const entry = route.snapshot.roles.find(
    (role) => role.id === route.snapshot.entryRoleId,
  );
  if (entry === undefined)
    invalid("The selected team entry role is unavailable");
  buildAgentTeamRoleInstructions({
    definition: route.snapshot,
    roleId: entry.id,
    ancestorRoleIds: [],
  });
  requireIdentifier(args.queuedMessageId);
  const queuedMessageId = args.queuedMessageId;
  const intentId = "team_intent_" + nanoid();
  tx.insert(agentTeamChatIntents)
    .values({
      ...route,
      id: intentId,
      replacesIntentId: args.replacesIntentId,
      originThreadId: origin.id,
      originProvisioningId: getAgentTeamChatOriginProvisioningIdForCapture(tx, {
        originThreadId: origin.id,
        environmentIntent: route.originEnvironmentIntent,
      }),
      clientMessageId: args.clientMessageId,
      queuedMessageId,
      sourceInput: source.input,
      sourceHash: hashAgentTeamChatInput(source.input),
      routeHash,
      createdAt: args.now,
      updatedAt: args.now,
    })
    .run();
  for (const ref of refs)
    tx.insert(agentTeamChatSourceAttachmentRefs)
      .values({ intentId, ...ref })
      .run();
  const queuedMessage = createQueuedThreadMessageInTransaction(tx, {
    id: queuedMessageId,
    target: { kind: "team", intentId, routeHash },
    threadId: origin.id,
    providerId: entry.providerId,
    providerSessionId: null,
    providerSwitchPolicy: "manual",
    dependsOnQueuedMessageIds: source.dependsOnQueuedMessageIds,
    content: source.input,
    senderThreadId: null,
    origin: null,
    originPluginId: null,
    requestedBy: null,
    model: entry.model,
    reasoningLevel: entry.reasoningLevel,
    permissionMode: entry.permissionMode,
    serviceTier: source.serviceTier,
    waitingOn: { kind: "team-preparing", intentId },
    sendAt: source.sendAt,
    payload: { kind: "inline", clientLanguage: source.clientLanguage },
    systemNotice: null,
    deliveryMode: source.deliveryMode,
    coalesce: null,
  });
  const intent = getAgentTeamChatIntent(tx, intentId);
  if (intent === null) invalid("The captured team chat intent is missing");
  return { intent, queuedMessage };
}

export function insertCapturedAgentTeamChatIntentInTransaction(
  tx: DbTransaction,
  args: Parameters<typeof insertCapturedAgentTeamChatIntentCore>[1],
) {
  return insertCapturedAgentTeamChatIntentCore(tx, args, null);
}

function captureAgentTeamChatIntentCore(
  tx: DbTransaction,
  args: CaptureCommand & { route: CaptureRoute; now: number },
  compilerVersion: AgentTeamControllerGraphChatCompilerVersion | null,
): CaptureResult {
  const identity = captureIdentity(args);
  const replay = findCaptureReplay(tx, args, identity);
  if (replay !== null) {
    if (
      replay.intent !== null &&
      isAgentTeamGraphDefinition(replay.intent.snapshot)
    ) {
      if (compilerVersion === null)
        invalid("Graph capture requires its persisted graph admission");
      const pin = getAgentTeamControllerGraphChatRoutePin(
        replay.intent,
        replay.intent.routeHash,
      );
      if (
        hashAgentTeamChatInput(args.source.input) !==
          replay.intent.sourceHash ||
        pin.compilerVersion !== compilerVersion ||
        hashAgentTeamControllerGraphChatRoute(
          {
            ...replay.intent,
            ...args.route,
            permissionCeiling: parseSource(args.source).permissionCeiling,
          },
          compilerVersion,
        ).routeHash !== replay.intent.routeHash
      )
        invalid("The frozen controller graph chat compiler pin differs");
    } else if (compilerVersion !== null)
      invalid("Controller graph chat cannot replay a manual capture");
    return replay;
  }
  const { intent, queuedMessage } = insertCapturedAgentTeamChatIntentCore(
    tx,
    {
      ...args,
      queuedMessageId: createQueuedThreadMessageId(),
      replacesIntentId: null,
    },
    compilerVersion,
  );
  const mutation = tx
    .insert(threadMessageMutations)
    .values({
      scopeKey: identity.scopeKey,
      clientMutationId: args.identity.clientMutationId,
      operation: args.identity.operation,
      mutationHash: identity.mutationHash,
      threadId: args.originThreadId,
      targetKind: "team",
      clientMessageId: args.clientMessageId,
      queuedMessageId: queuedMessage.id,
      teamIntentId: intent.id,
      nativeRequestId: null,
      preparationGeneration: null,
      createdAt: args.now,
    })
    .returning()
    .get();
  return { kind: "created", mutation, intent, queuedMessage };
}

export function captureAgentTeamChatIntentInTransaction(
  tx: DbTransaction,
  args: CaptureCommand & { route: CaptureRoute; now: number },
): CaptureResult {
  return captureAgentTeamChatIntentCore(tx, args, null);
}

export function captureAgentTeamControllerGraphChatIntentInTransaction(
  tx: DbTransaction,
  args: CaptureCommand & {
    route: CaptureRoute;
    now: number;
    compilerVersion: AgentTeamControllerGraphChatCompilerVersion;
  },
): CaptureResult {
  return captureAgentTeamChatIntentCore(tx, args, args.compilerVersion);
}
