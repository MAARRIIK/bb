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
  get(routes.providerAccountBindings, (context, query) => {
    const bindings = listProviderAccountBindings(deps, {
      environmentId: query.environmentId,
      providerId: context.req.param("id"),
    });
    return context.json(bindings.map(publicBinding));
  });
  post(routes.providerAccountBindingCapture, async (context, payload) => {
    const result = await captureCurrentProviderAccountBinding(deps, {
      environmentId: payload.environmentId,
      providerId: context.req.param("id"),
      threadId: null,
    });
    return context.json({
      binding: publicBinding(result.binding),
      created: result.created,
    });
  });
}
