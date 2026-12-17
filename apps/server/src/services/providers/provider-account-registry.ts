import {
  getEnvironment,
  getHost,
  getProject,
  getSessionById,
  getDefaultProviderAccountRef,
  listProviderAccountRegistry,
  listProviderAccountSignedOutProfileIds,
  updateProviderAccountRegistryInTransaction,
  ProviderAccountBindingStateError,
  type DbQueryConnection,
} from "@bb/db";
import {
  providerAccountRegistryResponseSchema,
  type ProviderAccountRegistryResponse,
  type ProviderAccountRegistryReadScope,
  type ProviderAccountRegistryRenameRequest,
  type ProviderAccountRegistryEntryRequest,
  type ProviderAccountRegistryDefaultRequest,
} from "@bb/server-contract";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  isCompatibleHostDaemonProtocolVersion,
} from "@bb/host-daemon-contract";
import { PROVIDER_PROFILE_SIGN_IN_START_ENABLED } from "./provider-profile-sign-in-lifecycle.js";

type RegistryDeps = Pick<LoggedWorkSessionDeps, "providerRegistry" | "hub"> & {
  db: DbQueryConnection;
};
type ReadScope = ProviderAccountRegistryReadScope & { providerId: string };

function registryContext(deps: RegistryDeps, args: ReadScope) {
  const environment =
    args.environmentId === undefined
      ? null
      : getEnvironment(deps.db, args.environmentId);
  const project =
    environment === null ? null : getProject(deps.db, environment.projectId);
  const host = getHost(deps.db, environment?.hostId ?? args.expectedHostId);
  if (
    (args.environmentId !== undefined &&
      (environment === null ||
        project === null ||
        project.deletedAt !== null)) ||
    host === null ||
    host.destroyedAt !== null ||
    host.id !== args.expectedHostId
  )
    throw new ApiError(
      409,
      "account_registry_scope_unavailable",
      "The account registry does not match the selected environment and machine",
    );
  const provider = deps.providerRegistry.get(args.providerId);
  const maintenance = provider?.info.maintenance;
  const enabled =
    provider?.info.available === true &&
    !deps.providerRegistry.disabledProviderIds().has(args.providerId);
  const accountBinding =
    enabled && maintenance?.experimental_currentAccount === true;
  return {
    hostId: host.id,
    capabilities: {
      accountBinding,
      isolatedProfiles:
        accountBinding && maintenance?.experimental_accountProfiles === true,
      registryMetadata: accountBinding,
      logout: false as const,
    },
  };
}

export function readProviderAccountRegistry(
  deps: RegistryDeps,
  args: ReadScope,
): ProviderAccountRegistryResponse {
  const { hostId, capabilities } = registryContext(deps, args);
  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);
  const session =
    sessionId === null ? null : getSessionById(deps.db, { sessionId });
  const connected =
    session !== null &&
    session.hostId === hostId &&
    session.status === "active" &&
    session.closedAt === null &&
    session.leaseExpiresAt > Date.now();
  const compatible =
    connected && isCompatibleHostDaemonProtocolVersion(session.protocolVersion);
  const platform = connected ? deps.hub.getDaemonPlatformForHost(hostId) : null;
  const providerSupported =
    args.providerId === "codex" && capabilities.isolatedProfiles;
  const platformSupported =
    platform === null || platform === "unknown"
      ? null
      : platform === "darwin" || platform === "linux" || platform === "wsl";
  const startBlocker = !providerSupported
    ? "provider_unsupported"
    : !connected
      ? "host_disconnected"
      : !compatible
        ? "host_protocol_incompatible"
        : platformSupported === null
          ? "host_platform_unknown"
          : !platformSupported
            ? "host_platform_unsupported"
            : PROVIDER_PROFILE_SIGN_IN_START_ENABLED
              ? null
              : "public_start_disabled";
  const scope = { hostId, providerId: args.providerId };
  const signedOut = new Set(
    listProviderAccountSignedOutProfileIds(deps.db, scope),
  );
  return providerAccountRegistryResponseSchema.parse({
    ...scope,
    capabilities: { ...capabilities, logout: startBlocker === null },
    policy: {
      requiredHostDaemonProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      host: { connected, compatible, platform },
      signIn: {
        providerSupported,
        platformSupported,
        publicStartEnabled: startBlocker === null,
        startBlocker,
      },
      profileUsage:
        startBlocker === null
          ? { supported: true, scope: "verified_profile" }
          : { supported: false, scope: "machine_provider_only" },
      logout: { supported: startBlocker === null },
    },
    defaultAccountRef: getDefaultProviderAccountRef(deps.db, scope),
    entries: listProviderAccountRegistry(deps.db, scope).map((binding) => ({
      accountRef: binding.id,
      bindingId: binding.id,
      hostId: binding.hostId,
      providerId: binding.providerId,
      revision: binding.revision,
      profileKind: binding.identity.profile.kind,
      requiresSignIn:
        binding.identity.profile.kind === "registered" &&
        signedOut.has(binding.identity.profile.profileId),
      profileId:
        binding.identity.profile.kind === "registered"
          ? binding.identity.profile.profileId
          : null,
      createdAt: binding.createdAt,
      revokedAt: binding.revokedAt,
      displayName: binding.displayName,
      removedAt: binding.removedAt,
      isDefault: binding.isDefault,
    })),
  });
}

export function changeProviderAccountRegistry(
  deps: Pick<LoggedWorkSessionDeps, "db" | "providerRegistry" | "hub">,
  args: { providerId: string } & (
    | (ProviderAccountRegistryRenameRequest & { operation: "rename" })
    | (ProviderAccountRegistryEntryRequest & {
        operation: "remove" | "restore";
      })
    | (ProviderAccountRegistryDefaultRequest & { operation: "default" })
  ),
): ProviderAccountRegistryResponse {
  try {
    return deps.db.transaction(
      (tx) => {
        const current = { ...deps, db: tx };
        const { hostId, capabilities } = registryContext(current, args);
        if (!capabilities.registryMetadata)
          throw new ApiError(
            409,
            "account_binding_unsupported",
            "This provider does not support account registry selection",
          );
        switch (args.operation) {
          case "remove":
          case "restore":
            updateProviderAccountRegistryInTransaction(tx, {
              ...args,
              hostId,
              now: Date.now(),
            });
            break;
          case "rename":
          case "default":
            updateProviderAccountRegistryInTransaction(tx, { ...args, hostId });
            break;
        }
        return readProviderAccountRegistry(current, args);
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    if (error instanceof ProviderAccountBindingStateError)
      throw new ApiError(
        409,
        "account_registry_unavailable",
        "The account reference is unavailable in this machine and provider scope",
      );
    throw error;
  }
}
