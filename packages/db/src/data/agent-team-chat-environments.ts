import { isDeepStrictEqual } from "node:util";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  agentTeamChatIdentifierSchema,
  environmentProviderSelectionSchema,
  jsonObjectSchema,
  threadProvisionEnvironmentIntentSchema,
  type ThreadProvisionEnvironmentIntent,
} from "@bb/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import { agentTeamChatIntents, environments, threads } from "../schema.js";
import { getAgentTeamChatIntent } from "./agent-team-chat-intents.js";
import { AgentTeamStateError } from "./agent-teams.js";

function startupSnapshot(text: string | null) {
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AgentTeamStateError(
      "invalid",
      "The team origin startup snapshot is invalid",
    );
  }
  const root = jsonObjectSchema.safeParse(parsed);
  if (!root.success || root.data.kind !== "provisioning")
    throw new AgentTeamStateError(
      "conflict",
      "The team origin startup operation is unavailable",
    );
  const request = jsonObjectSchema.safeParse(root.data.request);
  const state = jsonObjectSchema.safeParse(root.data.state);
  if (
    !request.success ||
    !state.success ||
    !agentTeamChatIdentifierSchema.safeParse(state.data.provisioningId).success
  )
    throw new AgentTeamStateError(
      "invalid",
      "The team origin startup correlation is invalid",
    );
  const intent = threadProvisionEnvironmentIntentSchema.safeParse(
    request.data.environmentIntent,
  );
  if (!intent.success)
    throw new AgentTeamStateError(
      "conflict",
      "The team origin startup environment is invalid",
    );
  const provisioningId = agentTeamChatIdentifierSchema.parse(
    state.data.provisioningId,
  );
  const environmentId =
    state.data.environmentId === null
      ? null
      : agentTeamChatIdentifierSchema.parse(state.data.environmentId);
  return { provisioningId, environmentId, environmentIntent: intent.data };
}

export function getAgentTeamChatOriginProvisioningIdForCapture(
  db: DbQueryConnection,
  args: {
    originThreadId: string;
    environmentIntent: ThreadProvisionEnvironmentIntent;
  },
): string | null {
  if (args.environmentIntent.type === "reuse") return null;
  const origin = db
    .select({ startupContext: threads.startupContext })
    .from(threads)
    .where(eq(threads.id, args.originThreadId))
    .get();
  const startup = startupSnapshot(origin?.startupContext ?? null);
  if (startup === null)
    throw new AgentTeamStateError(
      "conflict",
      "The team origin startup operation is unavailable",
    );
  if (!isDeepStrictEqual(startup.environmentIntent, args.environmentIntent))
    throw new AgentTeamStateError(
      "conflict",
      "The captured environment differs from its owned startup",
    );
  return startup.provisioningId;
}

function bindOriginEnvironmentFromObservedStartupInTransaction(
  tx: DbTransaction,
  args: { intentId: string; environmentId: string; now: number },
  observedStartup?: NonNullable<ReturnType<typeof startupSnapshot>>,
) {
  if (
    !Number.isSafeInteger(args.now) ||
    args.now < 0 ||
    !agentTeamChatIdentifierSchema.safeParse(args.environmentId).success
  )
    throw new AgentTeamStateError(
      "invalid",
      "Invalid team origin environment binding",
    );
  const intent = getAgentTeamChatIntent(tx, args.intentId);
  if (
    intent === null ||
    intent.state !== "accepted" ||
    intent.originEnvironmentIntent.type !== "provider" ||
    intent.originProvisioningId === null
  )
    throw new AgentTeamStateError(
      "stopped",
      "The team environment intent cannot bind new placement",
    );
  const origin = tx
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.id, intent.originThreadId),
        eq(threads.projectId, intent.projectId),
        eq(threads.environmentId, args.environmentId),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
      ),
    )
    .get();
  const environment = tx
    .select()
    .from(environments)
    .where(
      and(
        eq(environments.id, args.environmentId),
        eq(environments.projectId, intent.projectId),
        eq(environments.hostId, intent.originHostId),
      ),
    )
    .get();
  if (
    origin === undefined ||
    environment === undefined ||
    environment.status === "destroyed" ||
    environment.retireAt !== null ||
    environment.teardownStatus === "running" ||
    environment.teardownStatus === "removed" ||
    environment.environmentProviderId !==
      intent.originEnvironmentIntent.environmentProviderId
  )
    throw new AgentTeamStateError(
      "conflict",
      "The team origin environment is unavailable",
    );
  if (intent.resolvedOriginEnvironmentId !== null) {
    if (intent.resolvedOriginEnvironmentId !== args.environmentId)
      throw new AgentTeamStateError(
        "conflict",
        "The frozen team environment cannot be rebound",
      );
    return { kind: "bound", created: false, intent } as const;
  }
  const startup = observedStartup ?? startupSnapshot(origin.startupContext);
  const selection = environmentProviderSelectionSchema.safeParse(
    environment.environmentProviderSelection,
  );
  const frozen = intent.originEnvironmentIntent;
  if (
    startup === null ||
    startup.provisioningId !== intent.originProvisioningId ||
    startup.environmentId !== args.environmentId ||
    startup.environmentIntent.type !== "provider" ||
    !startup.environmentIntent.selectionResolved ||
    startup.environmentIntent.environmentProviderId !==
      frozen.environmentProviderId ||
    startup.environmentIntent.machine.type !== "existing" ||
    startup.environmentIntent.machine.hostId !== intent.originHostId ||
    !selection.success ||
    !isDeepStrictEqual(
      selection.data.machine,
      startup.environmentIntent.machine,
    ) ||
    !isDeepStrictEqual(
      selection.data.inputs,
      startup.environmentIntent.inputs,
    ) ||
    (frozen.selectionResolved &&
      (!isDeepStrictEqual(frozen.machine, startup.environmentIntent.machine) ||
        !isDeepStrictEqual(frozen.inputs, startup.environmentIntent.inputs)))
  )
    throw new AgentTeamStateError(
      "conflict",
      "The team environment does not match its durable provisioning operation",
    );
  const updated = tx
    .update(agentTeamChatIntents)
    .set({
      resolvedOriginEnvironmentId: args.environmentId,
      updatedAt: args.now,
    })
    .where(
      and(
        eq(agentTeamChatIntents.id, intent.id),
        eq(agentTeamChatIntents.state, "accepted"),
        isNull(agentTeamChatIntents.resolvedOriginEnvironmentId),
      ),
    )
    .returning({ id: agentTeamChatIntents.id })
    .get();
  if (updated === undefined)
    throw new AgentTeamStateError(
      "conflict",
      "The team environment binding changed",
    );
  return {
    kind: "bound",
    created: true,
    intent: getAgentTeamChatIntent(tx, intent.id)!,
  } as const;
}

export function bindAgentTeamChatOriginEnvironmentInTransaction(
  tx: DbTransaction,
  args: { intentId: string; environmentId: string; now: number },
) {
  return bindOriginEnvironmentFromObservedStartupInTransaction(tx, args);
}

export function bindPendingAgentTeamChatOriginEnvironmentsBeforeStartupRewriteInTransaction(
  tx: DbTransaction,
  args: { threadId: string; startupContext: string; now: number },
): number {
  const pending = tx
    .select({ id: agentTeamChatIntents.id })
    .from(agentTeamChatIntents)
    .where(
      and(
        eq(agentTeamChatIntents.originThreadId, args.threadId),
        eq(agentTeamChatIntents.state, "accepted"),
        isNotNull(agentTeamChatIntents.originProvisioningId),
        isNull(agentTeamChatIntents.resolvedOriginEnvironmentId),
        sql`json_extract(${agentTeamChatIntents.originEnvironmentIntent}, '$.type') = 'provider'`,
      ),
    )
    .all();
  if (pending.length === 0) return 0;
  const origin = tx
    .select({
      environmentId: threads.environmentId,
      startupContext: threads.startupContext,
    })
    .from(threads)
    .where(eq(threads.id, args.threadId))
    .get();
  if (origin === undefined) return 0;
  const previous = startupSnapshot(origin.startupContext);
  const next = startupSnapshot(args.startupContext);
  if (
    previous?.environmentIntent.type !== "provider" ||
    next?.environmentIntent.type !== "reuse"
  )
    return 0;
  if (
    previous.provisioningId !== next.provisioningId ||
    next.environmentId === null ||
    next.environmentIntent.environmentId !== next.environmentId ||
    origin.environmentId !== next.environmentId
  )
    throw new AgentTeamStateError(
      "conflict",
      "The team environment rewrite does not match its provisioning operation",
    );
  const observedStartup = { ...previous, environmentId: next.environmentId };
  let bound = 0;
  for (const row of pending)
    if (
      bindOriginEnvironmentFromObservedStartupInTransaction(
        tx,
        { intentId: row.id, environmentId: next.environmentId, now: args.now },
        observedStartup,
      ).created
    )
      bound += 1;
  return bound;
}

export function bindPendingAgentTeamChatOriginEnvironmentsInTransaction(
  tx: DbTransaction,
  args: { threadId: string; now: number },
): number {
  const pending = tx
    .select({ id: agentTeamChatIntents.id })
    .from(agentTeamChatIntents)
    .where(
      and(
        eq(agentTeamChatIntents.originThreadId, args.threadId),
        eq(agentTeamChatIntents.state, "accepted"),
        isNotNull(agentTeamChatIntents.originProvisioningId),
        sql`json_extract(${agentTeamChatIntents.originEnvironmentIntent}, '$.type') = 'provider'`,
      ),
    )
    .all();
  if (pending.length === 0) return 0;
  const origin = tx
    .select({
      environmentId: threads.environmentId,
      startupContext: threads.startupContext,
    })
    .from(threads)
    .where(eq(threads.id, args.threadId))
    .get();
  if (origin?.environmentId == null) return 0;
  const startup = startupSnapshot(origin.startupContext);
  if (startup?.environmentId == null) return 0;
  let bound = 0;
  for (const row of pending)
    if (
      bindAgentTeamChatOriginEnvironmentInTransaction(tx, {
        intentId: row.id,
        environmentId: origin.environmentId,
        now: args.now,
      }).created
    )
      bound += 1;
  return bound;
}
