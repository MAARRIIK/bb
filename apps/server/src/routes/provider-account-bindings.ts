import { getGateAuthKind } from "../request-context.js";
import type { Hono } from "hono";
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

function publicBinding(binding: BindingRow): ProviderAccountBindingInfo {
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
): void {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });
  const routes = publicApiRoutes.system;
  const requireOwner = (context: Parameters<typeof getGateAuthKind>[0]) => {
    if (getGateAuthKind(context) === "machine")
      throw new ApiError(
        403,
        "forbidden",
        "Machine credentials cannot manage registered account profiles",
      );
  };
  get(routes.providerAccountProfiles, async (context, query) => {
    requireOwner(context);
    return context.json(
      await listProviderAccountProfiles(deps, {
        providerId: context.req.param("id"),
        environmentId: query.environmentId,
      }),
    );
  });
  post(routes.providerAccountProfileCreate, async (context, payload) => {
    requireOwner(context);
    return context.json(
      await createProviderAccountProfile(deps, {
        providerId: context.req.param("id"),
        environmentId: payload.environmentId,
      }),
    );
  });
  post(routes.providerAccountProfileRevoke, async (context, payload) => {
    requireOwner(context);
    return context.json(
      await revokeProviderAccountProfile(deps, {
        ...payload,
        providerId: context.req.param("id"),
      }),
    );
  });
  get(routes.providerAccountBindings, (context, query) => {
    const bindings = listProviderAccountBindings(deps, {
      environmentId: query.environmentId,
      providerId: context.req.param("id"),
    });
    return context.json(bindings.map(publicBinding));
  });
  post(routes.providerAccountBindingCapture, async (context, payload) => {
    if (payload.accountProfile.kind === "registered") requireOwner(context);
    const result = await captureCurrentProviderAccountBinding(deps, {
      environmentId: payload.environmentId,
      providerId: context.req.param("id"),
      threadId: null,
      accountProfile: payload.accountProfile,
      expectedHostId: payload.expectedHostId,
    });
    return context.json({
      binding: publicBinding(result.binding),
      created: result.created,
    });
  });
}
