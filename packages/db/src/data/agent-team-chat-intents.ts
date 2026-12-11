import { createHash } from "node:crypto";
import { and, asc, eq, isNull, lte } from "drizzle-orm";
import {
  AgentTeamControllerCompileError,
  compileAgentTeamControllerVertical,
  compileAgentTeamControllerReworkVertical,
  compileAgentTeamControllerCyclesVertical,
  compileAgentTeamControllerFanoutVertical,
  compileAgentTeamControllerRegions,
  isAgentTeamGraphDefinition,
  agentTeamChatIdentifierSchema,
  agentTeamChatInputBudgetError,
  agentTeamChatInputSchema,
  agentTeamDefinitionSchema,
  canonicalProjectAttachmentPath,
  permissionModeRank,
  permissionModeSchema,
  promptInputSchema,
  providerAccountBindingSnapshotSchema,
  threadProvisionEnvironmentIntentSchema,
  type AgentTeamDefinition,
  type PermissionMode,
  type PromptInput,
  type ProviderAccountBindingSnapshot,
  type ThreadProvisionEnvironmentIntent,
} from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import {
  agentTeamChatIntents,
  agentTeamChatSourceAttachmentRefs,
  threadMessageMutations,
  type AgentTeamChatPreparationErrorCode,
} from "../agent-team-chat-schema.js";
import { projects, queuedThreadMessages, threads } from "../schema.js";
import { hashAgentTeamGraphPayload } from "./agent-team-graph.js";
import { AgentTeamStateError } from "./agent-teams.js";

export const AGENT_TEAM_CHAT_MAX_PREPARATION_LEASE_MS = 5 * 60 * 1000;

export type AgentTeamChatIntentRow = typeof agentTeamChatIntents.$inferSelect;
export type ThreadMessageMutationRow =
  typeof threadMessageMutations.$inferSelect;

type FrozenRoute = {
  projectId: string;
  teamId: string;
  teamRevision: number;
  snapshot: AgentTeamDefinition;
  roleAccountBindings: Record<string, ProviderAccountBindingSnapshot>;
  originHostId: string;
  originEnvironmentIntent: ThreadProvisionEnvironmentIntent;
  permissionCeiling: PermissionMode;
};

type PreparationClaim = Pick<
  AgentTeamChatIntentRow,
  | "id"
  | "sourceInput"
  | "sourceHash"
  | "projectId"
  | "originThreadId"
  | "originHostId"
  | "originEnvironmentIntent"
> & {
  generation: number;
  claimToken: string;
  leaseUntil: number;
};

type PreparationClaimResult =
  | { kind: "claimed"; claim: PreparationClaim; created: true }
  | { kind: "resolving"; generation: number; leaseUntil: number }
  | { kind: "prepared"; intent: AgentTeamChatIntentRow }
  | { kind: "failed"; intent: AgentTeamChatIntentRow }
  | { kind: "stale" }
  | { kind: "stopped" };

type PreparationOutcome =
  | { kind: "prepared"; executionInput: PromptInput[] }
  | {
      kind: "failed";
      code: Exclude<AgentTeamChatPreparationErrorCode, "interrupted">;
    };

type PreparationCompletionResult =
  | {
      kind: "prepared" | "failed";
      intent: AgentTeamChatIntentRow;
      created: boolean;
    }
  | { kind: "stale" }
  | { kind: "stopped" };

type PreparationInterruptionResult =
  | { kind: "failed"; intent: AgentTeamChatIntentRow; created: boolean }
  | { kind: "not_expired"; leaseUntil: number }
  | { kind: "stale" }
  | { kind: "stopped" };

type PreparationRetryIdentity = {
  scopeKey: string;
  clientMutationId: string;
  operation: "prepare-retry";
};

type PreparationRetryResult =
  | { kind: "claimed"; claim: PreparationClaim; created: true }
  | {
      kind: "replayed";
      intent: AgentTeamChatIntentRow;
      acceptedGeneration: number;
      created: false;
    }
  | { kind: "prepared"; intent: AgentTeamChatIntentRow; created: false }
  | { kind: "not_retryable"; code: AgentTeamChatPreparationErrorCode }
  | { kind: "conflict" }
  | { kind: "stopped" };

function invalid(message: string): never {
  throw new AgentTeamStateError("invalid", message);
}

function requireIdentifier(value: string): void {
  if (!agentTeamChatIdentifierSchema.safeParse(value).success)
    invalid("Invalid team chat identity");
}

function requireScopeKey(value: string): void {
  if (
    value.length > 256 ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f-\u009f]/u.test(value) ||
    (!value.startsWith("thread:") && !value.startsWith("project:"))
  )
    invalid("Invalid team chat mutation scope");
  requireIdentifier(value.slice(value.indexOf(":") + 1));
}

function requireHash(value: string): void {
  if (!/^[0-9a-f]{64}$/u.test(value)) invalid("Invalid team chat hash");
}

function requireTime(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0)
    invalid("Invalid team chat preparation timestamp");
}

function requireGeneration(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0)
    invalid("Invalid team chat preparation generation");
}

function requireLease(now: number, leaseUntil: number): void {
  requireTime(now);
  requireTime(leaseUntil);
  if (
    leaseUntil <= now ||
    leaseUntil - now > AGENT_TEAM_CHAT_MAX_PREPARATION_LEASE_MS
  )
    invalid("Invalid team chat preparation lease");
}

function nextGeneration(value: number): number {
  requireGeneration(value);
  if (value === Number.MAX_SAFE_INTEGER)
    throw new AgentTeamStateError(
      "limit",
      "Team chat preparation generation is exhausted",
    );
  return value + 1;
}

function hash(serialized: string): string {
  return createHash("sha256").update(serialized).digest("hex");
}

export function hashAgentTeamChatInput(input: readonly PromptInput[]): string {
  const parsed = promptInputSchema.array().safeParse(input);
  if (!parsed.success || agentTeamChatInputBudgetError(parsed.data) !== null)
    invalid("Invalid team chat input");
  return hash(JSON.stringify(parsed.data));
}

function parseFrozenRoute(route: FrozenRoute): FrozenRoute {
  const definition = agentTeamDefinitionSchema.safeParse(route.snapshot);
  const environment = threadProvisionEnvironmentIntentSchema.safeParse(
    route.originEnvironmentIntent,
  );
  const permission = permissionModeSchema.safeParse(route.permissionCeiling);
  requireIdentifier(route.projectId);
  requireIdentifier(route.teamId);
  requireIdentifier(route.originHostId);
  if (
    !definition.success ||
    !environment.success ||
    !permission.success ||
    definition.data.id !== route.teamId ||
    definition.data.projectId !== route.projectId ||
    definition.data.revision !== route.teamRevision
  )
    invalid("The frozen team chat route is inconsistent");
  const snapshot = definition.data;
  const originEnvironmentIntent = environment.data;
  if (originEnvironmentIntent.type === "reuse") {
    requireIdentifier(originEnvironmentIntent.environmentId);
  } else {
    requireIdentifier(originEnvironmentIntent.environmentProviderId);
    if (originEnvironmentIntent.machine.type === "existing") {
      requireIdentifier(originEnvironmentIntent.machine.hostId);
      if (originEnvironmentIntent.machine.hostId !== route.originHostId)
        invalid("The frozen team chat host is inconsistent");
    } else {
      requireIdentifier(originEnvironmentIntent.machine.machineProviderId);
    }
  }
  if (
    route.roleAccountBindings === null ||
    typeof route.roleAccountBindings !== "object" ||
    Array.isArray(route.roleAccountBindings)
  )
    invalid("The frozen team chat role accounts are inconsistent");
  const entries: [string, ProviderAccountBindingSnapshot][] = [];
  for (const [roleId, value] of Object.entries(route.roleAccountBindings)) {
    requireIdentifier(roleId);
    const binding = providerAccountBindingSnapshotSchema.safeParse(value);
    const role = snapshot.roles.find((candidate) => candidate.id === roleId);
    if (
      !binding.success ||
      role === undefined ||
      role.accountBindingId === null ||
      binding.data.bindingId !== role.accountBindingId ||
      binding.data.providerId !== role.providerId ||
      binding.data.hostId !== route.originHostId
    )
      invalid("The frozen team chat role accounts are inconsistent");
    entries.push([roleId, binding.data]);
  }
  const roleAccountBindings = Object.fromEntries(entries);
  for (const role of snapshot.roles) {
    if (
      role.accountBindingId !== null &&
      !Object.hasOwn(roleAccountBindings, role.id)
    )
      invalid("A frozen team chat role account is missing");
  }
  const entry = snapshot.roles.find((role) => role.id === snapshot.entryRoleId);
  if (
    entry === undefined ||
    permissionModeRank(entry.permissionMode) >
      permissionModeRank(permission.data)
  )
    invalid("The frozen team chat permission ceiling is inconsistent");
  return {
    projectId: route.projectId,
    teamId: route.teamId,
    teamRevision: route.teamRevision,
    snapshot,
    roleAccountBindings,
    originHostId: route.originHostId,
    originEnvironmentIntent,
    permissionCeiling: permission.data,
  };
}

export function hashAgentTeamChatRoute(route: FrozenRoute): string {
  const parsed = parseFrozenRoute(route);
  return hash(
    JSON.stringify(parsed, (_key, value: unknown) => {
      if (value !== null && typeof value === "object" && !Array.isArray(value))
        return Object.fromEntries(
          Object.entries(value).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        );
      return value;
    }),
  );
}

export type AgentTeamControllerGraphChatCompilerVersion =
  | "controller-sequential-v1"
  | "controller-sequential-rework-v1"
  | "controller-sequential-cycles-v1"
  | "controller-fanout-v1"
  | "controller-regions-v1";

export function hashAgentTeamControllerGraphChatRoute(
  route: FrozenRoute,
  compilerVersion: AgentTeamControllerGraphChatCompilerVersion,
) {
  const parsed = parseFrozenRoute(route);
  if (!isAgentTeamGraphDefinition(parsed.snapshot))
    invalid("Controller graph chat requires a graph snapshot");
  if (parsed.snapshot.roles.some((role) => role.accountBindingId === null))
    invalid("Controller graph chat requires explicit role accounts");
  let compiled;
  try {
    const args = {
      definition: parsed.snapshot,
      requestPermissionCeiling: parsed.permissionCeiling,
    };
    if (compilerVersion === "controller-sequential-v1")
      compiled = compileAgentTeamControllerVertical(args);
    else if (compilerVersion === "controller-sequential-rework-v1")
      compiled = compileAgentTeamControllerReworkVertical(args);
    else if (compilerVersion === "controller-sequential-cycles-v1")
      compiled = compileAgentTeamControllerCyclesVertical(args);
    else if (compilerVersion === "controller-regions-v1")
      compiled = compileAgentTeamControllerRegions(args);
    else if (compilerVersion === "controller-fanout-v1")
      compiled = compileAgentTeamControllerFanoutVertical(args);
    else invalid("Unsupported controller graph chat compiler");
  } catch (error) {
    if (error instanceof AgentTeamControllerCompileError)
      invalid(error.message);
    throw error;
  }
  const compiledPlanHash = hashAgentTeamGraphPayload(compiled);
  return {
    compilerVersion,
    compiledPlanHash,
    routeHash: hash(
      JSON.stringify([
        "agent-team-controller-graph-chat-route-v1",
        hashAgentTeamChatRoute(parsed),
        compilerVersion,
        compiledPlanHash,
      ]),
    ),
  };
}

export function getAgentTeamControllerGraphChatRoutePin(
  route: FrozenRoute,
  routeHash: string,
) {
  requireHash(routeHash);
  const matches = [];
  for (const version of [
    "controller-sequential-v1",
    "controller-sequential-rework-v1",
    "controller-sequential-cycles-v1",
    "controller-fanout-v1",
    "controller-regions-v1",
  ] as const) {
    let candidate;
    try {
      candidate = hashAgentTeamControllerGraphChatRoute(route, version);
    } catch (error) {
      if (error instanceof AgentTeamStateError && error.code === "invalid")
        continue;
      throw error;
    }
    if (candidate.routeHash === routeHash) matches.push(candidate);
  }
  if (matches.length !== 1)
    invalid("The frozen controller graph chat compiler pin is inconsistent");
  return matches[0]!;
}

export function getAgentTeamChatIntent(
  db: DbQueryConnection,
  id: string,
): AgentTeamChatIntentRow | null {
  requireIdentifier(id);
  const row = db
    .select()
    .from(agentTeamChatIntents)
    .where(eq(agentTeamChatIntents.id, id))
    .get();
  if (row === undefined) return null;
  requireIdentifier(row.originThreadId);
  if (row.originProvisioningId !== null) requireIdentifier(row.originProvisioningId);
  if (row.resolvedOriginEnvironmentId !== null) requireIdentifier(row.resolvedOriginEnvironmentId);
  requireIdentifier(row.clientMessageId);
  requireIdentifier(row.queuedMessageId);
  requireHash(row.sourceHash);
  requireHash(row.routeHash);
  requireGeneration(row.preparationGeneration);
  requireTime(row.createdAt);
  requireTime(row.updatedAt);
  const source = agentTeamChatInputSchema.safeParse(row.sourceInput);
  if (!source.success || hash(JSON.stringify(source.data)) !== row.sourceHash)
    invalid("The frozen team chat source input is inconsistent");
  const route = parseFrozenRoute(row);
  if (isAgentTeamGraphDefinition(route.snapshot))
    getAgentTeamControllerGraphChatRoutePin(route, row.routeHash);
  else if (hashAgentTeamChatRoute(route) !== row.routeHash)
    invalid("The frozen team chat route hash is inconsistent");
  let executionInput: PromptInput[] | null = null;
  if (row.executionInput !== null) {
    const execution = promptInputSchema.array().safeParse(row.executionInput);
    if (
      !execution.success ||
      agentTeamChatInputBudgetError(execution.data) !== null ||
      hash(JSON.stringify(execution.data)) !== row.executionHash
    )
      invalid("The frozen team chat execution input is inconsistent");
    executionInput = execution.data;
  } else if (row.executionHash !== null) {
    invalid("The frozen team chat execution input is inconsistent");
  }
  if (
    (row.preparationState === "prepared") !== (executionInput !== null) ||
    (row.preparationState === "resolving" &&
      (row.preparationClaimToken === null ||
        row.preparationLeaseUntil === null))
  )
    invalid("The team chat preparation receipt is inconsistent");
  if (row.preparationClaimToken !== null)
    requireIdentifier(row.preparationClaimToken);
  if (row.preparationLeaseUntil !== null)
    requireTime(row.preparationLeaseUntil);
  if (row.preparationCompletedClaimToken !== null)
    requireIdentifier(row.preparationCompletedClaimToken);
  if (row.preparationCompletedAt !== null)
    requireTime(row.preparationCompletedAt);
  return { ...row, ...route, sourceInput: source.data, executionInput };
}

export function inspectAgentTeamChatPreparationClaim(
  db: DbQueryConnection,
  args: { intentId: string; generation: number; claimToken: string },
): { kind: "current" | "stale" | "stopped" } {
  requireGeneration(args.generation);
  requireIdentifier(args.claimToken);
  const intent = getAgentTeamChatIntent(db, args.intentId);
  if (
    intent === null ||
    intent.state !== "accepted" ||
    !intentOriginIsLive(db, intent)
  )
    return { kind: "stopped" };
  if (
    intent.preparationState !== "resolving" ||
    intent.preparationGeneration !== args.generation ||
    intent.preparationClaimToken !== args.claimToken
  )
    return { kind: "stale" };
  const queued = db
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        eq(queuedThreadMessages.id, intent.queuedMessageId),
        eq(queuedThreadMessages.threadId, intent.originThreadId),
        eq(queuedThreadMessages.targetKind, "team"),
        eq(queuedThreadMessages.teamIntentId, intent.id),
        eq(queuedThreadMessages.routeHash, intent.routeHash),
        isNull(queuedThreadMessages.claimToken),
      ),
    )
    .get();
  if (
    queued === undefined ||
    queued.content !== JSON.stringify(intent.sourceInput)
  )
    return { kind: "stopped" };
  return { kind: "current" };
}

function requireIntent(
  db: DbQueryConnection,
  id: string,
): AgentTeamChatIntentRow {
  const intent = getAgentTeamChatIntent(db, id);
  if (intent === null)
    throw new AgentTeamStateError("not_found", "Team chat intent not found");
  return intent;
}

export function getAgentTeamChatSourceAttachmentRefs(
  db: DbQueryConnection,
  intentId: string,
) {
  requireIdentifier(intentId);
  const rows = db
    .select()
    .from(agentTeamChatSourceAttachmentRefs)
    .where(eq(agentTeamChatSourceAttachmentRefs.intentId, intentId))
    .orderBy(
      asc(agentTeamChatSourceAttachmentRefs.sourceProjectId),
      asc(agentTeamChatSourceAttachmentRefs.storedPath),
    )
    .all();
  for (const row of rows) {
    requireIdentifier(row.sourceProjectId);
    if (canonicalProjectAttachmentPath(row.storedPath) !== row.storedPath)
      invalid("The team chat attachment reference is not canonical");
  }
  return rows;
}

export function getThreadMessageMutationReplay(
  db: DbQueryConnection,
  args: {
    scopeKey: string;
    clientMutationId: string;
    operation: ThreadMessageMutationRow["operation"];
    mutationHash: string;
  },
) {
  requireScopeKey(args.scopeKey);
  requireIdentifier(args.clientMutationId);
  requireHash(args.mutationHash);
  const mutation = db
    .select()
    .from(threadMessageMutations)
    .where(
      and(
        eq(threadMessageMutations.scopeKey, args.scopeKey),
        eq(threadMessageMutations.clientMutationId, args.clientMutationId),
      ),
    )
    .get();
  if (mutation === undefined) return null;
  if (
    mutation.operation !== args.operation ||
    mutation.mutationHash !== args.mutationHash
  )
    throw new AgentTeamStateError(
      "conflict",
      "The thread message mutation identity has already been used",
    );
  if (mutation.targetKind === "provider") return { mutation, intent: null };
  if (mutation.teamIntentId === null)
    invalid("The team chat mutation receipt is inconsistent");
  const intent = getAgentTeamChatIntent(db, mutation.teamIntentId);
  if (intent === null)
    throw new AgentTeamStateError(
      "not_found",
      "The accepted team chat intent is no longer available",
    );
  if (
    mutation.threadId !== intent.originThreadId ||
    mutation.clientMessageId !== intent.clientMessageId ||
    (mutation.preparationGeneration !== null &&
      mutation.preparationGeneration > intent.preparationGeneration)
  )
    invalid("The team chat mutation receipt is inconsistent");
  return { mutation, intent };
}

function intentOriginIsLive(
  db: DbQueryConnection,
  intent: AgentTeamChatIntentRow,
) {
  return (
    db
      .select({ id: threads.id })
      .from(threads)
      .innerJoin(projects, eq(projects.id, threads.projectId))
      .where(
        and(
          eq(threads.id, intent.originThreadId),
          eq(threads.projectId, intent.projectId),
          isNull(threads.deletedAt),
          isNull(threads.archivedAt),
          isNull(projects.deletedAt),
        ),
      )
      .get() !== undefined
  );
}

function preparationClaim(intent: AgentTeamChatIntentRow): PreparationClaim {
  if (
    intent.preparationState !== "resolving" ||
    intent.preparationClaimToken === null ||
    intent.preparationLeaseUntil === null
  )
    invalid("The team chat preparation claim is missing");
  return {
    id: intent.id,
    projectId: intent.projectId,
    originThreadId: intent.originThreadId,
    sourceInput: intent.sourceInput,
    sourceHash: intent.sourceHash,
    originHostId: intent.originHostId,
    originEnvironmentIntent: intent.originEnvironmentIntent,
    generation: intent.preparationGeneration,
    claimToken: intent.preparationClaimToken,
    leaseUntil: intent.preparationLeaseUntil,
  };
}

export function claimPendingAgentTeamChatPreparationInTransaction(
  tx: DbTransaction,
  args: {
    intentId: string;
    expectedGeneration: number;
    claimToken: string;
    now: number;
    leaseUntil: number;
  },
): PreparationClaimResult {
  requireIdentifier(args.claimToken);
  requireGeneration(args.expectedGeneration);
  requireLease(args.now, args.leaseUntil);
  const intent = requireIntent(tx, args.intentId);
  if (intent.state !== "accepted") return { kind: "stopped" };
  if (intent.preparationState === "prepared")
    return { kind: "prepared", intent };
  if (intent.preparationState === "failed") return { kind: "failed", intent };
  if (intent.preparationState === "resolving") {
    if (intent.preparationLeaseUntil === null)
      invalid("The team chat preparation lease is missing");
    return {
      kind: "resolving",
      generation: intent.preparationGeneration,
      leaseUntil: intent.preparationLeaseUntil,
    };
  }
  if (intent.preparationGeneration !== args.expectedGeneration)
    return { kind: "stale" };
  if (!intentOriginIsLive(tx, intent)) return { kind: "stopped" };
  const claimed = tx
    .update(agentTeamChatIntents)
    .set({
      preparationState: "resolving",
      preparationGeneration: nextGeneration(intent.preparationGeneration),
      preparationClaimToken: args.claimToken,
      preparationLeaseUntil: args.leaseUntil,
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamChatIntents.id, intent.id),
        eq(agentTeamChatIntents.state, "accepted"),
        eq(agentTeamChatIntents.preparationState, "pending"),
        eq(agentTeamChatIntents.preparationGeneration, args.expectedGeneration),
      ),
    )
    .returning({ id: agentTeamChatIntents.id })
    .get();
  return claimed === undefined
    ? { kind: "stale" }
    : {
        kind: "claimed",
        claim: preparationClaim(requireIntent(tx, intent.id)),
        created: true,
      };
}

function normalizedOutcome(outcome: PreparationOutcome): {
  executionInput: PromptInput[] | null;
  executionHash: string | null;
  errorCode: AgentTeamChatPreparationErrorCode | null;
} {
  if (outcome.kind === "failed") {
    if (
      ![
        "input_budget",
        "attachment_unavailable",
        "mention_unavailable",
        "invalid_input",
        "uncertain",
      ].includes(outcome.code)
    )
      invalid("Invalid team chat preparation failure code");
    return {
      executionInput: null,
      executionHash: null,
      errorCode: outcome.code,
    };
  }
  if (outcome.kind !== "prepared")
    invalid("Invalid team chat preparation outcome");
  const execution = promptInputSchema.array().safeParse(outcome.executionInput);
  if (!execution.success)
    return {
      executionInput: null,
      executionHash: null,
      errorCode: "invalid_input",
    };
  if (agentTeamChatInputBudgetError(execution.data) !== null)
    return {
      executionInput: null,
      executionHash: null,
      errorCode: "input_budget",
    };
  return {
    executionInput: execution.data,
    executionHash: hash(JSON.stringify(execution.data)),
    errorCode: null,
  };
}

export function completeAgentTeamChatPreparationInTransaction(
  tx: DbTransaction,
  args: {
    intentId: string;
    generation: number;
    claimToken: string;
    outcome: PreparationOutcome;
    now: number;
  },
): PreparationCompletionResult {
  requireIdentifier(args.claimToken);
  requireGeneration(args.generation);
  requireTime(args.now);
  const intent = requireIntent(tx, args.intentId);
  if (intent.state !== "accepted") return { kind: "stopped" };
  if (intent.preparationGeneration !== args.generation)
    return { kind: "stale" };
  const outcome = normalizedOutcome(args.outcome);
  if (
    intent.preparationState === "prepared" ||
    intent.preparationState === "failed"
  ) {
    if (intent.preparationCompletedClaimToken !== args.claimToken)
      return { kind: "stale" };
    if (
      intent.executionHash === outcome.executionHash &&
      intent.preparationErrorCode === outcome.errorCode
    )
      return { kind: intent.preparationState, intent, created: false };
    if (
      intent.preparationErrorCode === "interrupted" ||
      intent.preparationErrorCode === "uncertain"
    )
      return { kind: "stale" };
    throw new AgentTeamStateError(
      "conflict",
      "A completed team chat preparation cannot be replaced",
    );
  }
  if (
    intent.preparationState !== "resolving" ||
    intent.preparationClaimToken !== args.claimToken
  )
    return { kind: "stale" };
  if (!intentOriginIsLive(tx, intent)) return { kind: "stopped" };
  const changed = tx
    .update(agentTeamChatIntents)
    .set({
      preparationState: outcome.errorCode === null ? "prepared" : "failed",
      executionInput: outcome.executionInput,
      executionHash: outcome.executionHash,
      preparationClaimToken: null,
      preparationLeaseUntil: null,
      preparationCompletedClaimToken: args.claimToken,
      preparationCompletedAt: args.now,
      preparationErrorCode: outcome.errorCode,
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamChatIntents.id, intent.id),
        eq(agentTeamChatIntents.state, "accepted"),
        eq(agentTeamChatIntents.preparationState, "resolving"),
        eq(agentTeamChatIntents.preparationGeneration, args.generation),
        eq(agentTeamChatIntents.preparationClaimToken, args.claimToken),
      ),
    )
    .returning({ id: agentTeamChatIntents.id })
    .get();
  if (changed === undefined) return { kind: "stale" };
  return {
    kind: outcome.errorCode === null ? "prepared" : "failed",
    intent: requireIntent(tx, intent.id),
    created: true,
  };
}

export function markAgentTeamChatPreparationInterruptedInTransaction(
  tx: DbTransaction,
  args: {
    intentId: string;
    generation: number;
    claimToken: string;
    now: number;
    reason: "interrupted" | "uncertain";
  },
): PreparationInterruptionResult {
  requireIdentifier(args.claimToken);
  requireGeneration(args.generation);
  requireTime(args.now);
  if (args.reason !== "interrupted" && args.reason !== "uncertain")
    invalid("Invalid team chat preparation interruption code");
  const intent = requireIntent(tx, args.intentId);
  if (intent.state !== "accepted") return { kind: "stopped" };
  if (intent.preparationGeneration !== args.generation)
    return { kind: "stale" };
  if (
    intent.preparationState === "failed" &&
    intent.preparationCompletedClaimToken === args.claimToken &&
    intent.preparationErrorCode === args.reason
  )
    return { kind: "failed", intent, created: false };
  if (
    intent.preparationState !== "resolving" ||
    intent.preparationClaimToken !== args.claimToken ||
    intent.preparationLeaseUntil === null
  )
    return { kind: "stale" };
  if (intent.preparationLeaseUntil > args.now)
    return { kind: "not_expired", leaseUntil: intent.preparationLeaseUntil };
  const changed = tx
    .update(agentTeamChatIntents)
    .set({
      preparationState: "failed",
      preparationClaimToken: null,
      preparationLeaseUntil: null,
      preparationCompletedClaimToken: args.claimToken,
      preparationCompletedAt: args.now,
      preparationErrorCode: args.reason,
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamChatIntents.id, intent.id),
        eq(agentTeamChatIntents.state, "accepted"),
        eq(agentTeamChatIntents.preparationState, "resolving"),
        eq(agentTeamChatIntents.preparationGeneration, args.generation),
        eq(agentTeamChatIntents.preparationClaimToken, args.claimToken),
        lte(agentTeamChatIntents.preparationLeaseUntil, args.now),
      ),
    )
    .returning({ id: agentTeamChatIntents.id })
    .get();
  return changed === undefined
    ? { kind: "stale" }
    : { kind: "failed", intent: requireIntent(tx, intent.id), created: true };
}

function retryMutationHash(intentId: string, generation: number): string {
  return hash(JSON.stringify(["prepare-retry", intentId, generation]));
}

function recordRetryMutation(
  tx: DbTransaction,
  identity: PreparationRetryIdentity,
  intent: AgentTeamChatIntentRow,
  mutationHash: string,
  now: number,
): void {
  tx.insert(threadMessageMutations)
    .values({
      ...identity,
      mutationHash,
      threadId: intent.originThreadId,
      targetKind: "team",
      clientMessageId: intent.clientMessageId,
      queuedMessageId: intent.queuedMessageId,
      teamIntentId: intent.id,
      nativeRequestId: null,
      preparationGeneration: intent.preparationGeneration,
      createdAt: now,
    })
    .run();
}

export function retryAgentTeamChatPreparationInTransaction(
  tx: DbTransaction,
  args: {
    identity: PreparationRetryIdentity;
    intentId: string;
    expectedPreparationGeneration: number;
    claimToken: string;
    now: number;
    leaseUntil: number;
  },
): PreparationRetryResult {
  requireIdentifier(args.intentId);
  requireScopeKey(args.identity.scopeKey);
  requireIdentifier(args.identity.clientMutationId);
  requireGeneration(args.expectedPreparationGeneration);
  if (args.identity.operation !== "prepare-retry")
    invalid("Invalid team chat preparation retry operation");
  const mutationHash = retryMutationHash(
    args.intentId,
    args.expectedPreparationGeneration,
  );
  const replay = getThreadMessageMutationReplay(tx, {
    ...args.identity,
    mutationHash,
  });
  if (replay !== null) {
    if (
      replay.intent === null ||
      replay.intent.id !== args.intentId ||
      replay.mutation.preparationGeneration === null
    )
      invalid("The team chat retry receipt is inconsistent");
    return {
      kind: "replayed",
      intent: replay.intent,
      acceptedGeneration: replay.mutation.preparationGeneration,
      created: false,
    };
  }
  requireIdentifier(args.claimToken);
  requireLease(args.now, args.leaseUntil);
  const intent = requireIntent(tx, args.intentId);
  if (args.identity.scopeKey !== "thread:" + intent.originThreadId)
    invalid("The team chat retry scope differs from its origin");
  if (intent.state !== "accepted") return { kind: "stopped" };
  if (intent.preparationState === "prepared") {
    recordRetryMutation(tx, args.identity, intent, mutationHash, args.now);
    return { kind: "prepared", intent, created: false };
  }
  if (intent.preparationGeneration !== args.expectedPreparationGeneration)
    return { kind: "conflict" };
  if (
    intent.preparationState !== "failed" ||
    intent.preparationErrorCode === null
  )
    return { kind: "conflict" };
  if (
    intent.preparationErrorCode === "input_budget" ||
    intent.preparationErrorCode === "invalid_input"
  )
    return { kind: "not_retryable", code: intent.preparationErrorCode };
  if (intent.preparationCompletedClaimToken === args.claimToken)
    throw new AgentTeamStateError(
      "conflict",
      "A preparation retry requires a new claim identity",
    );
  if (!intentOriginIsLive(tx, intent)) return { kind: "stopped" };
  const changed = tx
    .update(agentTeamChatIntents)
    .set({
      preparationState: "resolving",
      preparationGeneration: nextGeneration(intent.preparationGeneration),
      preparationClaimToken: args.claimToken,
      preparationLeaseUntil: args.leaseUntil,
      preparationCompletedClaimToken: null,
      preparationCompletedAt: null,
      preparationErrorCode: null,
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamChatIntents.id, intent.id),
        eq(agentTeamChatIntents.state, "accepted"),
        eq(agentTeamChatIntents.preparationState, "failed"),
        eq(
          agentTeamChatIntents.preparationGeneration,
          args.expectedPreparationGeneration,
        ),
        eq(
          agentTeamChatIntents.preparationErrorCode,
          intent.preparationErrorCode,
        ),
      ),
    )
    .returning({ id: agentTeamChatIntents.id })
    .get();
  if (changed === undefined) return { kind: "conflict" };
  const claimed = requireIntent(tx, intent.id);
  recordRetryMutation(tx, args.identity, claimed, mutationHash, args.now);
  return { kind: "claimed", claim: preparationClaim(claimed), created: true };
}
