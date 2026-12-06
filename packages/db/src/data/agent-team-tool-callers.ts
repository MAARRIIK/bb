import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import {
  clientTurnRequestIdSchema,
  type ProviderSessionSource,
} from "@bb/domain";
import type { DbTransaction } from "../connection.js";
import {
  agentTeamManagedInputs,
  events,
  queuedTaskRuns,
  threadRunStates,
} from "../schema.js";
import {
  AgentTeamStateError,
  getAgentTeamRuntimeContext,
} from "./agent-teams.js";
import { getEnvironment } from "./environments.js";
import { getActiveStoredTurnId } from "./events.js";
import { getSessionById } from "./sessions.js";
import { getThread } from "./threads.js";

export function requireCurrentAgentTeamToolCallerInTransaction(
  tx: DbTransaction,
  args: {
    authenticatedHostId: string;
    sessionId: string;
    threadId: string;
    providerThreadId: string;
    turnId: string;
    source: ProviderSessionSource | null;
  },
) {
  const source = args.source;
  if (source === null)
    throw new AgentTeamStateError(
      "invalid",
      "Managed tools require an explicit provider source",
    );
  const session = getSessionById(tx, { sessionId: args.sessionId });
  const thread = getThread(tx, args.threadId);
  const environment =
    thread?.environmentId == null
      ? null
      : getEnvironment(tx, thread.environmentId);
  if (
    session?.status !== "active" ||
    session.hostId !== args.authenticatedHostId ||
    environment?.hostId !== args.authenticatedHostId
  )
    throw new AgentTeamStateError(
      "invalid",
      "Managed tool transport does not own this execution host",
    );
  if (
    thread === null ||
    thread.status !== "active" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.providerId !== source.providerId ||
    thread.providerSessionId !== source.providerSessionId
  )
    throw new AgentTeamStateError(
      "stopped",
      "Managed tool execution is not current and active",
    );
  const context = getAgentTeamRuntimeContext(tx, thread.id);
  if (context === null)
    throw new AgentTeamStateError(
      "invalid",
      "Managed tools require an owned team execution",
    );
  const stopping = tx
    .select({ requestedAt: threadRunStates.stopRequestedAt })
    .from(threadRunStates)
    .where(eq(threadRunStates.threadId, thread.id))
    .get();
  if (stopping?.requestedAt != null)
    throw new AgentTeamStateError(
      "stopped",
      "Managed tool execution has a runtime Stop intent",
    );
  if (
    thread.projectId !== context.request.projectId ||
    environment.projectId !== thread.projectId ||
    context.request.snapshot.roles.find(
      (role) => role.id === context.task.roleId,
    )?.providerId !== source.providerId
  )
    throw new AgentTeamStateError(
      "invalid",
      "Managed tool execution does not match its accepted role and project",
    );
  if (getActiveStoredTurnId(tx, thread.id) !== args.turnId)
    throw new AgentTeamStateError(
      "stopped",
      "Managed tool turn is not the active root turn",
    );
  const started = tx
    .select({
      turnId: events.turnId,
      providerThreadId: events.providerThreadId,
      providerId: events.providerId,
      providerSessionId: events.providerSessionId,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, thread.id),
        eq(events.type, "turn/started"),
        isNull(events.parentToolCallId),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();
  if (
    started?.turnId !== args.turnId ||
    started.providerThreadId !== args.providerThreadId ||
    started.providerId !== source.providerId ||
    started.providerSessionId !== source.providerSessionId
  )
    throw new AgentTeamStateError(
      "invalid",
      "Managed tool source does not match the persisted root turn",
    );
  const matches = tx
    .select({ input: agentTeamManagedInputs, run: queuedTaskRuns })
    .from(agentTeamManagedInputs)
    .innerJoin(
      queuedTaskRuns,
      and(
        eq(
          queuedTaskRuns.queuedMessageId,
          agentTeamManagedInputs.queuedMessageId,
        ),
        eq(queuedTaskRuns.threadId, thread.id),
      ),
    )
    .where(
      and(
        eq(agentTeamManagedInputs.executionId, context.execution.id),
        eq(
          agentTeamManagedInputs.taskGeneration,
          context.execution.taskGeneration,
        ),
        eq(
          agentTeamManagedInputs.requestGeneration,
          context.execution.requestGeneration,
        ),
        eq(queuedTaskRuns.state, "running"),
        eq(queuedTaskRuns.turnId, args.turnId),
        eq(queuedTaskRuns.providerId, source.providerId),
        source.providerSessionId === null
          ? isNull(queuedTaskRuns.providerSessionId)
          : eq(queuedTaskRuns.providerSessionId, source.providerSessionId),
        isNotNull(queuedTaskRuns.requestId),
      ),
    )
    .limit(2)
    .all();
  const match = matches[0];
  if (matches.length !== 1 || match === undefined)
    throw new AgentTeamStateError(
      "invalid",
      "Managed tools require one exact admitted input",
    );
  return {
    context,
    input: match.input,
    run: match.run,
    actualRequestId: clientTurnRequestIdSchema.parse(match.run.requestId),
    source: Object.freeze({ ...source }),
    turnId: args.turnId,
    hostId: args.authenticatedHostId,
    sessionId: session.id,
    daemonProtocolVersion: session.protocolVersion,
  };
}
