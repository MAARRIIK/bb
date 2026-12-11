import { captureChatIntent } from "./agent-team-chat-capabilities.js";
import { isDeepStrictEqual } from "node:util";
import {
  AgentTeamStateError,
  getEnvironment,
  getThread,
  type PublicThreadMessageMutationIdentity,
} from "@bb/db";
import {
  agentTeamChatInputSchema,
  DEFAULT_SERVICE_TIER,
  type AgentTeamDefinition,
  type JsonObject,
  type Thread,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  createThreadRecord,
  getThreadSafe,
} from "../threads/thread-create-helpers.js";
import type {
  ThreadCreateServiceRequest,
  ThreadCreateServiceRequestInput,
} from "../threads/thread-create-request.js";
import { resolveCreateThreadEnvironment } from "../threads/thread-default-policy.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import { suppliedWorkspacePathRefusal } from "../threads/workspace-path-claims.js";
import { deriveTitleFallback } from "../threads/title-generation.js";
import {
  requestThreadEnvironmentOnlyProvision,
  scheduleThreadProvisioningAdvance,
} from "../threads/thread-provisioning.js";
import { runThreadLifecycleInTransaction } from "../threads/lifecycle/run.js";
import { freezeAgentTeamChatEnvironment } from "./agent-team-chat-origin-environment.js";
import {
  prepareAndWakeAgentTeamChatIntent,
  resolveAgentTeamChatCaptureRoute,
} from "./agent-team-chat-entry.js";

type CreateDeps = LoggedPendingInteractionWorkSessionDeps;

export async function createAgentTeamChatOrigin(
  deps: CreateDeps,
  args: {
    request: ThreadCreateServiceRequestInput;
    parentThread: Thread | null;
    pluginMetadata: ThreadCreateServiceRequest["pluginMetadata"];
    snapshot: AgentTeamDefinition;
    requestIdentity: JsonObject;
    identity: PublicThreadMessageMutationIdentity;
    clientMessageId: string;
  },
): Promise<Thread> {
  const selectedEntry = args.snapshot.roles.find(
    (role) => role.id === args.snapshot.entryRoleId,
  );
  if (selectedEntry === undefined)
    throw new ApiError(
      409,
      "agent_team_unavailable",
      "The attached team entry role is unavailable",
    );
  if (
    (args.request.providerId !== undefined &&
      args.request.providerId !== selectedEntry.providerId) ||
    (args.request.model !== undefined &&
      args.request.model !== selectedEntry.model) ||
    (args.request.reasoningLevel !== undefined &&
      args.request.reasoningLevel !== selectedEntry.reasoningLevel)
  )
    throw new ApiError(
      409,
      "team_execution_override_unsupported",
      "The requested execution must match the attached team entry role",
    );
  if (
    Object.keys(args.request.sessionOptions ?? {}).length > 0 ||
    args.request.accountBindingId != null ||
    args.request.pluginSubmission !== undefined ||
    args.request.senderThreadId !== undefined ||
    Object.keys(args.request.executionInputSources ?? {}).length > 0
  )
    throw new ApiError(
      409,
      "team_create_options_unsupported",
      "Team chat creation does not support native session, account, sender or execution source overrides",
    );
  const requestedEnvironment = await resolveCreateThreadEnvironment(deps, {
    parentThread: args.parentThread,
    projectId: args.request.projectId,
    requestedEnvironment: args.request.environment,
  });
  const placement = freezeAgentTeamChatEnvironment(deps, {
    projectId: args.request.projectId,
    environment: requestedEnvironment,
  });
  if (
    requestedEnvironment.type === "host" &&
    requestedEnvironment.workspace.type === "unmanaged"
  ) {
    const path =
      placement.environmentIntent.type === "provider" &&
      placement.environmentIntent.inputs !== null &&
      typeof placement.environmentIntent.inputs === "object" &&
      !Array.isArray(placement.environmentIntent.inputs)
        ? placement.environmentIntent.inputs.path
        : null;
    if (typeof path !== "string")
      throw new ApiError(
        400,
        "invalid_request",
        "The selected host workspace has no path",
      );
    const session = await ensureHostSessionReadyForWork(deps, {
      hostId: placement.hostId,
    });
    const refusal = suppliedWorkspacePathRefusal(deps.db, {
      dataDir: session.dataDir,
      hostId: placement.hostId,
      path,
      projectId: args.request.projectId,
    });
    if (refusal !== null) throw new ApiError(409, "invalid_request", refusal);
  }
  const route = resolveAgentTeamChatCaptureRoute(deps, {
    projectId: args.request.projectId,
    originHostId: placement.hostId,
    originEnvironmentIntent: placement.environmentIntent,
    expectedSnapshot: args.snapshot,
  });
  if (!isDeepStrictEqual(route.snapshot, args.snapshot))
    throw new ApiError(
      409,
      "agent_team_changed",
      "The attached team changed before capture",
    );
  const entry = route.snapshot.roles.find(
    (role) => role.id === route.snapshot.entryRoleId,
  );
  if (entry === undefined)
    throw new ApiError(
      409,
      "agent_team_unavailable",
      "The attached team entry role is unavailable",
    );
  const source = agentTeamChatInputSchema.safeParse(
    args.request.input.map(({ visibility: _visibility, ...part }) => part),
  );
  if (
    !source.success ||
    args.request.input.some((part) => part.visibility === "agent-only")
  )
    throw new ApiError(
      400,
      "invalid_request",
      "Team chat requires visible source input",
    );
  const request: ThreadCreateServiceRequest = {
    ...args.request,
    environment: requestedEnvironment,
    originKind: null,
    pluginMetadata: args.pluginMetadata,
    providerId: entry.providerId,
    parentNotifications: args.request.parentNotifications ?? "auto",
    titleFallback: deriveTitleFallback(args.request.input),
    visibility:
      args.request.visibility ?? args.parentThread?.visibility ?? "visible",
  };
  const environment =
    placement.environmentId === null
      ? null
      : getEnvironment(deps.db, placement.environmentId);
  let provisionEnvironment = false;
  let intentId: string | null = null;
  let thread: Thread;
  try {
    thread = createThreadRecord(deps, {
      request,
      executionKind: "team-origin",
      environmentId: placement.environmentId,
      beforeCommit: ({ tx, threadId }) => {
        if (environment?.status !== "ready") {
          const origin = getThread(tx, threadId);
          if (origin === null)
            throw new ApiError(
              500,
              "internal_error",
              "The team chat origin is missing",
            );
          const context = requestThreadEnvironmentOnlyProvision(
            { ...deps, db: tx },
            {
              thread: origin,
              environmentIntent: placement.environmentIntent,
              titleProvided: Boolean(request.title),
            },
          );
          if (context === null)
            throw new ApiError(
              409,
              "agent_team_placement_rejected",
              "The team chat environment could not be prepared",
            );
          provisionEnvironment = true;
        } else {
          for (const type of [
            "provisioning.started",
            "provisioning.seeded",
          ] as const) {
            const outcome = runThreadLifecycleInTransaction(
              { db: tx, hub: deps.hub, logger: deps.logger },
              threadId,
              { type },
            );
            if (outcome.refusal !== null)
              throw new ApiError(
                409,
                "agent_team_origin_not_ready",
                "The team conversation could not become ready",
              );
          }
        }
        const captured = captureChatIntent(tx, {
          identity: {
            operation: "create",
            clientMutationId: args.identity.clientMutationId,
          },
          requestIdentity: args.requestIdentity,
          projectId: request.projectId,
          originThreadId: threadId,
          clientMessageId: args.clientMessageId,
          route,
          source: {
            input: source.data,
            deliveryMode: "queue",
            sendAt: args.request.sendAt ?? null,
            dependsOnQueuedMessageIds: [],
            clientLanguage: args.request.clientLanguage ?? null,
            permissionCeiling:
              args.request.permissionMode ?? entry.permissionMode,
            serviceTier: args.request.serviceTier ?? DEFAULT_SERVICE_TIER,
            requestedEnvironmentIntent: placement.environmentIntent,
          },
          now: Date.now(),
        });
        if (captured.kind !== "created")
          throw new ApiError(
            409,
            "client_mutation_in_flight",
            "The conversation creation has already been accepted",
          );
        intentId = captured.intent.id;
      },
    });
  } catch (error) {
    if (error instanceof AgentTeamStateError)
      throw new ApiError(
        error.code === "not_found" ? 404 : 409,
        "agent_team_capture_rejected",
        error.message,
      );
    throw error;
  }
  if (intentId === null)
    throw new ApiError(
      500,
      "internal_error",
      "The team chat source was not captured",
    );
  if (provisionEnvironment) scheduleThreadProvisioningAdvance(deps, thread.id);
  await prepareAndWakeAgentTeamChatIntent(deps, {
    intentId,
    originThreadId: thread.id,
  });
  return getThreadSafe(deps, thread.id);
}
