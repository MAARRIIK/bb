import { createHash } from "node:crypto";
import type { ProviderProfileSignInService } from "./provider-profile-sign-in.js";
import { isDeepStrictEqual } from "node:util";
import {
  assertProviderAccountBindingCurrent,
  getProviderAccountProfileRevocation,
  getLatestProviderAccountProfileAuthRun,
  getProviderAccountProfileAuthCaptureFence,
  providerAccountProfileAuthKeeperMetadata,
  listProviderAccountProfileRevocations,
  listProviderAccountSignedOutProfileIds,
  saveCodexProfileName,
  listCodexProfileNames,
  requestProviderAccountProfileRevocationInTransaction,
  acknowledgeProviderAccountProfileRevocationInTransaction,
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
  ProviderAccountProfileAuthRunStateError,
  type DbQueryConnection,
} from "@bb/db";
import type {
  ProviderAccountBindingSnapshot,
  ProviderCurrentAccountIdentity,
  ProviderAccountProfileSelector,
} from "@bb/domain";
import { providerAccountProfileSelectorSchema } from "@bb/domain";
import type {
  ProviderAccountProfileRevokeRequest,
  ProviderAccountProfileLogoutRequest,
  ProviderAccountProfilesListResponse,
  ProviderAccountProfileCreateResponse,
  ProviderAccountProfileRevokeResponse,
  ProviderAccountProfileInfo,
  ProviderAccountProfilesScope,
} from "@bb/server-contract";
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

export function requireProviderAccountBindingContext(
  deps: LoggedWorkSessionDeps,
  db: DbQueryConnection,
  args: BindingContextArgs,
  purpose: "identity" | "profiles" = "identity",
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
  const maintenance = deps.providerRegistry.get(args.providerId)?.info
    .maintenance;
  const supported =
    purpose === "profiles"
      ? maintenance?.experimental_accountProfiles === true
      : maintenance?.experimental_currentAccount === true;
  if (
    !supported ||
    deps.providerRegistry.disabledProviderIds().has(args.providerId)
  )
    throw new ApiError(
      409,
      "account_binding_unsupported",
      purpose === "profiles"
        ? "This provider does not support registered account profiles"
        : "This provider does not support a confirmed current-account binding",
    );
  return {
    hostId: host.id,
    projectId: project.id,
    environmentId: environment.id,
    cwd: environment.path,
    sessionId,
  };
}

export function requireSameProviderAccountBindingContext(
  deps: LoggedWorkSessionDeps,
  db: DbQueryConnection,
  args: BindingContextArgs,
  expected: ReturnType<typeof requireProviderAccountBindingContext>,
  purpose: "identity" | "profiles" = "identity",
) {
  const current = requireProviderAccountBindingContext(deps, db, args, purpose);
  if (!isDeepStrictEqual(current, expected))
    throw new ApiError(
      409,
      "account_binding_context_changed",
      "The account selection context changed while the provider was being checked",
    );
}

function bindingStateFailure(error: unknown): never {
  if (
    error instanceof ProviderAccountBindingStateError ||
    error instanceof ProviderAccountProfileAuthRunStateError
  )
    throw new ApiError(
      409,
      "account_binding_unavailable",
      "The selected account binding is no longer available",
    );
  throw error;
}

function runBindingStateOperation<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    bindingStateFailure(error);
  }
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

function requireExpectedProfileHost(
  accountProfile: ProviderAccountProfileSelector,
  expectedHostId: string | undefined,
  hostId: string,
): void {
  if (accountProfile.kind === "registered" && expectedHostId === undefined)
    throw new ApiError(
      400,
      "invalid_request",
      "Registered account capture requires an expected host",
    );
  if (expectedHostId !== undefined && expectedHostId !== hostId)
    throw new ApiError(
      409,
      "account_profile_host_changed",
      "The selected environment no longer belongs to the expected host",
    );
}

function requireProfileNotRevoked(
  deps: { db: DbQueryConnection },
  hostId: string,
  providerId: string,
  accountProfile: ProviderAccountProfileSelector,
): void {
  if (
    accountProfile.kind === "registered" &&
    getProviderAccountProfileRevocation(deps.db, {
      hostId,
      providerId,
      profileId: accountProfile.profileId,
    }) !== null
  )
    throw new ApiError(
      409,
      "account_profile_revoked",
      "The selected profile is revoked or revoking and cannot be captured",
    );
}

export async function captureCurrentProviderAccountBinding(
  deps: LoggedWorkSessionDeps,
  args: BindingContextArgs & {
    accountProfile?: ProviderAccountProfileSelector;
    expectedHostId?: string;
  },
) {
  const accountProfile = providerAccountProfileSelectorSchema.parse(
    args.accountProfile ?? { kind: "current" },
  );
  const context = requireProviderAccountBindingContext(deps, deps.db, args);
  if (accountProfile.kind === "registered")
    requireProviderAccountBindingContext(deps, deps.db, args, "profiles");
  requireExpectedProfileHost(
    accountProfile,
    args.expectedHostId,
    context.hostId,
  );
  requireProfileNotRevoked(
    deps,
    context.hostId,
    args.providerId,
    accountProfile,
  );
  const authCaptureFence =
    accountProfile.kind === "registered"
      ? runBindingStateOperation(() =>
          getProviderAccountProfileAuthCaptureFence(deps.db, {
            hostId: context.hostId,
            providerId: args.providerId,
            profileId: accountProfile.profileId,
          }),
        )
      : undefined;
  const bridgeLaunch = requireBridgeLaunchForProviderId(deps, args.providerId);
  const contributedEnv = await resolveProviderExecutionEnvironment(deps, {
    ...args,
    hostId: context.hostId,
    projectId: context.projectId,
  });
  requireSameProviderAccountBindingContext(deps, deps.db, args, context);
  if (accountProfile.kind === "registered")
    requireProviderAccountBindingContext(deps, deps.db, args, "profiles");
  requireProfileNotRevoked(
    deps,
    context.hostId,
    args.providerId,
    accountProfile,
  );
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
        accountProfile,
      },
    });
  } catch {
    throw new ApiError(
      409,
      "account_identity_unavailable",
      accountProfile.kind === "current"
        ? "The provider could not confirm the current account identity"
        : "The provider could not confirm the selected account profile identity",
    );
  }
  const matches =
    accountProfile.kind === "current"
      ? identity.profile.kind === "current"
      : identity.profile.kind === "registered" &&
        identity.profile.profileId === accountProfile.profileId;
  if (!matches)
    throw new ApiError(
      409,
      "account_identity_mismatch",
      "The provider did not confirm the requested account profile",
    );
  try {
    return deps.db.transaction(
      (tx) => {
        requireSameProviderAccountBindingContext(deps, tx, args, context);
        if (accountProfile.kind === "registered")
          requireProviderAccountBindingContext(deps, tx, args, "profiles");
        requireProfileNotRevoked(
          { db: tx },
          context.hostId,
          args.providerId,
          accountProfile,
        );
        return captureProviderAccountBindingInTransaction(tx, {
          hostId: context.hostId,
          providerId: args.providerId,
          identity,
          ...(authCaptureFence === undefined ? {} : { authCaptureFence }),
        });
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    bindingStateFailure(error);
  }
}

export async function listProviderAccountProfiles(
  deps: LoggedWorkSessionDeps,
  args: ProviderAccountProfilesScope & { providerId: string },
): Promise<ProviderAccountProfilesListResponse> {
  const scope = { ...args, threadId: null };
  const context = requireProviderAccountBindingContext(
    deps,
    deps.db,
    scope,
    "profiles",
  );
  if (
    args.expectedHostId !== undefined &&
    args.expectedHostId !== context.hostId
  )
    throw new ApiError(
      409,
      "account_profile_host_changed",
      "The selected account workspace changed machine",
    );
  const bridgeLaunch = requireBridgeLaunchForProviderId(deps, args.providerId);
  const profiles = await callHostOnlineRpc(deps, {
    hostId: context.hostId,
    timeoutMs: 30_000,
    command: {
      type: "provider.account.profiles.list",
      providerId: args.providerId,
      bridgeLaunch,
    },
  }).catch(() => {
    throw new ApiError(
      409,
      "account_profiles_unavailable",
      "The provider could not list registered account profiles",
    );
  });
  requireSameProviderAccountBindingContext(
    deps,
    deps.db,
    scope,
    context,
    "profiles",
  );
  const names =
    args.providerId === "codex"
      ? listCodexProfileNames(deps.db, context.hostId)
      : null;
  const signedOut = new Set(
    args.providerId === "codex"
      ? listProviderAccountSignedOutProfileIds(deps.db, {
          hostId: context.hostId,
          providerId: args.providerId,
        })
      : [],
  );
  const visible = new Map<string, ProviderAccountProfileInfo>(
    profiles.map((profile) => [
      profile.profileId,
      {
        profileId: profile.profileId,
        state: profile.state,
        ...(names?.has(profile.profileId)
          ? { displayName: names.get(profile.profileId) }
          : {}),
      },
    ]),
  );
  for (const revocation of listProviderAccountProfileRevocations(deps.db, {
    hostId: context.hostId,
    providerId: args.providerId,
  }))
    visible.set(revocation.profileId, {
      profileId: revocation.profileId,
      state: revocation.appliedAt === null ? "revoking" : "revoked",
    });
  return {
    hostId: context.hostId,
    providerId: args.providerId,
    profiles: [...visible.values()]
      .filter((p) => p.state === "revoking" || !signedOut.has(p.profileId))
      .sort((a, b) => a.profileId.localeCompare(b.profileId)),
  };
}

export async function createProviderAccountProfile(
  deps: LoggedWorkSessionDeps,
  args: ProviderAccountProfilesScope & {
    providerId: string;
    displayName?: string;
  },
): Promise<ProviderAccountProfileCreateResponse> {
  if (args.displayName && args.providerId !== "codex")
    throw new ApiError(400, "invalid_request", "Expected Codex");
  const scope = { ...args, threadId: null };
  const context = requireProviderAccountBindingContext(
    deps,
    deps.db,
    scope,
    "profiles",
  );
  if (
    args.expectedHostId !== undefined &&
    args.expectedHostId !== context.hostId
  )
    throw new ApiError(
      409,
      "account_profile_host_changed",
      "The selected account workspace changed machine",
    );
  const bridgeLaunch = requireBridgeLaunchForProviderId(deps, args.providerId);
  const result = await callHostOnlineRpc(deps, {
    hostId: context.hostId,
    timeoutMs: 30_000,
    command: {
      type: "provider.account.profiles.create",
      providerId: args.providerId,
      bridgeLaunch,
    },
  }).catch(() => {
    throw new ApiError(
      409,
      "account_profile_create_unavailable",
      "The provider could not confirm profile creation. List profiles before creating another",
    );
  });
  requireSameProviderAccountBindingContext(
    deps,
    deps.db,
    scope,
    context,
    "profiles",
  );
  if (args.displayName)
    saveCodexProfileName(
      deps.db,
      context.hostId,
      result.profileId,
      args.displayName,
    );
  return {
    hostId: context.hostId,
    providerId: args.providerId,
    profileId: result.profileId,
  };
}

export async function logoutProviderAccountProfile(
  deps: LoggedWorkSessionDeps,
  args: ProviderAccountProfileLogoutRequest & { providerId: string },
  signIn: {
    service: ProviderProfileSignInService;
    ready?: () => Promise<void>;
  } | null = null,
) {
  const context = requireProviderAccountBindingContext(
    deps,
    deps.db,
    { ...args, threadId: null },
    "profiles",
  );
  requireExpectedProfileHost(
    { kind: "registered", profileId: args.profileId },
    args.expectedHostId,
    context.hostId,
  );
  if (args.providerId === "codex" && signIn !== null) {
    await signIn.ready?.();
    return signIn.service.start({
      ...args,
      providerId: "codex",
      operation: "logout",
    });
  }
  throw new ApiError(
    409,
    "account_profile_logout_unsupported",
    "Verified native profile logout is unsupported",
  );
}

export async function revokeProviderAccountProfile(
  deps: LoggedWorkSessionDeps,
  args: ProviderAccountProfileRevokeRequest & { providerId: string },
  signIn: {
    service: ProviderProfileSignInService;
    ready?: () => Promise<void>;
  } | null = null,
): Promise<ProviderAccountProfileRevokeResponse> {
  if (signIn?.ready !== undefined) await signIn.ready();
  const scope = {
    environmentId: args.environmentId,
    providerId: args.providerId,
    threadId: null,
  };
  const selected = {
    hostId: args.expectedHostId,
    providerId: args.providerId,
    profileId: args.profileId,
  };
  const requested = runBindingStateOperation(() =>
    deps.db.transaction(
      (tx) => {
        const request = requestProviderAccountProfileRevocationInTransaction(
          tx,
          { ...selected, now: Date.now() },
        );
        const latest = getLatestProviderAccountProfileAuthRun(tx, selected);
        if (latest !== null && args.providerId === "codex") {
          if (latest.environmentId !== args.environmentId)
            throw new ApiError(
              409,
              "account_profile_host_changed",
              "The profile does not match its original environment",
            );
          return { request, latest, context: null };
        }
        const context = requireProviderAccountBindingContext(
          deps,
          tx,
          scope,
          "profiles",
        );
        if (context.hostId !== args.expectedHostId)
          throw new ApiError(
            409,
            "account_profile_host_changed",
            "The selected environment no longer belongs to the expected host",
          );
        return { request, latest: null, context };
      },
      { behavior: "immediate" },
    ),
  );
  let expectedSessionId = requested.latest?.hostSessionId;
  if (requested.latest !== null) {
    if (requested.latest.releasedAt === null) {
      if (signIn === null)
        throw new ApiError(
          409,
          "account_profile_revoke_unavailable",
          "Profile access is denied but sign-in cleanup is unconfirmed",
        );
      await signIn.service
        .cancel({ runId: requested.latest.runId })
        .catch(() => {
          throw new ApiError(
            409,
            "account_profile_revoke_unavailable",
            "Profile access is denied but sign-in cleanup is unconfirmed",
          );
        });
    }
    const proof = getLatestProviderAccountProfileAuthRun(deps.db, selected);
    if (
      proof === null ||
      proof.runId !== requested.latest.runId ||
      proof.quiescentAt === null ||
      !(
        proof.dispatchClaimedAt === null ||
        proof.nativeState === "cancelled" ||
        proof.nativeState === "expired" ||
        proof.nativeState === "failed" ||
        proof.nativeState === "awaiting_capture"
      )
    )
      throw new ApiError(
        409,
        "account_profile_revoke_unavailable",
        "Profile access is denied but sign-in cleanup is unconfirmed",
      );
    if (
      proof.phase === "cancelled" &&
      proof.reason === "not_dispatched" &&
      proof.dispatchClaimedAt === null &&
      proof.releasedAt !== null &&
      proof.capturedBindingId === null &&
      deps.hub.getDaemonSessionIdForHost(selected.hostId) !==
        proof.hostSessionId
    ) {
      const current = requireProviderAccountBindingContext(
        deps,
        deps.db,
        scope,
        "profiles",
      );
      const keeper = providerAccountProfileAuthKeeperMetadata(proof);
      const attempt = keeper.attempt;
      const session =
        current.sessionId === null
          ? null
          : getSessionById(deps.db, { sessionId: current.sessionId });
      if (
        current.hostId !== selected.hostId ||
        current.projectId !== proof.projectId ||
        current.environmentId !== proof.environmentId ||
        session === null ||
        session.id !== current.sessionId ||
        session.hostId !== selected.hostId ||
        session.closedAt !== null ||
        session.leaseExpiresAt <= Date.now() ||
        session.credentialEnrollmentId === null ||
        attempt === null ||
        attempt.originalEnrollmentId !== session.credentialEnrollmentId ||
        attempt.originalHostSessionId !== proof.hostSessionId ||
        attempt.hostId !== selected.hostId ||
        attempt.profileId !== selected.profileId ||
        attempt.providerId !== selected.providerId ||
        attempt.runId !== proof.runId ||
        attempt.generation !== proof.generation ||
        keeper.bindingIntent !== null ||
        keeper.bindingAck !== null ||
        keeper.retirementProof?.evidence.kind !== "no-created"
      )
        throw new ApiError(
          409,
          "account_profile_revoke_unavailable",
          "Profile cleanup could not be verified on the original machine",
        );
      expectedSessionId = session.id;
    }
  }
  const bridgeLaunch = requireBridgeLaunchForProviderId(deps, args.providerId);
  await callHostOnlineRpc(deps, {
    hostId: selected.hostId,
    ...(expectedSessionId === undefined ? {} : { expectedSessionId }),
    timeoutMs: 30_000,
    command: {
      type: "provider.account.profiles.revoke",
      providerId: args.providerId,
      profileId: args.profileId,
      bridgeLaunch,
    },
  }).catch(() => {
    throw new ApiError(
      409,
      "account_profile_revoke_unavailable",
      "Profile access is denied on the server, but host revocation is unconfirmed. Retry revoke for the same host and profile",
    );
  });
  runBindingStateOperation(() =>
    deps.db.transaction(
      (tx) =>
        acknowledgeProviderAccountProfileRevocationInTransaction(tx, {
          ...selected,
          requestedAt: requested.request.revocation.requestedAt,
          now: Date.now(),
        }),
      { behavior: "immediate" },
    ),
  );
  if (requested.context !== null)
    requireSameProviderAccountBindingContext(
      deps,
      deps.db,
      scope,
      requested.context,
      "profiles",
    );
  return {
    ok: true,
    hostId: selected.hostId,
    providerId: args.providerId,
    profileId: args.profileId,
    state: "revoked",
  };
}

export function requestBoundProviderModels(
  deps: LoggedWorkSessionDeps,
  args: BindingContextArgs & {
    bindingId: string;
    cacheMenu?: boolean;
    selectedModel?: string;
  },
) {
  return requestModelsForBinding(deps, args, () =>
    requireProviderAccountBindingContext(deps, deps.db, args),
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
    cacheMenu?: boolean;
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
    cacheMenu?: boolean;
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
      allowRemoved: args.threadId !== null,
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
  const read = () =>
    callHostOnlineRpc(deps, {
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
  const profile = binding.identity.profile;
  const session = deps.hub.getDaemonSessionIdForHost(binding.hostId);
  const generation = () =>
    profile.kind === "registered"
      ? getProviderAccountProfileAuthCaptureFence(deps.db, {
          hostId: binding.hostId,
          providerId: binding.providerId,
          profileId: profile.profileId,
        }).generation
      : null;
  const fence = generation();
  const key =
    args.cacheMenu &&
    session &&
    profile.kind === "registered" &&
    args.providerId === "codex"
      ? createHash("sha256")
          .update(
            JSON.stringify([
              binding,
              fence,
              session,
              context,
              args.threadId,
              bridgeLaunch,
              contributedEnv,
            ]),
          )
          .digest("hex")
      : null;
  const result = key
    ? await cachedModels(deps.db, key, async () => {
        const value = await read().catch((error) => {
          if (
            !(error instanceof ApiError) ||
            error.body.code !== "account_models_unavailable"
          )
            throw error;
          recheckContext();
          assertProviderAccountBindingCurrent(deps.db, binding);
          if (
            session !== deps.hub.getDaemonSessionIdForHost(binding.hostId) ||
            generation() !== fence
          )
            throw error;
          return read();
        });
        if (!isDeepStrictEqual(value.accountIdentity, binding.identity))
          throw new ApiError(
            409,
            "account_identity_mismatch",
            "Provider account changed",
          );
        return value;
      })
    : await read();
  recheckContext();
  try {
    assertProviderAccountBindingCurrent(deps.db, binding);
  } catch (error) {
    bindingStateFailure(error);
  }
  if (
    (key &&
      (generation() !== fence ||
        session !== deps.hub.getDaemonSessionIdForHost(binding.hostId))) ||
    !isDeepStrictEqual(result.accountIdentity, binding.identity)
  )
    throw new ApiError(
      409,
      "account_identity_mismatch",
      "The model catalog was not confirmed for the selected account",
    );
  return result;
}

type ModelResponse = {
  models: import("@bb/domain").AvailableModel[];
  selectedOnlyModels: import("@bb/domain").AvailableModel[];
  accountIdentity?: import("@bb/domain").ProviderCurrentAccountIdentity | null;
};
const modelCaches = new WeakMap<
  DbQueryConnection,
  Map<string, { until: number; promise: Promise<ModelResponse> }>
>();
async function cachedModels(
  db: DbQueryConnection,
  key: string,
  read: () => Promise<ModelResponse>,
) {
  let cache = modelCaches.get(db);
  if (!cache) {
    cache = new Map();
    modelCaches.set(db, cache);
  }
  const now = Date.now();
  for (const [id, v] of cache) if (v.until <= now) cache.delete(id);
  let item = cache.get(key);
  if (!item) {
    while (cache.size >= 64) cache.delete(cache.keys().next().value!);
    item = { until: now + 120000, promise: read() };
    cache.set(key, item);
  }
  try {
    const value = await item.promise;
    if (!value.models.length && cache.get(key) === item) cache.delete(key);
    return value;
  } catch (error) {
    if (cache.get(key) === item) cache.delete(key);
    throw error;
  }
}
