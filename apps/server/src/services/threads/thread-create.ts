import {
  bindAgentTeamGraphDecisionInTransaction,
  requireAgentTeamGraphDecisionForMaterializationInTransaction,
} from "@bb/db";
import { assertThreadIsNotAgentTeamGraphControl } from "../teams/agent-team-thread-ownership.js";
import { isDeepStrictEqual } from "node:util";
import { requestThreadStorageDeletion } from "./thread-lifecycle.js";
import { captureClientLanguage } from "./thread-response-language.js";
import { seedThreadSessionOptionSelections } from "./thread-session-options.js";
import {
  admitAfterPathClaimsSettle,
  assertEnvironmentPathAvailable,
} from "../environments/path-admission.js";
import {
  FORK_HISTORY_COPY_MARK,
  AgentTeamStateError,
  assertProviderThreadMessageMutationClaimInTransaction,
  bindProviderThreadMessageMutationThreadInTransaction,
  getPublicThreadMessageMutationReplay,
  releaseFailedCatalogReservation,
  markProviderThreadMessageMutationUncertainInTransaction,
  reserveProviderThreadMessageMutationInTransaction,
  type PublicThreadMessageMutationIdentity,
  type ProviderThreadMessageMutationClaim,
  assertProviderAccountBindingCurrent,
  bindThreadProviderAccountInTransaction,
  getProviderAccountBindingSnapshot,
  getDefaultProviderAccountRef,
  getThreadProviderAccountBinding,
  ProviderAccountBindingStateError,
  getEnvironment,
  getThread,
  listThreadIdsCopyingForkHistory,
  markThreadDeleted,
  enqueueAgentTeamTaskInTransaction,
  assertAgentTeamDispatchInTransaction,
  type DbTransaction,
  type DbQueryConnection,
} from "@bb/db";
import {
  describeSessionOptionConflict,
  jsonObjectSchema,
  type JsonObject,
  type AgentTeamDefinition,
  modelSessionOptionConflict,
  type Project,
  type ProviderAccountBindingSnapshot,
  type SessionOptionSelections,
  type Thread,
  type ThreadOriginKind,
  type ThreadVisibility,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { assertProviderAcceptsPromptActions } from "../providers/provider-plan-command.js";
import { ApiError } from "../../errors.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import { buildExecutionOptions } from "./thread-commands.js";
import {
  copyForkSourceHistory,
  resolveThreadForkPoint,
  type ThreadForkPoint,
} from "./thread-fork-history.js";
import {
  rememberProjectExecutionDefaultsForCreate,
  resolveProjectExecutionDefaultsForCreate,
} from "./project-execution-defaults.js";
import { resolvePromptAttachmentReferences } from "../projects/attachments.js";
import {
  providerCatalogDirectory,
  projectCheckoutPathOnHost,
} from "../projects/project-workspace.js";
import {
  appendPluginMentionContext,
  captureUserMessageSentTelemetry,
} from "./thread-send.js";
import {
  attemptDispatch,
  hostIdForEnvironmentIntent,
  type PendingThreadStartContext,
} from "./dispatch-attempt.js";
import { emitPluginThreadDeleted } from "../plugins/plugin-thread-events.js";
import {
  createThreadRecord,
  getThreadSafe,
  requirePublicProjectForThreadCreate,
} from "./thread-create-helpers.js";
import {
  resolveStableThreadRequestEnvironment,
  type ResolvedStableThreadRequestEnvironment,
} from "./thread-request-eligibility.js";
import {
  requireEnvironmentPlacementHost,
  resolveThreadEnvironmentPlacement,
} from "./thread-environment-placement.js";
import { resolveCreateThreadEnvironment } from "./thread-default-policy.js";
import { assertValidParentThread } from "./thread-parent.js";
import {
  type ThreadCreateServiceRequestInput,
  type ThreadCreateServiceRequest,
} from "./thread-create-request.js";
import { resolveDispatchAuthor } from "./dispatch-author.js";
import { getActiveTurnId } from "./thread-events.js";
import {
  resolveTelemetryInitiator,
  initiatorTelemetryProperty,
} from "./telemetry-initiator.js";
import { deriveForkTitle, deriveTitleFallback } from "./title-generation.js";
import type { ThreadProvisionEnvironmentIntent } from "./thread-startup-store.js";
import {
  acceptedAuto,
  autoExecution,
  requireAutoRequest,
  checkAutoAccount,
} from "./codex-auto.js";
import { resolveSystemProviderModels } from "../system/execution-options.js";
import { requestBoundProviderModelsForPlacement } from "../providers/provider-account-bindings.js";
import {
  getEnvironmentProvider,
  listEnvironmentCompositions,
} from "../plugins/plugin-environment-provider-registry.js";

import { createAgentTeamChatOrigin } from "../teams/agent-team-chat-origin-create.js";
import { getAttachedProjectChatTeam } from "../teams/agent-team-chat-entry.js";

type ThreadCreateDeps = LoggedPendingInteractionWorkSessionDeps;

interface CreateProvisioningThreadArgs {
  mutationClaim?: ProviderThreadMessageMutationClaim;
  accountBinding: ProviderAccountBindingSnapshot | null;
  managedTask?:
    | {
        graphDecisionId: string;
      }
    | {
        taskId: string;
        taskGeneration: number;
        requestGeneration: number;
        beforeCommit?: (tx: DbTransaction) => void;
      };
  environmentId: string | null;
  defaultModel: string | null;
  fork: ThreadForkPoint | null;
  request: ThreadCreateServiceRequest;
  providerInput?: ThreadCreateServiceRequestInput["input"];
}

interface ResolveForkPointArgs {
  originKind: ThreadOriginKind | null;
  providerId: string;
  sourceSeqEnd: number | undefined;
  sourceThread: Thread | null;
}

interface CatalogDefaultModel {
  model: string;
  providerId: string;
}

interface ResolveCatalogDefaultModelArgs {
  cwd?: string;
  defaultModel: string | null;
  hostId: string | null;
  providerId: string;
  providerFallbackCandidates: readonly string[];
  requestedModel: string | null;
}

async function loadCatalogDefaultForProvider(
  deps: ThreadCreateDeps,
  args: { cwd?: string; hostId: string; providerId: string },
): Promise<CatalogDefaultModel | ApiError> {
  const catalog = await resolveSystemProviderModels(deps, {
    ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
    hostId: args.hostId,
    providerId: args.providerId,
  });
  if (catalog.modelLoadError !== null) {
    return new ApiError(
      503,
      "model_catalog_unavailable",
      `Unable to load ${args.providerId} models to resolve the default. Try again once the host is connected and the provider is ready.`,
      {
        details: catalog.modelLoadError,
        retryable: true,
      },
    );
  }
  const defaultModel =
    catalog.models.find((model) => model.isDefault) ?? catalog.models[0];
  if (defaultModel === undefined) {
    return new ApiError(
      503,
      "model_catalog_unavailable",
      `The ${args.providerId} model catalog is empty, so no default model can be resolved.`,
      true,
    );
  }
  return { model: defaultModel.model, providerId: args.providerId };
}

type CreateModelCatalog = Pick<
  Awaited<ReturnType<typeof resolveSystemProviderModels>>,
  "models" | "selectedOnlyModels"
>;

interface ResolveSessionOptionDefaultModelArgs {
  catalog: CreateModelCatalog | null;
  cwd?: string;
  defaultModel: string | null;
  hostId: string | null;
  providerId: string;
  requestedModel: string | null;
  selections: SessionOptionSelections;
}

async function resolveSessionOptionDefaultModel(
  deps: ThreadCreateDeps,
  args: ResolveSessionOptionDefaultModelArgs,
): Promise<string | null> {
  const model = args.requestedModel ?? args.defaultModel;
  if (
    model === null ||
    args.hostId === null ||
    Object.keys(args.selections).length === 0
  ) {
    return args.defaultModel;
  }
  const catalog =
    args.catalog ??
    (await resolveSystemProviderModels(deps, {
      ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
      hostId: args.hostId,
      providerId: args.providerId,
    }));
  if ("modelLoadError" in catalog && catalog.modelLoadError !== null) {
    return args.defaultModel;
  }
  const chosen = [...catalog.models, ...catalog.selectedOnlyModels].find(
    (candidate) => candidate.model === model,
  );
  const conflict =
    chosen === undefined
      ? null
      : modelSessionOptionConflict(chosen, args.selections);
  const compatible = catalog.models.filter(
    (candidate) =>
      modelSessionOptionConflict(candidate, args.selections) === null,
  );
  const replacement =
    compatible.find((candidate) => candidate.isDefault) ?? compatible[0];
  if (chosen === undefined || conflict === null || replacement === undefined) {
    return args.defaultModel;
  }
  if (args.requestedModel !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      `${chosen.displayName || chosen.model} cannot run with the chosen options: ${describeSessionOptionConflict(conflict)}. ${replacement.displayName || replacement.model} can.`,
    );
  }
  return replacement.model;
}

async function resolveCatalogDefaultModel(
  deps: ThreadCreateDeps,
  args: ResolveCatalogDefaultModelArgs,
): Promise<CatalogDefaultModel | null> {
  if (args.defaultModel !== null || args.requestedModel !== null) {
    return null;
  }

  if (args.hostId === null) {
    throw new ApiError(
      400,
      "model_required",
      "Pick a model: this environment provider has no machine yet to list a default from, and the project has no remembered one.",
    );
  }

  const candidates = [args.providerId, ...args.providerFallbackCandidates];
  let lastError: ApiError | null = null;
  for (const providerId of candidates) {
    const result = await loadCatalogDefaultForProvider(deps, {
      ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
      hostId: args.hostId,
      providerId,
    });
    if (!(result instanceof ApiError)) {
      return result;
    }
    lastError = result;
  }
  throw lastError;
}

function sourceAccountBindingForCreate(
  deps: Pick<ThreadCreateDeps, "db">,
  args: {
    sourceThread: Thread | null;
    accountBindingId: string | null | undefined;
  },
): ProviderAccountBindingSnapshot | null {
  if (args.sourceThread === null) return null;
  const binding = getThreadProviderAccountBinding(
    deps.db,
    args.sourceThread.id,
  );
  if (
    args.accountBindingId !== undefined &&
    args.accountBindingId !== (binding?.bindingId ?? null)
  )
    throw new ApiError(
      409,
      "account_binding_source_mismatch",
      "A fork must preserve its source conversation's account binding",
    );
  return binding;
}

function resolveCreateAccountBinding(
  deps: ThreadCreateDeps,
  args: {
    bindingId: string | null;
    hostId: string | null;
    providerId: string;
    cwd: string | undefined;
    sourceBinding: ProviderAccountBindingSnapshot | null;
  },
): ProviderAccountBindingSnapshot | null {
  if (args.bindingId === null) return null;
  if (args.hostId === null || args.cwd === undefined)
    throw new ApiError(
      409,
      "account_binding_placement_unavailable",
      "Account-bound creation requires an existing machine and a known workspace path",
    );
  if (
    deps.providerRegistry.get(args.providerId)?.info.maintenance
      .experimental_currentAccount !== true
  )
    throw new ApiError(
      409,
      "account_binding_unsupported",
      "This provider does not support a confirmed current-account binding",
    );
  let snapshot: ProviderAccountBindingSnapshot;
  try {
    snapshot = getProviderAccountBindingSnapshot(deps.db, args.bindingId, {
      hostId: args.hostId,
      providerId: args.providerId,
    });
  } catch (error) {
    if (error instanceof ProviderAccountBindingStateError)
      throw new ApiError(
        409,
        "account_binding_unavailable",
        "The selected account binding is not active for this machine and provider",
      );
    throw error;
  }
  if (
    args.sourceBinding !== null &&
    !isDeepStrictEqual(snapshot, args.sourceBinding)
  )
    throw new ApiError(
      409,
      "account_binding_source_mismatch",
      "A fork must preserve its source conversation's exact account binding",
    );
  return snapshot;
}

function resolveBoundCatalogModel(
  catalog: CreateModelCatalog,
  args: { defaultModel: string | null; requestedModel: string | null },
): string {
  const allModels = [...catalog.models, ...catalog.selectedOnlyModels];
  if (args.requestedModel !== null) {
    if (!allModels.some((model) => model.model === args.requestedModel))
      throw new ApiError(
        400,
        "invalid_request",
        "The selected model is not available for the selected account",
      );
    return args.requestedModel;
  }
  if (
    args.defaultModel !== null &&
    allModels.some((model) => model.model === args.defaultModel)
  )
    return args.defaultModel;
  const model =
    catalog.models.find((candidate) => candidate.isDefault) ??
    catalog.models[0];
  if (model === undefined)
    throw new ApiError(
      503,
      "model_catalog_unavailable",
      "The selected account has no models available to resolve a default",
    );
  return model.model;
}

function resolveForkPoint(
  deps: Pick<ThreadCreateDeps, "db" | "providerRegistry">,
  args: ResolveForkPointArgs,
): ThreadForkPoint | null {
  if (args.originKind === null || args.sourceThread === null) {
    return null;
  }
  if (!deps.providerRegistry.supportsFork(args.providerId)) {
    return null;
  }
  if (args.sourceThread.providerId !== args.providerId) {
    return null;
  }
  const sourceEnvironmentId = args.sourceThread.environmentId;
  if (sourceEnvironmentId === null) {
    return null;
  }
  const sourceEnvironment = getEnvironment(deps.db, sourceEnvironmentId);
  if (sourceEnvironment === null) {
    return null;
  }
  return resolveThreadForkPoint(deps, {
    sourceSeqEnd: args.sourceSeqEnd,
    sourceThread: args.sourceThread,
  });
}

function assertForkSourceHost(
  deps: Pick<ThreadCreateDeps, "db">,
  args: {
    childHostId: string | null;
    originKind: ThreadOriginKind | null;
    sourceThread: Thread | null;
  },
): void {
  if (args.originKind !== "fork" || args.sourceThread === null) {
    return;
  }
  const sourceEnvironment =
    args.sourceThread.environmentId === null
      ? null
      : getEnvironment(deps.db, args.sourceThread.environmentId);
  if (sourceEnvironment !== null && args.childHostId === null) {
    throw new ApiError(
      400,
      "invalid_request",
      `Fork environment must name the source thread's host (${sourceEnvironment.hostId})`,
    );
  }
  if (
    sourceEnvironment !== null &&
    sourceEnvironment.hostId !== args.childHostId
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      `Fork environment must use the source thread's host (${sourceEnvironment.hostId}), not ${args.childHostId}`,
    );
  }
}

function childHostIdForResolvedEnvironment(
  resolvedEnvironment: ResolvedStableThreadRequestEnvironment,
): string {
  switch (resolvedEnvironment.type) {
    case "reuse":
      return resolvedEnvironment.environment.hostId;
    case "host":
      return resolvedEnvironment.hostId;
    case "personal":
      return resolvedEnvironment.hostId;
  }
}

function modelCatalogCwdForResolvedEnvironment(
  resolvedEnvironment: ResolvedStableThreadRequestEnvironment,
): string | undefined {
  switch (resolvedEnvironment.type) {
    case "reuse":
      return resolvedEnvironment.environment.path ?? undefined;
    case "host":
      return (
        resolvedEnvironment.unmanagedPath ??
        resolvedEnvironment.localSource?.path ??
        undefined
      );
    case "personal":
      return undefined;
  }
}

function requestUsesPersonalWorkspace(
  request: ThreadCreateServiceRequestInput,
): boolean {
  return (
    request.environment.type === "host" &&
    request.environment.workspace.type === "personal"
  );
}

function assertProjectWorkspaceCompatibility(
  project: Project,
  request: ThreadCreateServiceRequestInput,
): void {
  const personalWorkspace = requestUsesPersonalWorkspace(request);
  if (project.kind === "personal") {
    if (
      request.environment.type !== "reuse" &&
      request.environment.type !== "provider" &&
      request.environment.type !== "project-default" &&
      !(
        request.environment.type === "host" &&
        request.environment.workspace.type === "unmanaged" &&
        request.environment.workspace.path === null
      ) &&
      !personalWorkspace
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        "Personal project threads must use a personal workspace",
      );
    }
    return;
  }

  if (personalWorkspace) {
    throw new ApiError(
      400,
      "invalid_request",
      "Personal workspaces are only supported for the personal project",
    );
  }
}

function assertGenericThreadLineage(
  db: DbQueryConnection,
  request: Pick<
    ThreadCreateServiceRequestInput,
    "parentThreadId" | "lifecycleOwnerThreadId" | "sourceThreadId"
  >,
): void {
  if (request.parentThreadId !== undefined)
    assertThreadIsNotAgentTeamGraphControl(db, request.parentThreadId);
  if (request.lifecycleOwnerThreadId !== undefined)
    assertThreadIsNotAgentTeamGraphControl(db, request.lifecycleOwnerThreadId);
  if (request.sourceThreadId !== undefined)
    assertThreadIsNotAgentTeamGraphControl(db, request.sourceThreadId);
}

function requireLiveSourceThread(
  deps: { db: DbQueryConnection },
  args: {
    projectId: string;
    sourceThreadId: string;
  },
): Thread {
  const sourceThread = getThread(deps.db, args.sourceThreadId);
  if (sourceThread === null) {
    throw new ApiError(400, "invalid_request", "sourceThreadId not found");
  }
  if (sourceThread.projectId !== args.projectId) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId must belong to the same project",
    );
  }
  if (sourceThread.archivedAt !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId must reference an unarchived thread",
    );
  }
  if (sourceThread.deletedAt !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId must reference a non-deleted thread",
    );
  }
  assertThreadIsNotAgentTeamGraphControl(deps.db, sourceThread.id);
  return sourceThread;
}

/**
 * Creates the thread row and hands its first message to the dispatch
 * checkpoint.
 *
 * This is the whole of thread creation's dispatch story now, and it replaced a
 * pair of near-identical functions — one that provisioned immediately and one
 * that queued the first turn — whose only real difference was
 * whether anything was allowed to run yet. That is a question the checkpoint
 * answers, so asking it here as well meant two code paths that had to be kept
 * in agreement about forks, execution defaults, telemetry and cleanup.
 *
 * The row inserts `pending`: created, with its provider resolved, and nothing
 * provisioned. Creation itself is unhooked — it is a cheap row — and admission
 * happens at the first message's attempt. A cleared attempt moves the thread
 * to `starting` and provisions with the message riding along; a queued one
 * leaves the thread exactly where it is, with the start context recorded so a
 * later drain (or a later server) can start it.
 */
function discardUnstartedThread(deps: ThreadCreateDeps, thread: Thread): void {
  emitPluginThreadDeleted({
    ...thread,
    deletedAt: Date.now(),
    updatedAt: Date.now(),
  });
  const deleted = markThreadDeleted(deps.db, deps.hub, {
    threadId: thread.id,
  });
  if (deleted)
    requestThreadStorageDeletion(
      deps,
      deleted,
      deleted.environmentId
        ? getEnvironment(deps.db, deleted.environmentId)
        : null,
    );
}

export function discardInterruptedForkHistoryCopies(
  deps: ThreadCreateDeps,
): number {
  let discarded = 0;
  for (const threadId of listThreadIdsCopyingForkHistory(deps.db)) {
    const thread = getThread(deps.db, threadId);
    if (thread === null) continue;
    discardUnstartedThread(deps, thread);
    discarded += 1;
  }
  return discarded;
}

async function createPendingThreadAndAttemptFirstDispatch(
  deps: ThreadCreateDeps,
  args: CreateProvisioningThreadArgs & {
    environmentIntent: ThreadProvisionEnvironmentIntent;
    sendAt: number | undefined;
  },
) {
  const managedTask = args.managedTask;
  if (managedTask !== undefined && "graphDecisionId" in managedTask)
    requireAgentTeamGraphDecisionForMaterializationInTransaction(deps.db, {
      decisionId: managedTask.graphDecisionId,
      now: Date.now(),
    });
  const { permissionMode, serviceTier } = args.request;
  if (
    managedTask !== undefined &&
    (permissionMode === undefined || serviceTier === undefined)
  ) {
    throw new ApiError(
      409,
      "agent_team_dispatch_rejected",
      "Managed task execution parameters must be explicit",
    );
  }
  if (managedTask === undefined)
    assertGenericThreadLineage(deps.db, args.request);
  if (args.request.sourceThreadId) {
    requireLiveSourceThread(deps, {
      projectId: args.request.projectId,
      sourceThreadId: args.request.sourceThreadId,
    });
  }
  const environment =
    args.environmentId === null
      ? null
      : getEnvironment(deps.db, args.environmentId);
  if (environment !== null)
    await admitAfterPathClaimsSettle(deps, () =>
      assertEnvironmentPathAvailable(deps, { ...environment, threadId: null }),
    );
  if (args.request.sourceThreadId) {
    requireLiveSourceThread(deps, {
      projectId: args.request.projectId,
      sourceThreadId: args.request.sourceThreadId,
    });
  }
  const startContext: PendingThreadStartContext = {
    environmentIntent: args.environmentIntent,
    fork: args.fork?.descriptor ?? null,
    ...(args.providerInput !== undefined
      ? { providerInput: args.providerInput }
      : {}),
    startedOnBehalfOf: args.request.startedOnBehalfOf,
    titleProvided: Boolean(args.request.title),
  };
  const placementHostId = hostIdForEnvironmentIntent(
    deps,
    args.environmentIntent,
  );
  if (placementHostId !== null)
    requireEnvironmentPlacementHost(deps, placementHostId);
  const historyEndSequence =
    args.fork !== null &&
    args.fork.historyEndSequence !== null &&
    args.request.visibility === "visible"
      ? args.fork.historyEndSequence
      : null;
  const thread = createThreadRecord(deps, {
    request: args.request,
    environmentId: args.environmentId,
    ...(managedTask !== undefined && "graphDecisionId" in managedTask
      ? { agentTeamGraphDecisionId: managedTask.graphDecisionId }
      : {}),
    ...(managedTask === undefined &&
    args.accountBinding === null &&
    args.mutationClaim === undefined &&
    args.request.sourceThreadId === undefined &&
    args.request.parentThreadId === undefined &&
    args.request.lifecycleOwnerThreadId === undefined
      ? {}
      : {
          beforeCommit: ({ tx, threadId }) => {
            if (managedTask === undefined)
              assertGenericThreadLineage(tx, args.request);
            if (args.request.sourceThreadId !== undefined)
              requireLiveSourceThread(
                { db: tx },
                {
                  projectId: args.request.projectId,
                  sourceThreadId: args.request.sourceThreadId,
                },
              );
            if (args.mutationClaim !== undefined)
              bindProviderThreadMessageMutationThreadInTransaction(tx, {
                claim: args.mutationClaim,
                threadId,
                now: Date.now(),
              });
            if (args.accountBinding !== null) {
              if (placementHostId !== args.accountBinding.hostId)
                throw new ApiError(
                  409,
                  "account_binding_thread_mismatch",
                  "The new conversation's placement no longer matches its account binding",
                );
              if (
                args.request.sourceThreadId !== undefined &&
                !isDeepStrictEqual(
                  getThreadProviderAccountBinding(
                    tx,
                    args.request.sourceThreadId,
                  ),
                  args.accountBinding,
                )
              )
                throw new ApiError(
                  409,
                  "account_binding_source_mismatch",
                  "The source conversation's account binding changed during creation",
                );
              try {
                assertProviderAccountBindingCurrent(tx, args.accountBinding);
                bindThreadProviderAccountInTransaction(tx, {
                  threadId,
                  snapshot: args.accountBinding,
                  pendingPlacementHostId: placementHostId,
                });
              } catch (error) {
                if (error instanceof ProviderAccountBindingStateError)
                  throw new ApiError(
                    409,
                    "account_binding_unavailable",
                    "The selected account binding changed during creation",
                  );
                throw error;
              }
            }
            if (managedTask === undefined) return;
            if (permissionMode === undefined || serviceTier === undefined) {
              throw new ApiError(
                409,
                "agent_team_dispatch_rejected",
                "Managed task execution parameters must be explicit",
              );
            }
            if (!("graphDecisionId" in managedTask))
              managedTask.beforeCommit?.(tx);
            if (
              args.request.parentThreadId !== undefined &&
              args.request.parentThreadId !== null
            ) {
              assertValidParentThread(
                { db: tx },
                {
                  parentThreadId: args.request.parentThreadId,
                },
              );
            }
            const execution =
              "graphDecisionId" in managedTask
                ? bindAgentTeamGraphDecisionInTransaction(tx, {
                    decisionId: managedTask.graphDecisionId,
                    now: Date.now(),
                  }).execution
                : enqueueAgentTeamTaskInTransaction(tx, {
                    taskId: managedTask.taskId,
                    taskGeneration: managedTask.taskGeneration,
                    requestGeneration: managedTask.requestGeneration,
                    threadId,
                  });
            assertAgentTeamDispatchInTransaction(tx, {
              threadId,
              queuedMessageIds: [execution.queuedMessageId],
              effectiveExecution: {
                providerId: args.request.providerId,
                model: args.request.model ?? "",
                reasoningLevel: args.request.reasoningLevel ?? "",
                permissionMode,
                serviceTier,
                providerSwitchPolicy: "manual",
                content: args.request.input,
              },
            });
          },
        }),
    startupContext: JSON.stringify({
      kind: "pending",
      ...startContext,
      ...(historyEndSequence === null
        ? {}
        : { historyCopy: FORK_HISTORY_COPY_MARK }),
    }),
  });
  if (args.managedTask !== undefined) return getThreadSafe(deps, thread.id);
  let execution: Awaited<ReturnType<typeof buildExecutionOptions>>;
  try {
    seedThreadSessionOptionSelections(deps, {
      thread,
      selections: args.request.sessionOptions ?? {},
    });
    if (args.fork !== null && historyEndSequence !== null) {
      await copyForkSourceHistory(deps, {
        fork: thread,
        historyEndSequence,
        sourceThreadId: args.fork.sourceThreadId,
      });
    }
    const executionPlanArgs = {
      ...(args.defaultModel !== null
        ? { defaultModel: args.defaultModel }
        : {}),
      hostId: hostIdForEnvironmentIntent(deps, args.environmentIntent),
      threadId: thread.id,
    };
    execution = await buildExecutionOptions(
      deps,
      args.request,
      executionPlanArgs,
    );
    await attemptDispatch(deps, {
      thread,
      ...(args.mutationClaim === undefined
        ? {}
        : { mutationClaim: args.mutationClaim }),
      payload: {
        input: args.request.input,
        clientLanguage: args.request.clientLanguage,
        mode: "start",
        ...(args.request.modelSelection
          ? { modelSelection: args.request.modelSelection }
          : {}),
        model: execution.model,
        reasoningLevel: execution.reasoningLevel,
        serviceTier: execution.serviceTier,
        permissionMode: execution.permissionMode,
        ...(args.request.executionInputSources !== undefined
          ? { executionInputSources: args.request.executionInputSources }
          : {}),
        ...(args.sendAt !== undefined ? { sendAt: args.sendAt } : {}),
      },
      source: { kind: "inline" },
      queuePayload: {
        kind: "inline",
        ...(args.request.clientLanguage === undefined
          ? {}
          : { clientLanguage: args.request.clientLanguage }),
      },
      pluginSubmission: args.request.pluginSubmission ?? null,
      systemNotice: null,
      startContext,
      executionDefaults: executionPlanArgs,
      origin: args.request.origin,
      originPluginId: args.request.originPluginId ?? null,
      startedOnBehalfOf: args.request.startedOnBehalfOf,
      trigger: "user",
    });
  } catch (error) {
    discardUnstartedThread(deps, thread);
    throw error;
  }
  if (!args.request.modelSelection)
    rememberProjectExecutionDefaultsForCreate(deps, {
      execution,
      request: args.request,
    });
  return getThreadSafe(deps, thread.id);
}

interface ResolveCreateThreadVisibilityArgs {
  parentThread: Pick<Thread, "visibility"> | null;
  requestedVisibility: ThreadVisibility | undefined;
}

function resolveCreateThreadVisibility(
  args: ResolveCreateThreadVisibilityArgs,
): ThreadVisibility {
  if (args.requestedVisibility !== undefined) {
    return args.requestedVisibility;
  }
  return args.parentThread?.visibility ?? "visible";
}

function resolveCreateThreadPluginMetadata(
  request: Pick<
    ThreadCreateServiceRequestInput,
    "originPluginId" | "pluginMetadata"
  >,
): ThreadCreateServiceRequest["pluginMetadata"] {
  if (request.pluginMetadata === undefined) {
    return null;
  }
  if (request.originPluginId === undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      'pluginMetadata requires origin "plugin"',
    );
  }
  return {
    pluginId: request.originPluginId,
    metadata: request.pluginMetadata,
  };
}

async function createThreadFromRequestImpl(
  deps: ThreadCreateDeps,
  rawRequestInput: ThreadCreateServiceRequestInput,
  options: {
    providerInput?: ThreadCreateServiceRequestInput["input"];
    forkSourceEnvironmentId?: string;
    managedTask?: CreateProvisioningThreadArgs["managedTask"];
    mutationClaim?: ProviderThreadMessageMutationClaim;
    selectedTeamSnapshot?: AgentTeamDefinition | null;
    publicMutation?: {
      identity: PublicThreadMessageMutationIdentity;
      requestIdentity: JsonObject;
      clientMessageId: string;
    };
  } = {},
) {
  const project = requirePublicProjectForThreadCreate(
    deps,
    rawRequestInput.projectId,
  );
  if (
    options.managedTask !== undefined &&
    "graphDecisionId" in options.managedTask
  )
    requireAgentTeamGraphDecisionForMaterializationInTransaction(deps.db, {
      decisionId: options.managedTask.graphDecisionId,
      now: Date.now(),
    });
  if (options.managedTask === undefined)
    assertGenericThreadLineage(deps.db, rawRequestInput);
  if (rawRequestInput.origin === "plugin") {
    if (rawRequestInput.originPluginId === undefined) {
      throw new ApiError(
        400,
        "invalid_request",
        'originPluginId is required when origin is "plugin"',
      );
    }
  } else if (rawRequestInput.originPluginId !== undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      'originPluginId requires origin "plugin"',
    );
  }
  const pluginMetadata = resolveCreateThreadPluginMetadata(rawRequestInput);
  if (
    options.managedTask !== undefined &&
    (rawRequestInput.senderThreadId !== undefined ||
      rawRequestInput.originKind != null ||
      Object.keys(rawRequestInput.sessionOptions ?? {}).length > 0 ||
      options.providerInput !== undefined ||
      options.forkSourceEnvironmentId !== undefined)
  ) {
    throw new ApiError(
      409,
      "agent_team_dispatch_rejected",
      "Managed task creation requires an independent queued execution",
    );
  }
  const requestInput = {
    ...rawRequestInput,
    clientLanguage: captureClientLanguage(
      deps.db,
      rawRequestInput.clientLanguage,
      rawRequestInput.senderThreadId ??
        rawRequestInput.parentThreadId ??
        rawRequestInput.sourceThreadId ??
        null,
    ),
  };
  assertProjectWorkspaceCompatibility(project, requestInput);
  const originKind = requestInput.originKind ?? null;
  const sourceThreadId =
    requestInput.sourceThreadId ??
    (originKind !== null ? requestInput.parentThreadId : undefined);
  const hierarchyParentThreadId =
    originKind === null ? requestInput.parentThreadId : undefined;
  const parentThread = hierarchyParentThreadId
    ? assertValidParentThread(deps, {
        parentThreadId: hierarchyParentThreadId,
      })
    : null;
  if (originKind === null && sourceThreadId !== undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId requires an originKind",
    );
  }
  if (originKind === null && requestInput.sourceSeqEnd !== undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceSeqEnd requires an originKind",
    );
  }
  const sourceThread = sourceThreadId
    ? requireLiveSourceThread(deps, {
        projectId: requestInput.projectId,
        sourceThreadId,
      })
    : null;
  if (originKind !== null && sourceThread !== null) {
    assertValidParentThread(deps, {
      parentThreadId: sourceThread.id,
    });
  }
  if (originKind !== null && sourceThread === null) {
    throw new ApiError(
      400,
      "invalid_request",
      "originKind requires a sourceThreadId",
    );
  }
  const sourceAccountBinding = sourceAccountBindingForCreate(deps, {
    sourceThread,
    accountBindingId: requestInput.accountBindingId,
  });
  let requestedAccountBindingId =
    sourceAccountBinding?.bindingId ?? requestInput.accountBindingId ?? null;
  const forkSourceEnvironmentId =
    options.forkSourceEnvironmentId ??
    (originKind === "fork" &&
    sourceThread !== null &&
    sourceThread.environmentId !== null &&
    requestInput.environment.type === "reuse" &&
    requestInput.environment.environmentId === sourceThread.environmentId
      ? sourceThread.environmentId
      : undefined);
  if (requestInput.startedOnBehalfOf !== null) {
    const senderThread = sourceThread ?? parentThread;
    if (senderThread === null) {
      throw new ApiError(
        400,
        "invalid_request",
        "startedOnBehalfOf requires a sourceThreadId or parentThreadId",
      );
    }
    if (requestInput.startedOnBehalfOf.senderThreadId !== senderThread.id) {
      throw new ApiError(
        400,
        "invalid_request",
        sourceThread === null
          ? "startedOnBehalfOf.senderThreadId must match parentThreadId"
          : "startedOnBehalfOf.senderThreadId must match sourceThreadId",
      );
    }
    if (originKind === null) {
      throw new ApiError(
        400,
        "invalid_request",
        "startedOnBehalfOf requires an originKind",
      );
    }
  }
  if (options.managedTask === undefined && originKind === null) {
    const snapshot =
      options.selectedTeamSnapshot === undefined
        ? getAttachedProjectChatTeam(
            deps.db,
            requestInput.projectId,
            requestInput.expectedProjectTeam,
          )
        : options.selectedTeamSnapshot;
    if (snapshot !== null) {
      if (
        options.providerInput !== undefined ||
        options.forkSourceEnvironmentId !== undefined
      )
        throw new ApiError(
          409,
          "team_create_options_unsupported",
          "Team chat creation does not support native provider input or fork environment overrides",
        );
      if (options.publicMutation === undefined)
        throw new ApiError(
          400,
          "client_identity_required",
          "Team chat creation requires clientMutationId and clientMessageId",
        );
      return createAgentTeamChatOrigin(deps, {
        request: requestInput,
        parentThread,
        pluginMetadata,
        snapshot,
        ...options.publicMutation,
      });
    }
  }
  if (options.mutationClaim !== undefined)
    deps.db.transaction((tx) =>
      assertProviderThreadMessageMutationClaimInTransaction(tx, {
        claim: options.mutationClaim!,
        now: Date.now(),
      }),
    );
  if (options.managedTask === undefined)
    requestInput.input = (
      await appendPluginMentionContext({ input: requestInput.input })
    ).input;
  await deps.providerRegistry.whenRegistrationsSettled();
  const {
    defaultModel: inheritedDefaultModel,
    providerId,
    providerFallbackCandidates,
    requestedModel,
  } = resolveProjectExecutionDefaultsForCreate(deps, {
    executionInputSources: requestInput.executionInputSources,
    model: requestInput.model,
    parentThread,
    projectId: requestInput.projectId,
    providerId: requestInput.providerId ?? sourceAccountBinding?.providerId,
    ...(requestInput.providerId === undefined && sourceAccountBinding !== null
      ? {
          executionInputSources: {
            ...requestInput.executionInputSources,
            providerId: "explicit",
          },
        }
      : {}),
  });
  const {
    originKind: _requestedOriginKind,
    parentThreadId: _requestedParentThreadId,
    pluginMetadata: _requestedPluginMetadata,
    sourceThreadId: _requestedSourceThreadId,
    ...requestRest
  } = requestInput;
  const requestedEnvironment = await resolveCreateThreadEnvironment(deps, {
    parentThread:
      forkSourceEnvironmentId !== undefined
        ? null
        : (sourceThread ?? parentThread),
    projectId: requestInput.projectId,
    requestedEnvironment: requestInput.environment,
  });
  if (
    requestedEnvironment.type === "provider" &&
    getEnvironmentProvider(requestedEnvironment.environmentProviderId) ===
      undefined &&
    !listEnvironmentCompositions().some(
      (record) =>
        record.composition.id === requestedEnvironment.environmentProviderId,
    )
  ) {
    throw new ApiError(400, "invalid_request", "unknown environment provider");
  }
  const request: ThreadCreateServiceRequest = {
    ...requestRest,
    ...(hierarchyParentThreadId
      ? { parentThreadId: hierarchyParentThreadId }
      : {}),
    ...(sourceThread ? { sourceThreadId: sourceThread.id } : {}),
    originKind,
    parentNotifications: requestInput.parentNotifications ?? "auto",
    pluginMetadata,
    visibility: resolveCreateThreadVisibility({
      parentThread,
      requestedVisibility: requestInput.visibility,
    }),
    environment: requestedEnvironment,
    providerId,
    titleFallback: deriveTitleFallback(requestInput.input),
  };
  if (
    request.title === undefined &&
    request.originKind === "fork" &&
    request.visibility === "visible" &&
    request.input.every((item) => item.visibility === "agent-only") &&
    sourceThread !== null
  ) {
    const forkTitle = deriveForkTitle(sourceThread);
    if (forkTitle !== null) {
      request.title = forkTitle;
    }
  }
  const resolvedEnvironment =
    requestedEnvironment.type === "provider"
      ? null
      : resolveStableThreadRequestEnvironment(deps, {
          environment: requestedEnvironment,
          projectId: request.projectId,
        });
  const childHostId =
    resolvedEnvironment !== null
      ? childHostIdForResolvedEnvironment(resolvedEnvironment)
      : request.environment.type === "provider"
        ? request.environment.machine?.type === "existing"
          ? request.environment.machine.hostId
          : null
        : null;
  assertForkSourceHost(deps, {
    childHostId,
    originKind: request.originKind ?? null,
    sourceThread,
  });
  const resolvedCatalogCwd =
    resolvedEnvironment !== null
      ? modelCatalogCwdForResolvedEnvironment(resolvedEnvironment)
      : request.environment.type === "provider" &&
          request.environment.machine?.type === "existing"
        ? projectCheckoutPathOnHost(
            deps,
            request.projectId,
            request.environment.machine.hostId,
          )
        : undefined;
  if (
    requestInput.accountBindingId === undefined &&
    sourceThread === null &&
    parentThread === null &&
    options.managedTask === undefined &&
    childHostId !== null
  )
    requestedAccountBindingId = getDefaultProviderAccountRef(deps.db, {
      hostId: childHostId,
      providerId,
    });
  const delegated =
    parentThread &&
    request.senderThreadId === parentThread.id &&
    request.projectId === parentThread.projectId &&
    parentThread.providerId === "codex" &&
    providerId === "codex" &&
    request.origin === "cli" &&
    originKind === null &&
    options.managedTask === undefined;
  if (
    delegated &&
    !request.modelSelection &&
    request.model === undefined &&
    request.reasoningLevel === undefined &&
    request.serviceTier === undefined &&
    !Object.keys(request.sessionOptions ?? {}).length &&
    requestInput.accountBindingId === undefined
  ) {
    const active = getActiveTurnId(deps, parentThread.id);
    const parent = active
      ? acceptedAuto(deps, parentThread.id, active)
      : undefined;
    if (parent)
      request.modelSelection = { mode: "auto", strategy: parent.strategy };
  }
  if (
    delegated &&
    request.modelSelection &&
    requestInput.accountBindingId === undefined
  ) {
    requestedAccountBindingId =
      getThreadProviderAccountBinding(deps.db, parentThread.id)?.bindingId ??
      null;
  }
  const modelCatalogCwd =
    resolvedCatalogCwd ??
    (requestedAccountBindingId === null || childHostId === null
      ? undefined
      : providerCatalogDirectory(
          deps,
          request.projectId,
          childHostId,
          providerId,
        ));
  const accountBinding = resolveCreateAccountBinding(deps, {
    bindingId: requestedAccountBindingId,
    hostId: childHostId,
    providerId,
    cwd: modelCatalogCwd,
    sourceBinding: sourceAccountBinding,
  });
  if (childHostId !== null) {
    await ensureHostSessionReadyForWork(deps, { hostId: childHostId });
  }
  if (accountBinding !== null) {
    try {
      assertProviderAccountBindingCurrent(deps.db, accountBinding);
    } catch (error) {
      if (error instanceof ProviderAccountBindingStateError)
        throw new ApiError(
          409,
          "account_binding_unavailable",
          "The selected account binding changed while the machine was being checked",
        );
      throw error;
    }
  }
  const boundCatalog =
    accountBinding === null
      ? null
      : await requestBoundProviderModelsForPlacement(deps, {
          cacheMenu: providerId === "codex",
          hostId: accountBinding.hostId,
          projectId: request.projectId,
          cwd: modelCatalogCwd!,
          providerId,
          bindingId: accountBinding.bindingId,
          ...((requestedModel ?? inheritedDefaultModel) === null
            ? {}
            : { selectedModel: requestedModel ?? inheritedDefaultModel! }),
        });
  if (request.modelSelection) {
    requireAutoRequest(request.providerId, request);
    if (childHostId === null)
      throw new ApiError(
        409,
        "invalid_request",
        "Auto · Выберите подключённую машину.",
      );
    checkAutoAccount(deps, childHostId, accountBinding !== null);
    const catalog =
      boundCatalog ??
      (await resolveSystemProviderModels(deps, {
        hostId: childHostId,
        providerId: "codex",
        ...(modelCatalogCwd !== undefined ? { cwd: modelCatalogCwd } : {}),
      }));
    const { taskClass, ...decision } = autoExecution(
      deps,
      request.modelSelection.strategy,
      request.input,
      catalog.models,
      undefined,
      delegated ? request.title : undefined,
    );
    Object.assign(request, decision, {
      modelSelection: { ...request.modelSelection, taskClass },
      executionInputSources: {
        ...request.executionInputSources,
        model: "explicit",
        reasoningLevel: "explicit",
        serviceTier: "explicit",
      },
    });
  }
  const catalogDefault = request.modelSelection
    ? { model: request.model!, providerId: "codex" }
    : boundCatalog === null
      ? await resolveCatalogDefaultModel(deps, {
          ...(modelCatalogCwd !== undefined ? { cwd: modelCatalogCwd } : {}),
          defaultModel: inheritedDefaultModel,
          hostId: childHostId,
          providerId,
          providerFallbackCandidates,
          requestedModel,
        })
      : {
          model: resolveBoundCatalogModel(boundCatalog, {
            defaultModel: inheritedDefaultModel,
            requestedModel,
          }),
          providerId,
        };
  if (catalogDefault !== null) {
    request.providerId = catalogDefault.providerId;
  }
  assertProviderAcceptsPromptActions(deps.providerRegistry, {
    input: request.input,
    providerId: request.providerId,
  });
  const defaultModel = await resolveSessionOptionDefaultModel(deps, {
    catalog: boundCatalog,
    ...(modelCatalogCwd !== undefined ? { cwd: modelCatalogCwd } : {}),
    defaultModel: catalogDefault?.model ?? inheritedDefaultModel,
    hostId: childHostId,
    providerId: request.providerId,
    requestedModel,
    selections: request.sessionOptions ?? {},
  });

  const { environmentId, environmentIntent } =
    await resolveThreadEnvironmentPlacement(deps, {
      projectId: request.projectId,
      requestedEnvironment: request.environment,
    });
  if (options.mutationClaim !== undefined)
    deps.db.transaction((tx) =>
      assertProviderThreadMessageMutationClaimInTransaction(tx, {
        claim: options.mutationClaim!,
        now: Date.now(),
      }),
    );
  if (options.managedTask === undefined)
    request.input = await resolvePromptAttachmentReferences({
      db: deps.db,
      dataDir: deps.config.dataDir,
      input: request.input,
      projectId: request.projectId,
      hostId: hostIdForEnvironmentIntent(deps, environmentIntent),
    });

  const fork = resolveForkPoint(deps, {
    originKind: request.originKind ?? null,
    providerId: request.providerId,
    sourceSeqEnd: request.sourceSeqEnd,
    sourceThread,
  });

  if (request.originKind !== null && fork === null) {
    throw new ApiError(
      400,
      "fork_source_session_unavailable",
      "Cannot fork: source has no active session to clone",
    );
  }

  const createArgs = {
    ...(options.mutationClaim === undefined
      ? {}
      : { mutationClaim: options.mutationClaim }),
    accountBinding,
    ...(options.managedTask === undefined
      ? {}
      : { managedTask: options.managedTask }),
    environmentId,
    environmentIntent,
    defaultModel,
    fork,
    ...(options.providerInput !== undefined
      ? { providerInput: options.providerInput }
      : {}),
    request,
  };
  const thread = await createPendingThreadAndAttemptFirstDispatch(deps, {
    ...createArgs,
    sendAt: request.sendAt,
  });
  const { initiator } = resolveDispatchAuthor({
    retrying: false,
    systemNotice: false,
    senderThreadId: null,
    startedOnBehalfOf: request.startedOnBehalfOf,
  });
  const spawnedByWorkingAgent =
    request.senderThreadId !== undefined &&
    getActiveTurnId(deps, request.senderThreadId) !== null;
  const telemetryInitiator = resolveTelemetryInitiator({
    origin: request.origin,
    originPluginId: request.originPluginId ?? null,
    initiator:
      spawnedByWorkingAgent && initiator === "user" ? "agent" : initiator,
  });
  deps.telemetry.capture({
    name: "thread_created",
    properties: {
      is_child_thread: parentThread !== null,
      provider: request.providerId,
      ...initiatorTelemetryProperty(
        deps.config.featureFlags,
        telemetryInitiator,
      ),
    },
  });
  if (initiator === "user" && request.input.length > 0) {
    captureUserMessageSentTelemetry(deps, {
      isChildThread: parentThread !== null,
      messageSource: "thread_create",
      providerId: request.providerId,
      initiator: telemetryInitiator,
    });
  }
  return thread;
}

export async function createThreadFromRequest(
  deps: ThreadCreateDeps,
  rawRequestInput: ThreadCreateServiceRequestInput,
  options: {
    providerInput?: ThreadCreateServiceRequestInput["input"];
    forkSourceEnvironmentId?: string;
    managedTask?: CreateProvisioningThreadArgs["managedTask"];
  } = {},
) {
  const { clientMutationId, clientMessageId } = rawRequestInput;
  if ((clientMutationId === undefined) !== (clientMessageId === undefined))
    throw new ApiError(
      400,
      "invalid_request",
      "clientMutationId and clientMessageId must be supplied together",
    );
  if (
    options.managedTask !== undefined ||
    clientMutationId === undefined ||
    clientMessageId === undefined
  )
    return createThreadFromRequestImpl(deps, rawRequestInput, options);
  const requestIdentity = jsonObjectSchema.parse(
    JSON.parse(
      JSON.stringify({
        request: rawRequestInput,
        ...(options.providerInput === undefined
          ? {}
          : { providerInput: options.providerInput }),
        ...(options.forkSourceEnvironmentId === undefined
          ? {}
          : { forkSourceEnvironmentId: options.forkSourceEnvironmentId }),
      }),
    ),
  );
  const publicIdentity = {
    operation: "create" as const,
    projectId: rawRequestInput.projectId,
    clientMutationId,
    clientMessageId,
    requestIdentity,
  };
  const replayThread = (
    replay: NonNullable<
      ReturnType<typeof getPublicThreadMessageMutationReplay>
    >,
  ) => {
    if (replay.kind !== "replayed")
      throw new ApiError(
        409,
        replay.kind === "uncertain"
          ? "client_mutation_uncertain"
          : "client_mutation_in_flight",
        "The conversation creation has already been accepted and cannot be repeated",
      );
    const thread = getThread(deps.db, replay.mutation.threadId);
    if (thread === null || thread.deletedAt !== null)
      throw new ApiError(
        404,
        "thread_not_found",
        "The accepted conversation is unavailable",
      );
    return thread;
  };
  let claim: ProviderThreadMessageMutationClaim | undefined;
  try {
    const replay = getPublicThreadMessageMutationReplay(deps.db, {
      ...publicIdentity,
      now: Date.now(),
    });
    if (replay !== null) return replayThread(replay);
    assertGenericThreadLineage(deps.db, rawRequestInput);
    const identity = publicIdentity;
    const team =
      rawRequestInput.originKind == null
        ? getAttachedProjectChatTeam(
            deps.db,
            rawRequestInput.projectId,
            rawRequestInput.expectedProjectTeam,
          )
        : null;
    if (team === null) {
      const now = Date.now();
      const reserved = deps.db.transaction(
        (tx) => {
          if (
            rawRequestInput.originKind == null &&
            getAttachedProjectChatTeam(
              tx,
              rawRequestInput.projectId,
              rawRequestInput.expectedProjectTeam,
            ) !== null
          )
            throw new ApiError(
              409,
              "project_team_changed",
              "The attached project team changed before the request was captured",
            );
          return reserveProviderThreadMessageMutationInTransaction(tx, {
            ...publicIdentity,
            now,
            leaseUntil: now + 5 * 60_000,
          });
        },
        { behavior: "immediate" },
      );
      if (reserved.kind !== "reserved") return replayThread(reserved);
      claim = reserved.claim;
    }
    return await createThreadFromRequestImpl(deps, rawRequestInput, {
      ...options,
      ...(claim === undefined ? {} : { mutationClaim: claim }),
      selectedTeamSnapshot: team,
      publicMutation: { identity, requestIdentity, clientMessageId },
    });
  } catch (error) {
    if (
      claim === undefined &&
      error instanceof ApiError &&
      error.body.code === "client_mutation_in_flight"
    ) {
      const replay = getPublicThreadMessageMutationReplay(deps.db, {
        ...publicIdentity,
        now: Date.now(),
      });
      if (replay !== null) return replayThread(replay);
    }
    const failedClaim = claim;
    if (failedClaim !== undefined)
      deps.db.transaction(
        (tx) =>
          (rawRequestInput.providerId === "codex" &&
            error instanceof ApiError &&
            [
              "account_models_unavailable",
              "model_catalog_unavailable",
              "account_binding_placement_unavailable",
            ].includes(error.body.code) &&
            releaseFailedCatalogReservation(tx, failedClaim)) ||
          markProviderThreadMessageMutationUncertainInTransaction(tx, {
            claim: failedClaim,
            reason: "failed",
            now: Date.now(),
          }),
        { behavior: "immediate" },
      );
    if (error instanceof AgentTeamStateError)
      throw new ApiError(
        error.code === "not_found" ? 404 : 409,
        "client_mutation_rejected",
        error.message,
      );
    throw error;
  }
}
