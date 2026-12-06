import { randomUUID } from "node:crypto";
import { ApiError } from "../../errors.js";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { defineSingleItemSweep } from "../system/item-sweep.js";
import { createProviderProfileSignInService } from "./provider-profile-sign-in.js";

const lifetimes = new WeakMap<
  LoggedWorkSessionDeps["hub"],
  ProviderProfileSignInLifetime
>();
export const PROVIDER_PROFILE_SIGN_IN_START_ENABLED = false;

function createLifetime(deps: LoggedWorkSessionDeps) {
  let active = true;
  const service = createProviderProfileSignInService(deps, {
    ownerServerEpoch: randomUUID(),
    enabled: true,
    allowStart: PROVIDER_PROFILE_SIGN_IN_START_ENABLED,
    isActive: () => active,
  });
  let recovered = false;
  let pending: Promise<void> | null = null;
  const quarantine = (): Promise<void> => {
    if (!active) return Promise.resolve();
    if (pending !== null) return pending;
    pending = service
      .quarantine({ limit: 128 })
      .then(
        () => {
          recovered = true;
        },
        () => {
          recovered = false;
          throw new ApiError(
            409,
            "provider_profile_signin_unavailable",
            "Profile sign-in metadata recovery is unavailable",
          );
        },
      )
      .finally(() => {
        pending = null;
      });
    return pending;
  };
  const ready = async (): Promise<void> => {
    if (!active)
      throw new ApiError(
        409,
        "provider_profile_signin_unavailable",
        "Profile sign-in is unavailable or requires explicit recovery",
      );
    if (!recovered) await quarantine();
  };
  void quarantine().catch(() => undefined);
  return {
    service,
    ready,
    quarantine,
    dispose() {
      active = false;
    },
  };
}
export type ProviderProfileSignInLifetime = ReturnType<typeof createLifetime>;
export function getProviderProfileSignInLifetime(
  deps: LoggedWorkSessionDeps,
): ProviderProfileSignInLifetime {
  let lifetime = lifetimes.get(deps.hub);
  if (lifetime === undefined) {
    lifetime = createLifetime(deps);
    lifetimes.set(deps.hub, lifetime);
  }
  return lifetime;
}
export function providerProfileSignInRecoverySweep(
  deps: LoggedWorkSessionDeps,
) {
  return defineSingleItemSweep({
    name: "provider-profile-sign-in-recovery",
    process: () => getProviderProfileSignInLifetime(deps).quarantine(),
  });
}
