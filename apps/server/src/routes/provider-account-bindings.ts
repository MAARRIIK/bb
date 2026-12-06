import type { ProviderProfileSignInService } from "../services/providers/provider-profile-sign-in.js";
import type { Context, Hono } from "hono";
import {
  publicApiRoutes,
  typedRoutes,
  providerAccountBindingInfoSchema,
  type PublicApiSchema,
  type ProviderAccountBindingInfo,
} from "@bb/server-contract";
import { ApiError } from "../errors.js";
import type { LoggedWorkSessionDeps } from "../types.js";
import {
  captureCurrentProviderAccountBinding,
  listProviderAccountBindings,
  listProviderAccountProfiles,
  createProviderAccountProfile,
  revokeProviderAccountProfile,
} from "../services/providers/provider-account-bindings.js";

type BindingRow = Awaited<
  ReturnType<typeof captureCurrentProviderAccountBinding>
>["binding"];

export function publicProviderAccountBinding(
  binding: BindingRow,
): ProviderAccountBindingInfo {
  return providerAccountBindingInfoSchema.parse({
    bindingId: binding.id,
    hostId: binding.hostId,
    providerId: binding.providerId,
    revision: binding.revision,
    profileKind: binding.identity.profile.kind,
    profileId:
      binding.identity.profile.kind === "registered"
        ? binding.identity.profile.profileId
        : null,
    createdAt: binding.createdAt,
    revokedAt: binding.revokedAt,
  });
}

export function registerProviderAccountBindingRoutes(
  app: Hono,
  deps: LoggedWorkSessionDeps,
  signIn: {
    service: ProviderProfileSignInService;
    ready?: () => Promise<void>;
    requireOwner(context: Context): Promise<void>;
  },
): void {
  const ownerOnly = async (context: Context, next: () => Promise<void>) => {
    context.header("cache-control", "no-store");
    try {
      await signIn.requireOwner(context);
    } catch (error) {
      if (error instanceof ApiError && error.status === 403)
        return context.json(error.body, 403, { "cache-control": "no-store" });
      throw error;
    }
    await next();
    context.header("cache-control", "no-store");
  };
  app.use("/system/providers/:id/account-profiles", ownerOnly);
  app.use("/system/providers/:id/account-profiles/revoke", ownerOnly);
  app.use(
    "/system/providers/:id/account-bindings/capture",
    async (context, next) => {
      const payload: unknown = await context.req.raw
        .clone()
        .json()
        .catch(() => undefined);
      const profile =
        payload !== null &&
        typeof payload === "object" &&
        "accountProfile" in payload
          ? payload.accountProfile
          : null;
      if (
        profile !== null &&
        typeof profile === "object" &&
        "kind" in profile &&
        profile.kind === "registered"
      )
        return ownerOnly(context, next);
      await next();
    },
  );
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });
  const routes = publicApiRoutes.system;
  get(routes.providerAccountProfiles, async (context, query) => {
    return context.json(
      await listProviderAccountProfiles(deps, {
        providerId: context.req.param("id"),
        environmentId: query.environmentId,
      }),
    );
  });
  post(routes.providerAccountProfileCreate, async (context, payload) => {
    return context.json(
      await createProviderAccountProfile(deps, {
        providerId: context.req.param("id"),
        environmentId: payload.environmentId,
      }),
    );
  });
  post(routes.providerAccountProfileRevoke, async (context, payload) => {
    return context.json(
      await revokeProviderAccountProfile(
        deps,
        {
          ...payload,
          providerId: context.req.param("id"),
        },
        signIn,
      ),
    );
  });
  get(routes.providerAccountBindings, (context, query) => {
    const bindings = listProviderAccountBindings(deps, {
      environmentId: query.environmentId,
      providerId: context.req.param("id"),
    });
    return context.json(bindings.map(publicProviderAccountBinding));
  });
  post(routes.providerAccountBindingCapture, async (context, payload) => {
    const result = await captureCurrentProviderAccountBinding(deps, {
      environmentId: payload.environmentId,
      providerId: context.req.param("id"),
      threadId: null,
      accountProfile: payload.accountProfile,
      expectedHostId: payload.expectedHostId,
    });
    return context.json({
      binding: publicProviderAccountBinding(result.binding),
      created: result.created,
    });
  });
}
