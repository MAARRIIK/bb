import { isDeepStrictEqual } from "node:util";
import {
  assertProviderAccountBindingCurrent,
  captureProviderAccountBindingInTransaction,
  getEnvironment,
  getHost,
  getProject,
  getProviderAccountBindingSnapshot,
  getSessionById,
  getThread,
  getThreadProviderAccountBinding,
  listActiveProviderAccountBindings,
  ProviderAccountBindingStateError,
  type DbQueryConnection,
} from "@bb/db";
import type {
  ProviderAccountBindingSnapshot,
  ProviderCurrentAccountIdentity,
} from "@bb/domain";
import { isCompatibleHostDaemonProtocolVersion } from "@bb/host-daemon-contract";
import { ApiError } from "../../errors.js";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
import { requireBridgeLaunchForProviderId } from "../system/provider-bridge-launch.js";
import { resolveProviderExecutionEnvironment } from "./provider-execution-environment.js";

type BindingContextArgs = {
  environmentId: string;
  providerId: string;
  threadId: string | null;
};

export function listProviderAccountBindings(
  deps: Pick<LoggedWorkSessionDeps, "db">,
  args: { environmentId: string; providerId: string },
) {
  const environment = getEnvironment(deps.db, args.environmentId);
  const project =
    environment === null ? null : getProject(deps.db, environment.projectId);
  const host =
    environment === null ? null : getHost(deps.db, environment.hostId);
  if (
    environment === null ||
    project === null ||
    project.deletedAt !== null ||
    host === null ||
    host.destroyedAt !== null
  )
    throw new ApiError(
      409,
      "account_binding_environment_unavailable",
      "Account bindings require an existing project environment and host",
    );
  return listActiveProviderAccountBindings(deps.db, {
    hostId: host.id,
    providerId: args.providerId,
  });
}

function requireBindingContext(
  deps: LoggedWorkSessionDeps,
  db: DbQueryConnection,
  args: BindingContextArgs,
) {
  const environment = getEnvironment(db, args.environmentId);
  const project =
    environment === null ? null : getProject(db, environment.projectId);
  if (
    environment === null ||
    environment.status !== "ready" ||
    environment.teardownStatus !== null ||
    !environment.path ||
    project === null ||
    project.deletedAt !== null
  )
    throw new ApiError(
      409,
      "account_binding_environment_unavailable",
      "Account selection requires a ready project environment",
    );
  const host = getHost(db, environment.hostId);
  const sessionId = deps.hub.getDaemonSessionIdForHost(environment.hostId);
  const session = sessionId === null ? null : getSessionById(db, { sessionId });
  if (
    host === null ||
    host.destroyedAt !== null ||
    host.phase !== "active" ||
    session === null ||
    session.status !== "active" ||
    session.hostId !== host.id ||
    !isCompatibleHostDaemonProtocolVersion(session.protocolVersion)
  )
    throw new ApiError(
      409,
      "account_binding_host_unavailable",
      "Account selection requires an updated connected host",
    );
  if (args.threadId !== null) {
    const thread = getThread(db, args.threadId);
    if (
      thread === null ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      thread.environmentId !== environment.id ||
      thread.projectId !== project.id ||
      thread.providerId !== args.providerId
    )
      throw new ApiError(
        409,
        "account_binding_thread_mismatch",
        "The conversation does not match the selected environment and provider",
      );
  }
  if (
    deps.providerRegistry.get(args.providerId)?.info.maintenance
      .experimental_currentAccount !== true ||
    deps.providerRegistry.disabledProviderIds().has(args.providerId)
  )
    throw new ApiError(
      409,
      "account_binding_unsupported",
      "This provider does not support a confirmed current-account binding",
    );
  return {
    hostId: host.id,
    projectId: project.id,
    environmentId: environment.id,
    cwd: environment.path,
    sessionId,
  };
}

function requireSameContext(
  deps: LoggedWorkSessionDeps,
  db: DbQueryConnection,
  args: BindingContextArgs,
  expected: ReturnType<typeof requireBindingContext>,
) {
  const current = requireBindingContext(deps, db, args);
  if (!isDeepStrictEqual(current, expected))
    throw new ApiError(
      409,
      "account_binding_context_changed",
      "The account selection context changed while the provider was being checked",
    );
}

function bindingStateFailure(error: unknown): never {
  if (error instanceof ProviderAccountBindingStateError)
    throw new ApiError(
      409,
      "account_binding_unavailable",
      "The selected account binding is no longer available",
    );
  throw error;
}

export function resolveThreadProviderAccountBinding(
  db: DbQueryConnection,
  args: { threadId: string; hostId: string; providerId: string },
): ProviderAccountBindingSnapshot | null {
  try {
    const binding = getThreadProviderAccountBinding(db, args.threadId);
    if (binding === null) return null;
    const thread = getThread(db, args.threadId);
    const environment =
      thread?.environmentId == null
        ? null
        : getEnvironment(db, thread.environmentId);
    if (
      thread === null ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      thread.providerId !== args.providerId ||
      environment === null ||
      environment.hostId !== args.hostId ||
      binding.hostId !== args.hostId ||
      binding.providerId !== args.providerId
    )
      throw new ApiError(
        409,
        "account_binding_thread_mismatch",
        "The conversation no longer matches its account binding",
      );
    assertProviderAccountBindingCurrent(db, binding);
    return binding;
  } catch (error) {
    bindingStateFailure(error);
  }
}

export async function captureCurrentProviderAccountBinding(
  deps: LoggedWorkSessionDeps,
  args: BindingContextArgs,
) {
  const context = requireBindingContext(deps, deps.db, args);
  const bridgeLaunch = requireBridgeLaunchForProviderId(deps, args.providerId);
  const contributedEnv = await resolveProviderExecutionEnvironment(deps, {
    ...args,
    hostId: context.hostId,
    projectId: context.projectId,
  });
  requireSameContext(deps, deps.db, args, context);
  let identity: ProviderCurrentAccountIdentity;
  try {
    identity = await callHostOnlineRpc(deps, {
      hostId: context.hostId,
      timeoutMs: 30_000,
      command: {
        type: "provider.account.current",
        providerId: args.providerId,
        cwd: context.cwd,
        bridgeLaunch,
        contributedEnv,
        accountBinding: null,
      },
    });
  } catch {
    throw new ApiError(
      409,
      "account_identity_unavailable",
      "The provider could not confirm the current account identity",
    );
  }
  return deps.db.transaction(
    (tx) => {
      requireSameContext(deps, tx, args, context);
      return captureProviderAccountBindingInTransaction(tx, {
        hostId: context.hostId,
        providerId: args.providerId,
        identity,
      });
    },
    { behavior: "immediate" },
  );
}

export function requestBoundProviderModels(
  deps: LoggedWorkSessionDeps,
  args: BindingContextArgs & { bindingId: string; selectedModel?: string },
) {
  return requestModelsForBinding(deps, args, () =>
    requireBindingContext(deps, deps.db, args),
  );
}

export function requestBoundProviderModelsForPlacement(
  deps: LoggedWorkSessionDeps,
  args: {
    hostId: string;
    projectId: string;
    cwd: string;
    providerId: string;
    bindingId: string;
    selectedModel?: string;
  },
) {
  return requestModelsForBinding(deps, { ...args, threadId: null }, () => {
    const project = getProject(deps.db, args.projectId);
    const host = getHost(deps.db, args.hostId);
    const sessionId = deps.hub.getDaemonSessionIdForHost(args.hostId);
    const session =
      sessionId === null ? null : getSessionById(deps.db, { sessionId });
    if (
      project === null ||
      project.deletedAt !== null ||
      !args.cwd ||
      host === null ||
      host.destroyedAt !== null ||
      host.phase !== "active" ||
      session === null ||
      session.status !== "active" ||
      session.hostId !== args.hostId ||
      !isCompatibleHostDaemonProtocolVersion(session.protocolVersion)
    )
      throw new ApiError(
        409,
        "account_binding_placement_unavailable",
        "Account selection requires a known project workspace on an updated connected host",
      );
    if (
      deps.providerRegistry.get(args.providerId)?.info.maintenance
        .experimental_currentAccount !== true ||
      deps.providerRegistry.disabledProviderIds().has(args.providerId)
    )
      throw new ApiError(
        409,
        "account_binding_unsupported",
        "This provider does not support a confirmed current-account binding",
      );
    return {
      hostId: args.hostId,
      projectId: args.projectId,
      cwd: args.cwd,
      sessionId,
    };
  });
}

async function requestModelsForBinding(
  deps: LoggedWorkSessionDeps,
  args: {
    providerId: string;
    bindingId: string;
    threadId: string | null;
    selectedModel?: string;
  },
  readContext: () => {
    hostId: string;
    projectId: string;
    cwd: string;
    sessionId: string | null;
  },
) {
  const context = readContext();
  const recheckContext = () => {
    if (!isDeepStrictEqual(context, readContext()))
      throw new ApiError(
        409,
        "account_binding_context_changed",
        "The model catalog context changed while the provider was being checked",
      );
  };
  let binding: ProviderAccountBindingSnapshot;
  try {
    binding = getProviderAccountBindingSnapshot(deps.db, args.bindingId, {
      hostId: context.hostId,
      providerId: args.providerId,
    });
    if (
      args.threadId !== null &&
      !isDeepStrictEqual(
        getThreadProviderAccountBinding(deps.db, args.threadId),
        binding,
      )
    )
      throw new ApiError(
        409,
        "account_binding_thread_mismatch",
        "The conversation has a different account binding",
      );
  } catch (error) {
    bindingStateFailure(error);
  }
  const bridgeLaunch = requireBridgeLaunchForProviderId(deps, args.providerId);
  const contributedEnv = await resolveProviderExecutionEnvironment(deps, {
    ...args,
    hostId: context.hostId,
    projectId: context.projectId,
  });
  recheckContext();
  try {
    assertProviderAccountBindingCurrent(deps.db, binding);
  } catch (error) {
    bindingStateFailure(error);
  }
  const result = await callHostOnlineRpc(deps, {
    hostId: context.hostId,
    timeoutMs: 30_000,
    command: {
      type: "provider.list_models",
      providerId: args.providerId,
      cwd: context.cwd,
      bridgeLaunch,
      contributedEnv,
      accountBinding: binding,
      ...(args.selectedModel === undefined
        ? {}
        : { selectedModel: args.selectedModel }),
    },
  }).catch(() => {
    throw new ApiError(
      409,
      "account_models_unavailable",
      "The provider could not confirm the model catalog for the selected account",
    );
  });
  recheckContext();
  try {
    assertProviderAccountBindingCurrent(deps.db, binding);
  } catch (error) {
    bindingStateFailure(error);
  }
  if (!isDeepStrictEqual(result.accountIdentity, binding.identity))
    throw new ApiError(
      409,
      "account_identity_mismatch",
      "The model catalog was not confirmed for the selected account",
    );
  return result;
}
