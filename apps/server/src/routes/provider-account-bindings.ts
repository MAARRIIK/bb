import type { ProviderProfileSignInService } from "../services/providers/provider-profile-sign-in.js";
import {
  readProviderAccountRegistry,
  changeProviderAccountRegistry,
} from "../services/providers/provider-account-registry.js";
import { Hono, type Context } from "hono";
import {
  registerProviderAccountNoStore,
  providerAccountErrorResponse,
} from "./provider-account-boundary.js";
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
  logoutProviderAccountProfile,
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
  parent: Hono,
  deps: LoggedWorkSessionDeps,
  signIn: {
    service: ProviderProfileSignInService;
    ready?: () => Promise<void>;
    requireOwner(context: Context): Promise<void>;
  },
): void {
  const app = new Hono();
  app.onError((error, context) =>
    providerAccountErrorResponse(error, context, "account"),
  );
  registerProviderAccountNoStore(app);
  const ownerOnly = async (context: Context, next: () => Promise<void>) => {
    await signIn.requireOwner(context);
    await next();
  };
  app.use("/system/providers/:id/account-profiles", ownerOnly);
  app.use("/system/providers/:id/account-registry", ownerOnly);
  app.use("/system/providers/:id/account-registry/*", ownerOnly);
  app.use("/system/providers/:id/account-profiles/revoke", ownerOnly);
  app.use("/system/providers/:id/account-profiles/logout", ownerOnly);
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
  post(routes.providerAccountProfileLogout, async (context, payload) =>
    context.json(
      await logoutProviderAccountProfile(
        deps,
        {
          ...payload,
          providerId: context.req.param("id"),
        },
        signIn,
      ),
    ),
  );
  get(routes.providerAccountRegistry, (context, query) =>
    context.json(
      readProviderAccountRegistry(deps, {
        ...query,
        providerId: context.req.param("id"),
      }),
    ),
  );
  post(routes.providerAccountRegistryRename, (context, payload) =>
    context.json(
      changeProviderAccountRegistry(deps, {
        ...payload,
        providerId: context.req.param("id"),
        operation: "rename",
      }),
    ),
  );
  post(routes.providerAccountRegistryRemove, (context, payload) =>
    context.json(
      changeProviderAccountRegistry(deps, {
        ...payload,
        providerId: context.req.param("id"),
        operation: "remove",
      }),
    ),
  );
  post(routes.providerAccountRegistryRestore, (context, payload) =>
    context.json(
      changeProviderAccountRegistry(deps, {
        ...payload,
        providerId: context.req.param("id"),
        operation: "restore",
      }),
    ),
  );
  post(routes.providerAccountRegistryDefault, (context, payload) =>
    context.json(
      changeProviderAccountRegistry(deps, {
        ...payload,
        providerId: context.req.param("id"),
        operation: "default",
      }),
    ),
  );
  get(routes.providerAccountProfiles, async (context, query) => {
    return context.json(
      await listProviderAccountProfiles(deps, {
        ...query,
        providerId: context.req.param("id"),
        environmentId: query.environmentId,
      }),
    );
  });
  post(routes.providerAccountProfileCreate, async (context, payload) => {
    return context.json(
      await createProviderAccountProfile(deps, {
        ...payload,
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
  parent.route("/", app);
}
