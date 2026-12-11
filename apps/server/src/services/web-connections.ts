import { randomUUID } from "node:crypto";
import {
  webProviderCatalog,
  webProfileNativeResultSchema,
  type WebProfile,
} from "@bb/domain";
import {
  getWebConnectionProfile,
  listWebConnectionProfiles,
  saveWebConnectionProfile,
} from "@bb/db";
import type { WebProfileCreate, WebProfileAction } from "@bb/server-contract";
import type { WorkSessionDeps } from "../types.js";
import { ApiError } from "../errors.js";
import { requireNonDestroyedHostWithStatus } from "./lib/entity-lookup.js";
import { callHostOnlineRpcForWork } from "./hosts/online-rpc.js";
import { listDesktopBrowserInstances } from "./desktop-browsers.js";
export function readWebProfiles(deps: WorkSessionDeps, hostId: string) {
  requireNonDestroyedHostWithStatus(deps, hostId);
  return { profiles: listWebConnectionProfiles(deps.db, hostId) };
}
export function createWebProfile(
  deps: WorkSessionDeps,
  input: WebProfileCreate,
): WebProfile {
  requireNonDestroyedHostWithStatus(deps, input.hostId);
  if (listWebConnectionProfiles(deps.db, input.hostId).length >= 100)
    throw new ApiError(
      409,
      "web_profile_limit",
      "At most100 WEB profiles per host",
    );
  const now = Date.now();
  const profile: WebProfile = {
    ...input,
    id: randomUUID(),
    revision: 1,
    storageGeneration: randomUUID(),
    sessionGeneration: 0,
    sessionId: null,
    state: "signed-out",
    target: null,
    expiresAt: null,
    pendingStorageGeneration: null,
    createdAt: now,
    updatedAt: now,
  };
  saveWebConnectionProfile(deps.db, profile, null);
  return profile;
}
export function requireWebProfile(
  deps: WorkSessionDeps,
  id: string,
): WebProfile {
  const profile = getWebConnectionProfile(deps.db, id);
  if (!profile)
    throw new ApiError(404, "web_profile_not_found", "WEB profile not found");
  requireNonDestroyedHostWithStatus(deps, profile.hostId);
  return profile;
}
function replace(
  deps: WorkSessionDeps,
  previous: WebProfile,
  changes: Partial<WebProfile>,
): WebProfile {
  const next = {
    ...previous,
    ...changes,
    revision: previous.revision + 1,
    updatedAt: Date.now(),
  };
  if (!saveWebConnectionProfile(deps.db, next, previous.revision))
    throw new ApiError(
      409,
      "web_profile_changed",
      "WEB profile changed; refresh its state",
    );
  return next;
}
export function webProfileForRoute(
  deps: WorkSessionDeps,
  profileId: string,
  hostId: string,
) {
  const profile = requireWebProfile(deps, profileId);
  if (
    profile.hostId !== hostId ||
    profile.state !== "unverified" ||
    profile.sessionId === null ||
    profile.pendingStorageGeneration !== null
  )
    throw new ApiError(
      409,
      "web_profile_unavailable",
      "Finish manual sign-in for this exact host/profile before connecting a route",
    );
  return {
    profileId: profile.id,
    storageGeneration: profile.storageGeneration,
    sessionGeneration: profile.sessionGeneration,
    sessionId: profile.sessionId,
  };
}
export async function actOnWebProfile(
  deps: WorkSessionDeps,
  input: WebProfileAction,
): Promise<WebProfile> {
  let profile = requireWebProfile(deps, input.profileId);
  if (profile.revision !== input.expectedRevision)
    throw new ApiError(
      409,
      "web_profile_changed",
      "WEB profile revision changed",
    );
  if (
    profile.state === "cleanup-required" &&
    input.operation !== "logout" &&
    input.operation !== "status"
  )
    throw new ApiError(
      409,
      "web_profile_cleanup_required",
      "Confirm logout cleanup before reusing this profile",
    );
  if (profile.state === "cleanup-required" && input.operation === "status")
    return profile;
  if (
    input.operation !== "login" &&
    input.target !== null &&
    JSON.stringify(input.target) !== JSON.stringify(profile.target)
  ) {
    if (input.target.hostId !== profile.hostId)
      throw new ApiError(
        400,
        "web_profile_host_mismatch",
        "Choose a window on the exact profile host",
      );
    profile = replace(deps, profile, { target: input.target });
  }
  if (input.operation === "login") {
    if (profile.state === "manual-login")
      throw new ApiError(
        409,
        "web_profile_login_active",
        "Finish or cancel the current manual sign-in",
      );
    if (!input.target || input.target.hostId !== profile.hostId)
      throw new ApiError(
        400,
        "web_profile_host_mismatch",
        "Choose a window on this profile's host",
      );
    const { instances } = await listDesktopBrowserInstances(
      deps,
      profile.hostId,
    );
    if (
      !instances.some(
        (x) =>
          x.instanceId === input.target?.instanceId &&
          x.generation === input.target.generation,
      )
    )
      throw new ApiError(
        409,
        "web_profile_target_changed",
        "Selected native window changed",
      );
    profile = replace(deps, profile, {
      target: input.target,
      state: "manual-login",
      sessionId: randomUUID(),
      sessionGeneration: profile.sessionGeneration + 1,
      expiresAt: Date.now() + 15 * 60_000,
    });
  } else if (input.operation === "logout") {
    const target = profile.target ?? input.target;
    if (!target || target.hostId !== profile.hostId)
      throw new ApiError(
        400,
        "web_profile_host_mismatch",
        "Choose the exact profile host for logout",
      );
    profile = replace(deps, profile, {
      target,
      state: "cleanup-required",
      sessionId: profile.sessionId ?? randomUUID(),
      pendingStorageGeneration:
        profile.pendingStorageGeneration ?? randomUUID(),
      expiresAt: null,
    });
  } else if (input.operation === "cancel") {
    profile = replace(deps, profile, {
      state: "cancelled",
      expiresAt: null,
      ...(profile.sessionId === null
        ? {
            sessionId: randomUUID(),
            sessionGeneration: profile.sessionGeneration + 1,
          }
        : {}),
    });
  } else if (input.operation === "finish" && profile.state !== "manual-login") {
    throw new ApiError(
      409,
      "web_profile_not_signing_in",
      "Start manual sign-in explicitly before finishing",
    );
  }
  if (profile.target === null || profile.sessionId === null) return profile;
  const native = webProfileNativeResultSchema.parse(
    await callHostOnlineRpcForWork(deps, {
      hostId: profile.hostId,
      timeoutMs: 15000,
      command: {
        type: "desktop.browser.web_profile",
        instanceId: profile.target.instanceId,
        generation: profile.target.generation,
        profileId: profile.id,
        storageGeneration: profile.storageGeneration,
        sessionGeneration: profile.sessionGeneration,
        sessionId: profile.sessionId,
        providerId: profile.providerId,
        operation: input.operation,
        expiresAt: profile.expiresAt,
        nextStorageGeneration: profile.pendingStorageGeneration,
      },
    }),
  );
  const expectedStorage =
    input.operation === "logout"
      ? profile.pendingStorageGeneration
      : profile.storageGeneration;
  if (
    native.profileId !== profile.id ||
    native.sessionId !== profile.sessionId ||
    native.sessionGeneration !== profile.sessionGeneration ||
    native.storageGeneration !== expectedStorage
  )
    throw new ApiError(
      409,
      "web_profile_identity_changed",
      "Native WEB profile identity mismatch",
    );
  const current = requireWebProfile(deps, profile.id);
  if (current.revision !== profile.revision) return current;
  if (current.state === "cleanup-required" && input.operation === "status")
    return current;
  return replace(deps, current, {
    state: native.state,
    expiresAt: native.expiresAt,
    ...(input.operation === "logout"
      ? {
          storageGeneration: native.storageGeneration,
          pendingStorageGeneration: null,
          sessionId: null,
        }
      : {}),
  });
}
export function readWebCatalog(deps: WorkSessionDeps) {
  return {
    providers: webProviderCatalog.map((provider) => {
      if (
        provider.adapter !== null &&
        deps.providerRegistry.get(provider.id) === null
      )
        return {
          ...provider,
          route: "blocked" as const,
          reason: "adapter-not-loaded",
        };
      if (deps.providerRegistry.disabledProviderIds().has(provider.id))
        return {
          ...provider,
          route: "blocked" as const,
          reason: "provider-disabled",
        };
      return provider;
    }),
  };
}
